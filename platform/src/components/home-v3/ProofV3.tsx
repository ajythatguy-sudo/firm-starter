'use client'

import { BRAND } from '@/config/brand'

import { useReveal } from './useReveal'
import PayoutProofsSection from '@/components/PayoutProofsSection'

export default function ProofV3() {
  const { ref, shown } = useReveal<HTMLDivElement>({ threshold: 0.2 })

  return (
    <section id="proof" className="relative px-4 sm:px-6 py-20 sm:py-28 overflow-hidden">
      <style jsx>{`
        /* Recolor the shared (light) PayoutProofsSection for the dark canvas.
           Scoped under .pv3-proof-shell so nothing leaks to the live site. */
        .pv3-proof-shell :global(#payout-proofs) {
          padding-top: 0 !important;
          padding-bottom: 0 !important;
          background: transparent !important;
        }
        /* hide the component's own light header — we render a dark one above */
        .pv3-proof-shell :global(#payout-proofs > .text-center) {
          display: none !important;
        }
        /* the inline <style> block the component injects is harmless; the
           loading skeleton uses a light bg — neutralise it on dark. */
        .pv3-proof-shell :global(.animate-pulse) {
          background: rgba(255, 255, 255, 0.05) !important;
        }
      `}</style>

      <div className="max-w-[1180px] mx-auto min-w-0">
        { }
        <div
          ref={ref}
          className={`rv-armed ${shown ? 'rv-shown' : ''} text-center`}
        >
          { }
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: 0 }}
          >
            Real-money proof
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] sm:text-[44px] leading-[1.04]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Paid out, <span className="hv3-gradient-text">screenshot by screenshot.</span>
          </h2>
          <p
            className="rv-item mt-4 text-[15px] sm:text-[17px] leading-relaxed text-white/65 max-w-[560px] mx-auto"
            style={{ ['--rv-i' as string]: 2 }}
          >
            Real screenshots from real {BRAND.name} traders, mirrored from our Discord.
            Approved payouts settle in 24-48 hours. Tap any to view.
          </p>
        </div>

        { }
        <div
          className={`pv3-proof-shell rv-armed ${shown ? 'rv-shown' : ''} mt-10 overflow-hidden`}
        >
          <div className="rv-item" style={{ ['--rv-i' as string]: 3 }}>
            <PayoutProofsSection />
          </div>
        </div>
      </div>
    </section>
  )
}
