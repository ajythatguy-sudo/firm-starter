import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  listAccountsByProvider,
  getAccountByIdStrict,
  getUserById,
  getLatestWealthchartsSnapshot,
  wealthchartsBlowupLatched,
  recordLifecycleEvent,
  deactivateWealthchartsSeatIfIdle,
  reactivateRestoredWealthchartsSeats,
  listWealthchartsAccountsNeedingWcEnable,
  markWealthchartsEnableReconciled,
  wealthchartsEnableReconcileMarkerAt,
  listWealthchartsUsersWithIdleSeat,
  listWealthchartsFailedLoopAccountsToDisable,
  clearWealthchartsEnableReconcileMarker,
  setWealthchartsAccountFailedWithResetWindowExact,
  refreshUserBillingState,
  type WcSnapshotLatest,
} from '@/lib/db'
import { handleEvaluationPassed, sendFundedBreachEmail } from '@/lib/auto-activate'
import { sendEvaluationFailedEmail } from '@/lib/email'
import { getAccountRules, type AccountStyle } from '@/lib/accountRules'
import {
  applyWcAccountChangesWithLeaseHeld,
  wcAccountUsesEodDrawdown,
} from '@/lib/wealthcharts'
import { getCaseVendorAuthoritySnapshot } from '@/lib/case-vendor-hold-ledger'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { wealthchartsProviderAccountStatusForLocalWinner } from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const LIVE_STATUSES = new Set(['active', 'awaiting_agreement'])

const WC_ENABLE_RECONCILE_CAP = 25

const WC_SEAT_DISABLE_CAP = 25

const WC_DISABLE_RECONCILE_CAP = 25

type WcLifecycleLeaseCandidate = {
  id: string
  userId: string
  externalAccountId: string
}

async function readExactWcLifecycleCandidate(
  candidate: WcLifecycleLeaseCandidate,
  allowedStatuses: readonly string[],
) {
  const current = await getAccountByIdStrict(candidate.id)
  if (
    !current
    || current.userId !== candidate.userId
    || current.provider !== 'wealthcharts'
    || current.externalAccountId !== candidate.externalAccountId
    || current.volumetricaAccountId !== `wealthcharts:${candidate.externalAccountId}`
    || current.externalUserId !== `pf-${candidate.userId}`.slice(0, 64)
    || !allowedStatuses.includes(current.status)
  ) return null
  return current
}

async function ensureWcAccountStatusWithLeaseHeld(
  externalAccountId: string,
  desired: 'enabled' | 'disabled',
): Promise<boolean> {
  const applied = await applyWcAccountChangesWithLeaseHeld(
    externalAccountId,
    { accountStatus: desired },
    'wc-lifecycle',
  )
  return applied.ok
}

