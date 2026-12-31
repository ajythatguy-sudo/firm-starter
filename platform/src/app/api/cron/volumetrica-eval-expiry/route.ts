import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  recordLifecycleEventForCycle,
  getUserById,
  refreshUserBillingState,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { getAccountRules, type AccountStyle } from '@/lib/accountRules'
import { sendEvaluationExpiredEmail } from '@/lib/email'
import { EVAL_LIFESPAN_DAYS, evalLifespanAnchorSql, toIsoTimestamp } from '@/lib/eval-lifespan'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const TIME_BUDGET_MS = 240_000
const BATCH_LIMIT = 100

const VOL_STATUS_INITIALIZED = 0
const VOL_STATUS_ENABLED = 1
const VOL_STATUS_DISABLED = 8
const VENDOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function matchesLiveAccountIdentity(data: any, vendorId: string, localHeader: unknown): boolean {
  if (typeof data.accountId !== 'string') return false

  if (VENDOR_ID.test(data.accountId)) return data.accountId.toLowerCase() === vendorId.toLowerCase()
  if (!/^[1-9][0-9]*$/.test(data.accountId)) return false
  const expectedHeader = `${process.env.ACCOUNT_HEADER_PREFIX || 'KIT'}${data.accountId.padStart(5, '0')}`
  return data.header === expectedHeader && localHeader === expectedHeader
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  try {
    await ensureSchema()
    const anchor = evalLifespanAnchorSql('a.')
    const selection = `SELECT a.id, a.volumetrica_account_id, a.user_id, a.account_size, a.account_style,
              a.billing_style, a.status, a.vol_header,
              ${anchor} AS lifespan_anchor,
              (${anchor})::text AS lifespan_anchor_exact,
              s.balance AS snap_balance, s.high_water_mark AS snap_hwm
         FROM accounts a
         LEFT JOIN LATERAL (
           SELECT d.balance, d.high_water_mark
             FROM daily_snapshots d
            WHERE d.account_id = a.id
            ORDER BY d.snapshot_date DESC
            LIMIT 1
         ) s ON true
        WHERE LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'
          AND a.account_type = 'evaluation'
          AND a.status IN ('active', 'awaiting_agreement', 'provisioning', 'initialized')
          AND a.volumetrica_account_id IS NOT NULL
          AND a.volumetrica_account_id ~ '^[0-9a-f-]{36}$'
          AND ${anchor} < NOW() - ($1 || ' days')::interval`
    const { rows } = await sql.query(
      `${selection}
        ORDER BY ${anchor} ASC
        LIMIT ${BATCH_LIMIT}`,
      [String(EVAL_LIFESPAN_DAYS)],
    )

    const expired: string[] = []
    const skippedPassed: string[] = []
    const skippedChanged: string[] = []
    const skippedVendorState: Array<{ id: string; volStatus: number }> = []
    const failed: Array<{ id: string; error: string }> = []
    const affectedUsers = new Set<string>()
    let processed = 0

    for (const candidate of rows) {
      if (Date.now() - t0 > TIME_BUDGET_MS) break
      processed += 1
      try {
        const vid = String(candidate.volumetrica_account_id ?? '').trim()
        if (!VENDOR_ID.test(vid)) {
          failed.push({ id: candidate.id, error: 'Stored Volumetrica account id is not a vendor id' })
          continue
        }

        let r = candidate
        let volStatus: number
        let committed = false
        const client = await sql.connect()
        try {
          await client.query('BEGIN')
          await client.query("SET LOCAL statement_timeout = '5s'")
          await client.query("SET LOCAL idle_in_transaction_session_timeout = '45s'")

          const { rows: current } = await client.query(
            `${selection}
              AND a.id = $2
              AND a.volumetrica_account_id = $3
              AND a.status = $4
              AND ${anchor} = $5::timestamptz
              AND a.user_id IS NOT DISTINCT FROM $6
            FOR UPDATE OF a SKIP LOCKED`,
            [String(EVAL_LIFESPAN_DAYS), candidate.id, vid, candidate.status,
              candidate.lifespan_anchor_exact, candidate.user_id],
          )
          if (current.length !== 1) {
            skippedChanged.push(candidate.id)
            continue
          }
          r = current[0]
          const size = Number(r.account_size) || 0
          const style: AccountStyle = r.account_style === 'street' ? 'street' : 'track'
          const target = size + getAccountRules(size as any, style).profitTarget

          const localReached = Math.max(Number(r.snap_balance) || 0, Number(r.snap_hwm) || 0)
          if (target > 0 && localReached >= target) {
            skippedPassed.push(r.id)
            continue
          }

          const live: any = await volumetrica
            .getAccount(vid, { retries: 0 })
            .catch((e: any) => ({ success: false, error: e?.message }))
          if (!live?.success || !live?.data) {
            failed.push({ id: r.id, error: `Vol account read failed: ${String(live?.error || live?.message || 'unknown').slice(0, 120)}` })
            continue
          }

          const data = live.data
          if (!matchesLiveAccountIdentity(data, vid, r.vol_header)
            || typeof data.balance !== 'number' || !Number.isFinite(data.balance)
            || data.statusFieldPresent !== true || typeof data.status !== 'number'
            || ![0, 1, 2, 4, 8].includes(data.status)) {
            failed.push({ id: r.id, error: 'Vol account read failed: invalid account identity, balance, or explicit status' })
            continue
          }
          volStatus = data.status
          if (target > 0 && data.balance >= target) {
            skippedPassed.push(r.id)
            continue
          }
          if (volStatus !== VOL_STATUS_INITIALIZED && volStatus !== VOL_STATUS_ENABLED && volStatus !== VOL_STATUS_DISABLED) {

            skippedVendorState.push({ id: r.id, volStatus })
            continue
          }

          if (volStatus !== VOL_STATUS_DISABLED) {
            const dis: any = await volumetrica
              .disableAccountOnce(vid, `Evaluation expired (${EVAL_LIFESPAN_DAYS}-day window)`)
              .catch((e: any) => ({ success: false, error: e?.message }))
            if (!dis?.success) {
              failed.push({ id: r.id, error: `Vol disable failed: ${String(dis?.error || dis?.message || 'unknown').slice(0, 120)} — will retry next run` })
              continue
            }
          }

          const updated = await client.query(
            `UPDATE accounts a SET status = 'disabled', updated_at = NOW()
              WHERE a.id = $1 AND a.volumetrica_account_id = $2
                AND a.status = $3 AND ${anchor} = $4::timestamptz
              RETURNING a.id`,
            [r.id, vid, r.status, r.lifespan_anchor_exact],
          )
          if (updated.rows.length !== 1) throw new Error('Local expiry state changed before commit')
          await client.query('COMMIT')
          committed = true
        } finally {
          if (!committed) await client.query('ROLLBACK').catch(() => undefined)
          client.release()
        }

        expired.push(r.id)
        if (r.user_id) affectedUsers.add(String(r.user_id))

        try {
          const lifespanAnchor = toIsoTimestamp(r.lifespan_anchor)
          const { fired } = await recordLifecycleEventForCycle({
            accountId: r.id,
            eventType: 'eval_expired',
            provider: 'volumetrica',
            cycleStartedAt: lifespanAnchor,
            payload: {
              handler: 'volumetrica-eval-expiry',
              lifespanDays: EVAL_LIFESPAN_DAYS,
              lifespanAnchor,
              localStatusBefore: r.status,
              volStatusBefore: volStatus,
            },
          })
          if (fired && r.user_id) {
            const owner = await getUserById(String(r.user_id)).catch(() => null)
            if (owner) {
              await sendEvaluationExpiredEmail(
                owner.email,
                owner.name,
                String(r.vol_header || r.id),
                {
                  accountSize: Number(r.account_size) || null,
                  accountStyle: r.account_style ?? null,
                  billingStyle: r.billing_style ?? null,
                  lifespanDays: EVAL_LIFESPAN_DAYS,
                  provider: 'volumetrica',
                },
              )
            }
          }
        } catch (err: any) {
          console.error("[volumetrica-eval-expiry] expiry email failed for [volumetrica-eval-expiry/route.ts:210]")
        }
      } catch (err: any) {
        failed.push({ id: candidate.id, error: err?.message || 'unknown' })
      }
    }

    for (const userId of Array.from(affectedUsers)) {
      await refreshUserBillingState(userId).catch((err: any) =>
        console.error('[volumetrica-eval-expiry] billing refresh failed for', userId, err?.message),
      )
    }

    const remaining = rows.length - processed
    console.log(
      `[volumetrica-eval-expiry] scanned=${rows.length} processed=${processed} expired=${expired.length} skippedPassed=${skippedPassed.length} skippedChanged=${skippedChanged.length} skippedVendorState=${skippedVendorState.length} failed=${failed.length} remaining=${remaining} users=${affectedUsers.size} ms=${Date.now() - t0}`,
    )
    return NextResponse.json({
      ok: true,
      scanned: rows.length,
      processed,
      expired,
      skippedPassed,
      skippedChanged,
      skippedVendorState,
      failed,
      remaining,
      lifespanDays: EVAL_LIFESPAN_DAYS,
      durationMs: Date.now() - t0,
    })
  } catch (err: any) {
    console.error('[volumetrica-eval-expiry] FATAL', err?.stack || err)

    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
