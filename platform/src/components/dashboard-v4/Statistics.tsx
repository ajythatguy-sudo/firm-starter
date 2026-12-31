'use client'

import { fmtMoney, type V4Account } from './demo'
import { useV4Cockpit, useV4Stats } from './live/hooks'
import { BalanceChart, Gauge } from './Charts'

export default function Statistics({ account }: { account: V4Account }) {
  const { data: c } = useV4Cockpit(account)
  const { data: s, loading } = useV4Stats(account)

  if (!s) {
    return (
      <>
        <div className="pf-v4__section-head">
          <div>
            <div className="pf-v4__eyebrow">Analytics</div>
            <h2>Statistics</h2>
            <p>
              Equity curve, win rate, and the rest of your performance for the current cycle on your
              {' '}{account.styleLabel} {account.accountSize / 1000}K account.
            </p>
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-empty">
            <div className="pf-empty__title">{loading ? 'Loading…' : 'No statistics available'}</div>
          </div>
        </div>
      </>
    )
  }

  const degraded = s.statsDegraded === true || c?.statsDegraded === true

  const pnlUnknown = c?.pnlUnknown === true

  const tiles: { label: string; value: string; tone?: 'pos' | 'neg'; note?: string }[] = [
    pnlUnknown
      ? { label: 'Total P&L', value: '—', note: 'Verifying this cycle' }
      : { label: 'Total P&L', value: fmtMoney(s.totalPnl, { sign: true }), tone: s.totalPnl >= 0 ? 'pos' : 'neg' },
    { label: 'Profit factor', value: s.profitFactor >= 99 ? '99+' : s.profitFactor.toFixed(2) },
    { label: 'Avg daily P&L', value: fmtMoney(s.averageDailyPnl, { sign: true }), tone: s.averageDailyPnl >= 0 ? 'pos' : 'neg' },
    { label: 'Best day', value: fmtMoney(s.biggestWinDay, { sign: true }), tone: 'pos' },
    { label: 'Worst day', value: fmtMoney(s.biggestLossDay, { sign: true }), tone: 'neg' },
    { label: 'Best trade', value: fmtMoney(s.bestTrade, { sign: true }), tone: 'pos' },
    { label: 'Worst trade', value: fmtMoney(s.worstTrade, { sign: true }), tone: 'neg' },
    { label: 'Max drawdown', value: fmtMoney(s.maxDrawdown) },
  ]

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Analytics</div>
          <h2>Statistics</h2>
          <p>
            Equity curve, win rate, and the rest of your performance for the current cycle on your
            {' '}{account.styleLabel} {account.accountSize / 1000}K account.
          </p>
        </div>
        <div className="pf-v4__chip pf-v4__chip--status">
          <span className="dot" /> {degraded ? 'Figures unavailable' : `${s.tradingDays} trading days`}
        </div>
      </div>

      {!degraded && pnlUnknown && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We are still verifying this cycle&apos;s profit on this account, so Total P&amp;L shows as
          <strong> unavailable</strong> rather than a number. This is <strong>not</strong> a $0
          result, and it does not affect what you can request — open the Payouts tab for your
          current payout standing.
        </div>
      )}

      {degraded && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We could not reach the trading platform for this account, so the figures below are
          <strong> not current</strong> — the day counts, drawdown and high-water mark fall back to
          what we can derive locally and have <strong>not</strong> been verified against the
          platform. Do not read them as your payout standing. This page retries on its own; refresh
          in a moment, and contact support if it keeps showing.
        </div>
      )}

      { }
      <div className="pf-v4__grid pf-stats__tiles">
        {tiles.map((t) => (
          <div className="pf-card pf-stats__tile" key={t.label}>
            <div className="pf-stat__label">{t.label}</div>
            <div
              className={`pf-stats__tile-val mono ${t.tone ?? ''}`}
              style={t.note ? { color: 'var(--v4-text-faint)' } : undefined}
            >
              {t.value}
            </div>
            {t.note && (
              <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                {t.note}
              </div>
            )}
          </div>
        ))}
      </div>

      { }
      <div className="pf-card pf-card--accent">
        <div className="pf-card__head">
          <div className="pf-card__title">Equity Curve</div>
          <div className="pf-card__label">Current cycle</div>
        </div>
        {c ? (
          <BalanceChart snapshots={c.snapshots} />
        ) : (
          <div className="pf-empty">
            <div className="pf-empty__title">Loading…</div>
          </div>
        )}
      </div>

      { }
      <div className="pf-v4__grid pf-v4__grid--2">
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Win rate</div>
            <div className="pf-card__label">Trade level</div>
          </div>
          <div className="pf-v4__grid pf-v4__grid--gauges">
            <Gauge value={s.tradeWinRate} label="Trade win rate" centerText={`${Math.round(s.tradeWinRate)}%`} sub={`${s.tradeCount} trades`} tone="emerald" />
            <Gauge value={s.dayWinRate} label="Day win rate" centerText={`${Math.round(s.dayWinRate)}%`} sub={`${s.winningDays}/${s.tradingDays} days`} tone="emerald" />
            <Gauge value={Math.min(100, (s.profitFactor / 3) * 100)} label="Profit factor" centerText={s.profitFactor >= 99 ? '99+' : s.profitFactor.toFixed(2)} tone="emerald" />
          </div>
        </div>

        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Win / loss breakdown</div>
            <div className="pf-card__label">Per trade</div>
          </div>
          <div className="pf-kv">
            <div className="pf-kv__row"><span className="pf-kv__k">Winning trades</span><span className="pf-kv__v mono pos">{s.tradeWins}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Losing trades</span><span className="pf-kv__v mono neg">{s.tradeLosses}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Average win</span><span className="pf-kv__v mono pos">{fmtMoney(s.avgWin, { sign: true })}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Average loss</span><span className="pf-kv__v mono neg">{fmtMoney(s.avgLoss, { sign: true })}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Winning days</span><span className="pf-kv__v mono">{s.winningDays}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Losing days</span><span className="pf-kv__v mono">{s.losingDays}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">High-water mark</span><span className="pf-kv__v mono">{fmtMoney(s.highWaterMark)}</span></div>
          </div>
        </div>
      </div>
    </>
  )
}
