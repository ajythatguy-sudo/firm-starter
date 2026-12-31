import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export const dynamic = 'force-static'

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Terms of Service</h1>
        <p className="text-gray-600 mb-8">Last Updated: August 4, 2026</p>

        <div className="prose prose-slate max-w-none space-y-8">
          <section>
            <h2 className="text-2xl font-semibold mb-4">1. Agreement to Terms</h2>
            <p>
              By accessing and using {BRAND.name} ("{BRAND.name}," "we," "us," or "our"), you accept and agree to be bound by the terms and provisions of this agreement. If you do not agree to abide by these terms, please do not use this service.
            </p>
            <p className="mt-3">
              These Terms incorporate by reference, and must be read together with, the documents you accept when you create an account and when you receive a funded account: the <Link href="/legal/trader-agreement" className="text-red-600 hover:underline">Trader Agreement</Link>, the <Link href="/legal/risk-disclosure" className="text-red-600 hover:underline">Risk Disclosure</Link>, and the <Link href="/legal/privacy" className="text-red-600 hover:underline">Privacy Policy</Link>. When you register, you affirmatively accept the Trader Agreement (which includes a risk acknowledgment and waiver); that acceptance is recorded with a timestamp, version, and IP address and is binding for the life of your account. The Trader Agreement governs the per-account trading, conduct, payout, profit-split, and reset rules summarized in these Terms; where a per-account funded agreement applies to a specific account, that agreement controls for that account. If any conflict exists, the order of precedence is: the account-specific funded agreement, then the Trader Agreement, then these Terms.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. Description of Service</h2>
            <p>
              {BRAND.name} provides a proprietary trading evaluation and funding program. We offer traders the opportunity to trade futures contracts on a simulated/demo trading platform during an evaluation period, and upon successful completion, receive access to a funded trading account.
            </p>
            <p className="mt-3">
              <strong>Simulated capital; no ownership.</strong> The account balance, buying power, and any capital, funds, or profit figures shown in your account are simulated and exist only as part of the Services we provide to evaluate and reward trading performance. They have no monetary or cash value, are not real money or securities, and are not held, deposited, or owned on your behalf. You acknowledge that you have no right, title, ownership, or beneficial interest in any such simulated capital, balance, or profit, and that no simulated figure creates any debt, obligation, or entitlement to payment except a payout that becomes due strictly under these Terms. We may adjust, reset, suspend, or remove simulated capital or balances, and may close or liquidate any simulated position, at any time, for any reason or no reason, without prior notice; any such action affects only simulated values and does not deprive you of money or property.
            </p>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.1 Account Types</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Evaluation Account:</strong> A simulated trading environment where traders demonstrate their trading proficiency</li>
              <li><strong>Funded Account:</strong> A live trading account provided to traders who successfully pass the evaluation</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.2 Account Sizes</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>$25,000 Account</li>
              <li>$50,000 Account</li>
              <li>$100,000 Account</li>
              <li>$150,000 Account</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.3 Trading Styles</h3>
            <p>
              Each account is sold under one of three trading styles. The style determines how drawdown is measured and which funded-account rules apply.
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Gas:</strong> Trailing drawdown measured 24/7 (including across overnight and weekend gaps). No consistency rule. Evaluation auto-funds on passing. Available as Standard or Activation billing. Pricing: $99 for $25K, $119 for $50K, $238 for $100K, $298 for $150K.</li>
              <li><strong>Electric:</strong> End-of-day trailing maximum drawdown — the floor trails the account&apos;s highest end-of-session balance, moving up only at session close, never intraday; falling below the floor at any time fails the account. A 30% payout-consistency rule applies once funded (see Section 4.4). Evaluation auto-funds on passing. Pricing: $79 for $25K, $95 for $50K, $190 for $100K, $238 for $150K.</li>
              <li><strong>Diesel:</strong> Instant-funded — skip the evaluation and trade a funded account immediately. Diesel accounts use an intraday trailing drawdown (the same as Gas, not end-of-day) and otherwise run on the Electric funded ruleset (30% payout-consistency rule once funded and Electric funded contract limits). Pricing: $197 for $25K, $327 for $50K, $427 for $100K, $527 for $150K.</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.4 Billing Options</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Standard:</strong> One-time payment. Available on Gas and Electric styles (see Section 2.3 for per-style pricing).</li>
              <li><strong>Activation Billing:</strong> Reduced upfront + one-time activation fee upon passing ($47 + $129 for $50K, $97 + $129 for $100K, $137 + $129 for $150K). Available on the Gas style only; not offered on the $25K account size.</li>
              <li><strong>Instant Funding (Diesel):</strong> One-time payment for an immediate funded account ($197 for $25K, $327 for $50K, $427 for $100K, $527 for $150K).</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. Evaluation Account Rules</h2>
            <h3 className="text-xl font-semibold mt-4 mb-2">3.1 Profit Targets</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>$25K Account: $1,375 profit target</li>
              <li>$50K Account: $2,750 profit target</li>
              <li>$100K Account: $5,500 profit target</li>
              <li>$150K Account: $8,250 profit target</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">3.2 Maximum Drawdown</h3>
            <p>
              The maximum-drawdown dollar amounts are the same across all styles; the <em>method</em> of measurement differs by trading style. By style: Gas and Diesel accounts use an intraday trailing drawdown, while Electric accounts use an end-of-day trailing maximum drawdown — the floor trails the account&apos;s highest end-of-session balance, moving up only at session close, never intraday, and never moving down. Falling below the floor at any time fails the account.
            </p>
            <p className="mt-2">
              Drawdown is measured the same way on both trading platforms (DeepCharts and WealthCharts). The intraday trailing drawdown (Gas and Diesel) is measured in real time against your <strong>live account equity, including the unrealized profit and loss of open positions</strong>: your floor can rise as an open trade moves in your favor and does not fall back, so giving back the unrealized profit of an open position can reach your floor and liquidate the trade before that profit is booked. The end-of-day trailing floor (Electric) moves up only at session close; the breach check is live at all times, including while positions are open. Manage open positions accordingly.
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li>$25K Account: $1,000 maximum drawdown</li>
              <li>$50K Account: $2,000 maximum drawdown</li>
              <li>$100K Account: $3,500 maximum drawdown</li>
              <li>$150K Account: $5,000 maximum drawdown</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">3.3 Contract Limits</h3>
            <p>
              Contract limits depend on the trading style and, for Electric and Diesel, on the account size:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Gas (all sizes, evaluation and funded):</strong> up to 5 mini contracts OR 50 micro contracts per side.</li>
              <li><strong>Electric evaluations:</strong> up to 5 mini contracts OR 50 micro contracts per side.</li>
              <li><strong>Electric funded accounts and all Diesel accounts (Diesel is instant-funded, so the funded limits apply from day one):</strong> $25K and $50K are limited to 3 mini contracts OR 30 micro contracts per side; $100K and $150K are limited to 5 mini contracts OR 50 micro contracts per side.</li>
            </ul>
            <p className="mt-2">
              Mixed mini-and-micro positions are scaled at the same 1:10 ratio.
            </p>

            <h3 className="text-xl font-semibold mt-4 mb-2">3.4 Trading Rules (Evaluation)</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>No daily loss limit:</strong> Only the account&apos;s maximum drawdown applies as a loss-limit rule</li>
              <li><strong>No overnight or weekend holds</strong> — all positions must be flat by the daily futures session close on every account style, size, and phase. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open (trailing 24/7 for Gas and Diesel; end-of-day for Electric)</li>
              <li>No minimum trading days to pass</li>
              <li><strong>Account inactivity:</strong> you must place at least one trade every 25 consecutive days on an evaluation account. Activity means a placed trade; logging in or loading a chart does not count. An evaluation account on which no trade has been placed for 25 consecutive days is subject to closure (closed and access removed) at {BRAND.name}&apos;s discretion.</li>
              <li>Must follow platform rules and regulations</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. Funded Account Rules</h2>
            <p>
              Funded accounts are additionally governed by the <Link href="/legal/trader-agreement" className="text-red-600 hover:underline">Trader Agreement</Link> you accepted at registration (including its risk waiver and conduct provisions) and by any account-specific funded agreement presented for that account. The rules below summarize, and are subject to, those agreements.
            </p>
            <h3 className="text-xl font-semibold mt-4 mb-2">4.1 Trading Restrictions</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>No daily loss limit:</strong> Only the account&apos;s maximum drawdown applies as a loss-limit rule</li>
              <li><strong>No overnight or weekend holds</strong> — all positions must be flat by the daily futures session close on every account style, size, and phase. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open (trailing 24/7 for Gas and Diesel; end-of-day for Electric)</li>
              <li><strong>Up to 5 active funded accounts at a time per trader.</strong> Evaluation accounts in progress are not counted toward this cap — only funded accounts.</li>
              <li><strong>Maximum drawdown continues to apply.</strong> Gas and Diesel accounts follow an intraday trailing drawdown, measured in real time against your live account equity, including the unrealized profit and loss of open positions, on both platforms; Electric accounts follow an end-of-day trailing drawdown (the floor moves up only at session close). See Section 3.2.</li>
              <li><strong>30% payout-consistency rule (Electric and Diesel funded accounts only).</strong> See Section 4.4.</li>
              <li><strong>Account inactivity:</strong> you must place at least one trade every 14 consecutive days on a funded account. Activity means a placed trade; logging in or loading a chart does not count. A funded account on which no trade has been placed for 14 consecutive days is subject to closure (closed and access removed) at {BRAND.name}&apos;s discretion. Evaluation accounts follow a longer 25-day inactivity window; funded accounts use this 14-day window. {BRAND.name} reserves the right to close any account for inactivity as described here.</li>
              <li>Funded contract limits apply per Section 3.3</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.2 Payout Requirements</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>Minimum 8 trading days per payout cycle</li>
              <li>Minimum 6 winning days with at least $130 profit per winning day</li>
              <li>Minimum payout request: $500 per cycle</li>
              <li>Maximum payout request (per account): the gross per-cycle cap is set by account size &mdash; $1,000 for $25K, $1,500 for $50K, $2,000 for $100K, $2,500 for $150K (net after the 90/10 split: $900, $1,350, $1,800, $2,250 respectively), and a trader may request up to 50% of accumulated profit per cycle.</li>
              <li>Profit split (per account): 90% trader / 10% {BRAND.name} &mdash; applied to the requested amount</li>
              <li>Post-failure reset: a failed account may purchase a reset within the reset window (72 hours of failure or breach)</li>
              <li>Identity verification (KYC) required after first payout request</li>
              <li>Processing time: once a payout request is approved, it is processed within up to 14 business days of approval, subject to completed identity verification (KYC), anti-money-laundering (AML) screening, and rule-compliance verification. The 14-business-day figure is a maximum window, not a guarantee of a specific pay date; most approved payouts are processed sooner.</li>
              <li><strong>Chargebacks, disputes, and payment reversals.</strong> If, at any time while a payout is pending, approved, or otherwise being processed and before it has been paid, the account associated with that payout &mdash; or the user who owns it, or any order, transaction, or payment associated with that account or user &mdash; becomes subject to a chargeback, payment dispute, reversal, or similar action, the payout for that cycle is denied. {BRAND.name} may additionally, in its sole discretion, withhold or cancel any other pending or future payouts, suspend or terminate the account, and treat any accumulated simulated profits as forfeited. Initiating a chargeback or payment dispute against {BRAND.name} is a material breach of these Terms and the Trader Agreement. Where a payout or other amount has already been disbursed and a related chargeback, dispute, or reversal is later initiated, {BRAND.name} reserves the right to reclaim or offset that amount. The rights in this section are in addition to, and do not limit, any other remedy available to {BRAND.name}.</li>
              <li><strong>Duplicate or shared payout methods.</strong> Your payout method &mdash; including the bank account and the ACH routing-number and account-number combination it uses &mdash; must belong to you, the verified account holder, and be unique to your account. Where the same payout method, or the same ACH routing-and-account-number combination, is submitted or used on more than one account, or where a payout method does not belong to the verified account holder, the affected accounts are treated as shared or duplicate accounts (a prohibited practice under Section 4.3). In that event the payout for the affected cycle is denied until you provide a valid payout method held in your own name and unique to the account, and {BRAND.name} may, in its sole discretion, terminate the additional or duplicate account(s), withhold or cancel any related pending or future payouts, and treat any accumulated simulated profits on the terminated account(s) as forfeited. These rights are in addition to, and do not limit, any other remedy available to {BRAND.name}.</li>
              <li><strong>Payout details locked after a request.</strong> Once you submit a payout request, the payout method and bank details associated with that request &mdash; including the account-holder name, bank name, account number, routing number, IBAN/SWIFT, and any associated payout method or destination &mdash; are locked and may not be changed while that request is pending, in review, approved, or otherwise being processed. If your payout details need to be corrected, you must cancel the pending request (or wait for it to be resolved) and submit a new request with the corrected details; details may only be updated while you have no payout request in progress. {BRAND.name} may, in its sole discretion, deny, hold, or reverse any payout whose bank account or payout details were altered after the request was submitted. This measure protects both you and {BRAND.name} against the unauthorized redirection of funds.</li>
            </ul>

            <h4 className="text-lg font-semibold mt-4 mb-2">International Payouts through Wise</h4>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Matching email required.</strong> For a payout to be processed properly, the email on your Wise account must match the email on your {BRAND.name} account so the payout can be processed and verified. If the emails do not match, the payout will be denied.</li>
              <li><strong>48-hour acceptance window.</strong> Certain Wise transfers require you to accept the transfer (through the email Wise sends you) before the funds are released to you. You must accept a Wise transfer within <strong>forty-eight (48) hours</strong> of it being sent. If a transfer is not accepted within that window, {BRAND.name} may cancel the transfer and recall the funds. A cancelled transfer does <strong>not</strong> forfeit your payout: the approved amount remains payable to you, and will be re-issued after you contact support ({BRAND.support}) and confirm your payment details. Where transfers to you are repeatedly cancelled for non-acceptance, {BRAND.name} may require updated or verified payout details before re-issuing.</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.3 Prohibited Trading Practices</h3>
            <p>The following practices are strictly prohibited and will result in immediate account termination:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Gambling or excessive risk-taking</li>
              <li>Hedging between multiple accounts</li>
              <li>Account sharing or group trading</li>
              <li>Operating or funding more than one account under a shared or duplicate payment or payout method, including the same ACH routing-and-account-number combination (see Section 4.2)</li>
              <li>Exploiting platform errors or bugs</li>
              <li>Using automated trading systems without prior approval</li>
              <li>Following or copying a <strong>professional trader&apos;s</strong> positions via signals, trade rooms, or copy trading software <em>without notifying {BRAND.name} in advance</em> (copying between your own accounts is always permitted and does not require notification)</li>
              <li>Any form of market manipulation</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.4 Payout Consistency Rule (Electric and Diesel funded accounts)</h3>
            <p>
              Electric and Diesel funded accounts are subject to a 30% payout-consistency rule: no single trading day may account for more than 30% of the total profit in a payout cycle. A breach of this rule denies the payout for that cycle. This rule does not apply to Gas accounts.
            </p>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.5 Single-Trade Risk (MAE) Rule</h3>
            <p>
              A payout is denied for the cycle if any single trade&apos;s maximum adverse excursion — the largest unrealized loss the position reached before it closed — equals or exceeds a set percentage of the account&apos;s maximum drawdown. The threshold is <strong>30% for Gas accounts</strong> and <strong>50% for Electric and Diesel accounts</strong>. Repeated or extreme breaches (three or more trades over the threshold in one cycle) may also result in account termination.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. Payment and Billing</h2>
            <h3 className="text-xl font-semibold mt-4 mb-2">5.1 Active Payment Methods</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>All current plans (Standard, Activation, Instant Funded) are charged as <strong>one-time payments</strong> via credit/debit card (Authorize.net).</li>
              <li>One-time purchases grant an evaluation/data-feed access window of 25 days (evaluations deactivate 25 days after purchase if not passed). After the window ends, you may purchase again to continue.</li>
              <li>Activation fees ($129) are charged one-time when an Activation-billing evaluation passes.</li>
              <li>Legacy subscribers from prior billing systems (Stripe/Whop) may still have recurring monthly billing on those subscriptions; contact support to manage or cancel.</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">5.2 Refund Policy</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>All sales are final &mdash; evaluations, Instant Funding, activation fees, resets and powerups are non-refundable</li>
              <li>You acknowledge this at checkout before payment is taken</li>
              <li>Limited exceptions for duplicate charges, billing errors, failed provisioning, or where required by law</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Platform and Data Feed</h2>
            <p>
              Trading is conducted through Volumetrica Trading powered by dxFeed (CME Group Level 1). You may trade on either of two trader platforms:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>DeepCharts</strong> &mdash; included, browser-based (dxFeed). Drawdown is measured as described in Section 3.2 — the same measurement as WealthCharts.</li>
              <li><strong>WealthCharts</strong> &mdash; optional. Drawdown is measured as described in Section 3.2 — the same measurement as DeepCharts.</li>
            </ul>
            <p className="mt-2">Platform requirements:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>A compatible platform (DeepCharts or WealthCharts)</li>
              <li>Stable internet connection</li>
              <li>Acceptance of platform terms</li>
              <li><strong>Market-data certification.</strong> When you sign the dxFeed / CME Group market-data agreement you must certify your subscriber status accurately. Non-Professional certification is the default for retail traders. If you are, or have ever been, a Professional trader as described in Section 6A, you must identify your professional status and you are charged the applicable professional market-data fee; see Section 6A. Certifying a status that does not match your actual status is a misrepresentation and a material breach, and {BRAND.name} may correct your certification and/or place your data feed or account on hold until corrected.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6A. Professional Traders</h2>
            <p>
              {BRAND.name} accounts are offered primarily to Non-Professional retail traders. If you are, or have ever been, a Professional trader, this Section governs your account, in addition to the rest of these Terms.
            </p>
            <p className="mt-3"><strong>Disclosure.</strong> You must disclose to {BRAND.name}, at or before checkout and whenever your status changes, if you (a) are currently, or have ever been, employed, registered, contracted, sponsored, or otherwise engaged as a professional or institutional trader; (b) trade, or have traded, the capital of a firm, fund, proprietary-trading company, or other person in a professional capacity; or (c) qualify as a &ldquo;Professional&rdquo; subscriber under CME Group&apos;s market-data definitions. Providing false or incomplete information about your professional status, or failing to disclose it, is a material breach of these Terms and is grounds for immediate suspension or termination of your accounts and forfeiture of any pending or accrued reward.</p>
            <p className="mt-3"><strong>Professional data fee.</strong> Professional traders are charged a professional market-data fee (&ldquo;pro data&rdquo;) of <strong>$1,000 per month, per platform, per user</strong> (for example, DeepCharts and WealthCharts are billed separately), in addition to the account price. The fee is a <strong>recurring monthly subscription</strong>, not a per-account charge: a professional may hold multiple accounts on a platform under a single monthly pro-data subscription for that platform. By identifying as a professional at checkout you authorize {BRAND.name} to charge the pro-data fee to your payment method on a recurring monthly basis until you cancel, and you agree the fee is non-refundable for any period already begun. {BRAND.name} may also apply, or adjust to, the professional data fee where it determines in good faith that your actual status is Professional, regardless of the selection you made at checkout.</p>
            <p className="mt-3"><strong>Company rights over professional accounts.</strong> Because a professional trader carries materially different risk, you agree that, for any account you hold while you are or have been a Professional trader, {BRAND.name} may, at any time and in its sole discretion, with or without a payout request, and with or without prior notice: transition, or offer to transition, the account to a live trading account (governed by a separate live-account agreement); restrict, suspend, flatten, reset, or terminate the account; and withhold, cancel, offset, or condition any reward. Action taken under this Section does not, by itself, indicate a violation by you.</p>
            <p className="mt-3"><strong>Self-identification at checkout.</strong> A &ldquo;professional trader&rdquo; selection is presented at checkout. Selecting it adds the professional data fee and records your professional status. You remain responsible for disclosing your status accurately even if the selection is not made; the Company&apos;s rights in this Section apply to any trader who is or has been a Professional, however identified.</p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Account Termination</h2>
            <p>We reserve the right to terminate or suspend accounts for:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Violation of trading rules</li>
              <li>Prohibited trading practices</li>
              <li>Non-payment of fees</li>
              <li>Fraudulent activity</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Disclaimer of Warranties</h2>
            <p>
              THE SERVICE IS PROVIDED "AS IS" WITHOUT WARRANTY OF ANY KIND. PILOT DISCLAIMS ALL WARRANTIES, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">9. Limitation of Liability</h2>
            <p>
              PILOT SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR ANY LOSS OF PROFITS, REVENUES, DATA, USE, OR GOODWILL.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">10. Risk Disclosure</h2>
            <p>
              Trading futures involves substantial risk of loss and is not suitable for all investors. Please read our full <Link href="/legal/risk-disclosure" className="text-red-600 hover:underline">Risk Disclosure</Link>.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">11. Governing Law &amp; Dispute Resolution</h2>
            <p>
              These Terms shall be governed by and construed in accordance with the laws of the <strong>State of [jurisdiction]</strong>, without regard to its conflict-of-law principles. Any dispute, claim, or controversy arising out of or relating to these Terms or the Service shall be resolved individually (and not as a class, collective, or representative action) by binding arbitration administered by the American Arbitration Association under its Commercial Arbitration Rules. The arbitrator shall have exclusive authority to decide all issues of arbitrability.
            </p>
            <p className="mt-3">
              Any non-arbitrable claim shall be brought exclusively in the state or federal courts located in [jurisdiction], and you consent to the personal jurisdiction and venue of those courts. You waive your right to a jury trial. You may opt out of the arbitration and class-waiver provisions by emailing <a href={`mailto:${BRAND.support}`} className="text-red-600 hover:underline">{BRAND.support}</a> within thirty (30) days of first using the Service, with subject &ldquo;Arbitration Opt-Out&rdquo;.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">11A. California Residents — State-Law Addendum</h2>
            <p>
              For users whose primary residence is in the State of California at the time a dispute arises, the following overrides apply to Sections 11 and 12 to the extent California law would otherwise require:
            </p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li><strong>Choice of law (CoL override).</strong> California law governs all claims that California public policy treats as non-waivable, including but not limited to claims under the California Consumers Legal Remedies Act, the Unfair Competition Law (Bus. &amp; Prof. Code &sect; 17200), and the California Privacy Rights Act.</li>
              <li><strong>Public-injunctive relief carve-out (McGill v. Citibank).</strong> Notwithstanding the arbitration agreement and class-action waiver above, you retain the right to seek public injunctive relief in a California court of competent jurisdiction. Nothing in this Agreement is intended to waive that right, and any clause that would have that effect is severable as to California residents only, without invalidating the rest of the arbitration agreement.</li>
              <li><strong>Forum.</strong> California residents may bring a claim that is not subject to arbitration in either the state or federal courts located in [jurisdiction] or in the California county where they reside.</li>
              <li><strong>Privacy rights.</strong> California residents have the rights described in the <Link href="/legal/privacy" className="text-red-600 hover:underline">Privacy Policy</Link>, including the right to know, delete, correct, and limit the use of sensitive personal information, and the right to opt out of any sale or sharing of personal information for cross-context behavioral advertising.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">12. Severability</h2>
            <p>
              If any provision of these Terms is held to be invalid, illegal, or unenforceable by a court or arbitrator of competent jurisdiction, the remaining provisions shall remain in full force and effect, except that if the class-action waiver in Section 11 is found unenforceable, the arbitration agreement shall be null and void and disputes shall instead be resolved in the courts identified in Section 11.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">13. Contact</h2>
            <p>For questions: <a href={BRAND.community} className="text-red-600 hover:underline">Discord Support</a></p>
          </section>

          <div className="mt-12 p-6 bg-red-50 border border-red-200 rounded-lg">
            <p className="font-semibold text-red-900">By using {BRAND.name}, you acknowledge that you have read, understood, and agree to be bound by these Terms of Service.</p>
          </div>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
