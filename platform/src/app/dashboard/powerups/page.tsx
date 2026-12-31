'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import Script from 'next/script'
import DashboardShell from '@/components/DashboardShell'
import { useDashboardAccount } from '@/lib/useDashboardAccount'
import { isPowerupHeld, isPowerupConsumed } from '@/lib/powerups'
import { SESSION_WINDOWS, SESSION_TZ, type SessionVariant } from '@/lib/session-boosts'

import { PowerupPurchaseModal, AUTHNET_ACCEPT_JS_URL } from '@/components/powerups/PowerupPurchaseModal'

function sessionWindowLabel(variant: SessionVariant): string {
  const w = SESSION_WINDOWS[variant]
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`
  return `${hh(w.startHour)}-${hh(w.endHour)} ET`
}

interface Powerup {
  type: string
  label: string
  description: string
  usd?: number
  ruleKey: string | null
  scope: string
  pricePer100Usd?: number
  enabled?: boolean

  consumable?: boolean
}

interface PowerupInfoMeta {
  limit: string
  howItWorks: string
}

const CONDUCT_WAIVER_INFO: PowerupInfoMeta = {
  limit: 'Single use — covers your next payout on this account. Spent after that one payout (whether or not the rule came up); buy it again to cover another.',
  howItWorks:
    'A conduct waiver that stands down the matching rule on your NEXT payout review for this account. It is single-use: once that payout is evaluated the waiver is spent — whether or not the rule came up — and you buy it again to cover another payout.',
}

const POWERUP_INFO: Record<string, PowerupInfoMeta> = {
  balance_boost: {
    limit: 'Repeatable — buy as many times as you need while the account is in drawdown. Each purchase adds balance.',
    howItWorks:
      'Adds real balance back to an account that is below its starting balance. You choose how much to add (in $100 increments) up to the amount that brings you back to even, and pay a fee on the credit.',
  },

  session_boost_ny: {
    limit: 'Single session - one New York session (08:00-17:00 ET) on the account you activate it on.',
    howItWorks:
      'Buy it into your inventory, then activate it on an account to schedule the NEXT New York session. During that session every closed trade earns +10% in your favor.',
  },
  session_boost_asia: {
    limit: 'Single session - one Asia session (18:00-03:00 ET) on the account you activate it on.',
    howItWorks:
      'Buy it into your inventory, then activate it on an account to schedule the NEXT Asia session. During that session every closed trade earns +10% in your favor.',
  },
  session_boost_london: {
    limit: 'Single session - one London session (03:00-08:00 ET) on the account you activate it on.',
    howItWorks:
      'Buy it into your inventory, then activate it on an account to schedule the NEXT London session. During that session every closed trade earns +10% in your favor.',
  },
  mae: CONDUCT_WAIVER_INFO,
  bot: CONDUCT_WAIVER_INFO,
  doubling: CONDUCT_WAIVER_INFO,
  over_trading: CONDUCT_WAIVER_INFO,
  scheduled_event: CONDUCT_WAIVER_INFO,
  profit_concentration: CONDUCT_WAIVER_INFO,
}

function getPowerupInfo(type: string): PowerupInfoMeta {
  return POWERUP_INFO[type] ?? CONDUCT_WAIVER_INFO
}

interface Account {
  id: string
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  status: string
  balance?: number
  initialBalance?: number
  volHeader?: string
  powerups?: Record<string, { purchasedAt: string; orderRef: string; consumedByPayoutId?: string; consumedAt?: string }>
}

interface InventoryItem {
  id: string
  type: string

  variant?: 'ny' | 'asia' | 'london' | null
  label: string
  description: string
  purchasedAt: string
  orderRef?: string | null

  amountUsd?: number | null
}

export default function PowerupsPage() {
  const router = useRouter()

  const [loading, setLoading] = useState(true)
  const [powerups, setPowerups] = useState<Powerup[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])

  const [inventory, setInventory] = useState<InventoryItem[]>([])
  const [persistedAccountId, setPersistedAccountId] = useDashboardAccount()
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)

  const [purchaseTarget, setPurchaseTarget] = useState<Powerup | null>(null)

  const [boostAmountUsd, setBoostAmountUsd] = useState<number | null>(null)

  const [infoTarget, setInfoTarget] = useState<Powerup | null>(null)

  const trackEvent = useCallback((eventType: string, metadata?: Record<string, unknown>) => {
    if (typeof window === 'undefined') return
    try {
      fetch('/api/track-checkout-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          sessionId: 'powerups',
          eventType,
          paymentMethod: 'card',
          metadata: metadata || null,
        }),
      }).catch(() => {})
    } catch {

    }
  }, [])

  const fetchAccounts = useCallback(async (): Promise<Account[]> => {
    const res = await fetch('/api/accounts', { cache: 'no-store' })
    if (res.status === 401) {
      router.push('/login')
      return []
    }
    if (!res.ok) return []
    const data = await res.json()

    return ((data.accounts || []) as Account[]).filter(
      (a) => a.accountType === 'funded' || a.accountType === 'evaluation',
    )
  }, [router])

  const fetchInventory = useCallback(async (): Promise<InventoryItem[]> => {
    try {
      const res = await fetch('/api/powerups/inventory', { cache: 'no-store' })
      if (!res.ok) return []
      const data = await res.json()
      return (data.inventory || []) as InventoryItem[]
    } catch {
      return []
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [powerupsRes, fundedAccounts, inv] = await Promise.all([
        fetch('/api/powerups', { cache: 'no-store' }),
        fetchAccounts(),
        fetchInventory(),
      ])

      if (powerupsRes.status === 401) {
        router.push('/login')
        return
      }
      if (powerupsRes.ok) {
        const data = await powerupsRes.json()

        const catalog = data.powerups || {}
        setPowerups(Object.values(catalog) as Powerup[])
      }

      setAccounts(fundedAccounts)
      setInventory(inv)

      const persisted = persistedAccountId
        ? fundedAccounts.find(
            (a) => a.id === persistedAccountId || a.volumetricaAccountId === persistedAccountId,
          )
        : null
      const active = fundedAccounts.find((a) => a.status === 'active')
      const chosen = persisted || active || fundedAccounts[0] || null
      setSelectedAccountId(chosen?.id ?? null)
    } catch {

    } finally {
      setLoading(false)
    }
  }, [fetchAccounts, fetchInventory, persistedAccountId, router])

  useEffect(() => {
    loadAll()

  }, [])

  useEffect(() => {
    trackEvent('powerup_viewed')
  }, [trackEvent])

  const refreshAccounts = useCallback(async () => {
    const funded = await fetchAccounts()
    setAccounts(funded)
  }, [fetchAccounts])

  const refreshAccountsAndInventory = useCallback(async () => {
    const [funded, inv] = await Promise.all([fetchAccounts(), fetchInventory()])
    setAccounts(funded)
    setInventory(inv)
  }, [fetchAccounts, fetchInventory])

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  )

  const inventoryGroups = useMemo(() => {
    const groups: { type: string; label: string; description: string; variant?: 'ny' | 'asia' | 'london' | null; items: InventoryItem[] }[] = []
    const byType = new Map<string, number>()
    for (const item of inventory) {

      const groupKey = item.type === 'balance_boost' ? `${item.type}:${item.amountUsd ?? 0}` : item.type
      const label = item.type === 'balance_boost' && item.amountUsd
        ? `${item.label} (+$${item.amountUsd.toLocaleString()})`
        : item.label
      const idx = byType.get(groupKey)
      if (idx === undefined) {
        byType.set(groupKey, groups.length)
        groups.push({ type: item.type, label, description: item.description, variant: item.variant ?? null, items: [item] })
      } else {
        groups[idx].items.push(item)
      }
    }
    return groups
  }, [inventory])

  const onSelectAccount = (id: string) => {
    setSelectedAccountId(id)
    setPersistedAccountId(id)
  }

  const isOwned = (type: string) => isPowerupHeld(type, selectedAccount?.powerups?.[type])

  const isSpent = (type: string) => isPowerupConsumed(selectedAccount?.powerups?.[type])

  const ownedPowerups = useMemo(() => {
    const owned = selectedAccount?.powerups ?? {}
    return Object.entries(owned)
      .filter(([type, meta]) => isPowerupHeld(type, meta))
      .map(([type, meta]) => {
        const powerup = powerups.find((p) => p.type === type)
        return powerup ? { powerup, purchasedAt: meta?.purchasedAt } : null
      })
      .filter((x): x is { powerup: Powerup; purchasedAt: string } => Boolean(x))
  }, [selectedAccount, powerups])

  const drawdownGap = useMemo(() => {
    if (!selectedAccount) return 0
    const initial = selectedAccount.initialBalance
    const balance = selectedAccount.balance
    if (typeof initial !== 'number' || typeof balance !== 'number') return 0
    return initial - balance
  }, [selectedAccount])

  const boostMaxUsd = useMemo(
    () => (drawdownGap > 0 ? Math.floor(drawdownGap / 100) * 100 : 0),
    [drawdownGap],
  )

  useEffect(() => {
    if (typeof window === 'undefined' || powerups.length === 0) return
    const boost = new URLSearchParams(window.location.search).get('boost')
    if (!boost || !['ny', 'asia', 'london'].includes(boost)) return
    const p = powerups.find((x) => x.type === `session_boost_${boost}`)
    if (p) {
      setBoostAmountUsd(null)
      setPurchaseTarget(p)
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [powerups])

  const FEATURED_TYPES = ['balance_boost', 'session_boost_ny', 'session_boost_asia', 'session_boost_london', 'bot']
  const featuredPowerups = useMemo(
    () =>
      FEATURED_TYPES.map((t) => powerups.find((p) => p.type === t)).filter(
        (p): p is Powerup => Boolean(p),
      ),
    [powerups],
  )
  const otherPowerups = useMemo(
    () => powerups.filter((p) => !FEATURED_TYPES.includes(p.type)),
    [powerups],
  )

  const renderPowerupCard = (p: Powerup) => {

    if (p.type === 'balance_boost') {
      return (
        <BalanceBoostCard
          key={p.type}
          powerup={p}
          accountActive={selectedAccount?.status === 'active'}
          drawdownGap={drawdownGap}
          maxUsd={boostMaxUsd}
          onBuy={(amountUsd) => {
            trackEvent('powerup_selected', { powerupType: p.type, amountUsd })
            setBoostAmountUsd(amountUsd)
            setPurchaseTarget(p)
          }}
          onMoreInfo={() => setInfoTarget(p)}
        />
      )
    }

    const isSession = p.type.startsWith('session_boost_')
    const owned = isSession ? false : isOwned(p.type)

    const spent = isSession ? false : isSpent(p.type)
    const accountActive = selectedAccount?.status === 'active'
    const comingSoon = p.enabled === false
    const canPurchase = !owned && !comingSoon && (isSession || accountActive)

    return (
      <div
        key={p.type}
        className="flex flex-col h-full bg-white/80 dark:bg-slate-900/70 backdrop-blur-sm rounded-2xl border border-slate-200/70 dark:border-[#DC143C]/20 shadow-sm overflow-hidden"
      >
        <div className="flex flex-col h-full p-5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 min-w-0">{p.label}</h2>

            { }
            {comingSoon ? (
              <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 whitespace-nowrap">
                Coming soon
              </span>
            ) : owned ? (
              <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 whitespace-nowrap">
                Active
              </span>
            ) : spent ? (
              <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 whitespace-nowrap">
                Spent
              </span>
            ) : (
              <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">
                Not active
              </span>
            )}
          </div>

          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{p.description}</p>
          {spent && (
            <p className="text-xs font-medium text-amber-600 dark:text-amber-400 mt-1.5">
              Used on your last payout — buy again to cover your next one.
            </p>
          )}

          { }
          <button
            type="button"
            onClick={() => setInfoTarget(p)}
            className="mt-2 self-start text-xs font-medium text-[#DC143C] hover:underline"
          >
            More info
          </button>

          { }
          <div className="flex-grow" />

          {comingSoon ? (

            <div className="mt-4 flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-slate-400 dark:text-slate-500">Available soon</p>
              <button
                disabled
                className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-medium bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500 cursor-not-allowed"
              >
                Coming soon
              </button>
            </div>
          ) : (
            <div className="mt-4 flex items-center justify-between gap-3">
              { }
              <p className="text-xl font-bold text-slate-900 dark:text-slate-100">
                ${(p.usd ?? 0).toLocaleString()}
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {p.consumable ? ' per payout' : ' one-time'}
                </span>
              </p>

              {owned ? (
                <button
                  disabled
                  className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-medium bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300 cursor-default"
                >
                  Purchased
                </button>
              ) : (
                <button
                  onClick={() => {
                    trackEvent('powerup_selected', { powerupType: p.type, usd: p.usd })
                    setBoostAmountUsd(null)
                    setPurchaseTarget(p)
                  }}
                  disabled={!canPurchase}
                  className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-semibold bg-[#DC143C] hover:bg-[#b91030] disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors"
                >
                  Buy now
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <DashboardShell>
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />

      <div className="max-w-5xl mx-auto">
        <header className="mb-6">
          <h1 className="text-xl lg:text-2xl font-bold text-slate-900 dark:text-slate-100">Powerups</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Optional per-account add-ons for your evaluation and funded accounts.
          </p>
        </header>

        { }
        {loading && (
          <div className="space-y-3">
            <div className="skeleton h-[72px] rounded-2xl" />
            <div className="skeleton h-[140px] rounded-2xl" />
            <div className="skeleton h-[140px] rounded-2xl" />
          </div>
        )}

        { }
        {!loading && accounts.length === 0 && (
          <div className="text-center py-12 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm">
            <div className="w-16 h-16 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">No eligible accounts yet</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Powerups apply to active evaluation and funded accounts. Start an evaluation to unlock them.
            </p>
          </div>
        )}

        { }
        {!loading && accounts.length > 0 && (
          <>
            { }
            <div className="mb-5 p-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Account</label>
              {accounts.length > 1 ? (
                <select
                  value={selectedAccount?.id ?? ''}
                  onChange={(e) => onSelectAccount(e.target.value)}
                  className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-red-500 focus:border-red-500 min-h-[44px]"
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.volHeader ? `${acc.volHeader} · ` : ''}${acc.accountSize.toLocaleString()} {acc.accountType === 'evaluation' ? 'Evaluation' : 'Funded'} · {acc.status}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {selectedAccount?.volHeader ? `${selectedAccount.volHeader} · ` : ''}
                  ${selectedAccount?.accountSize.toLocaleString()} {selectedAccount?.accountType === 'evaluation' ? 'Evaluation' : 'Funded'} · {selectedAccount?.status}
                </p>
              )}
              {selectedAccount && selectedAccount.status !== 'active' && (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                  Powerups can only be purchased on an active account.
                </p>
              )}
            </div>

            {

 }
            {inventory.length > 0 && (
              <div className="mb-5 p-4 lg:p-5 bg-white dark:bg-slate-900 rounded-2xl border border-red-100 dark:border-red-900/30 shadow-sm">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    My Power-Ups <span className="text-slate-400 dark:text-slate-500">· ready to activate</span>
                  </h2>
                  <span className="text-xs font-medium text-slate-400 dark:text-slate-500">
                    {inventory.length} owned
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                  Activate a power-up onto one of your active accounts. Each activation consumes one
                  and locks it to that account — copy-trading does not share it with your other accounts.
                </p>
                <ul className="space-y-2.5">
                  {inventoryGroups.map((group) => (
                    <InventoryActivateRow
                      key={group.type}
                      group={group}
                      eligibleAccounts={accounts.filter((a) => a.status === 'active')}
                      defaultAccountId={selectedAccount?.status === 'active' ? selectedAccount.id : undefined}
                      onActivated={async (consumedItemId) => {
                        trackEvent('powerup_activated', {
                          powerupType: group.type,
                          itemId: consumedItemId,
                        })
                        await refreshAccountsAndInventory()
                      }}
                    />
                  ))}
                </ul>
              </div>
            )}

            {

 }
            {selectedAccount && (
              <div className="mb-5 p-4 lg:p-5 bg-white dark:bg-slate-900 rounded-2xl border border-red-100 dark:border-red-900/30 shadow-sm">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Active Power-Ups
                  </h2>
                  <span className="text-xs font-medium text-slate-400 dark:text-slate-500">
                    {ownedPowerups.length} owned
                  </span>
                </div>

                {ownedPowerups.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No power-ups on this account yet — add one below.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {ownedPowerups.map(({ powerup, purchasedAt }) => (
                      <li
                        key={powerup.type}
                        className="flex items-start justify-between gap-3 p-3 rounded-xl bg-red-50/60 dark:bg-red-950/20 border border-red-100 dark:border-red-900/30"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {powerup.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {powerup.description}
                          </p>
                          {purchasedAt && (
                            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                              Purchased {new Date(purchasedAt).toLocaleDateString()}
                            </p>
                          )}
                        </div>
                        <span className="flex-shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-red-500/10 text-red-600 dark:bg-red-500/15 dark:text-red-300 whitespace-nowrap">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                          Active
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {

 }
            {(featuredPowerups.length > 0 || otherPowerups.length > 0) && (
              <div className="mt-8 pt-6 border-t border-slate-200/70 dark:border-slate-800">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-1">Add a power-up</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mb-1">
                  Buy a new power-up for this account. Tap &ldquo;More info&rdquo; on any card for how it works
                  and how many times it can be applied.
                </p>
                <p className="text-xs font-medium text-[#DC143C] mb-4">
                  Power-ups apply per account — buy + activate one for each account you want covered.
                </p>

                {featuredPowerups.length > 0 && (
                  <>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
                      Most popular
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-6">
                      {featuredPowerups.map((p) => renderPowerupCard(p))}
                    </div>
                  </>
                )}

                {otherPowerups.length > 0 && (
                  <>
                    {featuredPowerups.length > 0 && (
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
                        More powerups
                      </h3>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {otherPowerups.map((p) => renderPowerupCard(p))}
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      { }
      {purchaseTarget && (purchaseTarget.type.startsWith('session_boost_') || selectedAccount) && (
        <PowerupPurchaseModal
          powerup={purchaseTarget}
          accountId={selectedAccount?.id ?? ''}
          boostAmountUsd={purchaseTarget.type === 'balance_boost' ? boostAmountUsd : null}
          onClose={() => setPurchaseTarget(null)}
          onSuccess={async () => {
            trackEvent('powerup_purchased', {
              powerupType: purchaseTarget.type,
              ...(purchaseTarget.type === 'balance_boost'
                ? { amountUsd: boostAmountUsd }
                : { usd: purchaseTarget.usd }),
            })

            await refreshAccountsAndInventory()
            setPurchaseTarget(null)
            setBoostAmountUsd(null)
          }}
          onFailure={(message) => {
            trackEvent('powerup_failed', {
              powerupType: purchaseTarget.type,
              error: message,
              ...(purchaseTarget.type === 'balance_boost' ? { amountUsd: boostAmountUsd } : {}),
            })
          }}

          onReclamp={(allowedMaxUsd) => {
            const clamped = Math.floor(allowedMaxUsd / 100) * 100
            setBoostAmountUsd(clamped >= 100 ? clamped : null)
          }}
        />
      )}

      { }
      {infoTarget && (
        <PowerupInfoModal powerup={infoTarget} onClose={() => setInfoTarget(null)} />
      )}
    </DashboardShell>
  )
}

function PowerupInfoModal({
  powerup,
  onClose,
}: {
  powerup: Powerup
  onClose: () => void
}) {
  const info = getPowerupInfo(powerup.type)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm rounded-2xl shadow-2xl w-full max-w-md my-8 relative border border-slate-200/70 dark:border-[#DC143C]/20"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400 transition-colors"
          aria-label="Close"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div className="p-6 sm:p-8">
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 pr-8">{powerup.label}</h2>

          <div className="mt-5 space-y-4">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#DC143C] mb-1">What it does</h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">{powerup.description}</p>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#DC143C] mb-1">How it works</h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">{info.howItWorks}</p>
            </div>
            <div className="rounded-xl bg-[#DC143C]/5 dark:bg-[#DC143C]/10 border border-[#DC143C]/20 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#DC143C] mb-1">
                How many times you can apply it
              </h3>
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">{info.limit}</p>
            </div>

            {
 }
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700/60 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400 mb-1">
                Rules
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Applies to ONE account only. Limit one of each power-up type per account.
                Copy-trading does NOT extend a power-up to your other accounts — you must purchase
                and activate a power-up separately for each account.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="mt-6 w-full py-3 bg-[#DC143C] hover:bg-[#b91030] text-white font-semibold rounded-xl min-h-[44px] transition-colors"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  )
}

function BalanceBoostCard({
  powerup,
  accountActive,
  drawdownGap,
  maxUsd,
  onBuy,
  onMoreInfo,
}: {
  powerup: Powerup
  accountActive: boolean
  drawdownGap: number
  maxUsd: number
  onBuy: (amountUsd: number) => void
  onMoreInfo: () => void
}) {
  const enabled = powerup.enabled === true
  const rate = powerup.pricePer100Usd ?? 0
  const inDrawdown = drawdownGap > 0 && maxUsd >= 100

  const [amountUsd, setAmountUsd] = useState(100)
  useEffect(() => {
    if (!inDrawdown) return
    setAmountUsd((prev) => Math.min(Math.max(100, prev), maxUsd))
  }, [inDrawdown, maxUsd])

  const priceUsd = Math.round((amountUsd / 100) * rate)
  const canBuy = enabled && inDrawdown && accountActive

  const dec = () => setAmountUsd((a) => Math.max(100, a - 100))
  const inc = () => setAmountUsd((a) => Math.min(maxUsd, a + 100))

  return (
    <div className="flex flex-col h-full bg-white/80 dark:bg-slate-900/70 backdrop-blur-sm rounded-2xl border border-slate-200/70 dark:border-[#DC143C]/20 shadow-sm overflow-hidden">
      <div className="flex flex-col h-full p-5">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 min-w-0">{powerup.label}</h2>

          { }
          {!enabled ? (
            <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 whitespace-nowrap">
              Coming soon
            </span>
          ) : inDrawdown ? (
            <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 whitespace-nowrap">
              In drawdown
            </span>
          ) : (
            <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">
              Not eligible
            </span>
          )}
        </div>

        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{powerup.description}</p>

        { }
        <button
          type="button"
          onClick={onMoreInfo}
          className="mt-2 self-start text-xs font-medium text-[#DC143C] hover:underline"
        >
          More info
        </button>

        { }
        {!enabled && (
          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-sm font-medium text-slate-400 dark:text-slate-500">Available soon</p>
            <button
              disabled
              className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-medium bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500 cursor-not-allowed"
            >
              Coming soon
            </button>
          </div>
        )}

        { }
        {enabled && !inDrawdown && (
          <div className="mt-4">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Available only while this account is in drawdown. Your balance is at or above its
              starting balance, so there&apos;s nothing to top up right now.
            </p>
          </div>
        )}

        { }
        {enabled && inDrawdown && (
          <div className="mt-4 space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              You&apos;re ${drawdownGap.toLocaleString()} below your starting balance. Add up to{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-300">${maxUsd.toLocaleString()}</span>{' '}
              to climb back toward even.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Amount to add
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={dec}
                  disabled={amountUsd <= 100}
                  aria-label="Decrease amount by $100"
                  className="w-11 h-11 flex-shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-lg font-semibold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                >
                  −
                </button>

                <label className="sr-only" htmlFor="balance-boost-amount">Balance boost amount in dollars</label>
                <select
                  id="balance-boost-amount"
                  value={amountUsd}
                  onChange={(e) => setAmountUsd(Number(e.target.value))}
                  className="flex-1 min-w-0 px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-center text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-red-500 focus:border-red-500"
                >
                  {Array.from({ length: maxUsd / 100 }, (_, i) => (i + 1) * 100).map((amt) => (
                    <option key={amt} value={amt}>
                      ${amt.toLocaleString()}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={inc}
                  disabled={amountUsd >= maxUsd}
                  aria-label="Increase amount by $100"
                  className="w-11 h-11 flex-shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-lg font-semibold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                >
                  +
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-sm text-slate-600 dark:text-slate-300" aria-live="polite">
                <span className="text-xl font-bold text-slate-900 dark:text-slate-100">${amountUsd.toLocaleString()}</span>{' '}
                added{' · '}
                <span className="font-semibold">you pay ${priceUsd.toLocaleString()}</span>
              </p>
              <button
                onClick={() => onBuy(amountUsd)}
                disabled={!canBuy}
                className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-semibold bg-[#DC143C] hover:bg-[#b91030] disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors"
              >
                Buy now
              </button>
            </div>

            {!accountActive && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Powerups can only be purchased on an active account.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function InventoryActivateRow({
  group,
  eligibleAccounts,
  defaultAccountId,
  onActivated,
}: {
  group: { type: string; label: string; description: string; variant?: 'ny' | 'asia' | 'london' | null; items: InventoryItem[] }
  eligibleAccounts: Account[]
  defaultAccountId?: string
  onActivated: (consumedItemId: string) => void | Promise<void>
}) {
  const available = group.items.length

  const variant = group.variant ?? null
  const isSessionBoost = variant !== null

  const [scheduled, setScheduled] = useState<{ variant: string; windowStart: string } | null>(null)

  const selectable = useMemo(
    () => eligibleAccounts.filter((a) => !isPowerupHeld(group.type, a.powerups?.[group.type])),
    [eligibleAccounts, group.type],
  )

  const [accountId, setAccountId] = useState<string>(() => {
    if (defaultAccountId && selectable.some((a) => a.id === defaultAccountId)) return defaultAccountId
    return selectable[0]?.id ?? ''
  })
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!selectable.some((a) => a.id === accountId)) {
      setAccountId(selectable[0]?.id ?? '')
    }
  }, [selectable, accountId])

  const noTarget = selectable.length === 0
  const canActivate = !submitting && !noTarget && !!accountId

  const activate = async () => {
    if (!accountId) return

    const consumedItemId = group.items[0]?.id
    if (!consumedItemId) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch('/api/powerups/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: consumedItemId, accountId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Could not activate this power-up.')
      }

      if (isSessionBoost && data.windowStart) {
        setScheduled({ variant: String(data.sessionVariant ?? variant), windowStart: String(data.windowStart) })
      }
      await onActivated(consumedItemId)
    } catch (err: any) {
      setError(err?.message || 'Could not activate this power-up.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <li className="p-3 rounded-xl bg-red-50/60 dark:bg-red-950/20 border border-red-100 dark:border-red-900/30">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {group.label}
            {available > 1 && (
              <span className="text-slate-500 dark:text-slate-400 font-medium"> — {available} available</span>
            )}
          </span>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{group.description}</p>
        </div>
        <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">
          {available} available
        </span>
      </div>

      {
 }
      {isSessionBoost && variant && (
        <div className="mt-2.5 rounded-lg bg-[#DC143C]/5 dark:bg-[#DC143C]/10 border border-[#DC143C]/20 px-3 py-2">
          <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
            Schedules your NEXT {SESSION_WINDOWS[variant].label} session ({sessionWindowLabel(variant)}) on the
            account you pick - activates next session, not today&apos;s.
          </p>
        </div>
      )}

      {noTarget ? (
        <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
          No eligible active account — every active account already has this power-up, or you have no active accounts.
        </p>
      ) : (
        <div className="mt-3 flex flex-col sm:flex-row sm:items-end gap-2.5">
          <div className="flex-1 min-w-0">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Activate onto
            </label>
            <select
              value={accountId}
              onChange={(e) => { setAccountId(e.target.value); setError(null) }}
              disabled={submitting}
              className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-red-500 focus:border-red-500 disabled:opacity-60"
            >
              {selectable.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.volHeader ? `${acc.volHeader} · ` : ''}${acc.accountSize.toLocaleString()} {acc.accountType === 'evaluation' ? 'Evaluation' : 'Funded'}
                </option>
              ))}
            </select>
          </div>
          <button
            onClick={activate}
            disabled={!canActivate}
            className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-semibold bg-red-500 hover:bg-red-600 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors whitespace-nowrap"
          >
            {submitting ? 'Activating…' : 'Activate'}
          </button>
        </div>
      )}

      {
 }
      {scheduled && (
        <p className="mt-2.5 text-xs font-medium text-green-700 dark:text-green-400">
          Scheduled: {SESSION_WINDOWS[scheduled.variant as SessionVariant]?.label ?? scheduled.variant} session,{' '}
          {new Date(scheduled.windowStart).toLocaleDateString('en-US', {
            timeZone: SESSION_TZ,
            month: 'short',
            day: 'numeric',
          })}
        </p>
      )}

      {error && (
        <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>
      )}
    </li>
  )
}
