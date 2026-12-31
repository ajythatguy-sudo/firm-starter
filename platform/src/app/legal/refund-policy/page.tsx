import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'
import { REFUND_POLICY_VERSION, REFUND_POLICY_LAST_UPDATED } from '@/lib/refundPolicy'

export const dynamic = 'force-static'

export default function RefundPolicyPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Refund Policy</h1>
        <p className="text-gray-600 mb-8">
          Last Updated: {REFUND_POLICY_LAST_UPDATED} &middot; Version {REFUND_POLICY_VERSION}
        </p>

        <div className="mb-8 p-6 bg-red-50 border-2 border-red-200 rounded-lg">
          <h2 className="font-bold text-red-900 text-xl mb-2">All Sales Are Final</h2>
          <p className="text-red-900">
            Every purchase from {BRAND.name} &mdash; evaluations, instant funded accounts, activation
            fees, account resets and powerups &mdash; is <strong>final and non-refundable</strong>. You acknowledge
            this at checkout before payment is taken. Please be certain of your purchase before you buy.
          </p>
        </div>

        <div className="prose prose-slate max-w-none space-y-8">
          <section>
            <h2 className="text-2xl font-semibold mb-4">1. Overview</h2>
            <p>
              This Refund Policy governs all fees paid to {BRAND.name}. By completing a purchase you
              agree to this policy in full. What you are buying is <strong>immediate access to a simulated
              trading evaluation or funded account</strong> &mdash; the platform seat, market data entitlement and
              risk-management infrastructure are provisioned and paid for by us as soon as your order completes,
              which is why fees are not recoverable.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. All Purchases Are Final</h2>
            <p>The following are <strong>non-refundable in all cases</strong>, regardless of trading activity, elapsed time, or account outcome:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li><strong>Gas (Standard) evaluations</strong> &mdash; all account sizes</li>
              <li><strong>Electric evaluations</strong> &mdash; all account sizes</li>
              <li><strong>Gas w/ Activation Billing</strong> &mdash; both the initial purchase and the $129 activation fee</li>
              <li><strong>Diesel (Instant Funding)</strong> &mdash; all account sizes</li>
              <li><strong>Account resets</strong> &mdash; evaluation resets and funded-account resets alike</li>
              <li><strong>Powerups</strong> &mdash; optional account add-ons, whether or not activated</li>
              <li><strong>Processing fees and transaction costs</strong></li>
            </ul>
            <p className="mt-4">
              There is no trial period, no cooling-off window and no partial or pro-rated refund. This applies
              whether or not you have placed a trade, logged into the trading platform, or used the account at all.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. Acknowledgment at Checkout</h2>
            <p>
              Before payment is collected, every buyer must tick a dedicated checkbox confirming they understand
              all purchases are final and non-refundable, with this policy linked directly from that checkbox. The
              order cannot be submitted until it is ticked. We record the date, time, IP address and policy version
              at the moment of acceptance, and retain that record as proof of disclosure.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. Limited Exceptions</h2>
            <p>
              We will correct our own errors. Refunds are issued only in these circumstances, at our sole discretion:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li><strong>Duplicate charges</strong> &mdash; you were billed more than once for the same order</li>
              <li><strong>Billing errors</strong> &mdash; you were charged an incorrect amount, or charged for something you did not order</li>
              <li><strong>Failed provisioning</strong> &mdash; we were unable to deliver the account you paid for and cannot resolve it</li>
              <li><strong>Where required by applicable law</strong></li>
            </ul>
            <p className="mt-4">
              Dissatisfaction with your trading results, failing an evaluation, breaching a rule, or changing your
              mind are <strong>not</strong> grounds for a refund.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. Account Resets</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>A failed evaluation may be reset within 72 hours of failure for 40% off the original purchase price (you pay 60%).</li>
              <li>A failed funded account may be reset within 72 hours for a flat $399.</li>
              <li>Reset fees are non-refundable.</li>
              <li>Legacy accounts funded before June 7, 2026 are not eligible for the reset offer and must purchase a new account.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Raising a Billing Problem</h2>
            <p>If you believe you were charged in error under Section 4:</p>
            <ol className="list-decimal pl-6 space-y-2">
              <li>Contact support through our Discord: <a href={BRAND.community} className="text-red-600 hover:underline">{BRAND.community}</a></li>
              <li>Provide your account email and order number</li>
              <li>Describe the billing error</li>
              <li>Allow 3-5 business days for review</li>
              <li>If approved, the refund is processed within 5-10 business days to the original payment method</li>
            </ol>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Cancellation Policy</h2>
            <p>
              All plans purchased after February 2026 are one-time payments with no recurring billing &mdash; there is nothing to cancel. Legacy subscribers from the prior Stripe and Whop billing systems may still have recurring monthly charges on those subscriptions; contact Discord support to manage or cancel those.
            </p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li>Outstanding payout requests on a closed or cancelled account may still be processed if eligible at the time of request</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Chargebacks</h2>
            <p>
              <strong>Important:</strong> Filing a chargeback before contacting us may result in immediate account termination and forfeiture of all account access and pending payouts. We encourage you to contact support first to resolve any issues.
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li>Unauthorized chargebacks will result in permanent ban</li>
              <li>We reserve the right to dispute invalid chargebacks, and will submit your checkout acknowledgment of this policy as evidence</li>
              <li>Legal action may be pursued for fraudulent chargebacks</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">9. Policy Updates</h2>
            <p>
              We reserve the right to modify this Refund Policy at any time. Changes will be posted on this page with an updated &ldquo;Last Updated&rdquo; date and version number. The version in force for any order is the one you accepted at checkout for that order.
            </p>
          </section>

          <div className="mt-12 p-6 bg-blue-50 border border-blue-200 rounded-lg">
            <h3 className="font-bold text-blue-900 mb-2">Summary:</h3>
            <ul className="list-disc pl-6 text-blue-900 space-y-1">
              <li><strong>Evaluations (Gas, Gas w/ Activation, Electric &mdash; all sizes):</strong> Non-refundable</li>
              <li><strong>Diesel (Instant Funding, all sizes):</strong> Non-refundable</li>
              <li><strong>Activation fees, resets and powerups:</strong> Non-refundable</li>
              <li><strong>Only exceptions:</strong> duplicate charges, billing errors, failed provisioning, or where required by law</li>
              <li><strong>Contact:</strong> <a href={BRAND.community} className="underline">Discord Support</a> for billing problems</li>
            </ul>
          </div>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
