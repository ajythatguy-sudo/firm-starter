'use client'

import { useRef, useState, useCallback } from 'react'
import type { V4Snapshot } from './demo'
import { fmtMoney } from './demo'

export function BalanceChart({ snapshots }: { snapshots: V4Snapshot[] }) {
  const W = 720
  const H = 240
  const PAD = { t: 16, r: 8, b: 24, l: 8 }
  const pts = snapshots.map((s) => s.balance)

  const svgRef = useRef<SVGSVGElement | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const min = pts.length ? Math.min(...pts) : 0
  const max = pts.length ? Math.max(...pts) : 1
  const range = max - min || 1
  const innerW = W - PAD.l - PAD.r
  const innerH = H - PAD.t - PAD.b

  const x = useCallback((i: number) => PAD.l + (i / (pts.length - 1)) * innerW, [pts.length, innerW])
  const y = useCallback((v: number) => PAD.t + innerH - ((v - min) / range) * innerH, [innerH, min, range])

  const idxFromClientX = useCallback(
    (clientX: number): number => {
      const svg = svgRef.current
      if (!svg || pts.length < 2) return 0
      const rect = svg.getBoundingClientRect()
      const ratio = rect.width ? (clientX - rect.left) / rect.width : 0
      const svgX = ratio * W
      const raw = ((svgX - PAD.l) / innerW) * (pts.length - 1)
      return Math.max(0, Math.min(pts.length - 1, Math.round(raw)))
    },
    [pts.length, innerW]
  )

  const handleMove = useCallback(
    (clientX: number) => setHoverIdx(idxFromClientX(clientX)),
    [idxFromClientX]
  )

  if (pts.length < 2) return null

  const linePath = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const areaPath = `${linePath} L${x(pts.length - 1).toFixed(1)},${(PAD.t + innerH).toFixed(1)} L${x(0).toFixed(1)},${(PAD.t + innerH).toFixed(1)} Z`

  const first = snapshots[0]
  const last = snapshots[snapshots.length - 1]

  const active = hoverIdx == null ? null : snapshots[hoverIdx]
  const ax = hoverIdx == null ? 0 : x(hoverIdx)
  const ay = hoverIdx == null ? 0 : y(pts[hoverIdx])

  const TT_W = 108
  const TT_H = 38
  const ttX = Math.max(PAD.l, Math.min(W - PAD.r - TT_W, ax - TT_W / 2))
  const ttAbove = ay > PAD.t + TT_H + 12
  const ttY = ttAbove ? ay - TT_H - 12 : ay + 12

  return (
    <div className="pf-chart">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Account balance over time"
        onMouseMove={(e) => handleMove(e.clientX)}
        onMouseLeave={() => setHoverIdx(null)}
        onTouchStart={(e) => { if (e.touches[0]) handleMove(e.touches[0].clientX) }}
        onTouchMove={(e) => { if (e.touches[0]) handleMove(e.touches[0].clientX) }}
        onTouchEnd={() => setHoverIdx(null)}
        style={{ touchAction: 'pan-y' }}
      >
        <defs>
          <linearGradient id="v4-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#dc143c" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#dc143c" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="v4-line" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#ff1f4b" />
            <stop offset="100%" stopColor="#dc143c" />
          </linearGradient>
        </defs>
        { }
        <rect x="0" y="0" width={W} height={H} fill="transparent" />
        { }
        {[0.25, 0.5, 0.75].map((g) => (
          <line
            key={g}
            x1={PAD.l}
            x2={W - PAD.r}
            y1={PAD.t + innerH * g}
            y2={PAD.t + innerH * g}
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="1"
          />
        ))}
        <path d={areaPath} fill="url(#v4-area)" />
        <path d={linePath} fill="none" stroke="url(#v4-line)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

        { }
        {hoverIdx == null && (
          <>
            <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1])} r="4" fill="#ff1f4b" />
            <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1])} r="8" fill="#ff1f4b" opacity="0.18" />
          </>
        )}

        { }
        {active && (
          <g pointerEvents="none">
            <line x1={ax} x2={ax} y1={PAD.t} y2={PAD.t + innerH} stroke="rgba(255,255,255,0.28)" strokeWidth="1" strokeDasharray="3 3" />
            <circle cx={ax} cy={ay} r="8" fill="#ff1f4b" opacity="0.18" />
            <circle cx={ax} cy={ay} r="4" fill="#ff1f4b" stroke="#0b0b0f" strokeWidth="1.5" />
            <g transform={`translate(${ttX}, ${ttY})`}>
              <rect width={TT_W} height={TT_H} rx="7" fill="rgba(14,14,18,0.94)" stroke="rgba(220,20,60,0.45)" strokeWidth="1" />
              <text x="9" y="15" fill="#a9a7b0" fontSize="7.5" fontFamily="'JetBrains Mono', monospace" letterSpacing="0.04em">{active.date}</text>
              <text x="9" y="29" fill="#f5f5f5" fontSize="10.5" fontWeight="800" fontFamily="'JetBrains Mono', monospace">{fmtMoney(active.balance)}</text>
            </g>
          </g>
        )}
      </svg>
      <div className="pf-chart__foot">
        <span>{first.date}</span>
        <span>{fmtMoney(min)}</span>
        <span>{fmtMoney(max)}</span>
        <span>{last.date}</span>
      </div>
    </div>
  )
}

export function Gauge({
  value,
  label,
  centerText,
  sub,
  tone = 'crimson',
}: {
  value: number
  label: string
  centerText: string
  sub?: string
  tone?: 'crimson' | 'emerald'
}) {
  const R = 48
  const C = 2 * Math.PI * R
  const clamped = Math.max(0, Math.min(100, value))
  const dash = (clamped / 100) * C
  const stroke = tone === 'emerald' ? '#34d399' : '#dc143c'
  const glow = tone === 'emerald' ? 'rgba(52,211,153,0.5)' : 'rgba(220,20,60,0.5)'

  const len = centerText.length
  const centerSize = len <= 4 ? 22 : len <= 6 ? 19 : len <= 8 ? 16 : 13.5

  const figureY = sub ? 56 : 60

  return (
    <div className="pf-gauge">
      <svg viewBox="0 0 120 120" aria-label={`${label}: ${centerText}`}>
        <circle cx="60" cy="60" r={R} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="10" />
        <circle
          cx="60"
          cy="60"
          r={R}
          fill="none"
          stroke={stroke}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${C}`}
          transform="rotate(-90 60 60)"
          style={{ filter: `drop-shadow(0 0 6px ${glow})` }}
        />
        <text
          x="60"
          y={figureY}
          textAnchor="middle"
          dominantBaseline="central"
          className="pf-gauge__center-svg"
          fill="#f5f5f5"
          fontSize={centerSize}
          fontWeight="800"
          fontFamily="'JetBrains Mono', monospace"
        >
          {centerText}
        </text>
        {sub && (
          <text x="60" y="78" textAnchor="middle" dominantBaseline="central" fill="#a9a7b0" fontSize="9.5" fontFamily="'JetBrains Mono', monospace">
            {sub}
          </text>
        )}
      </svg>
      <div className="pf-gauge__label">{label}</div>
    </div>
  )
}
