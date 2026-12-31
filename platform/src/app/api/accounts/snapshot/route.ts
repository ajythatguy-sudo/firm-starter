import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, createDailySnapshot, getTodaySnapshot, getAccountStatistics, getSnapshotsByAccount, getTradeseaSnapshotHistory, getTradeseaTradeDays, getLatestTradeseaSnapshot, getWealthchartsSnapshotHistory, getCycleAnchorIso } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { rateLimit } from '@/lib/rate-limit'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { PAYOUT_RULES } from '@/lib/accountRules'
import { isDemoAccount, buildDemoStatistics, buildDemoSnapshots } from '@/lib/demo-data'
import { ensureFreshTrades } from '@/lib/trade-freshness'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, { maxRequests: 10, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const accounts = await getAccountsByUserId(payload.userId)

    const results = await Promise.all(accounts.map(async (account) => {

      if (account.provider === 'tradesea') {
        return { accountId: account.id, status: 'skipped_tradesea' }
      }

      if (account.provider === 'wealthcharts') {
        return { accountId: account.id, status: 'skipped_wealthcharts' }
      }

      const existingSnapshot = await getTodaySnapshot(account.id)
      if (existingSnapshot) {
        return { accountId: account.id, status: 'exists', snapshot: existingSnapshot }
      }

      try {
        const volAccount = await volumetrica.getAccount(account.volumetricaAccountId)
        if (volAccount.success && volAccount.data && volAccount.data.balance !== undefined && volAccount.data.equity !== undefined) {
          const snapshot = await createDailySnapshot({
            accountId: account.id,
            balance: volAccount.data.balance,
            equity: volAccount.data.equity,
          })
          return { accountId: account.id, status: 'created', snapshot }
        }
        return { accountId: account.id, status: 'error', error: 'Failed to fetch from Volumetrica' }
      } catch (err) {
        return { accountId: account.id, status: 'error', error: 'API error' }
      }
    }))

    return NextResponse.json({ results })
  } catch (error) {
    console.error('Snapshot error:', error)
    return NextResponse.json({ error: 'Failed to create snapshots' }, { status: 500 })
  }
}

