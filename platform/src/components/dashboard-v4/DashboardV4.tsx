'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, useCallback, useMemo } from 'react'
import './dashboard-v4.css'
import { Icon } from './icons'
import { V4_ACCOUNTS } from './demo'
import Overview from './Overview'
import Accounts from './Accounts'
import Statistics from './Statistics'
import CalendarView from './CalendarView'
import PowerUps from './PowerUps'
import Payouts from './Payouts'
import Affiliate from './Affiliate'
import Giveaway from './Giveaway'
import Kyc from './Kyc'
import Certificates from './Certificates'
import Profile from './Profile'
import AddAccountPanel from './AddAccountPanel'
import EmptyAccounts from './EmptyAccounts'
import {
  fmtMoney,
  buildV4Cockpit,
  platformUrlForAccount,
  V4_ACTIVE_POWERS_SEED,
  V4_OWNED_POWERS_SEED,
  v4NewInstanceId,
  type V4Account,
  type V4OwnedPower,
} from './demo'
import { useIsLive } from './live/V4Mode'

const GIVEAWAY_LIVE = false

type ViewKey =
  | 'overview'
  | 'accounts'
  | 'giveaway'
  | 'payouts'
  | 'statistics'
  | 'calendar'
  | 'powerups'
  | 'affiliate'
  | 'certificates'
  | 'kyc'
  | 'profile'

const NAV: { group: string; items: { key: ViewKey; label: string; icon: string; badge?: string }[] }[] = [
  {
    group: 'Featured',
    items: [{ key: 'giveaway', label: 'Win a prize', icon: 'trophy', badge: 'prize' }],
  },
  {
    group: 'Trading',
    items: [
      { key: 'overview', label: 'Overview', icon: 'overview' },
      { key: 'accounts', label: 'Accounts', icon: 'accounts' },
      { key: 'statistics', label: 'Statistics', icon: 'statistics' },
      { key: 'calendar', label: 'Trading Journal', icon: 'calendar' },
    ],
  },
  {
    group: 'Earnings',
    items: [
      { key: 'payouts', label: 'Payouts', icon: 'payouts' },
      { key: 'affiliate', label: 'Affiliate', icon: 'share' },
      { key: 'powerups', label: 'Power-Ups', icon: 'powerups' },
      { key: 'certificates', label: 'Certificates', icon: 'certificates' },
    ],
  },
  {
    group: 'Account',
    items: [
      { key: 'kyc', label: 'KYC', icon: 'kyc' },
      { key: 'profile', label: 'Profile', icon: 'profile' },
    ],
  },
]

const PAGE_META: Record<ViewKey, { title: string; sub: string }> = {
  overview: { title: 'Overview', sub: 'Your cockpit' },
  giveaway: { title: 'Win a prize', sub: `A judged skill contest for ${BRAND.name} traders` },
  accounts: { title: 'Accounts', sub: 'All your trading accounts' },
  payouts: { title: 'Payouts', sub: 'Request and track payouts' },
  affiliate: { title: 'Affiliate', sub: 'Your referral link, stats, and commissions' },
  statistics: { title: 'Statistics', sub: 'Deep performance analytics' },
  calendar: { title: 'Trading Journal', sub: 'Daily P&L journal' },
  powerups: { title: 'Power-Ups', sub: 'The Vault: rule waivers and perks' },
  certificates: { title: 'Certificates', sub: 'Funded and payout milestones' },
  kyc: { title: 'KYC', sub: 'Identity verification' },
  profile: { title: 'Profile', sub: 'Details, billing, payment methods, and preferences' },
}

export interface DashboardV4User {
  name: string
  surname: string
  email: string

  isAdmin?: boolean

  isAffiliateAdmin?: boolean
}

