'use client'

import { useCallback, useEffect, useState } from 'react'
import { WC_FIELD_STALE_AFTER_MS } from '@/lib/wc-field-freshness'
import { fmtMoney, platformUrlForAccount, WEALTHCHARTS_PLATFORM_URL, type V4Account } from './demo'
import { useV4Cockpit, useV4Credentials, useVisibleTicker } from './live/hooks'
import { revealPassword } from './live/fetchers'
import { BalanceChart, Gauge } from './Charts'
import { Icon } from './icons'
import { TradeseaCredentialRows } from './CredentialsCard'

export default function Overview({
  account,
  onNavigate,
  onOpenPlatform,
}: {
  account: V4Account

  onNavigate?: (view: 'payouts' | 'powerups' | 'statistics') => void

  onOpenPlatform?: () => void
}) {
  const { data: c, loading, reload } = useV4Cockpit(account)

  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  useEffect(() => {
    if (c) setLoadedAt(Date.now())
  }, [c])

  useVisibleTicker(60_000)

  const { data: creds } = useV4Credentials()

  const [password, setPassword] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [copied, setCopied] = useState('')

  const flashCopied = useCallback((label: string) => {
    setCopied(label)
    setTimeout(() => setCopied(''), 1600)
  }, [])
  const copy = useCallback(
    (text: string, label: string) => {
      if (!text) return
      navigator.clipboard?.writeText(text).then(() => flashCopied(label)).catch(() => {})
    },
    [flashCopied],
  )

  const toggleReveal = useCallback(async () => {

    if (showPassword) {
      setShowPassword(false)
      return
    }

    if (password !== null) {
      setShowPassword(true)
      return
    }

    setRevealing(true)
    try {
      const { password: pw } = await revealPassword()
      setPassword(pw ?? '')
      setShowPassword(true)
    } catch {

    } finally {
      setRevealing(false)
    }
  }, [showPassword, password])

  const isTradesea = account.provider === 'tradesea'
  const isNonVol = !!account.provider && account.provider !== 'volumetrica'

  const openPlatform = () => {
    if (isNonVol) {
      window.open(platformUrlForAccount(account), '_blank', 'noopener,noreferrer')
      return
    }
    if (creds?.loginUrl) {
      window.open(creds.loginUrl, '_blank', 'noopener,noreferrer')
      return
    }
    if (onOpenPlatform) {
      onOpenPlatform()
      return
    }
    window.open(platformUrlForAccount(account), '_blank', 'noopener,noreferrer')
  }

  if (!c) {
    return (
      <>
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Platform connections</div>
            <div className="pf-card__label">dxFeed credentials</div>
          </div>
          <div className="pf-v4__grid pf-v4__grid--2">
            <button className="pf-qa__btn" type="button" onClick={openPlatform}>
              <Icon name="chart" /> Open DeepCharts
            </button>
            <button
              className="pf-qa__btn"
              type="button"
              title="Open the WealthCharts platform"
              onClick={() => window.open(WEALTHCHARTS_PLATFORM_URL, '_blank', 'noopener,noreferrer')}
            >
              <Icon name="chart" /> Open WealthCharts
            </button>
            {isTradesea && (
              <button
                className="pf-qa__btn"
                type="button"
                title="Open the Tradesea platform"
                onClick={() => window.open(platformUrlForAccount({ provider: 'tradesea' }), '_blank', 'noopener,noreferrer')}
              >
                <Icon name="chart" /> Open Tradesea
              </button>
            )}
          </div>
        </div>

        <div className="pf-card">
          <div className="pf-empty" style={{ color: 'var(--v4-text-faint)' }}>
            {loading ? 'Loading your cockpit…' : 'Cockpit data is unavailable right now.'}
          </div>
        </div>
      </>
    )
  }

  const pnlUnknown = c.pnlUnknown === true

  const styleTone = pnlUnknown ? '' : c.pnl >= 0 ? 'pos' : 'neg'

  const dataAsOf: string | null = c.balanceDataAsOf ?? c.dataAsOf ?? null
  const floorDataAsOf: string | null = c.drawdownFloorDataAsOf ?? null
  const floorSource = c.drawdownFloorSource ?? null

  const degraded = c.statsDegraded === true
  const equityAge = !degraded && dataAsOf ? describeAge(dataAsOf, account.provider) : null
  const floorAge = !degraded && floorDataAsOf ? describeAge(floorDataAsOf, account.provider) : null

  const readAge = !degraded && loadedAt ? describeAge(new Date(loadedAt).toISOString(), null) : null

  return (
    <>
      {

 }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Platform connections</div>
          <div className="pf-card__label">dxFeed credentials</div>
        </div>
        <div className="pf-v4__grid pf-v4__grid--2">
          <button className="pf-qa__btn" type="button" onClick={openPlatform}>
            <Icon name="chart" /> Open DeepCharts
          </button>
          <button
            className="pf-qa__btn"
            type="button"
            title="Open the WealthCharts platform"
            onClick={() => window.open(WEALTHCHARTS_PLATFORM_URL, '_blank', 'noopener,noreferrer')}
          >
            <Icon name="chart" /> Open WealthCharts
          </button>
          {

 }
          {isTradesea && (
            <button
              className="pf-qa__btn"
              type="button"
              title="Open the Tradesea platform"
              onClick={() => window.open(platformUrlForAccount({ provider: 'tradesea' }), '_blank', 'noopener,noreferrer')}
            >
              <Icon name="chart" /> Open Tradesea
            </button>
          )}
        </div>
      </div>

      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Cockpit</div>
          <h2>Account Overview</h2>
          <p>
            {c.account.styleLabel} {c.account.accountSize / 1000}K {c.account.accountType === 'funded' ? 'funded' : 'evaluation'} account.
            Your path to your next payout, performance, and balance at a glance.
          </p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
          <div className="pf-v4__chip pf-v4__chip--status">
            <span className="dot" /> {c.account.accountType === 'funded' ? 'Funded' : 'Evaluation'} active
          </div>
          {
 }
          <button
            type="button"
            className="pf-cred__link"
            onClick={reload}
            disabled={loading}
            title={'Re-read balance, equity, P&L and drawdown now'}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
            {degraded ? ' · platform read failed' : readAge ? ` · read ${readAge.text}` : ''}
          </button>
        </div>
      </div>

      {

 }
      {degraded && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We could not reach the trading platform for this account&apos;s live figures, so the
          balance, equity, P&amp;L and drawdown below are <strong>not current</strong> — they fall
          back to this account&apos;s starting size. Nothing here has been verified against the
          platform. This page retries on its own; refresh in a moment, and contact support if it
          keeps showing.
        </div>
      )}

      {

 }
      {!degraded && pnlUnknown && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We are still verifying this cycle&apos;s profit on this account, so the P&amp;L figures
          below show as <strong>unavailable</strong> rather than a number. This is{' '}
          <strong>not</strong> a $0 result and it does not affect what you can request — open the
          Payouts tab to see your current payout standing. Balance, equity and drawdown below are
          current.
        </div>
      )}

      { }
      <div className="pf-v4__grid pf-v4__grid--stats">
        <div className="pf-card">
          <div className="pf-stat__label">Account balance</div>
          <div className="pf-stat__value mono">{fmtMoney(c.balance)}</div>
          <div
            className={`pf-stat__delta ${styleTone}`}
            style={pnlUnknown ? { color: 'var(--v4-text-faint)' } : undefined}
          >
            {pnlUnknown
              ? '— P&L unavailable · verifying this cycle'
              : `${fmtMoney(c.pnl, { sign: true })} (${c.pnlPct >= 0 ? '+' : ''}${c.pnlPct.toFixed(1)}%)`}
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">Equity</div>
          <div className="pf-stat__value mono">{fmtMoney(c.equity)}</div>
          <div
            className="pf-stat__delta"
            style={{
              color: degraded || equityAge?.stale ? 'var(--v4-crimson-bright)' : 'var(--v4-text-faint)',
            }}
            title={!degraded && dataAsOf ? fmtAsOf(dataAsOf) : undefined}
          >
            {

 }
            {degraded
              ? 'Unavailable — we could not reach the trading platform'
              : equityAge
                ? `${equityAge.stale ? 'Stale — platform last sent this ' : 'Platform updated this '}${equityAge.text}`
                : readAge
                  ? `Read from the platform ${readAge.text}`
                  : isNonVol
                    ? 'As of last sync'
                    : 'Read at page load'}
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">Net P&amp;L</div>
          <div
            className={`pf-stat__value mono ${styleTone}`}
            style={pnlUnknown ? { color: 'var(--v4-text-faint)' } : undefined}
          >
            {pnlUnknown ? '—' : fmtMoney(c.pnl, { sign: true })}
          </div>
          <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
            {pnlUnknown ? `Verifying this cycle · ${c.tradeCount} trades` : `${c.tradeCount} trades`}
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">Drawdown buffer</div>
          <div className="pf-stat__value mono">{fmtMoney(c.drawdownBuffer)}</div>
          <div
            className="pf-stat__delta"
            style={{
              color: degraded || floorAge?.stale ? 'var(--v4-crimson-bright)' : 'var(--v4-text-faint)',
            }}
            title={!degraded && floorDataAsOf ? fmtAsOf(floorDataAsOf) : undefined}
          >
            {

 }
            {degraded
              ? `${c.drawdownType === 'trailing' ? 'Trailing' : 'End-of-day'} floor unavailable — we could not reach the trading platform`
              : floorSource === 'calculated'
                ? `${c.drawdownType === 'trailing' ? 'Trailing' : 'End-of-day'} floor ${fmtMoney(c.drawdownFloor)} · calculated from your account rules, not published by the platform`
                : `${c.drawdownType === 'trailing' ? 'Trailing' : 'End-of-day'} floor ${fmtMoney(c.drawdownFloor)}${floorAge ? ` · platform sent this ${floorAge.text}` : ''}`}
          </div>
        </div>
      </div>

      { }
      <div className="pf-v4__grid pf-v4__grid--cockpit">
        <div className="pf-card pf-card--accent">
          <div className="pf-card__head">
            <div className="pf-card__title">Account Balance Over Time</div>
            <div className="pf-card__label">Current cycle</div>
          </div>
          <BalanceChart snapshots={c.snapshots} />
        </div>

        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Path to Payout</div>
            <div className="pf-card__label">{c.eligible ? 'Eligible' : 'In progress'}</div>
          </div>
          <div className="pf-prog">
            {c.progress.map((p) => (
              <div className="pf-prog__row" key={p.name}>
                <div className="pf-prog__top">
                  <span className="pf-prog__name">{p.name}</span>
                  <span className="pf-prog__val">{p.text}</span>
                </div>
                <div className="pf-prog__track">
                  <div className={`pf-prog__fill ${p.done ? 'done' : ''}`} style={{ width: `${p.pct}%` }} />
                </div>
              </div>
            ))}
            <div className="pf-prog__summary">
              <div>
                <div className="lbl">You can request up to</div>
                {

 }
                {pnlUnknown ? (
                  <div className="amt" style={{ color: 'var(--v4-text-faint)' }}>—</div>
                ) : (
                  <div className="amt pos">{fmtMoney(c.computedMaxPayout)}</div>
                )}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="lbl">Split</div>
                <div className="pf-prog__val" style={{ fontSize: 14 }}>
                  {Math.round(c.traderSharePct * 100)}/{Math.round((1 - c.traderSharePct) * 100)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Performance</div>
          <div className="pf-card__label">Current cycle</div>
        </div>
        <div className="pf-v4__grid pf-v4__grid--gauges">
          <Gauge
            value={c.winRate}
            label="Win rate"
            centerText={`${Math.round(c.winRate)}%`}
            sub={`${c.tradeCount} trades`}
            tone="emerald"
          />
          <Gauge
            value={Math.min(100, (c.avgWin / 600) * 100)}
            label="Avg win"
            centerText={fmtMoney(c.avgWin)}
            tone="emerald"
          />
          <Gauge
            value={Math.min(100, (Math.abs(c.avgLoss) / 600) * 100)}
            label="Avg loss"
            centerText={fmtMoney(c.avgLoss)}
            tone="crimson"
          />
        </div>
      </div>

      { }
      <div className="pf-v4__grid pf-v4__grid--2">
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Quick actions</div>
          </div>
          <div className="pf-qa">
            <button className="pf-qa__btn" type="button" onClick={() => onNavigate?.('payouts')}>
              <Icon name="payouts" /> Request payout
            </button>
            <button className="pf-qa__btn" type="button" onClick={openPlatform}>
              <Icon name="accounts" /> Open platform
            </button>
            <button className="pf-qa__btn" type="button" onClick={() => onNavigate?.('powerups')}>
              <Icon name="bolt" /> Buy power-ups
            </button>
            <button className="pf-qa__btn" type="button" onClick={() => onNavigate?.('statistics')}>
              <Icon name="statistics" /> Full statistics
            </button>
          </div>
        </div>

        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Account &amp; credentials</div>
            <div className="pf-card__label">{copied ? `${copied} copied` : c.account.styleLabel}</div>
          </div>

          {

 }
          {isTradesea ? (
            <TradeseaCredentialRows volId={c.account.volId} copy={copy} onOpenPlatform={openPlatform} />
          ) : (
          <div className="pf-kv">
            <div className="pf-kv__row">
              <span className="pf-kv__k">Account ID</span>
              <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {c.account.volId}
                <button type="button" className="pf-cred__iconbtn" title="Copy account ID" aria-label="Copy account ID" onClick={() => copy(c.account.volId, 'Account ID')}>
                  <CopyGlyph />
                </button>
              </span>
            </div>
            <div className="pf-kv__row">
              <span className="pf-kv__k">Login email</span>
              <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{creds?.email || '—'}</span>
                {creds?.email && (
                  <button type="button" className="pf-cred__iconbtn" title="Copy login email" aria-label="Copy login email" onClick={() => copy(creds.email, 'Email')}>
                    <CopyGlyph />
                  </button>
                )}
              </span>
            </div>
            <div className="pf-kv__row">
              <span className="pf-kv__k">Password</span>
              <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {creds && !creds.hasPassword ? (
                  <span style={{ color: 'var(--v4-text-faint)', fontFamily: 'inherit', fontWeight: 600, fontSize: 11.5 }}>
                    Check your welcome email or contact support
                  </span>
                ) : (
                  <>
                    <span data-testid="v4-vol-password" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {showPassword ? (password || '') : '••••••••••••'}
                    </span>
                    <button
                      type="button"
                      className="pf-cred__iconbtn"
                      title={showPassword ? 'Hide password' : 'Show password'}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={toggleReveal}
                      disabled={revealing}
                    >
                      {showPassword ? <EyeOffGlyph /> : <EyeGlyph />}
                    </button>
                    {showPassword && password && (
                      <button type="button" className="pf-cred__iconbtn" title="Copy password" aria-label="Copy password" onClick={() => copy(password, 'Password')}>
                        <CopyGlyph />
                      </button>
                    )}
                  </>
                )}
              </span>
            </div>
            <div className="pf-kv__row">
              <span className="pf-kv__k">Platform login</span>
              <span className="pf-kv__v">
                {creds?.loginUrl ? (
                  <a href={creds.loginUrl} target="_blank" rel="noopener noreferrer" className="pf-cred__link">
                    Open DeepCharts →
                  </a>
                ) : (
                  <button type="button" className="pf-cred__link" onClick={openPlatform}>
                    Open DeepCharts →
                  </button>
                )}
              </span>
            </div>
          </div>
          )}

          <div className="pf-card__label" style={{ margin: '14px 0 8px' }}>Account details</div>
          <div className="pf-kv">
            <div className="pf-kv__row"><span className="pf-kv__k">Size</span><span className="pf-kv__v mono">{fmtMoney(c.account.accountSize)}</span></div>
            {

 }
            {c.account.accountType === 'funded' ? (
              <div className="pf-kv__row"><span className="pf-kv__k">Profit target</span><span className="pf-kv__v">None - already funded</span></div>
            ) : (
              <div className="pf-kv__row"><span className="pf-kv__k">Profit target</span><span className="pf-kv__v mono">{fmtMoney(c.profitTarget)}</span></div>
            )}
            <div className="pf-kv__row"><span className="pf-kv__k">Max drawdown ({c.drawdownType})</span><span className="pf-kv__v mono">{fmtMoney(c.maxDrawdown)}</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Contracts (funded)</span><span className="pf-kv__v">{c.fundedContracts} minis / {c.fundedContracts * 10} micros</span></div>
            <div className="pf-kv__row"><span className="pf-kv__k">Max payout</span><span className="pf-kv__v mono">{fmtMoney(c.maxPayoutGross)} gross / {fmtMoney(c.maxPayoutNet)} net</span></div>
          </div>
        </div>
      </div>

    </>
  )
}

