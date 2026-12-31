'use client'

import { useCallback, useState } from 'react'
import SupportToolsTab from './SupportToolsTab'
import SupportPayoutsTab from './SupportPayoutsTab'
import SupportFraudRingsTab from './SupportFraudRingsTab'
import SupportChargebacksTab from './SupportChargebacksTab'
import SupportAffiliateCodesTab from './SupportAffiliateCodesTab'
import SupportPlatformHealthTab from './SupportPlatformHealthTab'

const TABS = [
  { key: 'tools', label: 'Support Tools' },
  { key: 'payouts', label: 'Payouts' },
  { key: 'affiliates', label: 'Affiliate Codes' },
  { key: 'fraud', label: 'Fraud Rings' },
  { key: 'chargebacks', label: 'Chargebacks' },
  { key: 'health', label: 'Platform Health' },
] as const

type TabKey = (typeof TABS)[number]['key']

export interface SupportPortalProps {
  role: 'admin' | 'support'
  actorName: string
  actorEmail: string
}

export default function SupportPortal({ role, actorName, actorEmail }: SupportPortalProps) {
  const [tab, setTab] = useState<TabKey>('tools')
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text })
    setTimeout(() => setToast(null), 4000)
  }, [])

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 px-4 py-2.5 rounded-lg text-sm font-medium shadow-lg border ${
          toast.type === 'success'
            ? 'bg-zinc-900 text-emerald-300 border-emerald-500/50'
            : 'bg-zinc-900 text-red-300 border-red-500/50'
        }`}>
          {toast.text}
        </div>
      )}

      <header className="border-b border-zinc-800/80 bg-gradient-to-b from-zinc-900 to-zinc-950">
        <div className="max-w-[1200px] mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-gradient-to-br from-red-500 to-red-700 rounded-lg flex items-center justify-center text-white font-bold text-sm shadow-lg shadow-red-600/30">
              R
            </div>
            <div>
              <h1 className="text-sm font-semibold text-white leading-tight">Support Portal</h1>
              <p className="text-[11px] text-zinc-500 leading-tight">Restricted support — limited audited actions</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-zinc-300">{actorName}</div>
            <div className="text-[11px] text-zinc-500">
              {actorEmail}
              {role === 'admin' && <span className="ml-2 text-amber-400">viewing as admin</span>}
            </div>
          </div>
        </div>

        <nav className="max-w-[1200px] mx-auto px-6 flex gap-1 overflow-x-auto">
          {TABS.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-4 py-2.5 text-sm whitespace-nowrap border-b-2 transition-colors ${
                tab === t.key
                  ? 'border-red-500 text-white font-semibold'
                  : 'border-transparent text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="max-w-[1200px] mx-auto p-6">
        {

 }
        {tab === 'tools' && <SupportToolsTab showToast={showToast} />}
        {tab === 'payouts' && <SupportPayoutsTab showToast={showToast} />}
        {tab === 'affiliates' && <SupportAffiliateCodesTab showToast={showToast} />}
        {tab === 'fraud' && <SupportFraudRingsTab showToast={showToast} />}
        {tab === 'chargebacks' && <SupportChargebacksTab showToast={showToast} />}
        {tab === 'health' && <SupportPlatformHealthTab showToast={showToast} />}
      </main>

      <footer className="max-w-[1200px] mx-auto px-6 pb-8 text-[11px] text-zinc-600">
        Every lookup, email invitation, grant, and account correction on this portal is audit logged against your account.
        Payout, fraud and chargeback views are read-only — escalate to an admin to take action.
      </footer>
    </div>
  )
}
