import { BRAND } from '@/config/brand'

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getPayoutCertificateByToken } from '@/lib/db'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Verify Payout Certificate',
  description: `Verify the authenticity of a ${BRAND.name} payout certificate.`,
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

function formatAmount(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  } catch {
    return iso
  }
}

export default async function VerifyCertPage({ params }: { params: { token: string } }) {
  const cert = await getPayoutCertificateByToken(params.token)
  if (!cert) notFound()

  const isRevoked = !!cert.revokedAt

  const isPerPayout = !!cert.payoutRequestId
  const certHeading = isPerPayout ? 'Payout Certificate' : 'Lifetime Payout Certificate'
  const amountLabel = isPerPayout ? 'Payout amount' : 'Lifetime Payouts'

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 dark:from-slate-950 dark:to-slate-900 py-12 px-4">
      <div className="max-w-2xl mx-auto">
        <div className="text-center mb-8">
          <Link href={BRAND.siteUrl} className="inline-flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            <span style={{ color: '#DC143C' }}>PILOT</span>
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">FUTURES FUNDING</span>
          </Link>
        </div>

        {isRevoked ? (
          <div className="rounded-2xl border-2 border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-8 text-center">
            <div className="text-5xl mb-3">⚠️</div>
            <h1 className="text-2xl font-bold text-red-800 dark:text-red-200 mb-2">Certificate Revoked</h1>
            <p className="text-sm text-red-700 dark:text-red-300">
              This certificate was issued but has since been revoked by {BRAND.name}. If you believe this is in error, contact support.
            </p>
          </div>
        ) : cert.isTest ? (
          <div className="rounded-2xl border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-8 text-center">
            <div className="text-5xl mb-3">⚠️</div>
            <h1 className="text-2xl font-bold text-amber-900 dark:text-amber-200 mb-2">Test / Sample Certificate</h1>
            <p className="text-sm text-amber-800 dark:text-amber-300">
              This is a test or sample certificate. <strong>It does not represent a real payout</strong> from {BRAND.name} and no money has changed hands. Real payout certificates are issued only to verified traders after a paid withdrawal.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border-2 border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
            <div className="px-6 py-4 bg-emerald-50 dark:bg-emerald-950/30 border-b border-emerald-200 dark:border-emerald-800 flex items-center gap-3">
              <div className="flex-shrink-0 w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center font-bold text-lg">
                ✓
              </div>
              <div>
                <div className="text-xs uppercase tracking-wider font-semibold text-emerald-700 dark:text-emerald-300">
                  Verified by {BRAND.name}
                </div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {certHeading}
                </h1>
              </div>
            </div>

            <div className="p-8 space-y-6">
              <div>
                <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Trader</div>
                <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">{cert.traderName}</div>
              </div>

              <div>
                <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">{amountLabel}</div>
                <div className="text-4xl font-bold" style={{ color: '#DC143C' }}>{formatAmount(cert.lifetimeAmount)}</div>
                {cert.localAmount != null && cert.localCurrency && cert.localCurrency.toUpperCase() !== 'USD' && (
                  <div className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                    Approximately {cert.localAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {cert.localCurrency.toUpperCase()} at the rate when issued
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-6 pt-4 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Issued</div>
                  <div className="text-sm font-medium text-slate-700 dark:text-slate-200">{formatDate(cert.issuedAt)}</div>
                </div>
                <div>
                  <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Certificate ID</div>
                  <div className="text-sm font-mono text-slate-700 dark:text-slate-200">{cert.id}</div>
                </div>
              </div>
            </div>
          </div>
        )}

        <p className="text-center text-xs text-slate-500 dark:text-slate-400 mt-8">
          Every payout certificate issued by {BRAND.name} has a unique verification QR code.
          <br />
          Scan the printed code to confirm authenticity at{' '}
          <Link href={BRAND.siteUrl} className="hover:underline" style={{ color: '#DC143C' }}>
            {BRAND.domain}
          </Link>.
        </p>
      </div>
    </div>
  )
}
