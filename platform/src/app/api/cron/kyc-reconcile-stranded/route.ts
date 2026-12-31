import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  applyIdenfyKycWebhookForCurrentSession,
  bindUserIdenfyClientIdForCurrentSession,
  createKycLog,
  ensureSchema,
  listStrandedIdenfyKycSessions,
  releaseIdenfyKycSessionOnRetirement,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import {
  fetchIdenfySessionStatus,
  isIdenfyClientIdForUser,
  isIdenfyConfigured,
  summarizeIdenfyRejection,
} from '@/lib/kyc'
import { deliverKycTerminalSideEffectsForSessionUnderLease } from '@/lib/kyc-terminal-side-effects'
import { sendOpsAlert } from '@/lib/ops-alert'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MIN_AGE_MINUTES = 20

const MAX_PER_RUN = 40

const ALERT_AGE_HOURS = 6

const STALL_MARKER_EVENT = 'idenfy.session_stalled'

const STALL_ALERT_EVENT = 'idenfy.session_stalled.alerted'

const STALL_RECHECK_HOURS = 6

const STALL_ALERT_AGE_HOURS = 48

const CANDIDATE_WINDOW = MAX_PER_RUN * 5

async function loadStallMarkers(scanRefs: string[], withinHours: number): Promise<Set<string>> {
  if (scanRefs.length === 0) return new Set<string>()
  try {
    const { rows } = await sql.query(
      `SELECT DISTINCT provider_id
         FROM kyc_logs
        WHERE event_type = $1
          AND provider_id = ANY($2::text[])
          AND created_at > NOW() - ($3 || ' hours')::interval`,
      [STALL_MARKER_EVENT, scanRefs, String(Math.max(1, Math.trunc(withinHours)))],
    )
    return new Set(rows.map((r: any) => String(r.provider_id)))
  } catch (err: any) {
    console.warn('[cron/kyc-reconcile] stall-marker lookup failed:', err?.message ?? err)
    return new Set<string>()
  }
}