function wcBlownReason(
  snap: WcSnapshotLatest,
  account: {
    accountType?: string | null
    accountSize?: number | string | null
    accountStyle?: string | null

    billingStyle?: string | null
    createdAt?: string | null
  },
): 'blownup' | 'balance_floor' | null {

  if (snap.wcStatus === 'blownup') return 'blownup'

  if (typeof snap.balance === 'number' && Number.isFinite(snap.balance)) {
    const size = Number(account.accountSize) || 0
    const style: AccountStyle = account.accountStyle === 'street' ? 'street' : 'track'
    if (size > 0) {
      const maxDrawdown = getAccountRules(size, style).maxDrawdown
      let floor: number | null

      if (wcAccountUsesEodDrawdown(style, { billingStyle: account.billingStyle, createdAt: account.createdAt })) {

        floor = size - maxDrawdown
      } else if (typeof snap.peakBalance === 'number' && Number.isFinite(snap.peakBalance)) {

        floor = snap.peakBalance - maxDrawdown
      } else {
        floor = null
      }
      if (floor != null && maxDrawdown > 0 && snap.balance <= floor) return 'balance_floor'
    }
  }

  return null
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  try {
    await ensureSchema()
    const accounts = await listAccountsByProvider('wealthcharts')

    const blewUp: string[] = []
    const passed: string[] = []
    const errors: Array<{ id: string; error: string }> = []
    const affectedUsers = new Set<string>()

    for (const a of accounts) {
      try {
        if (!a.externalAccountId) continue

        if (
          a.accountType === 'funded'
          && a.fundedEvalAccountId
          && a.provisioningStatus === 'completed'
          && a.wcHandoffNoticeState === 'pending'
          && !a.welcomeEmailSentAt
          && LIVE_STATUSES.has(a.status)
        ) {
          const notice = await handleEvaluationPassed(a.fundedEvalAccountId)
          if (!notice.success) {
            errors.push({
              id: a.id,
              error: notice.error || 'funded activation notice retry failed',
            })
          }
        }

        if (a.accountType === 'evaluation' && a.status === 'passed') {
          const res = await handleEvaluationPassed(a.id)
          if (res.success) passed.push(a.id)
          else errors.push({ id: a.id, error: res.error || 'pass retry failed' })
          continue
        }

        if (!LIVE_STATUSES.has(a.status)) continue
        const snap = await getLatestWealthchartsSnapshot(a.externalAccountId).catch(() => null)

        const latched = await wealthchartsBlowupLatched(a.externalAccountId).catch(() => false)
        const blownReason: 'blownup' | 'balance_floor' | null =
          latched ? 'blownup' : snap ? wcBlownReason(snap, a) : null
        if (blownReason) {
          const fenced = await withWealthchartsAccountMutationLease(
            a.externalAccountId,
            async () => {

              const current = await readExactWcLifecycleCandidate(
                {
                  id: a.id,
                  userId: String(a.userId),
                  externalAccountId: a.externalAccountId!,
                },
                ['active', 'awaiting_agreement'],
              )
              if (!current) return { kind: 'skipped' as const }
              const authority = await getCaseVendorAuthoritySnapshot(current.userId)
              if (!authority || authority.caseFrozenAt != null) {
                return { kind: 'skipped' as const }
              }
              const [freshSnapshot, freshLatched] = await Promise.all([
                getLatestWealthchartsSnapshot(a.externalAccountId!).catch(() => null),
                wealthchartsBlowupLatched(a.externalAccountId!).catch(() => false),
              ])
              const freshReason: 'blownup' | 'balance_floor' | null = freshLatched
                ? 'blownup'
                : freshSnapshot ? wcBlownReason(freshSnapshot, current) : null
              if (!freshReason) return { kind: 'skipped' as const }

              if (!await ensureWcAccountStatusWithLeaseHeld(
                a.externalAccountId!,
                'disabled',
              )) {
                return {
                  kind: 'error' as const,
                  error: 'wc blowup account-disable was not exactly confirmed',
                }
              }
              const failed = await setWealthchartsAccountFailedWithResetWindowExact({
                accountId: current.id,
                userId: current.userId,
                externalAccountId: a.externalAccountId!,
                externalUserId: String(current.externalUserId),
                expectedStatus: current.status as 'active' | 'awaiting_agreement',
              })
              if (!failed) {

                const winner = await getAccountByIdStrict(current.id)
                const exactWinner = winner
                  && winner.userId === current.userId
                  && winner.provider === 'wealthcharts'
                  && winner.externalAccountId === a.externalAccountId
                  && winner.volumetricaAccountId === `wealthcharts:${a.externalAccountId}`
                  && winner.externalUserId === current.externalUserId
                const desired = exactWinner
                  ? wealthchartsProviderAccountStatusForLocalWinner(winner.status)
                  : null
                if (
                  desired
                  && !await ensureWcAccountStatusWithLeaseHeld(
                    a.externalAccountId!,
                    desired,
                  )
                ) {
                  return {
                    kind: 'error' as const,
                    error: `wc blowup local CAS lost and ${desired} compensation was not confirmed`,
                  }
                }
                return {
                  kind: 'error' as const,
                  error: desired
                    ? 'wc blowup exact local failure CAS lost; provider converged to winner'
                    : 'wc blowup exact local failure CAS lost with unknown identity/status; manual reconciliation required',
                }
              }
              return { kind: 'failed' as const, account: failed, reason: freshReason }
            },
          )
          if (fenced.kind === 'error') {
            errors.push({ id: a.id, error: fenced.error })
            continue
          }
          if (fenced.kind === 'skipped') continue

          const failureReason = fenced.reason === 'blownup'
            ? 'WealthCharts auto-liquidation (blownup)'
            : 'WealthCharts auto-liquidation (balance below liquidation floor)'
          if (fenced.account.accountType === 'evaluation') {
            const owner = await getUserById(fenced.account.userId)
            if (owner?.email) {
              await sendEvaluationFailedEmail(
                owner.email,
                owner.name,
                fenced.account.volumetricaAccountId,
                failureReason,
                {
                  accountLocalId: fenced.account.id,
                  accountSize: fenced.account.accountSize,
                  billingStyle: fenced.account.billingStyle ?? 'standard',
                  resetEligibleUntil: fenced.account.resetEligibleUntil ?? null,
                  accountStyle: fenced.account.accountStyle ?? null,
                  accountType: fenced.account.accountType ?? null,
                  splitBasisAt: fenced.account.splitBasisAt ?? null,
                  createdAt: fenced.account.createdAt ?? null,
                },
                fenced.account.provider,
              ).catch((err: any) => console.error("[wc-lifecycle] eval failure email error [wc-lifecycle/route.ts:270]"))
            }
          } else {
            await recordLifecycleEvent({
              accountId: fenced.account.id,
              eventType: 'funded_breached',
              provider: 'wealthcharts',
              payload: { handler: 'wc-lifecycle', reason: fenced.reason },
            })

            await sendFundedBreachEmail(
              fenced.account.id,
              failureReason,
            ).catch((err: any) => console.error("[wc-lifecycle] sendFundedBreachEmail error [wc-lifecycle/route.ts:283]"))
          }
          affectedUsers.add(fenced.account.userId)
          blewUp.push(fenced.account.id)
          continue
        }

        if (a.accountType === 'evaluation' && a.status === 'active') {
          const size = Number(a.accountSize) || 0
          const style: AccountStyle = a.accountStyle === 'street' ? 'street' : 'track'
          const target = size + getAccountRules(size as any, style).profitTarget
          const reached = snap ? Math.max(snap.balance ?? 0, snap.peakBalance ?? 0) : 0
          if (target > 0 && reached >= target) {
            const res = await handleEvaluationPassed(a.id)
            if (res.success) passed.push(a.id)
            else errors.push({ id: a.id, error: res.error || 'pass handler failed' })
          }
        }
      } catch (err: any) {
        errors.push({ id: a.id, error: err?.message || 'unknown' })
      }
    }

    for (const userId of Array.from(affectedUsers)) {
      try {
        await deactivateWealthchartsSeatIfIdle(userId)
        await refreshUserBillingState(userId)
      } catch (err: any) {
        console.error('[wc-lifecycle] seat/billing refresh failed for', userId, err?.message)
      }
    }

    try {
      await reactivateRestoredWealthchartsSeats(t0 + 20_000)
    } catch (err: any) {
      console.error('[wc-lifecycle] seat self-heal sweep failed', err?.message)
    }

    const wcReEnabled: string[] = []
    const wcFailedRecurring: string[] = []
    const wcEnableSkipped: Array<{ id: string; reason: string }> = []
    const wcFailedUsers = new Set<string>()

    const WC_RECURRENCE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
    try {
      const candidates = await listWealthchartsAccountsNeedingWcEnable(WC_ENABLE_RECONCILE_CAP)
      for (const c of candidates) {

        if (Date.now() - t0 > 45_000) {
          wcEnableSkipped.push({ id: c.id, reason: 'tick budget exhausted' })
          continue
        }
        try {
          await withWealthchartsAccountMutationLease(
            c.externalAccountId,
            async () => {

              const current = await readExactWcLifecycleCandidate(
                c,
                ['active', 'awaiting_agreement'],
              )
              if (!current) {
                wcEnableSkipped.push({ id: c.id, reason: 'exact local identity/status changed before reconcile' })
                return
              }
              const authority = await getCaseVendorAuthoritySnapshot(c.userId)
              if (!authority || authority.caseFrozenAt != null) {
                wcEnableSkipped.push({ id: c.id, reason: 'case authority blocks WC reconcile' })
                return
              }

              const snap = await getLatestWealthchartsSnapshot(c.externalAccountId)
                .catch(() => null)
              const stillBlown = snap ? wcBlownReason(snap, current) : null
              const size = Number(current.accountSize) || 0
              const styleGuard: AccountStyle = current.accountStyle === 'street'
                ? 'street'
                : 'track'
              const dd = size > 0
                ? getAccountRules(size as any, styleGuard).maxDrawdown
                : 0
              const provablyHealthy =
                !stillBlown && !!snap && typeof snap.balance === 'number' &&
                typeof snap.peakBalance === 'number' && dd > 0 &&
                snap.balance > snap.peakBalance - dd
              const markerAt = await wealthchartsEnableReconcileMarkerAt(
                c.externalAccountId,
              ).catch(() => null)
              const recurrence = !!markerAt
                && Date.now() - markerAt.getTime() < WC_RECURRENCE_WINDOW_MS

              if (stillBlown || recurrence) {
                if (provablyHealthy) {
                  wcEnableSkipped.push({ id: c.id, reason: `recurring WC liquidation but balance ${snap!.balance} above peak−maxDrawdown ${snap!.peakBalance! - dd} — WC/our-data disagree; needs admin review (no auto-fail, no re-enable)` })
                  return
                }

                if (!await ensureWcAccountStatusWithLeaseHeld(
                  c.externalAccountId,
                  'disabled',
                )) {
                  errors.push({ id: c.id, error: 'wc recurring account-disable was not exactly confirmed' })
                  return
                }
                const failed = await setWealthchartsAccountFailedWithResetWindowExact({
                  accountId: current.id,
                  userId: current.userId,
                  externalAccountId: c.externalAccountId,
                  externalUserId: String(current.externalUserId),
                  expectedStatus: current.status as 'active' | 'awaiting_agreement',
                })
                if (!failed) {
                  errors.push({ id: c.id, error: 'wc recurring exact local failure CAS lost after provider disable' })
                  return
                }
                if (current.accountType === 'funded') {
                  await recordLifecycleEvent({
                    accountId: current.id,
                    eventType: 'funded_breached',
                    provider: 'wealthcharts',
                    payload: { handler: 'wc-lifecycle-reenable-loop', reason: stillBlown || 'recurring-blownup-after-reenable' },
                  }).catch(() => {})
                }
                wcFailedUsers.add(current.userId)
                wcFailedRecurring.push(current.id)
                return
              }

              if (
                snap
                && typeof snap.balance === 'number'
                && typeof snap.peakBalance === 'number'
                && dd > 0
                && snap.balance <= snap.peakBalance - dd
              ) {
                wcEnableSkipped.push({ id: c.id, reason: `balance ${snap.balance} at/below peak−maxDrawdown ${snap.peakBalance - dd} — possible genuine liquidation above the EOD lowest floor; needs admin account-op` })
                return
              }
              if (!await ensureWcAccountStatusWithLeaseHeld(
                c.externalAccountId,
                'enabled',
              )) {
                errors.push({ id: c.id, error: 'wc enable-reconcile was not exactly confirmed' })
                return
              }
              await markWealthchartsEnableReconciled(c.externalAccountId)
              wcReEnabled.push(c.id)
            },
          )
        } catch (err: any) {
          errors.push({ id: c.id, error: `wc enable-reconcile threw: ${err?.message || 'unknown'}` })
        }
      }

      for (const userId of Array.from(wcFailedUsers)) {
        try {
          await deactivateWealthchartsSeatIfIdle(userId)
          await refreshUserBillingState(userId)
        } catch (err: any) {
          console.error('[wc-lifecycle] fail-recurring seat/billing refresh failed for', userId, err?.message)
        }
      }
      if (wcFailedRecurring.length) {
        console.warn("[wc-lifecycle] wc recurring-liquidation FAILED (leave-failed, owner 2026-07-21) [wc-lifecycle/route.ts:446]")
      }
      if (wcEnableSkipped.length) {
        console.warn("[wc-lifecycle] wc enable-reconcile skipped (need human review) [wc-lifecycle/route.ts:449]")
      }
    } catch (err: any) {
      console.error('[wc-lifecycle] wc enable-reconcile sweep failed', err?.message)
    }

    const wcAcctsDisabled: string[] = []
    try {
      const stale = await listWealthchartsFailedLoopAccountsToDisable(WC_DISABLE_RECONCILE_CAP)
      for (const s of stale) {
        if (Date.now() - t0 > 48_000) break
        try {
          await withWealthchartsAccountMutationLease(
            s.externalAccountId,
            async () => {
              const current = await getAccountByIdStrict(s.id)
              if (
                !current
                || current.provider !== 'wealthcharts'
                || current.externalAccountId !== s.externalAccountId
                || current.volumetricaAccountId
                  !== `wealthcharts:${s.externalAccountId}`
                || current.status !== 'failed'
              ) return
              if (!await ensureWcAccountStatusWithLeaseHeld(
                s.externalAccountId,
                'disabled',
              )) {
                errors.push({ id: s.id, error: 'wc account-disable reconcile was not exactly confirmed' })
                return
              }

              await clearWealthchartsEnableReconcileMarker(s.externalAccountId)
              wcAcctsDisabled.push(s.id)
            },
          )
        } catch (err: any) {
          errors.push({ id: s.id, error: `wc account-disable reconcile threw: ${err?.message || 'unknown'}` })
        }
      }
      if (wcAcctsDisabled.length) {
        console.log("[wc-lifecycle] wc failed-loop accounts disabled on WC [wc-lifecycle/route.ts:490]")
      }
    } catch (err: any) {
      console.error('[wc-lifecycle] wc account-disable reconcile sweep failed', err?.message)
    }

    const wcSeatsDisabled: string[] = []
    try {
      const idleSeatUsers = await listWealthchartsUsersWithIdleSeat(WC_SEAT_DISABLE_CAP)
      for (const userId of idleSeatUsers) {
        if (Date.now() - t0 > 52_000) break
        try {
          const off = await deactivateWealthchartsSeatIfIdle(userId)
          await refreshUserBillingState(userId)
          if (off) wcSeatsDisabled.push(userId)
        } catch (err: any) {
          errors.push({ id: userId, error: `wc seat-disable threw: ${err?.message || 'unknown'}` })
        }
      }
      if (wcSeatsDisabled.length) {
        console.log("[wc-lifecycle] wc idle seats disabled [wc-lifecycle/route.ts:510]")
      }
    } catch (err: any) {
      console.error('[wc-lifecycle] wc seat-disable sweep failed', err?.message)
    }

    console.log(
      `[wc-lifecycle] scanned=${accounts.length} blewUp=${blewUp.length} passed=${passed.length} wcReEnabled=${wcReEnabled.length} wcFailedRecurring=${wcFailedRecurring.length} wcAcctsDisabled=${wcAcctsDisabled.length} wcSeatsDisabled=${wcSeatsDisabled.length} wcEnableSkipped=${wcEnableSkipped.length} errors=${errors.length} ms=${Date.now() - t0}`,
    )
    return NextResponse.json({ ok: true, scanned: accounts.length, blewUp: blewUp.length, passed: passed.length, wcReEnabled: wcReEnabled.length, wcFailedRecurring: wcFailedRecurring.length, wcAcctsDisabled: wcAcctsDisabled.length, wcSeatsDisabled: wcSeatsDisabled.length, wcEnableSkipped, errors })
  } catch (err: any) {
    console.error('[wc-lifecycle] FATAL', err?.stack || err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
