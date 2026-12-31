'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import SiteHeader from '@/components/SiteHeader'

type Row = {
  rank: number
  initials: string
  totalProfit: number
  accountCount: number
}

export default function LeaderboardPage() {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/leaderboard/users?limit=25', { cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = await res.json()
        if (!cancelled) setRows(Array.isArray(json.leaderboard) ? json.leaderboard : [])
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Failed to load leaderboard')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [])

  const fmtMoney = (n: number) => {
    const sign = n < 0 ? '-' : ''
    const abs = Math.abs(n)
    return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }

  const medalFor = (rank: number) => {
    if (rank === 1) return { emoji: '🥇', ring: 'ring-2 ring-yellow-400/60', bg: 'from-yellow-50 to-amber-50' }
    if (rank === 2) return { emoji: '🥈', ring: 'ring-2 ring-slate-300/60', bg: 'from-slate-50 to-gray-50' }
    if (rank === 3) return { emoji: '🥉', ring: 'ring-2 ring-orange-400/50', bg: 'from-orange-50 to-amber-50' }
    return { emoji: '', ring: '', bg: '' }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-gray-50">
      <SiteHeader />

      <main className="pt-6 sm:pt-10 pb-16 px-4 sm:px-6">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-8 sm:mb-12">
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-gradient-to-r from-[#DC143C]/10 to-[#B91C1C]/10 border border-[#DC143C]/20 mb-4">
              <span className="text-xs font-bold tracking-wider text-[#DC143C] uppercase">Live Competition</span>
            </div>
            <h1 className="text-3xl sm:text-5xl font-black mb-3 sm:mb-4 text-slate-900">Highest Total Profit</h1>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-slate-200/70 border border-slate-300 mb-3">
              <span className="text-[11px] font-bold tracking-wider text-slate-600 uppercase">Simulated performance</span>
            </div>
            <p className="text-base sm:text-lg text-slate-600">
              Site-wide leaderboard. Total profit summed across every funded account.
            </p>
            <p className="text-xs sm:text-sm text-slate-500 mt-2">
              Traders shown by initials only. Funded + active accounts.
            </p>
          </div>

          <div className="glass-strong rounded-2xl overflow-hidden shadow-xl">
            {loading ? (
              <div className="p-12 text-center text-slate-500">Loading leaderboard…</div>
            ) : error ? (
              <div className="p-12 text-center text-red-600">Couldn't load leaderboard: {error}</div>
            ) : rows.length === 0 ? (
              <div className="p-12 text-center text-slate-500">No qualifying traders yet — be the first.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[480px]">
                  <thead>
                    <tr className="border-b-2 border-black/10 bg-white/40">
                      <th className="py-4 px-4 sm:px-6 text-left font-bold text-slate-800 w-20">Rank</th>
                      <th className="py-4 px-4 sm:px-6 text-left font-bold text-slate-800">Trader</th>
                      <th className="py-4 px-4 sm:px-6 text-center font-bold text-slate-800 hidden sm:table-cell">Accounts</th>
                      <th className="py-4 px-4 sm:px-6 text-right font-bold text-slate-800">Total Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/8">
                    {rows.map((row) => {
                      const medal = medalFor(row.rank)
                      return (
                        <tr
                          key={`${row.rank}-${row.initials}`}
                          className={medal.bg ? `bg-gradient-to-r ${medal.bg}` : ''}
                        >
                          <td className="py-4 px-4 sm:px-6">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-700">#{row.rank}</span>
                              {medal.emoji && <span className="text-lg">{medal.emoji}</span>}
                            </div>
                          </td>
                          <td className="py-4 px-4 sm:px-6">
                            <div className={`inline-flex items-center justify-center min-w-[64px] px-3 py-1.5 rounded-lg bg-white/80 ${medal.ring} font-mono font-bold tracking-wider text-slate-900`}>
                              {row.initials}
                            </div>
                          </td>
                          <td className="py-4 px-4 sm:px-6 text-center text-slate-600 hidden sm:table-cell">
                            {row.accountCount}
                          </td>
                          <td className={`py-4 px-4 sm:px-6 text-right font-mono font-bold ${row.totalProfit > 0 ? 'text-emerald-600' : row.totalProfit < 0 ? 'text-red-600' : 'text-slate-600'}`}>
                            {fmtMoney(row.totalProfit)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <p className="text-sm text-slate-600 text-center mt-6 font-medium">
            Results not typical. Most evaluation accounts do not pass. Figures shown are simulated performance, not real-money returns.
          </p>
          <p className="text-xs text-slate-500 text-center mt-3">
            Updated as accounts sync from Volumetrica. Traders can opt out in dashboard settings.
          </p>
        </div>
      </main>
    </div>
  )
}
