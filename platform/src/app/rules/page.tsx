'use client'

import { BRAND } from '@/config/brand'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { RULES_FAQ } from './faqs'
import { PRODUCTS } from '@/lib/stripe'
import { ACCOUNT_SIZES, getAccountRules, maeDenyPct, PAYOUT_RULES, type AccountStyle } from '@/lib/accountRules'
import {
  OVER_TRADING_CONSECUTIVE_LOSS_FLOOR,
  OVER_TRADING_MULTIPLIER,
} from '@/lib/payout-conduct-checks'
import { isTradeseaCheckedInComingSoon } from '@/lib/tradesea-flags'
import { tradeseaPremiumNote } from '@/lib/tradesea-pricing'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { TRADESEA_WAITLIST_HREF } from '@/lib/tradesea-public-intent'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'
import { useReveal } from '@/components/home-v3/useReveal'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'

import './rules-skin.css'

const dollars = (cents: number) => cents / 100
const usd = (n: number) => `$${n.toLocaleString()}`

const SIZE_COLUMNS = ACCOUNT_SIZES.map((size) => ({
  size,
  label: `$${(size / 1000).toLocaleString()}K`,
}))

const STANDARD_PRODUCT_BY_SIZE: Record<number, { profitTarget: number; accountSize: number }> = {
  25000: PRODUCTS.STANDARD_25K,
  50000: PRODUCTS.STANDARD_50K,
  100000: PRODUCTS.STANDARD_100K,
  150000: PRODUCTS.STANDARD_150K,
}

