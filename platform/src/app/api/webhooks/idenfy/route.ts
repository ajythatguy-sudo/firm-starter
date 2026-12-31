import { NextRequest, NextResponse } from 'next/server'
import {
  verifyIdenfyWebhook,
  mapIdenfyStatus,
  summarizeIdenfyRejection,
  extractIdenfyDocNumber,
  hashKycDocNumber,
  isIdenfyClientIdForUser,
} from '@/lib/kyc'
import type { IdenfyWebhookPayload } from '@/lib/kyc'
import {
  applyIdenfyKycWebhookForCurrentSession,
  bindUserIdenfyClientIdForCurrentSession,
  releaseIdenfyKycSessionOnRetirement,
  updateUser,
  createKycLog,
  getUserById,
  getUserByIdenfyClientId,
  isKycEventDuplicate,
  ensureSchema,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import {
  deliverKycTerminalSideEffectsForSession,
  deliverKycTerminalSideEffectsForSessionUnderLease,
} from '@/lib/kyc-terminal-side-effects'

function extractIdenfyDemographics(
  data: Record<string, any> | undefined,
): Record<string, string> {
  if (!data || typeof data !== 'object') return {}
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = data[k]
      if (typeof v === 'string' && v.trim().length > 0) return v.trim()
    }
    return null
  }
  const out: Record<string, string> = {}

  const first = pick('docFirstName', 'firstName', 'doc_first_name')
  const last = pick('docLastName', 'lastName', 'doc_last_name')
  if (first) out.name = first
  if (last) out.surname = last

  const dob = pick('docDob', 'dateOfBirth', 'doc_dob', 'birthDate')
  if (dob) out.dateOfBirth = dob

  const country = pick('docIssuingCountry', 'selectedCountry', 'country', 'docCountry', 'doc_issuing_country')
  if (country) out.country = country

  const address = pick('address', 'docAddress', 'manualAddress', 'doc_address')
  if (address) out.address = address

  const city = pick('city', 'docCity', 'doc_city')
  if (city) out.city = city
  const state = pick('state', 'docState', 'province', 'doc_state')
  if (state) out.state = state
  const postal = pick('postalCode', 'zip', 'docPostalCode', 'postal_code')
  if (postal) out.postalCode = postal

  const phone = pick('phone', 'phoneNumber', 'phone_number')
  if (phone) out.phone = phone
  return out
}

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = await request.text()
    const signature = request.headers.get('idenfy-signature')
      || request.headers.get('Idenfy-Signature')
      || ''

    if (!process.env.IDENFY_WEBHOOK_SIGNING_KEY) {
      console.error('[iDenfy Webhook] IDENFY_WEBHOOK_SIGNING_KEY not configured')
      return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 })
    }
    if (!verifyIdenfyWebhook(body, signature)) {
      console.error('[iDenfy Webhook] Invalid signature')
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }

    let event: IdenfyWebhookPayload
    try {
      event = JSON.parse(body)
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    await ensureSchema()

    const rawClientId = String(event.clientId || '').trim()
    const externalRef = String(event.externalRef || '').trim()

    const legacyUserId = rawClientId.includes('_')
      ? rawClientId.split('_').slice(0, -1).join('_')
      : rawClientId
    const scanRef = String(event.scanRef || '').trim()
    const overall = event.status?.overall
    const final = !!event.final
    const kycStatus = mapIdenfyStatus(overall, final)

    if (!externalRef && !rawClientId) {
      return NextResponse.json({ received: true, note: 'Missing client identity' })
    }

    let user = externalRef ? await getUserById(externalRef) : null
    if (!user && rawClientId) user = await getUserById(rawClientId)
    if (!user && rawClientId) user = await getUserByIdenfyClientId(rawClientId)
    if (!user && legacyUserId && legacyUserId !== rawClientId) {
      user = await getUserById(legacyUserId)
    }
    if (!user) {
      console.error(`[iDenfy Webhook] User not found for clientId=${rawClientId || 'missing'}`)
      return NextResponse.json({ received: true, note: 'User not found' })
    }

    console.log(`[iDenfy Webhook] user=${user.id} scanRef=${scanRef} overall=${overall} final=${final} -> ${kycStatus}`)

    const currentProvider = String(user.kycProvider ?? '').toLowerCase()
    const currentStatus = String(user.kycStatus ?? '').toLowerCase()
    const exactCurrentSession = !!scanRef
      && currentProvider === 'idenfy'
      && user.kycProviderId === scanRef
    if (exactCurrentSession) {
      if (!isIdenfyClientIdForUser(rawClientId, user.id)) {
        console.error(`[iDenfy Webhook] invalid client identity for current session: user=${user.id} scanRef=${scanRef}`)
        return NextResponse.json({ received: true, status: 'identity_mismatch_ignored' })
      }
      const bound = await bindUserIdenfyClientIdForCurrentSession({
        userId: user.id,
        scanRef,
        clientId: rawClientId,
      }).catch((error: any) => {
        console.error('[iDenfy Webhook] client identity bind failed:', error?.message ?? error)
        return false
      })
      if (!bound) {
        console.error(`[iDenfy Webhook] client identity mismatch for current session: user=${user.id} scanRef=${scanRef}`)
        return NextResponse.json({ received: true, status: 'identity_mismatch_ignored' })
      }
    }

    const isExactApprovedReassessment = exactCurrentSession
      && currentStatus === 'rejected'
      && final
      && kycStatus === 'approved'
    if (
      exactCurrentSession
      && ['approved', 'rejected'].includes(currentStatus)
      && !isExactApprovedReassessment
    ) {

      await deliverKycTerminalSideEffectsForSession(user.id, scanRef)
        .catch((error: any) => {
          console.error(
            '[iDenfy Webhook] exact terminal outbox replay deferred:',
            error?.message ?? error,
          )
        })
      return NextResponse.json({
        received: true,
        status: 'terminal_session_replayed',
      })
    }
    if (
      exactCurrentSession
      && currentStatus === 'in_review'
      && String(overall ?? '').toUpperCase() === 'ACTIVE'
    ) {

      return NextResponse.json({
        received: true,
        status: 'out_of_order_state_ignored',
      })
    }
    if (
      !isExactApprovedReassessment
      && (
        !exactCurrentSession
        || !['pending', 'in_review'].includes(currentStatus)
      )
    ) {
      console.warn(
        `[iDenfy Webhook] ignoring stale/non-current session for ${user.id} (scanRef=${scanRef || 'missing'})`,
      )
      return NextResponse.json({ received: true, status: 'stale_session_ignored' })
    }

    if (scanRef) {
      const eventKey = `idenfy:${overall || 'unknown'}:${final ? 'final' : 'partial'}`
      const isDupe = await isKycEventDuplicate(scanRef, eventKey)
      if (isDupe) {
        return NextResponse.json({ received: true, status: 'duplicate' })
      }
    }

    const RETIREMENT_STATUSES = ['EXPIRED', 'EXPIRED-DELETED', 'DELETED', 'ARCHIVED']
    if (RETIREMENT_STATUSES.includes(String(overall || '').toUpperCase())) {
      return await withKycSessionSideEffectLease(user.id, async () => {
        let released = false
        try {
          released = await releaseIdenfyKycSessionOnRetirement(user.id, scanRef)
        } catch (error: any) {

          if (error?.constraint === 'ck_kyc_reset_payout_rail_guard') {
            console.warn(
              `[iDenfy Webhook] session retirement for ${user.id} blocked by payout rail guard; leaving for support`,
            )
            return NextResponse.json({ received: true, status: 'retirement_blocked_payout_on_rail' })
          }
          throw error
        }
        await createKycLog({
          userId: user.id,
          provider: 'idenfy',
          providerId: scanRef,
          eventType: `${overall || 'unknown'}.${final ? 'final' : 'partial'}`,
          status: released ? 'released' : 'stale',
          details: {
            overall: overall ?? null,
            final,
            sessionReleased: released,
          },
        }).catch(err =>
          console.error('[iDenfy Webhook] retirement log write failed:', err?.message),
        )
        console.log(
          `[iDenfy Webhook] session ${overall} for ${user.id}: ${released ? 'attempt released — trader can restart' : 'no-op (session no longer current)'}`,
        )
        return NextResponse.json({
          received: true,
          status: released ? 'session_released' : 'stale_session_ignored',
        })
      })
    }

    return await withKycSessionSideEffectLease(user.id, async () => {
    let rejectionReason: string | null = null
    let approvedAt: string | null = null
    let submittedAt: string | null = null
    if (kycStatus === 'approved') {
      approvedAt = new Date().toISOString()
    } else if (kycStatus === 'rejected') {
      rejectionReason = summarizeIdenfyRejection(event.status) || 'Verification denied'
    } else if (kycStatus === 'in_review') {

      if (String(overall ?? '').toUpperCase() === 'SUSPECTED') {
        rejectionReason = summarizeIdenfyRejection(event.status) || 'SUSPECTED'
      }
      if (!user.kycSubmittedAt) submittedAt = new Date().toISOString()
    }
    const demographics = extractIdenfyDemographics(event.data)
    const documentFingerprint = kycStatus === 'approved'
      ? (() => {
          const document = extractIdenfyDocNumber(event.data)
          return document ? hashKycDocNumber(document) : null
        })()
      : null

    const terminalAuditPayload = {
      overall: overall ?? null,
      final,
      autoDocument: event.status?.autoDocument ?? null,
      autoFace: event.status?.autoFace ?? null,
      manualDocument: event.status?.manualDocument ?? null,
      manualFace: event.status?.manualFace ?? null,
      mismatchTags: event.status?.mismatchTags ?? null,
      suspicionReasons: event.status?.suspicionReasons ?? null,
      fraudTags: event.status?.fraudTags ?? null,
      exactScanReassessment: isExactApprovedReassessment,
    }

    try {
      const applied = await applyIdenfyKycWebhookForCurrentSession({
        userId: user.id,
        scanRef,
        status: kycStatus as 'pending' | 'in_review' | 'approved' | 'rejected',
        approvedAt,
        rejectedReason: rejectionReason,
        submittedAt,
        documentHash: documentFingerprint?.hash ?? null,
        documentLast4: documentFingerprint?.last4 ?? null,
        demographics,
        auditPayload: terminalAuditPayload,
      })
      if (!applied) {
        console.warn(
          `[iDenfy Webhook] session changed before verdict write for ${user.id}; side effects skipped`,
        )
        return NextResponse.json({ received: true, status: 'stale_session_ignored' })
      }
    } catch (err) {
      console.error("[iDenfy Webhook] status write failed for [idenfy/route.ts:296]"
      )
      return NextResponse.json({ received: true, error: 'status-write-failed' })
    }

    const terminal = kycStatus === 'approved' || kycStatus === 'rejected'
    if (!terminal) {

      if (Object.keys(demographics).length > 0) {
        const fillIfEmpty: Record<string, any> = {}
        for (const [key, val] of Object.entries(demographics)) {
          const existing = (user as any)[key]
          if (!existing || (typeof existing === 'string' && existing.trim().length === 0)) {
            fillIfEmpty[key] = val
          }
        }
        if (Object.keys(fillIfEmpty).length > 0) {
          await updateUser(user.id, fillIfEmpty).catch(err =>
            console.error('[iDenfy Webhook] demographic update failed:', err?.message),
          )
        }
      }
      await createKycLog({
        userId: user.id,
        provider: 'idenfy',
        providerId: scanRef,
        eventType: `${overall || 'unknown'}.${final ? 'final' : 'partial'}`,
        status: kycStatus,
        details: {
          ...terminalAuditPayload,

          demographicsApplied: Object.keys(demographics),
        },
      })
    }

    if (terminal) {
      const delivery = await deliverKycTerminalSideEffectsForSessionUnderLease(
        user.id,
        scanRef,
      ).catch((error: any) => {
        console.error(
          '[iDenfy Webhook] durable terminal side-effect delivery deferred:',
          error?.message ?? error,
        )
        return null
      })
      if (delivery?.failed) {
        console.warn(
          `[iDenfy Webhook] ${delivery.failed} terminal side-effect item(s) remain retryable`,
        )
      }
    }

    return NextResponse.json({ received: true })
    })
  } catch (error: any) {

    console.error('[iDenfy Webhook] Handler error:', error)
    return NextResponse.json({ received: true, error: 'internal' })
  }
}
