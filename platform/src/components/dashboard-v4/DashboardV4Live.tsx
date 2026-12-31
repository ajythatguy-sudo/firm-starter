'use client'

import { useEffect, useMemo, useState, useCallback } from 'react'
import { useAccounts } from '@/lib/AccountsProvider'
import { isPowerupHeld } from '@/lib/powerups'
import { isActivationBilling } from '@/lib/accountRules'
import ActivationModal from '@/components/ActivationModal'
import AccountAgreementModal from '@/components/dashboard/AccountAgreementModal'
import TermsUpdateModal from './TermsUpdateModal'
import AddressRequiredBanner, { isAddressIncomplete } from '@/components/dashboard/AddressRequiredBanner'
import EmailVerifyBanner from './EmailVerifyBanner'
import DashboardV4, { type DashboardV4User } from './DashboardV4'
import { V4ModeProvider } from './live/V4Mode'
import { OverlayCoordinatorProvider } from './overlay-coordinator'
import { realAccountToV4 } from './live/adapters'
import { getHiddenAccounts, getInventory, activatePowerup, invalidateV4 } from './live/fetchers'
import type { V4Account, V4OwnedPower } from './demo'

function buildActivePowers(raw: any[]): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  for (const acc of raw) {
    const pu = acc?.powerups
    if (!pu || typeof pu !== 'object') continue
    const held = Object.keys(pu).filter((slug) => {
      try {
        return isPowerupHeld(slug, pu[slug])
      } catch {
        return false
      }
    })
    if (held.length) map[acc.id] = held
  }
  return map
}

function needsActivation(acc: any): boolean {
  return (
    acc.status === 'awaiting_activation' ||
    (acc.status === 'passed' && acc.accountType === 'evaluation' && isActivationBilling(acc.billingStyle))
  )
}