export default function RulesPage() {
  const [openFaq, setOpenFaq] = useState<number | null>(null)

  const TRADESEA_VISIBLE = isTradeseaCheckedInComingSoon()
  const {
    ref: tradeseaPlatformRef,
    shown: tradeseaPlatformShown,
  } = useReveal<HTMLDivElement>({ rootMargin: '0px', threshold: 0.1 })
  useEffect(() => {
    if (!TRADESEA_VISIBLE || !tradeseaPlatformShown) return
    trackTradeseaLaunchImpression('rules', { placement: 'platform_card' })
  }, [TRADESEA_VISIBLE, tradeseaPlatformShown])

  const [tab, setTab] = useState<'track' | 'street' | 'diesel'>('track')
  const isStreet = tab === 'street'
  const isDiesel = tab === 'diesel'

  const accountStyle: AccountStyle = tab === 'track' ? 'track' : 'street'
  const styleName = isDiesel ? 'Diesel' : isStreet ? 'Electric' : 'Gas'

  const tabMaeDenyPct = maeDenyPct(accountStyle, 3, null)

  const streetFundedConsistencyPct = getAccountRules(50000, 'street').fundedConsistencyPct ?? 0

  const drawdownLabel = isStreet ? 'max drawdown' : 'trailing drawdown'
  const exampleDrawdown50k = getAccountRules(50000, accountStyle).maxDrawdown

  return (
    <div className="hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        {

 }
        <HomeNavV3 />

        <main className="rules-skin pt-28 sm:pt-32 pb-16 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto">
          { }
          <div className="text-center mb-8 sm:mb-10">
            <h1 className="text-3xl sm:text-5xl font-black mb-3 sm:mb-4 text-slate-900">Trading Rules</h1>
            <p className="text-base sm:text-lg text-slate-600">
              Simple, straightforward rules for evaluation and funded accounts
            </p>
          </div>

          {

 }
          <div className="flex justify-center mb-4">
            <div className="inline-flex bg-slate-100 rounded-xl p-1.5 gap-1">
              <button
                onClick={() => setTab('track')}
                className={`px-4 sm:px-8 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${
                  tab === 'track'
                    ? 'bg-white text-[#DC143C] shadow-md'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Gas
              </button>
              <button
                onClick={() => setTab('street')}
                className={`px-4 sm:px-8 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${
                  tab === 'street'
                    ? 'bg-white text-[#DC143C] shadow-md'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Electric
              </button>
              <button
                onClick={() => setTab('diesel')}
                className={`px-4 sm:px-8 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${
                  tab === 'diesel'
                    ? 'bg-white text-[#DC143C] shadow-md'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Diesel
              </button>
            </div>
          </div>

          {

 }
          {isDiesel ? (
            <div className="max-w-3xl mx-auto mb-4 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 text-center">
              <strong>Diesel is instant-funded — there is no evaluation.</strong> You start on a funded account from day one. Diesel uses a <strong>trailing (intraday) drawdown, the same drawdown style as Gas — not Electric&apos;s end-of-day drawdown</strong> — with Electric&apos;s funded guardrails on top ({streetFundedConsistencyPct}% payout consistency and a {tabMaeDenyPct}% single-trade limit).
            </div>
          ) : (
            <div className="max-w-3xl mx-auto mb-4 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 text-center">
              <strong>Gas &amp; Electric evaluations share the same targets — the drawdown style differs.</strong> Same profit targets, same contract limits, <strong>no daily loss limit and no consistency rule to pass</strong> on either. <strong>Gas evals trail intraday; Electric evals use an end-of-day trailing drawdown that moves up only at session close</strong> — the same drawdown style each account keeps once funded.
            </div>
          )}

          {
 }
          <div className="max-w-3xl mx-auto mb-10 sm:mb-12 bg-slate-50 border border-slate-200 rounded-xl p-5 text-sm text-slate-600 text-center">
            {isDiesel ? (
              <p>
                <strong className="text-slate-900">Diesel</strong> is our instant-funded plan — skip the evaluation and start funded immediately. It uses a <strong>trailing (intraday) drawdown</strong> — the same drawdown style as Gas, <strong>not</strong> end-of-day — with
                <strong> no daily loss limit</strong>, a <strong>{streetFundedConsistencyPct}% consistency</strong> requirement on payouts, and a
                <strong> {tabMaeDenyPct}% single-trade drawdown limit</strong>.
                Minimum trading/winning days and payout cadence are the same as Gas and Electric.
              </p>
            ) : isStreet ? (
              <p>
                <strong className="text-slate-900">Electric</strong> uses an <strong>end-of-day trailing drawdown</strong> — the floor trails your highest end-of-session balance, moving up only at session close, never intraday — on both the evaluation and the funded account, with
                <strong> no daily loss limit</strong>. Once funded it adds a <strong>{streetFundedConsistencyPct}% consistency</strong> requirement on payouts and a
                <strong> {tabMaeDenyPct}% single-trade drawdown limit</strong> — there is no consistency rule to pass on the evaluation.
                Profit targets, the 25-day evaluation window, minimum trading/winning days, and payout cadence are the same across both styles.
              </p>
            ) : (
              <p>
                <strong className="text-slate-900">Gas</strong>, once funded, uses a <strong>trailing drawdown</strong> with
                <strong> no daily loss limit</strong> and <strong>no consistency rule</strong>, and a <strong>{tabMaeDenyPct}% single-trade drawdown limit</strong> —
                the trailing drawdown is the only loss-limit rule on the account.
              </p>
            )}
          </div>

          {

 }
          {isStreet ? (
            <div className="max-w-3xl mx-auto mb-10 sm:mb-12 rounded-xl border-2 border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <strong>Exactly how the end-of-day drawdown works (both platforms).</strong> Your drawdown floor is set <strong>once per day, at session close</strong>: it equals your <strong>highest end-of-session closing balance</strong> minus your account&apos;s drawdown amount, and it never moves down. Intraday highs do <strong>not</strong> move it — only the balance you close the session with. Example on a 50K: you start with a floor of $48,000; during the day you run up to $52,500 but close the session at $51,500 — tomorrow&apos;s floor is <strong>$49,500</strong> ($51,500 − $2,000), not $50,500. The floor stays fixed for the whole trading day, but the <strong>breach check is live</strong>: if your account touches the floor at any moment (including with open positions), positions are liquidated and the account fails. The floor starts at your starting balance minus the drawdown and only ratchets up from there.
            </div>
          ) : (
            <div className="max-w-3xl mx-auto mb-10 sm:mb-12 rounded-xl border-2 border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <strong>Exactly how the trailing (intraday) drawdown works (both platforms).</strong> Your drawdown floor follows your highest <strong>live account equity</strong>, including the unrealized profit of open positions — on <strong>both DeepCharts and WealthCharts</strong>. The floor rises in real time as an open trade moves in your favor and never falls back, so giving back an open trade&apos;s profit can reach your floor and liquidate the position before that profit is ever booked. The floor starts at your starting balance minus the drawdown, only ratchets up from there, and the breach check is live: touching the floor at any moment fails the account. Manage open positions accordingly — do not let a winning trade round-trip back into your drawdown.
            </div>
          )}

          {
 }
          {isDiesel ? (
          <section className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">1</span>
                Instant Funding — No Evaluation
              </h2>

              <div className="space-y-6">
                <div>
                  <h3 className="font-semibold text-lg mb-4 text-slate-900">Account Parameters</h3>
                  <div className="overflow-x-auto table-scroll -mx-1 px-1">
                    <table className="w-full text-sm min-w-[640px]">
                      <thead>
                        <tr className="border-b-2 border-black/10">
                          <th className="py-3 text-left font-bold text-slate-800">Parameter</th>
                          {SIZE_COLUMNS.map(({ size, label }) => (
                            <th key={size} className="py-3 text-center font-bold text-slate-800">{label} Account</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/8">
                        <tr>
                          <td className="py-3 text-slate-700">Starting Balance</td>
                          {SIZE_COLUMNS.map(({ size }) => (
                            <td key={size} className="py-3 text-center font-mono font-semibold">{usd(size)}</td>
                          ))}
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Evaluation</td>
                          <td className="py-3 text-center font-mono font-semibold text-emerald-600" colSpan={SIZE_COLUMNS.length}>
                            None — funded from day one, no profit target to hit
                          </td>
                        </tr>
                        {

 }
                        <tr>
                          <td className="py-3 text-slate-700">Trailing Drawdown</td>
                          {SIZE_COLUMNS.map(({ size }) => {
                            const rules = getAccountRules(size, 'street')
                            const pct = ((rules.maxDrawdown / size) * 100)
                            return (
                              <td key={size} className="py-3 text-center font-mono font-semibold text-red-600">
                                {usd(rules.maxDrawdown)} ({pct.toFixed(1)}%)
                              </td>
                            )
                          })}
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Time Limit</td>
                          <td className="py-3 text-center font-mono font-semibold text-emerald-600" colSpan={SIZE_COLUMNS.length}>
                            None — Diesel accounts are not time-limited
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Overnight / Weekend Holding</td>
                          <td className="py-3 text-center font-mono font-semibold text-[#DC143C]" colSpan={SIZE_COLUMNS.length}>Not allowed — positions must be flat by session close</td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Pricing</td>
                          <td className="py-3 text-center font-mono font-semibold" colSpan={SIZE_COLUMNS.length}>
                            Diesel — Instant Funded (one-time): {usd(dollars(PRODUCTS.INSTANT_FUNDED_25K.priceMonthly))} (25K), {usd(dollars(PRODUCTS.INSTANT_FUNDED_50K.priceMonthly))} (50K), {usd(dollars(PRODUCTS.INSTANT_FUNDED_100K.priceMonthly))} (100K), {usd(dollars(PRODUCTS.INSTANT_FUNDED_150K.priceMonthly))} (150K)
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-6">
                  <h4 className="font-semibold mb-3 text-slate-900">House rules that apply from day one:</h4>
                  <ul className="space-y-2 text-slate-700">
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      Stay above your trailing drawdown floor at all times — it follows your live account equity, including open positions
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-[#DC143C] mt-1">•</span>
                      No overnight or weekend holds — positions must be flat by session close
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No daily loss limit — the trailing drawdown is the only loss-limit rule
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      {streetFundedConsistencyPct}% consistency on payouts — no single trading day over {streetFundedConsistencyPct}% of the cycle&apos;s net profit
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No gambling or reckless trading
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No bots, EAs, scripts, or automated trading
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No hedging between accounts
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      Place at least one trade every {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} consecutive days. Diesel accounts are funded from day one, so the funded window applies immediately — an account with no trade placed for {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} consecutive days is subject to forfeiture (logging in or loading a chart does not count as activity)
                    </li>
                  </ul>
                </div>

                <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 text-sm text-amber-900">
                  <strong>Diesel skips the 25-day evaluation clock entirely.</strong> There is no evaluation to pass and no deactivation window — your account is live from the moment it is provisioned. The full funded ruleset below applies from your first trade.
                </div>
              </div>
            </div>
          </section>
          ) : (
          <section className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">1</span>
                Evaluation Rules
              </h2>

              <div className="space-y-6">
                <div>
                  <h3 className="font-semibold text-lg mb-4 text-slate-900">Account Parameters</h3>
                  <div className="overflow-x-auto table-scroll -mx-1 px-1">
                    <table className="w-full text-sm min-w-[640px]">
                      <thead>
                        <tr className="border-b-2 border-black/10">
                          <th className="py-3 text-left font-bold text-slate-800">Parameter</th>
                          {SIZE_COLUMNS.map(({ size, label }) => (
                            <th key={size} className="py-3 text-center font-bold text-slate-800">{label} Account</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/8">
                        <tr>
                          <td className="py-3 text-slate-700">Starting Balance</td>
                          {SIZE_COLUMNS.map(({ size }) => (
                            <td key={size} className="py-3 text-center font-mono font-semibold">{usd(size)}</td>
                          ))}
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Profit Target</td>
                          {SIZE_COLUMNS.map(({ size }) => {
                            const product = STANDARD_PRODUCT_BY_SIZE[size]
                            const pct = ((product.profitTarget / product.accountSize) * 100)
                            return (
                              <td key={size} className="py-3 text-center font-mono font-semibold text-emerald-600">
                                {usd(product.profitTarget)} ({pct.toFixed(1)}%)
                              </td>
                            )
                          })}
                        </tr>
                        {

 }
                        <tr>
                          <td className="py-3 text-slate-700">{isStreet ? 'End-of-Day Trailing Drawdown' : 'Trailing Drawdown'} <span className="text-xs text-slate-400">(eval)</span></td>
                          {SIZE_COLUMNS.map(({ size }) => {

                            const rules = getAccountRules(size, 'track')
                            const pct = ((rules.maxDrawdown / size) * 100)
                            return (
                              <td key={size} className="py-3 text-center font-mono font-semibold text-red-600">
                                {usd(rules.maxDrawdown)} ({pct.toFixed(1)}%)
                              </td>
                            )
                          })}
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Contract Limit</td>
                          <td className="py-3 text-center font-mono font-semibold text-slate-700" colSpan={SIZE_COLUMNS.length}>
                            {getAccountRules(50000, 'track').evalContracts} mini contracts OR {getAccountRules(50000, 'track').evalContracts * 10} micro contracts per side (all sizes)
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Daily Loss Limit</td>
                          <td className="py-3 text-center font-mono font-semibold text-emerald-600" colSpan={SIZE_COLUMNS.length}>
                            None — no daily loss limit on either style, eval or funded
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Consistency Rule</td>
                          <td className="py-3 text-center font-mono font-semibold text-emerald-600" colSpan={SIZE_COLUMNS.length}>
                            {isStreet
                              ? `None to pass the eval · ${streetFundedConsistencyPct}% required on funded payouts`
                              : 'None — no consistency rule to pass or to keep funded'}
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Overnight / Weekend Holding</td>
                          <td className="py-3 text-center font-mono font-semibold text-[#DC143C]" colSpan={SIZE_COLUMNS.length}>Not allowed — positions must be flat by session close</td>
                        </tr>
                        <tr>
                          <td className="py-3 text-slate-700">Evaluation Period</td>
                          <td className="py-3 text-center font-mono font-semibold text-amber-600" colSpan={SIZE_COLUMNS.length}>25 days from purchase (or your last paid reset) — deactivates if not passed</td>
                        </tr>
                        {!isStreet && (
                          <tr>
                            <td className="py-3 text-slate-700">Pricing</td>
                            <td className="py-3 text-center font-mono font-semibold" colSpan={SIZE_COLUMNS.length}>
                              <div className="flex flex-col gap-1">
                                <div>Gas Standard (one-time): {usd(dollars(PRODUCTS.STANDARD_25K.priceMonthly))} (25K), {usd(dollars(PRODUCTS.STANDARD_50K.priceMonthly))} (50K), {usd(dollars(PRODUCTS.STANDARD_100K.priceMonthly))} (100K), {usd(dollars(PRODUCTS.STANDARD_150K.priceMonthly))} (150K)</div>
                                <div>Gas Activation (one-time): {usd(dollars(PRODUCTS.ACTIVATION_50K.priceMonthly))} (50K), {usd(dollars(PRODUCTS.ACTIVATION_100K.priceMonthly))} (100K), {usd(dollars(PRODUCTS.ACTIVATION_150K.priceMonthly))} (150K) + {usd(dollars(PRODUCTS.ACTIVATION_50K.activationFee))} activation fee — not offered on $25K</div>
                                <div className="text-slate-500 font-sans font-normal">To skip the evaluation and start funded, see the Diesel tab.</div>
                              </div>
                            </td>
                          </tr>
                        )}
                        {isStreet && (
                          <tr>
                            <td className="py-3 text-slate-700">Pricing</td>
                            <td className="py-3 text-center font-mono font-semibold" colSpan={SIZE_COLUMNS.length}>
                              <div className="flex flex-col gap-1">
                                <div>Electric (one-time): {usd(dollars(PRODUCTS.STREET_25K.priceMonthly))} (25K), {usd(dollars(PRODUCTS.STREET_50K.priceMonthly))} (50K), {usd(dollars(PRODUCTS.STREET_100K.priceMonthly))} (100K), {usd(dollars(PRODUCTS.STREET_150K.priceMonthly))} (150K)</div>
                                <div className="text-slate-500 font-sans font-normal">Evaluation-only — to skip the evaluation and start funded, see the Diesel tab.</div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-6">
                  <h4 className="font-semibold mb-3 text-slate-900">To Pass Evaluation:</h4>
                  <ul className="space-y-2 text-slate-700">
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      Hit profit target ({SIZE_COLUMNS.map(({ size }) => `${usd(STANDARD_PRODUCT_BY_SIZE[size].profitTarget)} for ${(size / 1000)}K`).join(', ')})
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      Stay above your drawdown floor at all times <span className="text-xs text-slate-400">(trailing intraday on Gas, end-of-day on Electric)</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-[#DC143C] mt-1">•</span>
                      No overnight or weekend holds — positions must be flat by session close
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No daily loss limit{isStreet ? ' on either style — the only loss-limit rule is the drawdown (trailing on Gas, end-of-day on Electric — eval and funded)' : ' during the evaluation — only the trailing drawdown applies'}
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      {isStreet
                        ? `No consistency rule to pass the eval — ${streetFundedConsistencyPct}% consistency required once funded`
                        : 'No consistency rule — neither to pass the eval nor on funded payouts'}
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No gambling or reckless trading
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No bots, EAs, scripts, or automated trading
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      No hedging between accounts
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-600 mt-1">✓</span>
                      Place at least one trade every {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_EVAL} consecutive days during the evaluation — once the account is funded the window tightens to {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} consecutive days. An account with no trade placed inside its window is subject to forfeiture (logging in or loading a chart does not count as activity)
                    </li>
                  </ul>
                </div>

                <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 text-sm text-amber-900">
                  <strong>25-day evaluation period.</strong> Every evaluation account deactivates 25 days after purchase if it has not been passed. A paid reset restarts the clock — a fresh 25 days from the reset. Pass and get funded within those 25 days and the clock stops — funded accounts have no time limit. Diesel (instant-funded) accounts skip the evaluation and are not time-limited — see the Diesel tab.
                </div>
              </div>
            </div>
          </section>
          )}

          {

 }
          <section className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-2 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">★</span>
                Funded Account Rules — {styleName}
              </h2>
              <p className="text-sm text-slate-600 mb-6">
                {isDiesel ? (
                  <>Diesel accounts are <strong>funded from day one</strong> — these rules apply from your first trade. Diesel keeps the <strong>trailing (intraday) drawdown</strong> and adds Electric&apos;s funded guardrails ({streetFundedConsistencyPct}% payout consistency, {tabMaeDenyPct}% single-trade limit, Electric contract limits).</>
                ) : (
                  <>These rules apply <strong>once your account is funded</strong> — each style keeps the drawdown it ran in the evaluation, and the funded ruleset adds its own guardrails.</>
                )}
              </p>

              <div className="overflow-x-auto table-scroll -mx-1 px-1">
                <table className="w-full text-sm min-w-[640px]">
                  <thead>
                    <tr className="border-b-2 border-black/10">
                      <th className="py-3 text-left font-bold text-slate-800">Funded Rule</th>
                      {SIZE_COLUMNS.map(({ size, label }) => (
                        <th key={size} className="py-3 text-center font-bold text-slate-800">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/8">
                    <tr>
                      <td className="py-3 text-slate-700">{isStreet ? 'End-of-Day Trailing Drawdown' : 'Trailing Drawdown'}</td>
                      {SIZE_COLUMNS.map(({ size }) => {
                        const rules = getAccountRules(size, accountStyle)
                        return (
                          <td key={size} className="py-3 text-center font-mono font-semibold text-red-600">{usd(rules.maxDrawdown)}</td>
                        )
                      })}
                    </tr>
                    <tr>
                      <td className="py-3 text-slate-700">Daily Loss Limit</td>
                      <td className="py-3 text-center font-mono font-semibold text-emerald-600" colSpan={SIZE_COLUMNS.length}>None</td>
                    </tr>
                    <tr>
                      <td className="py-3 text-slate-700">Payout Consistency</td>
                      <td className="py-3 text-center font-mono font-semibold" colSpan={SIZE_COLUMNS.length}>
                        {isStreet || isDiesel ? (
                          <span className="text-red-600">{streetFundedConsistencyPct}% — no single trading day may exceed {streetFundedConsistencyPct}% of cycle profit</span>
                        ) : (
                          <span className="text-emerald-600">None</span>
                        )}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 text-slate-700">Single-Trade Drawdown (MAE) Limit</td>
                      <td className="py-3 text-center font-mono font-semibold text-red-600" colSpan={SIZE_COLUMNS.length}>
                        {tabMaeDenyPct}% of drawdown — a single trade losing this much before it closes denies the payout
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 text-slate-700">Contract Limit</td>
                      {SIZE_COLUMNS.map(({ size }) => {
                        const rules = getAccountRules(size, accountStyle)
                        return (
                          <td key={size} className="py-3 text-center font-mono font-semibold text-slate-700">{rules.fundedContracts}m / {rules.fundedContracts * 10}µ</td>
                        )
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="mt-6 rounded-lg border-2 border-red-200 bg-red-50 p-4 text-sm text-red-700">
                {isDiesel ? (
                  <p>
                    <strong>Diesel funded breach states (red flags):</strong> hitting the trailing drawdown floor fails the account; a payout is <strong>denied</strong> if any single trade&apos;s MAE reaches {tabMaeDenyPct}% of drawdown, or if your largest single trading day exceeds {streetFundedConsistencyPct}% of the cycle&apos;s net profit (consistency). There is no daily loss limit.
                  </p>
                ) : isStreet ? (
                  <p>
                    <strong>Electric funded breach states (red flags):</strong> hitting the end-of-day drawdown floor fails the account; a payout is <strong>denied</strong> if any single trade&apos;s MAE reaches {tabMaeDenyPct}% of drawdown, or if your largest single trading day exceeds {streetFundedConsistencyPct}% of the cycle&apos;s net profit (consistency). There is no daily loss limit.
                  </p>
                ) : (
                  <p>
                    <strong>Gas funded breach states (red flags):</strong> hitting the trailing drawdown floor fails the account; a payout is <strong>denied</strong> if any single trade&apos;s MAE reaches {tabMaeDenyPct}% of drawdown. There is no daily loss limit and no consistency rule.
                  </p>
                )}
              </div>
            </div>
          </section>

          { }
          <section className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">2</span>
                Payout Rules
              </h2>

              {

 }
              <div className="bg-emerald-50 border-2 border-emerald-200 rounded-lg p-6 mb-6">
                <div className="grid sm:grid-cols-2 gap-6">
                  <div>
                    <div className="text-slate-600 text-sm mb-1">Minimum Trading Days</div>
                    <div className="font-mono text-3xl font-black text-emerald-600">8 Days</div>
                  </div>
                  <div>
                    <div className="text-slate-600 text-sm mb-1">Required Winning Days</div>
                    <div className="font-mono text-3xl font-black text-emerald-600">6 Winning Days</div>
                  </div>
                  <div>
                    <div className="text-slate-600 text-sm mb-1">Min Profit Per Winning Day</div>
                    <div className="font-mono text-3xl font-black text-emerald-600">$130</div>
                  </div>
                  <div>
                    <div className="text-slate-600 text-sm mb-1">Profit Split</div>
                    <div className="font-mono text-3xl font-black text-emerald-600">90/10</div>
                    <div className="text-slate-500 text-xs mt-1">Accounts funded before Jun 7, 2026: 80/20</div>
                  </div>
                </div>
              </div>

              {

 }
              <div className="bg-amber-50 border-2 border-amber-200 rounded-lg p-6 mb-6">
                <div className="flex items-start gap-3">
                  <span className="text-2xl">🕒</span>
                  <div className="flex-1">
                    <h4 className="font-bold text-amber-900 mb-2">How we count a &ldquo;trading day&rdquo;</h4>
                    <p className="text-sm text-amber-900 leading-relaxed mb-3">
                      A trading day and a winning day are counted by <strong>CME futures session</strong>, not by calendar date. CME equity-index sessions run:
                    </p>
                    <div className="bg-white border border-amber-300 rounded-md px-4 py-3 mb-3 font-mono text-sm text-slate-800">
                      <strong>6:00 PM ET</strong> (prior day) <span className="text-amber-700">→</span> <strong>5:00 PM ET</strong> (next day)
                      <span className="text-slate-500"> · 5:00 PM ET → 6:00 PM ET daily maintenance break</span>
                    </div>
                    <p className="text-sm text-amber-900 leading-relaxed mb-2">
                      So the <strong>Tuesday session</strong> = 6pm ET Monday through 5pm ET Tuesday. A trade you place at 9pm ET Monday is in the Tuesday session, not the Monday session.
                    </p>
                    <ul className="text-sm text-amber-900 space-y-1.5 mt-3 ml-2">
                      <li>• <strong>Trading day</strong> = a CME session where you placed at least one closed trade.</li>
                      <li>• <strong>Winning day</strong> = a CME session where your net P&amp;L closed at <strong>$130 or more</strong>.</li>
                      <li>• Counts update <strong>after the session closes</strong> (5pm ET). A profitable trade taken mid-session won&apos;t bank a winning day until the session ends.</li>
                      <li>• Sunday 6pm ET opens the Monday session. Friday 5pm ET closes the week.</li>
                    </ul>
                  </div>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-6">
                <h4 className="font-semibold mb-3 text-slate-900">Additional Requirements:</h4>
                <ul className="space-y-2 text-slate-700 text-sm">
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    <span><strong>Minimum payout request: $500 per cycle</strong></span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    <span><strong>Maximum payout request (per cycle, by account size)</strong>: <strong>$1,000 (25K) / $1,500 (50K) / $2,000 (100K) / $2,500 (150K)</strong> gross — $900 / $1,350 / $1,800 / $2,250 net at the 90% split for accounts whose evaluation was purchased on or after June 7, 2026 at 6:00 PM Pacific; $800 / $1,200 / $1,600 / $2,000 net at the legacy 80% split for accounts from evaluations purchased before that time</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    Profit split applied to the requested amount: <strong>90% trader / 10% {BRAND.name}</strong>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    You can request up to <strong>50% of your accumulated profit</strong> each cycle — no minimum buffer required to remain in the account (subject to the $500 floor and the per-account cap above)
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    <span>Post-failure reset window: a failed account may purchase a reset within the published reset window</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    <span><strong>Processing time:</strong> approved payouts are processed in up to <strong>{PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS} business days</strong> after approval, subject to completed KYC, AML screening, and rule-compliance review. This is a maximum window, not a guarantee of a specific pay date; most approved payouts are processed sooner</span>
                  </li>
                  {isStreet ? (
                    <>
                      <li className="flex items-start gap-2">
                        <span className="text-[#DC143C]">•</span>
                        End-of-day trailing drawdown: {SIZE_COLUMNS.map(({ size }) => `${usd(getAccountRules(size, 'street').maxDrawdown)} (${(size / 1000)}K)`).join(', ')} — floor moves up only at session close; the only loss-limit rule, no daily loss limit
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="text-[#DC143C]">•</span>
                        No consistency rule to pass the eval — <strong>{streetFundedConsistencyPct}% consistency required on funded payouts</strong>
                      </li>
                    </>
                  ) : isDiesel ? (
                    <>
                      <li className="flex items-start gap-2">
                        <span className="text-[#DC143C]">•</span>
                        Trailing drawdown: {SIZE_COLUMNS.map(({ size }) => `${usd(getAccountRules(size, 'street').maxDrawdown)} (${(size / 1000)}K)`).join(', ')} — floor follows your live account equity, including open positions; the only loss-limit rule, no daily loss limit
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="text-[#DC143C]">•</span>
                        <strong>{streetFundedConsistencyPct}% consistency required on payouts</strong> — no single trading day over {streetFundedConsistencyPct}% of cycle profit
                      </li>
                    </>
                  ) : (
                    <li className="flex items-start gap-2">
                      <span className="text-[#DC143C]">•</span>
                      Trailing drawdown: {SIZE_COLUMNS.map(({ size }) => `${usd(getAccountRules(size, 'track').maxDrawdown)} (${(size / 1000)}K)`).join(', ')} — only loss-limit rule on the account, with no consistency requirement
                    </li>
                  )}
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    No overnight or weekend holds — positions must be flat by session close
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    <span><strong>Account inactivity:</strong> you must place at least one trade every {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_EVAL} consecutive days on an evaluation account, and every {PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} consecutive days once the account is funded. Activity means a placed trade. Logging in or loading a chart does not count. An account with no trade placed inside its window is subject to forfeiture (closed and access removed) at {BRAND.name}&apos;s discretion</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[#DC143C]">•</span>
                    Payout methods: <strong>ACH (US bank)</strong>, <strong>domestic wire (US bank)</strong>, or <strong>Wise (international)</strong>.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          { }
          <section className="mb-12">
            <div className="card">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">+</span>
                Powerups (Optional Add-Ons)
              </h2>
              <p className="text-slate-600 mb-4">Powerups are optional, paid add-ons you can activate on an individual account. They are never required to trade, pass, or get paid.</p>
              <ul className="space-y-2 text-slate-700 text-sm">
                <li className="flex items-start gap-2"><span className="text-[#DC143C]">•</span> <span>Activated <strong>per account</strong> — a Powerup only affects the account you buy it on.</span></li>
                <li className="flex items-start gap-2"><span className="text-[#DC143C]">•</span> <span>Available on active <strong>evaluation and funded</strong> accounts. <strong>Diesel (instant-funded) accounts are not eligible.</strong></span></li>
                <li className="flex items-start gap-2"><span className="text-[#DC143C]">•</span> <span>Conduct waivers are <strong>single-use</strong> — each one stands down <strong>one specific payout-conduct rule</strong> on your <strong>next payout</strong>, then is spent (buy again to cover another payout). They do <strong>not</strong> waive drawdown, profit target, or trading-day requirements, and <strong>never excuse fraud or market manipulation</strong>.</span></li>
                <li className="flex items-start gap-2"><span className="text-[#DC143C]">•</span> <span>Balance Boost and Profit Bonus add real funds to your balance (coming soon).</span></li>
                <li className="flex items-start gap-2"><span className="text-[#DC143C]">•</span> <span>Powerups are <strong>non-refundable once activated</strong>. Full terms in the <Link href="/legal/trader-agreement" className="text-[#DC143C] hover:underline">Trader Agreement</Link>.</span></li>
              </ul>
            </div>
          </section>

          { }
          <section className="mb-12">
            <div className="card border-red-500/30">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">3</span>
                Prohibited Activities
              </h2>

              <div className="space-y-4">
                { }
                <div className="p-5 bg-red-500/10 rounded-lg">
                  <h4 className="font-bold text-red-600 mb-3 text-lg">❌ No automated trading (bots, EAs, scripts)</h4>
                  <p className="text-slate-700 text-sm mb-3">
                    Manual trading only. The following are all banned, <strong>regardless of profitability</strong>:
                  </p>
                  <ul className="text-sm text-slate-700 space-y-1.5 mb-4">
                    <li>• Trading bots, EAs, or any automated decision software</li>
                    <li>• Scripts that send orders programmatically (Python, NinjaScript, MQL, custom DOM scripts, etc.)</li>
                    <li>• Latency / arbitrage / order-flow scripts</li>
                    <li>• Signal services where a bot &mdash; not you &mdash; places the order on your account</li>
                    <li>• Auto-execution copy-trading software where execution is hands-off</li>
                  </ul>
                  <p className="text-slate-700 text-sm font-semibold mb-1">What IS allowed:</p>
                  <ul className="text-sm text-slate-700 space-y-1.5 mb-4">
                    <li>• Hotkeys and bracket orders configured in your trading platform</li>
                    <li>• Pre-set stop-loss / take-profit levels</li>
                    <li>• Manual mirroring of trades you place by hand on another {BRAND.name} account (Volumetrica copy trading, TradeSyncer)</li>
                  </ul>
                  <p className="text-slate-700 text-sm">
                    <strong>How we catch it:</strong> trades closed within 1 second of opening with significant profit are an unmistakable bot signature (see Rule 6 below).
                    But we don&apos;t need that detection to trigger to act &mdash; if we identify bot usage by ANY means (Discord chat, support tickets, trader admissions, order-flow telemetry),
                    the account is closed immediately, no payout.
                  </p>
                </div>

                { }
                <div className="p-5 bg-red-500/5 rounded-lg border border-red-500/20">
                  <h4 className="font-bold text-red-600 mb-2 text-lg">❌ Trading conduct rules</h4>
                  <p className="text-slate-700 text-sm mb-4">
                    The AI compliance evaluator runs deterministic math on your trade history at every payout. Below is exactly what it looks at.
                    Designed to identify high-risk behavior such as excessive position sizing or rule circumvention, while not penalizing legitimate strategies.
                  </p>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">1. Excessive single-trade risk</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      A single trade whose worst unrealized drawdown ate a large chunk of your {drawdownLabel} limit.
                      Measured by Maximum Adverse Excursion (MAE) &mdash; the deepest the trade went against you before it closed &mdash; as a % of your {drawdownLabel}.
                      The deny line is <strong>per style</strong>: <strong>30%</strong> on Gas, <strong>50%</strong> on Electric and Diesel. You&apos;re viewing the <strong>{styleName}</strong> threshold.
                      This is the line for accounts opened today. Your own account&apos;s line is shown on your dashboard and in your signed account agreement.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>3 or more</strong> such trades in one cycle</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">⚫ Account terminated</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">MAE &ge; <strong>{tabMaeDenyPct}%</strong> of {drawdownLabel}</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3">MAE &lt; <strong>{tabMaeDenyPct}%</strong> of {drawdownLabel}</td>
                          <td className="py-1.5 text-emerald-600 font-semibold whitespace-nowrap">✅ No flag</td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="text-xs text-slate-500 italic mt-1.5">
                      Example ({styleName}): 50K account &rarr; {usd(exampleDrawdown50k)} {drawdownLabel}. A trade that went {usd(Math.round(exampleDrawdown50k * (tabMaeDenyPct - 10) / 100))} against you ({tabMaeDenyPct - 10}%) before turning around &rarr; no flag.
                      A trade that went {usd(Math.round(exampleDrawdown50k * tabMaeDenyPct / 100))} ({tabMaeDenyPct}%) &rarr; denied.
                    </p>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">2. Doubling down after a loss</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Increasing your contract size after a losing trade on the same day, with no break to reassess.
                      We count &ldquo;hard doublings&rdquo; &mdash; the size on the next trade is at least 2&times; the previous loser&apos;s size, within 60 minutes, same session.
                      Three details decide whether a sequence counts: the comparison is against the <strong>most recent losing trade in that session</strong> (a winning trade in between does <strong>not</strong> reset the anchor),
                      size is compared by <strong>notional exposure</strong>, not contract count (so 1 NQ &rarr; 20 MNQ is a doubling), and a genuine switch to a <strong>different contract root</strong> is exempt.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>5+</strong> hard doublings in the cycle</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">⚫ Account terminated</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">Any doubling — or <strong>3+</strong> post-loss size-ups that are not full doublings — <strong>plus</strong> a single trade at or over your account&apos;s {tabMaeDenyPct}% MAE limit (Rule 1)</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">⚫ Account terminated</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>2&ndash;4</strong> doublings in the cycle</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">🟡 Recorded warning</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>1</strong> doubling</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">🟡 Recorded warning</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3"><strong>3+</strong> size-ups after a loss that are not full doublings</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">🟡 Recorded warning</td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="text-xs text-slate-600 mt-1.5">
                      <strong>A warning is not &ldquo;no action.&rdquo;</strong> Any second warning-level flag of <em>any</em> kind on the same cycle denies that payout together with this one,
                      and the warning goes on your trader record &mdash; repeating a warned pattern on a later cycle denies that cycle too.
                    </p>
                    <p className="text-xs text-slate-500 italic mt-1.5">
                      We recognize some traders use legitimate scale-in strategies. First offense is a heads-up.
                      A repeat with an open warning is intentional behavior and gets the auto-deny.
                      Conduct warnings are recorded against you as the trader, not a single account &mdash; an open warning applies across all of your funded accounts, and repeating the warned conduct on any of them triggers the auto-deny.
                    </p>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">3. Event pre-positioning</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Putting on large positions in the seconds before/after a scheduled news release.
                      Measured by: trades opened within &plusmn;5 seconds of a major release window, held <strong>less than 5 seconds</strong>, with &ge; 3 full contracts (or 30 micros).
                    </p>
                    <p className="text-xs text-slate-600 mb-2">
                      <strong>Events we watch:</strong> FOMC rate decisions, CPI, PPI, NFP, jobless claims, PCE, GDP, ISM, JOLTS, Treasury auctions, and the standard US 8:30 / 9:00 / 9:30 / 10:00 ET release windows.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>4+</strong> instances in the cycle</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied / terminate</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3"><strong>1&ndash;3</strong> instances</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">⚠️ Review (denies if combined with another flag)</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">4. Over-trading / tilt</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      A single day where you traded WAY more than your own normal pattern <strong>and</strong> that day went badly &mdash; the classic revenge-trading signature.
                      Measured by: the day&apos;s position count is <strong>strictly more than {OVER_TRADING_MULTIPLIER}&times;</strong> the median of your <strong>other</strong> trading days in the cycle
                      (a leave-one-out baseline &mdash; the day being judged is excluded from its own median, so one blow-up day on a short cycle cannot hide inside it),
                      <strong>and</strong> that same day meets <em>either</em> of two conditions: the day netted <strong>$100 or less</strong>, <em>or</em> it contained <strong>{OVER_TRADING_CONSECUTIVE_LOSS_FLOOR}+ consecutive losing trades</strong>.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">Volume signal <strong>and</strong> either bad-day condition on the same day</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">🟡 Recorded warning</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3">Volume alone, or a bad day at normal volume</td>
                          <td className="py-1.5 text-emerald-600 font-semibold whitespace-nowrap">✅ No flag</td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="text-xs text-slate-600 mt-1.5">
                      Over-trading on its own does <strong>not</strong> deny a payout &mdash; it is recorded as a warning. It denies in combination:
                      a second warning-level flag of any kind on the same cycle denies both, and repeating a warned pattern on a later cycle denies that cycle.
                    </p>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">5. Profit concentration</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Your entire cycle&apos;s profit comes from one or two trades; the rest is roughly break-even or losing.
                      Measured as: top 1 trade as a % of your gross cycle winnings (the sum of your winning trades, so the ratio is always between 0% and 100%); top 2 trades combined.
                      This is a standalone denial: if one trade carries 75% or more of your gross cycle winnings (or your top two combined carry 90% or more),
                      the payout is denied on its own, with no other flag required.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">Single trade &ge; <strong>75%</strong> of gross cycle winnings</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">Top 2 trades combined &ge; <strong>90%</strong> of gross cycle winnings</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3">Profit distributed across many trades</td>
                          <td className="py-1.5 text-emerald-600 font-semibold whitespace-nowrap">✅ No flag</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">6. Bot-like execution</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Trades opened and closed within a second with significant profit. Indicates an automated script &mdash; see &ldquo;No automated trading&rdquo; above.
                      Measured by: trades with hold duration &le; 1 second AND net P&amp;L &ge; $200.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>5+</strong> instances in the cycle</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied / terminate</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3"><strong>1&ndash;4</strong> instances</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">⚠️ Review (denies if combined with another flag)</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  { }
                  <div className="mb-5">
                    <h5 className="font-semibold text-slate-900 mb-1">7. Cross-account hedging</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Holding a position while an <strong>opposite</strong> position in the same or related instrument was open on another of your {BRAND.name} accounts
                      (micros count toward their full-size contract &mdash; e.g. MES&harr;ES, MNQ&harr;NQ).
                      At every payout, your trade history is screened against <strong>all</strong> of your other {BRAND.name} accounts for overlapping opposite positions.
                      Copying your own trades in the <strong>same</strong> direction across your accounts is allowed and is not flagged by this rule.
                    </p>
                    <table className="w-full text-xs text-slate-700 border-collapse">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">Any opposite overlap held <strong>&ge; 60 seconds</strong>, or <strong>2&ndash;4</strong> overlapping positions</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3"><strong>5+</strong> overlapping positions, or <strong>30+ minutes</strong> total opposite overlap</td>
                          <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied / terminate</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <td className="py-1.5 pr-3">A single brief overlap (under 60 seconds)</td>
                          <td className="py-1.5 text-amber-600 font-semibold whitespace-nowrap">🟡 Approved + warning (a repeat is denied)</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 pr-3">Same-direction copying between your own accounts</td>
                          <td className="py-1.5 text-emerald-600 font-semibold whitespace-nowrap">✅ No flag</td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="text-xs text-slate-500 italic mt-1.5">
                      Overlaps under 10 seconds are ignored (timestamp tolerance across platforms). This rule cannot be waived by any power-up.
                      Hedging with accounts held by other traders is covered separately under account-integrity checks and the permanent-ban policy below.
                    </p>
                  </div>

                  {
 }
                  {(isStreet || isDiesel) && (
                    <div className="mb-5 rounded-lg border-2 border-red-200 bg-red-50 p-4">
                      <h5 className="font-semibold text-slate-900 mb-1">8. Electric consistency (Electric &amp; Diesel funded only)</h5>
                      <p className="text-xs text-slate-600 mb-2">
                        On Electric and Diesel funded accounts, no single trading day may carry too much of the cycle. We flag when your <strong>largest single winning day&apos;s net profit exceeds {streetFundedConsistencyPct}% of the cycle&apos;s total net profit</strong>. Gas accounts and all evaluations are exempt.
                      </p>
                      <table className="w-full text-xs text-slate-700 border-collapse">
                        <tbody>
                          <tr className="border-b border-slate-200">
                            <td className="py-1.5 pr-3">Largest winning day &gt; <strong>{streetFundedConsistencyPct}%</strong> of cycle net profit</td>
                            <td className="py-1.5 text-red-600 font-semibold whitespace-nowrap">🔴 Denied</td>
                          </tr>
                          <tr>
                            <td className="py-1.5 pr-3">Largest winning day &le; <strong>{streetFundedConsistencyPct}%</strong> of cycle net profit</td>
                            <td className="py-1.5 text-emerald-600 font-semibold whitespace-nowrap">✅ No flag</td>
                          </tr>
                        </tbody>
                      </table>
                      <p className="text-xs text-slate-500 italic mt-1.5">
                        A consistency breach (a single winning day over {streetFundedConsistencyPct}% of the cycle's profit) is an automatic payout denial — rebalance over more days and request again. This rule is non-retroactive: it applies to payout cycles that fall entirely on or after the rule&apos;s effective date for your account; profit earned under prior terms is never retro-denied.
                      </p>
                    </div>
                  )}

                  { }
                  <div className="mt-6 pt-4 border-t border-slate-200">
                    <h5 className="font-semibold text-slate-900 mb-2">How decisions are made</h5>
                    <p className="text-xs text-slate-600 mb-2">
                      Payout compliance decisions are automatic. The evaluator applies the published rules above and produces an approval or denial only when the decision-critical evidence is conclusive. Compliance approval and payment execution are separate stages: approval clears the request for processing; it does not mean the transfer has already been sent.
                    </p>
                    <ul className="text-xs text-slate-700 space-y-1.5">
                      <li><span className="text-emerald-600 font-semibold">✅ APPROVE</span> &mdash; all enforceable decision-critical checks clear, OR you have a single warning-level flag (such as one doubling-down flag) and nothing else. The compliance approval is recorded and the payout moves to payment processing under the selected payout method and its current security and operational controls. The warning is logged to your trader record &mdash; it applies across ALL of your funded accounts, not just this one.</li>
                      <li><span className="text-red-600 font-semibold">🔴 DENY</span> &mdash; any deny-level flag fires (this includes profit concentration: a single trade at 75%+ of gross cycle winnings, or the top two combined at 90%+, denies on its own), OR any two warning-level flags fire together, OR a doubling-down warning repeats after a prior warning on file (warnings are tracked per trader across ALL of your funded accounts, so a prior warning on any account counts here). Payout is rejected with the reason emailed to you; your account stays open and you can request again next cycle.</li>
                      <li><span className="text-slate-600 font-semibold">⏳ AUTOMATED VERIFICATION</span> &mdash; when decision-critical provider or internal evidence is not yet complete, the request remains pending and the system retries automatically. This is not an approval, denial, rule-violation finding, or manual-review queue. Missing evidence cannot by itself deny you; the evaluator issues a final decision when the evidence contract resolves.</li>
                    </ul>
                  </div>

                  { }
                  <div className="mt-5 pt-4 border-t border-slate-200">
                    <h5 className="font-semibold text-slate-900 mb-2">What we DON&apos;T flag</h5>
                    <ul className="text-xs text-slate-700 space-y-1">
                      <li>• Number of trades per day &mdash; only flagged in combination with consecutive losses (Rule 4).</li>
                      <li>• Single trade size &mdash; only flagged via MAE, not by contract count alone.</li>
                      <li>• Use of stop losses &mdash; your discretion; not a compliance signal.</li>
                    </ul>
                  </div>

                  <p className="text-[10px] text-slate-400 italic mt-5">
                    Last updated: 2026-08-01. Payout requests are evaluated automatically against the published rules above, and the reason for a denial is emailed to you. A retryable evidence gap keeps the request pending for automatic recovery and is never a manual sign-off request or a denial by itself. Approval clears compliance; transfer processing occurs separately through the selected payment rail. If you believe a decision was made in error, contact support. Thresholds reflect current production calibration; we adjust these as we see real-trader data, never to retroactively penalize traders who already met the prior bar.
                  </p>
                </div>

                <div className="p-5 bg-red-500/10 rounded-lg">
                  <h4 className="font-bold text-red-600 mb-3 text-lg">❌ No Hedging</h4>
                  <p className="text-slate-700 text-sm">
                    Hedging between multiple {BRAND.name} accounts is strictly prohibited. Trading opposite positions
                    across your accounts or coordinating with other traders will result in permanent ban.
                  </p>
                </div>

                <div className="p-5 bg-amber-500/10 rounded-lg">
                  <h4 className="font-bold text-amber-700 mb-3 text-lg">⚠️ Copying a Professional Trader Requires Notification</h4>
                  <p className="text-slate-700 text-sm mb-3">
                    If you copy, mirror, or follow a <strong>professional trader&apos;s</strong> positions — whether manually, via signal services,
                    trade rooms, or any copy trading software connected to an external source — you must notify {BRAND.name} in advance.
                    We don&apos;t prohibit it outright, but we need to know about it. Failure to disclose may result in payout denial or account termination.
                  </p>
                  <p className="text-slate-700 text-sm">
                    <strong>Note:</strong> Copying trades between your <em>own</em> {BRAND.name} accounts (e.g. via Volumetrica or TradeSyncer) is always allowed and does not require notification.
                  </p>
                </div>

                <div className="p-5 bg-red-500/10 rounded-lg">
                  <h4 className="font-bold text-red-600 mb-3 text-lg">❌ Other Violations</h4>
                  <ul className="text-sm text-slate-700 space-y-1.5">
                    <li>• Account sharing or allowing others to trade your account</li>
                    <li>• Using exploits or manipulating the platform</li>
                    <li>• Providing false information during registration or KYC</li>
                  </ul>
                </div>
              </div>
            </div>
          </section>

          { }
          <section className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl border-2 border-blue-500/20">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">4</span>
                Trading Platform
              </h2>

              <div className="bg-blue-50 border-2 border-blue-200 rounded-lg p-6 mb-6">
                <div className="flex items-start gap-4">
                  <div className="text-4xl">📊</div>
                  <div>
                    <h3 className="font-bold text-xl text-blue-900 mb-2">DeepCharts by dxFeed</h3>
                    <p className="text-slate-700 mb-3">
                      Every {BRAND.name} account includes <strong>DeepCharts</strong>; WealthCharts is available as an optional alternative. DeepCharts is powered by <strong>dxFeed</strong> —
                      a professional-grade data provider <strong>licensed by the CME</strong>.
                    </p>
                    <div className="flex items-center gap-2 text-sm text-emerald-700 font-semibold">
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                      CME Licensed Data Provider
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-blue-50 border-2 border-blue-200 rounded-lg p-6 mb-6">
                <div className="flex items-start gap-4">
                  <div className="text-4xl">📈</div>
                  <div>
                    <h3 className="font-bold text-xl text-blue-900 mb-2">WealthCharts (optional)</h3>
                    <p className="text-slate-700 mb-3">
                      <strong>WealthCharts</strong> is a professional charting and execution platform available on request. Same CME-licensed dxFeed data, the same drawdown ceilings, and the same drawdown measurement as DeepCharts — see the drawdown note above.
                    </p>
                    <div className="flex items-center gap-2 text-sm text-emerald-700 font-semibold">
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                      CME Licensed Data Provider
                    </div>
                  </div>
                </div>
              </div>

              {

 }
              {TRADESEA_VISIBLE && (
                <div
                  ref={tradeseaPlatformRef}
                  className="bg-amber-50 border-2 border-amber-200 rounded-lg p-6 mb-6"
                >
                  <div className="flex items-start gap-4">
                    <div className="text-4xl">🌊</div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        <h3 className="font-bold text-xl text-amber-900">Tradesea</h3>
                        <span className="rounded-full bg-amber-200 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-900">
                          Coming Soon
                        </span>
                      </div>
                      <p className="text-slate-700 mb-3">
                        <strong>Tradesea</strong> is our planned Rithmic-backed account experience in the
                        Tradesea web app. It is planned around {BRAND.name}&apos;s published evaluation rules
                        and 90/10 split; final product terms will be published before purchasing opens.{' '}
                        {tradeseaPremiumNote()}
                      </p>
                      <div className="flex flex-wrap items-center gap-3 text-sm text-amber-700 font-semibold">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                        Not yet available for purchase
                        <Link
                          href={TRADESEA_WAITLIST_HREF}
                          onClick={() => trackTradeseaComingSoonClick('rules', {
                            placement: 'info_link',
                          })}
                          className="rounded underline underline-offset-2 hover:text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        >
                          Notify Me
                        </Link>
                      </div>
                    </div>
                  </div>
                </div>
              )}

            </div>
          </section>

          { }
          <section id="faq" className="mb-12">
            <div className="glass-strong p-4 sm:p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-8 text-center">Frequently Asked Questions</h2>

              <div className="space-y-4">
                {RULES_FAQ.map((faq, idx) => (
                  <div key={idx} className="border border-black/10 rounded-lg overflow-hidden">
                    <button
                      onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                      className="w-full text-left p-4 bg-white/50 hover:bg-white/80 transition-colors flex items-center justify-between"
                    >
                      <span className="font-semibold text-slate-900">{faq.q}</span>
                      <svg
                        className={`w-5 h-5 text-[#DC143C] transition-transform ${openFaq === idx ? 'rotate-180' : ''}`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    {openFaq === idx && (
                      <div className="p-4 bg-slate-50 border-t border-black/10">
                        <p className="text-slate-700">{faq.a}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </section>

          { }
          <section>
            <div className="card bg-gradient-to-br from-primary/10 to-primary/5 border-primary/30">
              <h3 className="text-xl font-bold mb-4 text-[#DC143C]">⚠️ Agreement</h3>
              <p className="text-slate-700 mb-4">
                By creating an account or trading with {BRAND.name}, you acknowledge that:
              </p>
              <ul className="space-y-2 text-slate-700 text-sm">
                <li className="flex items-start gap-2">
                  <span className="text-[#DC143C]">✓</span>
                  You have read and understood all rules on this page
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-[#DC143C]">✓</span>
                  You agree to trade skillfully without gambling or reckless behavior
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-[#DC143C]">✓</span>
                  You will not hedge between accounts or engage in prohibited activities
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-[#DC143C]">✓</span>
                  {BRAND.name} has sole discretion to deny payouts or terminate accounts for rule violations
                </li>
              </ul>
            </div>
          </section>

        </div>
      </main>

        <FooterV3 />
      </div>
    </div>
  )
}
