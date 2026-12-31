import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export const dynamic = 'force-static'

export default function RiskDisclosurePage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Risk Disclosure</h1>
        <p className="text-gray-600 mb-8">Last Updated: August 4, 2026</p>

        <div className="prose prose-slate max-w-none space-y-8">
          <div className="bg-red-50 border-2 border-red-300 rounded-lg p-6">
            <h2 className="text-2xl font-bold text-red-900 mb-4">⚠️ Important Risk Warning</h2>
            <p className="text-red-900 font-semibold">
              Trading futures contracts involves SUBSTANTIAL RISK OF LOSS. This risk disclosure cannot disclose all risks and significant aspects of trading futures.
            </p>
          </div>

          <section>
            <h2 className="text-2xl font-semibold mb-4">1. General Risks of Futures Trading</h2>
            <p>
              <strong>You should carefully consider whether trading is suitable for you in light of your financial condition.</strong> Futures trading is highly speculative and not appropriate for all investors.
            </p>

            <h3 className="text-xl font-semibold mt-4 mb-2">Key Risks:</h3>
            <ul className="list-disc pl-6 space-y-2">
              <li><strong>Leverage Risk:</strong> Futures are highly leveraged. Small market movements can have proportionately larger impacts. You may sustain total loss of deposited funds.</li>
              <li><strong>Market Volatility:</strong> Markets can be extremely volatile. Rapid price movements can result in losses exceeding your account balance.</li>
              <li><strong>Liquidity Risk:</strong> Under certain conditions, you may find it difficult or impossible to execute transactions at reasonable prices.</li>
              <li><strong>Overnight/Weekend Risk:</strong> Prices can gap significantly between sessions, resulting in substantial losses on held positions.</li>
              <li><strong>Technology Risk:</strong> Platform, internet, or system failures could prevent you from entering or exiting positions.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. Evaluation Account Risks</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li><strong>Simulated Trading:</strong> Evaluation accounts use simulated trading which may not accurately reflect real market conditions, slippage, or execution delays.</li>
              <li><strong>No Funding Guarantee:</strong> Passing evaluation does not guarantee continued funded account access if rules are violated.</li>
              <li><strong>Non-Refundable Fees:</strong> All fees are final and non-refundable, whether or not you place a trade &mdash; see the Refund Policy for the limited billing-error exceptions.</li>
              <li><strong>Immediate Failure:</strong> Evaluation accounts fail immediately for maximum-drawdown breaches (trailing on Gas and Diesel; end-of-day on Electric).</li>
              <li><strong>Drawdown Measurement:</strong> Drawdown is measured the same way on both platforms (DeepCharts and WealthCharts). The trailing intraday drawdown (Gas and Diesel) is measured against live account equity including the unrealized profit and loss of open positions, so giving back an open trade&apos;s profit can reach your floor and liquidate the position before that profit is booked. The end-of-day trailing floor (Electric) moves up only at session close, with a live breach check.</li>
              <li><strong>No Overnight or Weekend Holds:</strong> Overnight and weekend holds are not permitted. All positions must be flat by the daily futures session close. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open — gaps can move price beyond your stop levels and breach the drawdown floor.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. Funded Account Risks</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li><strong>Immediate Termination:</strong> Accounts can be terminated immediately for trailing-drawdown breaches or other rule violations.</li>
              <li><strong>Automatic Compliance Denials:</strong> Every payout request is evaluated automatically against our published rules (drawdown discipline, MAE thresholds, doubling-down patterns, bot-like execution, event pre-positioning, profit concentration). Requests that fail any deterministic check or any deny-severity behavior flag are auto-rejected and the reason is emailed to you the same cycle.</li>
              <li><strong>No Overnight or Weekend Holds:</strong> Overnight and weekend holds are not permitted. All positions must be flat by the daily futures session close. Holding a position overnight, or over the weekend, is a rule violation and the payout for that cycle will be denied. The drawdown also applies the entire time a position is open — gaps can move price beyond your stop levels and breach the drawdown floor.</li>
              <li><strong>Profit Cap:</strong> Maximum payout per cycle is set by account size &mdash; $1,000 ($25K), $1,500 ($50K), $2,000 ($100K), $2,500 ($150K) gross &mdash; and limits earnings regardless of actual profits. Net amounts depend on your profit split (90/10 or legacy 80/20).</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. No Investment Advice</h2>
            <p>
              {BRAND.name} does not provide investment, trading, or tax advice. Nothing on our platform should be construed as a recommendation to buy or sell any instrument.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. Past Performance and Pass Rates</h2>
            <p>
              Past performance is not indicative of future results. Simulated performance results have limitations and do not represent actual trading. They may not reflect impact of brokerage, slippage, or material economic factors.
            </p>
            <p className="mt-3">
              <strong>Results may vary substantially &mdash; the majority of evaluation accounts do not pass.</strong> Pass rates differ by account size, trader experience, and market conditions. The trader testimonials, public payout amounts, and leaderboard figures displayed elsewhere on this site represent the outcomes of specific traders and are <em>not</em> typical of all evaluation purchasers. A trader who passes the evaluation still faces continued drawdown discipline, per-cycle minimums (8 trading days / 6 winning days at $130+), the per-account per-cycle payout cap (up to $2,000 for accounts opened on or after June 7, 2026 at 6:00 PM Pacific; $1,500 for accounts opened before that time), and the per-account profit split (90/10 new / 80/20 legacy) before any payout is released.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Financial Suitability</h2>
            <p><strong>Only trade with risk capital</strong> - money you can afford to lose:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li>Do not trade with money needed for living expenses</li>
              <li>Do not trade with borrowed funds</li>
              <li>Understand you can lose your entire investment</li>
              <li>Ensure adequate financial resources to withstand losses</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Regulatory Notice</h2>
            <p>
              {BRAND.name} is not a registered broker-dealer or futures commission merchant. We provide access to simulated and proprietary trading accounts.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Tax Implications</h2>
            <p>
              You are responsible for all tax obligations arising from trading and payouts. Consult a tax professional regarding your specific situation.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">9. Your Acknowledgment</h2>
            <p>By using {BRAND.name}, you acknowledge that:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li>You have read and understood this Risk Disclosure</li>
              <li>You understand the risks associated with futures trading</li>
              <li>You are trading with risk capital only</li>
              <li>You accept full responsibility for your trading decisions and results</li>
              <li>You will not hold {BRAND.name} liable for trading losses</li>
            </ul>
          </section>

          <div className="mt-12 p-6 bg-red-50 border-2 border-red-300 rounded-lg">
            <p className="font-bold text-red-900 text-lg mb-2">Final Warning:</p>
            <p className="text-red-900">
              IF YOU DO NOT FULLY UNDERSTAND THESE RISKS, OR CANNOT AFFORD TO LOSE YOUR ENTIRE INVESTMENT, YOU SHOULD NOT PARTICIPATE IN FUTURES TRADING.
            </p>
          </div>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
