'use client'

import type { ReactNode } from 'react'

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5 ${className}`}>
      {children}
    </div>
  )
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-zinc-300 mb-4">
      <span className="w-1 h-4 rounded-full bg-gradient-to-b from-red-500 to-red-700" />
      {children}
    </h2>
  )
}

type BadgeTone = 'success' | 'error' | 'warning' | 'info' | 'neutral'

const BADGE_TONES: Record<BadgeTone, string> = {
  success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  error: 'bg-red-500/15 text-red-300 border-red-500/30',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  info: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  neutral: 'bg-zinc-800 text-zinc-400 border-zinc-700/60',
}

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-wide border ${BADGE_TONES[tone]}`}>
      {children}
    </span>
  )
}

export function decisionTone(decision: string | null | undefined): BadgeTone {
  const d = String(decision ?? '').toUpperCase()
  if (d.startsWith('APPROVE')) return 'success'
  if (d.startsWith('DENY')) return 'error'
  if (d.includes('REVIEW') || d.includes('HOLD') || d.includes('FLAG')) return 'warning'
  return 'neutral'
}

export function Spinner() {
  return <div className="w-5 h-5 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="text-sm text-zinc-500 py-8 text-center">{children}</div>
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 mb-4">
      {children}
    </div>
  )
}

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-red-500/60 ${props.className ?? ''}`}
    />
  )
}

export function Button({
  children,
  variant = 'default',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' }) {
  const cls = variant === 'primary'
    ? 'bg-red-500/15 text-red-300 hover:bg-red-500/25 border-red-500/30'
    : 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 border-zinc-700/60'
  return (
    <button
      {...props}
      className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-all duration-150 disabled:opacity-40 disabled:cursor-not-allowed active:scale-[0.97] ${cls} ${props.className ?? ''}`}
    >
      {children}
    </button>
  )
}

export function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 border-b border-zinc-800/60 last:border-0">
      <span className="text-xs text-zinc-500 shrink-0">{label}</span>
      <span className="text-xs text-zinc-200 text-right break-all">{value ?? '—'}</span>
    </div>
  )
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-zinc-500 border-b border-zinc-800">
            {head.map(h => <th key={h} className="py-2 pr-4 font-medium whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/60">{children}</tbody>
      </table>
    </div>
  )
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toISOString().slice(0, 10)
}

export function fmtMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `$${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
