'use client'

import { BRAND } from '@/config/brand'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  V4_ACCOUNTS,
  buildV4Cockpit,
  fmtMoney,
  maskVolId,
  type V4Account,
} from './demo'
import { buildDemoEligibility } from '@/lib/demo-data'
import {
  PAYOUT_RULES,
  accountTraderSharePct,
} from '@/lib/accountRules'
import { Icon } from './icons'
import { useIsLive } from './live/V4Mode'
import { useLiveKyc, useLivePayouts, useLiveEligibility } from './live/hooks'
import { submitPayout } from './live/fetchers'
import PayoutTracker from './PayoutTracker'
import PayoutTosModal from './PayoutTosModal'
import { WISE_SUPPORTED_CURRENCY_CODES } from '@/lib/wise-supported-currencies'
import {
  ABA_ROUTING_CHECKSUM_ERROR,
  ABA_ROUTING_SHAPE_ERROR,
  ACH_ACCOUNT_NUMBER_CONFIRM_ERROR,
  ACH_ACCOUNT_NUMBER_ERROR,
  isValidAbaRoutingNumber,
  isValidAchAccountNumber,
} from '@/lib/aba-routing'

const PROCESSING_NOTE = `Approved payouts are processed in up to ${PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS} business days, after approval, identity (KYC), and rule-compliance checks complete.`

function fundedAccounts(): V4Account[] {
  return V4_ACCOUNTS.filter((a) => a.accountType === 'funded' && a.uiStatus !== 'breached')
}

interface EligRow {
  label: string
  met: boolean
  detail: string
}

function checklist(account: V4Account): { rows: EligRow[]; eligible: boolean; cockpit: ReturnType<typeof buildV4Cockpit> } {
  const c = buildV4Cockpit(account)
  const elig = buildDemoEligibility({
    id: account.id,
    volumetricaAccountId: account.volId,
    accountType: account.accountType,
    accountSize: account.accountSize,
    status: account.status,
    createdAt: account.createdAt,
    splitBasisAt: account.createdAt,
  })

  const kycVerified = elig.demoKyc === 'approved'

  const profitMet = c.computedMaxPayout >= PAYOUT_RULES.MIN_PAYOUT

  const noOpenPositions = account.volId !== 'TEST-FUND-150K'

  const rows: EligRow[] = [
    {
      label: `Minimum ${PAYOUT_RULES.MIN_TRADING_DAYS} trading days`,
      met: c.tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS,
      detail: `${c.tradingDays} / ${PAYOUT_RULES.MIN_TRADING_DAYS} days`,
    },
    {
      label: `${PAYOUT_RULES.MIN_WINNING_DAYS} winning days at ${fmtMoney(PAYOUT_RULES.MIN_WINNING_DAY_PNL)}+`,
      met: c.winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS,
      detail: `${c.winningDays} / ${PAYOUT_RULES.MIN_WINNING_DAYS} days`,
    },
    {
      label: `Profit minimum (${fmtMoney(PAYOUT_RULES.MIN_PAYOUT)})`,
      met: profitMet,
      detail: `${fmtMoney(c.computedMaxPayout)} available`,
    },
    {
      label: 'Within drawdown limits',
      met: c.drawdownBuffer > 0,
      detail: `${fmtMoney(c.drawdownBuffer)} above floor`,
    },
    {
      label: 'Identity verified (KYC)',
      met: kycVerified,
      detail: kycVerified ? 'Verified' : 'Not verified',
    },
    {
      label: 'No open positions',
      met: noOpenPositions,
      detail: noOpenPositions ? 'All flat' : 'Open trade detected',
    },
  ]

  const eligible = rows.every((r) => r.met)
  return { rows, eligible, cockpit: c }
}

function AccountEligibilityCard({
  account,
  selected,
  onSelect,
}: {
  account: V4Account
  selected: boolean
  onSelect: () => void
}) {
  const { rows, eligible, cockpit } = useMemo(() => checklist(account), [account])
  const sizeK = `${account.accountSize / 1000}K`
  const met = rows.filter((r) => r.met).length

  return (
    <article className={`pf-card pf-payout-acct ${selected ? 'is-selected' : ''}`}>
      <div className="pf-payout-acct__head">
        <div className="pf-payout-acct__id">
          <span className={`pf-acct__type pf-acct__type--${account.styleLabel.toLowerCase()}`}>
            {account.styleLabel}
          </span>
          <span className="pf-acct__size">{sizeK}</span>
          <span className="pf-detail__volid mono">{maskVolId(account.volId)}</span>
        </div>
        <span className={`pf-acct__pill ${eligible ? 'pf-acct__pill--emerald' : 'pf-acct__pill--neutral'}`}>
          <span className="dot" /> {eligible ? 'Eligible' : `${met}/${rows.length} met`}
        </span>
      </div>

      <ul className="pf-checklist">
        {rows.map((r) => (
          <li key={r.label} className={`pf-checklist__row ${r.met ? 'met' : ''}`}>
            <span className="pf-checklist__icon" aria-hidden>
              {r.met ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}>
                  <circle cx="12" cy="12" r="9" />
                </svg>
              )}
            </span>
            <span className="pf-checklist__label">{r.label}</span>
            <span className="pf-checklist__detail mono">{r.detail}</span>
          </li>
        ))}
      </ul>

      <div className="pf-payout-acct__foot">
        <div className="pf-payout-acct__max">
          <span className="lbl">Request up to</span>
          <span className="amt mono">{fmtMoney(cockpit.computedMaxPayout)}</span>
        </div>
        <button
          type="button"
          className={`pf-payout-acct__select ${selected ? 'is-selected' : ''}`}
          disabled={!eligible}
          onClick={onSelect}
        >
          {selected ? 'Selected' : eligible ? 'Request payout' : 'Not eligible'}
        </button>
      </div>
    </article>
  )
}

