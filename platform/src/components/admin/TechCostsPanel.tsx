'use client'

import { useEffect, useState } from 'react'

type LineKind = 'live' | 'estimate' | 'variable'
type Category = 'infra' | 'trading' | 'payments' | 'ai' | 'kyc' | 'email' | 'support' | 'marketing' | 'other'

interface Line {
  vendor: string
  category: Category
  amountUsd: number
  kind: LineKind
  note: string
}

interface TechCostsReport {
  lines: Line[]
  totals: { fixedUsd: number; liveUsd: number; monthlyUsd: number; marketingBudgetUsd?: number }
  generatedAt: string
}

const CATEGORY_LABELS: Record<Category, string> = {
  infra: 'Infrastructure',
  trading: 'Trading vendor',
  payments: 'Payments',
  ai: 'AI',
  kyc: 'KYC',
  email: 'Email',
  support: 'Support staff',
  marketing: 'Marketing (planned ad budgets)',
  other: 'Other',
}

const CATEGORY_ORDER: Category[] = ['trading', 'ai', 'support', 'infra', 'kyc', 'email', 'payments', 'other']

function fmtUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

function fmtUsd2(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

type TabKey = 'live' | 'fixed' | 'total'

export function TechCostsPanel() {
  const [report, setReport] = useState<TechCostsReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabKey>('total')
  const [collapsed, setCollapsed] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetch('/api/admin/tech-costs')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setReport(d) })
      .catch(err => { if (!cancelled) setError(err?.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  if (loading && !report) {
    return <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 h-40 animate-pulse" />
  }
  if (error || !report) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 text-sm text-zinc-400">
        {error ? `Failed to load tech costs: ${error}` : 'No tech-cost data.'}
      </div>
    )
  }

  const nonMarketing = report.lines.filter(l => l.category !== 'marketing')
  const visibleLines = tab === 'total'
    ? nonMarketing
    : nonMarketing.filter(l => (tab === 'live' ? l.kind === 'live' : l.kind === 'estimate'))
  const marketingLines = report.lines.filter(l => l.category === 'marketing')
  const marketingTotal = report.totals.marketingBudgetUsd
    ?? marketingLines.reduce((sum, l) => sum + l.amountUsd, 0)

  const byCategory = CATEGORY_ORDER
    .map(cat => ({
      category: cat,
      lines: visibleLines.filter(l => l.category === cat),
      subtotal: visibleLines
        .filter(l => l.category === cat)
        .reduce((sum, l) => sum + l.amountUsd, 0),
    }))
    .filter(group => group.lines.length > 0)

  const tabAmount: Record<TabKey, number> = {
    live: report.totals.liveUsd,
    fixed: report.totals.fixedUsd,
    total: report.totals.monthlyUsd,
  }
  const tabColor: Record<TabKey, string> = {
    live: 'text-emerald-400',
    fixed: 'text-blue-400',
    total: 'text-white',
  }
  const tabSubtitle: Record<TabKey, string> = {
    live: 'Live usage-based: Volumetrica + Anthropic only.',
    fixed: 'Fixed estimates (not live): Vercel, Fly, Resend, Workspace, gateway.',
    total: `Live + fixed est. ≈ ${fmtUsd(report.totals.monthlyUsd * 12)} / year run-rate.`,
  }

  return (
    <div className="bg-gradient-to-br from-zinc-800/70 to-zinc-800/40 border border-zinc-700/60 rounded-xl overflow-hidden">
      { }
      <button
        type="button"
        onClick={() => setCollapsed(c => !c)}
        className="w-full flex items-center justify-between gap-3 px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30 hover:bg-zinc-900/50 transition-colors text-left"
        aria-expanded={!collapsed}
      >
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Tech Stack Costs</span>
          {collapsed ? (
            <span className="text-sm font-semibold text-white tabular-nums">{fmtUsd(report.totals.monthlyUsd)}/mo</span>
          ) : (
            <span className="text-[11px] text-zinc-400">Live usage (Volumetrica + Anthropic) + fixed plan estimates</span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[10px] text-zinc-400 hidden sm:inline">
            {report.generatedAt && new Date(report.generatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
          <svg
            className={`w-4 h-4 text-zinc-400 transition-transform ${collapsed ? '' : 'rotate-180'}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {collapsed ? null : (
      <>
      <div className="grid grid-cols-3 divide-x divide-zinc-700/50 border-b border-zinc-700/50">
        {(['live', 'fixed', 'total'] as const).map(key => {
          const active = tab === key
          return (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`p-4 sm:p-5 text-left transition-colors ${active ? 'bg-zinc-900/60' : 'bg-transparent hover:bg-zinc-900/30'}`}
            >
              <div className={`text-[10px] sm:text-xs font-semibold uppercase tracking-wider mb-1 ${active ? 'text-zinc-200' : 'text-zinc-400'}`}>
                {key === 'live' ? 'Live' : key === 'fixed' ? 'Fixed est.' : 'Total / mo'}
              </div>
              <div className={`text-xl sm:text-2xl font-bold tabular-nums ${tabColor[key]}`}>
                {fmtUsd(tabAmount[key])}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1 truncate">{tabSubtitle[key]}</div>
            </button>
          )
        })}
      </div>

      { }
      <div>
        {byCategory.length === 0 ? (
          <div className="px-5 py-6 text-center text-sm text-zinc-400">No {tab} costs to show.</div>
        ) : byCategory.map(group => (
          <div key={group.category} className="border-b border-zinc-700/30 last:border-b-0">
            <div className="flex items-center justify-between px-5 py-2 bg-zinc-900/40">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                {CATEGORY_LABELS[group.category]}
              </span>
              <span className="text-xs text-zinc-300 font-semibold tabular-nums">{fmtUsd(group.subtotal)}/mo</span>
            </div>
            <div className="divide-y divide-zinc-800/60">
              {group.lines.map(line => (
                <div key={line.vendor} className="flex items-start justify-between gap-4 px-5 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm text-zinc-200">{line.vendor}</span>
                      <KindChip kind={line.kind} />
                      {/^mentom/i.test(line.vendor) && (
                        <span className="text-[9px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-600/20 text-amber-300" title="Verify this Mentom line is not also counted in the Mercury 'other' bucket. Possible double-count.">
                          Verify vs Mercury other
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">{line.note}</div>
                  </div>
                  <div className={`text-sm font-semibold tabular-nums shrink-0 ${line.amountUsd > 0 ? 'text-zinc-100' : 'text-zinc-500'}`}>
                    {line.amountUsd > 0 ? fmtUsd2(line.amountUsd) : '—'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {

 }
      {marketingLines.length > 0 && (
        <div className="border-t border-zinc-700/50">
          <div className="flex items-center justify-between px-5 py-2 bg-amber-900/15">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-amber-300 uppercase tracking-wider">
                {CATEGORY_LABELS.marketing}
              </span>
              <span className="text-[9px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-600/20 text-amber-300">
                Display only
              </span>
            </div>
            <span className="text-xs text-amber-200 font-semibold tabular-nums">{fmtUsd(marketingTotal)}/mo</span>
          </div>
          <div className="divide-y divide-zinc-800/60">
            {marketingLines.map(line => (
              <div key={line.vendor} className="flex items-start justify-between gap-4 px-5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm text-zinc-200">{line.vendor}</span>
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">{line.note}</div>
                </div>
                <div className="text-sm font-semibold tabular-nums shrink-0 text-amber-200">
                  {fmtUsd2(line.amountUsd)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      { }
      <div className="px-5 py-3 text-[11px] text-zinc-400 border-t border-zinc-700/50 bg-zinc-900/20 leading-relaxed">
        Per-transaction % fees (Mentom, InstaSettle, Authnet 2.9%+$0.10) net out of revenue, so they don&apos;t show here.
        Mercury counterparty debits already appear in the cycle header&apos;s <span className="text-zinc-400">Money Out</span> bucket — this panel is the forward-looking bill.
        Planned ad budgets (Marketing section above) are display-only; actual Reddit / Google ad debits already appear in the cycle header&apos;s ads total so we don&apos;t double-count.
      </div>
      </>
      )}
    </div>
  )
}

function KindChip({ kind }: { kind: LineKind }) {
  if (kind === 'live') {
    return <span className="text-[9px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-600/20 text-emerald-300">Live</span>
  }
  if (kind === 'variable') {
    return <span className="text-[9px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-zinc-700/60 text-zinc-400">% of vol</span>
  }
  return <span className="text-[9px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-600/20 text-blue-300">Fixed est.</span>
}
