import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export default function TraderAgreementPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Trader Agreement</h1>
        <p className="text-gray-600 mb-2">Last Updated: August 4, 2026</p>
        <p className="text-gray-600 mb-8">Version: 1.5</p>

        <div className="prose prose-slate max-w-none space-y-8">
          <section>
            <h2 className="text-2xl font-semibold mb-4">Agreement Overview</h2>
            <p>
              This Trader Agreement ("Agreement") is a binding contract between you ("Trader," "you," or "your") and {BRAND.name} ("{BRAND.name}," "we," "us," or "our"). By creating an account and purchasing any evaluation or funded account, you acknowledge that you have read, understood, and agree to all terms outlined in this Agreement.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">1. Acknowledgment of Terms</h2>
            <p>By accepting this Agreement, you acknowledge and agree to the following:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li>You have read and agree to our <Link href="/legal/terms" className="text-red-600 hover:underline">Terms of Service</Link></li>
              <li>You have read and understand our <Link href="/legal/risk-disclosure" className="text-red-600 hover:underline">Risk Disclosure</Link></li>
              <li>You understand that all evaluation accounts are conducted with simulated capital</li>
              <li>You understand that the simulated capital, balances, buying power, and profit figures shown in your account have no monetary or cash value, are not real money or securities, and are provided only as part of the Services; you have no right, title, ownership, or beneficial interest in them, and no simulated figure entitles you to any payment except a payout that becomes due strictly under your agreement. {BRAND.name} may adjust, reset, or remove simulated capital, and may liquidate any simulated position, at any time for any reason, and any such action affects only simulated values and does not deprive you of money or property</li>
              <li>You understand that funded accounts, while real, are provided by {BRAND.name} and subject to our rules and regulations</li>
              <li>You are at least 18 years of age and have the legal capacity to enter into this Agreement</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. Trading Rules Acknowledgment</h2>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.0 Trading Styles</h3>
            <p>I understand that each account is sold under one of three trading styles, which determine how drawdown is measured and which funded-account rules apply:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Gas</strong> — trailing drawdown measured 24/7 (including across overnight and weekend gaps); no consistency rule; evaluation auto-funds on passing. Sold as Standard or Activation billing.</li>
              <li><strong>Electric</strong> — end-of-day trailing maximum drawdown: the floor trails the account&apos;s highest end-of-session balance, moving up only at session close, never intraday, and never moving down; falling below the floor at any time fails the account. A 30% payout-consistency rule applies once funded; evaluation auto-funds on passing.</li>
              <li><strong>Diesel</strong> — instant-funded (skip the evaluation); Diesel accounts use a trailing intraday drawdown (the same drawdown style as Gas, not end-of-day) and otherwise run on the Electric funded ruleset, including the 30% payout-consistency rule and Electric funded contract limits.</li>
            </ul>
            <p className="mt-3">I understand that the drawdown ceilings are the same, and the drawdown is measured the same way, on both trading platforms (<strong>DeepCharts</strong>, {BRAND.name}&apos;s included dxFeed browser platform, and <strong>WealthCharts</strong>, the optional charting and trading platform). The trailing intraday drawdown (Gas and Diesel) is measured against my live account equity, including the unrealized profit and loss of open positions, so an open position can move my drawdown and, if I give back an open trade&apos;s profit, reach my floor and liquidate the position. The end-of-day trailing floor (Electric) moves up only at session close; the breach check is live at all times.</p>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.1 Evaluation Account Rules</h3>
            <p>I understand and agree to the following evaluation account rules:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Profit targets: $1,375 for $25K accounts, $2,750 for $50K accounts, $5,500 for $100K accounts, $8,250 for $150K accounts</li>
              <li>Maximum drawdown limits (same dollar amounts across all styles): $1,000 for $25K, $2,000 for $50K, $3,500 for $100K, $5,000 for $150K. Gas and Diesel accounts measure this as an intraday trailing drawdown; Electric accounts use an end-of-day trailing drawdown (the floor moves up only at session close).</li>
              <li><strong>Contract limits (evaluation)</strong>: 5 mini contracts OR 50 micro contracts per side across every account size and style, evaluation phase. Funded contract limits differ for Electric and Diesel (see Section 2.2). Mini-and-micro mixes scale at the same 1:10 ratio.</li>
              <li><strong>No daily loss limit</strong> — only the account&apos;s maximum drawdown applies as a loss-limit rule</li>
              <li><strong>No overnight or weekend holds are permitted</strong> — all positions must be flat by the daily futures session close on every account style, size, and phase. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open (trailing 24/7 for Gas and Diesel; end-of-day for Electric)</li>
              <li>Violation of the maximum drawdown rule results in immediate account failure</li>
              <li><strong>Account inactivity.</strong> I must place at least one trade every 25 consecutive days on an evaluation account. Activity means a placed trade; logging in or loading a chart does not constitute activity. An evaluation account on which no trade has been placed for 25 consecutive days is subject to closure (closed and access removed) at {BRAND.name}&apos;s sole discretion.</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">2.2 Funded Account Rules</h3>
            <p>I understand and agree to the following funded account rules:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>No daily loss limit</strong> — only the account&apos;s maximum drawdown applies as a loss-limit rule</li>
              <li><strong>No overnight or weekend holds are permitted</strong> — all positions must be flat by the daily futures session close on every account style, size, and phase. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open (trailing 24/7 for Gas and Diesel; end-of-day for Electric)</li>
              <li><strong>Up to 5 active funded accounts at a time per trader.</strong> Evaluation accounts in progress are not counted toward this cap — only funded accounts.</li>
              <li><strong>Account inactivity.</strong> I must place at least one trade every 14 consecutive days on a funded account. Activity means a placed trade; logging in or loading a chart does not constitute activity. A funded account on which no trade has been placed for 14 consecutive days is subject to closure (closed and access removed) at {BRAND.name}&apos;s sole discretion. Evaluation accounts follow a longer 25-day inactivity window. {BRAND.name} reserves the right to close any account for inactivity.</li>
              <li>Maximum drawdown limits continue to apply — trailing intraday for Gas and Diesel, end-of-day trailing (floor moves up only at session close) for Electric</li>
              <li><strong>Funded contract limits:</strong> Gas accounts allow 5 mini OR 50 micro contracts per side at every size. Electric and Diesel funded accounts allow 3 mini OR 30 micro contracts per side on $25K and $50K, and 5 mini OR 50 micro contracts per side on $100K and $150K. Mini-and-micro mixes scale at the same 1:10 ratio.</li>
              <li><strong>30% payout-consistency rule (Electric and Diesel funded accounts only):</strong> no single trading day may account for more than 30% of the total profit in a payout cycle; a breach denies the payout for that cycle. This rule does not apply to Gas accounts.</li>
              <li><strong>Single-trade risk (MAE) rule:</strong> a payout is denied for the cycle if any single trade&apos;s maximum adverse excursion (its largest unrealized loss before closing) reaches 30% of the account&apos;s maximum drawdown on Gas accounts, or 50% on Electric and Diesel accounts. Three or more such trades in one cycle may also result in account termination.</li>
              <li>Minimum 8 trading days per payout cycle</li>
              <li>Minimum 6 winning days with at least $130 profit per winning day</li>
              <li><strong>Minimum payout request: $500 per cycle</strong></li>
              <li><strong>Maximum payout request (per account):</strong> the gross per-cycle cap is set by account size &mdash; $1,000 for $25K, $1,500 for $50K, $2,000 for $100K, $2,500 for $150K (net after the 90/10 split: $900, $1,350, $1,800, $2,250 respectively), and a trader may request up to 50% of accumulated profit per cycle. No minimum buffer required to remain in the account. Certain accounts funded shortly after June 7, 2026 (before the Electric ruleset merge) retain a flat $2,000 gross per-cycle cap for every account size under their locked account terms; where those terms provide a higher cap than the per-size figures above, the higher cap controls for that account.</li>
              <li><strong>Profit split (per account):</strong> 90% trader / 10% {BRAND.name} &mdash; applied to the requested amount</li>
              <li><strong>Post-failure reset (per account):</strong> a failed account may purchase a reset within the published reset window</li>
              <li><strong>Processing time:</strong> once a payout request is approved, it is processed within up to 14 business days of approval, subject to completed identity verification (KYC), anti-money-laundering (AML) screening, and rule-compliance verification. The 14-business-day figure is a maximum window, not a guarantee of a specific pay date; most approved payouts are processed sooner.</li>
              <li><strong>Duplicate or shared payout methods.</strong> My payout method &mdash; including the bank account and the ACH routing-number and account-number combination it uses &mdash; must belong to me, the verified account holder, and be unique to my account. Where the same payout method, or the same ACH routing-and-account-number combination, is submitted or used on more than one account, or where a payout method does not belong to the verified account holder, the affected accounts are treated as shared or duplicate accounts (a prohibited practice under Section 3). In that event the payout for the affected cycle is denied until I provide a valid payout method held in my own name and unique to the account, and {BRAND.name} may, in its sole discretion, terminate the additional or duplicate account(s), withhold or cancel any related pending or future payouts, and treat any accumulated simulated profits on the terminated account(s) as forfeited. These rights are in addition to, and do not limit, any other remedy available to {BRAND.name}.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. Prohibited Trading Practices</h2>
            <p>I agree that the following practices are strictly prohibited and will result in immediate account termination without refund:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Gambling, excessive risk-taking, or all-in trading strategies</li>
              <li>Hedging positions between multiple {BRAND.name} accounts</li>
              <li>Account sharing, group trading, or allowing others to trade my account</li>
              <li>Operating or funding more than one account under a shared or duplicate payment or payout method, including the same ACH routing-and-account-number combination (see Section 2)</li>
              <li>Certifying as a &ldquo;Professional&rdquo; market-data subscriber. {BRAND.name} accounts are for Non-Professional retail traders only; I represent that I do not qualify as a Professional under CME Group&apos;s definition, and I must certify &ldquo;Non-Professional&rdquo; on the dxFeed / CME Group market-data agreement. Where &ldquo;Professional&rdquo; is selected, {BRAND.name} may reset my market-data certification to Non-Professional and/or place my data feed or account on hold until corrected.</li>
              <li>Exploiting platform errors, bugs, or loopholes</li>
              <li>Using automated trading systems, bots, or EAs without prior written approval</li>
              <li>Following, copying, or mirroring a <strong>professional trader&apos;s</strong> positions via signal services, trade rooms, or copy trading software connected to external sources <em>without first notifying {BRAND.name}</em> (copying between your own {BRAND.name} accounts is always permitted and does not require notification)</li>
              <li>Any form of market manipulation or abuse</li>
              <li>Trading on another person&apos;s behalf</li>
              <li>Creating multiple accounts to circumvent rules or restrictions</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. Payment Terms</h2>
            <p>I understand and agree to the following payment terms:</p>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.1 One-Time Pricing</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>Standard plans are one-time payments ($99 for $25K, $119 for $50K, $238 for $100K, $298 for $150K)</li>
              <li>Activation plans are one-time payments ($47 for $50K, $97 for $100K, $137 for $150K) plus a $129 activation fee paid after passing the evaluation. The Activation tier is not offered on the $25K account size.</li>
              <li>Instant Funded plans are one-time payments ($197 for $25K, $327 for $50K, $427 for $100K, $527 for $150K)</li>
              <li>No recurring monthly billing on any plan purchased after February 2026</li>
              <li>Refund eligibility is governed by the <Link href="/legal/refund-policy" className="text-red-600 hover:underline">Refund Policy</Link> &mdash; in summary: all sales are final. Standard, Activation and Instant Funded purchases, activation fees, resets and powerups are non-refundable</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.2 Instant Funded Pricing</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>$25K Instant Funded: $197 one-time payment (funded immediately, skip evaluation)</li>
              <li>$50K Instant Funded: $327 one-time payment (funded immediately, skip evaluation)</li>
              <li>$100K Instant Funded: $427 one-time payment (funded immediately, skip evaluation)</li>
              <li>$150K Instant Funded: $527 one-time payment (funded immediately, skip evaluation)</li>
            </ul>

            <h3 className="text-xl font-semibold mt-4 mb-2">4.3 Refund Policy</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>All sales are final. Every purchase is non-refundable regardless of trading activity or elapsed time</li>
              <li>Standard plans (all four sizes including $25K): non-refundable</li>
              <li>Activation plans (first payment) and activation fees ($129): non-refundable</li>
              <li>Instant Funding plans (all four sizes): non-refundable</li>
              <li>Account resets and powerups: non-refundable</li>
              <li>No refunds for accounts terminated due to rule violations</li>
              <li>Limited exceptions apply only for duplicate charges, billing errors, failed provisioning, or where required by law</li>
              <li>This summary is governed by the full <Link href="/legal/refund-policy" className="text-red-600 hover:underline">Refund Policy</Link>; if this section and the Refund Policy ever conflict, the Refund Policy controls</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4A. Powerups (Optional Account Add-Ons)</h2>
            <p>Powerups are optional, paid add-ons a trader may purchase for an individual account. They are never required to trade, to pass an evaluation, or to receive a payout. I understand and agree that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Per account.</strong> Each Powerup is purchased and activated on a single account and affects only that account.</li>
              <li><strong>Eligibility.</strong> Powerups are available on active <strong>evaluation and funded</strong> accounts. <strong>Instant-funded accounts are not eligible.</strong></li>
              <li><strong>Conduct waivers.</strong> Certain Powerups waive a single, specified payout-conduct rule for the account on which they are activated. Each conduct waiver is <strong>single-use</strong>: it applies to the next payout evaluated on that account and is then consumed — whether or not the waived rule arose on that payout — and a separate purchase is required to cover any subsequent payout. A conduct waiver does <strong>not</strong> waive the trailing drawdown, profit target, trading-day, or any other account requirement, and it does <strong>not</strong> excuse fraud, market manipulation, or other egregious conduct, which remain grounds for denial of a payout and/or termination at {BRAND.name}&apos;s sole discretion.</li>
              <li><strong>Balance Boost and Profit Bonus</strong> add real funds to your account balance (Balance Boost while the account is in drawdown, priced per amount added; Profit Bonus credits a percentage of each winning trade&apos;s profit). These features apply only while enabled by {BRAND.name}.</li>
              <li><strong>Pricing</strong> is determined by {BRAND.name} and shown at the point of purchase. Powerups are <strong>non-refundable once activated</strong> on an account.</li>
              <li>{BRAND.entity} may add, modify, remove, or re-price Powerups at any time. Purchasing a Powerup does not change any other term of this Agreement.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. KYC and Identity Verification</h2>
            <p>I understand and agree that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Identity verification (KYC) is required before receiving any payouts</li>
              <li>KYC is conducted by iDenfy, our third-party identity-verification partner &mdash; when payouts are unlocked I will be directed to complete verification through iDenfy&apos;s flow (ID document + liveness selfie). Documents are transmitted directly to iDenfy and are not stored by {BRAND.name}.</li>
              <li>I must provide accurate and truthful information</li>
              <li>Failure to complete KYC will delay or prevent payouts</li>
              <li>Providing false information may result in account termination and forfeiture of funds</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Platform and Technology</h2>
            <p>I acknowledge that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Trading is conducted through Volumetrica Trading powered by dxFeed (CME Group Level 1)</li>
              <li>Trading software: DeepCharts ({BRAND.name}&apos;s included dxFeed browser platform) is provided with every account; WealthCharts is an optional charting and trading platform a trader may use. Both run on the same underlying Volumetrica execution and dxFeed data and share the same drawdown ceilings; they differ only in how drawdown is measured (see Section 2.0).</li>
              <li>I am responsible for maintaining a stable internet connection</li>
              <li>Technical issues, platform downtime, or data feed problems may occur</li>
              <li>{BRAND.name} is not liable for losses due to technical issues beyond our control</li>
              <li>I will use compatible trading software and follow platform guidelines</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Risk Acknowledgment</h2>
            <p>I acknowledge and understand that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Trading futures involves substantial risk of loss</li>
              <li>Past performance is not indicative of future results</li>
              <li>I may lose my entire account balance</li>
              <li>I am solely responsible for my trading decisions</li>
              <li>{BRAND.name} does not provide financial, investment, or trading advice</li>
              <li>I have the knowledge and experience necessary to trade futures</li>
              <li>I can afford to lose the fees paid for evaluation/funded accounts</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Limitation of Liability</h2>
            <p>I agree that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>{BRAND.name}'s liability is limited to the amount of fees paid by me</li>
              <li>{BRAND.name} is not liable for any indirect, incidental, or consequential damages</li>
              <li>{BRAND.name} is not liable for lost profits, trading losses, or missed opportunities</li>
              <li>I waive any right to participate in class action lawsuits against {BRAND.name}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">9. Account Termination</h2>
            <p>I understand that {BRAND.name} reserves the right to terminate my account at any time for:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Violation of any trading rules</li>
              <li>Engaging in prohibited trading practices</li>
              <li>Non-payment of any fee owed (including the $129 activation fee, or any legacy subscription fee for accounts still on recurring billing)</li>
              <li>Fraudulent activity or misrepresentation</li>
              <li>Material breach of this Agreement or our Terms of Service after written notice and a reasonable opportunity to cure (where cure is possible)</li>
              <li>Activity that exposes {BRAND.name}, its vendors, or other traders to legal, regulatory, or financial risk</li>
            </ul>
            <p className="mt-2">In the event of termination for rule violations, no refunds will be provided.</p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">10. Data and Privacy</h2>
            <p>I consent to:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Collection and storage of my personal information as outlined in our <Link href="/legal/privacy" className="text-red-600 hover:underline">Privacy Policy</Link></li>
              <li>Recording and monitoring of my trading activity</li>
              <li>Use of my trading data for risk management and compliance purposes</li>
              <li>Sharing my information with third-party service providers (KYC, payment processors)</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">11. Modifications to Agreement</h2>
            <p>I understand that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>{BRAND.name} may modify this Agreement at any time</li>
              <li>Changes will be posted on our website with an updated effective date</li>
              <li>Continued use of the service after changes constitutes acceptance</li>
              <li>Material changes will be communicated via email</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">12. Governing Law and Disputes</h2>
            <p>I agree that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>This Agreement is governed by, and shall be construed in accordance with, the laws of the <strong>State of [jurisdiction]</strong>, without regard to its conflict-of-law principles</li>
              <li>Any dispute, claim, or controversy arising out of or relating to this Agreement, including the determination of the scope or applicability of this agreement to arbitrate, shall be resolved by binding arbitration administered by the American Arbitration Association under its Commercial Arbitration Rules. The arbitrator shall have exclusive authority to decide all issues of arbitrability.</li>
              <li>Any non-arbitrable claim shall be brought exclusively in the state or federal courts located in [jurisdiction], and I consent to the personal jurisdiction and venue of those courts</li>
              <li>I waive my right to a jury trial</li>
              <li>I waive any right to bring or participate in any class action, collective action, or representative proceeding</li>
              <li>The prevailing party in any arbitration or court proceeding shall be entitled to recover reasonable attorneys&apos; fees and costs to the extent permitted by [jurisdiction] law</li>
              <li><strong>30-Day Arbitration Opt-Out:</strong> I may opt out of the arbitration and class-action-waiver provisions of this Agreement by emailing <a href={`mailto:${BRAND.support}`} className="text-red-600 hover:underline">{BRAND.support}</a> within thirty (30) days of first accepting this Agreement, with the subject line &ldquo;Arbitration Opt-Out&rdquo; and including my full name and the email address associated with my account. Opting out does not affect any other provision of this Agreement.</li>
              <li>If any provision of this Agreement (including any provision in this Section) is found to be invalid or unenforceable, that provision shall be severed and the remainder of the Agreement shall remain in full force and effect, except that if the class-action waiver is found unenforceable, the entire arbitration agreement shall be null and void and disputes shall instead be resolved in the state or federal courts located in [jurisdiction].</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">12A. California Residents — State-Law Addendum</h2>
            <p>If my primary residence is in the State of California at the time a dispute arises, the following overrides apply to Section 12 to the extent California law would otherwise require:</p>
            <ul className="list-disc pl-6 space-y-1 mt-3">
              <li><strong>Choice of law (CoL override).</strong> California law governs any claim that California public policy treats as non-waivable, including but not limited to claims under the California Consumers Legal Remedies Act, the Unfair Competition Law (Bus. &amp; Prof. Code &sect; 17200), and the California Privacy Rights Act.</li>
              <li><strong>Public-injunctive relief carve-out (McGill v. Citibank).</strong> Notwithstanding the arbitration agreement and class-action waiver above, I retain the right to seek public injunctive relief in a California court of competent jurisdiction. Nothing in this Agreement waives that right, and any clause that would have that effect is severable as to California residents only without invalidating the rest of the arbitration agreement.</li>
              <li><strong>Forum.</strong> I may bring any claim that is not subject to arbitration in either the state or federal courts located in [jurisdiction] or in the California county where I reside.</li>
              <li><strong>Privacy rights.</strong> I have the rights described in the <Link href="/legal/privacy" className="text-red-600 hover:underline">Privacy Policy</Link>, including the right to know, delete, correct, and limit the use of sensitive personal information, and the right to opt out of any sale or sharing of personal information for cross-context behavioral advertising.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">13. Contact Information</h2>
            <p>For questions or concerns about this Agreement:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Discord Support: <a href={BRAND.community} className="text-red-600 hover:underline" target="_blank" rel="noopener noreferrer">{BRAND.community}</a></li>
            </ul>
          </section>

          <div className="mt-12 p-6 bg-red-50 border-2 border-red-600 rounded-lg">
            <h3 className="font-bold text-red-900 text-lg mb-3">BY ACCEPTING THIS AGREEMENT:</h3>
            <ul className="space-y-2 text-red-900">
              <li>✓ I certify that I have read and understood this entire Trader Agreement</li>
              <li>✓ I acknowledge all risks associated with futures trading</li>
              <li>✓ I agree to comply with all trading rules and regulations</li>
              <li>✓ I understand that violation of rules will result in account termination</li>
              <li>✓ I confirm that I am at least 18 years of age</li>
              <li>✓ I accept all terms and conditions outlined herein</li>
            </ul>
            <p className="mt-4 font-semibold text-red-900">
              This Agreement is legally binding. Your acceptance constitutes your electronic signature.
            </p>
          </div>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
