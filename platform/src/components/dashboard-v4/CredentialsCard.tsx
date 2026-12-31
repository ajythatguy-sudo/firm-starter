'use client'

import { BRAND } from '@/config/brand'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useV4Credentials } from './live/hooks'
import { revealPassword, resetTradingPassword } from './live/fetchers'
import { platformUrlForAccount } from './demo'

export default function CredentialsCard({
  volId,
  label,
  provider,
  onOpenPlatform,
}: {

  volId: string

  label?: string

  provider?: string | null

  onOpenPlatform?: () => void
}) {
  const isWealthCharts = (provider ?? '').toLowerCase() === 'wealthcharts'
  const isTradesea = (provider ?? '').toLowerCase() === 'tradesea'

  const { data: creds } = useV4Credentials()

  const [password, setPassword] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [copied, setCopied] = useState('')

  const [resetting, setResetting] = useState(false)
  const [resetMsg, setResetMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const [justReset, setJustReset] = useState(false)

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

  const doResetTradingPassword = useCallback(async () => {
    if (resetting) return
    if (!window.confirm('Reset your DeepCharts login password? Your current password will stop working and a new one will be shown here and emailed to you.')) return
    setResetting(true)
    setResetMsg(null)
    try {
      const { password: pw } = await resetTradingPassword()
      if (pw) { setPassword(pw); setShowPassword(true); setJustReset(true) }
      setResetMsg({ ok: true, text: 'Done. Use your email + this new password to log in to DeepCharts. We also emailed it to you.' })
    } catch (e: any) {
      setResetMsg({ ok: false, text: e?.payload?.error || e?.message || 'Could not reset. Please try again or contact support.' })
    } finally {
      setResetting(false)
    }
  }, [resetting])

  const openPlatform = () => {
    if (isWealthCharts || isTradesea) {
      if (onOpenPlatform) {
        onOpenPlatform()
        return
      }
      window.open(
        platformUrlForAccount({ provider: isTradesea ? 'tradesea' : 'wealthcharts' }),
        '_blank',
        'noopener,noreferrer',
      )
      return
    }
    if (creds?.loginUrl) {
      window.open(creds.loginUrl, '_blank', 'noopener,noreferrer')
      return
    }
    onOpenPlatform?.()
  }

  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Account &amp; credentials</div>
        <div className="pf-card__label">{copied ? `${copied} copied` : label}</div>
      </div>

      {

 }
      {isTradesea ? (
        <TradeseaCredentialRows volId={volId} copy={copy} onOpenPlatform={openPlatform} />
      ) : isWealthCharts ? (
        <div className="pf-kv">
          <div className="pf-kv__row">
            <span className="pf-kv__k">Account ID</span>
            <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {volId}
              <button type="button" className="pf-cred__iconbtn" title="Copy account ID" aria-label="Copy account ID" onClick={() => copy(volId, 'Account ID')}>
                <CopyGlyph />
              </button>
            </span>
          </div>
          <div
            style={{
              marginTop: 4, padding: '10px 12px', borderRadius: 8,
              background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.25)',
              fontSize: 12.5, lineHeight: 1.5,
            }}
          >
            <strong style={{ color: '#7dd3fc' }}>Check your email for your WealthCharts login.</strong>{' '}
            <span style={{ color: 'var(--v4-text-dim)' }}>
              WealthCharts sends your username and password directly to your inbox when your account
              is created — search your email for &quot;WealthCharts&quot;. Then use the button below to
              open the platform and sign in.
            </span>
          </div>
          <div className="pf-kv__row" style={{ marginTop: 8 }}>
            <span className="pf-kv__k">Platform login</span>
            <span className="pf-kv__v">
              <button type="button" className="pf-cred__link" onClick={openPlatform}>
                Open WealthCharts →
              </button>
            </span>
          </div>
        </div>
      ) : (
      <>
      {

 }
      <div className="pf-kv">
        <div className="pf-kv__row">
          <span className="pf-kv__k">Account ID</span>
          <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {volId}
            <button type="button" className="pf-cred__iconbtn" title="Copy account ID" aria-label="Copy account ID" onClick={() => copy(volId, 'Account ID')}>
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
            {creds && !creds.hasPassword && !justReset ? (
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
        {
 }
        <div className="pf-kv__row" style={{ alignItems: 'flex-start' }}>
          <span className="pf-kv__k">Can&rsquo;t log in?</span>
          <span className="pf-kv__v" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <button
              type="button"
              className="pf-cred__link"
              onClick={doResetTradingPassword}
              disabled={resetting}
              style={{ textAlign: 'left' }}
            >
              {resetting ? 'Resetting…' : 'Reset DeepCharts password'}
            </button>
            {resetMsg && (
              <span style={{ fontSize: 11.5, lineHeight: 1.45, color: resetMsg.ok ? '#4ade80' : '#f87171' }}>
                {resetMsg.text}
              </span>
            )}
            <span style={{ fontSize: 11, color: 'var(--v4-text-faint)' }}>
              Your DeepCharts login is your email above + this password (not your {BRAND.name} website password).
            </span>
          </span>
        </div>
      </div>
      </>
      )}
    </div>
  )
}

export const RTRADER_PRO_DOWNLOAD_URL = 'https://downloads.rithmic.com/rtraderpro.msi'

interface TradeseaCreds {
  rithmicUserId: string | null
  hasPassword: boolean
}

async function fetchTradeseaCredentials(): Promise<TradeseaCreds> {
  const res = await fetch('/api/tradesea/credentials')
  if (!res.ok) throw new Error(`tradesea credentials failed: ${res.status}`)
  const body = await res.json()
  return { rithmicUserId: body?.rithmicUserId ?? null, hasPassword: !!body?.hasPassword }
}

async function revealTradeseaPassword(): Promise<string | null> {
  const res = await fetch('/api/tradesea/credentials?reveal=1', {
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!res.ok) throw new Error(`tradesea reveal failed: ${res.status}`)
  const body = await res.json()
  return body?.rithmicPassword ?? null
}

export function TradeseaCredentialRows({
  volId,
  copy,
  onOpenPlatform,
}: {

  volId: string

  copy: (text: string, label: string) => void

  onOpenPlatform: () => void
}) {
  const [creds, setCreds] = useState<TradeseaCreds | null>(null)
  const [password, setPassword] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchTradeseaCredentials()
      .then((c) => { if (!cancelled) setCreds(c) })
      .catch(() => { if (!cancelled) setCreds({ rithmicUserId: null, hasPassword: false }) })
    return () => {
      cancelled = true
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current)
    }
  }, [])

  const toggleReveal = useCallback(async () => {

    if (showPassword) {
      setShowPassword(false)
      setPassword(null)
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
      return
    }

    setRevealing(true)
    try {
      const pw = await revealTradeseaPassword()
      setPassword(pw ?? '')
      setShowPassword(true)
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current)
      revealTimerRef.current = setTimeout(() => {
        setShowPassword(false)
        setPassword(null)
        revealTimerRef.current = null
      }, 60_000)
    } catch {

    } finally {
      setRevealing(false)
    }
  }, [showPassword])

  return (
    <div className="pf-kv">
      <div className="pf-kv__row">
        <span className="pf-kv__k">Account ID</span>
        <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {volId}
          <button type="button" className="pf-cred__iconbtn" title="Copy account ID" aria-label="Copy account ID" onClick={() => copy(volId, 'Account ID')}>
            <CopyGlyph />
          </button>
        </span>
      </div>
      <div className="pf-kv__row">
        <span className="pf-kv__k">Rithmic User ID</span>
        <span className="pf-kv__v mono" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{creds?.rithmicUserId || '—'}</span>
          {creds?.rithmicUserId && (
            <button type="button" className="pf-cred__iconbtn" title="Copy Rithmic User ID" aria-label="Copy Rithmic User ID" onClick={() => copy(creds.rithmicUserId!, 'Rithmic User ID')}>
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
              <span data-testid="v4-rithmic-password" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
        <span className="pf-kv__k">Platform</span>
        <span className="pf-kv__v">
          <button type="button" className="pf-cred__link" onClick={onOpenPlatform}>
            Open Tradesea →
          </button>
        </span>
      </div>
      <div className="pf-kv__row">
        <span className="pf-kv__k">Trading app</span>
        <span className="pf-kv__v" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <a href={RTRADER_PRO_DOWNLOAD_URL} className="pf-cred__link" rel="noopener noreferrer">
            Download R|Trader Pro →
          </a>
          <span style={{ fontSize: 11, color: 'var(--v4-text-faint)' }}>
            Log in to R|Trader Pro with the Rithmic User ID and password above (not your {BRAND.name} website login).
          </span>
        </span>
      </div>
    </div>
  )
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
