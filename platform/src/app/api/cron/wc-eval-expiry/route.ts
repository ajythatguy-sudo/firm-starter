import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  getAccountByIdStrict,
  setWealthchartsAccountStatusExact,
  deactivateWealthchartsSeatIfIdle,
  refreshUserBillingState,
  getLatestWealthchartsSnapshot,
  recordLifecycleEventForCycle,
  getUserById,
} from '@/lib/db'
import * as wc from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { getAccountRules, type AccountStyle } from '@/lib/accountRules'
import { sendEvaluationExpiredEmail } from '@/lib/email'
import { EVAL_LIFESPAN_DAYS, evalLifespanAnchorSql, evalLifespanAnchorIso, evalLifespanDeadlineIso, toIsoTimestamp } from '@/lib/eval-lifespan'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const EXPIRABLE_LOCAL_STATUSES = new Set([
  'active',
  'awaiting_agreement',
  'provisioning',
  'initialized',
])

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  try {
    await ensureSchema()
    const { rows } = await sql.query(
      `SELECT id, external_account_id, external_user_id,
              volumetrica_account_id, user_id, account_size, account_style,
              billing_style, status,
              ${evalLifespanAnchorSql()} AS lifespan_anchor
         FROM accounts
        WHERE provider = 'wealthcharts'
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
    const affectedUsers = new Set<string>()

    for (const r of rows) {
      try {
        const vendorAccountId = String(r.external_account_id ?? '').trim()
        if (!vendorAccountId) {
          failed.push({ id: r.id, error: 'Stored WealthCharts account ID is empty' })
          continue
        }

        const size = Number(r.account_size) || 0
        const style: AccountStyle = r.account_style === 'street' ? 'street' : 'track'
        const target = size + getAccountRules(size as any, style).profitTarget
        const snap = await getLatestWealthchartsSnapshot(vendorAccountId).catch(() => null)
        const reached = snap ? Math.max(snap.balance ?? 0, snap.peakBalance ?? 0) : 0
        if (target > 0 && reached >= target) {
          skippedPassed.push(r.id)
          continue
        }

        const transition = await withWealthchartsAccountMutationLease(
          vendorAccountId,
          async (): Promise<
            | { kind: 'expired'; userId: string }
            | { kind: 'skipped_passed' }
            | { kind: 'failed'; error: string }
          > => {

            const current = await getAccountByIdStrict(String(r.id))
            const expectedUserId = String(r.user_id ?? '').trim()
            const expectedExternalUserId = String(r.external_user_id ?? '').trim()
            if (
              !current
              || current.id !== String(r.id)
              || !expectedUserId
              || current.userId !== expectedUserId
              || current.provider !== 'wealthcharts'
              || current.accountType !== 'evaluation'
              || current.externalAccountId !== vendorAccountId
              || current.volumetricaAccountId !== `wealthcharts:${vendorAccountId}`
              || String(r.volumetrica_account_id ?? '') !== `wealthcharts:${vendorAccountId}`
              || !expectedExternalUserId
              || current.externalUserId !== expectedExternalUserId
              || current.status !== String(r.status ?? '')
              || !EXPIRABLE_LOCAL_STATUSES.has(current.status)
              || evalLifespanAnchorIso(current) !== toIsoTimestamp(r.lifespan_anchor)
              || Date.parse(evalLifespanDeadlineIso(current)) >= Date.now()
            ) {
              return {
                kind: 'failed',
                error: 'Local WealthCharts identity, status, or evaluation cycle changed before expiry',
              }
            }

            const finalSnapshot = await getLatestWealthchartsSnapshot(vendorAccountId)
            if (
              !finalSnapshot
              || String(finalSnapshot.externalAccountId ?? '').trim() !== vendorAccountId
            ) {
              return {
                kind: 'failed',
                error: 'Current WealthCharts balance evidence is unavailable or mismatched',
              }
            }
            const finalReached = Math.max(
              finalSnapshot.balance ?? 0,
              finalSnapshot.peakBalance ?? 0,
            )
            const finalSize = Number(current.accountSize) || 0
            const finalStyle: AccountStyle = current.accountStyle === 'street'
              ? 'street'
              : 'track'
            const finalTarget = finalSize
              + getAccountRules(finalSize, finalStyle).profitTarget
            if (finalTarget > 0 && finalReached >= finalTarget) {
              return { kind: 'skipped_passed' }
            }

            const disabled = await wc.applyWcAccountChangesWithLeaseHeld(
              vendorAccountId,
              { accountStatus: 'disabled' },
              'eval-expiry',
            )
            if (!disabled.ok) {
              return { kind: 'failed', error: disabled.error }
            }

            const committed = await setWealthchartsAccountStatusExact({
              accountId: current.id,
              userId: current.userId,
              externalAccountId: vendorAccountId,
              externalUserId: expectedExternalUserId,
              expectedStatus: current.status,
              nextStatus: 'disabled',
            })
            if (!committed) {
              return {
                kind: 'failed',
                error: 'Local status changed during expiry; manual reconciliation required',
              }
            }
            return { kind: 'expired', userId: current.userId }
          },
        )

        if (transition.kind === 'skipped_passed') {
          skippedPassed.push(r.id)
          continue
        }
        if (transition.kind === 'failed') {
          failed.push({ id: r.id, error: transition.error })
          continue
        }
        expired.push(r.id)
        affectedUsers.add(transition.userId)

        try {
          const lifespanAnchor = toIsoTimestamp(r.lifespan_anchor)
          const { fired } = await recordLifecycleEventForCycle({
            accountId: r.id,
            eventType: 'eval_expired',
            provider: 'wealthcharts',
            cycleStartedAt: lifespanAnchor,
            payload: {
              handler: 'wc-eval-expiry',
              lifespanDays: EVAL_LIFESPAN_DAYS,
              lifespanAnchor,
            },
          })
          if (fired && r.user_id) {
            const owner = await getUserById(String(r.user_id)).catch(() => null)
            if (owner) {
              await sendEvaluationExpiredEmail(
                owner.email,
                owner.name,
                vendorAccountId,
                {
                  accountSize: Number(r.account_size) || null,
                  accountStyle: r.account_style ?? null,
                  billingStyle: r.billing_style ?? null,
                  lifespanDays: EVAL_LIFESPAN_DAYS,
                  provider: 'wealthcharts',
                },
              )
            }
          }
        } catch (err: any) {
          console.error("[wc-eval-expiry] expiry email failed for [wc-eval-expiry/route.ts:203]")
        }
      } catch (err: any) {
        failed.push({ id: r.id, error: err?.message || 'unknown' })
      }
    }

    for (const userId of Array.from(affectedUsers)) {
      try {
        await deactivateWealthchartsSeatIfIdle(userId)
        await refreshUserBillingState(userId)
      } catch (err: any) {
        console.error('[wc-eval-expiry] seat/billing refresh failed for', userId, err?.message)
      }
    }

    console.log(
      `[wc-eval-expiry] scanned=${rows.length} expired=${expired.length} skippedPassed=${skippedPassed.length} failed=${failed.length} users=${affectedUsers.size} ms=${Date.now() - t0}`,
    )
    return NextResponse.json({
      ok: true,
      scanned: rows.length,
      expired: expired.length,
      skippedPassed: skippedPassed.length,
      failed,
      lifespanDays: EVAL_LIFESPAN_DAYS,
    })
  } catch (err: any) {
    console.error('[wc-eval-expiry] FATAL', err?.stack || err)

    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
