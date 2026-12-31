import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import CheckoutV4 from '@/components/checkout-v4/CheckoutV4'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

export const metadata: Metadata = {
  title: SALES_DISABLED ? 'Demo checkout' : 'Checkout',
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function CheckoutV4Page() {
  if (!SALES_DISABLED) return <Suspense fallback={null}><CheckoutV4 /></Suspense>
  return (
    <main className="min-h-screen bg-[#060608] px-4 py-16 text-white sm:py-24">
      <section className="mx-auto max-w-xl rounded-3xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl sm:p-12">
        <Link href="/" aria-label={`${BRAND.name} home`} className="inline-flex">
          { }
          <img src="/pilot-logo-white.png" alt={BRAND.name} className="h-10 w-auto" />
        </Link>
        <p className="mt-10 text-xs font-bold uppercase tracking-[0.24em] text-[#ff6384]">
          Purchases closed
        </p>
        <h1 className="mt-4 text-3xl font-black tracking-tight sm:text-4xl">
          New Purchases Unavailable
        </h1>
        <p className="mt-5 text-base leading-7 text-white/65">
          Purchases are disabled in this environment. No payment can be submitted from this checkout.
        </p>
        <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
          <Link
            href="/login"
            className="rounded-xl bg-[#dc143c] px-6 py-3 font-bold text-white transition-colors hover:bg-[#b91032]"
          >
            Existing Customer Login
          </Link>
          <Link
            href="/"
            className="rounded-xl border border-white/15 px-6 py-3 font-bold text-white/80 transition-colors hover:bg-white/[0.06]"
          >
            Return Home
          </Link>
        </div>
      </section>
    </main>
  )
}
