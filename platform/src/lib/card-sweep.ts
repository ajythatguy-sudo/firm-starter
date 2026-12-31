import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import { getTransactionDetails } from '@/lib/authnet'

const CAPTURED_STATUSES = ['completed', 'refunded', 'chargeback']

const MAX_BATCH = 40

export interface CardSweepBatchResult {
  scanned: number
  backfilled: number
  skipped: number
  failedTransIds: string[]
  insertErrors?: string[]
  nextCursor: string | null
  remaining: number
}

function parseCursor(cursor: string | null | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null
  const sep = cursor.lastIndexOf('|')
  if (sep <= 0) return null
  const createdAt = cursor.slice(0, sep)
  const id = cursor.slice(sep + 1)
  if (!id || Number.isNaN(Date.parse(createdAt))) return null
  return { createdAt, id }
}

export async function runCardSweepBatch(opts: {
  cursor?: string | null
  limit?: number
}): Promise<CardSweepBatchResult> {
  const limit = Math.max(1, Math.min(MAX_BATCH, Number(opts.limit) || MAX_BATCH))
  const cur = parseCursor(opts.cursor)

  const { rows } = await sql.query(
    `SELECT o.id, o.authnet_trans_id, o.amount_usd, o.created_at, o.user_id,
            COALESCE(o.email, o.guest_email) AS email,
            EXISTS (
              SELECT 1 FROM charge_attempts ca
               WHERE ca.authnet_trans_id = o.authnet_trans_id
            ) AS already_logged
       FROM instasettle_orders o
      WHERE o.authnet_trans_id IS NOT NULL
        AND o.status = ANY($3::text[])
        AND ($1::timestamptz IS NULL OR (o.created_at, o.id) > ($1::timestamptz, $2::text))
      ORDER BY o.created_at ASC, o.id ASC
      LIMIT $4`,
    [cur?.createdAt ?? null, cur?.id ?? null, CAPTURED_STATUSES, limit],
  )

  let scanned = 0
  let backfilled = 0
  let skipped = 0
  const failedTransIds: string[] = []
  const insertErrors: string[] = []

  for (const row of rows) {
    scanned++
    if (row.already_logged) {
      skipped++
      continue
    }

    let cardLast4: string | null = null
    let responseCode: string | null = null
    try {
      const details = await getTransactionDetails(row.authnet_trans_id)
      cardLast4 = details.cardLast4 ?? null
      responseCode = String(details.responseCode)
    } catch (e: any) {
      console.error(
        `[card-sweep] getTransactionDetails failed for trans ${row.authnet_trans_id} (order ${row.id}):`,
        e?.message,
      )
      failedTransIds.push(row.authnet_trans_id)
      continue
    }

    const rawCents = Math.round(Number(row.amount_usd) * 100)
    const amountCents = Number.isFinite(rawCents) ? rawCents : null

    try {
      const ins = await sql.query(
        `INSERT INTO charge_attempts (
           id, created_at, source, user_id, email, amount_cents,
           authnet_trans_id, outcome, response_code, card_last4
         )
         SELECT $1, $2::timestamptz, 'backfill', $3, $4, $5, $6::text, 'approved', $7, $8
          WHERE NOT EXISTS (
            SELECT 1 FROM charge_attempts WHERE authnet_trans_id = $6::text
          )`,
        [
          crypto.randomUUID(),
          new Date(row.created_at).toISOString(),
          row.user_id ?? null,
          row.email ?? null,
          amountCents,
          row.authnet_trans_id,
          responseCode,
          cardLast4,
        ],
      )
      if ((ins.rowCount ?? 0) > 0) backfilled++
      else skipped++
    } catch (e: any) {
      console.error(
        `[card-sweep] INSERT failed for trans ${row.authnet_trans_id} (order ${row.id}):`,
        e?.message,
      )
      failedTransIds.push(row.authnet_trans_id)
      if (insertErrors.length < 5) insertErrors.push(`${row.id}: ${e?.message ?? 'unknown'}`)
    }
  }

  const last = rows[rows.length - 1]
  if (!last || rows.length < limit) {
    return { scanned, backfilled, skipped, failedTransIds, insertErrors, nextCursor: null, remaining: 0 }
  }
  const nextCursor = `${new Date(last.created_at).toISOString()}|${last.id}`
  const { rows: remRows } = await sql.query(
    `SELECT COUNT(*)::int AS n
       FROM instasettle_orders o
      WHERE o.authnet_trans_id IS NOT NULL
        AND o.status = ANY($3::text[])
        AND (o.created_at, o.id) > ($1::timestamptz, $2::text)`,
    [new Date(last.created_at).toISOString(), last.id, CAPTURED_STATUSES],
  )
  return {
    scanned,
    backfilled,
    skipped,
    failedTransIds,
    insertErrors,
    nextCursor,
    remaining: Number(remRows?.[0]?.n ?? 0),
  }
}

export interface CardCluster {
  cardLast4: string

  cardBrand: string

  brands: string[]
  distinctEmails: number
  emails: string[]

  userIds: string[]
  attempts: number
  approved: number
  firstSeen: string | null
  lastSeen: string | null
}

export async function getCardClusters(opts?: { minUsers?: number }): Promise<CardCluster[]> {
  const minUsers = Math.max(2, Number(opts?.minUsers) || 3)
  const { rows } = await sql.query(
    `SELECT card_last4,
            mode() WITHIN GROUP (ORDER BY card_brand)
              FILTER (WHERE card_brand IS NOT NULL AND card_brand <> '') AS dominant_brand,
            ARRAY_AGG(DISTINCT card_brand)
              FILTER (WHERE card_brand IS NOT NULL AND card_brand <> '') AS known_brands,
            COUNT(DISTINCT LOWER(email))::int AS distinct_emails,
            ARRAY_AGG(DISTINCT LOWER(email)) AS emails,
            ARRAY_AGG(DISTINCT user_id)
              FILTER (WHERE user_id IS NOT NULL) AS user_ids,
            COUNT(*)::int AS attempts,
            COUNT(*) FILTER (WHERE outcome = 'approved')::int AS approved,
            MIN(created_at) AS first_seen,
            MAX(created_at) AS last_seen
       FROM charge_attempts
      WHERE card_last4 IS NOT NULL
        AND email IS NOT NULL
      GROUP BY card_last4
     HAVING COUNT(DISTINCT LOWER(email)) >= $1
      ORDER BY COUNT(DISTINCT LOWER(email)) DESC, COUNT(*) DESC
      LIMIT 200`,
    [minUsers],
  )
  return rows.map((r: any) => ({
    cardLast4: r.card_last4,
    cardBrand: r.dominant_brand || '(unknown)',
    brands: r.known_brands ?? [],
    distinctEmails: Number(r.distinct_emails),
    emails: r.emails ?? [],
    userIds: r.user_ids ?? [],
    attempts: Number(r.attempts),
    approved: Number(r.approved),
    firstSeen: r.first_seen ? new Date(r.first_seen).toISOString() : null,
    lastSeen: r.last_seen ? new Date(r.last_seen).toISOString() : null,
  }))
}
