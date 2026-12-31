import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  applyIdenfyKycWebhookForCurrentSession,
  bindUserIdenfyClientIdForCurrentSession,
  getUserById,
  getKycSubmissions,
  updateUser,
  createKycLog,
  ensureSchemaStrict,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import { sendKycApprovedEmail, sendKycRejectedEmail } from '@/lib/email'
import {
  fetchIdenfySessionStatus,
  isIdenfyClientIdForUser,
} from '@/lib/kyc'
import {
  deliverKycTerminalSideEffectsForSessionUnderLease,
} from '@/lib/kyc-terminal-side-effects'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const status = request.nextUrl.searchParams.get('status')
    const { users, counts } = await getKycSubmissions(status)

    return NextResponse.json({ users, counts })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to get KYC submissions' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { userId, action, reason } = await request.json()

    if (!userId || !action) {
      return NextResponse.json({ error: 'Missing userId or action' }, { status: 400 })
    }

    await ensureSchemaStrict()

    if (!['approve', 'reject', 'adjudicate_idenfy'].includes(action)) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }

    const user = await getUserById(userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (action === 'adjudicate_idenfy') {
      const adminReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : ''
      if (adminReason.length < 8) {
        return NextResponse.json(
          { error: 'An adjudication reason of at least 8 characters is required' },
          { status: 400 },
        )
      }

      const scanRef = String(user.kycProviderId ?? '').trim()
      const currentProvider = String(user.kycProvider ?? '').toLowerCase()
      const currentStatus = String(user.kycStatus ?? '').toLowerCase()
      if (
        currentProvider !== 'idenfy'
        || !scanRef
        || !['pending', 'in_review', 'rejected'].includes(currentStatus)
      ) {
        return NextResponse.json(
          { error: 'This action requires an exact current iDenfy scan awaiting synchronization' },
          { status: 409 },
        )
      }

      let vendor
      try {
        vendor = await fetchIdenfySessionStatus(scanRef)
      } catch (error: any) {
        console.error('[KYC Admin] iDenfy status lookup failed:', error?.message ?? error)
        return NextResponse.json(
          { error: 'Could not verify the current scan with iDenfy; no decision was written' },
          { status: 502 },
        )
      }
      if (!vendor) {
        return NextResponse.json(
          { error: 'iDenfy did not return the current scan; no decision was written' },
          { status: 502 },
        )
      }

      const vendorOverall = String(vendor.overall ?? '').toUpperCase()
      const vendorApproved = vendorOverall === 'APPROVED'
        && String(vendor.scanRef ?? '').trim() === scanRef
      if (!vendorApproved) {
        return NextResponse.json(
          {
            error: 'The exact live scan is not APPROVED by iDenfy. Escalate the vendor case; local review cannot override a SUSPECTED or denied result.',
          },
          { status: 409 },
        )
      }
      const vendorClientId = String(vendor.clientId ?? '').trim()
      if (!isIdenfyClientIdForUser(vendorClientId, userId)) {
        return NextResponse.json(
          { error: 'The live scan is attached to an invalid vendor customer identity; no decision was written' },
          { status: 409 },
        )
      }

      const auditPayload = {
        overall: vendorOverall,
        final: true,
        autoDocument: vendor.autoDocument,
        autoFace: vendor.autoFace,
        manualDocument: vendor.manualDocument,
        manualFace: vendor.manualFace,
        mismatchTags: vendor.mismatchTags,
        suspicionReasons: vendor.suspicionReasons,
        fraudTags: vendor.fraudTags,
        adjudicationSource: 'vendor_approved_sync',
        adjudicationReason: adminReason,
        adjudicatedBy: admin.email,
      }

      const outcome = await withKycSessionSideEffectLease(userId, async () => {

        const current = await getUserById(userId)
        if (
          !current
          || String(current.kycProvider ?? '').toLowerCase() !== 'idenfy'
          || String(current.kycProviderId ?? '').trim() !== scanRef
          || !['pending', 'in_review', 'rejected'].includes(
            String(current.kycStatus ?? '').toLowerCase(),
          )
        ) {
          return { applied: false, failedSideEffects: 0 }
        }

        const identityBound = await bindUserIdenfyClientIdForCurrentSession({
          userId,
          scanRef,
          clientId: vendorClientId,
        })
        if (!identityBound) {
          return { applied: false, failedSideEffects: 0 }
        }

        const applied = await applyIdenfyKycWebhookForCurrentSession({
          userId,
          scanRef,
          status: 'approved',
          approvedAt: new Date().toISOString(),
          rejectedReason: null,

          auditPayload,
        })
        if (!applied) return { applied: false, failedSideEffects: 0 }

        await createKycLog({
          userId,
          provider: 'idenfy',
          providerId: scanRef,
          eventType: 'admin_idenfy_approved_sync',
          status: 'approved',
          performedBy: admin.email,
          details: {
            action: 'adjudicate_idenfy',
            reason: adminReason,
            adminId: admin.id,
            adminEmail: admin.email,
            ...auditPayload,
          },
        })

        const delivery = await deliverKycTerminalSideEffectsForSessionUnderLease(
          userId,
          scanRef,
        ).catch((error: any) => {

          console.error(
            '[KYC Admin] adjudication side effects deferred:',
            error?.message ?? error,
          )
          return { failed: 1 }
        })
        return { applied: true, failedSideEffects: delivery.failed }
      })

      if (!outcome.applied) {
        return NextResponse.json(
          { error: 'The iDenfy scan changed before approval; refresh and review the current attempt' },
          { status: 409 },
        )
      }

      return NextResponse.json({
        success: true,
        message: `iDenfy verification approved for ${user.email}`,
        sideEffectsDeferred: outcome.failedSideEffects > 0,
      })
    }

    if (
      String(user.kycProvider ?? '').toLowerCase() === 'idenfy'
      || String(user.kycIdenfyClientId ?? '').trim().length > 0
    ) {
      return NextResponse.json(
        {
          error: 'Provider-backed KYC cannot be manually approved or rejected. Use the exact live iDenfy result and the provider-preserving sync action.',
        },
        { status: 409 },
      )
    }

    if (action === 'approve') {
      const updated = await withKycSessionSideEffectLease(userId, () =>
        updateUser(userId, {
          kycStatus: 'approved',

          kycProvider: 'manual',
          kycProviderId: null as any,
          kycApprovedAt: new Date().toISOString(),
          kycRejectedReason: null as any,
        }),
      )
      if (!updated) throw new Error('Manual KYC approval did not persist')

      await createKycLog({
        userId,
        provider: 'manual',
        eventType: 'admin_manual_approve',
        performedBy: admin.email,
        details: { action: 'approve', adminId: admin.id, adminEmail: admin.email },
      })

      const delivery = await sendKycApprovedEmail(
        user.email,
        user.name,
        undefined,
        { payoutsUnlocked: false },
      )
      if (!delivery.success) {
        console.error("[KYC Admin] approval email failed [kyc/route.ts:280]")
      }

      return NextResponse.json({
        success: true,
        message: `KYC approved for ${user.email}`
      })
    } else {
      if (!reason) {
        return NextResponse.json({ error: 'Rejection reason required' }, { status: 400 })
      }

      const updated = await withKycSessionSideEffectLease(userId, () =>
        updateUser(userId, {
          kycStatus: 'rejected',
          kycProvider: 'manual',
          kycProviderId: null as any,
          kycApprovedAt: null as any,
          kycRejectedReason: reason,
        }),
      )
      if (!updated) throw new Error('Manual KYC rejection did not persist')

      await createKycLog({
        userId,
        provider: 'manual',
        eventType: 'admin_manual_reject',
        performedBy: admin.email,
        details: { action: 'reject', reason, adminId: admin.id, adminEmail: admin.email },
      })

      const delivery = await sendKycRejectedEmail(user.email, user.name, reason)
      if (!delivery.success) {
        console.error("[KYC Admin] rejection email failed [kyc/route.ts:313]")
      }

      return NextResponse.json({
        success: true,
        message: `KYC rejected for ${user.email}`
      })
    }
  } catch (error: any) {
    console.error('KYC admin error:', error)
    return NextResponse.json({ error: 'Failed to process KYC' }, { status: 500 })
  }
}
