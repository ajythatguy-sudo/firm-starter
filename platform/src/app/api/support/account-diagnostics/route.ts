import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserByEmail,
  getAccountsByUserId,
  getLastPaidPayoutDate,
  getLastRequestedPayoutDate,
} from '@/lib/db'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { maybeGetTradeseaEligibility, maybeGetWealthchartsEligibility } from '@/lib/account-providers'
import { bucketizeByCalendar, bucketizeBySession, sessionDateOf, epochOf } from '@/lib/cme-sessions'
import { PAYOUT_RULES } from '@/lib/accountRules'
import { toSupportAccountDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const MAX_ACCOUNTS = 10

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim().toLowerCase() || ''
  const accountIdParam = searchParams.get('accountId')?.trim() || ''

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

      accounts = accounts.filter(a => a.id === accountIdParam || a.volumetricaAccountId === accountIdParam)
      if (accounts.length === 0) {
        return supportJson({ error: `No account matching ${accountIdParam} on ${email}` }, { status: 404 })
      }
    }

    const matched = accounts.length
    accounts = accounts.slice(0, MAX_ACCOUNTS)
    const truncated = matched > accounts.length

    const threshold = PAYOUT_RULES.MIN_WINNING_DAY_PNL

    const results = []
    for (const acc of accounts) {

      const lastRequested = await getLastRequestedPayoutDate(acc.id).catch(() => null)
      const lastPaid = await getLastPaidPayoutDate(acc.id).catch(() => null)
      const lastResetDate = lastRequested || lastPaid
      const cycleStartIso = lastResetDate || acc.createdAt || undefined
      const cycleStartDt = cycleStartIso
        ? new Date(cycleStartIso).toISOString().split('T')[0]
        : undefined

      const tradesea = await maybeGetTradeseaEligibility(acc, {
        cycleStartUtc: lastResetDate || undefined,
      }).catch(() => null)
      const wealthcharts = tradesea
        ? null
        : await maybeGetWealthchartsEligibility(acc, {
            cycleStartUtc: lastResetDate || undefined,
          }).catch(() => null)

      let counted: { tradingDays: number; winningDays: number; source: string; tradeCount: number; trades: any[] } | null = null
      if (tradesea) {
        counted = {
          tradingDays: tradesea.tradingDays,
          winningDays: tradesea.winningDays,
          source: 'tradesea',
          tradeCount: 0,
          trades: [],
        }
      } else if (wealthcharts) {
        counted = {
          tradingDays: wealthcharts.tradingDays,
          winningDays: wealthcharts.winningDays,
          source: 'wealthcharts',
          tradeCount: 0,
          trades: [],
        }
      } else {
        const vol = await computeCycleDayCount({
          accountId: acc.id,
          volAccountId: acc.volumetricaAccountId,
          cycleStartDt,
          cycleStartIso,
          winningPnlMin: threshold,
        }).catch((e: any) => {
          console.error('[SupportDiagnostics] day count failed:', e?.message || e)
          return null
        })
        counted = vol
          ? { tradingDays: vol.tradingDays, winningDays: vol.winningDays, source: vol.source, tradeCount: vol.tradeCount, trades: vol.trades }
          : null
      }

      const trades: any[] = counted?.trades ?? []
      const breakdownAvailable = trades.length > 0
      const calendar = bucketizeByCalendar(trades, threshold)
      const session = bucketizeBySession(trades, threshold)

      let straddleCount = 0
      for (const t of trades) {
        const ep = epochOf(t?.closedAt) ?? epochOf(t?.openedAt)
        if (ep == null) continue
        const attr = sessionDateOf(ep)
        if (attr.calendarDate !== attr.sessionDate) straddleCount++
      }

      const tradingOverride = typeof acc.tradingDaysOverride === 'number' ? acc.tradingDaysOverride : null
      const winningOverride = typeof acc.winningDaysOverride === 'number' ? acc.winningDaysOverride : null

      results.push({
        account: toSupportAccountDto(acc),
        threshold,
        cycleStartedAt: cycleStartIso ?? null,
        cycleAnchor: lastRequested ? 'last_payout_request' : lastPaid ? 'last_paid_payout' : 'account_created',

        authoritative: {
          tradingDays: Math.max(counted?.tradingDays ?? 0, tradingOverride ?? 0),
          winningDays: Math.max(counted?.winningDays ?? 0, winningOverride ?? 0),
          source: counted?.source ?? 'empty',
          tradeCount: counted?.tradeCount ?? 0,
        },

        breakdownAvailable,

        calendar: breakdownAvailable
          ? { tradingDays: calendar.length, winningDays: calendar.filter(b => b.isWinningDay).length }
          : null,

        session: breakdownAvailable
          ? { tradingDays: session.length, winningDays: session.filter(b => b.isWinningDay).length }
          : null,
        straddleCount: breakdownAvailable ? straddleCount : null,

        overrides: {
          tradingDaysOverride: tradingOverride,
          winningDaysOverride: winningOverride,
        },
      })
    }

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.account_diagnostics',
      targetUserId: target.id,
      targetEmail: target.email,
      targetAccountId: accountIdParam || null,
      result: 'success',
      detail: `accounts=${results.length}`,
    })

    return supportJson({
      ok: true,
      email: target.email,
      accountsExamined: results.length,
      accountsMatched: matched,
      truncated,
      accounts: results,
      note: 'Counts are for the CURRENT payout cycle (anchored on the last payout request, else the last paid payout, else account creation) — not lifetime. calendar = grouped by Chicago calendar date of trade exit (what the trader sees). session = grouped by CME session date; a close at/after 16:00 CT rolls into the NEXT session date. The system counts SESSION days, and straddleCount is usually the whole explanation. Tradesea and WealthCharts accounts report counts only — breakdownAvailable is false for them.',
    })
  } catch (error: any) {
    console.error('[SupportDiagnostics] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.account_diagnostics',
      targetEmail: email,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Diagnostics failed' }, { status: 500 })
  }
}
