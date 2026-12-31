'use client'

import { useMountReveal } from '@/lib/useCountUp'

interface Props {
  label: string
  value: string
  fraction: number
  tone?: 'crimson' | 'emerald' | 'amber' | 'slate'
  sub?: string
}

const TONES: Record<NonNullable<Props['tone']>, { from: string; to: string; glow: string }> = {
  crimson: { from: '#b91030', to: '#ff2d55', glow: '#DC143C' },
  emerald: { from: '#059669', to: '#34d399', glow: '#10b981' },
  amber: { from: '#d97706', to: '#fbbf24', glow: '#f59e0b' },
  slate: { from: '#475569', to: '#94a3b8', glow: '#64748b' },
}

export default function GaugeTile({ label, value, fraction, tone = 'crimson', sub }: Props) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0))

  const revealed = useMountReveal(clamped)

  const size = 116
  const stroke = 11
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const dash = c * revealed
  const palette = TONES[tone]

  const gradId = `gauge-grad-${tone}`
  const glowId = `gauge-glow-${tone}`

  return (
    <div className="pf-panel flex flex-col items-center justify-center text-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90 overflow-visible">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={palette.from} />
              <stop offset="100%" stopColor={palette.to} />
            </linearGradient>
            <filter id={glowId} x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor={palette.glow} floodOpacity="0.6" />
            </filter>
          </defs>
          { }
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth={stroke}
            className="stroke-slate-200/70 dark:stroke-white/[0.08]"
          />
          { }
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${c - dash}`}
            filter={`url(#${glowId})`}
            style={{ transition: 'stroke-dasharray 1s cubic-bezier(0.22,1,0.36,1)' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center px-2">
          { }
          <span className={`${value.length <= 4 ? 'text-xl lg:text-2xl' : value.length <= 6 ? 'text-lg lg:text-xl' : value.length <= 8 ? 'text-base lg:text-lg' : 'text-sm lg:text-base'} font-bold tabular-nums text-slate-900 dark:text-slate-100 leading-none tracking-tight whitespace-nowrap`}>
            {value}
          </span>
          {sub && (
            <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 mt-1 tabular-nums">{sub}</span>
          )}
        </div>
      </div>
      <span className="pf-stat-label mt-3">{label}</span>
    </div>
  )
}
