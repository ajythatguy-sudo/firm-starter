'use client'

import { fmtMoney, type V4Account } from './demo'
import { useV4Trades } from './live/hooks'

function fmtDur(s: number): string {
  if (s < 0) return '—'
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

function fmtBoost(usd: number): string {
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtWhen(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export default function TradeHistory({
  account,
  limit = 12,
}: {
  account: V4Account
  limit?: number
}) {
  const { data: rows, loading } = useV4Trades(account, limit)

  if (rows === null && loading) {
    return (
      <div className="pf-empty">
        <div className="pf-empty__sub">Loading…</div>
      </div>
    )
  }

  if (!rows || rows.length === 0) {
    return (
      <div className="pf-empty">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 17V7m4 10V11m4 6v-3M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
        <div className="pf-empty__title">No trades yet</div>
        <p className="pf-empty__sub">
          No closed trades on this account yet. Once you start trading, your fills land here.
        </p>
      </div>
    )
  }

  return (
    <div className="pf-table-wrap">
      <table className="pf-table">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Side</th>
            <th className="num">Qty</th>
            <th className="num">Net P&amp;L</th>
            <th className="num">Duration</th>
            <th className="when">Closed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id}>
              <td className="sym">{t.symbol}</td>
              <td>
                <span className={`pf-side pf-side--${t.side.toLowerCase()}`}>{t.side}</span>
              </td>
              <td className="num mono">{t.quantity}</td>
              <td className={`num mono ${t.netPnl >= 0 ? 'pos' : 'neg'}`}>
                {fmtMoney(t.netPnl, { sign: true })}
                {t.boostCredit && (
                  <span
                    className="pf-boost-badge"
                    title={`Session Profit Boost credit on this trade (${t.boostCredit.status === 'accrued_wc' ? 'accrued to your ledger' : 'credited to your balance'})`}
                  >
                    PowerUp +{fmtBoost(t.boostCredit.creditUsd)}
                  </span>
                )}
              </td>
              <td className="num mono">{fmtDur(t.durationSeconds)}</td>
              <td className="when mono">{fmtWhen(t.closedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