function RequestForm({ account }: { account: V4Account }) {
  const c = buildV4Cockpit(account)
  const max = c.computedMaxPayout
  const [amount, setAmount] = useState(max)
  const traderPct = c.traderSharePct
  const take = Math.round(amount * traderPct)
  const firm = amount - take

  return (
    <div className="pf-payout-form">
      <div className="pf-payout-form__grid">
        <label className="pf-field">
          <span className="pf-field__label">Account</span>
          <div className="pf-field__static mono">
            {account.styleLabel} {account.accountSize / 1000}K, {maskVolId(account.volId)}
          </div>
        </label>

        <label className="pf-field">
          <span className="pf-field__label">Amount (gross, up to {fmtMoney(max)})</span>
          <input
            type="number"
            className="pf-field__input mono"
            value={amount}
            min={PAYOUT_RULES.MIN_PAYOUT}
            max={max}
            step={50}
            onChange={(e) => setAmount(Math.min(max, Math.max(0, Number(e.target.value) || 0)))}
          />
        </label>

        <label className="pf-field">
          <span className="pf-field__label">Payout method</span>
          <select className="pf-field__input" defaultValue="bank">
            <option value="bank">Bank transfer (ACH)</option>
            <option value="crypto">Crypto (USDC)</option>
          </select>
        </label>
      </div>

      <div className="pf-payout-split">
        <div className="pf-payout-split__row">
          <span className="lbl">Your take ({Math.round(traderPct * 100)}%)</span>
          <span className="val mono pos">{fmtMoney(take)}</span>
        </div>
        <div className="pf-payout-split__row">
          <span className="lbl">Platform ({Math.round((1 - traderPct) * 100)}%)</span>
          <span className="val mono">{fmtMoney(firm)}</span>
        </div>
        <div className="pf-payout-split__row pf-payout-split__row--total">
          <span className="lbl">Gross requested</span>
          <span className="val mono">{fmtMoney(amount)}</span>
        </div>
      </div>

      <button type="button" className="pf-payout-form__submit" disabled title="Preview only. Submission disabled.">
        Submit request (preview)
      </button>
      <p className="pf-payout-form__note">{PROCESSING_NOTE}</p>
    </div>
  )
}

function PayoutsDemo({ onVerify }: { onVerify?: () => void }) {
  const funded = useMemo(fundedAccounts, [])

  const verified = funded.some((a) => buildDemoEligibility({
    id: a.id, volumetricaAccountId: a.volId, accountType: a.accountType,
    accountSize: a.accountSize, status: a.status, createdAt: a.createdAt, splitBasisAt: a.createdAt,
  }).demoKyc === 'approved')

  const eligibleAccounts = funded.filter((a) => checklist(a).eligible)
  const [selectedId, setSelectedId] = useState<string | null>(eligibleAccounts[0]?.id ?? null)
  const selected = funded.find((a) => a.id === selectedId) ?? null

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Earnings</div>
          <h2>Payouts</h2>
          <p>
            Request a payout once your funded account clears every requirement below. Payouts require a
            verified identity.
          </p>
          <p className="pf-payout-processing-note">{PROCESSING_NOTE}</p>
        </div>
        <div className="pf-payout-verify">
          <span className={`pf-acct__pill ${verified ? 'pf-acct__pill--emerald' : 'pf-acct__pill--crimson'}`}>
            <span className="dot" /> {verified ? 'Identity verified' : 'Not verified'}
          </span>
          {!verified && (
            <button type="button" className="pf-payout-verify__cta" onClick={onVerify}>
              <Icon name="kyc" /> Verify identity
            </button>
          )}
        </div>
      </div>

      { }
      <div className="pf-v4__section-sub">Payout Requests</div>

      {funded.length === 0 ? (
        <div className="pf-empty">
          <div className="pf-empty__title">No funded accounts yet</div>
          <p className="pf-empty__sub">
            Pass an evaluation to get a funded account, then come back to request a payout.
          </p>
        </div>
      ) : eligibleAccounts.length === 0 ? (
        <div className="pf-empty">
          <div className="pf-empty__title">No eligible accounts for payout at this time</div>
          <p className="pf-empty__sub">
            Keep trading. Once an account clears the checklist below it will unlock a request here.
          </p>
        </div>
      ) : null}

      <div className="pf-v4__grid pf-payout-acct__grid">
        {funded.map((a) => (
          <AccountEligibilityCard
            key={a.id}
            account={a}
            selected={selectedId === a.id}
            onSelect={() => setSelectedId(a.id)}
          />
        ))}
      </div>

      {selected && checklist(selected).eligible && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Request a payout</div>
            <div className="pf-card__label">Preview</div>
          </div>
          <RequestForm account={selected} />
        </div>
      )}

      { }
      <div className="pf-v4__section-sub">Payout History</div>
      <div className="pf-card">
        <div className="pf-empty">
          <div className="pf-empty__title">No payouts yet</div>
          <p className="pf-empty__sub">
            Your approved payouts and their status will appear here once you make your first request.
            {' '}{PROCESSING_NOTE}
          </p>
        </div>
      </div>
    </>
  )
}

