import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export const dynamic = 'force-static'

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Privacy Policy</h1>
        <p className="text-gray-600 mb-8">Last Updated: May 28, 2026</p>

        <div className="prose prose-slate max-w-none space-y-8">
          <section>
            <h2 className="text-2xl font-semibold mb-4">1. Information We Collect</h2>
            <p className=" mb-4">We collect information you provide directly to us, including:</p>
            <ul className="list-disc pl-6  space-y-2">
              <li>Name and contact information (email, phone number)</li>
              <li>Date of birth</li>
              <li>Residential address and country of residence</li>
              <li>Payment information (card data is tokenized by Authorize.net — we never store full card numbers)</li>
              <li>Trading account data and activity (trades, balances, P&amp;L, account status) from Volumetrica</li>
              <li>Identity verification documents (government ID, selfie, proof of address) collected for KYC compliance via iDenfy</li>
              <li>Bank account or wire details when you request a payout (processed by Mercury for U.S. recipients, Wise for international)</li>
              <li>Discord username and ID if you link Discord to your trader account</li>
              <li>Support messages you send via Discord, email, or the in-app support channel</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. Identity Verification (KYC)</h2>
            <p className=" mb-4">
              To comply with financial regulations and prevent fraud, we collect additional information
              for identity verification before processing payouts. KYC is performed through our verification
              partner iDenfy, which collects:
            </p>
            <ul className="list-disc pl-6  space-y-2">
              <li>Full legal name and date of birth</li>
              <li>Government-issued photo ID (passport, driver&apos;s license, or national ID card)</li>
              <li>A live selfie matched against the ID photo</li>
              <li>Complete residential address (with proof of address documents where required)</li>
              <li>Phone number and country of residence</li>
            </ul>
            <p className=" mt-4">
              iDenfy stores the verification documents on their EU-based infrastructure under their own
              privacy policy. We retain only the verification result (pass/fail, decision metadata)
              and the minimum supporting fields required for our regulatory recordkeeping obligations.
              This information is used solely for identity verification, fraud prevention, and compliance.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. How We Use Your Information</h2>
            <p className=" mb-4">We use the information we collect to:</p>
            <ul className="list-disc pl-6  space-y-2">
              <li>Provide, maintain, and improve our services</li>
              <li>Process transactions and send related information</li>
              <li>Verify your identity for payout processing</li>
              <li>Send technical notices, account credentials, and support messages</li>
              <li>Respond to your comments, support tickets, and questions</li>
              <li>Monitor and analyze trading activity for rules compliance and payout eligibility</li>
              <li>Detect and prevent fraud, abuse, and prohibited trading patterns</li>
              <li>Comply with legal, regulatory, and tax-reporting requirements</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. Information Sharing</h2>
            <p className="">
              We do not sell, trade, or rent your personal information to third parties. We share
              the minimum information necessary with the following service providers so they can
              perform their specific function: Authorize.net and InstaSettle (payment processing),
              Volumetrica (trading platform and account provisioning), iDenfy (KYC verification),
              Mercury and Wise (payouts), Resend (transactional email), and the Anthropic API
              (AI-assisted support replies and compliance evaluation — see Section 9). We may
              also disclose information when required by law, court order, or to protect our legal
              rights.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. Data Security</h2>
            <p className="">
              We implement industry-standard security measures to protect your personal information.
              Card data never touches our servers — it is tokenized inside the browser by Authorize.net&apos;s
              Accept.js and we receive only an opaque nonce, keeping us within the lowest-scope PCI DSS
              tier (SAQ-A). KYC documents are stored by iDenfy under EU GDPR-compliant infrastructure.
              All data in transit is encrypted via TLS, and sensitive credentials (API keys, JWT secrets,
              payout-banking tokens) are held in encrypted environment storage and never committed to
              source control.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Data Retention</h2>
            <p className="">
              We retain your personal information for as long as your account is active or as needed
              to provide services. KYC records, payout records, and trading-activity records are
              retained for the period required by anti-money-laundering and tax-reporting regulations
              (typically five to seven years) even after account closure. Trading credentials,
              transient session data, and AI-pipeline working data are deleted on a shorter cycle.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Your Rights</h2>
            <p className="">
              You have the right to access, update, or delete your personal information at any time
              through your account settings or by contacting us. You can also request that we
              delete the KYC documents iDenfy holds on your behalf, subject to the regulatory
              retention requirements described in Section 6. Note that certain information must be
              retained for legal compliance even after deletion of your account.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Third-Party Services</h2>
            <p>We use the following third-party services to operate the platform. Each has its own privacy policy governing data usage on their side:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Authorize.net:</strong> Card payment processing (PCI DSS Level 1)</li>
              <li><strong>InstaSettle:</strong> Crypto payment processing</li>
              <li><strong>Volumetrica:</strong> Trading platform, account provisioning, and trade reporting</li>
              <li><strong>iDenfy:</strong> KYC identity verification (EU GDPR-aligned)</li>
              <li><strong>Mercury:</strong> U.S. business banking — used in read-only mode to reconcile incoming revenue and outbound payouts, and as the rail for trader payouts to U.S. bank accounts (with bank-side multi-party approval)</li>
              <li><strong>Wise:</strong> International payouts and currency conversion</li>
              <li><strong>Resend:</strong> Transactional email delivery (account credentials, payout confirmations, support replies)</li>
              <li><strong>Anthropic:</strong> AI models used for compliance evaluation of payout requests, support-reply drafting, and automation. We redact personally-identifiable information (full names, emails, phone numbers, account numbers, addresses) before sending prompts to the Anthropic API — see Section 9.</li>
              <li><strong>Discord:</strong> Community and support channel — only the messages you post in {BRAND.name} Discord servers and your Discord user ID are accessible to us</li>
              <li><strong>Vercel:</strong> Application hosting and Postgres database (U.S. region)</li>
              <li><strong>Upstash:</strong> Redis caching for performance</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">9. AI &amp; Automation</h2>
            <p className=" mb-4">
              We use AI (Anthropic Claude) to operate parts of the platform — specifically:
            </p>
            <ul className="list-disc pl-6  space-y-2">
              <li><strong>Payout compliance evaluation:</strong> When you request a payout, a server-side evaluator applies our published eligibility, drawdown, and conduct rules. AI may help explain the result, but deterministic checks own the compliance decision. Conclusive decisions are automatic. If decision-critical provider or internal evidence is not yet available, the request remains pending and automated recovery retries it; missing evidence is not treated as a violation and does not enter a manual verdict queue. Compliance approval is separate from payment execution. Depending on the selected method and current payment-rail configuration, transfer submission may be automated or completed by authorized staff and may require bank or payment-provider authorization; the evaluator itself does not move money.</li>
              <li><strong>Support replies:</strong> Our Discord support channel may use AI to draft a first reply. AI-only replies handle simple questions; anything involving account state, money, or a policy decision is reviewed or written by a human.</li>
              <li><strong>Operational automation:</strong> Internal jobs (error monitoring, account-state reconciliation, gmail-poll FAQ handling) use AI to triage and propose actions.</li>
            </ul>
            <p className=" mt-4">
              Before any text is sent to the Anthropic API, we run a PII-redaction step that masks
              full names, email addresses, phone numbers, residential addresses, account UUIDs, and
              payment identifiers. Anthropic does not train on inputs sent through their API. We do
              not allow the AI to autonomously move money or change account state — every money-touching
              action requires either a deterministic rule or human approval.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">10. Cookies, Local Storage &amp; Third-Party Tracking</h2>
            <p className="">
              We use a first-party authentication cookie (HTTP-only, secure, SameSite) to keep you
              logged in. Local storage holds non-sensitive UI preferences only.
            </p>
            <p className="mt-3">
              We also load third-party marketing and analytics tools that set cookies and similar
              identifiers on your device when you visit our pages, including:
            </p>
            <ul className="list-disc pl-6 space-y-1 mt-2">
              <li>Meta (Facebook) Pixel — conversion measurement and ad targeting</li>
              <li>Google Ads / Google Tag Manager — conversion measurement and remarketing</li>
              <li>X (Twitter) Pixel — conversion measurement</li>
              <li>Trustpilot — review widget</li>
            </ul>
            <p className="mt-3">
              These vendors may receive information about your visit, including page URL, device
              and browser characteristics, IP address, and (for purchase events) the dollar amount
              of the transaction. Each vendor processes that data under its own privacy policy. You
              can opt out of advertising cookies at any time using your browser's privacy controls,
              or vendor-specific opt-outs (Meta off-Facebook activity controls, Google Ads Settings,
              and similar). California, Colorado, Connecticut, Virginia, Utah, and other state
              privacy-law residents may also exercise opt-out rights under "Do Not Sell or Share My
              Personal Information" — email {BRAND.privacy}.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">11. International Transfers</h2>
            <p className="">
              Our primary hosting is in the United States. KYC documents are processed by iDenfy in
              the EU. Cross-border payouts go through Wise, which routes through their regulated
              entities in the U.K., E.U., and other jurisdictions. By using the service you consent
              to your information being transferred to and processed in these jurisdictions under
              the safeguards described in this policy.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">12. Children</h2>
            <p className="">
              {BRAND.name} is not directed at children under 18 and we do not knowingly
              collect personal information from anyone under 18. If you believe a minor has provided
              us with personal information, please contact us so we can delete it.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">13. Changes to This Policy</h2>
            <p className="">
              We may update this Privacy Policy from time to time. Material changes will be reflected
              in the &quot;Last Updated&quot; date at the top of this page and, where required by law,
              communicated to active users by email.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">14. Contact</h2>
            <p>
              For questions about this Privacy Policy or to exercise any of the rights described in
              Section 7: <a href={BRAND.community} className="text-red-600 hover:underline">{BRAND.name} Discord Support</a>.
            </p>
          </section>

          <div className="mt-12 p-6 bg-blue-50 border border-blue-200 rounded-lg">
            <p className="font-semibold text-blue-900">We are committed to protecting your privacy and ensuring the security of your personal information.</p>
          </div>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
