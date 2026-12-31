'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  buildV4Cockpit,
  fmtMoney,
  maskVolId,
  platformUrlForAccount,
  v4PowerById,
  v4AccountRules,
  v4ResetEligible,
  v4ResetQuote,
  type V4Account,
  type V4OwnedPower,
  type V4RuleRow,
  type V4RuleCheck,
} from './demo'
import { BalanceChart } from './Charts'
import { Icon } from './icons'
import PnlCalendar from './PnlCalendar'
import TradeHistory from './TradeHistory'
import EmptyAccounts from './EmptyAccounts'
import CredentialsCard from './CredentialsCard'
import { isActivationBilling, isParkedStatus } from '@/lib/accountRules'
import { useIsLive } from './live/V4Mode'
import { useV4Cockpit, useV4RuleCheck } from './live/hooks'

type StageKey = 'all' | 'eval' | 'funded' | 'breached' | 'closed'

const FILTERS: { key: StageKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'eval', label: 'Eval' },
  { key: 'funded', label: 'Funded' },

  { key: 'breached', label: 'Breached' },

  { key: 'closed', label: 'Closed' },
]

function stageOf(a: V4Account): 'eval' | 'funded' {
  return a.accountType === 'funded' ? 'funded' : 'eval'
}

function phaseLabel(a: V4Account): string {
  if (a.uiStatus === 'passed') return 'Evaluation — Passed'
  return a.accountType === 'funded' ? 'Funded' : 'Evaluation'
}

function platformLabel(provider: string | null | undefined): string {
  switch ((provider || 'volumetrica').toLowerCase()) {
    case 'wealthcharts': return 'WealthCharts'
    case 'tradesea': return 'Tradesea'
    default: return 'DeepCharts'
  }
}

function statusOf(a: V4Account): 'active' | 'breached' | 'closed' | 'setup' {
  if (a.uiStatus === 'breached') return 'breached'
  if (a.uiStatus === 'closed') return 'closed'
  if (a.uiStatus === 'setup') return 'setup'
  return 'active'
}

function isTradeable(a: V4Account): boolean {
  return statusOf(a) === 'active' && a.uiStatus !== 'passed'
}

function lifecycleCauseOf(a: V4Account): string {
  const local = String(a.localStatus || '').toLowerCase().trim()
  if (isParkedStatus(local)) return local
  return String(a.status || '').toLowerCase().trim()
}

function parkedMeta(a: V4Account): { label: string; note: string } {
  switch (lifecycleCauseOf(a)) {
    case 'provisioning_failed':
      return {
        label: 'Setup failed',
        note: 'Setting this account up on the trading platform did not finish. Contact support — they can complete it, and nothing you paid is lost.',
      }
    case 'waiting_slot':
      return {
        label: 'Waiting for a slot',
        note: 'This funded account is parked because you already hold the maximum number of active funded accounts. It activates on its own as soon as a slot frees up.',
      }
    case 'awaiting_activation':
    case 'pending_activation':
      return {
        label: 'Awaiting activation',
        note: 'This account is waiting on its activation step. Finish it from the "Action needed" panel at the top of your dashboard.',
      }
    case 'provisioning':
      return {
        label: 'Setting up',
        note: 'This account is still being created on the trading platform. It becomes tradeable as soon as that finishes.',
      }
    default:
      return {
        label: 'Closed',
        note: 'This account is closed and can no longer be traded. Support can tell you why it closed and whether it can be reopened.',
      }
  }
}

function matchesStage(filter: StageKey, a: V4Account): boolean {
  const status = statusOf(a)

  if (filter === 'breached') return status === 'breached'

  if (filter === 'closed') return status === 'closed'

  if (status === 'breached' || status === 'closed') return false
  if (filter === 'all') return true
  return stageOf(a) === filter
}

function StatusPill({ account }: { account: V4Account }) {
  const status = statusOf(account)
  if (status === 'breached') {
    return (
      <span className="pf-acct__pill pf-acct__pill--crimson">
        <span className="dot" /> Breached
      </span>
    )
  }
  if (status === 'closed' || status === 'setup') {

    return (
      <span className="pf-acct__pill pf-acct__pill--neutral">
        <span className="dot" /> {parkedMeta(account).label}
      </span>
    )
  }
  if (account.uiStatus === 'passed') {
    return (
      <span className="pf-acct__pill pf-acct__pill--emerald">
        <span className="dot" /> Passed
      </span>
    )
  }
  return (
    <span className="pf-acct__pill pf-acct__pill--emerald">
      <span className="dot" /> Active
    </span>
  )
}

function PowerBadges({ ids }: { ids: string[] }) {
  if (ids.length === 0) return null
  return (
    <div className="pf-acct__powerups">
      <span className="pf-acct__powerups-lbl">Power-ups</span>
      <div className="pf-acct__powerups-row">
        {ids.map((id) => {
          const p = v4PowerById(id)
          if (!p) return null
          return (
            <span key={id} className="pf-acct__powerup" title={p.effect}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              {p.effectLabel}
            </span>
          )
        })}
      </div>
    </div>
  )
}

