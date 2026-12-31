import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUserByEmail, ensureSchema, createPasswordlessUser, createAuthToken, setPendingAccountGrant, setAccountMarketing, setAccountGrantAudit, logWebhook } from '@/lib/db'
import { verifyGrantPin } from '@/lib/grant-pin'
import { provisionWealthchartsAccount, WealthChartsGrantError } from '@/lib/wealthcharts/grant'
import { sendGrantedAccountWelcomeEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function POST(request: NextRequest) {
  const t0 = Date.now()
  console.log('[api/admin/wealthcharts/grant] POST start')

  const failureCtx: {
    adminEmail?: string
    adminId?: string
    targetEmail?: string
    accountType?: unknown
    accountSize?: unknown
    reason?: string | null
  } = {}
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/wealthcharts/grant] non-admin attempted: [grant/route.ts:33]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json().catch(() => ({}))
    const { email, accountType, accountSize, billingStyle, accountStyle } = body || {}
    failureCtx.adminEmail = admin.email
    failureCtx.adminId = admin.id
    failureCtx.accountType = accountType
    failureCtx.accountSize = accountSize

    const reason: string | null =
      typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
    const relatedOrderId: string | null =
      typeof body?.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null
    failureCtx.reason = reason

    const grantedByName = await verifyGrantPin(body?.grantPin)
    if (!grantedByName) {
      return NextResponse.json({ error: 'grant_pin_required', message: 'A valid personal grant PIN is required to grant an account.' }, { status: 403 })
    }
    if (!reason) {
      return NextResponse.json({ error: 'grant_reason_required', message: 'A reason is required for every granted account.' }, { status: 400 })
    }

    const wantMarketing = body?.isMarketing === true

    if (!email || !accountType || !accountSize) {
      return NextResponse.json({ error: 'Missing required fields: email, accountType, accountSize' }, { status: 400 })
    }
    const validSizes = [25_000, 50_000, 100_000, 150_000]
    if (!validSizes.includes(accountSize)) {
      return NextResponse.json({ error: `accountSize must be one of ${validSizes.join(', ')}` }, { status: 400 })
    }
    const validTypes = ['evaluation', 'funded']
    if (!validTypes.includes(accountType)) {
      return NextResponse.json({ error: `accountType must be one of ${validTypes.join(', ')}` }, { status: 400 })
    }
    const validBillingStyles = ['standard', 'activation', 'instant']
    const resolvedBillingStyle = validBillingStyles.includes(billingStyle) ? billingStyle : 'standard'

    const resolvedStyle = resolvedBillingStyle === 'instant'
      ? 'street'
      : (accountStyle === 'street' ? 'street' : 'track')

    const normalizedEmail = String(email).trim().toLowerCase()
    failureCtx.targetEmail = normalizedEmail
    const user = await getUserByEmail(normalizedEmail)

    if (!user || !user.name || !user.surname) {
      let placeholder = user
      if (!placeholder) {
        try {
          placeholder = await createPasswordlessUser({ email: normalizedEmail, name: '', surname: '' })
        } catch (err: any) {
          if (err?.message === 'Email already registered') {
            placeholder = await getUserByEmail(normalizedEmail)
          }
          if (!placeholder) {
            console.error('[api/admin/wealthcharts/grant] createPasswordlessUser failed:', err?.message)
            return NextResponse.json({ error: 'Failed to create user: ' + (err?.message || 'unknown') }, { status: 500 })
          }
        }
      }
      await setPendingAccountGrant(placeholder.id, {
        accountType: accountType as 'evaluation' | 'funded',
        accountSize: accountSize as 25000 | 50000 | 100000 | 150000,
        billingStyle: resolvedBillingStyle,
        accountStyle: resolvedStyle,
        provider: 'wealthcharts',
        isMarketing: wantMarketing || undefined,
        grantedByEmail: admin.email,
        grantedAt: new Date().toISOString(),
      })

      await logWebhook({
        source: 'admin-account-grant',
        entityId: placeholder.id,
        entityType: 'user',
        statusBefore: 'none',
        statusAfter: 'queued',
        payload: {
          admin: admin.email,
          adminId: admin.id,
          provider: 'wealthcharts',
          targetEmail: placeholder.email,
          accountType,
          accountSize,
          billingStyle: resolvedBillingStyle,
          accountStyle: resolvedStyle,
          deferred: true,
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
          requestedBy: `admin_wc_grant:${admin.email}`,
        })
        await sendGrantedAccountWelcomeEmail({
          to: placeholder.email,
          name: '',
          setPasswordToken: setPwdToken,
          accountType: accountType as 'evaluation' | 'funded',
          accountSize: accountSize as 25000 | 50000 | 100000 | 150000,
          accountStyle: resolvedStyle,
          billingStyle: resolvedBillingStyle,
        })
        emailSent = true
      } catch (err: any) {
        emailError = err?.message ?? 'unknown email error'
        console.error("[api/admin/wealthcharts/grant] deferred welcome email failed (non-fatal, grant queued) [grant/route.ts:150]")
      }
      console.log("[api/admin/wealthcharts/grant] DEFERRED queued for [grant/route.ts:152]")
      return NextResponse.json({
        success: true,
        deferred: true,
        emailSent,
        emailError,
        message: emailSent
          ? `Queued WealthCharts ${accountType} $${Number(accountSize).toLocaleString()} for ${normalizedEmail}. Set-password email sent — the WC account provisions (and WealthCharts emails their login) when they complete signup.`
          : `Queued WealthCharts ${accountType} $${Number(accountSize).toLocaleString()} for ${normalizedEmail}. ⚠️ Set-password email FAILED (${emailError}) — resend manually.`,
      })
    }

    const result = await provisionWealthchartsAccount(user, {
      accountSize: accountSize as 25_000 | 50_000 | 100_000 | 150_000,
      accountType: accountType as 'evaluation' | 'funded',
      billingStyle: resolvedBillingStyle,
      accountStyle: resolvedStyle,

      skipHoldingCap: true,
      requiresAgreement: true,

      giveawayStatus: 'confirmed',
    })

    await logWebhook({
      source: 'admin-account-grant',
      entityId: result.account.id,
      entityType: 'account',
      statusBefore: 'none',
      statusAfter: 'granted',
      payload: {
        admin: admin.email,
        adminId: admin.id,
        provider: 'wealthcharts',
        targetEmail: user.email,
        accountType,
        accountSize,
        billingStyle: resolvedBillingStyle,
        accountStyle: resolvedStyle,
        accountId: result.account.id,
        vendorAccountId: result.vendorAccountId,
        reason,
        relatedOrderId,
        isMarketing: wantMarketing || undefined,
      },
      processed: true,
    }).catch(() => {})

    if (wantMarketing && result.account?.id) {
      await setAccountMarketing(result.account.id, true).catch(() => {})
    }

    if (result.account?.id) {
      await setAccountGrantAudit(result.account.id, grantedByName, reason).catch(() => {})
    }

    console.log("[api/admin/wealthcharts/grant] OK [grant/route.ts:208]")

    return NextResponse.json({
      success: true,
      accountId: result.account.id,
      vendorAccountId: result.vendorAccountId,
      vendorUserId: result.vendorUserId,
      emailSent: result.emailSent,
      emailError: result.emailError,
      message: result.emailSent
        ? `WealthCharts ${accountType} $${Number(accountSize).toLocaleString()} account granted to ${user.email}. Credentials email sent.`
        : `WealthCharts ${accountType} $${Number(accountSize).toLocaleString()} account granted to ${user.email}. ⚠️ Welcome email FAILED (${result.emailError}) — resend manually.`,
    })
  } catch (err: any) {
    if (err instanceof WealthChartsGrantError) {
      const status = err.stage === 'precondition' ? 400 : 500
      console.error(`[api/admin/wealthcharts/grant] WealthChartsGrantError stage=${err.stage}: ${err.message} (vendorAccountId=${err.vendorAccountId ?? 'n/a'}, totalMs=${Date.now() - t0})`)

      if (err.vendorAccountId) {
        await logWebhook({
          source: 'admin-account-grant',
          entityId: err.vendorAccountId,
          entityType: 'user',
          statusBefore: 'none',
          statusAfter: 'failed',
          payload: {
            admin: failureCtx.adminEmail,
            adminId: failureCtx.adminId,
            provider: 'wealthcharts',
            outcome: 'orphaned_vendor_account',
            targetEmail: failureCtx.targetEmail,
            stage: err.stage,
            vendorAccountId: err.vendorAccountId,
            accountType: failureCtx.accountType,
            accountSize: failureCtx.accountSize,
            reason: failureCtx.reason,
          },
          processed: true,
        }).catch(() => {})
      }

      const withId = err.vendorAccountId && err.stage !== 'precondition'
        ? `${err.message} — WealthCharts account ${err.vendorAccountId} may already exist and is NOT linked locally. `
          + 'Do NOT re-grant; reconcile that id first or it becomes a second billable account on the same seat.'
        : err.message
      return NextResponse.json({ error: withId, stage: err.stage, vendorAccountId: err.vendorAccountId }, { status })
    }
    console.error(`[api/admin/wealthcharts/grant] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json({ error: 'Grant failed: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
