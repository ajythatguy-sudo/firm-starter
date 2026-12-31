import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'
import './legal-skin.css'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'

export default function LegalLayout({ children }: { children: React.ReactNode }) {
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
        <HomeNavV3 />

        <div className="legal-skin">
          <aside className="mx-auto max-w-4xl px-5 pt-8 text-sm text-amber-200" role="note">
            Example policy for a simulated program. Replace this template with approved terms for your operator and jurisdictions before accepting customers.
          </aside>
          {children}
        </div>

        <FooterV3 />
      </div>
    </div>
  )
}
