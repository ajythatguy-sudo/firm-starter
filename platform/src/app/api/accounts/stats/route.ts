import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, getAccountStatistics, getLastPaidPayoutDate, getLastRequestedPayoutDate, getCycleAnchorIso, getPayoutRequestsByUserId, getProviderCycleStartBalance } from '@/lib/db'
import { PAYOUT_RULES, streetAccountUsesEodDrawdown } from '@/lib/accountRules'
import { rateLimit } from '@/lib/rate-limit'
import * as volumetrica from '@/lib/volumetrica'
import { bucketizeBySession } from '@/lib/cme-sessions'
import { isTradesea, isWealthcharts, maybeGetTradeseaStats, maybeGetWealthchartsStats } from '@/lib/account-providers'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { isDemoAccount, buildDemoStats } from '@/lib/demo-data'
import { ensureFreshTrades } from '@/lib/trade-freshness'

export const dynamic = 'force-dynamic'

const VOL_STREET_EVAL_EOD_RULES_EFFECTIVE_MS = new Date('2026-07-05T00:00:00-07:00').getTime()

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, { maxRequests: 60, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const { searchParams } = new URL(request.url)
    const accountId = searchParams.get('accountId')

    if (!accountId) {
      return NextResponse.json({ error: 'Account ID required' }, { status: 400 })
    }

    const accounts = await getAccountsByUserId(payload.userId)
    const localAccount = accounts.find(a =>
      a.volumetricaAccountId === accountId
      || a.id === accountId
      || a.externalAccountId === accountId,
    )
    if (!localAccount) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    if (isDemoAccount(localAccount.volumetricaAccountId)) {
      const lastResetDate =
        (await getLastRequestedPayoutDate(localAccount.id)) ||
        (await getLastPaidPayoutDate(localAccount.id))
      return NextResponse.json(buildDemoStats(localAccount, { lastResetDate }))
    }

    const providerAnchor = await getCycleAnchorIso(localAccount).catch(() => null)
    const cycleAnchorForProvider =
      providerAnchor && providerAnchor !== localAccount.createdAt ? providerAnchor : null

    const tradeseaCycleStart = isTradesea(localAccount)
      ? await getProviderCycleStartBalance({
          accountId: localAccount.id,
          provider: 'tradesea',
          externalAccountId: localAccount.externalAccountId ?? null,
          accountSize: localAccount.accountSize,
        })
      : null
    const tradeseaResp = await maybeGetTradeseaStats(localAccount, {
      cycleStartUtc: cycleAnchorForProvider || undefined,
      cycleStartBalance: tradeseaCycleStart?.startBalance ?? null,
      cycleStartBalanceValidFromIso: tradeseaCycleStart?.balanceValidFromIso ?? null,
    })
    if (tradeseaResp) return NextResponse.json(tradeseaResp)

    const wealthchartsCycleStart = isWealthcharts(localAccount)
      ? await getProviderCycleStartBalance({
          accountId: localAccount.id,
          provider: 'wealthcharts',
          externalAccountId: localAccount.externalAccountId ?? null,
          accountSize: localAccount.accountSize,
        })
      : null
    const wealthchartsResp = await maybeGetWealthchartsStats(localAccount, {
      cycleStartUtc: cycleAnchorForProvider || undefined,
      cycleStartBalance: wealthchartsCycleStart?.startBalance ?? null,
      cycleStartBalanceValidFromIso: wealthchartsCycleStart?.balanceValidFromIso ?? null,
    })
    if (wealthchartsResp) return NextResponse.json(wealthchartsResp)

    const volAccountId = localAccount.volumetricaAccountId

    const lastRequestedDate = await getLastRequestedPayoutDate(localAccount.id)
    const lastPaidDate = await getLastPaidPayoutDate(localAccount.id)

    const lastResetDate = lastRequestedDate || lastPaidDate
    const cycleStartIso = (await getCycleAnchorIso(localAccount)) || localAccount.createdAt || undefined

    const hasPayoutAnchor = !!localAccount.cycleStartedAt || !!lastRequestedDate || !!lastPaidDate
    const cycleStartDt = cycleStartIso
      ? new Date(cycleStartIso).toISOString().split('T')[0]
      : undefined

    let volCycleIndeterminate = false
    if (lastRequestedDate || lastPaidDate) {
      const userPayouts = await getPayoutRequestsByUserId(payload.userId)

      const latestForAccount = userPayouts.find(p => p.accountId === localAccount.id)
      const resetConfirmed =
        latestForAccount != null
        && (latestForAccount.volResetFired === true
          || latestForAccount.volResetAt != null
          || latestForAccount.volResetState === 'verified')
      volCycleIndeterminate = !resetConfirmed
      if (volCycleIndeterminate) {
        console.warn(`[Stats] Account ${accountId}: latest payout ${latestForAccount?.id ?? '(row not readable)'} has NO confirmed Vol reset (state=${latestForAccount?.volResetState ?? 'none'}) — cycle P&L reported as INDETERMINATE`)
      }
    }

    const volStyleUsesEod = streetAccountUsesEodDrawdown(
      localAccount.accountStyle === 'street' ? 'street' : 'track',
      { billingStyle: localAccount.billingStyle, createdAt: localAccount.createdAt },
    )
    const volDrawdownMode: 'eod' | 'trailing' | null = (() => {
      if (!volStyleUsesEod) return 'trailing'

      if (localAccount.accountType === 'funded') return 'eod'
      const createdMs = new Date(localAccount.createdAt).getTime()

      if (!Number.isFinite(createdMs)) return null
      return createdMs >= VOL_STREET_EVAL_EOD_RULES_EFFECTIVE_MS ? 'eod' : 'trailing'
    })()

    const [accountResult, localStats, snapshotsResult] = await Promise.all([
      volumetrica.getAccount(volAccountId),
      getAccountStatistics(localAccount.id, cycleStartIso),
      volumetrica.getAccountDailySnapshots(volAccountId, cycleStartDt).catch(() => ({ success: false as const, data: undefined })),
    ])

    let snapTradingDays: number | null = null
    let snapWinningDays: number | null = null
    if (snapshotsResult.success && Array.isArray(snapshotsResult.data)) {
      if (snapshotsResult.data.length > 0) {
        const counts = volumetrica.countTradingAndWinningDays(
          snapshotsResult.data,
          PAYOUT_RULES.MIN_WINNING_DAY_PNL,
          cycleStartDt,
        )
        snapTradingDays = counts.tradingDays
        snapWinningDays = counts.winningDays
        console.log(`[Stats] Account ${accountId}: DailySnapshots: ${snapTradingDays} trading, ${snapWinningDays} winning from ${snapshotsResult.data.length} session-day snapshots (cycleStart=${cycleStartDt || 'none'})`)
      } else {

        snapTradingDays = 0
        snapWinningDays = 0
      }
    }

    await ensureFreshTrades(localAccount)

    const dayCount = await computeCycleDayCount({
      accountId: localAccount.id,
      volAccountId: volAccountId || null,
      cycleStartDt,
      cycleStartIso,
      winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
    })
    const tradesForCount = dayCount.trades
    console.log(`[Stats] Account ${accountId}: dayCount source=${dayCount.source} trades=${dayCount.tradeCount} TD=${dayCount.tradingDays} WD=${dayCount.winningDays} cycleStartDt=${cycleStartDt || '(none)'} cycleStartIso=${cycleStartIso || '(none)'} lastRequested=${lastRequestedDate || '(none)'} lastPaid=${lastPaidDate || '(none)'} accountCreatedAt=${localAccount.createdAt}`)

    if (lastPaidDate || lastRequestedDate) {
      const anchorMs = new Date(lastPaidDate || lastRequestedDate!).getTime()
      const recentlyPaid = Date.now() - anchorMs < 48 * 60 * 60 * 1000
      if (recentlyPaid) {
        console.log(`[Stats][PostPayoutTrace] account=${accountId} anchor=${lastPaidDate || lastRequestedDate} cycleStartDt=${cycleStartDt} dayCount.tradingDays=${dayCount.tradingDays} dayCount.winningDays=${dayCount.winningDays} dayCount.source=${dayCount.source} dayCount.tradeCount=${dayCount.tradeCount} override=${localAccount.tradingDaysOverride}/${localAccount.winningDaysOverride}`)
        for (const t of (dayCount.trades || []).slice(0, 30)) {
          const closedAt = (t as any).closedAt ?? (t as any).closed_at ?? (t as any).ClosedAt
          const netPnl = (t as any).netPnl ?? (t as any).net_pnl ?? (t as any).NetPnl
          const closedMs = closedAt ? new Date(closedAt).getTime() : null
          console.log(`  [Stats][PostPayoutTrace] closedAt=${closedAt} netPnl=${netPnl} postAnchor=${closedMs ? closedMs > anchorMs : 'n/a'}`)
        }
      }
    }

    const sessionBreakdown = bucketizeBySession(tradesForCount as any, PAYOUT_RULES.MIN_WINNING_DAY_PNL)

    const volSnapshotByDate: Record<string, number> = {}
    if (snapshotsResult?.success && Array.isArray(snapshotsResult.data)) {
      for (const s of snapshotsResult.data as any[]) {
        const date = String(s?.date ?? s?.Date ?? s?.snapshotDate ?? s?.SnapshotDate ?? '').slice(0, 10)
        if (!date) continue
        const dailyPL = Number(
          s?.dailyPL ?? s?.DailyPL ?? s?.dailyNetPL ?? s?.DailyNetPL
          ?? s?.netPnl ?? s?.NetPnl ?? s?.pnl ?? s?.Pnl
          ?? s?.realizedPnl ?? s?.RealizedPnl ?? 0,
        )
        volSnapshotByDate[date] = (volSnapshotByDate[date] || 0) + dailyPL
      }
    }
    const dailyBreakdown = sessionBreakdown.map(b => ({
      sessionDate: b.sessionDate,
      tradeAggregatedNetPnl: b.netPnl,

      volSnapshotNetPnl: volSnapshotByDate[b.sessionDate] != null
        ? Math.round(volSnapshotByDate[b.sessionDate] * 100) / 100
        : null,
      tradeCount: b.tradeCount,
      symbols: b.symbols,
      isWinningDay: b.isWinningDay,
      hasStraddle: b.hasStraddle,

      calendarBreakdown: b.calendarBreakdown,
    }))

    console.log(`[Stats] Account ${accountId}: vol success=${accountResult.success}, balance=${accountResult.data?.balance}, vol tradingDays=${accountResult.data?.tradingDays}, vol winningDays=${accountResult.data?.winningDays}, local tradingDays=${localStats?.tradingDays}, snap tradingDays=${snapTradingDays}, hasPayoutAnchor=${hasPayoutAnchor}, cycleStart=${cycleStartDt || 'none'}`)

    if (accountResult.success && accountResult.data) {
      const data = accountResult.data
      const balance = data.balance ?? localAccount.accountSize
      const equity = data.equity ?? data.balance ?? localAccount.accountSize
      const initialBalance = data.initialBalance ?? localAccount.accountSize

      const pnl = volCycleIndeterminate ? null : balance - initialBalance

      let tradingDays = dayCount.tradingDays
      let winningDays = dayCount.winningDays
      if (typeof localAccount.tradingDaysOverride === 'number') tradingDays = Math.max(tradingDays, localAccount.tradingDaysOverride)
      if (typeof localAccount.winningDaysOverride === 'number') winningDays = Math.max(winningDays, localAccount.winningDaysOverride)

      console.log(`[Stats] Account ${accountId}: FINAL tradingDays=${tradingDays}, winningDays=${winningDays} (source=${dayCount.source}, overrideTD=${localAccount.tradingDaysOverride ?? 'none'}, overrideWD=${localAccount.winningDaysOverride ?? 'none'}, vol.tradingDays=${data.tradingDays}, vol.winningDays=${data.winningDays}, snap.tradingDays=${snapTradingDays}, snap.winningDays=${snapWinningDays}, hasPayoutAnchor=${hasPayoutAnchor})`)

      const maxDrawdown =
        localAccount.accountSize >= 150000 ? 5000 :
        localAccount.accountSize >= 100000 ? 3500 :
        localAccount.accountSize >= 50000 ? 2000 : 1000

      const peakBalance: number | null =
        volDrawdownMode === 'trailing'
          ? Math.max(data.maximumBalance ?? -Infinity, balance, initialBalance)
          : volDrawdownMode === 'eod' && data.maximumSessionClosedBalance != null
            ? Math.max(data.maximumSessionClosedBalance, initialBalance)
            : null
      const trailingFloor = peakBalance == null ? null : peakBalance - maxDrawdown
      const trailingBuffer = trailingFloor == null ? null : equity - trailingFloor
      if (peakBalance == null) {
        console.warn(`[Stats] Account ${accountId}: drawdown floor INDETERMINATE (mode=${volDrawdownMode ?? 'unknown'}, maximumSessionClosedBalance=${data.maximumSessionClosedBalance ?? 'absent'})`)
      }

      console.log(`[Stats][FINAL_RESPONSE] account=${accountId} tradingDays=${tradingDays} winningDays=${winningDays} balance=${balance} equity=${equity} branch=A_vol_success`)

      return NextResponse.json({
        account: {
          id: localAccount.id,
          volumetricaAccountId: accountId,
          accountType: localAccount.accountType,
          accountSize: localAccount.accountSize,
          status: volumetrica.getStatusLabel(data.status),
          createdAt: localAccount.createdAt,
        },
        stats: {
          balance,
          equity,
          initialBalance,
          pnl,
          status: data.status,
          reason: data.reason,
          tradingDays,
          winningDays,
          dailyPL: data.dailyPL ?? 0,
          dailyNetPL: data.dailyNetPL ?? 0,
          cycleStartedAt: cycleStartDt || null,
          lastPayoutResetAt: lastResetDate || null,
          trailingDrawdownFloor: trailingFloor,
          trailingDrawdownPeak: peakBalance,
          trailingDrawdownBuffer: trailingBuffer,
          trailingDrawdownMax: maxDrawdown,
          dailyBreakdown,
        },

        meta: {
          provider: 'volumetrica',
          drawdownMode: volDrawdownMode,
          drawdownFloorSource: 'calculated',
        },
      })
    }

    let tradingDays = dayCount.tradingDays
    let winningDays = dayCount.winningDays
    if (typeof localAccount.tradingDaysOverride === 'number') tradingDays = Math.max(tradingDays, localAccount.tradingDaysOverride)
    if (typeof localAccount.winningDaysOverride === 'number') winningDays = Math.max(winningDays, localAccount.winningDaysOverride)

    console.log(`[Stats][FINAL_RESPONSE] account=${accountId} tradingDays=${tradingDays} winningDays=${winningDays} branch=B_vol_failed`)

    return NextResponse.json({
      account: {
        id: localAccount.id,
        volumetricaAccountId: accountId,
        accountType: localAccount.accountType,
        accountSize: localAccount.accountSize,
        status: localAccount.status,
        createdAt: localAccount.createdAt,
      },
      stats: {
        balance: localAccount.accountSize,
        equity: localAccount.accountSize,
        initialBalance: localAccount.accountSize,

        pnl: volCycleIndeterminate ? null : 0,
        tradingDays,
        winningDays,
        dailyPL: 0,
        dailyNetPL: 0,
        cycleStartedAt: cycleStartDt || null,
        lastPayoutResetAt: lastResetDate || null,
        trailingDrawdownFloor: localAccount.accountSize - (
          localAccount.accountSize >= 150000 ? 5000 :
          localAccount.accountSize >= 100000 ? 3500 :
          localAccount.accountSize >= 50000 ? 2000 : 1000
        ),
        trailingDrawdownPeak: localAccount.accountSize,
        trailingDrawdownBuffer: (
          localAccount.accountSize >= 150000 ? 5000 :
          localAccount.accountSize >= 100000 ? 3500 :
          localAccount.accountSize >= 50000 ? 2000 : 1000
        ),
        trailingDrawdownMax: (
          localAccount.accountSize >= 150000 ? 5000 :
          localAccount.accountSize >= 100000 ? 3500 :
          localAccount.accountSize >= 50000 ? 2000 : 1000
        ),
      },

      meta: {
        provider: 'volumetrica',
        drawdownMode: volDrawdownMode,
        drawdownFloorSource: 'calculated',
      },
    })
  } catch (error: any) {

    console.warn('[accounts/stats] error:', error?.message)
    return NextResponse.json({ error: 'Failed to fetch account stats' }, { status: 500 })
  }
}
