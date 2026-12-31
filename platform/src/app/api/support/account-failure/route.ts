import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserByEmail,
  getAccountsByUserId,
  getTradesByAccountId,
  getAccountLifecycleMarkers,
} from '@/lib/db'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { maybeGetTradeseaEligibility, maybeGetWealthchartsEligibility } from '@/lib/account-providers'
import { PAYOUT_RULES } from '@/lib/accountRules'
import { assessAccountFloor } from '@/lib/support-account-snapshot'
import {
  classifyFailure,
  resolveRuleContext,
  resolveBalanceContext,
  isDeadStatus,
  daysSince,
  FAILURE_CAUSE_LABEL,
  type FailureCause,
  type FailureLifecycleContext,
  type FailureActivityContext,
} from '@/lib/support-failure'
import { toSupportFailureDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const MAX_ACCOUNTS = 8

const MAX_TRADES = 200

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim().toLowerCase() || ''
  const accountIdParam = searchParams.get('accountId')?.trim() || ''
  const includeLive = searchParams.get('includeLive') === '1'

  if (!email) {
    return supportJson({ error: 'Pass ?email=trader@example.com' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const target = await getUserByEmail(email)
    if (!target) {
      return supportJson({ error: `No Pilot account found for ${email}` }, { status: 404 })
    }

    const allAccounts = await getAccountsByUserId(target.id)

    let accounts = allAccounts
    if (accountIdParam) {

      accounts = accounts.filter(a =>
        a.id === accountIdParam
        || a.volumetricaAccountId === accountIdParam
        || a.externalAccountId === accountIdParam)
      if (accounts.length === 0) {
        return supportJson({ error: `No account matching ${accountIdParam} on ${email}` }, { status: 404 })
      }
    } else if (!includeLive) {
      accounts = accounts.filter(a => isDeadStatus(a.status))
    }

    const liveCount = allAccounts.filter(a => !isDeadStatus(a.status)).length
    const deadCount = allAccounts.length - liveCount

    const matched = accounts.length
    accounts = accounts.slice(0, MAX_ACCOUNTS)
    const truncated = matched > accounts.length

    const nowMs = Date.now()
    const winningThreshold = PAYOUT_RULES.MIN_WINNING_DAY_PNL

    const markers = await getAccountLifecycleMarkers(accounts.map(a => a.id))

    const results = []
    for (const acc of accounts) {

      const floor = await assessAccountFloor(acc, null).catch((e: any) => {
        console.error('[SupportFailure] floor assessment failed:', e?.message || e)
        return null
      })

      const tradesea = await maybeGetTradeseaEligibility(acc, {}).catch(() => null)
      const wealthcharts = tradesea
        ? null
        : await maybeGetWealthchartsEligibility(acc, {}).catch(() => null)

      let tradingDays: number | null = null
      let winningDays: number | null = null
      let tradeCount: number | null = null
      if (tradesea) {
        tradingDays = tradesea.tradingDays
        winningDays = tradesea.winningDays
      } else if (wealthcharts) {
        tradingDays = wealthcharts.tradingDays
        winningDays = wealthcharts.winningDays
      } else {
        const vol = await computeCycleDayCount({
          accountId: acc.id,
          volAccountId: acc.volumetricaAccountId,

          cycleStartDt: undefined,
          cycleStartIso: undefined,
          winningPnlMin: winningThreshold,
        }).catch((e: any) => {
          console.error('[SupportFailure] day count failed:', e?.message || e)
          return null
        })
        if (vol) {
          tradingDays = vol.tradingDays
          winningDays = vol.winningDays
          tradeCount = vol.tradeCount
        }
      }

      const trades = await getTradesByAccountId(acc.id, MAX_TRADES).catch(() => [])
      const lastTradeAt = trades[0]?.closedAt
        ? String(trades[0].closedAt instanceof Date ? trades[0].closedAt.toISOString() : trades[0].closedAt)
        : null
      const lastActivityAt = lastTradeAt || floor?.lastSampleAt || null
      if (tradeCount == null && trades.length > 0) tradeCount = trades.length

      const style = acc.accountStyle === 'street' ? 'street' : 'track'
      const isEvaluation = String(acc.accountType ?? '').toLowerCase() === 'evaluation'
      const rules = resolveRuleContext({
        accountSize: Number(acc.accountSize) || 0,
        style,
        billingStyle: acc.billingStyle,
        accountType: acc.accountType,

        usesEodDrawdown: floor?.usesEodDrawdown ?? (style === 'street'),
      })

      const balance = resolveBalanceContext({
        startingBalance: Number(acc.accountSize) || 0,
        currentBalance: floor?.currentBalance ?? null,
        peakBalance: floor?.peakBalance ?? null,
        profitTarget: rules.profitTarget,
        isEvaluation,
      })

      const mark = markers.get(acc.id)
      const lifecycle: FailureLifecycleContext = {
        status: acc.status ?? null,
        createdAt: acc.createdAt ?? null,

        failedAt: acc.failedAt ?? null,
        resetCount: acc.resetCount ?? null,
        resetEligibleUntil: acc.resetEligibleUntil ?? null,
        provisioningStatus: acc.provisioningStatus ?? null,
        provisioningError: acc.provisioningError ?? null,

        inactivityClosedAt: mark?.inactivityClosedAt ?? null,
        refundedAt: mark?.refundedAt ?? null,
        adminReactivatedAt: mark?.adminReactivatedAt ?? null,
        grantedBy: mark?.grantedBy ?? null,
        grantReason: mark?.grantReason ?? null,
      }

      const activity: FailureActivityContext = {
        tradingDays,
        winningDays,
        tradeCount,
        lastActivityAt,
        daysSinceLastActivity: daysSince(lastActivityAt, nowMs),
      }

      const verdict = classifyFailure({
        lifecycle,
        drawdown: floor?.assessment ?? null,
        balance,
        activity,
        rules,
      })

      results.push(
        toSupportFailureDto(
          acc,
          { ...verdict, rules, balance, activity, lifecycle, drawdown: floor?.assessment ?? null },
          FAILURE_CAUSE_LABEL[verdict.cause as FailureCause] ?? verdict.cause,
        ),
      )
    }

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.account_failure',
      targetUserId: target.id,
      targetEmail: target.email,
      targetAccountId: accountIdParam || null,
      result: 'success',
      detail: `accounts=${results.length} causes=${results.map(r => r.cause).join(',') || 'none'}`,
    })

    return supportJson({
      ok: true,
      email: target.email,
      accountsExamined: results.length,
      accountsMatched: matched,
      truncated,
      liveCount,
      deadCount,
      includeLive: includeLive || !!accountIdParam,
      accounts: results,
      note: 'Cause is CLASSIFIED from evidence, not read off accounts.status — that column is also written by admin force-fail, the 14-day inactivity forfeiture and the Rithmic "Done for Day" mirror, so it cannot distinguish a blown account from a forfeited one. Read each row\'s `confidence`: only "proven" rests on a provider sample at or below the floor (or the provider\'s own liquidation report). Day counts here are LIFETIME — the cycle-scoped figure the payout gate enforces is on /account-diagnostics.',
    })
  } catch (error: any) {
    console.error('[SupportFailure] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.account_failure',
      targetEmail: email,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failure report failed' }, { status: 500 })
  }
}