const PAYOUT_STATUS_META: Record<string, { label: string; tone: 'emerald' | 'crimson' | 'neutral' }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  pending_review: { label: 'Automated checks', tone: 'neutral' },
  approved: { label: 'Approved', tone: 'emerald' },
  processing: { label: 'Processing', tone: 'neutral' },
  completed: { label: 'Paid', tone: 'emerald' },
  paid: { label: 'Paid', tone: 'emerald' },
  rejected: { label: 'Rejected', tone: 'crimson' },
  failed: { label: 'Failed', tone: 'crimson' },

  cancelled: { label: 'Cancelled by you', tone: 'neutral' },
}
function payoutStatusMeta(status: string): { label: string; tone: 'emerald' | 'crimson' | 'neutral' } {
  return PAYOUT_STATUS_META[String(status || '').toLowerCase()] ?? { label: status || '—', tone: 'neutral' }
}

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  ach: 'Bank transfer (ACH)',
  wire: 'Domestic wire',
  wise: 'Wise (international)',
  international_wire: 'International wire',
}
function paymentMethodLabel(m: string): string {
  return PAYMENT_METHOD_LABEL[String(m || '').toLowerCase()] ?? (m || '—')
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

const ACH_ACCOUNT_TYPES = [
  { value: 'personalChecking', label: 'Personal checking' },
  { value: 'personalSavings', label: 'Personal savings' },
  { value: 'businessChecking', label: 'Business checking' },
  { value: 'businessSavings', label: 'Business savings' },
]

type LiveMethod = 'ach' | 'wire' | 'wise'

interface LiveEligRow {

  label: string
  met: boolean | null
  detail: string

  failLabel?: string
}

type LiveEligStatus = 'loading' | 'unavailable' | 'eligible' | 'ineligible'

function fundedExclusionNote(status: string | null | undefined): string {
  switch (String(status || '').toLowerCase().trim()) {
    case 'awaiting_agreement':
      return 'Waiting on your signed account agreement — finish it from the “Action needed” banner at the top of your dashboard.'
    case 'passed':
      return 'Marked passed and being finalised. Payout requests open once it is active.'
    case 'waiting_slot':
      return 'Parked behind your funded-account limit. It activates on its own as soon as a slot frees up.'
    case 'provisioning':
    case 'pending_activation':
    case 'awaiting_activation':
      return 'Still being set up on the trading platform. Payout requests open once it is active.'
    case 'provisioning_failed':
      return 'Setup did not finish on the trading platform. Contact support — they can complete it.'
    case 'disabled':
      return 'Closed. Contact support if you were expecting to request a payout from this account.'
    case 'failed':
    case 'breached':
      return 'This account breached a trading rule, so it can no longer request a payout.'
    default:
      return `Not active${status ? ` (status: ${status})` : ''}. Contact support if you were expecting to request a payout from it.`
  }
}

function LiveEligibilityCard({
  account,
  kycVerified,
  selected,
  onSelect,
  onEligibility,
}: {
  account: V4Account

  kycVerified: boolean | null
  selected: boolean
  onSelect: () => void

  onEligibility?: (accountId: string, status: LiveEligStatus, blockers: string[]) => void
}) {

  const { data: elig, loading } = useLiveEligibility(selected ? account.volId : null)
  const sizeK = `${account.accountSize / 1000}K`

  const minTrading = Number(elig?.minTradingDays ?? PAYOUT_RULES.MIN_TRADING_DAYS)
  const minWinning = Number(elig?.minWinningDays ?? PAYOUT_RULES.MIN_WINNING_DAYS)
  const tradingDaysShown = Number(elig?.tradingDays ?? 0)
  const winningDaysShown = Number(elig?.winningDays ?? 0)
  const tradingDaysGate = Number(elig?.tradingDaysRaw ?? elig?.tradingDays ?? 0)
  const winningDaysGate = Number(elig?.winningDaysRaw ?? elig?.winningDays ?? 0)
  const overrideApplied = elig?.overrideApplied === true

  const dayCoverage = (elig as any)?.dayCountCoverage as
    | { complete?: boolean; reason?: string | null; observedThroughIso?: string | null }
    | null
    | undefined
  const dayCountsProvable = dayCoverage == null ? true : dayCoverage.complete === true
  const dayCountUnprovenDetail =
    dayCoverage?.reason === 'fill_window_at_enforcement_cap'
      ? 'Too many fills this cycle to verify here \u2014 checked again when you submit'
      : 'Still syncing this cycle\u2019s sessions \u2014 this count is not final yet'

  const openPositions = elig?.openPositionsVerifiable === true && elig?.openPositionCount != null
    ? Number(elig.openPositionCount)
    : null

  const computedMax = Number(elig?.computedMaxPayout ?? 0)
  const computedMaxKnown = elig != null && elig.computedMaxPayout != null

  const rows: LiveEligRow[] = elig
    ? [
        {
          label: `Minimum ${minTrading} trading days`,
          met: dayCountsProvable ? tradingDaysGate >= minTrading : null,
          failLabel: `Fewer than ${minTrading} trading days (${tradingDaysGate} so far)`,
          detail: !dayCountsProvable
            ? dayCountUnprovenDetail
            : overrideApplied
              ? `${tradingDaysShown} / ${minTrading} days · support-adjusted count — the payout gate uses ${tradingDaysGate}`
              : `${tradingDaysGate} / ${minTrading} days`,
        },
        {
          label: `${minWinning} winning days at ${fmtMoney(PAYOUT_RULES.MIN_WINNING_DAY_PNL)}+`,
          met: dayCountsProvable ? winningDaysGate >= minWinning : null,
          failLabel: `Fewer than ${minWinning} winning days (${winningDaysGate} so far)`,
          detail: !dayCountsProvable
            ? dayCountUnprovenDetail
            : overrideApplied
              ? `${winningDaysShown} / ${minWinning} days · support-adjusted count — the payout gate uses ${winningDaysGate}`
              : `${winningDaysGate} / ${minWinning} days`,
        },
        {
          label: `Profit minimum (${fmtMoney(PAYOUT_RULES.MIN_PAYOUT)})`,
          met: computedMaxKnown && computedMax >= PAYOUT_RULES.MIN_PAYOUT,
          failLabel: computedMaxKnown
            ? `Requestable profit is below the ${fmtMoney(PAYOUT_RULES.MIN_PAYOUT)} minimum`
            : `This cycle\u2019s profit could not be verified`,
          detail: computedMaxKnown
            ? `${fmtMoney(computedMax)} available`
            : 'Verifying this cycle\u2019s profit \u2014 try again shortly',
        },
        {
          label: 'Identity verified (KYC)',
          met: kycVerified,
          failLabel: 'Identity not verified',
          detail:
            kycVerified === true
              ? 'Verified'
              : kycVerified === false
                ? 'Not verified'
                : 'Checking your verification status\u2026',
        },
        {

          label: 'No open positions (live preview)',
          met: openPositions == null ? null : openPositions === 0,

          failLabel: `Close your ${openPositions ?? 0} open position${openPositions === 1 ? '' : 's'} first`,
          detail: openPositions == null
            ? 'Checked again when you submit'
            : openPositions === 0
              ? 'All flat'
              : `${openPositions} open`,
        },

        ...(elig.payoutGateReason
          ? [{
              label: 'Payouts open for this platform',
              met: false as const,
              failLabel: String(elig.payoutGateReason),
              detail: String(elig.payoutGateReason),
            }]
          : []),

        ...(account.fundedCap
          ? [{
              label: `Within your ${account.fundedCap.cap}-account payout limit`,
              met: !account.fundedCap.overCap,
              failLabel: account.fundedCap.rank != null
                ? `Over the ${account.fundedCap.cap}-account payout cap (rank ${account.fundedCap.rank} of ${account.fundedCap.cap})`
                : `Over the ${account.fundedCap.cap}-account payout cap`,
              detail: account.fundedCap.exempt
                ? 'Exempt from the limit'
                : account.fundedCap.overCap
                  ? `Rank ${account.fundedCap.rank ?? '\u2014'} of ${account.fundedCap.cap} \u2014 your ${account.fundedCap.cap} oldest funded accounts are the payable ones`
                  : account.fundedCap.rank != null
                    ? `Account ${account.fundedCap.rank} of ${account.fundedCap.cap}`
                    : 'Within the limit',
            }]
          : []),
      ]
    : []

  const met = rows.filter((r) => r.met === true).length

  const eligible = rows.length > 0 && rows.every((r) => r.met !== false)

  const blockers = rows.filter((r) => r.met === false).map((r) => r.failLabel ?? r.label)

  const blockerKey = blockers.join('|')

  const status: LiveEligStatus = rows.length === 0
    ? (loading ? 'loading' : 'unavailable')
    : eligible ? 'eligible' : 'ineligible'
  useEffect(() => {

    if (!onEligibility || !selected) return

    onEligibility(account.id, status, status === 'ineligible' ? blockerKey.split('|').filter(Boolean) : [])

  }, [account.id, selected, status, blockerKey, onEligibility])

  return (
    <article className={`pf-card pf-payout-acct ${selected ? 'is-selected' : ''}`}>
      <div className="pf-payout-acct__head">
        <div className="pf-payout-acct__id">
          <span className={`pf-acct__type pf-acct__type--${account.styleLabel.toLowerCase()}`}>
            {account.styleLabel}
          </span>
          <span className="pf-acct__size">{sizeK}</span>
          <span className="pf-detail__volid mono">{maskVolId(account.volId)}</span>
        </div>
        {selected && elig ? (
          <span className={`pf-acct__pill ${eligible ? 'pf-acct__pill--emerald' : 'pf-acct__pill--neutral'}`}>
            <span className="dot" /> {eligible ? 'Eligible' : `${met}/${rows.length} met`}
          </span>
        ) : (
          <span className="pf-acct__pill pf-acct__pill--neutral">
            {

 }
            <span className="dot" />{' '}
            {selected ? (status === 'unavailable' ? 'Could not check' : 'Checking…') : 'Select to check'}
          </span>
        )}
      </div>

      {selected ? (
        elig ? (
          <ul className="pf-checklist">
            {rows.map((r) => (
              <li key={r.label} className={`pf-checklist__row ${r.met === true ? 'met' : ''}`}>
                <span className="pf-checklist__icon" aria-hidden>
                  {r.met === true ? (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  ) : r.met === false ? (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}>
                      <circle cx="12" cy="12" r="9" />
                    </svg>
                  ) : (

                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}>
                      <path strokeLinecap="round" d="M6 12h12" />
                    </svg>
                  )}
                </span>
                <span className="pf-checklist__label">{r.label}</span>
                <span className="pf-checklist__detail mono">{r.detail}</span>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="pf-checklist">
            <li className="pf-checklist__row">
              <span className="pf-checklist__label">{loading ? 'Loading eligibility…' : 'Eligibility unavailable'}</span>
            </li>
          </ul>
        )
      ) : null}

      <div className="pf-payout-acct__foot">
        <div className="pf-payout-acct__max">
          <span className="lbl">Request up to</span>
          <span className="amt mono">{selected && elig ? fmtMoney(computedMax) : '—'}</span>
        </div>
        {

 }
        <button
          type="button"
          className={`pf-payout-acct__select ${selected ? 'is-selected' : ''}`}
          disabled={selected && status === 'ineligible'}
          onClick={onSelect}
        >
          {selected
            ? status === 'ineligible'
              ? 'Not eligible'
              : status === 'loading'
                ? 'Checking\u2026'
                : 'Selected'
            : 'Check eligibility'}
        </button>
      </div>
    </article>
  )
}

function CancelPayoutButton({
  payoutId,
  onCancelled,
}: {
  payoutId: string
  onCancelled: (result: { cycleRestored: boolean; message: string }) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function doCancel() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/payouts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ action: 'cancel', payoutId }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) {

        setError(String(j?.error || 'Could not cancel this request. Please try again.'))
        return
      }
      setConfirming(false)
      onCancelled({
        cycleRestored: j?.cycleRestored === true,
        message: String(j?.message || '').trim(),
      })
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!confirming) {
    return (
      <div style={{ marginTop: 8 }}>
        <button
          type="button"
          className="pf-acctpup__link"
          onClick={() => { setError(null); setConfirming(true) }}
        >
          Cancel this request
        </button>
        {error && (
          <div style={{ marginTop: 6, fontSize: 12, color: 'var(--v4-crimson, #ff6b6b)' }}>{error}</div>
        )}
      </div>
    )
  }

  return (
    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--v4-text-dim, #9a9aa2)' }}>
      <div>
        Cancel this request? Your payout details unlock straight away and you can submit a new
        request with the corrected details. This is not a denial and nothing is recorded against
        your account.
        <br />
        Requesting a payout already restarts this account&rsquo;s cycle on the trading platform.
        If that reset has <strong>not</strong> gone through yet we put your trading days, winning
        days and cycle profit back exactly as they were; if it has, cancelling cannot undo it.
        We&rsquo;ll tell you which happened as soon as you confirm.
      </div>
      <div style={{ marginTop: 8, display: 'flex', gap: 10, alignItems: 'center' }}>
        <button type="button" className="pf-acctpup__link" disabled={busy} onClick={doCancel}>
          {busy ? 'Cancelling\u2026' : 'Yes, cancel it'}
        </button>
        <button type="button" className="pf-acctpup__link" disabled={busy} onClick={() => setConfirming(false)}>
          Keep it
        </button>
      </div>
      {error && (
        <div style={{ marginTop: 6, color: 'var(--v4-crimson, #ff6b6b)' }}>{error}</div>
      )}
    </div>
  )
}