function mapVolSnapshot(s: any): {
  date: string
  balance: number
  equity: number
  pnl: number
  drawdown?: number
  highWaterMark?: number
} | null {
  const utcDate: string | null = s.utcDate ?? s.UtcDate ?? s.sessionDate ?? null
  if (!utcDate) return null
  const date = String(utcDate).slice(0, 10)
  const balance = Number(s.balance ?? s.Balance ?? 0)
  const equity = Number(s.equity ?? s.Equity ?? s.balance ?? s.Balance ?? 0)
  const pnl = Number(
    s.dailyNetPL ?? s.dailyNetPl ?? s.DailyNetPL
    ?? s.dailyPL ?? s.dailyPl ?? s.DailyPL
    ?? 0,
  )
  return { date, balance, equity, pnl }
}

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

    const accountId = request.nextUrl.searchParams.get('accountId')
    const accounts = await getAccountsByUserId(payload.userId)

    if (accountId) {
      const demoMatch = accounts.find(
        (a) =>
          (a.id === accountId || a.volumetricaAccountId === accountId) &&
          isDemoAccount(a.volumetricaAccountId),
      )
      if (demoMatch) {
        return NextResponse.json({
          statistics: [buildDemoStatistics(demoMatch)],
          snapshots: buildDemoSnapshots(demoMatch.volumetricaAccountId, {
            accountSize: Number(demoMatch.accountSize) || 100000,
            accountType: demoMatch.accountType,
          }),
        })
      }
    }

    const accountsToProcess = accountId
      ? accounts.filter(a => a.id === accountId || a.volumetricaAccountId === accountId)
      : accounts

    const cycleStarts = await Promise.all(accountsToProcess.map(async a => {

      const cycleStartIso = (await getCycleAnchorIso(a)) || a.createdAt || undefined
      const cycleStartDt = cycleStartIso
        ? new Date(cycleStartIso).toISOString().split('T')[0]
        : undefined
      return { cycleStartIso, cycleStartDt }
    }))

    await Promise.all(accountsToProcess.map((a) => ensureFreshTrades(a)))

    const tradeseaEnvelopes = await Promise.all(accountsToProcess.map(async (a, i) => {
      if (a.provider !== 'tradesea' || !a.externalAccountId) return null
      try {
        const [days, snap] = await Promise.all([
          getTradeseaTradeDays(a.externalAccountId, { sinceUtc: cycleStarts[i].cycleStartIso }),
          getLatestTradeseaSnapshot(a.externalAccountId),
        ])
        const balance = snap?.balance ?? Number(a.accountSize)
        return {
          tradingDays: days.length,
          winningDays: days.filter((d) => d.isWinningDay).length,
          totalPnl: balance - Number(a.accountSize),
        }
      } catch (err: any) {
        console.error('[Snapshot] Tradesea statistics fetch failed:', err?.message)
        return { tradingDays: 0, winningDays: 0, totalPnl: 0 }
      }
    }))

    const [allStats, allDayCounts] = await Promise.all([
      Promise.all(accountsToProcess.map((a, i) =>

        tradeseaEnvelopes[i]
          ? Promise.resolve(null)
          : getAccountStatistics(a.id, cycleStarts[i].cycleStartIso),
      )),
      Promise.all(accountsToProcess.map((a, i) => {
        const ts = tradeseaEnvelopes[i]
        if (ts) {
          return Promise.resolve({ tradingDays: ts.tradingDays, winningDays: ts.winningDays })
        }
        if (!a.volumetricaAccountId || a.volumetricaAccountId === 'pending') {
          return Promise.resolve({ tradingDays: 0, winningDays: 0 })
        }
        return computeCycleDayCount({
          accountId: a.id,
          volAccountId: a.volumetricaAccountId,
          cycleStartDt: cycleStarts[i].cycleStartDt,
          cycleStartIso: cycleStarts[i].cycleStartIso,
          winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
        }).catch(() => ({ tradingDays: 0, winningDays: 0 }))
      })),
    ])

    const statistics = allStats
      .map((s, i) => {
        const a = accountsToProcess[i]
        const dc = allDayCounts[i]
        const ts = tradeseaEnvelopes[i]
        const hasOverride = typeof a.tradingDaysOverride === 'number' || typeof a.winningDaysOverride === 'number'

        if (!s && !ts && !hasOverride && dc.tradingDays === 0 && dc.winningDays === 0) return null
        const base = s || { accountId: a.id, tradingDays: 0, winningDays: 0, losingDays: 0, totalPnl: 0, biggestWinDay: 0, biggestLossDay: 0, averageDailyPnl: 0, winRate: 0, maxDrawdown: 0, currentDrawdown: 0, highWaterMark: 0, lastUpdated: new Date().toISOString() }

        let tradingDays = dc.tradingDays
        let winningDays = dc.winningDays
        if (typeof a.tradingDaysOverride === 'number') tradingDays = Math.max(tradingDays, a.tradingDaysOverride)
        if (typeof a.winningDaysOverride === 'number') winningDays = Math.max(winningDays, a.winningDaysOverride)
        return {
          ...base,

          ...(ts ? { totalPnl: ts.totalPnl } : {}),
          tradingDays,
          winningDays,
          winRate: tradingDays > 0 ? (winningDays / tradingDays) * 100 : 0,
        }
      })
      .filter(Boolean)

    let snapshots: any[] = []
    const matchedAccount = accounts.find(a => accountId === a.id || accountId === a.volumetricaAccountId)
    if (matchedAccount) {

      const snapCycleStart = (await getCycleAnchorIso(matchedAccount)) || matchedAccount.createdAt || undefined
      const snapCycleStartDay = snapCycleStart ? snapCycleStart.slice(0, 10) : null

      if (matchedAccount.provider === 'tradesea' && matchedAccount.externalAccountId) {
        try {
          snapshots = await getTradeseaSnapshotHistory(matchedAccount.externalAccountId, snapCycleStart)
        } catch (err: any) {
          console.error('[Snapshot] Tradesea history fetch failed:', err?.message)
          snapshots = []
        }
      } else if (matchedAccount.provider === 'wealthcharts' && matchedAccount.externalAccountId) {

        try {
          snapshots = await getWealthchartsSnapshotHistory(matchedAccount.externalAccountId, snapCycleStart)
        } catch (err: any) {
          console.error('[Snapshot] WealthCharts history fetch failed:', err?.message)
          snapshots = []
        }
      } else if (matchedAccount.volumetricaAccountId && matchedAccount.volumetricaAccountId !== 'pending') {

        try {
          const startDt = snapCycleStart
            ? new Date(snapCycleStart).toISOString()
            : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
          const result = await volumetrica.getAccountDailySnapshots(
            matchedAccount.volumetricaAccountId,
            startDt,
          )
          if (result?.success && Array.isArray(result.data) && result.data.length > 0) {
            const mapped = result.data
              .map(mapVolSnapshot)
              .filter((s): s is NonNullable<ReturnType<typeof mapVolSnapshot>> => s !== null)

              .filter(s => !snapCycleStartDay || s.date >= snapCycleStartDay)
              .sort((a, b) => a.date.localeCompare(b.date))

            let hwm = 0
            for (const s of mapped) {
              if (s.balance > hwm) hwm = s.balance
              s.highWaterMark = hwm
              s.drawdown = Math.max(0, hwm - s.balance)
            }
            snapshots = mapped
          }
        } catch (err: any) {
          console.error('[Snapshot] Volumetrica fetch failed, falling back to local:', err?.message)
        }
      }

      if (snapshots.length === 0) {
        const all = await getSnapshotsByAccount(matchedAccount.id)
        snapshots = snapCycleStartDay
          ? all.filter((s: any) => {
              const d = typeof s.date === 'string' ? s.date.slice(0, 10) : String(s.date).slice(0, 10)
              return d >= snapCycleStartDay
            })
          : all
      }
    }

    if (matchedAccount && snapshots.length > 0) {
      let derivedHwm = 0
      let derivedMaxDd = 0
      for (const s of snapshots as any[]) {
        const bal = Number(s.balance ?? s.equity ?? 0)
        if (bal > derivedHwm) derivedHwm = bal

        const dd = typeof s.drawdown === 'number' ? s.drawdown : Math.max(0, derivedHwm - bal)
        if (dd > derivedMaxDd) derivedMaxDd = dd
      }
      for (const s of statistics as any[]) {
        if (s.accountId === matchedAccount.id) {
          s.highWaterMark = derivedHwm
          s.maxDrawdown = derivedMaxDd
        }
      }
    }

    const requestedAcct = accountId || '(all)'
    for (const s of statistics as any[]) {
      console.log(`[Snapshot][FINAL_RESPONSE] requested=${requestedAcct} stat.accountId=${s.accountId} tradingDays=${s.tradingDays} winningDays=${s.winningDays}`)
    }
    return NextResponse.json({ statistics, snapshots })
  } catch (error) {
    console.error('Get statistics error:', error)
    return NextResponse.json({ error: 'Failed to get statistics' }, { status: 500 })
  }
}
