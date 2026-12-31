import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById, getUserByEmail,
  createPasswordlessUser, createAuthToken,
  setPendingAccountGrant,
  setAccountMarketing,
  setAccountGrantAudit,
  ensureSchema,
  logWebhook,
  userHasChargebackOrFraudFlag,
} from '@/lib/db'
import { verifyGrantPin } from '@/lib/grant-pin'
import { provisionAccountForUser, GrantAccountError, type GrantBillingStyle, type GrantAccountType } from '@/lib/grant-account'
import { normalizeAccountStyle, type AccountStyle } from '@/lib/volumetrica'
import { sendGrantedAccountWelcomeEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function POST(request: NextRequest) {
  try {

    await ensureSchema()

    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json()
    const { email, accountType, accountSize, billingStyle, accountStyle } = body

    const reason: string | null =
      typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
    const relatedOrderId: string | null =
      typeof body.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null

    const grantedByName = await verifyGrantPin(body.grantPin)
    if (!grantedByName) {
      return NextResponse.json({ error: 'grant_pin_required', message: 'A valid personal grant PIN is required to grant an account.' }, { status: 403 })
    }

    if (!reason) {
      return NextResponse.json({ error: 'grant_reason_required', message: 'A reason is required for every granted account.' }, { status: 400 })
    }

    const wantMarketing = body?.isMarketing === true

    if (!email || !accountType || !accountSize) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const validBillingStyles = ['standard', 'activation', 'instant']
    const finalBillingStyle: GrantBillingStyle = (billingStyle && validBillingStyles.includes(billingStyle))
      ? billingStyle
      : 'standard'

    if (accountStyle !== undefined && accountStyle !== 'track' && accountStyle !== 'street') {
      return NextResponse.json({
        error: `Invalid account style. Must be one of: track, street`,
      }, { status: 400 })
    }

    const finalAccountStyle: AccountStyle = finalBillingStyle === 'instant'
      ? 'street'
      : normalizeAccountStyle(accountStyle)

    const validSizes = [25000, 50000, 100000, 150000]
    if (!validSizes.includes(accountSize)) {
      return NextResponse.json({
        error: `Invalid account size. Must be one of: ${validSizes.map(s => '$' + s.toLocaleString()).join(', ')}`,
      }, { status: 400 })
    }

    const validTypes = ['evaluation', 'funded']
    if (!validTypes.includes(accountType)) {
      return NextResponse.json({
        error: `Invalid account type. Must be one of: ${validTypes.join(', ')}`,
      }, { status: 400 })
    }

    const typedAccountType: GrantAccountType = accountType
    const typedAccountSize = accountSize as 25000 | 50000 | 100000 | 150000

    const existingUser = await getUserByEmail(email)

    if (!existingUser) {
      let placeholder
      try {
        placeholder = await createPasswordlessUser({ email, name: '', surname: '' })
      } catch (err: any) {
        if (err?.message === 'Email already registered') {

          const refetched = await getUserByEmail(email)
          if (refetched) return await handleRegisteredUser(refetched, typedAccountType, typedAccountSize, finalBillingStyle, finalAccountStyle, currentUser, reason, relatedOrderId, wantMarketing, grantedByName)
          return NextResponse.json({ error: 'Failed to create or fetch user' }, { status: 500 })
        }
        console.error('[Grant] createPasswordlessUser failed:', err?.message)
        return NextResponse.json({ error: 'Failed to create user: ' + (err?.message || 'unknown') }, { status: 500 })
      }

      await setPendingAccountGrant(placeholder.id, {
        accountType: typedAccountType,
        accountSize: typedAccountSize,
        billingStyle: finalBillingStyle,
        accountStyle: finalAccountStyle,
        isMarketing: wantMarketing || undefined,
        grantedByEmail: currentUser.email,
        grantedAt: new Date().toISOString(),
      })

      await logWebhook({
        source: 'admin-account-grant',
        entityId: placeholder.id,
        entityType: 'user',
        statusBefore: 'none',
        statusAfter: 'queued',
        payload: {
          admin: currentUser.email,
          adminId: currentUser.id,
          provider: 'volumetrica',
          targetEmail: placeholder.email,
          accountType: typedAccountType,
          accountSize: typedAccountSize,
          billingStyle: finalBillingStyle,
          accountStyle: finalAccountStyle,
          deferred: true,
          grantedBy: grantedByName,
          reason,
          relatedOrderId,
        },
        processed: true,
      }).catch(() => {})

      let emailSent = false
      let emailError: string | undefined
      try {
        const setPwdToken = await createAuthToken({
          userId: placeholder.id,
          source: 'welcome_email',
          expiresInSeconds: 7 * 24 * 60 * 60,
          requestedBy: `admin_grant:${currentUser.email}`,
        })
        await sendGrantedAccountWelcomeEmail({
          to: placeholder.email,
          name: '',
          setPasswordToken: setPwdToken,
          accountType: typedAccountType,
          accountSize: typedAccountSize,
          accountStyle: finalAccountStyle,
          billingStyle: finalBillingStyle,
        })
        emailSent = true
        console.log("[Grant] Queued grant + sent welcome email [grant/route.ts:164]")
      } catch (err: any) {
        emailError = err?.message ?? 'unknown email error'
        console.error("[Grant] Welcome email failed (non-fatal, grant still queued) [grant/route.ts:167]")
      }

      return NextResponse.json({
        success: true,
        deferred: true,
        emailSent,
        emailError,
        message: emailSent
          ? `Queued ${typedAccountType} $${typedAccountSize.toLocaleString()} account for ${email}. Welcome email sent — they'll get the account when they complete signup.`
          : `Queued ${typedAccountType} $${typedAccountSize.toLocaleString()} account for ${email}. ⚠️ Welcome email FAILED to send (${emailError}). Resend manually or check Resend logs.`,
      })
    }

    return await handleRegisteredUser(existingUser, typedAccountType, typedAccountSize, finalBillingStyle, finalAccountStyle, currentUser, reason, relatedOrderId, wantMarketing, grantedByName)
  } catch (error: any) {
    console.error('Grant account error:', error)
    return NextResponse.json({ error: 'Failed to grant account: ' + error.message }, { status: 500 })
  }
}

async function handleRegisteredUser(
  user: Awaited<ReturnType<typeof getUserByEmail>> & {},
  accountType: GrantAccountType,
  accountSize: 25000 | 50000 | 100000 | 150000,
  billingStyle: GrantBillingStyle,
  accountStyle: AccountStyle,
  admin: { id: string; email: string },
  reason: string | null,
  relatedOrderId: string | null,
  isMarketing: boolean = false,
  grantedBy: string | null = null,
): Promise<NextResponse> {

  const standing = await userHasChargebackOrFraudFlag(user!.id)
  const caseFrozen = user!.caseFrozenAt != null
  if (standing.flagged || caseFrozen) {
    return NextResponse.json({
      error: `Grant blocked: this trader has an active fraud/standing flag${caseFrozen ? ' (case frozen)' : ''}. ${standing.reason ?? 'Unfreeze the case first.'}`,
      signals: [...standing.signals, ...(caseFrozen ? ['case_frozen'] : [])],
    }, { status: 409 })
  }

  if (!user!.name || !user!.surname) {
    await setPendingAccountGrant(user!.id, {
      accountType, accountSize, billingStyle, accountStyle,
      isMarketing: isMarketing || undefined,
      grantedByEmail: admin.email,
      grantedAt: new Date().toISOString(),
    })
    await logWebhook({
      source: 'admin-account-grant',
      entityId: user!.id,
      entityType: 'user',
      statusBefore: 'none',
      statusAfter: 'queued',
      payload: {
        admin: admin.email,
        adminId: admin.id,
        provider: 'volumetrica',
        targetEmail: user!.email,
        accountType, accountSize, billingStyle, accountStyle,
        deferred: true,
        grantedBy,
        reason,
        relatedOrderId,
      },
      processed: true,
    }).catch(() => {})
    return NextResponse.json({
      success: true,
      deferred: true,
      message: `User exists but hasn't completed their profile yet — grant re-queued. They'll receive the account when they finish set-password.`,
    })
  }

  try {
    const result = await provisionAccountForUser(user!, { accountType, accountSize, billingStyle, accountStyle })

    await logWebhook({
      source: 'admin-account-grant',
      entityId: result.account?.id ?? user!.id,
      entityType: result.account?.id ? 'account' : 'user',
      statusBefore: 'none',
      statusAfter: 'granted',
      payload: {
        admin: admin.email,
        adminId: admin.id,
        provider: 'volumetrica',
        targetEmail: user!.email,
        accountType, accountSize, billingStyle, accountStyle,
        accountId: result.account?.id,
        volumetricaAccountId: result.volumetricaAccountId,
        reason,
        relatedOrderId,
        isMarketing: isMarketing || undefined,
      },
      processed: true,
    }).catch(() => {})

    if (isMarketing && result.account?.id) {
      await setAccountMarketing(result.account.id, true).catch(() => {})
    }

    if (result.account?.id) {
      await setAccountGrantAudit(result.account.id, grantedBy, reason).catch(() => {})
    }
    const baseMsg = `${accountType === 'funded' ? 'Funded' : 'Evaluation'} account ($${accountSize.toLocaleString()}) with ${billingStyle} billing granted to ${user!.email}`

    const notEnabled = result.vendorEnabled !== true
    return NextResponse.json({
      success: true,
      account: result.account,
      emailSent: result.emailSent,
      emailError: result.emailError,
      vendorEnabled: result.vendorEnabled,
      vendorEnableError: result.vendorEnableError,
      message: notEnabled
        ? `${baseMsg}, but Volumetrica did NOT confirm the account was enabled (${result.vendorEnableError ?? 'unknown'}). `
          + 'The trader cannot trade it and no welcome email was sent. The account is flagged in failed-provisioning — '
          + 'enable it from the Volumetrica admin tools, then resend the welcome email.'
        : result.emailSent
          ? `${baseMsg}. Welcome email sent.`
          : `${baseMsg}. ⚠️ Welcome email FAILED to send (${result.emailError ?? 'unknown'}). Resend manually or check Resend logs.`,
    })
  } catch (err: any) {
    if (err instanceof GrantAccountError) {
      return NextResponse.json({ error: err.message }, { status: 500 })
    }
    throw err
  }
}
