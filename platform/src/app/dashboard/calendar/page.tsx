'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'
import AccountIdLabel from '@/components/AccountIdLabel'
import { useDashboardAccount } from '@/lib/useDashboardAccount'

interface AccountData {
  id: string
  volumetricaAccountId: string
  volHeader?: string
  accountType: string
  accountSize: number
  status: string
}

interface DayCell {
  date: string
  inMonth: boolean
  pnl: number
  tradeCount: number
  hasNote: boolean
}

interface MonthTotals {
  totalPnl: number
  tradeCount: number
  tradingDays: number
  winningDays: number
}

interface TradeRow {
  id: string
  symbol: string | null
  side: string | null
  quantity: number | null
  entryPrice: number | null
  exitPrice: number | null
  pnl: number | null
  netPnl: number | null
  openedAt: string | null
  closedAt: string | null
}

function todayLocalYmd(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function todayMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleString(undefined, { month: 'long', year: 'numeric' })
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function yearOf(month: string): number {
  return Number(month.split('-')[0])
}

function fmtMoney(n: number): string {
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= 1000) return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
  return `${sign}$${abs.toFixed(2)}`
}

function fmtSignedMoney(n: number): string {
  if (n > 0) return `+${fmtMoney(n)}`
  return fmtMoney(n)
}

const WEEKDAY_HEADERS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type ViewMode = 'month' | 'year'