export default function DashboardV4({
  accounts: liveAccounts,
  breachedAccounts: liveBreached,
  user: liveUser,
  activePowers: controlledActive,
  ownedPowers: controlledOwned,
  onActivatePower: controlledActivate,
  onLivePurchase,
  banner,
}: {

  accounts?: V4Account[]

  breachedAccounts?: V4Account[]

  user?: DashboardV4User

  activePowers?: Record<string, string[]>

  ownedPowers?: V4OwnedPower[]

  onActivatePower?: (instanceId: string, accountId: string) => void

  onLivePurchase?: () => void

  banner?: React.ReactNode
} = {}) {
  const live = useIsLive()
  const accounts = live ? liveAccounts ?? [] : V4_ACCOUNTS
  const breachedAccounts = live ? liveBreached ?? [] : []

  const recentlyBreached = useMemo(
    () =>
      breachedAccounts.filter((a) => {
        if (!a.resetEligibleUntil) return false
        return new Date(a.resetEligibleUntil).getTime() > Date.now()
      }),
    [breachedAccounts],
  )

  const [view, setView] = useState<ViewKey>('overview')

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')

    const valid: ViewKey[] = ['overview', 'accounts', ...(GIVEAWAY_LIVE ? ['giveaway' as ViewKey] : []), 'payouts', 'statistics', 'calendar', 'powerups', 'affiliate', 'certificates', 'kyc', 'profile']
    if (t && (valid as string[]).includes(t)) setView(t as ViewKey)
  }, [])
  const [open, setOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [acctIdx, setAcctIdxState] = useState(0)

  const setAcctIdx = useCallback((idx: number) => {
    setAcctIdxState(idx)
    try {
      const id = accounts[idx]?.id
      if (id) window.localStorage.setItem('pf-v4-selected-account', id)
    } catch {   }
  }, [accounts])

  const [demoHasAccounts] = useState(true)

  const [demoOwned, setDemoOwned] = useState<V4OwnedPower[]>(() => [...V4_OWNED_POWERS_SEED])
  const [demoActive, setDemoActive] = useState<Record<string, string[]>>(() => ({ ...V4_ACTIVE_POWERS_SEED }))

  const ownedPowers = live ? controlledOwned ?? [] : demoOwned
  const activePowers = live ? controlledActive ?? {} : demoActive

  const buyPower = (powerId: string) => {
    if (live) return
    setDemoOwned((prev) => [...prev, { instanceId: v4NewInstanceId(powerId), powerId }])
  }

  const activateOwnedPower = (instanceId: string, accountId: string) => {
    if (live) {
      controlledActivate?.(instanceId, accountId)
      return
    }
    const owned = demoOwned.find((o) => o.instanceId === instanceId)
    if (!owned) return
    setDemoOwned((prev) => prev.filter((o) => o.instanceId !== instanceId))
    setDemoActive((prev) => {
      const cur = prev[accountId] ?? []
      if (cur.includes(owned.powerId)) return prev
      return { ...prev, [accountId]: [...cur, owned.powerId] }
    })
  }

  useEffect(() => {
    if (accounts.length === 0) return
    let storedId: string | null = null
    try { storedId = window.localStorage.getItem('pf-v4-selected-account') } catch {   }
    if (storedId) {
      const idx = accounts.findIndex((a) => a.id === storedId)
      if (idx >= 0 && idx !== acctIdx) { setAcctIdxState(idx); return }
      if (idx >= 0) return
    }
    if (acctIdx > accounts.length - 1) setAcctIdxState(0)

  }, [accounts.length])

  const hasAccounts = live ? accounts.length > 0 : demoHasAccounts
  const account: V4Account | undefined = accounts[acctIdx]

  const demoCockpit = !live && account ? buildV4Cockpit(account) : null
  const headerBalance = demoCockpit ? demoCockpit.balance : (account as any)?.balance ?? null
  const navEligible = demoCockpit?.eligible ?? false

  const userName = live ? `${liveUser?.name ?? ''} ${liveUser?.surname ?? ''}`.trim() || 'Trader' : 'Jordan Doe'
  const userMail = live ? liveUser?.email ?? '' : 'trader@example.test'
  const initials =
    (live
      ? `${liveUser?.name?.[0] ?? ''}${liveUser?.surname?.[0] ?? ''}`
      : 'JD'
    ).toUpperCase() || 'RL'

  const giveawayVisible = GIVEAWAY_LIVE
  const visibleNav = NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => item.key !== 'giveaway' || giveawayVisible),
  })).filter((section) => section.items.length > 0)

  const go = (k: ViewKey) => {
    setView(k)
    setOpen(false)
  }

  return (
    <div className={`pf-v4 ${open ? 'is-open' : ''}`}>
      <div className="pf-v4__bg" />

      <div className="pf-v4__shell">
        { }
        <aside className="pf-v4__sidebar">
          <div className="pf-v4__brand">
            <img src="/pilot-logo-white.png" alt={BRAND.name} />
            {!live && <span style={{ fontSize: 11, letterSpacing: 1, fontWeight: 700 }}>DEMO</span>}
          </div>

          <button className="pf-v4__cta pf-v4__cta--add" onClick={() => setAddOpen(true)}>
            <Icon name="plus" />
            Add Account
          </button>

          <nav className="pf-v4__nav">
            {visibleNav.map((section) => (
              <div key={section.group}>
                <div className="pf-v4__nav-group">{section.group}</div>
                {section.items.map((item) => (
                  <button
                    key={item.key}
                    className={`pf-v4__nav-link ${view === item.key ? 'active' : ''}`}
                    onClick={() => go(item.key)}
                  >
                    <Icon name={item.icon} />
                    {item.label}
                    {item.key === 'payouts' && navEligible && <span className="pf-v4__nav-badge">1</span>}
                    {item.badge && <span className="pf-v4__nav-badge pf-v4__nav-badge--label">{item.badge}</span>}
                  </button>
                ))}
              </div>
            ))}
            {
 }
            {(liveUser?.isAdmin || liveUser?.isAffiliateAdmin) && (
              <div>
                <div className="pf-v4__nav-group">Admin</div>
                {liveUser?.isAdmin && (
                  <a className="pf-v4__nav-link" href="/admin" style={{ textDecoration: 'none' }}>
                    <Icon name="settings" />
                    Admin Panel
                  </a>
                )}
                {

 }
                <a className="pf-v4__nav-link" href="/affiliate-admin" style={{ textDecoration: 'none' }}>
                  <Icon name="users" />
                  Affiliate Admin
                </a>
              </div>
            )}
          </nav>

          <button className="pf-v4__cta" onClick={() => go('payouts')}>
            <Icon name="payouts" />
            Request Payout
          </button>

          <div className="pf-v4__help">
            <a
              className="pf-v4__help-btn"
              href={BRAND.community}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="discord" />
              Discord
            </a>
            <a
              className="pf-v4__help-btn"
              href={`mailto:${BRAND.support}?subject=${BRAND.name}%20Support%20Request`}
            >
              <Icon name="support" />
              Support
            </a>
          </div>

          <div className="pf-v4__user">
            <div className="pf-v4__avatar">{initials}</div>
            <div className="pf-v4__user-meta">
              <div className="pf-v4__user-name">{userName}</div>
              <div className="pf-v4__user-mail">{userMail}</div>
            </div>
            <button
              className="pf-v4__logout"
              aria-label="Log out"
              onClick={() => {
                window.location.href = '/api/auth/logout'
              }}
            >
              <Icon name="logout" />
            </button>
          </div>
        </aside>

        <div className="pf-v4__overlay" onClick={() => setOpen(false)} />

        { }
        <div className="pf-v4__main">
          <header className="pf-v4__topbar">
            <button className="pf-v4__menu-btn" onClick={() => setOpen(!open)} aria-label="Toggle menu">
              <Icon name="menu" />
            </button>
            <div className="pf-v4__topbar-title">
              <h1>{PAGE_META[view].title}</h1>
              <p>{PAGE_META[view].sub}</p>
            </div>
            <div className="pf-v4__topbar-spacer" />

            {hasAccounts && account ? (
              <>
                <label className="pf-v4__switcher">
                  <span className="dot" />
                  <span className="label-text">Account</span>
                  <select value={acctIdx} onChange={(e) => setAcctIdx(Number(e.target.value))}>
                    {accounts.map((a, i) => (
                      <option key={a.id} value={i}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron" />
                </label>

                {headerBalance != null && (
                  <span className="pf-v4__chip pf-v4__chip--bal">
                    <span className="mono">{fmtMoney(headerBalance)}</span>
                  </span>
                )}
                <span className="pf-v4__chip pf-v4__chip--status">
                  <span className="dot" /> Active
                </span>
              </>
            ) : (
              <span className="pf-v4__chip pf-v4__chip--status pf-v4__chip--muted">No accounts yet</span>
            )}
          </header>

          <main className="pf-v4__content">
            {
 }
            {banner}

            {view === 'overview' && (
              <>
                {

 }
                {recentlyBreached.length > 0 && (
                  <div className="pf-card pf-card--accent" style={{ marginBottom: 16 }}>
                    <div className="pf-card__head">
                      <div className="pf-card__title">
                        {recentlyBreached.length === 1
                          ? 'An account breached a trading rule'
                          : 'Accounts breached a trading rule'}
                      </div>
                      <div className="pf-card__label">
                        {recentlyBreached.length} account{recentlyBreached.length === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="pf-qa">
                      <button type="button" className="pf-qa__btn" onClick={() => go('accounts')}>
                        Review breached accounts
                      </button>
                    </div>
                  </div>
                )}
                {hasAccounts && account ? (
                  <Overview
                    account={account}
                    onNavigate={(v) => go(v)}
                    onOpenPlatform={() =>
                      window.open(platformUrlForAccount(account), '_blank', 'noopener,noreferrer')
                    }
                  />
                ) : (
                  <EmptyAccounts onAdd={() => setAddOpen(true)} context="overview" />
                )}
              </>
            )}

            {view === 'accounts' && (
              <Accounts
                hasAccounts={hasAccounts}
                accounts={accounts}
                breachedAccounts={breachedAccounts}
                onAddAccount={() => setAddOpen(true)}
                activePowers={activePowers}
                ownedPowers={ownedPowers}
                onActivatePower={activateOwnedPower}
                onGoToVault={() => go('powerups')}
              />
            )}

            {view === 'statistics' && account && <Statistics account={account} />}

            {view === 'calendar' && account && <CalendarView account={account} />}

            {view === 'powerups' && (
              <PowerUps
                accounts={accounts}
                ownedPowers={ownedPowers}
                activePowers={activePowers}
                onBuy={buyPower}
                onActivate={activateOwnedPower}
                onLivePurchase={onLivePurchase}
              />
            )}

            {view === 'affiliate' && <Affiliate />}

            {view === 'giveaway' && giveawayVisible && <Giveaway />}

            {view === 'payouts' && (
              <Payouts
                accounts={accounts}
                accountEmail={userMail}
                onVerify={() => go('kyc')}
              />
            )}

            {view === 'certificates' && <Certificates accounts={accounts} />}

            {view === 'kyc' && <Kyc />}

            {view === 'profile' && <Profile />}
          </main>
        </div>
      </div>

      <AddAccountPanel open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  )
}
