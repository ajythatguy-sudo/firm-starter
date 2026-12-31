import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAllPayoutRequestsEnriched,
  getPayoutCertificateByPayoutId,
  getPayoutRequestById,
} from '@/lib/db'
import { issuePayoutCertForPaidPayout } from '@/lib/issue-payout-cert'
import { validatePayoutApprovalRecord } from '@/lib/payout-verdict-binding'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const THROTTLE_MS = 300

async function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function POST(request: NextRequest) {
  const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
  if (rateLimitResult) return rateLimitResult

  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  let body: any = {}
  try { body = await request.json() } catch {   }
  const dryRun = body?.dryRun !== false

  const limit = Math.max(1, Math.min(500, Number(body?.limit) || 200))

  const allPaid = await getAllPayoutRequestsEnriched({ status: 'paid' })

  const oldestFirst = [...allPaid].reverse()

  const report = {
    totalPaidScanned: allPaid.length,
    alreadyHadCert: 0,
    created: 0,
    emailed: 0,
    skippedNoUser: 0,
    skippedMissingPayout: 0,
    skippedIneligible: 0,
    failed: 0,
    items: [] as Array<{
      payoutId: string
      userEmail?: string | null
      status: 'already-had-cert' | 'created' | 'emailed' | 'skipped-no-user' | 'skipped-missing-payout' | 'skipped-ineligible' | 'failed' | 'dry-run-would-issue'
      certId?: string
      error?: string
      localCurrency?: string | null
      localAmount?: number | null
    }>,
  }

  let processed = 0
  for (const enriched of oldestFirst) {
    if (processed >= limit) break
    processed++

    const payoutId: string = enriched.id

    const existing = await getPayoutCertificateByPayoutId(payoutId)
    if (existing) {
      report.alreadyHadCert++
      report.items.push({ payoutId, userEmail: enriched.userEmail, status: 'already-had-cert', certId: existing.id })
      continue
    }

    if (!enriched.userId) {
      report.skippedNoUser++
      report.items.push({ payoutId, status: 'skipped-no-user' })
      continue
    }
    const user = await getUserById(enriched.userId)
    if (!user) {
      report.skippedNoUser++
      report.items.push({ payoutId, status: 'skipped-no-user' })
      continue
    }

    const payout = await getPayoutRequestById(payoutId)
    if (!payout) {
      report.skippedMissingPayout++
      report.items.push({ payoutId, status: 'skipped-missing-payout' })
      continue
    }
    const approval = validatePayoutApprovalRecord({
      payout,
      expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
      allowedStatuses: ['paid'],
    })
    if (!approval.ok) {
      report.skippedIneligible++
      report.items.push({
        payoutId,
        userEmail: user.email,
        status: 'skipped-ineligible',
        error: approval.reason,
      })
      continue
    }

    if (dryRun) {
      report.items.push({ payoutId, userEmail: user.email, status: 'dry-run-would-issue' })
      continue
    }

    try {
      const result = await issuePayoutCertForPaidPayout({
        payout,
        user,
        sendEmail: true,
        isBackfill: true,
      })
      if (!result.cert) {
        report.failed++
        report.items.push({ payoutId, userEmail: user.email, status: 'failed', error: 'createPayoutCertificate returned null' })
        continue
      }
      if (result.created) report.created++
      if (result.emailed) report.emailed++
      report.items.push({
        payoutId,
        userEmail: user.email,
        status: result.emailed ? 'emailed' : 'created',
        certId: result.cert.id,
        localCurrency: result.localCurrency,
        localAmount: result.localAmount,
      })

      await sleep(THROTTLE_MS)
    } catch (err: any) {
      report.failed++
      report.items.push({ payoutId, userEmail: user.email, status: 'failed', error: err?.message })
    }
  }

  console.log("[backfill-payout-certs] admin [backfill-payout-certs/route.ts:148]")

  return NextResponse.json({
    success: true,
    dryRun,
    limit,
    ...report,
  })
}