function MiniProgress({ pct, done }: { pct: number; done: boolean }) {
  return (
    <div className="pf-acct__bar">
      <div className={`pf-acct__bar-fill ${done ? 'done' : ''}`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

function useNow(active: boolean): number {
  const [now, setNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return now
}

function ResetOffer({
  account,
  now,
  onReset,
  compact = false,
}: {
  account: V4Account
  now: number
  onReset: () => void
  compact?: boolean
}) {
  const quote = v4ResetQuote(account)
  if (!quote || !account.resetEligibleUntil) return null

  const untilMs = new Date(account.resetEligibleUntil).getTime()
  const remainingMs = untilMs - now
  const expired = remainingMs <= 0
  const hours = Math.max(0, Math.floor(remainingMs / 3_600_000))
  const minutes = Math.max(0, Math.floor((remainingMs % 3_600_000) / 60_000))
  const seconds = Math.max(0, Math.floor((remainingMs % 60_000) / 1000))
  const urgent = remainingMs < 6 * 3_600_000
  const untilLabel = new Date(untilMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

  if (expired) {
    return (
      <div className={`pf-reset pf-reset--expired ${compact ? 'pf-reset--compact' : ''}`}>
        <div className="pf-reset__head">
          <span className="pf-reset__title">Reset offer expired</span>
        </div>
        <p className="pf-reset__note">
          The reset window for this account closed on {untilLabel}. Start a new
          evaluation to keep going.
        </p>
      </div>
    )
  }

  return (
    <div className={`pf-reset ${compact ? 'pf-reset--compact' : ''}`}>
      <div className="pf-reset__head">
        <span className="pf-reset__title">Reactivate this account</span>
        {quote.funded ? (
          <span className="pf-reset__badge">Funded reset</span>
        ) : (
          <span className="pf-reset__badge pf-reset__badge--save">{quote.discountPct}% off</span>
        )}
      </div>
      <p className="pf-reset__note">
        Reset flips this account back to active with a fresh balance, drawdown,
        and trading days. No need to buy a new one.
      </p>
      <div className="pf-reset__row">
        <div className="pf-reset__price">
          <span className="pf-reset__fee mono">
            ${quote.fee.toFixed(2)}
          </span>
          {quote.basePrice != null && (
            <span className="pf-reset__base mono">${quote.basePrice.toFixed(2)}</span>
          )}
          <span className="pf-reset__once">
            {quote.funded ? 'flat, one-time' : 'one-time'}
          </span>
        </div>
        <div className={`pf-reset__window mono ${urgent ? 'is-urgent' : ''}`}>
          Reset available until {untilLabel}
          <span className="pf-reset__clock">
            {hours}h {minutes}m {seconds}s left
          </span>
        </div>
      </div>
      <button type="button" className="pf-reset__cta" onClick={onReset}>
        {quote.funded ? `Reset for $${quote.fee.toFixed(0)}` : `Reset for ${quote.discountPct}% off`}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
      </button>
    </div>
  )
}

function AccountCard({
  account,
  powerIds,
  onView,
  onReset,
  onNewEval,
}: {
  account: V4Account
  powerIds: string[]
  onView: (a: V4Account) => void
  onReset: (a: V4Account) => void
  onNewEval?: () => void
}) {
  const live = useIsLive()
  const breached = statusOf(account) === 'breached'

  const closed = statusOf(account) === 'closed'

  const setup = statusOf(account) === 'setup'
  const passed = account.uiStatus === 'passed'
  const resetEligible = breached && v4ResetEligible(account)

  const now = useNow(resetEligible)

  const c = breached || closed || setup || live ? null : buildV4Cockpit(account)
  const sizeK = `${account.accountSize / 1000}K`

  const balance = live ? account.balance ?? 0 : c?.balance ?? 0
  const pnl = live ? account.pnl ?? 0 : c?.pnl ?? 0
  const pnlPct =
    live && account.initialBalance
      ? ((account.pnl ?? 0) / account.initialBalance) * 100
      : null

  const targetRow = c?.progress.find((p) =>
    account.accountType === 'funded' ? p.name === 'Profit milestone' : p.name === 'Profit target',
  )

  return (
    <article className={`pf-acct ${breached ? 'pf-acct--breached' : ''}`}>
      <div className="pf-acct__top">
        <div className="pf-acct__id">
          <span className={`pf-acct__type pf-acct__type--${account.styleLabel.toLowerCase()}`}>
            {account.styleLabel}
          </span>
          <span className="pf-acct__size">{sizeK}</span>
          <span className="pf-acct__phase">{phaseLabel(account)}</span>
          <span className={`pf-acct__platform pf-acct__platform--${(account.provider || 'volumetrica').toLowerCase()}`}>
            {platformLabel(account.provider)}
          </span>
        </div>
        <StatusPill account={account} />
      </div>

      <div className="pf-acct__volid mono">{maskVolId(account.volId)}</div>

      {breached ? (
        <>
          <div className="pf-acct__breach">
            This account breached a trading rule and is no longer tradeable.
            {resetEligible
              ? ' Reset it below to flip it back to active.'
              : account.accountType === 'funded'
                ? ' Start a new funded account to keep going.'
                : ' Start a new evaluation to keep going.'}
          </div>
          {resetEligible && (
            <ResetOffer account={account} now={now} onReset={() => onReset(account)} compact />
          )}
        </>
      ) : closed || setup ? (
        <div className="pf-acct__breach">{parkedMeta(account).note}</div>
      ) : (
        <>
          {

 }
          {passed && (
            <div className="pf-acct__breach">
              {isActivationBilling(account.billingStyle)
                ? 'Passed — activate this account to turn it into your funded account. Use the "Action needed" panel at the top of your dashboard.'
                : 'Passed — your funded account is being set up. Nothing to do; it shows up here as soon as it is ready.'}
            </div>
          )}
          <div className="pf-acct__stats">
            <div className="pf-acct__stat">
              <span className="lbl">Balance</span>
              <span className="val mono">{fmtMoney(balance)}</span>
            </div>
            <div className="pf-acct__stat">
              <span className="lbl">Net P&amp;L</span>
              <span className={`val mono ${pnl >= 0 ? 'pos' : 'neg'}`}>
                {fmtMoney(pnl, { sign: true })}
              </span>
            </div>
            {live ? (
              pnlPct !== null && (
                <div className="pf-acct__stat">
                  <span className="lbl">Return</span>
                  <span className={`val mono ${pnlPct >= 0 ? 'pos' : 'neg'}`}>
                    {pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%
                  </span>
                </div>
              )
            ) : (
              <>
                <div className="pf-acct__stat">
                  <span className="lbl">Trading days</span>
                  <span className="val mono">{c!.tradingDays}</span>
                </div>
                <div className="pf-acct__stat">
                  {

 }
                  <span className="lbl">
                    {account.style === 'street' && account.accountType === 'funded' ? 'Consistency req' : 'Win rate'}
                  </span>
                  <span className="val mono">
                    {account.style === 'street' && account.accountType === 'funded' ? '30%' : `${Math.round(c!.winRate)}%`}
                  </span>
                </div>
              </>
            )}
          </div>

          {!live && targetRow && (
            <div className="pf-acct__progress">
              <div className="pf-acct__progress-top">
                <span>{account.accountType === 'funded' ? 'Payout progress' : 'Profit target'}</span>
                <span className="mono">{targetRow.text}</span>
              </div>
              <MiniProgress pct={targetRow.pct} done={targetRow.done} />
            </div>
          )}

          <PowerBadges ids={powerIds} />
        </>
      )}

      <div className="pf-acct__actions">
        {!breached && (
          <button className="pf-acct__view" type="button" onClick={() => onView(account)}>
            View details
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </button>
        )}
        {breached && (
          <button className="pf-acct__view pf-acct__view--alt" type="button" onClick={onNewEval}>
            {account.accountType === 'funded' ? 'Start new funded' : 'Start new evaluation'}
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </button>
        )}
      </div>
    </article>
  )
}

function RulesBlock({
  account,
  maeDenyPct = null,
}: {
  account: V4Account

  maeDenyPct?: number | null
}) {

  const [phase, setPhase] = useState<'eval' | 'funded'>(
    account.accountType === 'funded' ? 'funded' : 'eval',
  )
  const rules = v4AccountRules(account, { maeDenyPct })
  const rows: V4RuleRow[] = phase === 'eval' ? rules.eval : rules.funded

  return (
    <div className="pf-card pf-rules">
      <div className="pf-card__head">
        <div className="pf-card__title">Account rules</div>
        <div className="pf-rules__toggle" role="group" aria-label="Rules phase">
          <button
            type="button"
            className={phase === 'eval' ? 'active' : ''}
            aria-pressed={phase === 'eval'}
            onClick={() => setPhase('eval')}
          >
            Eval Rules
          </button>
          <button
            type="button"
            className={phase === 'funded' ? 'active' : ''}
            aria-pressed={phase === 'funded'}
            onClick={() => setPhase('funded')}
          >
            Funding Rules
          </button>
        </div>
      </div>
      <p className="pf-rules__lead">
        {phase === 'eval'
          ? `The ${rules.styleLabel} evaluation rules for this ${account.accountSize / 1000}K account. ${rules.drawdownLabel} drawdown.`
          : `What applies once this ${rules.styleLabel} account is funded, including your payout terms. ${rules.drawdownLabel} drawdown.`}
      </p>
      <dl className="pf-rules__list">
        {rows.map((r) => (
          <div className="pf-rules__row" key={r.label}>
            <dt>{r.label}</dt>
            <dd className={`mono ${r.good ? 'good' : ''}`}>{r.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function AccountPowerUps({
  account,
  powerIds,
  ownedPowers,
  onActivatePower,
  onGoToVault,
}: {
  account: V4Account
  powerIds: string[]
  ownedPowers: V4OwnedPower[]
  onActivatePower?: (instanceId: string, accountId: string) => void
  onGoToVault?: () => void
}) {

  const isFunded = account.accountType === 'funded'
  const eligible = isFunded && (account.localStatus ?? account.status) === 'active'
  const breachedAccount = statusOf(account) === 'breached'
  const activePowers = powerIds.map((id) => v4PowerById(id)).filter(Boolean)

  const activatable = ownedPowers.filter((o) => !powerIds.includes(o.powerId))

  return (
    <div className="pf-card pf-card--powerups">
      <div className="pf-card__head">
        <div className="pf-card__title">Power-ups on this account</div>
        <div className="pf-card__label">{powerIds.length} active</div>
      </div>

      { }
      {activePowers.length > 0 ? (
        <div className="pf-detail__powerups">
          {activePowers.map((p) => (
            <div key={p!.id} className="pf-detail__powerup">
              <span className="pf-detail__powerup-emblem">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
              </span>
              <div>
                <div className="pf-detail__powerup-name">{p!.effectLabel}</div>
                <div className="pf-detail__powerup-rule">Bends: {p!.rule}</div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="pf-rules__none">No power-ups active on this account yet.</div>
      )}

      { }
      {eligible ? (
        <div className="pf-acctpup__avail">
          <div className="pf-acctpup__avail-head">
            <span className="pf-acctpup__avail-title">Available to activate</span>
            <span className="pf-card__label">{activatable.length} in inventory</span>
          </div>
          {activatable.length === 0 ? (
            <p className="pf-rules__none">
              No owned power-ups left to activate here.{' '}
              <button type="button" className="pf-acctpup__link" onClick={onGoToVault}>
                Open the Vault
              </button>{' '}
              to buy more.
            </p>
          ) : (
            <div className="pf-acctpup__list">
              {activatable.map((owned) => {
                const p = v4PowerById(owned.powerId)
                if (!p) return null
                return (
                  <div className="pf-acctpup__item" key={owned.instanceId}>
                    <div className="pf-acctpup__item-meta">
                      <span className="pf-acctpup__item-name">{p.effectLabel}</span>
                      <span className="pf-acctpup__item-rule">Bends: {p.rule}</span>
                    </div>
                    <button
                      type="button"
                      className="pf-acctpup__activate"
                      onClick={() => onActivatePower?.(owned.instanceId, account.id)}
                    >
                      Activate here
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : isFunded ? (

        <div className="pf-rules__none">
          {breachedAccount
            ? 'This account breached a trading rule, so nothing further can be activated on it.'
            : parkedMeta(account).note}{' '}
          Power-ups can be activated here once it is active again — any copies you own stay in your
          inventory until then.{' '}
          <button type="button" className="pf-acctpup__link" onClick={onGoToVault}>
            Open the Vault
          </button>
        </div>
      ) : (
        <div className="pf-rules__none">
          Power-ups can be activated once this account is funded.{' '}
          <button type="button" className="pf-acctpup__link" onClick={onGoToVault}>
            Browse the Vault
          </button>
        </div>
      )}
    </div>
  )
}

function RuleMeter({
  name,
  pct,
  limit,
  over,
  detail,
}: {
  name: string
  pct: number
  limit: number
  over: boolean
  detail: string
}) {
  const fill = limit > 0 ? Math.min(100, (pct / limit) * 100) : 0
  return (
    <div className="pf-prog__row">
      <div className="pf-prog__top">
        <span className="pf-prog__name">{name}</span>
        <span className={`pf-prog__val ${over ? 'neg' : ''}`}>
          {pct.toFixed(1)}% <span style={{ color: 'var(--v4-text-faint)' }}>/ {limit}%</span>
        </span>
      </div>
      <div className="pf-prog__track">
        {
 }
        <div className={`pf-prog__fill ${over ? '' : 'done'}`} style={{ width: `${fill}%` }} />
      </div>
      <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>{detail}</div>
    </div>
  )
}

function MaeStandingRows({ mae }: { mae: V4RuleCheck['mae'] }) {
  const name = 'Single-trade drawdown (MAE)'

  if (!mae) {
    return (
      <div className="pf-prog__row">
        <div className="pf-prog__top">
          <span className="pf-prog__name">{name}</span>
          <span className="pf-prog__val">Not measured</span>
        </div>
        <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
          This reading is not available right now. It is always recomputed from
          your full trade history when you request a payout.
        </div>
      </div>
    )
  }

  const lineUsd = (mae.drawdownLimit * mae.denyPct) / 100
  const worstUsd = (mae.drawdownLimit * mae.maxMaePctDd) / 100

  if (!mae.measurable) {
    return (
      <div className="pf-prog__row">
        <div className="pf-prog__top">
          <span className="pf-prog__name">{name}</span>
          <span className="pf-prog__val">Nothing to measure</span>
        </div>
        <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
          No closed position in this cycle carried a usable worst-point reading yet.
          Your line is {mae.denyPct}% of your {fmtMoney(mae.drawdownLimit)} drawdown
          allowance ({fmtMoney(lineUsd)}) on any single trade.
        </div>
      </div>
    )
  }

  if (!mae.dataComplete) {
    return (
      <div className="pf-prog__row">
        <div className="pf-prog__top">
          <span className="pf-prog__name">{name}</span>
          <span className={`pf-prog__val ${mae.breach ? 'neg' : ''}`}>
            {mae.breach ? 'Over limit' : 'Not fully measured'}
          </span>
        </div>
        <div className="pf-stat__delta" style={{ color: 'var(--v4-crimson-bright)' }}>
          We could not read how far {mae.positionsMissingMae} position
          {mae.positionsMissingMae === 1 ? '' : 's'} in this cycle went against you,
          so this rule is NOT measured — treat it as unknown, not as clear.
          {mae.breach
            ? ` Even on the ${mae.positionsChecked} we could read, ${mae.positionsOverDenyLine} sat at or over your ${mae.denyPct}% line.`
            : ` Across the ${mae.positionsChecked} we could read, the worst was ${fmtMoney(worstUsd)} (${mae.maxMaePctDd.toFixed(1)}% of your ${fmtMoney(mae.drawdownLimit)} drawdown); your line is ${mae.denyPct}% (${fmtMoney(lineUsd)}).`}
        </div>
      </div>
    )
  }

  return (
    <RuleMeter
      name={name}
      pct={mae.maxMaePctDd}
      limit={mae.denyPct}
      over={mae.breach}
      detail={
        `Your worst single trade went ${fmtMoney(worstUsd)} against you at its lowest point — ` +
        `${mae.maxMaePctDd.toFixed(1)}% of this account's ${fmtMoney(mae.drawdownLimit)} drawdown allowance. ` +
        `Your line is ${mae.denyPct}% (${fmtMoney(lineUsd)}) on any ONE trade` +
        `${mae.positionsOverDenyLine > 0 ? `, and ${mae.positionsOverDenyLine} position${mae.positionsOverDenyLine === 1 ? '' : 's'} in this cycle sat at or over it` : ''}. ` +
        `Measured across ${mae.positionsChecked} position${mae.positionsChecked === 1 ? '' : 's'}.`
      }
    />
  )
}

function ruleCheckHeadline(rc: V4RuleCheck | null, loading: boolean, failed: boolean): {
  value: string
  detail: string
  tone: 'pos' | 'neg' | 'muted'
} {
  if (loading) return { value: '—', detail: 'Checking this cycle…', tone: 'muted' }
  if (failed || !rc || !rc.dataAvailable) {
    return { value: '—', detail: 'Unavailable right now', tone: 'muted' }
  }

  if (rc.consistency.breach || rc.concentration.breach || rc.mae?.breach) {
    return { value: 'Over limit', detail: 'Tap for details', tone: 'neg' }
  }

  if (!rc.mae || (rc.positionsAnalyzed > 0 && rc.mae.inScope && !rc.mae.dataComplete)) {
    return { value: '—', detail: 'Single-trade risk not fully measured · tap for details', tone: 'muted' }
  }

  if (!rc.complete) {
    return { value: '—', detail: 'Partial cycle · tap for details', tone: 'muted' }
  }
  if (rc.concentration.indeterminate) {
    return { value: '—', detail: 'Not conclusive yet · tap for details', tone: 'muted' }
  }

  const candidates: Array<{ used: number; label: string }> = []
  if (rc.consistency.measurable && rc.consistency.limitPct > 0) {
    candidates.push({
      used: rc.consistency.topDayPct / rc.consistency.limitPct,
      label: `Best day ${rc.consistency.topDayPct.toFixed(1)}% of ${rc.consistency.limitPct}%`,
    })
  }
  if (rc.mae.inScope && rc.mae.measurable && rc.mae.denyPct > 0) {
    candidates.push({
      used: rc.mae.maxMaePctDd / rc.mae.denyPct,
      label: `Worst trade drew down ${rc.mae.maxMaePctDd.toFixed(1)}% of ${rc.mae.denyPct}%`,
    })
  }
  if (rc.concentration.measurable) {
    if (rc.concentration.top1LimitPct > 0) {
      candidates.push({
        used: rc.concentration.top1Pct / rc.concentration.top1LimitPct,
        label: `Top trade ${rc.concentration.top1Pct.toFixed(1)}% of ${rc.concentration.top1LimitPct}%`,
      })
    }
    if (rc.concentration.top2LimitPct > 0) {
      candidates.push({
        used: rc.concentration.top2Pct / rc.concentration.top2LimitPct,
        label: `Top 2 ${rc.concentration.top2Pct.toFixed(1)}% of ${rc.concentration.top2LimitPct}%`,
      })
    }
  }
  if (candidates.length === 0) {
    return { value: '—', detail: 'No profit to measure yet', tone: 'muted' }
  }
  const tightest = candidates.reduce((a, b) => (b.used > a.used ? b : a))
  return { value: 'On track', detail: tightest.label, tone: 'pos' }
}

function RuleCheckPanel({
  account,
  rc,
  loading,
  failed,
  onReload,
}: {
  account: V4Account
  rc: V4RuleCheck | null
  loading: boolean
  failed: boolean
  onReload: () => void
}) {
  const since = rc?.cycleStartIso
    ? new Date(rc.cycleStartIso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : null

  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Payout rule check</div>
        <div className="pf-card__label">{since ? `This cycle · since ${since}` : 'This cycle'}</div>
      </div>

      {loading && (
        <p className="pf-rules__lead">Measuring this cycle…</p>
      )}

      {!loading && (failed || !rc || !rc.dataAvailable) && (
        <>
          <p className="pf-rules__lead">
            We could not read this account&apos;s trades just now, so there is nothing to measure.
            Your payout is always evaluated on the live data at request time — this panel being
            unavailable does not affect it.
          </p>
          <button className="pf-detail__back" type="button" onClick={onReload}>
            Try again
          </button>
        </>
      )}

      {!loading && !failed && rc?.dataAvailable && (
        <>
          <p className="pf-rules__lead">
            Where this account stands on the rules that limit how much of a cycle&apos;s profit may
            come from a single day or a single trade, and how far one trade may go against you.
            All of them are checked again from scratch when you request a payout, so these figures
            move as you keep trading.
          </p>

          {

 }
          {!rc.complete && (
            <p className="pf-rules__lead" style={{ color: 'var(--v4-crimson-bright)' }}>
              <strong>This cycle could not be measured in full.</strong>{' '}
              {rc.truncated
                ? 'It contains more activity than this panel reads at one time, so some of your trades are missing from the figures below.'
                : 'Some trades in this cycle are missing details we need, so they are not included in the figures below.'}{' '}
              Treat everything here as incomplete: it can understate how concentrated your profit
              is, and a rule you are actually over may not show up. Your payout is always
              evaluated on your full trade history at request time.
            </p>
          )}

          <div className="pf-prog">
            { }
            {!rc.consistency.inScope && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Single-day consistency</span>
                  <span className="pf-prog__val" style={{ color: 'var(--v4-emerald)' }}>None</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  This account has no single-day consistency rule.
                </div>
              </div>
            )}

            {rc.consistency.inScope && !rc.consistency.inForce && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Single-day consistency</span>
                  <span className="pf-prog__val">Not applied to this cycle</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  This rule is non-retroactive: it applies to payout cycles falling entirely on or
                  after its effective date for your account. Profit earned under prior terms is
                  never retro-denied.
                </div>
              </div>
            )}

            {rc.consistency.inScope && rc.consistency.inForce && !rc.consistency.measurable && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Single-day consistency</span>
                  <span className="pf-prog__val">Nothing to measure</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  This rule compares your best winning day against the cycle&apos;s total net profit.
                  With no net profit in the cycle yet, there is no ratio to report.
                </div>
              </div>
            )}

            {rc.consistency.inScope && rc.consistency.inForce && rc.consistency.measurable && (
              <RuleMeter
                name="Single-day consistency"
                pct={rc.consistency.topDayPct}
                limit={rc.consistency.limitPct}
                over={rc.consistency.breach}
                detail={
                  `Best day${rc.consistency.topDayDate ? ` (${rc.consistency.topDayDate})` : ''} netted ` +
                  `${fmtMoney(rc.consistency.topDayNetProfit)} of ${fmtMoney(rc.consistency.totalNetProfit)} ` +
                  `cycle net profit. Trading days follow the CME session, which rolls at 4:00 PM CT.`
                }
              />
            )}

            { }
            {rc.concentration.waived && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Profit concentration</span>
                  <span className="pf-prog__val" style={{ color: 'var(--v4-emerald)' }}>Waiver held</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  You hold a profit-concentration waiver, which stands this flag down on your next
                  payout. The figures below still show where you stand.
                </div>
              </div>
            )}

            {!rc.concentration.measurable && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Profit concentration</span>
                  <span className="pf-prog__val">Nothing to measure</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  No winning trades in this cycle yet.
                </div>
              </div>
            )}

            {rc.concentration.measurable && rc.concentration.indeterminate && (
              <div className="pf-prog__row">
                <div className="pf-prog__top">
                  <span className="pf-prog__name">Profit concentration</span>
                  <span className="pf-prog__val">Not conclusive yet</span>
                </div>
                <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                  Too few closed winning trades in this cycle for a meaningful spread. Your largest
                  trade is {rc.concentration.top1Pct.toFixed(1)}% of{' '}
                  {fmtMoney(rc.concentration.grossWinnings)} in gross winnings so far.
                </div>
              </div>
            )}

            {rc.concentration.measurable && !rc.concentration.indeterminate && (
              <>
                <RuleMeter
                  name="Profit concentration — largest trade"
                  pct={rc.concentration.top1Pct}
                  limit={rc.concentration.top1LimitPct}
                  over={rc.concentration.breach && rc.concentration.top1Pct >= rc.concentration.top1LimitPct}
                  detail={
                    `Your largest winning trade is ${rc.concentration.top1Pct.toFixed(1)}% of ` +
                    `${fmtMoney(rc.concentration.grossWinnings)} in gross winnings (the sum of your ` +
                    `winning trades, not your net P&L).`
                  }
                />
                <RuleMeter
                  name="Profit concentration — top 2 combined"
                  pct={rc.concentration.top2Pct}
                  limit={rc.concentration.top2LimitPct}
                  over={rc.concentration.breach && rc.concentration.top2Pct >= rc.concentration.top2LimitPct}
                  detail={
                    `Your two largest winning trades together are ${rc.concentration.top2Pct.toFixed(1)}% ` +
                    `of gross winnings.`
                  }
                />
              </>
            )}

            { }
            <MaeStandingRows mae={rc.mae} />
          </div>

          <p className="pf-rules__none" style={{ marginTop: 14 }}>
            Measured across {rc.positionsAnalyzed} closed position
            {rc.positionsAnalyzed === 1 ? '' : 's'} in this cycle. Split fills are combined into one
            position, so this count can be lower than the row count in your platform&apos;s trade
            history.{' '}
            These are live figures for guidance only — the binding evaluation runs on your trade
            history when you request a payout. Full definitions live on the{' '}
            <a href="/rules" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--v4-text-dim)' }}>
              rules page
            </a>
            .
          </p>
        </>
      )}
    </div>
  )
}

function AccountDetail({
  account,
  powerIds,
  ownedPowers,
  onActivatePower,
  onGoToVault,
  onBack,
}: {
  account: V4Account
  powerIds: string[]
  ownedPowers: V4OwnedPower[]
  onActivatePower?: (instanceId: string, accountId: string) => void
  onGoToVault?: () => void
  onBack: () => void
}) {
  const { data: c, loading } = useV4Cockpit(account)

  const showRuleCheck = account.accountType === 'funded'
  const {
    data: ruleCheck,
    loading: ruleCheckLoading,
    error: ruleCheckError,
    reload: reloadRuleCheck,
  } = useV4RuleCheck(account, showRuleCheck)
  const [ruleCheckOpen, setRuleCheckOpen] = useState(false)
  const tradeable = isTradeable(account)
  const sizeK = `${account.accountSize / 1000}K`
  const targetRow = c?.progress.find((p) =>
    account.accountType === 'funded' ? p.name === 'Profit milestone' : p.name === 'Profit target',
  )

  const pnlUnknown = c?.pnlUnknown === true

  if (!c) {
    return (
      <>
        <button className="pf-detail__back" type="button" onClick={onBack}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
          All accounts
        </button>
        <div className="pf-card pf-empty">
          <div className="pf-empty__sub" style={{ color: 'var(--v4-text-faint)' }}>
            {loading ? 'Loading account…' : 'Could not load this account right now.'}
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <button className="pf-detail__back" type="button" onClick={onBack}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
        All accounts
      </button>

      <div className="pf-detail__head">
        <div className="pf-detail__id">
          <span className={`pf-acct__type pf-acct__type--${account.styleLabel.toLowerCase()}`}>
            {account.styleLabel}
          </span>
          <h2>
            {sizeK} {phaseLabel(account)}
          </h2>
          <span className="pf-detail__volid mono">{maskVolId(account.volId)}</span>
          <span className={`pf-acct__platform pf-acct__platform--${(account.provider || 'volumetrica').toLowerCase()}`}>
            {platformLabel(account.provider)}
          </span>
        </div>
        {

 }
        <div className="pf-detail__head-actions">
          {tradeable ? (
            <button
              className="pf-detail__open"
              type="button"
              onClick={() => {

                window.open(platformUrlForAccount(account), '_blank', 'noopener,noreferrer')
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5M19 5l-7 7M19 13v5a2 2 0 01-2 2H7a2 2 0 01-2-2V8a2 2 0 012-2h5" />
              </svg>
              Open Platform
            </button>
          ) : (
            <div className="pf-acct__breach" style={{ maxWidth: 280, textAlign: 'right' }}>
              {statusOf(account) === 'closed' || statusOf(account) === 'setup'
                ? parkedMeta(account).note
                : account.uiStatus === 'passed'
                  ? isActivationBilling(account.billingStyle)
                    ? 'Passed — activate this account from the "Action needed" panel at the top of your dashboard.'
                    : 'Passed — your funded account is being set up.'
                  : 'This account is no longer tradeable.'}
            </div>
          )}
          <StatusPill account={account} />
        </div>
      </div>

      {

 }
      {c.statsDegraded && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We could not reach the trading platform for this account&apos;s live figures, so the
          balance, floor and P&amp;L below are <strong>not current</strong> — they fall back to this
          account&apos;s starting size. Nothing here has been verified against the platform. This
          page retries on its own; refresh in a moment, and contact support if it keeps showing.
        </div>
      )}

      {

 }
      {!c.statsDegraded && pnlUnknown && (
        <div className="pf-acct__breach" style={{ marginBottom: 12 }}>
          We are still verifying this cycle&apos;s profit on this account, so the P&amp;L figures
          below show as <strong>unavailable</strong> rather than a number. This is{' '}
          <strong>not</strong> a $0 result and it does not affect what you can request — open the
          Payouts tab for your current payout standing. Balance, floor and buffer below are
          current.
        </div>
      )}

      { }
      <div className={`pf-v4__grid pf-v4__grid--stats${showRuleCheck ? ' pf-v4__grid--stats5' : ''}`}>
        <div className="pf-card">
          <div className="pf-stat__label">Account balance</div>
          <div className="pf-stat__value mono">{fmtMoney(c.balance)}</div>
          <div
            className={`pf-stat__delta ${pnlUnknown ? '' : c.pnl >= 0 ? 'pos' : 'neg'}`}
            style={pnlUnknown ? { color: 'var(--v4-text-faint)' } : undefined}
          >
            {pnlUnknown
              ? '— P&L unavailable · verifying this cycle'
              : `${fmtMoney(c.pnl, { sign: true })} (${c.pnlPct >= 0 ? '+' : ''}${c.pnlPct.toFixed(1)}%)`}
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">
            {c.drawdownType === 'trailing' ? 'Trailing floor' : 'End-of-day floor'}
          </div>
          <div className="pf-stat__value mono">{fmtMoney(c.drawdownFloor)}</div>
          <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
            {fmtMoney(c.drawdownBuffer)} buffer
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">Total P&amp;L</div>
          <div
            className={`pf-stat__value mono ${pnlUnknown ? '' : c.pnl >= 0 ? 'pos' : 'neg'}`}
            style={pnlUnknown ? { color: 'var(--v4-text-faint)' } : undefined}
          >
            {pnlUnknown ? '—' : fmtMoney(c.pnl, { sign: true })}
          </div>
          <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
            {pnlUnknown ? `Verifying this cycle · ${c.tradeCount} trades` : `${c.tradeCount} trades`}
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-stat__label">Trading days</div>
          <div className="pf-stat__value mono">{c.tradingDays}</div>
          <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
            {
 }
            {account.style === 'street' && account.accountType === 'funded' ? '30% consistency req' : `${c.winningDays} winning days`}
          </div>
        </div>
        {showRuleCheck && (() => {
          const head = ruleCheckHeadline(ruleCheck, ruleCheckLoading, !!ruleCheckError)
          return (
            <button
              type="button"
              className="pf-card pf-stat--action"
              aria-expanded={ruleCheckOpen}
              onClick={() => setRuleCheckOpen((v) => !v)}
            >
              <div className="pf-stat__label">Payout rule check</div>
              <div
                className={`pf-stat__value ${head.tone === 'pos' ? 'pos' : head.tone === 'neg' ? 'neg' : ''}`}
                style={head.tone === 'muted' ? { color: 'var(--v4-text-faint)' } : undefined}
              >
                {head.value}
              </div>
              <div className="pf-stat__delta" style={{ color: 'var(--v4-text-faint)' }}>
                {head.detail}
              </div>
            </button>
          )
        })()}
      </div>

      {showRuleCheck && ruleCheckOpen && (
        <RuleCheckPanel
          account={account}
          rc={ruleCheck}
          loading={ruleCheckLoading}
          failed={!!ruleCheckError}
          onReload={reloadRuleCheck}
        />
      )}

      {

 }
      <CredentialsCard
        volId={account.volId}
        label={account.styleLabel}
        provider={account.provider}
        onOpenPlatform={() =>
          window.open(platformUrlForAccount(account), '_blank', 'noopener,noreferrer')
        }
      />

      { }
      <div className="pf-v4__grid pf-v4__grid--cockpit">
        <div className="pf-card pf-card--accent">
          <div className="pf-card__head">
            <div className="pf-card__title">Balance Over Time</div>
            <div className="pf-card__label">Current cycle</div>
          </div>
          <BalanceChart snapshots={c.snapshots} />
        </div>

        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">
              {account.accountType === 'funded' ? 'Progress to Payout' : 'Progress to Target'}
            </div>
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
            {targetRow && (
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
            )}
          </div>
        </div>
      </div>

      {

 }
      <RulesBlock account={account} maeDenyPct={ruleCheck?.mae?.denyPct ?? null} />

      { }
      <AccountPowerUps
        account={account}
        powerIds={powerIds}
        ownedPowers={ownedPowers}
        onActivatePower={onActivatePower}
        onGoToVault={onGoToVault}
      />

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Trading Calendar</div>
          <div className="pf-card__label">Daily P&amp;L</div>
        </div>
        <PnlCalendar account={account} compact />
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Trade History</div>
          <div className="pf-card__label">Most recent</div>
        </div>
        <TradeHistory account={account} limit={12} />
      </div>
    </>
  )
}

export default function Accounts({
  hasAccounts = true,
  accounts,
  breachedAccounts = [],
  onAddAccount,
  activePowers = {},
  ownedPowers = [],
  onActivatePower,
  onGoToVault,
}: {
  hasAccounts?: boolean
  accounts: V4Account[]

  breachedAccounts?: V4Account[]
  onAddAccount?: () => void
  activePowers?: Record<string, string[]>
  ownedPowers?: V4OwnedPower[]
  onActivatePower?: (instanceId: string, accountId: string) => void
  onGoToVault?: () => void
}) {
  const live = useIsLive()
  const [filter, setFilter] = useState<StageKey>('all')
  const [detail, setDetail] = useState<V4Account | null>(null)

  const [resetIds, setResetIds] = useState<Set<string>>(() => new Set())
  const handleReset = (a: V4Account) => {
    if (live) {

      window.location.href = `/dashboard/accounts/${encodeURIComponent(a.id)}/reset`
      return
    }
    setResetIds((prev) => new Set(prev).add(a.id))
  }

  const allAccounts = useMemo(
    () => [...accounts, ...breachedAccounts],
    [accounts, breachedAccounts],
  )

  const roster = useMemo(
    () =>
      allAccounts.map((a) =>
        resetIds.has(a.id) ? { ...a, status: 'active', uiStatus: 'active' as const } : a,
      ),
    [allAccounts, resetIds],
  )

  const visible = useMemo(
    () => roster.filter((a) => matchesStage(filter, a)),
    [roster, filter],
  )

  if ((!hasAccounts && breachedAccounts.length === 0) || allAccounts.length === 0) {
    return <EmptyAccounts onAdd={() => onAddAccount?.()} />
  }

  if (detail) {

    const resolved = roster.find((a) => a.id === detail.id) ?? detail
    return (
      <AccountDetail
        account={resolved}
        powerIds={activePowers[resolved.id] ?? []}
        ownedPowers={ownedPowers}
        onActivatePower={onActivatePower}
        onGoToVault={onGoToVault}
        onBack={() => setDetail(null)}
      />
    )
  }

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Accounts</div>
          <h2>Your Accounts</h2>
          <p>
            Every Gas, Electric, and Diesel account in one place. Filter by stage, check your stats,
            and open any account for the full breakdown.
          </p>
        </div>
        <button className="pf-acct__add" type="button" onClick={onAddAccount}>
          <Icon name="plus" /> Add account
        </button>
      </div>

      <div className="pf-tabs">
        {FILTERS.map((f) => {
          const count = allAccounts.filter((a) => matchesStage(f.key, a)).length
          return (
            <button
              key={f.key}
              className={`pf-tab ${f.key === 'breached' ? 'pf-tab--breached' : ''} ${filter === f.key ? 'active' : ''}`}
              type="button"
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              <span className="pf-tab__count">{count}</span>
            </button>
          )
        })}
      </div>

      {visible.length === 0 ? (
        <div className="pf-empty">
          <div className="pf-empty__title">
            {filter === 'breached'
              ? 'No breached accounts'
              : filter === 'closed'
                ? 'No closed accounts'
                : 'No accounts here'}
          </div>
          <p className="pf-empty__sub">
            {filter === 'breached'
              ? 'A blown account shows here for 72 hours so you can reset it, then stays as a closed record.'
              : filter === 'closed'
                ? 'Accounts that are closed or parked behind the funded-account limit show here — none of yours are. An account that is still being set up stays on your main list.'
                : 'No accounts match this filter.'}
          </p>
        </div>
      ) : (
        <div className="pf-v4__grid pf-acct__grid">
          {visible.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              powerIds={activePowers[a.id] ?? []}
              onView={setDetail}
              onReset={handleReset}
              onNewEval={() => onAddAccount?.()}
            />
          ))}
        </div>
      )}
    </>
  )
}