function LiveRequestForm({
  account,
  accountEmail,
  eligible,
  onSubmitted,
}: {
  account: V4Account
  accountEmail: string

  eligible: boolean
  onSubmitted: () => void
}) {

  const { data: elig } = useLiveEligibility(account.volId)
  const traderPct = accountTraderSharePct(account.splitBasisAt ?? account.createdAt)
  const computedMax = Number(elig?.computedMaxPayout ?? 0)
  const grossCap = Number(elig?.accountCapGrossUsd ?? 0)
  const max = grossCap > 0 ? Math.min(grossCap, computedMax) : computedMax

  const [amount, setAmount] = useState<number>(max)
  const [method, setMethod] = useState<LiveMethod>('ach')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const [showTos, setShowTos] = useState(false)

  const [accountHolderName, setAccountHolderName] = useState('')
  const [routingNumber, setRoutingNumber] = useState('')
  const [accountNumber, setAccountNumber] = useState('')

  const [accountNumberConfirm, setAccountNumberConfirm] = useState('')
  const [accountType, setAccountType] = useState('personalChecking')
  const [address1, setAddress1] = useState('')
  const [city, setCity] = useState('')
  const [stateRegion, setStateRegion] = useState('')
  const [postalCode, setPostalCode] = useState('')

  const wiseEmail = accountEmail.trim().toLowerCase()
  const [wiseCountry, setWiseCountry] = useState('')
  const [wiseCurrency, setWiseCurrency] = useState('USD')
  const [wiseReference, setWiseReference] = useState('')
  const [wiseEmailConfirmed, setWiseEmailConfirmed] = useState(false)

  const clampedAmount = Math.min(max, Math.max(PAYOUT_RULES.MIN_PAYOUT, Math.round(amount)))
  const take = Math.round(clampedAmount * traderPct)
  const firm = clampedAmount - take

  function buildDetails(): { details: any; missing: string | null } {
    const addr = { address1, city, state: stateRegion, postalCode }
    if (method === 'ach' || method === 'wire') {

      if (!accountHolderName.trim()) return { details: null, missing: 'Account holder name is required' }
      if (!/^\d{9}$/.test(routingNumber.trim())) return { details: null, missing: ABA_ROUTING_SHAPE_ERROR }
      if (!isValidAbaRoutingNumber(routingNumber)) return { details: null, missing: ABA_ROUTING_CHECKSUM_ERROR }
      if (!accountNumber.trim()) return { details: null, missing: 'Account number is required' }
      if (!isValidAchAccountNumber(accountNumber)) return { details: null, missing: ACH_ACCOUNT_NUMBER_ERROR }
      if (!accountNumberConfirm.trim()) return { details: null, missing: 'Please re-enter your account number to confirm it' }
      if (accountNumberConfirm.trim() !== accountNumber.trim()) return { details: null, missing: ACH_ACCOUNT_NUMBER_CONFIRM_ERROR }
      if (!address1.trim() || !city.trim() || !stateRegion.trim() || !postalCode.trim())
        return { details: null, missing: 'Full billing address is required' }
      return {
        details: {
          accountHolderName: accountHolderName.trim(),
          routingNumber: routingNumber.trim(),
          accountNumber: accountNumber.trim(),
          accountNumberConfirm: accountNumberConfirm.trim(),
          ...(method === 'ach' ? { accountType } : {}),
          address: addr,
        },
        missing: null,
      }
    }

    if (!accountHolderName.trim()) return { details: null, missing: 'Full legal name is required' }
    if (!wiseEmail.trim()) return { details: null, missing: 'Wise login email is required' }
    if (!wiseCountry.trim()) return { details: null, missing: 'Country is required' }
    if (!wiseCurrency.trim()) return { details: null, missing: 'Receive currency is required' }
    if (!wiseEmailConfirmed) return { details: null, missing: 'Confirm your Wise login email to continue' }
    return {
      details: {
        accountHolderName: accountHolderName.trim(),
        email: wiseEmail.trim(),
        country: wiseCountry.trim(),
        currency: wiseCurrency.trim().toUpperCase(),
        reference: wiseReference.trim() || undefined,
        emailConfirmed: true,
      },
      missing: null,
    }
  }

  const { details, missing } = buildDetails()
  const amountValid = clampedAmount >= PAYOUT_RULES.MIN_PAYOUT && clampedAmount <= max && max >= PAYOUT_RULES.MIN_PAYOUT

  const canSubmit = eligible && !done && amountValid && !!details

  function openTos() {
    if (!details || !amountValid) return
    setError(null)
    setShowTos(true)
  }

  async function doSubmit(signature: string) {
    if (!details || !amountValid) throw new Error('Please complete the form before signing.')
    await submitPayout({
      accountId: account.volId,
      amount: clampedAmount,
      paymentMethod: method,
      paymentDetails: details,
      tosAckSignature: signature,
    })
    setShowTos(false)
    setDone(`Payout request for ${fmtMoney(clampedAmount)} submitted. Track its status in Payout History below.`)
    onSubmitted()
  }

  if (done) {
    return (
      <div className="pf-payout-form">
        <div className="pf-empty">
          <div className="pf-empty__title">Request submitted</div>
          <p className="pf-empty__sub">{done}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="pf-payout-form">
      <div className="pf-payout-form__grid">
        <label className="pf-field">
          <span className="pf-field__label">Account</span>
          <div className="pf-field__static mono">
            {account.styleLabel} {account.accountSize / 1000}K, {maskVolId(account.volId)}
          </div>
        </label>

        <label className="pf-field">
          <span className="pf-field__label">Amount (gross, up to {fmtMoney(max)})</span>
          <input
            type="number"
            className="pf-field__input mono"
            value={amount}
            min={PAYOUT_RULES.MIN_PAYOUT}
            max={max}
            step={50}
            onChange={(e) => setAmount(Math.min(max, Math.max(0, Number(e.target.value) || 0)))}
          />
        </label>

        <label className="pf-field">
          <span className="pf-field__label">Payout method</span>
          <select
            className="pf-field__input"
            value={method}
            onChange={(e) => setMethod(e.target.value as LiveMethod)}
          >
            <option value="ach">Bank transfer (ACH)</option>
            {

 }
            <option value="wire" disabled>
              Domestic wire
            </option>
            <option value="wise">Wise (international)</option>
          </select>
        </label>
      </div>

      { }
      <div className="pf-payout-form__grid">
        <label className="pf-field">
          <span className="pf-field__label">{method === 'wise' ? 'Full legal name' : 'Account holder name'}</span>
          <input
            type="text"
            className="pf-field__input"
            value={accountHolderName}
            onChange={(e) => setAccountHolderName(e.target.value)}
          />
        </label>

        {method === 'wise' ? (
          <>
            <label className="pf-field">
              <span className="pf-field__label">Wise login email</span>
              <input
                type="email"
                className="pf-field__input"
                value={wiseEmail}
                readOnly
                aria-readonly="true"
              />
              <span className="pf-field__hint">Must match your {BRAND.name} account email.</span>
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Country</span>
              <input
                type="text"
                className="pf-field__input"
                value={wiseCountry}
                onChange={(e) => setWiseCountry(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Receive currency</span>
              <select
                className="pf-field__input"
                value={wiseCurrency}
                onChange={(e) => setWiseCurrency(e.target.value)}
              >
                {WISE_SUPPORTED_CURRENCY_CODES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Memo (optional)</span>
              <input
                type="text"
                className="pf-field__input"
                value={wiseReference}
                onChange={(e) => setWiseReference(e.target.value)}
              />
            </label>
            <label className="pf-field pf-field--check">
              <input
                type="checkbox"
                checked={wiseEmailConfirmed}
                onChange={(e) => setWiseEmailConfirmed(e.target.checked)}
              />
              <span className="pf-field__label">I confirm this is the email I use to sign in to Wise</span>
            </label>
          </>
        ) : (
          <>
            <label className="pf-field">
              <span className="pf-field__label">Routing number</span>
              <input
                type="text"
                className="pf-field__input mono"
                value={routingNumber}
                onChange={(e) => setRoutingNumber(e.target.value)}
                inputMode="numeric"
                maxLength={9}
              />
              {routingNumber.trim().length === 9 && !isValidAbaRoutingNumber(routingNumber) && (
                <span className="pf-field__hint" style={{ color: 'var(--v4-crimson, #ff6b6b)' }}>
                  {ABA_ROUTING_CHECKSUM_ERROR}
                </span>
              )}
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Account number</span>
              <input
                type="text"
                className="pf-field__input mono"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                inputMode="numeric"
                maxLength={17}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Confirm account number</span>
              <input
                type="text"
                className="pf-field__input mono"
                value={accountNumberConfirm}
                onChange={(e) => setAccountNumberConfirm(e.target.value)}
                inputMode="numeric"
                maxLength={17}
                autoComplete="off"
                onPaste={(e) => e.preventDefault()}
              />
              <span className="pf-field__hint">
                Type it again — these details are locked once you submit.
              </span>
            </label>
            {method === 'ach' && (
              <label className="pf-field">
                <span className="pf-field__label">Account type</span>
                <select
                  className="pf-field__input"
                  value={accountType}
                  onChange={(e) => setAccountType(e.target.value)}
                >
                  {ACH_ACCOUNT_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="pf-field">
              <span className="pf-field__label">Street address</span>
              <input
                type="text"
                className="pf-field__input"
                value={address1}
                onChange={(e) => setAddress1(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">City</span>
              <input
                type="text"
                className="pf-field__input"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">State</span>
              <input
                type="text"
                className="pf-field__input"
                value={stateRegion}
                onChange={(e) => setStateRegion(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">ZIP code</span>
              <input
                type="text"
                className="pf-field__input mono"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
            </label>
          </>
        )}
      </div>

      <div className="pf-payout-split">
        <div className="pf-payout-split__row">
          <span className="lbl">Your take ({Math.round(traderPct * 100)}%)</span>
          <span className="val mono pos">{fmtMoney(take)}</span>
        </div>
        <div className="pf-payout-split__row">
          <span className="lbl">Platform ({Math.round((1 - traderPct) * 100)}%)</span>
          <span className="val mono">{fmtMoney(firm)}</span>
        </div>
        <div className="pf-payout-split__row pf-payout-split__row--total">
          <span className="lbl">Gross requested</span>
          <span className="val mono">{fmtMoney(clampedAmount)}</span>
        </div>
      </div>

      <button
        type="button"
        className="pf-payout-form__submit"
        disabled={!canSubmit}
        onClick={openTos}
        title={missing || (amountValid ? undefined : `Amount must be between ${fmtMoney(PAYOUT_RULES.MIN_PAYOUT)} and ${fmtMoney(max)}`)}
      >
        Submit payout request
      </button>
      <p className="pf-payout-form__note">{PROCESSING_NOTE}</p>
      {error && <p className="pf-payout-form__note" style={{ color: 'var(--pf-crimson, #ef4444)' }}>{error}</p>}
      {!error && missing && <p className="pf-payout-form__note">{missing}</p>}

      {showTos && (
        <PayoutTosModal
          accountId={account.volId}
          amount={clampedAmount}
          method={method}
          onConfirm={doSubmit}
          onClose={() => setShowTos(false)}
        />
      )}
    </div>
  )
}

function PayoutsLive({
  accounts,
  accountEmail,
  onVerify,
}: {
  accounts: V4Account[]
  accountEmail: string
  onVerify?: () => void
}) {

  const fundedAll = useMemo(
    () => accounts.filter((a) => a.accountType === 'funded'),
    [accounts],
  )

  const funded = useMemo(
    () => fundedAll.filter((a) => (a.localStatus ?? a.status) === 'active'),
    [fundedAll],
  )

  const excludedFunded = useMemo(
    () => fundedAll.filter((a) => (a.localStatus ?? a.status) !== 'active'),
    [fundedAll],
  )

  const { data: kyc, loading: kycLoading } = useLiveKyc()

  const kycVerified: boolean | null = kyc == null ? null : kyc.idenfyVerified === true

  const { data: ph, loading: phLoading, reload: reloadPayouts } = useLivePayouts()
  const payouts: any[] = Array.isArray(ph?.payouts) ? ph.payouts : []

  const [cancelOutcomes, setCancelOutcomes] = useState<Record<string, string>>({})

  const accountLabelFor = (accountId: string): string => {
    const a = accounts.find((x) => x.id === accountId)
    if (a) return `${a.styleLabel} ${a.accountSize / 1000}K · ${maskVolId(a.volId)}`
    return accountId ? `Account ••${String(accountId).slice(-4)}` : ''
  }

  const [selectedId, setSelectedId] = useState<string | null>(funded[0]?.id ?? null)
  const selected = funded.find((a) => a.id === selectedId) ?? null
  const { reload: reloadElig } = useLiveEligibility(selected?.volId ?? null)

  const [eligibilityById, setEligibilityById] = useState<
    Record<string, { status: LiveEligStatus; blockers: string[] }>
  >({})

  const handleEligibility = useCallback(
    (accountId: string, status: LiveEligStatus, blockers: string[]) => {
      setEligibilityById((prev) => {
        const current = prev[accountId]
        if (current && current.status === status && current.blockers.join('|') === blockers.join('|')) {
          return prev
        }
        return { ...prev, [accountId]: { status, blockers } }
      })
    },
    [],
  )

  const [submittedAccountId, setSubmittedAccountId] = useState<string | null>(null)
  const justSubmitted = !!selected && submittedAccountId === selected.id

  const [eligRetry, setEligRetry] = useState(0)
  const retryEligibility = useCallback(() => {
    setEligRetry((n) => n + 1)
    reloadElig()
  }, [reloadElig])

  const eligStatus: LiveEligStatus = selected
    ? eligibilityById[selected.id]?.status ?? 'loading'
    : 'loading'
  const eligBlockers = selected ? eligibilityById[selected.id]?.blockers ?? [] : []

  const showRequestForm = !!selected
    && (eligStatus === 'eligible' || eligStatus === 'unavailable' || justSubmitted)

  function onSubmitted() {
    setSubmittedAccountId(selected?.id ?? null)
    reloadPayouts()
    reloadElig()
  }

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Earnings</div>
          <h2>Payouts</h2>
          <p>
            Request a payout once your funded account clears every requirement below. Payouts require a
            verified identity.
          </p>
          <p className="pf-payout-processing-note">{PROCESSING_NOTE}</p>
        </div>
        <div className="pf-payout-verify">
          {
 }
          <span
            className={`pf-acct__pill ${
              kycVerified === true
                ? 'pf-acct__pill--emerald'
                : kycVerified === false
                  ? 'pf-acct__pill--crimson'
                  : 'pf-acct__pill--neutral'
            }`}
          >
            <span className="dot" />{' '}
            {kycVerified === true
              ? 'Identity verified'
              : kycVerified === false
                ? 'Not verified'
                : kycLoading
                  ? 'Checking identity…'
                  : 'Verification status unavailable'}
          </span>
          {kycVerified !== true && (
            <button type="button" className="pf-payout-verify__cta" onClick={onVerify}>
              <Icon name="kyc" /> {kycVerified === false ? 'Verify identity' : 'Check verification'}
            </button>
          )}
        </div>
      </div>

      { }
      <div className="pf-v4__section-sub">Payout Requests</div>

      {

 }
      {fundedAll.length === 0 ? (
        <div className="pf-empty">
          <div className="pf-empty__title">No funded accounts yet</div>
          <p className="pf-empty__sub">
            Pass an evaluation to get a funded account, then come back to request a payout.
          </p>
        </div>
      ) : funded.length === 0 ? (
        <div className="pf-empty">
          <div className="pf-empty__title">
            No funded account is ready to request from right now
          </div>
          <p className="pf-empty__sub">
            You have {fundedAll.length} funded account{fundedAll.length === 1 ? '' : 's'}, but a payout
            request needs an active one. See the status of each below.
          </p>
        </div>
      ) : (
        <div className="pf-v4__grid pf-payout-acct__grid">
          {funded.map((a) => (
            <LiveEligibilityCard
              key={`${a.id}:${eligRetry}`}
              account={a}
              kycVerified={kycVerified}
              selected={selectedId === a.id}
              onSelect={() => setSelectedId(a.id)}
              onEligibility={handleEligibility}
            />
          ))}
        </div>
      )}

      {excludedFunded.length > 0 && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">
              Funded account{excludedFunded.length === 1 ? '' : 's'} you cannot request from yet
            </div>
            <div className="pf-card__label">{excludedFunded.length}</div>
          </div>
          <ul className="pf-checklist">
            {excludedFunded.map((a) => (
              <li key={a.id} className="pf-checklist__row">
                <span className="pf-checklist__label">
                  {a.styleLabel} {a.accountSize / 1000}K · {maskVolId(a.volId)}
                </span>
                <span className="pf-checklist__detail">
                  {fundedExclusionNote(a.localStatus ?? a.status)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {selected && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Request a payout</div>
            <div className="pf-card__label">{selected.styleLabel} {selected.accountSize / 1000}K</div>
          </div>

          {
 }
          {eligStatus === 'unavailable' && !justSubmitted && (
            <div className="pf-empty">
              <div className="pf-empty__title">Could not check eligibility — try again shortly</div>
              <p className="pf-empty__sub">
                We could not read this account’s payout standing just now. That is a problem on our
                side, not a decision about your account — the form below stays open, and every rule
                is checked again when you submit.{' '}
                <button type="button" className="pf-acctpup__link" onClick={retryEligibility}>
                  Try again
                </button>
              </p>
            </div>
          )}

          {showRequestForm ? (
            <LiveRequestForm
              key={selected.id}
              account={selected}
              accountEmail={accountEmail}

              eligible={eligStatus === 'eligible' || eligStatus === 'unavailable'}
              onSubmitted={onSubmitted}
            />
          ) : eligStatus === 'loading' ? (
            <div className="pf-empty">
              <div className="pf-empty__title">Checking eligibility…</div>
              <p className="pf-empty__sub">
                Reading this account’s trading days, winning days and requestable profit.
              </p>
            </div>
          ) : (
            <div className="pf-empty">
              <div className="pf-empty__title">Not eligible yet</div>
              <p className="pf-empty__sub">
                {eligBlockers.length > 0
                  ? eligBlockers.join(' · ')
                  : 'One of the payout rules on this account is not met yet.'}
              </p>
            </div>
          )}
        </div>
      )}

      { }
      <div className="pf-v4__section-sub">Payout History</div>
      <div className="pf-card">
        {phLoading && payouts.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">Loading…</div>
          </div>
        ) : payouts.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">No payouts yet</div>
            <p className="pf-empty__sub">
              Your approved payouts and their status will appear here once you make your first request.
              {' '}{PROCESSING_NOTE}
            </p>
          </div>
        ) : (
          <ul className="pf-payout-history">
            {payouts.map((p: any) => {
              const meta = p.resolutionState === 'system_correction'
                ? { label: 'System correction', tone: 'neutral' as const }
                : payoutStatusMeta(p.status)
              const hasLocal = p.localAmount != null && p.localCurrency
              const acctLabel = accountLabelFor(p.accountId)
              return (
                <li key={p.id} className="pf-payout-history__row">
                  <div className="pf-payout-history__main">
                    <span className="pf-payout-history__amt mono">{fmtMoney(Number(p.amount ?? 0))}</span>
                    <span className={`pf-acct__pill pf-acct__pill--${meta.tone}`}>
                      <span className="dot" /> {meta.label}
                    </span>
                  </div>
                  <div className="pf-payout-history__meta" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 2 }}>
                    {acctLabel && (
                      <span className="pf-payout-history__acct mono" style={{ color: 'var(--v4-text, #e8e8ea)', fontWeight: 600 }}>{acctLabel}</span>
                    )}
                    <span className="pf-payout-history__method" style={{ color: 'var(--v4-text-dim, #9a9aa2)' }}>{paymentMethodLabel(p.paymentMethod)}</span>
                    <span className="pf-payout-history__date mono" style={{ color: 'var(--v4-text-dim, #9a9aa2)' }}>{fmtDate(p.createdAt)}</span>
                    {(p.tradingDays != null || p.winningDays != null) && (
                      <span className="pf-payout-history__days mono">
                        {Number(p.tradingDays ?? 0)} trading / {Number(p.winningDays ?? 0)} winning days
                      </span>
                    )}
                    {hasLocal && (
                      <span className="pf-payout-history__local mono">
                        {Number(p.localAmount).toLocaleString('en-US')} {String(p.localCurrency).toUpperCase()}
                      </span>
                    )}
                  </div>
                  {

 }
                  {String(p.status ?? '').toLowerCase() === 'cancelled' ? (
                    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--v4-text-dim, #9a9aa2)' }}>
                      {

 }
                      {cancelOutcomes[String(p.id)]
                        || 'You cancelled this request. Your payout details are unlocked — submit a new '
                          + 'request with the corrected details whenever you are ready. Check your trading '
                          + 'and winning days above before you re-request, and email '
                          + `${BRAND.support} if they do not look right.`}
                    </div>
                  ) : (
                    <>
                      {

 }
                      <PayoutTracker payout={p} onVerify={onVerify} />
                      {

 }
                      {['pending', 'pending_review'].includes(String(p.status ?? '').toLowerCase())
                        && p.resolutionState !== 'system_correction' && (
                        <CancelPayoutButton
                          payoutId={String(p.id)}
                          onCancelled={(result) => {
                            if (result.message) {
                              setCancelOutcomes((prev) => ({ ...prev, [String(p.id)]: result.message }))
                            }
                            reloadPayouts()

                            reloadElig()
                          }}
                        />
                      )}
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </>
  )
}

export default function Payouts({
  accounts,
  accountEmail = '',
  onVerify,
}: {
  accounts: V4Account[]
  accountEmail?: string
  onVerify?: () => void
}) {
  const live = useIsLive()
  if (live) return <PayoutsLive accounts={accounts} accountEmail={accountEmail} onVerify={onVerify} />
  return <PayoutsDemo onVerify={onVerify} />
}
