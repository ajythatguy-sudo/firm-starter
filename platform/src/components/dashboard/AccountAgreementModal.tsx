'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Z_LAYERS } from '@/components/dashboard-v4/z-layers'
import { useOverlaySlot } from '@/components/dashboard-v4/overlay-coordinator'
import {
  buildAgreementRules,
  signatureMatchesHolder,
  AGREEMENT_VERSION,
  type AgreementRules,
} from '@/lib/accountAgreement'

const CRIMSON = '#DC143C'

type AgreementAccountProp = {
  id: string
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  createdAt?: string | null
  splitBasisAt?: string | null
  provider?: string | null
  volHeader?: string | null

  accountStyle?: string | null
  billingStyle?: string | null
}

type Props = {
  account: AgreementAccountProp

  holderName: string
  onClose: () => void

  onSuccess: () => void
}

const fmtUsd = (n: number) => `$${n.toLocaleString('en-US')}`

export default function AccountAgreementModal({ account, holderName, onClose, onSuccess }: Props) {
  const rules: AgreementRules = useMemo(
    () =>
      buildAgreementRules({
        volumetricaAccountId: account.volHeader || account.volumetricaAccountId,
        accountType: account.accountType,
        accountSize: account.accountSize,
        createdAt: account.createdAt,
        splitBasisAt: account.splitBasisAt,
        provider: account.provider,
        accountStyle: account.accountStyle,
        billingStyle: account.billingStyle,
      }),
    [account],
  )

  const [agree, setAgree] = useState(false)
  const [signature, setSignature] = useState('')
  const [readProgress, setReadProgress] = useState(0)
  const [reviewed, setReviewed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const docRef = useRef<HTMLDivElement>(null)

  const sigStatus: 'empty' | 'partial' | 'ok' | 'bad' = useMemo(() => {
    const t = signature.trim()
    if (!t) return 'empty'
    if (t.split(/\s+/).filter(Boolean).length < 2) return 'partial'
    return signatureMatchesHolder(t, holderName) ? 'ok' : 'bad'
  }, [signature, holderName])

  const canSubmit = agree && sigStatus === 'ok' && !submitting

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const onScrollDoc = () => {
    const el = docRef.current
    if (!el) return
    const denom = el.scrollHeight - el.clientHeight
    const p = denom > 0 ? el.scrollTop / denom : 1
    setReadProgress(Math.min(100, Math.round(p * 100)))
    if (p > 0.9) setReviewed(true)
  }

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch(`/api/accounts/${account.id}/accept-agreement`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signatureName: signature.trim(), agree: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Failed to sign agreement.')
      setDone(true)
      setTimeout(() => onSuccess(), 1400)
    } catch (err: any) {
      setError(err?.message || 'Failed to sign agreement.')
      setSubmitting(false)
    }
  }

  const mayRender = useOverlaySlot('ACCOUNT_AGREEMENT', true)

  if (!mayRender) return null

  if (done) {
    return (
      <div
        className="fixed inset-0 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md"
        style={{ zIndex: Z_LAYERS.ACCOUNT_AGREEMENT }}
      >
        <div
          className="w-full max-w-sm rounded-2xl border p-9 text-center text-white"
          style={{
            background: 'linear-gradient(180deg, rgba(220,20,60,.08), transparent 40%), rgba(17,13,15,.92)',
            borderColor: 'rgba(220,20,60,.30)',
            boxShadow: '0 40px 120px rgba(0,0,0,.7), 0 0 80px rgba(220,20,60,.12)',
          }}
        >
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-900 shadow-[0_0_40px_rgba(52,211,153,.5)]">
            <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" strokeWidth={2.2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
          </div>
          <h3 className="text-xl font-extrabold">Agreement Signed</h3>
          <p className="mt-2 text-sm text-slate-300">
            Your {rules.sizeLabel} {rules.isFunded ? 'funded' : 'evaluation'} account is now active and bound to the agreement you signed.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div

      className="fixed inset-0 flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-md"
      style={{ zIndex: Z_LAYERS.ACCOUNT_AGREEMENT }}
      onClick={onClose}
    >
      <div

        className="modal-maxh-dvh relative my-auto flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl text-white"
        style={{
          background: 'linear-gradient(180deg, rgba(220,20,60,.08), transparent 40%), rgba(17,13,15,.94)',
          backdropFilter: 'blur(34px) saturate(150%)',
          border: '1px solid rgba(220,20,60,.30)',
          boxShadow: '0 40px 120px rgba(0,0,0,.7), 0 0 80px rgba(220,20,60,.10)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        { }
        <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${CRIMSON}, transparent)` }} />
        <div className="absolute inset-x-0 top-0 z-10 h-0.5">
          <div className="h-full transition-[width] duration-100" style={{ width: `${readProgress}%`, background: `linear-gradient(90deg, ${CRIMSON}, #FF3B5C)`, boxShadow: `0 0 10px ${CRIMSON}` }} />
        </div>

        { }
        <button
          onClick={onClose}
          className="absolute right-4 top-4 z-10 flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-300 transition hover:text-white"
          aria-label="Close"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
        </button>

        { }
        <div className="flex-shrink-0 px-7 pb-3 pt-6 text-center">
          <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-xl text-white shadow-[0_8px_24px_rgba(220,20,60,.4)]" style={{ background: `linear-gradient(135deg, ${CRIMSON}, #B91C1C)` }}>
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          </div>
          <h2 className="text-xl font-extrabold tracking-tight">Funded Account Agreement</h2>
          <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-slate-400">
            Review and sign the terms for this specific account. Signing activates the account so you can trade.
          </p>
        </div>

        {

 }
        <div className="relative mx-7 flex min-h-0 flex-1 flex-col">
          <div ref={docRef} onScroll={onScrollDoc} className="flex-1 overflow-auto">
            { }
            <div className="mb-3 rounded-xl border border-white/10 bg-white/[.04] px-5 py-1">
              <div className="grid grid-cols-1 gap-x-10 sm:grid-cols-2">
                <DetailRow label="Account" value={rules.accountId} mono />
                <DetailRow label="Size" value={rules.sizeLabel} />
                {!rules.isFunded && <DetailRow label="Profit target" value={fmtUsd(rules.profitTarget)} hot />}
                <DetailRow label={rules.drawdownType === 'eod' ? 'End-of-day drawdown' : 'Trailing drawdown'} value={fmtUsd(rules.maxDrawdown)} hot />
                <DetailRow label="Contract limit" value={`${rules.contractLimit} mini / ${rules.microContractLimit} micro`} />
                <DetailRow label="Profit split" value={`${Math.round(rules.traderSharePct * 100)}% You / ${Math.round(rules.firmSharePct * 100)}% Firm`} />
                <DetailRow label="Max payout / cycle" value={`${fmtUsd(rules.maxPayoutNet)} net (${fmtUsd(rules.maxPayoutGross)} gross)`} />
                <DetailRow label="Agreement" value={`v${AGREEMENT_VERSION}`} />
              </div>
            </div>

            { }
            <div className="rounded-xl border border-white/10 bg-black/30 p-5 text-[12.5px] leading-relaxed text-slate-300">
            <p className="text-[11px] text-slate-500">
              {BRAND.entity} (d/b/a {BRAND.name}) · Funded Account Agreement · Version {AGREEMENT_VERSION} · Account <span className="font-mono">{rules.accountId}</span>
            </p>
            <p className="mt-3">
              This Funded Account Agreement (the &ldquo;Agreement&rdquo;) is between {BRAND.entity}, d/b/a {BRAND.name} (the &ldquo;Company&rdquo;), and you (the &ldquo;Trader&rdquo;), and governs the single {rules.isFunded ? 'funded' : 'evaluation'} account above (the &ldquo;Account&rdquo;). By signing you agree to this Agreement and to the documents it incorporates by reference: the Trading Rules, Trader Agreement, Risk Disclosure, Refund Policy, and Privacy Policy, published at {BRAND.domain}.
            </p>

            <Section n="1" title="Account-Specific Rules (the &ldquo;Locked Rules&rdquo;)">
              <p>These rules govern this {rules.sizeLabel} Account as in force on the date you accept:</p>
              <Bullets items={[

                ...(rules.isFunded ? [] : [<><Def>Profit target:</Def> <Hot>{fmtUsd(rules.profitTarget)}</Hot>.</>]),

                rules.drawdownType === 'eod'
                  ? <><Def>End-of-day trailing drawdown:</Def> <Hot>{fmtUsd(rules.maxDrawdown)}</Hot>. The floor trails the Account&rsquo;s highest end-of-session balance — it moves up only at session close, never intraday, and never moves down; falling below the floor at any time fails the Account immediately.</>
                  : <><Def>Trailing drawdown (applies 24/7):</Def> <Hot>{fmtUsd(rules.maxDrawdown)}</Hot>. Applies 24/7 including overnight and weekend gaps; a breach fails the Account immediately.</>,

                <><Def>Single-trade risk limit:</Def> if any single trade&rsquo;s maximum adverse excursion (the largest drawdown it reaches before closing) reaches <Hot>{rules.maePct}% of your Account&rsquo;s maximum drawdown</Hot>, the payout for that cycle is denied. Three or more such trades in a single payout cycle result in termination of the Account.</>,
                <><Def>Contract limit:</Def> {rules.contractLimit} mini or {rules.microContractLimit} micro contracts per side (1:10 ratio on mixes).</>,
                <><Def>No daily loss limit.</Def> Only the {rules.drawdownType === 'eod' ? 'end-of-day' : 'trailing'} drawdown operates as a loss-limit rule.</>,
                <><Def>No overnight or weekend holds</Def> — positions must be flat by the daily session close (a hold denies that cycle’s payout); the {rules.drawdownType === 'eod' ? 'end-of-day' : 'trailing'} drawdown applies while a position is open.</>,

                ...(rules.style === 'street'
                  ? [<><Def>Payout consistency rule:</Def> this Account is subject to a <Hot>{rules.consistencyPct ?? 30}% payout consistency rule</Hot>. No single trading day may account for more than {rules.consistencyPct ?? 30}% of the profit in a payout cycle; a breach denies that payout cycle.</>]
                  : []),
                <><Def>Account cap:</Def> maximum <Hot>5 active funded accounts</Hot> per trader at once (evaluations in progress do not count). All accounts under one verified identity; hedging between your own accounts is prohibited.</>,
              ]} />
            </Section>

            <Section n="2" title="Payout and Profit Split">
              <Bullets items={[
                <>Minimum <Def>{rules.minTradingDays} trading days</Def> per cycle; minimum <Def>{rules.minWinningDays} winning days</Def> of at least <Def>{fmtUsd(rules.minWinningDayPnl)}</Def> each.</>,
                <>Minimum payout <Def>{fmtUsd(rules.minPayout)}</Def>; maximum <Def>{fmtUsd(rules.maxPayoutGross)}</Def> gross per cycle. You may request up to <Hot>{rules.requestPct >= 1 ? '100%' : `${Math.round(rules.requestPct * 100)}%`} of accumulated profit</Hot> per cycle, subject to that cap.</>,
                <>Profit split <Hot>{Math.round(rules.traderSharePct * 100)}% Trader / {Math.round(rules.firmSharePct * 100)}% Company</Hot> — net up to <Def>{fmtUsd(rules.maxPayoutNet)}</Def> per cycle at the max.</>,
                <>KYC and AML screening must be complete before any payout. A Reward is payable only when all conditions are met; any denial states the specific ground and supporting record.</>,
              ]} />
            </Section>

            <Section n="3" title="Power-Ups and Add-Ons">
              <Bullets items={[
                <>All power-ups are <Def>non-refundable</Def> and activated at purchase; they apply only to this Account, do not transfer, and do not survive a breach, reset, or termination. A charged-back power-up is void.</>,
                <><Def>Conduct waivers</Def> waive <Def>only</Def> the one named rule. They do <Hot>not</Hot> waive the anti-manipulation, anti-wash, or market-abuse provisions of Section 4.</>,
                <><Def>Balance/credit add-ons</Def> add simulated balance under the terms shown at purchase and are non-refundable. Purchased balance is <Hot>not trading profit</Hot> and does not count toward your payout.</>,
              ]} />
            </Section>

            <Section n="4" title="Prohibited Trading Conduct">
              <p>The following may result in immediate failure or termination without a Reward, even where a power-up is active:</p>
              <Bullets items={[
                <>gambling, all-in, or grossly excessive risk; doubling strategies designed to exploit the drawdown model;</>,
                <>hedging or coordinated group trading across multiple {BRAND.name} accounts to manufacture a payout;</>,
                <>exploiting platform errors, latency, pricing, data, or rule loopholes; market manipulation or wash activity;</>,
                <>account sharing, group trading, or letting another person trade your Account;</>,
                <>using bots or EAs without prior written approval; creating multiple accounts to circumvent rules, caps, or a prior breach.</>,
              ]} />
            </Section>

            <Section n="5" title="Funding Is a Discretionary Privilege">
              <p>Funding is a privilege, not a right. Passing an evaluation or reaching a target does not, by itself, entitle you to be funded or to receive any Reward. Your funded status and any Reward are conditioned at all times on (a) compliance with the Rules, (b) successful identity and AML verification, and (c) the conduct standard in Section 6.</p>
            </Section>

            <Section n="6" title="Conduct Standard; Suspension or Termination">
              <p>The Company may decline, restrict, suspend, or terminate any Account, and may withhold a Reward, where it determines in good faith that you have engaged in: material or repeated rule violations or any prohibited practice in Section 4; fraud or misrepresentation; harassment, threats, or abusive communications; any attempt to <Hot>coerce, extort, or manipulate</Hot> the Company into an outcome you are not entitled to; or bad-faith payment disputes. Conduct warnings and strikes are recorded against you as the trader, not a single Account — an open warning applies across all of your Accounts, and repeating the warned conduct on any Account may result in a denied payout or other action. The Company acts in good faith, identifies the ground relied on, and retains the record. Nothing here restricts your right to honest opinions or truthful reviews; the Company will not penalize you for lawfully criticizing it.</p>
            </Section>

            <Section n="7" title="Changes to the Rules">
              <p>The Company may amend the Rules with at least 14 days&rsquo; notice by in-product acceptance and email. Amendments apply <Def>prospectively only</Def>. Each Account stays on its Locked Rules until you affirmatively accept an amendment for that Account.</p>
            </Section>

            <Section n="8" title="Payment Disputes and Chargebacks">
              <p>Filing a chargeback without first using the Company&rsquo;s support process is a breach. Where the Company has delivered the purchased Account, a chargeback that contradicts that delivery is a bad-faith dispute under Section 6 and may result in termination of all your Accounts and forfeiture of any pending Reward.</p>
            </Section>

            <Section n="9" title="Identity, Payout Eligibility &amp; Market Data">
              <Bullets items={[
                <>No Reward is released until you complete identity verification (KYC: government ID + liveness). A payout is <Def>withheld</Def> until approved, not forfeited.</>,
                <>Payouts are made <Hot>only to a bank or wallet in your own verified legal name</Hot>; no third-party payouts. A valid tax form (W-9 or W-8) must be on file before payout.</>,
                <><Def>Market data</Def> is provided via our vendors and their upstream providers (e.g. Rithmic; Volumetrica via dxFeed) under exchange license (incl. CME). You must accept the applicable exchange market-data agreement and accurately self-certify Non-Professional or Professional status. Data is for your own use only.</>,
              ]} />
            </Section>

            <Section n="10" title="Risk &amp; Liability">
              <p>Trading futures involves substantial risk and past performance is not indicative of future results; you are solely responsible for your decisions and the Company gives no financial advice. The Company&rsquo;s liability is limited to the fees you paid, except for fraud, willful misconduct, gross negligence, or liability that cannot be limited by law.</p>
            </Section>

            <Section n="11" title="Governing Law; Arbitration; Disputes">
              <p>[jurisdiction] law governs, except where your home state provides non-waivable consumer protections. Disputes are resolved by binding arbitration (AAA Consumer Rules) with a small-claims carve-out; jury-trial and class-action waivers apply; you may opt out within 30 days by email. California residents keep the right to public injunctive relief under the UCL/CLRA/FAL.</p>
            </Section>

            <div className="mt-5 rounded-xl border p-4" style={{ borderColor: 'rgba(220,20,60,.3)', background: 'linear-gradient(180deg, rgba(220,20,60,.07), transparent)' }}>
              <h4 className="mb-2 text-[11.5px] font-extrabold tracking-wide" style={{ color: '#FF3B5C' }}>BY SIGNING BELOW</h4>
              <Bullets items={[
                <>I am the account holder named on this Account and am at least 18 years of age.</>,
                <>I have read and understood this account-specific Agreement and accept the Locked Rules above for this {rules.sizeLabel} Account as in force today.</>,
                <>I understand power-ups are non-refundable and never waive the anti-manipulation rules in Section 4.</>,
                <>My typed name is my electronic signature and is legally binding.</>,
                <>If this is an evaluation account, my signature also binds the funded account it upgrades into, under the same terms — I will not be asked to sign again when it becomes funded.</>,
              ]} />
            </div>

            <p className={`mt-3 inline-flex items-center gap-1.5 text-[11.5px] font-bold text-emerald-400 transition-opacity ${reviewed ? 'opacity-100' : 'opacity-0'}`}>
              ✓ You&rsquo;ve reviewed the full agreement
            </p>
            </div>
          </div>
        </div>

        { }
        <div className="flex-shrink-0 px-7 pb-5 pt-3">
          <label className="flex cursor-pointer select-none items-center gap-3 rounded-xl border border-white/10 bg-white/[.04] p-3.5 transition hover:border-white/20">
            <input
              type="checkbox"
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
              className="h-5 w-5 cursor-pointer"
              style={{ accentColor: CRIMSON }}
            />
            <span className="text-[13.5px] font-semibold">I have read and agree to the terms of this agreement</span>
          </label>

          <div className="mt-3">
            <div className="mb-1.5 flex items-baseline justify-between">
              <span className="text-[10.5px] font-extrabold tracking-wider text-slate-500">ELECTRONIC SIGNATURE</span>
              <span className="text-[11px] text-slate-400">Account holder: <b className="text-white">{holderName}</b></span>
            </div>
            <div className="relative">
              <input
                type="text"
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="Type your full legal name to sign"
                autoComplete="off"
                className="w-full rounded-xl border bg-black/40 px-4 py-3 pr-10 text-[18px] text-white outline-none transition placeholder:text-[13px] placeholder:text-slate-500"
                style={{
                  fontFamily: "'Brush Script MT', 'Segoe Script', cursive",
                  borderColor:
                    sigStatus === 'ok' ? '#34d399'
                    : sigStatus === 'bad' ? '#f43f5e'
                    : 'rgba(255,255,255,.12)',
                  boxShadow:
                    sigStatus === 'ok' ? '0 0 0 4px rgba(52,211,153,.13)'
                    : sigStatus === 'bad' ? '0 0 0 4px rgba(244,63,94,.10)'
                    : 'none',
                }}
              />
              {(sigStatus === 'ok' || sigStatus === 'bad') && (
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-base" style={{ color: sigStatus === 'ok' ? '#34d399' : '#fb7185' }}>
                  {sigStatus === 'ok' ? '✓' : '✕'}
                </span>
              )}
            </div>
            <div className="mt-1.5 min-h-[16px] text-[11px]">
              {sigStatus === 'empty' && <span className="text-slate-500">Your signature must match the account holder&rsquo;s name on file.</span>}
              {sigStatus === 'partial' && <span className="text-slate-500">Enter your full legal name (first and last).</span>}
              {sigStatus === 'ok' && <span className="text-emerald-400">Signature matches the account holder.</span>}
              {sigStatus === 'bad' && <span className="text-rose-400">That doesn&rsquo;t match &ldquo;{holderName}&rdquo;. Sign with your legal name on file.</span>}
            </div>
          </div>

          {error && (
            <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>
          )}

          <div className="mt-4 flex justify-end gap-3">
            <button
              onClick={onClose}
              disabled={submitting}
              className="rounded-xl border border-white/10 bg-white/5 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="flex items-center justify-center gap-2 rounded-xl px-7 py-3 text-sm font-bold text-white transition disabled:cursor-not-allowed"
              style={
                canSubmit
                  ? { background: `linear-gradient(135deg, ${CRIMSON}, #B91C1C)`, boxShadow: '0 8px 24px rgba(220,20,60,.35)' }
                  : { background: 'rgba(255,255,255,.06)', color: 'rgba(255,255,255,.4)' }
              }
            >
              {submitting ? <><span className="spinner h-4 w-4" /> Signing…</> : 'Submit & Sign'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function DetailRow({ label, value, mono, hot }: { label: string; value: string; mono?: boolean; hot?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-white/[.07] py-2 text-[12.5px] last:border-b-0">
      <span className="whitespace-nowrap text-slate-400">{label}</span>
      <span className={`whitespace-nowrap font-bold ${mono ? 'font-mono' : ''}`} style={hot ? { color: '#FF3B5C' } : undefined}>{value}</span>
    </div>
  )
}

function Section({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5">
      <h3 className="mb-1.5 flex items-center gap-2 text-[13.5px] font-extrabold text-white">
        <span className="flex h-5 w-5 items-center justify-center rounded-md border text-[10px] font-extrabold" style={{ color: '#FF3B5C', borderColor: 'rgba(220,20,60,.3)', background: 'rgba(220,20,60,.12)' }}>{n}</span>
        <span dangerouslySetInnerHTML={{ __html: title }} />
      </h3>
      <div className="space-y-1.5">{children}</div>
    </div>
  )
}

function Bullets({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="space-y-1.5">
      {items.map((it, i) => (
        <li key={i} className="relative pl-4">
          <span className="absolute left-0 top-2 h-1.5 w-1.5 rounded-full" style={{ background: CRIMSON, opacity: 0.6 }} />
          {it}
        </li>
      ))}
    </ul>
  )
}

function Def({ children }: { children: React.ReactNode }) {
  return <span className="font-bold text-white">{children}</span>
}
function Hot({ children }: { children: React.ReactNode }) {
  return <span className="font-bold" style={{ color: '#FF3B5C' }}>{children}</span>
}
