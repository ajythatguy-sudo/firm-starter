import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export const dynamic = 'force-static'

export default function AffiliateAgreementPage() {
  return (
    <div className="min-h-screen py-12 px-4">
      <div className="max-w-3xl mx-auto">
        <Link href="/" className="text-primary hover:underline text-sm mb-8 inline-block">
          ← Back to Home
        </Link>

        <h1 className="text-3xl font-bold mb-2">Affiliate Agreement</h1>
        <p className="text-gray-400 mb-8">Last Updated: May 29, 2026</p>

        <div className="prose prose-invert max-w-none space-y-6 text-gray-300">
          <p>
            This Affiliate Agreement ("Agreement") is entered into between {BRAND.name} ("Company," "we," "us," or "our")
            and you ("Affiliate," "you," or "your") and governs your participation in the {BRAND.name} Affiliate Program ("Program").
          </p>

          <h2 className="text-xl font-bold text-white mt-8">1. Enrollment and Acceptance</h2>
          <p>
            By applying to become an affiliate and/or participating in the Program, you agree to be bound by the terms and conditions
            of this Agreement. We reserve the right to accept or reject any affiliate application at our sole discretion.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">2. Commission Structure</h2>
          <p>
            <strong className="text-white">2.1 Commission Rate:</strong> Affiliates earn a commission of ten percent (10%) of the
            actual amount paid by the referred customer for each qualified referral, unless a different rate has been agreed upon in writing.
          </p>
          <p>
            <strong className="text-white">2.2 First Purchase Only:</strong> Commission is paid ONLY on the initial/first purchase made
            by a referred customer. No commission is paid on subscription renewals, recurring payments, or subsequent purchases by
            the same customer.
          </p>
          <p>
            <strong className="text-white">2.3 Qualified Referral:</strong> A "qualified referral" is defined as a new customer who:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Clicks your unique affiliate link or uses your referral code during registration</li>
            <li>Completes a purchase within 30 days of clicking your link</li>
            <li>Is not an existing customer of {BRAND.name}</li>
            <li>Does not request a refund or chargeback within 30 days of purchase</li>
            <li>Is not yourself or a member of your immediate household</li>
          </ul>
          <p>
            <strong className="text-white">2.4 Commission Calculation:</strong> Commission is calculated as 10% of the actual payment amount
            after any discounts or promotional codes. Examples: $119 Gas 50K × 10% = $11.90; $238 Gas 100K × 10% = $23.80.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">3. Payment Terms</h2>
          <p>
            <strong className="text-white">3.1 Payment Schedule:</strong> Commission payouts are processed monthly, at the
            start of each calendar month, for balances that meet the minimum threshold below. While a monthly payout run is
            processing (approximately the first eight days of the month), balance-affecting features such as commission-credit
            redemptions may be temporarily paused.
          </p>
          <p>
            <strong className="text-white">3.2 Minimum Payout:</strong> The minimum payout threshold is $500 USD per withdraw
            request. If your earned commissions do not meet this threshold, they accumulate on your account until they do.
          </p>
          <p>
            <strong className="text-white">3.3 Payment Methods:</strong> Payments are made via ACH (US bank
            accounts) or Wise (international). For Wise payouts you provide your Wise-registered email and
            receive currency. You are responsible for providing accurate payment information.
          </p>
          <p>
            <strong className="text-white">3.4 Taxes:</strong> You are solely responsible for any taxes owed on commissions earned.
            We may require tax documentation (W-9, W-8BEN) before processing payments.
          </p>
          <p>
            <strong className="text-white">3.5 Commission Hold:</strong> Commissions are held for 30 days after the sale to account
            for potential refunds or chargebacks.
          </p>
          <p>
            <strong className="text-white">3.6 Commission-Credit Redemptions (Wallet):</strong> Cleared commission balance may be
            redeemed through the affiliate dashboard for evaluation accounts instead of a cash payout. Redemptions are deducted
            from your balance at the full listed account price, are final and non-refundable, and are unavailable while a monthly
            payout run is processing (Section 3.1). Accounts obtained through redemption are governed by the standard trader
            rules, the Trader Agreement, and the payout policy that apply to any purchased account.
          </p>
          <p>
            <strong className="text-white">3.7 Account Requests:</strong> Affiliates may periodically request complimentary
            evaluation accounts (for example, for audience giveaways or personal use) through the affiliate dashboard, subject to
            the request limits shown there. All requests are reviewed and granted at our sole discretion; complimentary accounts
            carry no cash value, may be revoked for abuse, and are governed by the standard trader rules.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">4. Promotional Guidelines</h2>
          <p>
            <strong className="text-white">4.1 Permitted Activities:</strong> You may promote {BRAND.name} through:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Your personal website or blog</li>
            <li>Social media platforms (YouTube, TikTok, Twitter, Instagram, etc.)</li>
            <li>Email marketing to your own opt-in list</li>
            <li>Discord servers and trading communities (following their rules)</li>
            <li>Video content and reviews</li>
          </ul>

          <p className="mt-4">
            <strong className="text-white">4.2 Prohibited Activities:</strong> The following promotional methods are strictly prohibited:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Spam of any kind (email, social media, forums, etc.)</li>
            <li>False, misleading, or deceptive advertising</li>
            <li>Guaranteeing profits or making unrealistic income claims</li>
            <li>Bidding on our brand terms or variations in paid search advertising</li>
            <li>Cookie stuffing or any form of click fraud</li>
            <li>Creating fake reviews or testimonials</li>
            <li>Promoting through illegal or adult content</li>
            <li>Impersonating {BRAND.name} or claiming to be an employee</li>
            <li>Using pop-ups, pop-unders, or malware for promotion</li>
            <li>Self-referrals (referring yourself or using your own code)</li>
          </ul>

          <p className="mt-4">
            <strong className="text-white">4.3 Disclosure Requirements:</strong> You must clearly disclose your affiliate relationship
            when promoting {BRAND.name}, in compliance with FTC guidelines and applicable laws.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">5. Intellectual Property</h2>
          <p>
            <strong className="text-white">5.1 Limited License:</strong> We grant you a limited, non-exclusive, revocable license to
            use our logos, trademarks, and marketing materials solely for the purpose of promoting our services as part of this Program.
          </p>
          <p>
            <strong className="text-white">5.2 Restrictions:</strong> You may not modify our logos or trademarks, or use them in a way
            that suggests endorsement, sponsorship, or affiliation beyond the affiliate relationship.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">6. Term and Termination</h2>
          <p>
            <strong className="text-white">6.1 Term:</strong> This Agreement begins when your affiliate application is approved and
            continues until terminated by either party.
          </p>
          <p>
            <strong className="text-white">6.2 Termination Without Cause:</strong> Either party may terminate this Agreement without
            cause by providing thirty (30) days&apos; written notice. Termination without cause does not affect commissions already
            earned on qualified referrals (as defined in Section 2.3) that have cleared the 30-day commission hold described in
            Section 3.5 prior to the effective date of termination.
          </p>
          <p>
            <strong className="text-white">6.3 Termination for Cause:</strong> We may immediately terminate your participation in the
            Program for cause, including fraud, prohibited promotional activity (Section 4.2), self-referrals, or any other material
            violation of this Agreement. Where commissions were generated through fraudulent or prohibited means, or are otherwise
            subject to reversal under Section 7, those commissions may be withheld or reversed. Earned commissions that are not the
            product of, or tainted by, the conduct giving rise to the termination remain payable under Section 6.4.
          </p>
          <p>
            <strong className="text-white">6.4 Effect of Termination:</strong> Upon termination, all rights granted to you under this
            Agreement (including the license in Section 5) immediately cease. Termination does not extinguish commissions already
            earned on qualified referrals that have cleared the 30-day commission hold prior to termination. Such earned commissions
            remain payable and will be paid out within sixty (60) days of the effective date of termination, subject to the reversal
            and withholding provisions of Sections 6.3 and 7.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">7. Commission Adjustments, Reversals, and Chargebacks</h2>
          <p>
            <strong className="text-white">7.1 Reversal Events:</strong> We reserve the right to reverse or withhold commissions
            in the following circumstances:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>The referred customer receives a refund or initiates a chargeback</li>
            <li>The referral was generated through fraudulent or prohibited means</li>
            <li>The referred customer was an existing customer</li>
            <li>Technical errors resulted in incorrect commission calculation</li>
            <li>Violation of any terms of this Agreement</li>
          </ul>
          <p>
            <strong className="text-white">7.2 How Reversals Are Recovered:</strong> When a commission is reversed (including for
            a chargeback on a referred purchase), the reversed amount is deducted from your current commission balance. If your
            balance is insufficient, the remainder is deducted from future commissions and from pending or future payouts until
            fully recovered. If a payout has already been made on a commission that is later reversed, the reversed amount is
            offset against your next payout(s).
          </p>
          <p>
            <strong className="text-white">7.3 Chargebacks by the Affiliate:</strong> If you initiate a chargeback or payment
            dispute on any of your own purchases with {BRAND.name}, we may immediately suspend or remove you from the
            program, withhold or forfeit unpaid commissions, and disable your discount code, in addition to the remedies in our
            Terms of Service. Program participation is not available to accounts flagged for chargeback abuse.
          </p>
          <p>
            <strong className="text-white">7.4 Pattern Abuse:</strong> A pattern of refunds or chargebacks across your referred
            customers that indicates abusive or coordinated activity is grounds for commission forfeiture and removal from the
            program.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">8. Limitation of Liability</h2>
          <p>
            IN NO EVENT SHALL Pilot Firm BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE
            DAMAGES ARISING OUT OF OR RELATED TO THIS AGREEMENT OR THE PROGRAM, REGARDLESS OF WHETHER SUCH DAMAGES ARE BASED ON
            CONTRACT, TORT, STRICT LIABILITY, OR ANY OTHER THEORY.
          </p>
          <p>
            OUR TOTAL LIABILITY TO YOU FOR ANY CLAIMS ARISING FROM THIS AGREEMENT SHALL NOT EXCEED THE TOTAL COMMISSIONS PAID TO
            YOU IN THE TWELVE (12) MONTHS PRECEDING THE CLAIM.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">9. Independent Contractor</h2>
          <p>
            You are an independent contractor and not an employee, partner, joint venturer, or agent of {BRAND.name}.
            You are not authorized to make any commitments or representations on our behalf.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">10. Confidentiality</h2>
          <p>
            You agree to keep confidential any non-public information disclosed to you in connection with the Program, including
            commission rates, conversion data, and marketing strategies.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">11. Modifications</h2>
          <p>
            We may modify this Agreement, commission rates, or any aspect of the Program from time to time. Any such modification
            applies on a prospective basis only. For material changes (including any reduction to commission rates, the minimum
            payout threshold, or the commission hold period), we will provide at least thirty (30) days&apos; advance notice by
            posting the updated Agreement on our website with a new effective date and, where we have your email address, by email.
          </p>
          <p>
            Changes do not affect commissions already earned on qualified referrals before the change takes effect. Your continued
            participation in the Program after the thirty (30) day notice period for material changes (or after the posted effective
            date for non-material changes) constitutes acceptance of the modified terms. If you do not agree to a change, your remedy
            is to terminate this Agreement under Section 6.2, and any commissions earned before the change took effect remain payable
            under Section 6.4.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">12. Governing Law &amp; Disputes</h2>
          <p>
            This Agreement shall be governed by and construed in accordance with the laws of the <strong>State of [jurisdiction]</strong>, without regard
            to its conflict of law provisions. Any dispute, claim, or controversy arising out of or relating to this Agreement shall be resolved
            individually (and not as a class action) by binding arbitration administered by the American Arbitration Association under its
            Commercial Arbitration Rules. The arbitrator shall have exclusive authority to decide all issues of arbitrability. Any non-arbitrable
            claim shall be brought exclusively in the state or federal courts located in [jurisdiction].
          </p>

          <h2 className="text-xl font-bold text-white mt-8">12A. California Residents - State-Law Addendum</h2>
          <p>
            If your primary residence is in the State of California at the time a dispute arises, the following overrides apply to
            Section 12 to the extent California law would otherwise require:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong className="text-white">Choice of law (CoL override).</strong> California law governs any claim that California public policy treats as non-waivable, including but not limited to claims under the California Consumers Legal Remedies Act, the Unfair Competition Law (Bus. &amp; Prof. Code &sect; 17200), and the California Privacy Rights Act.</li>
            <li><strong className="text-white">Public-injunctive relief carve-out (McGill v. Citibank).</strong> Notwithstanding the arbitration agreement and class-action waiver above, you retain the right to seek public injunctive relief in a California court of competent jurisdiction. Nothing in this Agreement is intended to waive that right, and any clause that would have that effect is severable as to California residents only, without invalidating the rest of the arbitration agreement.</li>
            <li><strong className="text-white">Forum.</strong> California residents may bring a claim that is not subject to arbitration in either the state or federal courts located in [jurisdiction] or in the California county where they reside.</li>
            <li><strong className="text-white">Privacy rights.</strong> California residents have the rights described in our <Link href="/legal/privacy" className="text-primary hover:underline">Privacy Policy</Link>, including the right to know, delete, correct, and limit the use of sensitive personal information, and the right to opt out of any sale or sharing of personal information for cross-context behavioral advertising.</li>
          </ul>

          <h2 className="text-xl font-bold text-white mt-8">13. Entire Agreement</h2>
          <p>
            This Agreement constitutes the entire agreement between you and {BRAND.name} regarding the subject matter
            hereof and supersedes all prior or contemporaneous understandings, agreements, or representations.
          </p>

          <h2 className="text-xl font-bold text-white mt-8">14. Contact</h2>
          <p>
            For questions about this Agreement or the Affiliate Program, contact us at:
          </p>
          <p className="mt-2">
            <strong className="text-white">Email:</strong> {BRAND.affiliates}
          </p>

          <div className="mt-12 p-6 bg-dark-700 rounded-lg">
            <p className="text-white font-semibold mb-2">Summary of Key Terms:</p>
            <ul className="list-disc pl-6 space-y-1 text-sm">
              <li>10% commission on actual payment amount (after discounts)</li>
              <li>First purchase only (no recurring commissions)</li>
              { }
              <li>$300 minimum payout threshold</li>
              <li>On-demand payouts (processed within 1-3 business days of request)</li>
              <li>30-day commission hold period</li>
              <li>30-day cookie duration</li>
              <li>Must disclose affiliate relationship</li>
              <li>No spam or misleading promotions</li>
            </ul>
          </div>
        </div>

        <div className="mt-12 text-center">
          <Link href="/affiliates" className="btn btn-primary">
            Join Affiliate Program
          </Link>
        </div>

        <LegalEntityFooter />
      </div>
    </div>
  )
}
