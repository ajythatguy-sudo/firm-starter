'use client'

import { BRAND } from '@/config/brand'

import '../../components/home-v3/home-v3.css'
import '../../components/home-v4/home-v4-page.css'
import './rulebook.css'

import { useState } from 'react'
import Link from 'next/link'

import HomeNavV3 from '../../components/home-v3/HomeNavV3'
import FooterV3 from '../../components/home-v3/FooterV3'

import { PROCESS_STEPS } from '@/app/home-data'
import {
  ACCOUNT_SIZES,
  PAYOUT_RULES,
  getAccountRules,
  maeDenyPct,
  type AccountStyle,
} from '@/lib/accountRules'
import { PRODUCTS } from '@/lib/stripe'

const usd = (n: number) => `$${n.toLocaleString('en-US')}`

const dollars = (cents: number) => cents / 100

const SIZE_COLUMNS = ACCOUNT_SIZES.map((size) => ({
  size,
  label: `$${(size / 1000).toLocaleString('en-US')}K`,
}))

export default function RulebookV4() {

  const [tab, setTab] = useState<'track' | 'street' | 'diesel'>('track')
  const isStreet = tab === 'street'
  const isDiesel = tab === 'diesel'

  const accountStyle: AccountStyle = tab === 'track' ? 'track' : 'street'

  const tabMaeDenyPct = maeDenyPct(accountStyle, 3, null)

  const fundedConsistencyPct = getAccountRules(50000, 'street').fundedConsistencyPct ?? 0

  const drawdownLabel = isStreet ? 'max drawdown' : 'trailing drawdown'

  const fundedContractsLabel = (size: number) => {
    const r = getAccountRules(size, accountStyle)
    return `${r.fundedContracts} mini / ${r.fundedContracts * 10} micro`
  }

  return (
    <div className="rb-page hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        { }
        <HomeNavV3 />

        <main>
          { }
          <header className="rb-hero">
            <span className="hv4-eyebrow-pill">The full rulebook</span>
            <h1>
              Every rule.{' '}
              <span className="hv3-gradient-text">In plain language.</span>
            </h1>
            <p>
              {BRAND.name} is a simulated futures funding program. Pass a simulated
              evaluation, get a funded account, and request real-money payouts
              based on your performance. Here is exactly how it works, with the
              real numbers, nothing hidden.
            </p>
          </header>

          { }
          <section className="rb-section" aria-labelledby="rb-styles">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">Three account styles</span>
              <h2 className="rb-section-title" id="rb-styles">
                Gas, Electric, and Diesel.
              </h2>
              <p className="rb-section-sub">
                Gas and Electric evaluations share the same targets and limits,
                but each style keeps its own drawdown from the eval onward.
                Diesel skips the evaluation entirely and starts funded
                immediately — with the same trailing intraday drawdown as Gas,
                plus Electric&apos;s funded guardrails.
              </p>
            </div>

            <div className="rb-core-grid">
              <div className="hv3-card rb-core-card">
                <span className="rb-core-icon" aria-hidden>⛽</span>
                <h3>Gas</h3>
                <p>
                  Funded with a trailing intraday drawdown, no daily loss limit,
                  and no consistency rule. Pay once with Standard, or pay a lower
                  upfront price with Activation and the {usd(dollars(PRODUCTS.ACTIVATION_50K.activationFee))} fee only after you pass.
                </p>
              </div>
              <div className="hv3-card rb-core-card">
                <span className="rb-core-icon" aria-hidden>⚡</span>
                <h3>Electric</h3>
                <p>
                  End-of-day trailing drawdown on the evaluation and once funded
                  (the floor moves up only at session close, never intraday),
                  no daily loss limit, and a {fundedConsistencyPct}% consistency
                  requirement on funded payouts. Pay once.
                </p>
              </div>
              <div className="hv3-card rb-core-card">
                <span className="rb-core-icon" aria-hidden>🛢️</span>
                <h3>Diesel</h3>
                <p>
                  Instant funded. Skip the evaluation and start trading a funded
                  account immediately, with a trailing intraday drawdown (like
                  Gas, not end-of-day), a {fundedConsistencyPct}% consistency
                  rule on payouts, and a 50% single-trade limit. Pay
                  once, from {usd(dollars(PRODUCTS.INSTANT_FUNDED_25K.priceMonthly))}.
                </p>
              </div>
            </div>

            {
 }
            <div className="rb-callout">
              <strong>Gas and Electric evaluations share the same targets — the
              drawdown style differs.</strong> Same profit targets, the same
              contract limits, no daily loss limit, and no consistency rule to
              pass on either. Gas evals trail intraday; Electric evals use an
              end-of-day trailing drawdown that moves up only at session
              close — the same drawdown style each account keeps once funded.
            </div>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-objective">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">The evaluation</span>
              <h2 className="rb-section-title" id="rb-objective">
                Reach your profit target without breaching drawdown.
              </h2>
              <p className="rb-section-sub">
                The targets are the same on Gas and Electric. Each size has one
                profit target and one drawdown floor — trailing intraday on Gas,
                end-of-day trailing on Electric. The contract limit is the same
                across every size. There is no daily loss limit and no
                consistency rule to pass.
              </p>
            </div>

            <div className="hv3-card rb-table-wrap">
              <table className="rb-table">
                <thead>
                  <tr>
                    <th className="rb-th-rule" scope="col">Rule</th>
                    {SIZE_COLUMNS.map((c) => (
                      <th key={c.size} className="rb-th-size" scope="col">
                        <span>{c.label}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  { }
                  <tr>
                    <th scope="row" className="rb-td-label">Profit Target</th>
                    {SIZE_COLUMNS.map((c) => (
                      <td key={c.size} className="rb-td-val">
                        <span>{usd(getAccountRules(c.size, 'track').profitTarget)}</span>
                      </td>
                    ))}
                  </tr>
                  {
 }
                  <tr>
                    <th scope="row" className="rb-td-label">Max Drawdown (Gas trailing · Electric end-of-day)</th>
                    {SIZE_COLUMNS.map((c) => (
                      <td key={c.size} className="rb-td-val">
                        <span>{usd(getAccountRules(c.size, 'track').maxDrawdown)}</span>
                      </td>
                    ))}
                  </tr>
                  { }
                  <tr>
                    <th scope="row" className="rb-td-label">Contract Limit (per side)</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">
                        {getAccountRules(50000, 'track').evalContracts} mini / {getAccountRules(50000, 'track').evalContracts * 10} micro
                      </span>
                      <span className="rb-span-note">all sizes</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Daily Loss Limit</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">None</span>
                      <span className="rb-span-note">both styles</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Consistency Rule</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">None to pass</span>
                      <span className="rb-span-note">both styles</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Evaluation Period</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">25 days</span>
                      <span className="rb-span-note">deactivates if not passed</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="rb-footnote">
              Trailing drawdown never resets down; the floor ratchets up as you
              profit and the size stays fixed at your starting amount. It follows
              your highest live account equity — including open positions — on
              both DeepCharts and WealthCharts. Diesel
              accounts skip the evaluation and are not time-limited.
            </p>

            { }
            <div className="rb-chips">
              <span className="rb-chip">No daily loss limit</span>
              <span className="rb-chip">No overnight or weekend holds — flat by session close</span>
              <span className="rb-chip">25-day evaluation period</span>
              <span className="rb-chip">No minimum trading days to pass</span>
            </div>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-funded">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">Once you are funded</span>
              <h2 className="rb-section-title" id="rb-funded">
                Funded rules, by style.
              </h2>
              <p className="rb-section-sub">
                These rules apply only once your account is funded — each style
                keeps the drawdown it ran in the evaluation, and Diesel is
                funded from day one. Pick a style to see its funded rules.
              </p>
            </div>

            {

 }
            <div className="rb-style-toggle" role="tablist" aria-label="Funded rule style">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'track'}
                className={`rb-style-tab${tab === 'track' ? ' is-active' : ''}`}
                onClick={() => setTab('track')}
              >
                Gas
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isStreet}
                className={`rb-style-tab${isStreet ? ' is-active' : ''}`}
                onClick={() => setTab('street')}
              >
                Electric
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isDiesel}
                className={`rb-style-tab${isDiesel ? ' is-active' : ''}`}
                onClick={() => setTab('diesel')}
              >
                Diesel
              </button>
            </div>

            <p className="rb-style-note">
              {isDiesel ? (
                <>
                  <strong>Diesel</strong> is funded from day one — no evaluation.
                  It uses a trailing intraday drawdown (the same drawdown style
                  as Gas, not end-of-day) with no daily loss limit, a{' '}
                  {fundedConsistencyPct}% consistency requirement on payouts, and
                  a {tabMaeDenyPct}% single-trade drawdown limit.
                </>
              ) : isStreet ? (
                <>
                  <strong>Electric</strong>, once funded, uses an end-of-day
                  trailing drawdown (the floor moves up only at session close)
                  with no daily loss limit, a {fundedConsistencyPct}%
                  consistency requirement on payouts, and a {tabMaeDenyPct}%
                  single-trade drawdown limit.
                </>
              ) : (
                <>
                  <strong>Gas</strong>, once funded, uses a trailing drawdown with
                  no daily loss limit and no consistency rule, and a {tabMaeDenyPct}%
                  single-trade drawdown limit. The trailing drawdown is the only
                  loss-limit rule on the account.
                </>
              )}
            </p>

            <div className="hv3-card rb-table-wrap">
              <table className="rb-table">
                <thead>
                  <tr>
                    <th className="rb-th-rule" scope="col">Funded Rule</th>
                    {SIZE_COLUMNS.map((c) => (
                      <th key={c.size} className="rb-th-size" scope="col">
                        <span>{c.label}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row" className="rb-td-label">
                      {isStreet ? 'End-of-Day Trailing Drawdown' : 'Trailing Drawdown'}
                    </th>
                    {SIZE_COLUMNS.map((c) => (
                      <td key={c.size} className="rb-td-val">
                        <span>{usd(getAccountRules(c.size, accountStyle).maxDrawdown)}</span>
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Daily Loss Limit</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">None</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Payout Consistency</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">
                        {isStreet || isDiesel ? `${fundedConsistencyPct}% per payout` : 'None'}
                      </span>
                      {(isStreet || isDiesel) && (
                        <span className="rb-span-note">no single day over {fundedConsistencyPct}% of cycle profit</span>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Single-Trade Drawdown (MAE) Limit</th>
                    <td className="rb-td-span" colSpan={SIZE_COLUMNS.length}>
                      <span className="rb-none">{tabMaeDenyPct}% of drawdown</span>
                      <span className="rb-span-note">a single trade losing this much denies the payout — this is the line for accounts opened today; your own account&apos;s line is shown on your dashboard and in your signed account agreement</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="rb-td-label">Contract Limit (per side)</th>
                    {SIZE_COLUMNS.map((c) => (
                      <td key={c.size} className="rb-td-val">
                        <span>{fundedContractsLabel(c.size)}</span>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="rb-callout">
              {isDiesel ? (
                <>
                  <strong>Diesel funded breach states:</strong>{' '}
                  hitting the trailing drawdown floor fails the account. A
                  payout is denied if any single trade reaches {tabMaeDenyPct}% of
                  drawdown (MAE), or if your largest single trading day exceeds{' '}
                  {fundedConsistencyPct}% of the cycle net profit. There is no
                  daily loss limit.
                </>
              ) : isStreet ? (
                <>
                  <strong>Electric funded breach states:</strong>{' '}
                  hitting the end-of-day drawdown floor fails the account. A
                  payout is denied if any single trade reaches {tabMaeDenyPct}% of
                  drawdown (MAE), or if your largest single trading day exceeds{' '}
                  {fundedConsistencyPct}% of the cycle net profit. There is no
                  daily loss limit.
                </>
              ) : (
                <>
                  <strong>Gas funded breach states:</strong> hitting the trailing
                  drawdown floor fails the account. A payout is denied if any
                  single trade reaches {tabMaeDenyPct}% of drawdown (MAE). There is
                  no daily loss limit and no consistency rule.
                </>
              )}
            </div>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-pricing">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">What it costs</span>
              <h2 className="rb-section-title" id="rb-pricing">
                One-time pricing, by style.
              </h2>
              <p className="rb-section-sub">
                Every plan is a one-time purchase. No recurring monthly billing.
                The only post-purchase charge is the Gas Activation fee, paid
                once after you pass.
              </p>
            </div>

            <dl className="rb-deflist">
              <div className="rb-defrow">
                <dt>Gas Standard</dt>
                <dd>
                  Pay once, get funded automatically under Gas rules when you
                  pass. {usd(dollars(PRODUCTS.STANDARD_25K.priceMonthly))} (25K),{' '}
                  {usd(dollars(PRODUCTS.STANDARD_50K.priceMonthly))} (50K),{' '}
                  {usd(dollars(PRODUCTS.STANDARD_100K.priceMonthly))} (100K),{' '}
                  {usd(dollars(PRODUCTS.STANDARD_150K.priceMonthly))} (150K).
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Gas Activation</dt>
                <dd>
                  Lower upfront price, then a {usd(dollars(PRODUCTS.ACTIVATION_50K.activationFee))}{' '}
                  activation fee only after you pass the evaluation.{' '}
                  {usd(dollars(PRODUCTS.ACTIVATION_50K.priceMonthly))} (50K),{' '}
                  {usd(dollars(PRODUCTS.ACTIVATION_100K.priceMonthly))} (100K),{' '}
                  {usd(dollars(PRODUCTS.ACTIVATION_150K.priceMonthly))} (150K).
                  Not offered on the 25K size.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Electric</dt>
                <dd>
                  Pay once. Funded under Electric rules when you pass the (shared)
                  evaluation. {usd(dollars(PRODUCTS.STREET_25K.priceMonthly))} (25K),{' '}
                  {usd(dollars(PRODUCTS.STREET_50K.priceMonthly))} (50K),{' '}
                  {usd(dollars(PRODUCTS.STREET_100K.priceMonthly))} (100K),{' '}
                  {usd(dollars(PRODUCTS.STREET_150K.priceMonthly))} (150K).
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Diesel (Instant Funded)</dt>
                <dd>
                  Skip the evaluation and start funded immediately — trailing
                  intraday drawdown plus Electric&apos;s funded guardrails.{' '}
                  {usd(dollars(PRODUCTS.INSTANT_FUNDED_25K.priceMonthly))} (25K),{' '}
                  {usd(dollars(PRODUCTS.INSTANT_FUNDED_50K.priceMonthly))} (50K),{' '}
                  {usd(dollars(PRODUCTS.INSTANT_FUNDED_100K.priceMonthly))} (100K),{' '}
                  {usd(dollars(PRODUCTS.INSTANT_FUNDED_150K.priceMonthly))} (150K).
                </dd>
              </div>
            </dl>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-drawdown">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">How the drawdown works</span>
              <h2 className="rb-section-title" id="rb-drawdown">
                Trailing versus end-of-day, in detail.
              </h2>
            </div>

            <dl className="rb-deflist">
              <div className="rb-defrow">
                <dt>Gas &amp; Diesel: trailing intraday</dt>
                <dd>
                  Your drawdown floor trails upward and never decreases; it
                  applies to Gas accounts — both the evaluation and the funded
                  account — and to funded Diesel accounts (Electric uses the
                  end-of-day drawdown from the evaluation onward instead). It
                  follows your highest live account equity, including open
                  positions, on both DeepCharts and WealthCharts — it rises in
                  real time as an open trade gains, never falls back, and can
                  liquidate you if you give that open profit back before it is
                  booked.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Electric: end-of-day trailing</dt>
                <dd>
                  Electric accounts use an end-of-day trailing
                  drawdown instead — on both the evaluation and the funded
                  account. The drawdown distance is the same as Gas (
                  {usd(getAccountRules(25000, 'street').maxDrawdown)} on 25K,{' '}
                  {usd(getAccountRules(50000, 'street').maxDrawdown)} on 50K,{' '}
                  {usd(getAccountRules(100000, 'street').maxDrawdown)} on 100K,{' '}
                  {usd(getAccountRules(150000, 'street').maxDrawdown)} on 150K), and
                  the floor trails your highest end-of-session balance — it moves
                  up only at session close, never intraday, and never moves down.
                  Gas trails intraday; Electric trails only at session close.
                  Falling below the floor at any time fails the account: only the
                  floor&apos;s movement is end-of-day, the breach check is live —
                  and on WealthCharts that check runs against your live account
                  equity including the unrealized P&amp;L of open positions, so an
                  open trade&apos;s swing can reach the floor before the day
                  closes.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Where it starts</dt>
                <dd>
                  Starting balance minus the max drawdown:{' '}
                  {usd(25000 - getAccountRules(25000, 'track').maxDrawdown)} on 25K,{' '}
                  {usd(50000 - getAccountRules(50000, 'track').maxDrawdown)} on 50K,{' '}
                  {usd(100000 - getAccountRules(100000, 'track').maxDrawdown)} on 100K,
                  and {usd(150000 - getAccountRules(150000, 'track').maxDrawdown)} on 150K.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>When it applies</dt>
                <dd>
                  24/7, the entire time a position is open. Holding positions
                  overnight or over the weekend is NOT allowed — all positions
                  must be flat by the daily session close, and a hold denies
                  that cycle&apos;s payout. There is no daily loss limit on any
                  style or phase. The breach check runs in real time against
                  your live account equity, including open positions, on both
                  DeepCharts and WealthCharts. The ceilings are identical on
                  both platforms.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Account inactivity</dt>
                <dd>
                  You must place at least one trade every{' '}
                  {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_EVAL} consecutive days
                  on an evaluation account, and every{' '}
                  {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} consecutive days
                  once the account is funded. Activity means a placed trade.
                  Logging in or loading a chart does not count. An account with
                  no trade placed inside its window is subject to forfeiture
                  (closed and access removed) at {BRAND.name}&apos;s discretion.
                </dd>
              </div>
            </dl>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-payouts">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">Getting paid</span>
              <h2 className="rb-section-title" id="rb-payouts">
                What it takes to request a payout.
              </h2>
              <p className="rb-section-sub">
                Payout cadence is identical on Gas, Electric, and Diesel. Once
                your account is funded, three conditions unlock your first
                payout. After that you can request again each cycle.
              </p>
            </div>

            <div className="rb-payout-grid">
              <div className="hv3-card rb-payout-card">
                <span className="rb-payout-label">Minimum activity</span>
                <div className="rb-payout-stat">
                  <span className="rb-num">{PAYOUT_RULES.MIN_TRADING_DAYS}</span>
                  <span className="rb-unit">trading days</span>
                </div>
                <p>
                  Trade on at least {PAYOUT_RULES.MIN_TRADING_DAYS} days before
                  your first payout. Trade as many more as you like. There is no
                  maximum.
                </p>
              </div>
              <div className="hv3-card rb-payout-card">
                <span className="rb-payout-label">Winning days</span>
                <div className="rb-payout-stat">
                  <span className="rb-num">{PAYOUT_RULES.MIN_WINNING_DAYS}</span>
                  <span className="rb-unit">days &ge; {usd(PAYOUT_RULES.MIN_WINNING_DAY_PNL)}</span>
                </div>
                <p>
                  {PAYOUT_RULES.MIN_WINNING_DAYS} of those days must close up at
                  least {usd(PAYOUT_RULES.MIN_WINNING_DAY_PNL)} in profit each.
                  Days are counted by CME session, not calendar date.
                </p>
              </div>
              <div className="hv3-card rb-payout-card">
                <span className="rb-payout-label">Per payout cycle</span>
                <div className="rb-payout-stat">
                  <span className="rb-num">{usd(1000)}-{usd(2500)}</span>
                  <span className="rb-unit">gross / cycle (90 / 10)</span>
                </div>
                <p>
                  Request {usd(PAYOUT_RULES.MIN_PAYOUT)} up to your account
                  size&apos;s gross cap - {usd(1000)} (25K) / {usd(1500)} (50K) /{' '}
                  {usd(2000)} (100K) / {usd(2500)} (150K) - each cycle. Net at the
                  90/10 split: {usd(900)} / {usd(1350)} / {usd(1800)} /{' '}
                  {usd(2250)}. 90% is yours, 10% is ours.
                </p>
              </div>
            </div>

            { }
            <dl className="rb-deflist" style={{ marginTop: '20px' }}>
              <div className="rb-defrow">
                <dt>Profit split</dt>
                <dd>
                  Accounts funded on or after June 7, 2026 at 6:00 PM Pacific
                  receive 90% of the requested amount in their bank and {BRAND.name}
                  retains 10%. Accounts funded before that time keep the legacy
                  80/20 split.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Per-cycle amount</dt>
                <dd>
                  Request between {usd(PAYOUT_RULES.MIN_PAYOUT)} and your
                  size&apos;s gross cap ({usd(1000)} / {usd(1500)} / {usd(2000)} /{' '}
                  {usd(2500)} for 25K / 50K / 100K / 150K) per cycle - {usd(900)} /{' '}
                  {usd(1350)} / {usd(1800)} / {usd(2250)} net after the 90/10
                  split. You may request up to 50% of accumulated profit per
                  cycle.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Processing time</dt>
                <dd>
                  Approved payouts are processed in up to{' '}
                  {PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS} business days
                  after approval, subject to completed KYC, AML screening, and
                  rule-compliance review. That is a maximum window, not a
                  guarantee of a specific pay date; most are processed sooner,
                  typically within 24 to 48 hours. Funds arrive via ACH (US bank),
                  domestic wire (US bank), or Wise (international).
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>After a payout</dt>
                <dd>
                  Your account resets to base stats the moment you submit a
                  request. Balance returns to its starting size, the drawdown
                  floor returns to its starting value, and the trading day,
                  winning day, and high-water counters reset to 0 for a fresh
                  cycle. On WealthCharts accounts with an intraday trailing
                  drawdown (Gas, and Diesel funded on or after 2026-07-11), the
                  balance itself stays where it is: the trailing floor on that
                  platform is a provider-side high-water mark we cannot move, so
                  resetting the balance down would place it below your own
                  liquidation line. The cycle still resets &mdash; drawdown
                  re-anchors and the day counters return to 0 &mdash; and your
                  payout is unaffected.
                </dd>
              </div>
              <div className="rb-defrow">
                <dt>Multiple accounts</dt>
                <dd>
                  Up to {5} active funded accounts at a time per trader.
                  Evaluation accounts in progress do not count against the cap.
                  All accounts must be under the same verified identity, with no
                  hedging between them.
                </dd>
              </div>
            </dl>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-prohibited">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">What ends an account</span>
              <h2 className="rb-section-title" id="rb-prohibited">
                Prohibited practices.
              </h2>
              <p className="rb-section-sub">
                These result in immediate account termination, payout denial, and
                a permanent ban. There is zero tolerance.
              </p>
            </div>

            <div className="hv3-card" style={{ padding: '24px' }}>
              <ul className="rb-prohibited">
                <li>
                  <span>
                    <strong>Automated trading.</strong> Manual trading only. Bots,
                    EAs, scripts, and hands-off auto-execution copy trading are
                    banned regardless of profitability. Hotkeys, bracket orders,
                    and manual mirroring between your own {BRAND.name} accounts are
                    allowed.
                  </span>
                </li>
                <li>
                  <span>
                    <strong>Gambling behavior.</strong> Excessive single-trade
                    risk, doubling down after a loss, event pre-positioning,
                    over-trading on tilt, and profit concentration are flagged by
                    the compliance evaluator at every payout.
                  </span>
                </li>
                <li>
                  <span>
                    <strong>Hedging between accounts.</strong> Holding opposing
                    positions across your own or other accounts to manufacture a
                    guaranteed outcome.
                  </span>
                </li>
                <li>
                  <span>
                    <strong>Breaching the drawdown.</strong> Letting your balance
                    fall below the drawdown floor for your account size (trailing
                    on Gas and Diesel, end-of-day on Electric).
                  </span>
                </li>
                <li>
                  <span>
                    <strong>Identity or account fraud.</strong> Operating accounts
                    under more than one identity, sharing or selling access, or
                    providing false information during registration or KYC.
                  </span>
                </li>
              </ul>
            </div>
          </section>

          { }
          <section className="rb-section" aria-labelledby="rb-journey">
            <div className="rb-section-head">
              <span className="hv3-eyebrow">Start to first payout</span>
              <h2 className="rb-section-title" id="rb-journey">
                The journey, step by step.
              </h2>
            </div>

            <div className="rb-steps">
              {PROCESS_STEPS.map((step) => (
                <div key={step.num} className="hv3-card rb-step">
                  <span className="rb-step-num" aria-hidden>
                    {step.num}
                  </span>
                  <div className="rb-step-body">
                    <span className="rb-step-time">{step.time}</span>
                    <h3>{step.title}</h3>
                    <p>{step.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          { }
          <section className="rb-cta" aria-label="Get started">
            <div className="rb-section-head" style={{ textAlign: 'center', alignItems: 'center' }}>
              <h2 className="rb-section-title">Ready when you are.</h2>
              <p className="rb-section-sub">
                Pick a style and a size, pass the evaluation or start funded with
                Diesel, and request your first payout. The rules are simple by
                design.
              </p>
            </div>
            <div className="rb-cta-row">
              <Link href="/accounts" className="hv3-btn hv3-btn-primary">
                Get Funded →
              </Link>
              <Link href="/" className="hv3-btn hv3-btn-ghost">
                Back to home
              </Link>
            </div>
          </section>
        </main>

        { }
        <FooterV3 />
      </div>
    </div>
  )
}