export default function CalendarPage() {
  const router = useRouter()
  const [accounts, setAccounts] = useState<AccountData[]>([])
  const [selectedAccount, setSelectedAccount] = useState<string | null>(null)
  const [persistedAccountId, setPersistedAccountId] = useDashboardAccount()
  const [month, setMonth] = useState<string>(todayMonth())
  const [view, setView] = useState<ViewMode>('month')
  const [days, setDays] = useState<DayCell[]>([])
  const [totals, setTotals] = useState<MonthTotals | null>(null)
  const [loading, setLoading] = useState(true)
  const [monthLoading, setMonthLoading] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [showInfo, setShowInfo] = useState(false)

  const [yearTotals, setYearTotals] = useState<Record<string, MonthTotals>>({})
  const [yearLoading, setYearLoading] = useState(false)

  const [activeDate, setActiveDate] = useState<string | null>(null)
  const [activeTrades, setActiveTrades] = useState<TradeRow[]>([])
  const [activeNote, setActiveNote] = useState<string>('')
  const [activeLoading, setActiveLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const userRes = await fetch('/api/auth/me')
        if (!userRes.ok) { router.push('/login'); return }
        const userData = await userRes.json()
        if (cancelled) return
        setIsAdmin(!!userData.user?.isAdmin)

        const accountsRes = await fetch('/api/accounts')
        if (!accountsRes.ok) { router.push('/login'); return }
        const accountsData = await accountsRes.json()
        if (cancelled) return
        const accts: AccountData[] = accountsData.accounts || []
        setAccounts(accts)

        const persisted = persistedAccountId
          ? accts.find(a => a.id === persistedAccountId || a.volumetricaAccountId === persistedAccountId)
          : null
        const active = accts.find(a => a.status === 'active' || a.status === 'passed')
        const pick = persisted ?? active ?? accts[0]
        if (pick) setSelectedAccount(pick.id)
      } catch {
        router.push('/login')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }

  }, [])

  const loadMonth = useCallback(async (accountId: string, mo: string) => {
    setMonthLoading(true)
    try {
      const res = await fetch(`/api/calendar/month?accountId=${encodeURIComponent(accountId)}&month=${encodeURIComponent(mo)}`, { cache: 'no-store' })
      if (!res.ok) {
        setDays([]); setTotals(null)
        return
      }
      const data = await res.json()
      setDays(Array.isArray(data.days) ? data.days : [])
      setTotals(data.totals || null)
    } catch {
      setDays([]); setTotals(null)
    } finally {
      setMonthLoading(false)
    }
  }, [])

  const loadYear = useCallback(async (accountId: string, year: number) => {
    setYearLoading(true)
    try {
      const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)
      const results = await Promise.all(
        months.map(async mo => {
          try {
            const res = await fetch(`/api/calendar/month?accountId=${encodeURIComponent(accountId)}&month=${encodeURIComponent(mo)}`, { cache: 'no-store' })
            if (!res.ok) return [mo, null] as const
            const data = await res.json()
            return [mo, (data.totals as MonthTotals) || null] as const
          } catch {
            return [mo, null] as const
          }
        }),
      )
      const map: Record<string, MonthTotals> = {}
      for (const [mo, t] of results) if (t) map[mo] = t
      setYearTotals(map)
    } finally {
      setYearLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedAccount) return
    if (view === 'month') loadMonth(selectedAccount, month)
    else loadYear(selectedAccount, yearOf(month))
  }, [selectedAccount, month, view, loadMonth, loadYear])

  const handleAccountChange = (id: string) => {
    setSelectedAccount(id)
    setPersistedAccountId(id)
  }

  const openDay = async (date: string) => {
    if (!selectedAccount) return
    setActiveDate(date)
    setActiveTrades([])
    setActiveNote('')
    setSavedFlash(false)
    setActiveLoading(true)
    try {
      const res = await fetch(`/api/calendar/note?accountId=${encodeURIComponent(selectedAccount)}&date=${encodeURIComponent(date)}`, { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        setActiveTrades(Array.isArray(data.trades) ? data.trades : [])
        setActiveNote(data.note?.noteText ?? '')
      }
    } finally {
      setActiveLoading(false)
    }
  }

  const closeDay = useCallback(() => {
    setActiveDate(null)
    setActiveTrades([])
    setActiveNote('')
    setSaving(false)
    setSavedFlash(false)
  }, [])

  const saveNote = async () => {
    if (!selectedAccount || !activeDate) return
    setSaving(true)
    setSavedFlash(false)
    try {
      const res = await fetch('/api/calendar/note', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: selectedAccount,
          date: activeDate,
          noteText: activeNote,
        }),
      })
      if (res.ok) {
        setSavedFlash(true)
        loadMonth(selectedAccount, month)
        setTimeout(() => setSavedFlash(false), 1500)
      }
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (!activeDate) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDay() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeDate, closeDay])

  const activeDay = useMemo(() => {
    if (!activeDate) return null
    return days.find(d => d.date === activeDate) || null
  }, [activeDate, days])

  const dayStats = useMemo(() => {
    const pnls = activeTrades.map(t => t.netPnl ?? t.pnl ?? 0)
    const wins = pnls.filter(p => p > 0).length
    const losses = pnls.filter(p => p < 0).length
    const total = pnls.reduce((s, p) => s + p, 0)
    const winRate = pnls.length > 0 ? (wins / pnls.length) * 100 : 0
    const best = pnls.length ? Math.max(...pnls) : 0
    const worst = pnls.length ? Math.min(...pnls) : 0
    return { count: pnls.length, wins, losses, total, winRate, best, worst }
  }, [activeTrades])

  const selectedAccountObj = accounts.find(a => a.id === selectedAccount)

  if (loading) {
    return (
      <DashboardShell isAdmin={isAdmin}>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-slate-500 dark:text-slate-400">Loading...</div>
        </div>
      </DashboardShell>
    )
  }

  if (accounts.length === 0) {
    return (
      <DashboardShell isAdmin={isAdmin}>
        <div className="max-w-2xl mx-auto mt-12">
          <div className="pf-panel text-center">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">P&amp;L Calendar</h1>
            <p className="text-slate-600 dark:text-slate-400 mt-4">You don&apos;t have any accounts yet — get an evaluation to start tracking your P&amp;L day by day.</p>
          </div>
        </div>
      </DashboardShell>
    )
  }

  const today = todayLocalYmd()
  const activeYear = yearOf(month)

  const yearAgg = Object.values(yearTotals).reduce(
    (acc, t) => {
      acc.totalPnl += t.totalPnl
      acc.tradeCount += t.tradeCount
      acc.tradingDays += t.tradingDays
      acc.winningDays += t.winningDays
      return acc
    },
    { totalPnl: 0, tradeCount: 0, tradingDays: 0, winningDays: 0 },
  )

  return (
    <DashboardShell isAdmin={isAdmin}>
      <div className="max-w-6xl mx-auto space-y-5">
        { }
        <div className="pf-panel pf-panel-accent">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-slate-100">P&amp;L Calendar</h1>
                <div className="relative">
                  <button
                    type="button"
                    onMouseEnter={() => setShowInfo(true)}
                    onMouseLeave={() => setShowInfo(false)}
                    onClick={() => setShowInfo(v => !v)}
                    className="w-5 h-5 inline-flex items-center justify-center rounded-full border border-slate-300 dark:border-slate-600 text-[11px] font-bold text-slate-500 dark:text-slate-400 hover:border-[#DC143C] hover:text-[#DC143C] transition"
                    aria-label="About the P&L calendar"
                  >
                    i
                  </button>
                  {showInfo && (
                    <div className="absolute left-0 top-7 z-30 w-64 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 p-3 text-xs text-slate-600 dark:text-slate-300 shadow-xl">
                      Each cell shows that day&apos;s net P&amp;L. Green = profit, crimson = loss. Click any day for the trade breakdown and a private journal note.
                    </div>
                  )}
                </div>
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Per-day P&amp;L, win rate, and a journal note for every session.</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              { }
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-white/10 bg-slate-100/70 dark:bg-white/5 p-0.5">
                {(['month', 'year'] as ViewMode[]).map(v => (
                  <button
                    key={v}
                    onClick={() => setView(v)}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg capitalize transition ${
                      view === v
                        ? 'bg-[#DC143C] text-white shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {v}
                  </button>
                ))}
              </div>

              { }
              <select
                value={selectedAccount ?? ''}
                onChange={e => handleAccountChange(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white/80 dark:bg-white/5 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC143C]/30"
              >
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.volHeader || `${a.accountType} $${a.accountSize.toLocaleString()}`}
                  </option>
                ))}
              </select>

              { }
              {view === 'month' && (
                <input
                  type="month"
                  value={month}
                  onChange={e => { if (e.target.value) setMonth(e.target.value) }}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white/80 dark:bg-white/5 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC143C]/30"
                  aria-label="Pick a month"
                />
              )}
            </div>
          </div>

          {selectedAccountObj && (
            <div className="mt-4">
              <AccountIdLabel accountId={selectedAccountObj.volumetricaAccountId} />
            </div>
          )}
        </div>

        { }
        {view === 'month' && (
          <div className="pf-panel overflow-hidden p-0">
            { }
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200/70 dark:border-white/10">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMonth(shiftMonth(month, -1))}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40 hover:text-[#DC143C] transition"
                  aria-label="Previous month"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="15 18 9 12 15 6" /></svg>
                </button>
                <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 min-w-[11rem] text-center">
                  {monthLabel(month)}
                </div>
                <button
                  onClick={() => setMonth(shiftMonth(month, 1))}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40 hover:text-[#DC143C] transition"
                  aria-label="Next month"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="9 18 15 12 9 6" /></svg>
                </button>
                <button
                  onClick={() => setMonth(todayMonth())}
                  className="ml-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-[#DC143C] transition"
                >
                  Today
                </button>
              </div>

              {totals && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <div><span className="font-bold text-slate-900 dark:text-slate-100">{totals.tradingDays}</span> trading days</div>
                  <div><span className="font-bold text-slate-900 dark:text-slate-100">{totals.winningDays}</span> winning days</div>
                  <div><span className="font-bold text-slate-900 dark:text-slate-100">{totals.tradeCount}</span> trades</div>
                  <div>
                    Total:&nbsp;
                    <span className={`font-bold ${totals.totalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#DC143C] dark:text-rose-400'}`}>
                      {fmtSignedMoney(totals.totalPnl)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            { }
            <div className="grid grid-cols-7 px-3 sm:px-4 pt-4">
              {WEEKDAY_HEADERS.map(h => (
                <div key={h} className="text-[10px] font-semibold tracking-[0.16em] text-slate-400 dark:text-slate-500 text-center pb-2">
                  {h}
                </div>
              ))}
            </div>

            { }
            <div className="relative grid grid-cols-7 gap-1.5 sm:gap-2 px-3 sm:px-4 pb-4">
              {monthLoading && (
                <div className="absolute inset-0 z-10 bg-white/50 dark:bg-slate-950/40 backdrop-blur-[2px] flex items-center justify-center rounded-xl">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Loading...</div>
                </div>
              )}
              {days.map(d => {
                const dayNum = Number(d.date.slice(8, 10))
                const isToday = d.date === today
                const hasTrades = d.tradeCount > 0
                const pnlPositive = d.pnl > 0
                const pnlNegative = d.pnl < 0

                let cellTint = ''
                if (!d.inMonth) {
                  cellTint = 'bg-slate-50/40 dark:bg-white/[0.015] border-transparent text-slate-400 dark:text-slate-600'
                } else if (hasTrades && pnlPositive) {
                  cellTint = 'bg-emerald-400/10 dark:bg-emerald-400/[0.07] border-emerald-400/30 dark:border-emerald-400/20 hover:bg-emerald-400/20 dark:hover:bg-emerald-400/[0.12]'
                } else if (hasTrades && pnlNegative) {
                  cellTint = 'bg-[#DC143C]/10 dark:bg-[#DC143C]/[0.08] border-[#DC143C]/30 dark:border-[#DC143C]/25 hover:bg-[#DC143C]/20 dark:hover:bg-[#DC143C]/[0.14]'
                } else {
                  cellTint = 'bg-white/50 dark:bg-white/[0.03] border-slate-200/70 dark:border-white/[0.06] hover:bg-white dark:hover:bg-white/[0.06]'
                }

                return (
                  <button
                    key={d.date}
                    type="button"
                    onClick={() => openDay(d.date)}
                    className={`relative aspect-square sm:aspect-[1.1/1] min-h-[58px] sm:min-h-[80px] px-2 py-1.5 sm:px-2.5 sm:py-2 rounded-xl border text-left transition flex flex-col justify-between ${cellTint} ${isToday ? 'ring-2 ring-[#DC143C] ring-offset-1 ring-offset-transparent' : ''}`}
                    aria-label={`${d.date} — ${hasTrades ? fmtMoney(d.pnl) : 'no trades'}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-xs sm:text-sm font-semibold ${d.inMonth ? 'text-slate-700 dark:text-slate-200' : ''}`}>{dayNum}</span>
                      {d.hasNote && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-label="Has note" />}
                    </div>
                    {hasTrades && (
                      <div className="space-y-0.5">
                        <div className={`text-xs sm:text-sm font-bold leading-tight tabular-nums ${pnlPositive ? 'text-emerald-600 dark:text-emerald-300' : 'text-[#DC143C] dark:text-rose-300'}`}>
                          {fmtSignedMoney(d.pnl)}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {d.tradeCount} {d.tradeCount === 1 ? 'trade' : 'trades'}
                        </div>
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        { }
        {view === 'year' && (
          <div className="pf-panel overflow-hidden p-0">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200/70 dark:border-white/10">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMonth(`${activeYear - 1}-${month.split('-')[1]}`)}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40 hover:text-[#DC143C] transition"
                  aria-label="Previous year"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="15 18 9 12 15 6" /></svg>
                </button>
                <div className="text-lg font-semibold text-slate-900 dark:text-slate-100 min-w-[5rem] text-center">{activeYear}</div>
                <button
                  onClick={() => setMonth(`${activeYear + 1}-${month.split('-')[1]}`)}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40 hover:text-[#DC143C] transition"
                  aria-label="Next year"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="9 18 15 12 9 6" /></svg>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <div><span className="font-bold text-slate-900 dark:text-slate-100">{yearAgg.tradingDays}</span> trading days</div>
                <div><span className="font-bold text-slate-900 dark:text-slate-100">{yearAgg.tradeCount}</span> trades</div>
                <div>
                  Year:&nbsp;
                  <span className={`font-bold ${yearAgg.totalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#DC143C] dark:text-rose-400'}`}>
                    {fmtSignedMoney(yearAgg.totalPnl)}
                  </span>
                </div>
              </div>
            </div>

            <div className="relative grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 p-4 sm:p-6">
              {yearLoading && (
                <div className="absolute inset-0 z-10 bg-white/50 dark:bg-slate-950/40 backdrop-blur-[2px] flex items-center justify-center rounded-xl">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Loading...</div>
                </div>
              )}
              {MONTH_ABBR.map((abbr, i) => {
                const key = `${activeYear}-${String(i + 1).padStart(2, '0')}`
                const t = yearTotals[key]
                const pnl = t?.totalPnl ?? 0
                const has = !!t && t.tradeCount > 0
                const pos = pnl > 0
                const neg = pnl < 0
                let tint = 'bg-white/50 dark:bg-white/[0.03] border-slate-200/70 dark:border-white/[0.06]'
                if (has && pos) tint = 'bg-emerald-400/10 dark:bg-emerald-400/[0.07] border-emerald-400/30 dark:border-emerald-400/20'
                else if (has && neg) tint = 'bg-[#DC143C]/10 dark:bg-[#DC143C]/[0.08] border-[#DC143C]/30 dark:border-[#DC143C]/25'
                return (
                  <button
                    key={key}
                    onClick={() => { setMonth(key); setView('month') }}
                    className={`rounded-xl border px-4 py-4 text-left transition hover:border-[#DC143C]/40 ${tint}`}
                  >
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{abbr}</div>
                    <div className={`text-lg font-bold mt-2 tabular-nums ${!has ? 'text-slate-400 dark:text-slate-600' : pos ? 'text-emerald-600 dark:text-emerald-300' : 'text-[#DC143C] dark:text-rose-300'}`}>
                      {has ? fmtSignedMoney(pnl) : '—'}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                      {has ? `${t!.tradingDays} days · ${t!.tradeCount} trades` : 'No trades'}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <p className="text-xs text-slate-500 dark:text-slate-400 px-1">
          Tap any day to review the trades you took and add a journal entry. Notes are private to this account.
        </p>
      </div>

      { }
      {activeDate && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm flex items-end sm:items-stretch sm:justify-end"
          onClick={closeDay}
        >
          <div
            className="w-full sm:max-w-md max-h-[92vh] sm:max-h-none sm:h-full bg-white/95 dark:bg-slate-900/90 backdrop-blur-xl border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-white/10 rounded-t-2xl sm:rounded-none flex flex-col shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            { }
            <div className="flex items-start justify-between px-5 sm:px-6 py-4 border-b border-slate-200/70 dark:border-white/10">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {new Date(activeDate + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long' })}
                </div>
                <div className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {new Date(activeDate + 'T00:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}
                </div>
              </div>
              <button
                onClick={closeDay}
                className="text-slate-400 hover:text-[#DC143C] dark:text-slate-500 dark:hover:text-rose-400 transition"
                aria-label="Close"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
              { }
              <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-slate-50/70 dark:bg-white/[0.03] px-4 py-4">
                <div className="pf-stat-label">Net P&amp;L</div>
                <div className={`text-3xl font-bold tabular-nums mt-1 ${dayStats.total >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#DC143C] dark:text-rose-400'}`}>
                  {fmtSignedMoney(dayStats.total)}
                </div>
              </div>

              { }
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] px-3.5 py-3">
                  <div className="pf-stat-label">Trades</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">{dayStats.count}</div>
                </div>
                <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] px-3.5 py-3">
                  <div className="pf-stat-label">Win Rate</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">{dayStats.count ? `${dayStats.winRate.toFixed(0)}%` : '—'}</div>
                </div>
                <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] px-3.5 py-3">
                  <div className="pf-stat-label">Wins / Losses</div>
                  <div className="text-xl font-bold tabular-nums mt-0.5">
                    <span className="text-emerald-600 dark:text-emerald-400">{dayStats.wins}</span>
                    <span className="text-slate-400 dark:text-slate-600"> / </span>
                    <span className="text-[#DC143C] dark:text-rose-400">{dayStats.losses}</span>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-white/50 dark:bg-white/[0.02] px-3.5 py-3">
                  <div className="pf-stat-label">Best / Worst</div>
                  <div className="text-sm font-bold tabular-nums mt-1 leading-tight">
                    <span className="text-emerald-600 dark:text-emerald-400">{dayStats.count ? fmtSignedMoney(dayStats.best) : '—'}</span>
                    <span className="block text-[#DC143C] dark:text-rose-400">{dayStats.count ? fmtSignedMoney(dayStats.worst) : ''}</span>
                  </div>
                </div>
              </div>

              { }
              <div>
                <div className="pf-stat-label mb-2">Trades</div>
                {activeLoading ? (
                  <div className="text-sm text-slate-500 dark:text-slate-400">Loading trades…</div>
                ) : activeTrades.length === 0 ? (
                  <div className="text-sm text-slate-500 dark:text-slate-400 italic">No closed trades on this day.</div>
                ) : (
                  <div className="space-y-1.5">
                    {activeTrades.map(t => {
                      const pnl = t.netPnl ?? t.pnl ?? 0
                      return (
                        <div key={t.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200/70 dark:border-white/[0.06] px-3 py-2 bg-white/50 dark:bg-white/[0.02]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{t.symbol || '—'}</span>
                            {t.side && <span className="text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-white/10 text-slate-600 dark:text-slate-300">{t.side}</span>}
                            <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {t.quantity ? `x${t.quantity}` : ''}{t.closedAt ? ` · ${new Date(t.closedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}
                            </span>
                          </div>
                          <div className={`text-sm font-bold tabular-nums ${pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#DC143C] dark:text-rose-400'}`}>
                            {fmtSignedMoney(pnl)}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              { }
              <div>
                <div className="pf-stat-label mb-2">Journal Note</div>
                <textarea
                  value={activeNote}
                  onChange={e => setActiveNote(e.target.value.slice(0, 5000))}
                  placeholder="How did the session go? Setups, mistakes, emotional state…"
                  className="w-full min-h-[120px] rounded-lg border border-slate-200 dark:border-white/10 bg-white/70 dark:bg-white/[0.03] px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-[#DC143C]/30 resize-y"
                  maxLength={5000}
                />
                <div className="flex items-center justify-between mt-2 text-xs text-slate-400 dark:text-slate-500">
                  <span>{activeNote.length}/5000</span>
                  {savedFlash && <span className="text-emerald-600 dark:text-emerald-400">Saved</span>}
                </div>
              </div>
            </div>

            { }
            <div className="border-t border-slate-200/70 dark:border-white/10 px-5 sm:px-6 py-3 flex items-center justify-end gap-2">
              <button
                onClick={closeDay}
                className="px-4 py-2 text-sm font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5 transition"
              >
                Close
              </button>
              <button
                onClick={saveNote}
                disabled={saving}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#DC143C] text-white hover:bg-[#B91032] transition disabled:opacity-60"
              >
                {saving ? 'Saving…' : 'Save Note'}
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardShell>
  )
}