async function hasStallAlert(scanRef: string): Promise<boolean> {
  try {
    const { rows } = await sql.query(
      `SELECT 1 FROM kyc_logs WHERE event_type = $1 AND provider_id = $2 LIMIT 1`,
      [STALL_ALERT_EVENT, scanRef],
    )
    return rows.length > 0
  } catch (err: any) {
    console.warn('[cron/kyc-reconcile] stall-alert lookup failed:', err?.message ?? err)
    return false
  }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  if (!isIdenfyConfigured()) {
    return NextResponse.json({ ok: true, skipped: 'idenfy_not_configured' })
  }

  const tally = {
    scanned: 0,
    approved: 0,
    rejected: 0,
    inReview: 0,
    released: 0,
    stillPending: 0,
    deprioritized: 0,
    lookupFailed: 0,
    raced: 0,
  }

  try {
    await ensureSchema()

    const candidates = await listStrandedIdenfyKycSessions(MIN_AGE_MINUTES, CANDIDATE_WINDOW)
    const markedStalled = await loadStallMarkers(candidates.map(c => c.scanRef), STALL_RECHECK_HOURS)
    const fresh = candidates.filter(c => !markedStalled.has(c.scanRef))
    const deferred = candidates.filter(c => markedStalled.has(c.scanRef))

    const stranded = [...fresh, ...deferred].slice(0, MAX_PER_RUN)
    tally.scanned = stranded.length
    tally.deprioritized = candidates.length - stranded.length

    let oldestStalled: {
      userId: string
      scanRef: string
      submittedAt: string | null
      overall: string
    } | null = null

    const newlyStalled: { userId: string; scanRef: string; overall: string }[] = []

    for (const row of stranded) {
      let vendor
      try {
        vendor = await fetchIdenfySessionStatus(row.scanRef)
      } catch (err: any) {
        console.error(`[cron/kyc-reconcile] status lookup failed for ${row.userId}:`, err?.message)
        tally.lookupFailed++
        continue
      }

      if (!vendor?.overall) {
        tally.lookupFailed++
        continue
      }

      const overall = vendor.overall.toUpperCase()
      const vendorClientId = String(vendor.clientId ?? '').trim()
      if (!isIdenfyClientIdForUser(vendorClientId, row.userId)) {
        console.error(
          `[cron/kyc-reconcile] refusing to reconcile ${row.userId}: vendor client identity is missing or invalid`,
        )
        tally.lookupFailed++
        continue
      }

      const RETIREMENT = ['EXPIRED', 'EXPIRED-DELETED', 'DELETED', 'ARCHIVED']
      if (RETIREMENT.includes(overall)) {
        try {
          const released = await withKycSessionSideEffectLease(row.userId, async () => {

            const bound = await bindUserIdenfyClientIdForCurrentSession({
              userId: row.userId,
              scanRef: row.scanRef,
              clientId: vendorClientId,
            })
            if (!bound) return false
            return releaseIdenfyKycSessionOnRetirement(row.userId, row.scanRef)
          })
          if (released) tally.released++
          else tally.raced++
          await createKycLog({
            userId: row.userId,
            provider: 'idenfy',
            providerId: row.scanRef,
            eventType: `${overall}.reconciled`,
            status: released ? 'released' : 'stale',
            performedBy: 'system',
            details: { overall, source: 'cron_reconcile', sessionReleased: released },
          }).catch(() => {})
        } catch (err: any) {

          if (err?.constraint === 'ck_kyc_reset_payout_rail_guard') {
            console.warn(`[cron/kyc-reconcile] release blocked by payout rail guard: ${row.userId}`)
          } else {
            console.error(`[cron/kyc-reconcile] release failed for ${row.userId}:`, err?.message)
          }
          tally.lookupFailed++
        }
        continue
      }

      const RECONCILABLE: Record<string, 'approved' | 'rejected' | 'in_review'> = {
        APPROVED: 'approved',
        DENIED: 'rejected',
        SUSPECTED: 'in_review',
      }
      const status = RECONCILABLE[overall]
      const alreadyInReview = status === 'in_review'
        && String(row.kycStatus ?? '').toLowerCase() === 'in_review'
      if (!status || alreadyInReview) {
        tally.stillPending++

        if (!oldestStalled) {
          oldestStalled = {
            userId: row.userId,
            scanRef: row.scanRef,
            submittedAt: row.submittedAt,
            overall,
          }
        }
        if (!markedStalled.has(row.scanRef)) {
          newlyStalled.push({ userId: row.userId, scanRef: row.scanRef, overall })
        }
        continue
      }

      try {
        const applied = await withKycSessionSideEffectLease(row.userId, async () => {
          const identityBound = await bindUserIdenfyClientIdForCurrentSession({
            userId: row.userId,
            scanRef: row.scanRef,
            clientId: vendorClientId,
          })
          if (!identityBound) return false
          const ok = await applyIdenfyKycWebhookForCurrentSession({
            userId: row.userId,
            scanRef: row.scanRef,
            status,
            approvedAt: status === 'approved' ? new Date().toISOString() : null,
            rejectedReason: status === 'rejected'
              ? (summarizeIdenfyRejection(vendor as any) || 'Verification denied')
              : status === 'in_review'
                ? (summarizeIdenfyRejection(vendor as any) || 'SUSPECTED')
                : null,
            submittedAt: status === 'in_review'
              ? (row.submittedAt || new Date().toISOString())
              : null,

            auditPayload: {
              overall,
              final: true,
              autoDocument: vendor.autoDocument,
              autoFace: vendor.autoFace,
              manualDocument: vendor.manualDocument,
              manualFace: vendor.manualFace,
              mismatchTags: vendor.mismatchTags,
              suspicionReasons: vendor.suspicionReasons,
              fraudTags: vendor.fraudTags,
              reconciledBy: 'cron_reconcile',
            },
          })
          if (!ok) return false
          if (status !== 'in_review') {

            await deliverKycTerminalSideEffectsForSessionUnderLease(row.userId, row.scanRef)
              .catch((e: any) => console.error(
                '[cron/kyc-reconcile] side-effect delivery deferred:', e?.message ?? e,
              ))
          }
          return true
        })

        if (!applied) {

          tally.raced++
          continue
        }
        if (status === 'approved') tally.approved++
        else if (status === 'rejected') tally.rejected++
        else tally.inReview++
        console.log(
          `[cron/kyc-reconcile] user=${row.userId} scanRef=${row.scanRef} `
          + `pulled ${overall} -> ${status} (webhook never delivered it)`,
        )
      } catch (err: any) {
        console.error(`[cron/kyc-reconcile] apply failed for ${row.userId}:`, err?.message)
        tally.lookupFailed++
      }
    }

    const healed = tally.approved + tally.rejected + tally.inReview + tally.released
    if (healed > 0) {

      const oldest = candidates[0]?.submittedAt
      const oldestHours = oldest
        ? (Date.now() - Date.parse(oldest)) / 3_600_000
        : 0
      if (oldestHours >= ALERT_AGE_HOURS) {
        await sendOpsAlert({
          key: 'idenfy-webhook-delivery-degraded',
          title: 'iDenfy webhook delivery looks DOWN',
          body: `Reconciled ${healed} verdict(s) the webhook never delivered; oldest `
            + `stranded session is ${oldestHours.toFixed(1)}h old. Check the iDenfy `
            + 'dashboard: webhook enabled, callback URL, signing key.',
        }).catch(() => {})
      }
    }

    const stalled = oldestStalled
    if (stalled?.submittedAt) {
      const stalledHours = (Date.now() - Date.parse(stalled.submittedAt)) / 3_600_000
      if (stalledHours >= STALL_ALERT_AGE_HOURS && !(await hasStallAlert(stalled.scanRef))) {
        await sendOpsAlert({
          key: `idenfy-session-stalled-at-vendor:${stalled.scanRef}`,
          title: 'iDenfy session stalled at the vendor',
          body: `A verification has sat at vendor status ${stalled.overall} for `
            + `${stalledHours.toFixed(1)}h with no verdict (${tally.stillPending} stalled this tick). `
            + 'ACTIVE means the trader never finished the link and should be re-invited; '
            + 'REVIEWING means iDenfy manual review is backed up; '
            + 'SUSPECTED means the existing provider case still needs adjudication. '
            + 'No verdict is ever synthesised for these.',
          context: {
            userId: stalled.userId,
            scanRef: stalled.scanRef,
            overall: stalled.overall,
            ageHours: stalledHours.toFixed(1),
            stalledThisTick: tally.stillPending,
          },
        }).catch(() => {})
        await createKycLog({
          userId: stalled.userId,
          provider: 'idenfy',
          providerId: stalled.scanRef,
          eventType: STALL_ALERT_EVENT,
          performedBy: 'system',
          details: {
            overall: stalled.overall,
            ageHours: Number(stalledHours.toFixed(1)),
            source: 'cron_reconcile',
          },
        }).catch(() => {})
      }
    }

    for (const marker of newlyStalled) {
      await createKycLog({
        userId: marker.userId,
        provider: 'idenfy',
        providerId: marker.scanRef,
        eventType: STALL_MARKER_EVENT,
        performedBy: 'system',
        details: { overall: marker.overall, source: 'cron_reconcile' },
      }).catch(() => {})
    }

    console.log(
      `[cron/kyc-reconcile] scanned=${tally.scanned} approved=${tally.approved} `
      + `rejected=${tally.rejected} inReview=${tally.inReview} released=${tally.released} `
      + `stillPending=${tally.stillPending} deprioritized=${tally.deprioritized} `
      + `raced=${tally.raced} failed=${tally.lookupFailed}`,
    )
    return NextResponse.json({ ok: true, ...tally })
  } catch (error: any) {
    console.error('[cron/kyc-reconcile] run failed:', error?.message ?? error)
    return NextResponse.json({ ok: false, error: 'run-failed', ...tally })
  }
}
