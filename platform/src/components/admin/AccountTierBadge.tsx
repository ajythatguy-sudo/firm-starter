'use client'

import { isLegacyAccount } from '@/lib/accountRules'

export function AccountTierBadge({
  splitBasisAt,
  createdAt,
  className = '',
}: {
  splitBasisAt?: string | null
  createdAt?: string | null
  className?: string
}) {
  const legacy = isLegacyAccount({ splitBasisAt, createdAt })
  const basis = splitBasisAt ?? createdAt ?? null
  const date = fmtBasis(basis)
  const split = legacy ? '80/20' : '90/10'
  const label = legacy ? 'LEGACY' : 'NEW'
  const cls = legacy
    ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
    : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'

  const meaning = legacy
    ? '80/20 split, 100%-of-profit requests (per-size payout caps)'
    : '90/10 split, 50%-of-profit requests (per-size payout caps)'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${cls} ${className}`}
      title={`${label} payout tier — ${meaning}. Tier basis (split_basis_at ?? created_at): ${basis ?? 'unknown'}`}
    >
      {label}
      <span className="font-mono normal-case opacity-80">· {split}</span>
      {date && <span className="font-mono normal-case opacity-60">· {date}</span>}
    </span>
  )
}

export function ProviderBadge({
  provider,
  className = '',
}: {
  provider?: string | null
  className?: string
}) {
  const key = (provider || 'volumetrica').toLowerCase()
  const map: Record<string, { label: string; cls: string; title: string }> = {
    volumetrica: {
      label: 'DeepCharts',
      cls: 'bg-rose-500/15 text-rose-200 border-rose-500/30',
      title: 'Platform: DeepCharts (Volumetrica / dxFeed) — the default platform',
    },
    wealthcharts: {
      label: 'WealthCharts',
      cls: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/40',
      title: 'Platform: WealthCharts',
    },
    tradesea: {
      label: 'Tradesea',
      cls: 'bg-indigo-500/15 text-indigo-200 border-indigo-500/40',
      title: 'Platform: Tradesea (Rithmic-backed)',
    },
    invalid: {
      label: 'Invalid provider',
      cls: 'bg-red-500/15 text-red-200 border-red-500/40',
      title: 'Platform identity is conflicting or incomplete; provider actions are disabled',
    },
  }
  const p = map[key] ?? {
    label: provider || 'Unknown',
    cls: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/40',
    title: `Platform: ${provider || 'unknown'}`,
  }
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide border ${p.cls} ${className}`}
      title={p.title}
    >
      {p.label}
    </span>
  )
}

export function UserTierChip({
  summary,
  className = '',
}: {
  summary?: 'new' | 'legacy' | 'mixed' | null
  className?: string
}) {
  if (!summary) return null
  const map = {
    new: {
      label: 'NEW',
      cls: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
      title: 'All of this trader’s accounts are new-tier (90/10 split)',
    },
    legacy: {
      label: 'LEGACY',
      cls: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
      title: 'All of this trader’s accounts are legacy-tier (80/20 split)',
    },
    mixed: {
      label: 'MIXED',
      cls: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
      title: 'Holds both legacy (80/20) and new (90/10) accounts',
    },
  } as const
  const s = map[summary]
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${s.cls} ${className}`}
      title={s.title}
    >
      {s.label}
    </span>
  )
}

function fmtBasis(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`
}
