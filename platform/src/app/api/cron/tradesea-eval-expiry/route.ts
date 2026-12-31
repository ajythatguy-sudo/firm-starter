import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  setAccountStatus,
  getLatestTradeseaSnapshot,
  recordLifecycleEventForCycle,
} from '@/lib/db'
import { getAccountRules, type AccountStyle } from '@/lib/accountRules'
import { sendEvaluationExpiredEmail } from '@/lib/email'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { EVAL_LIFESPAN_DAYS, evalLifespanAnchorSql, toIsoTimestamp } from '@/lib/eval-lifespan'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const lifecycleDecision = getTradeseaReleaseDecision('eval_auto_transition')
  if (!lifecycleDecision.allowed) {
    console.log(
      `[tradesea-eval-expiry] blocked by release control: ${lifecycleDecision.reason}`,
    )
    return NextResponse.json({
      ok: true,
      blocked: true,
      reason: lifecycleDecision.reason,
      scanned: 0,
      expired: [],
      skippedPassed: [],
      failed: [],
      durationMs: 0,
    })
  }

  const t0 = Date.now()
  try {
    await ensureSchema()
    const { rows } = await sql.query(
      `SELECT id, external_account_id, user_id, account_size, account_style, billing_style,
              ${evalLifespanAnchorSql()} AS lifespan_anchor
         FROM accounts
        WHERE provider = 'tradesea'
          AND account_type = 'evaluation'
          AND status IN ('active', 'awaiting_agreement', 'provisioning', 'initialized')
          AND external_account_id IS NOT NULL
          AND ${evalLifespanAnchorSql()} < NOW() - ($1 || ' days')::interval
        ORDER BY ${evalLifespanAnchorSql()} ASC
        LIMIT 100`,
      [String(EVAL_LIFESPAN_DAYS)],
    )

    const expired: string[] = []
    const skippedPassed: string[] = []
    const failed: Array<{ id: string; error: string }> = []

    const ibId = process.env.RITHMIC_IB_ID || ''

    for (const r of rows) {
      try {

        const size = Number(r.account_size) || 0
        const style: AccountStyle = r.account_style === 'street' ? 'street' : 'track'
        const target = size + getAccountRules(size as any, style).profitTarget

        const snap = await getLatestTradeseaSnapshot(r.external_account_id)
        const reached = snap ? Math.max(snap.balance ?? 0, snap.peakBalance ?? 0) : 0
        if (target > 0 && reached >= target) {
          skippedPassed.push(r.id)
          continue
        }

        const ownerRows = r.user_id
          ? await sql.query(
            'SELECT email, name FROM users WHERE id = $1 LIMIT 1',
            [String(r.user_id)],
          )
          : null
        const ownerRow = ownerRows?.rows[0]
        const owner = ownerRow && typeof ownerRow.email === 'string' && ownerRow.email
          ? { email: ownerRow.email, name: String(ownerRow.name || '') }
          : null

        if (ibId) {
          try {
            const { shipAdminOp } = await import('@/lib/rithmic/admin-ops')
            const { modifyAccountStatus } = await import('@/lib/rithmic/composer')
            await shipAdminOp({
              releaseCapability: 'risk_containment_write',
              opType: 'eval_expiry_disable',
              account: { id: r.id, externalAccountId: r.external_account_id } as any,
              ops: [modifyAccountStatus(ibId, r.external_account_id, 'Inactive')],
              payload: { reason: `eval expired (${EVAL_LIFESPAN_DAYS}d)`, cron: 'tradesea-eval-expiry' },
            })
          } catch (err: any) {
            console.warn(`[tradesea-eval-expiry] vendor Inactive ship failed for ${r.id} (continuing — login expiry backstops): ${err?.message}`)
          }
        }

        await setAccountStatus(r.id, 'disabled')
        expired.push(r.id)

        try {
          const lifespanAnchor = toIsoTimestamp(r.lifespan_anchor)
          const { fired } = await recordLifecycleEventForCycle({
            accountId: r.id,
            eventType: 'eval_expired',
            provider: 'tradesea',
            cycleStartedAt: lifespanAnchor,
            payload: { handler: 'tradesea-eval-expiry', lifespanDays: EVAL_LIFESPAN_DAYS, lifespanAnchor },
          })
          if (fired && r.user_id) {
            if (owner) {
              await sendEvaluationExpiredEmail(
                owner.email,
                owner.name,
                r.external_account_id || r.id,
                {
                  accountSize: Number(r.account_size) || null,
                  accountStyle: r.account_style ?? null,
                  billingStyle: r.billing_style ?? null,
                  lifespanDays: EVAL_LIFESPAN_DAYS,
                  provider: 'tradesea',
                },
              )
            }
          }
        } catch (err: any) {
          console.error("[tradesea-eval-expiry] expiry email failed for [tradesea-eval-expiry/route.ts:133]")
        }
      } catch (err: any) {
        failed.push({ id: r.id, error: err?.message || 'unknown' })
      }
    }

    console.log(
      `[tradesea-eval-expiry] scanned=${rows.length} expired=${expired.length} skippedPassed=${skippedPassed.length} failed=${failed.length} ms=${Date.now() - t0}`,
    )
    return NextResponse.json({
      ok: true,
      scanned: rows.length,
      expired,
      skippedPassed,
      failed,
      durationMs: Date.now() - t0,
    })
  } catch (err: any) {

    console.error('[tradesea-eval-expiry] sweep failed:', err?.message || err)
    return NextResponse.json({ ok: false, error: err?.message || 'sweep failed' })
  }
}