function fmtAsOf(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return 'last sync'
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const PROVIDER_STALE_AFTER_MS: Record<string, number> = {

  wealthcharts: WC_FIELD_STALE_AFTER_MS,

  tradesea: 24 * 60 * 60 * 1000,
}
const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000

function describeAge(
  iso: string,
  provider?: string | null,
): { text: string; stale: boolean } {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return { text: 'last sync', stale: false }
  const ageMs = Date.now() - t
  const staleAfter = PROVIDER_STALE_AFTER_MS[String(provider || '').toLowerCase()] ?? DEFAULT_STALE_AFTER_MS

  if (ageMs < 0) return { text: `as of ${fmtAsOf(iso)}`, stale: false }
  const stale = ageMs > staleAfter
  if (ageMs < 5 * 60_000) return { text: 'just now', stale }
  if (ageMs < 60 * 60_000) return { text: `${Math.max(1, Math.round(ageMs / 60_000))} min ago`, stale }
  if (ageMs < 24 * 3_600_000) {
    const h = Math.round(ageMs / 3_600_000)
    return { text: `${h} hour${h === 1 ? '' : 's'} ago`, stale }
  }
  const d = Math.round(ageMs / 86_400_000)
  return { text: `${d} day${d === 1 ? '' : 's'} ago`, stale }
}

function CopyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3" />
    </svg>
  )
}
function EyeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
    </svg>
  )
}
function EyeOffGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
    </svg>
  )
}
