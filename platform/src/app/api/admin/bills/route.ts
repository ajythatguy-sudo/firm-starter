import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { isMercuryReadConfigured, listTransactions, type MercuryTransaction } from '@/lib/mercury-read'
import {
  aggregateMercuryBills,
  mercuryBillsWindowStart,
  type MercuryBillTransaction,
} from '@/lib/mercury-bills'

export const dynamic = 'force-dynamic'

const MIRROR_FRESHNESS_MS = 36 * 60 * 60 * 1000

function fromMercuryApi(tx: MercuryTransaction): MercuryBillTransaction {
  return {
    id: String(tx.id),
    amount: Number(tx.amount) || 0,
    status: tx.status ?? null,
    kind: tx.kind ?? null,
    counterpartyName: tx.counterpartyName ?? null,
    mercuryCategory: tx.mercuryCategory ?? null,
    bankDescription: typeof tx.bankDescription === 'string' ? tx.bankDescription : null,
    externalMemo: tx.externalMemo ?? null,
    note: tx.note ?? null,
    postedAt: tx.postedAt ?? null,
    createdAt: tx.createdAt ?? null,
  }
}

async function getLiveBills(now: Date) {
  const start = mercuryBillsWindowStart(now)
  const all: MercuryTransaction[] = []
  const seen = new Set<string>()
  const limit = 500

  for (let offset = 0, page = 0; page < 20; offset += limit, page++) {
    const response = await listTransactions({
      start: start.toISOString(),
      end: now.toISOString(),
      limit,
      offset,
      order: 'asc',
    })
    for (const tx of response.transactions) {
      const id = String(tx.id)
      if (seen.has(id)) continue
      seen.add(id)
      all.push(tx)
    }
    if (response.transactions.length < limit) break
    if (page === 19) throw new Error('Mercury bills pagination exceeded 10,000 rows')
  }

  return aggregateMercuryBills(all.map(fromMercuryApi), now)
}

async function getMirrorBills(now: Date) {
  const start = mercuryBillsWindowStart(now)
  const [transactionRes, healthRes] = await Promise.all([
    sql.query(
      `SELECT id, amount, status, kind, counterparty_name, mercury_category,
              raw->>'bankDescription' AS bank_description,
              external_memo, note, posted_at, tx_created_at
         FROM mercury_transactions
        WHERE (tx_created_at >= $1 OR posted_at >= $1)
          AND COALESCE(posted_at, tx_created_at) <= $2`,
      [start.toISOString(), now.toISOString()],
    ),
    sql.query(
      `SELECT MAX(synced_at) AS last_synced_at
         FROM mercury_transactions`,
    ),
  ])

  const snapshot = aggregateMercuryBills(transactionRes.rows.map((row: any) => ({
    id: String(row.id),
    amount: Number(row.amount) || 0,
    status: row.status ?? null,
    kind: row.kind ?? null,
    counterpartyName: row.counterparty_name ?? null,
    mercuryCategory: row.mercury_category ?? null,
    bankDescription: row.bank_description ?? null,
    externalMemo: row.external_memo ?? null,
    note: row.note ?? null,
    postedAt: row.posted_at ? new Date(row.posted_at).toISOString() : null,
    createdAt: row.tx_created_at ? new Date(row.tx_created_at).toISOString() : null,
  })), now)

  const rawSyncedAt = healthRes.rows[0]?.last_synced_at
  const lastSyncedAt = rawSyncedAt ? new Date(rawSyncedAt).toISOString() : null
  const lastSyncedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : Number.NaN
  const fresh = Number.isFinite(lastSyncedMs) && now.getTime() - lastSyncedMs <= MIRROR_FRESHNESS_MS
  return { snapshot, lastSyncedAt, fresh }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const now = new Date()
    const anthropicPromise = getAnthropic30dSpendUsd()

    if (isMercuryReadConfigured()) {
      try {
        const [live, anthropicUsage30dUsd] = await Promise.all([
          getLiveBills(now),
          anthropicPromise,
        ])
        return NextResponse.json({
          ok: live.unbucketedSentCount === 0,
          source: 'live',
          verifiedAt: now.toISOString(),
          ...live,
          anthropicUsage30dUsd,
        })
      } catch (error: any) {
        console.error('[Admin Bills] live Mercury read failed; checking mirror:', error?.message)
      }
    }

    const [{ snapshot, lastSyncedAt, fresh }, anthropicUsage30dUsd] = await Promise.all([
      getMirrorBills(now),
      anthropicPromise,
    ])

    if (!fresh) {
      return NextResponse.json({
        ok: false,
        source: 'mirror',
        error: 'Mercury mirror is stale; bill totals withheld',
        verifiedAt: null,
        mirrorSyncedAt: lastSyncedAt,
        latestTransactionAt: snapshot.latestTransactionAt,
        monthlyRunRateUsd: 0,
        vendors: [],
        oneOffsThisCycle: [],
        wireFeesMtdUsd: null,
        unbucketedSentCount: snapshot.unbucketedSentCount,
        anthropicUsage30dUsd,
      })
    }

    return NextResponse.json({
      ok: snapshot.unbucketedSentCount === 0,
      source: 'mirror',
      verifiedAt: lastSyncedAt,
      mirrorSyncedAt: lastSyncedAt,
      ...snapshot,
      anthropicUsage30dUsd,
    })
  } catch (error: any) {
    console.error('[Admin Bills] Error:', error)
    return NextResponse.json(
      { ok: false, error: error?.message || 'bills query failed' },
      { status: 200 },
    )
  }
}

async function getAnthropic30dSpendUsd(): Promise<number | null> {
  try {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10)
    const { rows } = await sql.query(
      `SELECT COALESCE(SUM(committed_cents), 0)::bigint AS cents
         FROM claude_cost_ledger
        WHERE day >= $1`,
      [since],
    )
    return Number(rows[0]?.cents || 0) / 100
  } catch (error: any) {
    console.error('[Admin Bills] anthropic usage lookup failed:', error?.message)
    return null
  }
}
