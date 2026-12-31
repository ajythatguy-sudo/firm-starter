'use client'

import { BRAND } from '@/config/brand'

export default function EmptyAccounts({
  onAdd,
  context = 'accounts',
}: {
  onAdd: () => void
  context?: 'accounts' | 'overview'
}) {
  return (
    <div className="pf-empty-state">
      <div className="pf-empty-state__art" aria-hidden>
        <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.4}>
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
          />
        </svg>
      </div>
      <h2 className="pf-empty-state__title">
        {context === 'overview' ? 'No account to show yet' : 'No accounts yet'}
      </h2>
      <p className="pf-empty-state__sub">
        You have not started a {BRAND.name} account yet. Pick a style and size, and your cockpit, stats,
        calendar, and payouts all populate from there.
      </p>
      <button className="pf-empty-state__cta" type="button" onClick={onAdd}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
        </svg>
        Add your first account
      </button>

      <div className="pf-empty-state__styles">
        <div className="pf-empty-state__style">
          <span className="pf-acct__type pf-acct__type--gas">Gas</span>
          <span>No activation fee. Auto-funded when you pass.</span>
        </div>
        <div className="pf-empty-state__style">
          <span className="pf-acct__type pf-acct__type--electric">Electric</span>
          <span>End-of-day drawdown. 30% consistency once funded.</span>
        </div>
        <div className="pf-empty-state__style">
          <span className="pf-acct__type pf-acct__type--diesel">Diesel</span>
          <span>Instant funded. Skip the evaluation.</span>
        </div>
      </div>
    </div>
  )
}
