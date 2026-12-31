import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/require-admin'
import { ensureSchema, setUserKycDocHash, setAwarenessFlagForUsers, createKycLog } from '@/lib/db'
import { extractIdenfyDocNumber, hashKycDocNumber } from '@/lib/kyc'
import { sendCustomAdminEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    await ensureSchema()

    let body: { cursor?: string; maxRows?: number; flagDuplicates?: boolean } = {}
    try {
      body = await request.json()
    } catch {

    }
    const flagDuplicates = body.flagDuplicates === true

    const BATCH_SIZE = 500
    const maxRows = Math.min(Math.max(Number(body.maxRows) || 5000, BATCH_SIZE), 50000)

    let cursor: string | null = typeof body.cursor === 'string' ? body.cursor : ''
    let scanned = 0
    let populated = 0

    while (scanned < maxRows && cursor !== null) {

      const rows: Array<{ id: string; user_id: string; payload: any }> = (
        await sql.query(
          `SELECT id, user_id, payload
             FROM kyc_logs
            WHERE id > $1
              AND event_type ILIKE 'APPROVED%'
              AND payload IS NOT NULL
              AND payload -> 'rawData' IS NOT NULL
            ORDER BY id
            LIMIT $2`,
          [cursor, BATCH_SIZE],
        )
      ).rows
      if (rows.length === 0) {
        cursor = null
        break
      }
      for (const row of rows) {
        scanned++
        cursor = row.id
        try {
          const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
          const doc = extractIdenfyDocNumber(payload?.rawData)
          if (!doc) continue

          const fingerprint = hashKycDocNumber(doc)
          if (!fingerprint) continue
          const { hash, last4 } = fingerprint

          const wrote = await setUserKycDocHash(row.user_id, hash, last4, { onlyIfNull: true })
          if (wrote) populated++
        } catch (rowErr: any) {

          console.error(`[KYC Backfill] row ${row.id} failed:`, rowErr?.message)
        }
      }
      if (rows.length < BATCH_SIZE) {
        cursor = null
        break
      }
    }

    const clusterResult = await sql.query(
      `SELECT MAX(kyc_doc_last4) AS doc_last4,
              ARRAY_AGG(id ORDER BY created_at) AS user_ids
         FROM users
        WHERE kyc_doc_hash IS NOT NULL
        GROUP BY kyc_doc_hash
       HAVING COUNT(*) > 1`,
    )
    const duplicateClusters: Array<{ docLast4: string; userIds: string[] }> = clusterResult.rows.map(r => ({
      docLast4: r.doc_last4,
      userIds: r.user_ids,
    }))

    let newlyFlagged = 0
    for (const cluster of duplicateClusters) {
      if (flagDuplicates) {
        newlyFlagged += await setAwarenessFlagForUsers(cluster.userIds, 'kyc_duplicate_document_backfill')
          .catch(() => 0)
      }
      await createKycLog({
        userId: cluster.userIds[0],
        provider: 'idenfy',
        eventType: 'duplicate_document_detected',
        performedBy: 'system',
        details: {
          source: 'backfill-doc-hashes',
          docLast4: cluster.docLast4,
          collidingUserIds: cluster.userIds,
          flagged: flagDuplicates,
        },
      }).catch(err => console.error('[KYC Backfill] cluster kyc_log failed:', err?.message))
    }
    if (duplicateClusters.length > 0) {
      const clusterLines = duplicateClusters
        .map(c => `••${c.docLast4}: ${c.userIds.join(', ')}`)
        .join('\n')

      const alert = await sendCustomAdminEmail({
        to: process.env.ADMIN_EMAIL || 'admin@example.com',
        name: 'Admin',
        subject: `[KYC] Duplicate ID backfill — ${duplicateClusters.length} document cluster(s) share one ID`,
        message: [
          `The KYC doc-hash backfill found ${duplicateClusters.length} cluster(s) of accounts sharing one physical ID document.`,
          clusterLines,
          flagDuplicates
            ? `awareness_flag was SET on every account in these clusters (${newlyFlagged} newly flagged), which holds their payouts for human review.`

            : `Report-only run — NO awareness_flag was set. Review the clusters in Admin -> Fraud Console -> KYC duplicate documents and re-run with { flagDuplicates: true } to hold their payouts.`,
        ].join('\n\n'),
      })
      if (!alert.success) {
        console.error('[KYC Backfill] duplicate-cluster admin summary failed:', alert.error)
      }
    }

    return NextResponse.json({
      scanned,
      populated,
      duplicateClusters,
      newlyFlagged,
      nextCursor: cursor,
      done: cursor === null,
    })
  } catch (error: any) {
    console.error('[KYC Backfill] error:', error)
    return NextResponse.json({ error: 'Backfill failed' }, { status: 500 })
  }
}
