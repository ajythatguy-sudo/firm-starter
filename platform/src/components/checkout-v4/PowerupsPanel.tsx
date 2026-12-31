'use client'

import { useMemo } from 'react'
import { POWERUP_CATALOG, type PowerupDef } from '@/lib/powerups'

export type SelectedPowerup = string

const POWERUP_RULES_HREF = '/powerup-rules'

const usd = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`

const ELIGIBLE_SLUGS = [
  'mae',
  'bot',
  'doubling',
  'over_trading',
  'scheduled_event',
  'profit_concentration',
] as const

const PORTAL_SLUGS = ['balance_boost', 'profit_bonus'] as const

const PORTAL_LABEL: Record<string, string> = {
  balance_boost: 'Buy back your drawdown',
  profit_bonus: 'Earn 10% extra',
}

interface PowerupsPanelProps {
  open: boolean
  onToggleOpen: () => void

  selected: SelectedPowerup[]

  onChange: (slug: SelectedPowerup, on: boolean) => void
}

export default function PowerupsPanel({ open, onToggleOpen, selected, onChange }: PowerupsPanelProps) {
  const eligible: PowerupDef[] = useMemo(
    () => ELIGIBLE_SLUGS.map((s) => POWERUP_CATALOG[s]).filter(Boolean),
    [],
  )
  const portal: PowerupDef[] = useMemo(
    () => PORTAL_SLUGS.map((s) => POWERUP_CATALOG[s]).filter(Boolean),
    [],
  )

  const selectedCount = selected.length

  return (
    <section className="cfg4-card cfg4-pu">
      <button
        type="button"
        className="cfg4-pu-toggle"
        aria-expanded={open}
        aria-controls="cfg4-pu-body"
        onClick={onToggleOpen}
      >
        <span className="cfg4-step-num">＋</span>
        <span className="cfg4-pu-toggle-text">
          <span className="cfg4-step-title">Add power-ups?</span>
          <span className="cfg4-pu-opt">Optional</span>
        </span>
        <span className="cfg4-pu-toggle-right">
          {selectedCount > 0 && (
            <span className="cfg4-pu-count">{selectedCount} added</span>
          )}
          <span className={`cfg4-pu-chevron${open ? ' cfg4-pu-chevron--open' : ''}`} aria-hidden>
            ▾
          </span>
        </span>
      </button>

      {open && (
        <div className="cfg4-pu-body" id="cfg4-pu-body">
          <p className="cfg4-pu-intro">
            Permanent, one-time add-ons for funded accounts. Optional.{' '}
            <a href={POWERUP_RULES_HREF} target="_blank" rel="noopener noreferrer">
              How they work
            </a>
            {' · '}
            <a href={POWERUP_RULES_HREF} target="_blank" rel="noopener noreferrer">
              Read the rules on power-ups
            </a>
          </p>

          { }
          <ul className="cfg4-pu-list">
            {eligible.map((p) => {
              const on = selected.includes(p.type)
              return (
                <li className="cfg4-pu-row" key={p.type}>
                  <label className="cfg4-pu-check">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => onChange(p.type, e.target.checked)}
                    />
                    <span className="cfg4-pu-info">
                      <span className="cfg4-pu-name">{p.label}</span>
                      <span className="cfg4-pu-desc">{p.description}</span>
                    </span>
                  </label>
                  <span className="cfg4-pu-price">{usd(p.usd as number)}</span>
                </li>
              )
            })}
          </ul>

          {
 }
          {portal.length > 0 && (
            <>
              <div className="cfg4-pu-divider">Added from your dashboard after purchase</div>
              <ul className="cfg4-pu-list cfg4-pu-list--portal">
                {portal.map((p) => (
                  <li className="cfg4-pu-row cfg4-pu-row--portal" key={p.type}>
                    <span className="cfg4-pu-info">
                      <span className="cfg4-pu-name">{PORTAL_LABEL[p.type] ?? p.label}</span>
                      <span className="cfg4-pu-desc">{p.description}</span>
                    </span>
                    <span className="cfg4-pu-portal-tag">In dashboard</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  )
}