export default function DashboardV4Live() {
  const { accounts: raw, isLoading, hasLoaded, refresh } = useAccounts()

  const [fullUser, setFullUser] = useState<any | null>(null)
  const loadUser = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/me')
      if (!r.ok) return
      const d = await r.json()
      if (d?.user) setFullUser(d.user)
    } catch {

    }
  }, [])
  useEffect(() => {
    loadUser()
  }, [loadUser])

  const user: DashboardV4User | undefined = fullUser
    ? {
        name: fullUser.name ?? '',
        surname: fullUser.surname ?? '',
        email: fullUser.email ?? '',

        isAdmin: fullUser.isAdmin === true,

        isAffiliateAdmin: fullUser.isAffiliateAdmin === true,
      }
    : undefined

  const [owned, setOwned] = useState<V4OwnedPower[]>([])
  const loadInventory = useCallback(async () => {
    try {
      const d = await getInventory({ force: true })
      const items: any[] = Array.isArray(d?.inventory) ? d.inventory : []
      setOwned(items.map((it) => ({
        instanceId: String(it.id),
        powerId: String(it.type),

        ...(typeof it.amountUsd === 'number' ? { amountUsd: it.amountUsd } : {}),
      })))
    } catch {
      setOwned([])
    }
  }, [])
  useEffect(() => {
    loadInventory()
  }, [loadInventory])

  const accounts: V4Account[] = useMemo(() => (raw || []).map(realAccountToV4), [raw])
  const activePowers = useMemo(() => buildActivePowers(raw || []), [raw])

  const [failedRaw, setFailedRaw] = useState<any[]>([])
  const loadFailed = useCallback(async () => {
    try {
      const d = await getHiddenAccounts()
      const rows: any[] = Array.isArray(d?.accounts) ? d.accounts : []

      setFailedRaw(rows.filter((a) => String(a?.status ?? '').toLowerCase() === 'failed'))
    } catch {
      setFailedRaw([])
    }
  }, [])
  useEffect(() => {
    loadFailed()
  }, [loadFailed])

  const breachedAccounts: V4Account[] = useMemo(() => {

    const ids = new Set((raw || []).map((a: any) => a.id))
    return failedRaw.filter((a) => !ids.has(a.id)).map(realAccountToV4)
  }, [raw, failedRaw])

  const onActivatePower = useCallback(
    async (instanceId: string, accountId: string) => {
      try {
        await activatePowerup(instanceId, accountId)
      } catch {

      } finally {
        invalidateV4('powerups:inventory')
        await Promise.all([refresh(), loadInventory()])
      }
    },
    [refresh, loadInventory],
  )

  const onLivePurchase = useCallback(() => {
    invalidateV4('powerups:inventory')
    void Promise.all([refresh(), loadInventory()])
  }, [refresh, loadInventory])

  const [agreementAccount, setAgreementAccount] = useState<any | null>(null)
  const [activateAccount, setActivateAccount] = useState<any | null>(null)

  const pendingAgreement = useMemo(() => (raw || []).filter((a: any) => a.status === 'awaiting_agreement'), [raw])
  const pendingActivation = useMemo(() => (raw || []).filter(needsActivation), [raw])
  const holderName = [fullUser?.name, fullUser?.surname].filter(Boolean).join(' ').trim()

  const banner = (
    <>
      {

 }
      {fullUser && fullUser.emailVerified === false && (
        <EmailVerifyBanner email={fullUser.email} onVerified={loadUser} />
      )}
      {fullUser && isAddressIncomplete(fullUser) && (
        <AddressRequiredBanner user={fullUser} onSaved={loadUser} />
      )}
      {(pendingAgreement.length > 0 || pendingActivation.length > 0) && (
        <div className="pf-card pf-card--accent" style={{ marginBottom: 16 }}>
          <div className="pf-card__head">
            <div className="pf-card__title">Action needed</div>
            <div className="pf-card__label">{pendingAgreement.length + pendingActivation.length} account(s)</div>
          </div>
          <div className="pf-qa">
            {pendingAgreement.map((a: any) => (
              <button key={a.id} type="button" className="pf-qa__btn" onClick={() => setAgreementAccount(a)}>
                Sign agreement — {a.volHeader || `${(a.accountSize / 1000) | 0}K ${a.accountType === 'funded' ? 'Funded' : 'Eval'}`}
              </button>
            ))}
            {pendingActivation.map((a: any) => (
              <button key={a.id} type="button" className="pf-qa__btn" onClick={() => setActivateAccount(a)}>
                Activate — {a.volHeader || `${(a.accountSize / 1000) | 0}K`}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )

  if (isLoading && !hasLoaded) {
    return (
      <div className="pf-v4">
        <div className="pf-v4__bg" />
        <div className="pf-v4__shell" style={{ placeItems: 'center' }}>
          <div className="pf-empty">
            <div className="pf-empty__title">Loading your dashboard…</div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <V4ModeProvider mode="live">
      {

 }
      <OverlayCoordinatorProvider>
      <DashboardV4
        accounts={accounts}
        breachedAccounts={breachedAccounts}
        user={user}
        activePowers={activePowers}
        ownedPowers={owned}
        onActivatePower={onActivatePower}
        onLivePurchase={onLivePurchase}
        banner={banner}
      />

      {

 }
      <TermsUpdateModal onAccepted={() => { void Promise.all([refresh(), loadUser()]) }} />

      {agreementAccount && (
        <AccountAgreementModal
          account={{
            id: agreementAccount.id,
            volumetricaAccountId: agreementAccount.volumetricaAccountId,
            accountType: agreementAccount.accountType,
            accountSize: agreementAccount.accountSize,
            createdAt: agreementAccount.createdAt,
            splitBasisAt: agreementAccount.splitBasisAt,
            provider: agreementAccount.provider,
            volHeader: agreementAccount.volHeader,
            accountStyle: agreementAccount.accountStyle,
            billingStyle: agreementAccount.billingStyle,
          }}
          holderName={holderName}
          onClose={() => setAgreementAccount(null)}
          onSuccess={() => {
            setAgreementAccount(null)
            refresh()
          }}
        />
      )}

      {activateAccount && (
        <ActivationModal
          account={{ id: activateAccount.id, accountSize: activateAccount.accountSize }}
          onClose={() => setActivateAccount(null)}
          onSuccess={() => {
            setActivateAccount(null)
            refresh()
            loadUser()
          }}
        />
      )}
      </OverlayCoordinatorProvider>
    </V4ModeProvider>
  )
}
