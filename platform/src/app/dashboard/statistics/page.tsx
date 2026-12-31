'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'
import AccountIdLabel from '@/components/AccountIdLabel'
import { useDashboardAccount } from '@/lib/useDashboardAccount'
import { useAccounts } from '@/lib/AccountsProvider'
import { fetchAccountStatsShared } from '@/lib/account-stats-cache'
import TradeStats from '@/components/dashboard/TradeStats'
import TradePnlChart from '@/components/dashboard/TradePnlChart'
import TradingVisuals from '@/components/dashboard/TradingVisuals'
import {
  PnlBySymbolChart, HourOfDayChart, DayOfWeekChart, DailyPnlChart,
} from '@/components/dashboard/TradeBreakdownCharts'
import { accountTraderSharePct, accountMaxPayoutGross, classifyGeneration, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { GENERATION_LABEL, GENERATION_TAGLINE, GENERATION_BADGE_CLASS } from '@/components/admin/accountStyleDisplay'
import Pagination, { usePagination } from '@/components/dashboard/Pagination'
import {
  resolveAccountStyle,
  accountStyleLabel,
  rulesForAccount,
  fundedRuleSummary,
} from '../_account-style'

interface AccountData {
  id: string
  volumetricaAccountId: string
  volHeader?: string
  accountType: string
  accountSize: number
  balance: number
  equity: number
  initialBalance: number
  status: string
  createdAt: string
  splitBasisAt?: string | null

  accountStyle?: string | null
  billingStyle?: string | null

  powerups?: Record<string, { purchasedAt?: string; orderRef?: string; consumedByPayoutId?: string; consumedAt?: string }>
}

interface LiveStats {
  accountId: string
  balance: number
  equity: number
  initialBalance: number
  pnl: number
  pnlPercent: number
  drawdown: number
  drawdownPercent: number
  trailingFloor: number
  trailingPeak: number
  trailingBuffer: number
}

interface DailySnapshot {
  date: string
  balance: number
  equity: number
  pnl: number
}

interface Trade {
  id: string
  accountId: string
  volumetricaAccountId: string
  symbol: string | null
  side: string | null
  quantity: number | null
  entryPrice: number | null
  exitPrice: number | null
  pnl: number | null
  commission: number | null
  netPnl: number | null
  openedAt: string | null
  closedAt: string | null
  durationSeconds: number | null
  createdAt: string
}

interface AccountStatistics {
  accountId: string
  tradingDays: number
  winningDays: number
  losingDays: number
  totalPnl: number
  biggestWinDay: number
  biggestLossDay: number
  averageDailyPnl: number
  winRate: number
  maxDrawdown: number
  currentDrawdown: number
  highWaterMark: number
  lastUpdated: string
}

function getAccountRules(account: { accountSize?: number | null; accountStyle?: string | null; billingStyle?: string | null } | null | undefined) {
  return rulesForAccount(account)
}

export default function StatisticsPage() {
  const router = useRouter()

  const { accounts: sharedAccounts, isLoading: accountsLoading } = useAccounts()
  const accounts = sharedAccounts as AccountData[]
  const [selectedAccount, setSelectedAccount] = useState<string | null>(null)
  const [persistedAccountId, setPersistedAccountId] = useDashboardAccount()
  const [liveStats, setLiveStats] = useState<LiveStats | null>(null)
  const [statistics, setStatistics] = useState<AccountStatistics | null>(null)
  const [snapshots, setSnapshots] = useState<DailySnapshot[]>([])
  const [trades, setTrades] = useState<Trade[]>([])
  const [tradesLoading, setTradesLoading] = useState(false)
  const [cycleStartDt, setCycleStartDt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)

  const [strategyPerf, setStrategyPerf] = useState<Array<{ strategy: string; trades: number; winningTrades: number; totalPnl: number; avgPnl: number; winRate: number }>>([])

  const tradesPg = usePagination<Trade>(trades, 10, selectedAccount)
  const snapshotsPg = usePagination<DailySnapshot>(snapshots, 10, selectedAccount)

  useEffect(() => {
    fetchInitialData()
    fetchStrategyPerformance()
  }, [])

  const tradesSyncedRef = useRef(false)

  useEffect(() => {
    if (accountsLoading || accounts.length === 0) return

    if (!tradesSyncedRef.current) {
      tradesSyncedRef.current = true
      fetch('/api/accounts/sync-trades', { method: 'POST' }).catch(() => {})
      fetch('/api/accounts/snapshot', { method: 'POST' }).catch(() => {})
    }

    setSelectedAccount(prev => {
      if (prev && accounts.some(a => a.id === prev)) return prev
      const persisted = persistedAccountId
        ? accounts.find((a: AccountData) => a.id === persistedAccountId || a.volumetricaAccountId === persistedAccountId)
        : null
      const activeAccount = accounts.find((a: AccountData) => a.status === 'active' || a.status === 'passed')
      return persisted?.id ?? activeAccount?.id ?? accounts[0].id
    })

  }, [accounts, accountsLoading, persistedAccountId])

  const fetchStrategyPerformance = async () => {
    try {
      const res = await fetch('/api/trades/strategies?include=performance', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        setStrategyPerf(Array.isArray(data.performance) ? data.performance : [])
      }
    } catch {

    }
  }

  useEffect(() => {
    if (selectedAccount) {
      fetchAccountStats(selectedAccount)
      fetchTrades(selectedAccount)
    }
  }, [selectedAccount])

  useEffect(() => {
    if (!selectedAccount) return
    const POLL_MS = 30_000
    let timer: ReturnType<typeof setInterval> | null = null
    const tick = () => {
      fetchAccountStats(selectedAccount)
      fetchTrades(selectedAccount)
    }
    const start = () => {
      if (timer) return
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          tick()
        }
      }, POLL_MS)
    }
    const stop = () => { if (timer) { clearInterval(timer); timer = null } }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick()
        start()
      } else {
        stop()
      }
    }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [selectedAccount])

  const fetchInitialData = async () => {
    try {
      const userRes = await fetch('/api/auth/me')
      if (!userRes.ok) {
        router.push('/login')
        return
      }
      const userData = await userRes.json()
      setIsAdmin(userData.user?.isAdmin)
    } catch {
      router.push('/login')
    } finally {
      setLoading(false)
    }
  }

  const fetchAccountStats = async (accountId: string) => {
    try {

      const statsData = await fetchAccountStatsShared(accountId)
      if (statsData.stats) {
          const account = accounts.find(a => a.id === accountId)
          const initialBalance = account?.accountSize || 50000
          const pnl = statsData.stats.balance - initialBalance

          const sizeMaxDd = rulesForAccount(account).maxDrawdown
          const trailingPeak = statsData.stats.trailingDrawdownPeak
            ?? Math.max(statsData.stats.balance ?? initialBalance, initialBalance)
          const trailingFloor = statsData.stats.trailingDrawdownFloor
            ?? (trailingPeak - sizeMaxDd)
          const trailingBuffer = statsData.stats.trailingDrawdownBuffer
            ?? (statsData.stats.equity - trailingFloor)

          const drawdown = Math.max(0, sizeMaxDd - trailingBuffer)

          setLiveStats({
            accountId,
            balance: statsData.stats.balance,
            equity: statsData.stats.equity,
            initialBalance,
            pnl,
            pnlPercent: (pnl / initialBalance) * 100,
            drawdown,
            drawdownPercent: (drawdown / initialBalance) * 100,
            trailingFloor,
            trailingPeak,
            trailingBuffer,
          })
        }

      const histRes = await fetch(`/api/accounts/snapshot?accountId=${accountId}`)
      if (histRes.ok) {
        const histData = await histRes.json()
        let stat: AccountStatistics | null = null
        if (histData.statistics?.length > 0) {
          stat = histData.statistics.find((s: AccountStatistics) => s.accountId === accountId) || null
        }
        setStatistics(stat)
        if (histData.snapshots) {
          setSnapshots(histData.snapshots)
        }
      }
    } catch (err) {
      console.error('Failed to fetch stats:', err)
    }
  }

  const recordSnapshot = async () => {
    setRefreshing(true)
    try {
      await fetch('/api/accounts/snapshot', { method: 'POST' })
      if (selectedAccount) {
        await fetchAccountStats(selectedAccount)
      }
    } catch (err) {
      console.error('Failed to record snapshot:', err)
    } finally {
      setRefreshing(false)
    }
  }

  const fetchTrades = async (accountId: string) => {
    setTradesLoading(true)
    try {
      const res = await fetch(`/api/accounts/trades?accountId=${accountId}`)
      if (res.ok) {
        const data = await res.json()
        setTrades(data.trades || [])
        setCycleStartDt(data.cycleStartDt ?? null)
      }
    } catch (err) {
      console.error('Failed to fetch trades:', err)
    } finally {
      setTradesLoading(false)
    }
  }

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return '-'
    if (seconds < 60) return `${seconds}s`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    const hours = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    return `${hours}h ${mins}m`
  }

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)
  }

  const formatPercent = (value: number) => {
    return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
  }

  if (loading || accountsLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  const currentAccount = accounts.find(a => a.id === selectedAccount)
  const rules = getAccountRules(currentAccount)
  const statStyleLabel = currentAccount ? accountStyleLabel(currentAccount) : null
  const statIsStreet = currentAccount ? resolveAccountStyle(currentAccount) === 'street' : false

  const statIsEod = statIsStreet && statStyleLabel !== 'Diesel'

  const statGeneration = currentAccount
    ? classifyGeneration({
        accountStyle: currentAccount.accountStyle,
        splitBasisAt: currentAccount.splitBasisAt ?? currentAccount.createdAt,
        legacyMigrationBonus: currentAccount.powerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
      })
    : undefined
  const statFundedRules = fundedRuleSummary(currentAccount, statGeneration)

  return (
    <DashboardShell isAdmin={isAdmin}>
        <div className="flex justify-between items-start mb-8">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold flex flex-wrap items-center gap-2">
              Trading Statistics
              {statStyleLabel && (
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  statStyleLabel === 'Gas'
                    ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'
                    : 'bg-[#DC143C]/15 text-[#DC143C] dark:text-[#FF3B5C]'
                }`}>
                  {statStyleLabel}
                </span>
              )}
              {
 }
              {statGeneration && (
                <span
                  title={GENERATION_TAGLINE[statGeneration]}
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider border ${GENERATION_BADGE_CLASS[statGeneration]}`}
                >
                  {GENERATION_LABEL[statGeneration]}
                </span>
              )}
            </h1>
            <p className="text-slate-600 dark:text-slate-300 mt-1">Track your account performance and progress</p>
          </div>
          <button
            onClick={recordSnapshot}
            disabled={refreshing}
            className="btn btn-secondary"
          >
            {refreshing ? 'Refreshing...' : '↻ Refresh Stats'}
          </button>
        </div>

        {accounts.length === 0 ? (
          <div className="glass-strong p-6 rounded-2xl text-center py-12">
            <div className="w-16 h-16 mx-auto mb-4 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
              <svg className="w-8 h-8 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg>
            </div>
            <h2 className="text-xl font-bold mb-2">No Trading Accounts</h2>
            <p className="text-slate-600 dark:text-slate-300 mb-6">Start an evaluation to see your trading statistics.</p>
          </div>
        ) : (
          <>
            { }
            {accounts.length > 1 && (
              <div className="mb-6">
                <label className="text-sm text-slate-600 dark:text-slate-300 mb-2 block">Select Account</label>
                <select
                  value={selectedAccount || ''}
                  onChange={(e) => {
                    setSelectedAccount(e.target.value)
                    setPersistedAccountId(e.target.value)
                  }}
                  className="input max-w-xs"
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.volHeader || acc.volumetricaAccountId.slice(0, 8) + '…'} — ${(acc.accountSize / 1000).toFixed(0)}K {acc.accountType === 'funded' ? 'Funded' : 'Eval'} ({acc.status})
                    </option>
                  ))}
                </select>
              </div>
            )}

            { }
            {currentAccount && (
              <div className="glass-strong p-6 rounded-2xl mb-6 border-l-4 border-primary">
                <AccountIdLabel
                  header={currentAccount.volHeader}
                  accountId={currentAccount.volumetricaAccountId}
                  size={`$${(currentAccount.accountSize / 1000).toFixed(0)}K ${currentAccount.accountType === 'funded' ? 'Funded' : 'Evaluation'} · ${currentAccount.status}`}
                />
              </div>
            )}

            { }
            {liveStats && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                <div className="glass-strong p-6 rounded-2xl">
                  <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Balance</div>
                  <div className="text-2xl font-bold font-mono">{formatCurrency(liveStats.balance)}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Current balance</div>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Equity</div>
                  <div className="text-2xl font-bold font-mono">{formatCurrency(liveStats.equity)}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">With open P&L</div>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Total P&L</div>
                  <div className={`text-2xl font-bold font-mono ${liveStats.pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                    {formatCurrency(liveStats.pnl)}
                  </div>
                  <div className={`text-xs ${liveStats.pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                    {formatPercent(liveStats.pnlPercent)}
                  </div>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Drawdown</div>
                  <div className={`text-2xl font-bold font-mono ${liveStats.drawdown > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
                    {formatCurrency(liveStats.drawdown)}
                  </div>
                  <div className={`text-xs ${liveStats.drawdownPercent > 3 ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
                    {formatPercent(-liveStats.drawdownPercent)} from high
                  </div>
                </div>
              </div>
            )}

            { }
            {currentAccount?.status === 'active' && currentAccount?.accountType === 'evaluation' && liveStats && (
              <div className="glass-strong p-6 rounded-2xl mb-8">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-semibold">Evaluation Progress</h3>
                  <span className="text-sm text-slate-600 dark:text-slate-300">
                    {currentAccount.accountSize >= 150000 ? '$150K' : currentAccount.accountSize >= 100000 ? '$100K' : currentAccount.accountSize >= 50000 ? '$50K' : '$25K'} Account Rules
                  </span>
                </div>
                <div className="grid md:grid-cols-2 gap-6">
                  { }
                  <div>
                    <div className="flex justify-between text-sm mb-2">
                      <span className="text-slate-600 dark:text-slate-300">Profit Target</span>
                      <span className={liveStats.pnl >= rules.profitTarget ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                        {formatCurrency(liveStats.pnl)} / {formatCurrency(rules.profitTarget)}
                      </span>
                    </div>
                    <div className="h-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${liveStats.pnl >= rules.profitTarget ? 'bg-emerald-500' : 'bg-primary'}`}
                        style={{ width: `${Math.min(100, Math.max(0, (liveStats.pnl / rules.profitTarget) * 100))}%` }}
                      />
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {liveStats.pnl >= rules.profitTarget ? 'Target reached!' : `${formatCurrency(rules.profitTarget - liveStats.pnl)} remaining`}
                    </div>
                  </div>

                  {
 }
                  <div>
                    <div className="flex justify-between text-sm mb-2">
                      <div>
                        <span className="text-slate-600 dark:text-slate-300">{statIsEod ? 'End-of-Day Trailing Drawdown' : 'Trailing Drawdown'}</span>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Floor {formatCurrency(liveStats.trailingFloor)}
                          {liveStats.trailingPeak > liveStats.initialBalance + 0.5 && (
                            <> · Peak {formatCurrency(liveStats.trailingPeak)}</>
                          )}
                        </div>
                      </div>
                      <span className={liveStats.drawdown > rules.maxDrawdown * 0.8 ? 'text-red-600 dark:text-red-400' : ''}>
                        {formatCurrency(liveStats.drawdown)} used / {formatCurrency(rules.maxDrawdown)}
                      </span>
                    </div>
                    <div className="h-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${liveStats.drawdown > rules.maxDrawdown * 0.8 ? 'bg-red-500' : liveStats.drawdown > rules.maxDrawdown * 0.5 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                        style={{ width: `${Math.min(100, (liveStats.drawdown / rules.maxDrawdown) * 100)}%` }}
                      />
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {formatCurrency(Math.max(0, liveStats.trailingBuffer))} buffer remaining — {statIsEod ? 'floor trails end-of-session highs — moves at session close, never intraday' : 'floor lifts with each new equity peak — open positions included'}
                    </div>
                  </div>
                </div>

                { }
                <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-700">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Account Size</span>
                      <div className="font-mono font-semibold">{formatCurrency(currentAccount.accountSize)}</div>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Profit Target</span>
                      <div className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">{formatCurrency(rules.profitTarget)}</div>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Max Drawdown</span>
                      <div className="font-mono font-semibold text-red-600 dark:text-red-400">{formatCurrency(rules.maxDrawdown)}</div>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Min Win Day</span>
                      <div className="font-mono font-semibold">{formatCurrency(rules.minWinningDayPnl)}</div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            { }
            {statistics && (
              <div className="glass-strong p-6 rounded-2xl mb-8">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-semibold">Performance Statistics</h3>
                  {currentAccount?.accountType === 'funded' && (
                    <span className="text-sm text-slate-600 dark:text-slate-300">
                      {currentAccount.accountSize >= 150000 ? '$150K' : currentAccount.accountSize >= 100000 ? '$100K' : currentAccount.accountSize >= 50000 ? '$50K' : '$25K'} Funded Account
                    </span>
                  )}
                </div>

                {
 }
                {currentAccount?.accountType === 'funded' && liveStats && (
                  <div className="mb-6 p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg">
                    <div className="flex justify-between text-sm mb-2">
                      <div>
                        <span className="font-medium">{statIsEod ? 'End-of-Day Trailing Drawdown' : 'Trailing Drawdown'}</span>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Floor {formatCurrency(liveStats.trailingFloor)}
                          {liveStats.trailingPeak > liveStats.initialBalance + 0.5 && (
                            <> · Peak {formatCurrency(liveStats.trailingPeak)}</>
                          )}
                        </div>
                      </div>
                      <span className={liveStats.drawdown > rules.maxDrawdown * 0.8 ? 'text-red-600 dark:text-red-400 font-semibold' : ''}>
                        {formatCurrency(liveStats.drawdown)} used / {formatCurrency(rules.maxDrawdown)}
                      </span>
                    </div>
                    <div className="h-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${liveStats.drawdown > rules.maxDrawdown * 0.8 ? 'bg-red-500' : liveStats.drawdown > rules.maxDrawdown * 0.5 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                        style={{ width: `${Math.min(100, (liveStats.drawdown / rules.maxDrawdown) * 100)}%` }}
                      />
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {liveStats.drawdown > rules.maxDrawdown * 0.8 && (
                        <span className="text-red-600 dark:text-red-400 font-semibold">Danger zone · </span>
                      )}
                      {formatCurrency(Math.max(0, liveStats.trailingBuffer))} buffer remaining
                      {statIsEod ? ' — floor trails end-of-session highs, moving only at session close' : ' — floor lifts with each new closed-P&L peak'}
                    </div>
                    { }
                    {statIsStreet && (
                      <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                        {statFundedRules.dailyLossLimit != null && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 px-2 py-1 border border-red-200 dark:border-red-900/40">
                            Daily loss limit {formatCurrency(statFundedRules.dailyLossLimit)}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 rounded-md bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 px-2 py-1 border border-red-200 dark:border-red-900/40">
                          {statFundedRules.consistencyPct ?? 30}% consistency · auto-deny
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 px-2 py-1 border border-amber-200 dark:border-amber-900/40">
                          {statFundedRules.maePct}% single-trade risk cap
                        </span>
                      </div>
                    )}
                    {!statIsStreet && (
                      <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 px-2 py-1 border border-amber-200 dark:border-amber-900/40">
                          {statFundedRules.maePct}% single-trade risk cap
                        </span>
                      </div>
                    )}
                  </div>
                )}

                { }
                {currentAccount?.accountType === 'funded' && (
                  <div className="mb-6 p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg">
                    <h4 className="font-medium mb-4 text-emerald-600 dark:text-emerald-400">Payout Cycle Progress</h4>
                    <div className="grid md:grid-cols-2 gap-4 mb-4">
                      <div>
                        <div className="flex justify-between text-sm mb-2">
                          <span className="text-slate-600 dark:text-slate-300">Trading Days</span>
                          <span className={statistics.tradingDays >= 8 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                            {statistics.tradingDays} / 8
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${statistics.tradingDays >= 8 ? 'bg-emerald-500' : 'bg-primary'}`}
                            style={{ width: `${Math.min(100, (statistics.tradingDays / 8) * 100)}%` }}
                          />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-sm mb-2">
                          <span className="text-slate-600 dark:text-slate-300">Winning Days (${rules.minWinningDayPnl}+ profit)</span>
                          <span className={statistics.winningDays >= 6 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                            {statistics.winningDays} / 6
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${statistics.winningDays >= 6 ? 'bg-emerald-500' : 'bg-primary'}`}
                            style={{ width: `${Math.min(100, (statistics.winningDays / 6) * 100)}%` }}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {statistics.tradingDays >= 8 && statistics.winningDays >= 6
                        ? 'You are eligible to request a payout!'
                        : `Complete ${Math.max(0, 8 - statistics.tradingDays)} more trading days and ${Math.max(0, 6 - statistics.winningDays)} more winning days to request a payout.`
                      }
                    </div>
                  </div>
                )}

                { }
                {currentAccount?.accountType === 'funded' && (
                  <div className="mb-6 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-3">
                      <span className="text-slate-500 dark:text-slate-400">{statIsEod ? 'EOD DD' : 'Trailing DD'}</span>
                      <div className="font-mono font-semibold text-red-600 dark:text-red-400">{formatCurrency(rules.maxDrawdown)}</div>
                    </div>
                    <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-3">
                      <span className="text-slate-500 dark:text-slate-400">Max Payout</span>
                      <div className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">${accountMaxPayoutGross(currentAccount?.accountSize, currentAccount?.splitBasisAt ?? currentAccount?.createdAt, statGeneration).toLocaleString()}</div>
                    </div>
                    <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-3">
                      <span className="text-slate-500 dark:text-slate-400">Profit Split</span>
                      <div className="font-mono font-semibold">{(() => {
                        const t = Math.round(accountTraderSharePct(currentAccount?.splitBasisAt ?? currentAccount?.createdAt) * 100)
                        return `${t}/${100 - t}`
                      })()}</div>
                    </div>
                    <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-3">
                      <span className="text-slate-500 dark:text-slate-400">Overnight &amp; Weekend</span>
                      <div className="font-mono font-semibold text-red-600 dark:text-red-400">Not allowed</div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Trading Days</div>
                    <div className="text-xl font-bold">{statistics.tradingDays}</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Win Rate</div>
                    <div className={`text-xl font-bold ${statistics.winRate >= 50 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                      {statistics.winRate.toFixed(1)}%
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{statistics.winningDays}W / {statistics.losingDays}L</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Best Day</div>
                    <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400">{formatCurrency(statistics.biggestWinDay)}</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Worst Day</div>
                    <div className="text-xl font-bold text-red-600 dark:text-red-400">{formatCurrency(statistics.biggestLossDay)}</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Avg Daily P&L</div>
                    <div className={`text-xl font-bold ${statistics.averageDailyPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                      {formatCurrency(statistics.averageDailyPnl)}
                    </div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Max Drawdown</div>
                    <div className="text-xl font-bold text-red-600 dark:text-red-400">{formatCurrency(statistics.maxDrawdown)}</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">High Water Mark</div>
                    <div className="text-xl font-bold">{formatCurrency(statistics.highWaterMark)}</div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg p-4">
                    <div className="text-slate-600 dark:text-slate-300 text-sm">Total P&L</div>
                    <div className={`text-xl font-bold ${statistics.totalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                      {formatCurrency(statistics.totalPnl)}
                    </div>
                  </div>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-4">
                  Last updated: {new Date(statistics.lastUpdated).toLocaleString()}
                </div>
              </div>
            )}

            {

 }
            {trades.length > 0 && (
              <>
                {

 }
                <TradingVisuals trades={trades as any} accountSize={currentAccount?.accountSize || 50000} cycleStartDt={cycleStartDt} />

                { }
                <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                  <div className="mb-4">
                    <h3 className="font-semibold">Trade Statistics</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Profit factor, expectancy, win/loss streaks, MAE/MFE — computed from closed trades.</p>
                  </div>
                  <TradeStats trades={trades} cycleStartDt={cycleStartDt} drawdownLimit={rules.maxDrawdown} />
                </div>

                { }
                <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                  <div className="mb-4">
                    <h3 className="font-semibold">Trade P&amp;L</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Per-trade net P&amp;L — last {trades.length} trades, oldest to newest.</p>
                  </div>
                  <TradePnlChart trades={trades.map((t: any) => ({
                    id: t.id,
                    symbol: t.symbol,
                    side: t.side,
                    quantity: t.quantity,
                    pnl: t.pnl,
                    closedAt: t.closedAt,
                  }))} />
                </div>

                { }
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                    <div className="mb-3">
                      <h3 className="font-semibold">Daily P&amp;L</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Realized P&amp;L per session.</p>
                    </div>
                    <DailyPnlChart trades={trades} />
                  </div>
                  <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                    <div className="mb-3">
                      <h3 className="font-semibold">P&amp;L by Symbol</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Top instruments — what's earning, what's bleeding.</p>
                    </div>
                    <PnlBySymbolChart trades={trades} />
                  </div>
                </div>

                { }
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                    <div className="mb-3">
                      <h3 className="font-semibold">P&amp;L by Hour (UTC)</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">When you make money — UTC hour of session close.</p>
                    </div>
                    <HourOfDayChart trades={trades} />
                  </div>
                  <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                    <div className="mb-3">
                      <h3 className="font-semibold">P&amp;L by Day of Week</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Mon–Fri performance breakdown.</p>
                    </div>
                    <DayOfWeekChart trades={trades} />
                  </div>
                </div>
              </>
            )}

            {

 }
            {strategyPerf.length > 0 && (
              <div className="glass-strong p-4 lg:p-6 rounded-2xl">
                <div className="mb-4">
                  <h3 className="font-semibold">Performance by Strategy</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Aggregated from trades you've tagged in the journal — click any trade in Recent Trades on the dashboard to add a strategy tag.
                  </p>
                </div>
                <div className="overflow-x-auto table-scroll">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-2 px-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Strategy</th>
                        <th className="text-right py-2 px-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Trades</th>
                        <th className="text-right py-2 px-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Win rate</th>
                        <th className="text-right py-2 px-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Avg P&amp;L</th>
                        <th className="text-right py-2 px-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Total P&amp;L</th>
                      </tr>
                    </thead>
                    <tbody>
                      {strategyPerf.map((s) => (
                        <tr key={s.strategy} className="border-b border-slate-100 dark:border-slate-800 last:border-0">
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">{s.strategy}</td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200 tabular-nums">{s.trades}</td>
                          <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${s.winRate >= 50 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                            {s.winRate.toFixed(0)}%
                          </td>
                          <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${s.avgPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                            {s.avgPnl >= 0 ? '+' : ''}${s.avgPnl.toFixed(0)}
                          </td>
                          <td className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${s.totalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                            {s.totalPnl >= 0 ? '+' : ''}${s.totalPnl.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            { }
            {snapshots.length > 0 && (
              <div className="glass-strong p-6 rounded-2xl">
                <h3 className="font-semibold mb-4">Daily P&L History</h3>
                <div className="overflow-x-auto table-scroll">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Date</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Balance</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Equity</th>
                        <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Daily P&L</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshotsPg.pageItems.map((snap) => (
                        <tr key={snap.date} className="border-b border-slate-100 dark:border-slate-800">
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{snap.date}</td>
                          <td className="py-3 px-4 text-right font-mono">{formatCurrency(snap.balance)}</td>
                          <td className="py-3 px-4 text-right font-mono">{formatCurrency(snap.equity)}</td>
                          <td className={`py-3 px-4 text-right font-mono font-semibold ${snap.pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                            {snap.pnl >= 0 ? '+' : ''}{formatCurrency(snap.pnl)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination
                  page={snapshotsPg.page}
                  totalPages={snapshotsPg.totalPages}
                  total={snapshotsPg.total}
                  start={snapshotsPg.start}
                  end={snapshotsPg.end}
                  onPageChange={snapshotsPg.setPage}
                  itemLabel="days"
                />
              </div>
            )}

            { }
            {selectedAccount && (
              <div className="glass-strong p-6 rounded-2xl">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-semibold">Account Report</h3>
                  <button
                    onClick={async () => {
                      const startDt = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
                      try {
                        const res = await fetch(`/api/accounts/report?accountId=${selectedAccount}&startDt=${encodeURIComponent(startDt)}`)
                        if (res.ok) {
                          const data = await res.json()
                          if (data.report) {
                            console.log('[Statistics] Volumetrica report:', data.report)
                            alert(`Report loaded. Check console for full data.\n\nSummary: ${JSON.stringify(data.report).slice(0, 300)}...`)
                          }
                        }
                      } catch (err) {
                        console.error('Failed to fetch report:', err)
                      }
                    }}
                    className="text-xs text-red-500 hover:text-red-400 transition-colors"
                  >
                    Fetch from Volumetrica
                  </button>
                </div>
                <p className="text-sm text-slate-500 dark:text-slate-400">Click &quot;Fetch from Volumetrica&quot; to pull the authoritative account report directly from the trading platform.</p>
              </div>
            )}

            { }
            <div className="glass-strong p-6 rounded-2xl mb-8">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-semibold">Trade History</h3>
                {tradesLoading && <div className="spinner w-4 h-4" />}
              </div>

              {trades.length > 0 ? (
                <div className="overflow-x-auto table-scroll">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700">
                        <th className="text-left py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Date</th>
                        <th className="text-left py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Symbol</th>
                        <th className="text-left py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Side</th>
                        <th className="text-right py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Qty</th>
                        <th className="text-right py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Entry</th>
                        <th className="text-right py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Exit</th>
                        <th className="text-right py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">P&L</th>
                        <th className="text-right py-3 px-3 text-sm font-medium text-slate-600 dark:text-slate-300">Duration</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tradesPg.pageItems.map((trade) => (
                        <tr key={trade.id} className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:bg-slate-800/40/50">
                          <td className="py-3 px-3 text-sm text-slate-600 dark:text-slate-300">
                            {trade.closedAt ? new Date(trade.closedAt).toLocaleDateString() : trade.createdAt ? new Date(trade.createdAt).toLocaleDateString() : '-'}
                          </td>
                          <td className="py-3 px-3 text-sm font-mono font-medium">
                            {trade.symbol || '-'}
                          </td>
                          <td className="py-3 px-3 text-sm">
                            {trade.side ? (
                              <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
                                trade.side.toUpperCase() === 'BUY' ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300' : 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300'
                              }`}>
                                {trade.side.toUpperCase()}
                              </span>
                            ) : '-'}
                          </td>
                          <td className="py-3 px-3 text-sm text-right font-mono">
                            {trade.quantity ?? '-'}
                          </td>
                          <td className="py-3 px-3 text-sm text-right font-mono">
                            {trade.entryPrice != null ? trade.entryPrice.toFixed(2) : '-'}
                          </td>
                          <td className="py-3 px-3 text-sm text-right font-mono">
                            {trade.exitPrice != null ? trade.exitPrice.toFixed(2) : '-'}
                          </td>
                          <td className={`py-3 px-3 text-sm text-right font-mono font-semibold ${
                            trade.pnl != null ? (trade.pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400') : ''
                          }`}>
                            {trade.pnl != null ? `${trade.pnl >= 0 ? '+' : ''}${formatCurrency(trade.pnl)}` : '-'}
                          </td>
                          <td className="py-3 px-3 text-sm text-right text-slate-500 dark:text-slate-400">
                            {formatDuration(trade.durationSeconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Pagination
                    page={tradesPg.page}
                    totalPages={tradesPg.totalPages}
                    total={tradesPg.total}
                    start={tradesPg.start}
                    end={tradesPg.end}
                    onPageChange={tradesPg.setPage}
                    itemLabel="trades"
                  />
                </div>
              ) : !tradesLoading ? (
                <div className="text-center py-8">
                  <div className="w-12 h-12 mx-auto mb-3 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
                    <svg className="w-6 h-6 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 text-sm">No trade history yet.</p>
                  <p className="text-slate-500 dark:text-slate-400 text-xs mt-1">Trades will appear here as they are closed on your account.</p>
                </div>
              ) : null}
            </div>

            { }
            {!statistics && !liveStats && (
              <div className="glass-strong p-6 rounded-2xl text-center py-12">
                <div className="w-16 h-16 mx-auto mb-4 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
                  <svg className="w-8 h-8 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>
                </div>
                <h2 className="text-xl font-bold mb-2">No Statistics Yet</h2>
                <p className="text-slate-600 dark:text-slate-300 mb-6">
                  Statistics will appear once you start trading. Click "Refresh Stats" to record your current balance.
                </p>
                <button onClick={recordSnapshot} disabled={refreshing} className="btn btn-primary">
                  {refreshing ? 'Recording...' : 'Record First Snapshot'}
                </button>
              </div>
            )}
          </>
        )}
    </DashboardShell>
  )
}
