import { BRAND } from '@/config/brand'
import Link from 'next/link'
import LegalEntityFooter from '@/components/LegalEntityFooter'

export const dynamic = 'force-static'

export default function AccessibilityPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 py-12 px-4">
      <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-xl p-8 md:p-12">
        <Link href="/" className="text-red-600 hover:underline mb-8 inline-block">← Back to Home</Link>

        <h1 className="text-4xl font-bold mb-4">Accessibility Statement</h1>
        <p className="text-gray-600 mb-8">Last Updated: June 9, 2026</p>

        <div className="prose prose-slate max-w-none space-y-8">
          <section>
            <h2 className="text-2xl font-semibold mb-4">1. Our Commitment</h2>
            <p>
              {BRAND.entity} (operating as &quot;{BRAND.name},&quot; &quot;{BRAND.name},&quot; &quot;we,&quot; &quot;us,&quot; or &quot;our&quot;) is committed to improving digital accessibility and to working toward an experience usable by the widest practical audience, including people who use assistive technologies. We treat accessibility as an ongoing, good-faith effort that improves over time.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">2. Conformance Standard</h2>
            <p>
              We use the <strong>Web Content Accessibility Guidelines (WCAG) 2.2, Level AA</strong>, published by the World Wide Web Consortium (W3C), as our accessibility <strong>target</strong>. WCAG is a technical guideline, not a law; references to it describe a goal we work toward, not a representation of legal compliance.
            </p>
            <p>
              Conformance with WCAG is measured on a spectrum. {BRAND.name} considers itself <strong>partially conformant</strong> and is engaged in ongoing remediation. This statement describes our good-faith efforts and is <strong>not</strong> a representation or warranty that any particular page or feature conforms to any standard at a given moment.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">3. Measures We Take</h2>
            <p>To support accessibility, we work to:</p>
            <ul className="list-disc pl-6 space-y-2">
              <li>Consider accessibility during design and development of our website and dashboard</li>
              <li>Use semantic HTML, descriptive text alternatives, sufficient color contrast, keyboard navigability, and ARIA where appropriate</li>
              <li>Avoid conveying information by color alone and provide text alternatives for charts and trading data where feasible</li>
              <li>Perform periodic automated and manual accessibility checks and remediate issues as they are identified</li>
              <li>Pursue accessibility through the underlying design and code of our site, rather than through third-party accessibility-overlay widgets</li>
            </ul>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">4. Technology &amp; Compatibility</h2>
            <p>
              Our website and dashboard rely on HTML, CSS, and JavaScript and are designed to work with current versions of major web browsers together with common assistive technologies, including screen readers. Accessibility may be reduced on significantly outdated browsers or assistive technologies.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">5. Third-Party &amp; Embedded Content</h2>
            <p>
              Some features are provided or powered by third parties whose accessibility we do not control, including third-party trading-platform and charting interfaces, market-data feeds, embedded community and video widgets, and payment and identity-verification (KYC) providers. We encourage these providers to meet recognized accessibility standards. Where third-party or embedded content is not fully accessible, we will work in good faith to provide the same information, product, or service through an accessible alternative where reasonably practicable.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">6. Feedback &amp; Requesting Assistance</h2>
            <p>
              We genuinely welcome reports of accessibility barriers and treat them as opportunities to improve. If any part of our website or dashboard is not accessible to you, or if you need information or assistance (including registering, purchasing, or using your dashboard) provided through an accessible alternative, please contact us:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li>Email: <a href={`mailto:${BRAND.support}?subject=Accessibility`} className="text-red-600 hover:underline">{BRAND.support}</a> (please include &quot;Accessibility&quot; in the subject line)</li>
              <li><a href={BRAND.community} className="text-red-600 hover:underline">Discord support</a></li>
            </ul>
            <p>
              We will make reasonable efforts to respond to accessibility requests as promptly as practicable, and to work with you in good faith to provide the information or assistance you need through an accessible method. Including the page or feature involved and the assistive technology or browser you are using helps us respond faster.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">7. Review &amp; Updates</h2>
            <p>
              This statement was prepared based on our internal review of our website and dashboard and reflects our status as of the date above. We review this statement at least annually and after significant changes to our website or dashboard, and we update it as our remediation work continues.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">8. Important Notice</h2>
            <p>
              This Accessibility Statement describes our ongoing, good-faith efforts and is provided for informational purposes only. It is <strong>not</strong> a warranty, guarantee, or contractual commitment; it does not create any contractual or legal obligation; and it does not modify our <Link href="/legal/terms" className="text-red-600 hover:underline">Terms of Service</Link> or any agreement between you and {BRAND.name}. Statements about our accessibility efforts are aspirational and subject to change as remediation continues.
            </p>
            <p>
              Nothing in this statement creates, and it shall not be construed to create, any private right of action, third-party beneficiary right, or basis for any claim against {BRAND.name} or its affiliates. This statement should be read together with our <Link href="/legal/terms" className="text-red-600 hover:underline">Terms of Service</Link>, including their governing-law and dispute-resolution provisions.
            </p>
          </section>

          <LegalEntityFooter />
        </div>
      </div>
    </div>
  )
}
