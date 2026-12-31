import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  ensureSchema, getUserByEmail, setAccountGrantAudit, logWebhook,
  userHasChargebackOrFraudFlag,
} from '@/lib/db'
import {
  provisionAccountForUser, GrantAccountError,
  type GrantBillingStyle, type GrantAccountType,
} from '@/lib/grant-account'
import { provisionWealthchartsAccount, WealthChartsGrantError } from '@/lib/wealthcharts/grant'
import { canonicalCheckoutProvider } from '@/lib/checkout-provider-canonicalization'
import { normalizeAccountStyle, type AccountStyle } from '@/lib/volumetrica'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT, user.id)
  if (rl) return rl

  let body: any
  try {
    body = await request.json()
  } catch {
    return supportJson({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const accountType = body?.accountType
  const accountSize = body?.accountSize
  const billingStyle = body?.billingStyle
  const accountStyle = body?.accountStyle

  const rawProvider = body?.provider
  const provider = rawProvider === undefined || rawProvider === null || rawProvider === ''
    ? 'volumetrica'
    : canonicalCheckoutProvider(rawProvider)
  const reason: string | null =
    typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
  const relatedOrderId: string | null =
    typeof body?.relatedOrderId === 'string' && body.relatedOrderId.trim()
      ? body.relatedOrderId.trim().slice(0, 100)
      : null

  const audit = async (
    result: 'success' | 'failure' | 'denied',
    detail: string,
    targetUserId?: string | null,
    targetAccountId?: string | null,
  ) =>
    logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.account_grant',
      targetUserId: targetUserId ?? null,
      targetEmail: email || null,
      targetAccountId: targetAccountId ?? null,
      result,
      ...(result === 'success' ? { detail } : { failureReason: detail }),
    })

  try {
    await ensureSchema()

    const grantedByName = await verifyGrantPin(body?.grantPin)
    if (!grantedByName) {
      await audit('denied', 'invalid_or_missing_grant_pin')
      return supportJson(
        { error: 'A valid personal grant PIN is required to grant an account.', gate: 'grant_pin_required' },
        { status: 403 },
      )
    }

    if (!reason) {
      return supportJson(
        { error: 'A reason is required for every granted account.' },
        { status: 400 },
      )
    }
    if (!email || !accountType || !accountSize) {
      return supportJson({ error: 'Missing required fields (email, accountType, accountSize)' }, { status: 400 })
    }

    const validBillingStyles = ['standard', 'activation', 'instant']
    const finalBillingStyle: GrantBillingStyle =
      billingStyle && validBillingStyles.includes(billingStyle) ? billingStyle : 'standard'

    if (accountStyle !== undefined && accountStyle !== 'track' && accountStyle !== 'street') {
      return supportJson({ error: 'Invalid account style. Must be one of: track, street' }, { status: 400 })
    }

    const finalAccountStyle: AccountStyle = finalBillingStyle === 'instant'
      ? 'street'
      : normalizeAccountStyle(accountStyle)

    if (provider === null) {
      await audit('failure', `unknown_provider: ${String(rawProvider).slice(0, 40)}`)
      return supportJson(
        { error: 'Unknown platform. Must be one of: volumetrica (DeepCharts), wealthcharts.' },
        { status: 400 },
      )
    }
    if (provider === 'tradesea') {

      await audit('denied', 'provider_tradesea_not_available_to_support')
      return supportJson(
        {
          error: 'Tradesea accounts cannot be granted from the support portal. Tradesea is still '
            + 'pre-release and its grant path is admin-only — escalate to an admin.',
        },
        { status: 409 },
      )
    }

    const validSizes = [25000, 50000, 100000, 150000]
    if (!validSizes.includes(accountSize)) {
      return supportJson(
        { error: `Invalid account size. Must be one of: ${validSizes.map(s => '$' + s.toLocaleString()).join(', ')}` },
        { status: 400 },
      )
    }
    const validTypes = ['evaluation', 'funded']
    if (!validTypes.includes(accountType)) {
      return supportJson({ error: `Invalid account type. Must be one of: ${validTypes.join(', ')}` }, { status: 400 })
    }

    const trader = await getUserByEmail(email)
    if (!trader) {
      await audit('failure', 'target_not_registered')
      return supportJson(
        { error: 'This email has no registered Pilot account. Grants to unregistered emails are admin-only — escalate to an admin.' },
        { status: 404 },
      )
    }
    if (!trader.name || !trader.surname) {
      await audit('failure', 'target_profile_incomplete', trader.id)
      return supportJson(
        { error: 'This trader has not completed their profile (missing name), so the trading vendor would reject the account. Escalate to an admin for a deferred grant.' },
        { status: 409 },
      )
    }

    const standing = await userHasChargebackOrFraudFlag(trader.id)
    const caseFrozen = trader.caseFrozenAt != null
    if (standing.flagged || caseFrozen) {
      const signals = [...standing.signals, ...(caseFrozen ? ['case_frozen'] : [])]
      await audit('denied', `target_flagged: ${signals.join(',')}`, trader.id)
      return supportJson(
        { error: 'This trader has an active fraud or account-standing flag (chargeback, purchase block, or case freeze). Granting is blocked — escalate to an admin.' },
        { status: 409 },
      )
    }

    let accountId: string | null = null
    let vendorAccountId: string | null = null
    let emailSent = false

    if (provider === 'wealthcharts') {

      const wc = await provisionWealthchartsAccount(trader, {
        accountType: accountType as 'evaluation' | 'funded',
        accountSize: accountSize as 25000 | 50000 | 100000 | 150000,
        billingStyle: finalBillingStyle,
        accountStyle: finalAccountStyle,

        skipHoldingCap: true,
        requiresAgreement: true,
        giveawayStatus: 'confirmed',
      })
      accountId = wc.account?.id ?? null
      vendorAccountId = wc.vendorAccountId ?? null
      emailSent = wc.emailSent === true
    } else {
      const vol = await provisionAccountForUser(trader, {
        accountType: accountType as GrantAccountType,
        accountSize: accountSize as 25000 | 50000 | 100000 | 150000,
        billingStyle: finalBillingStyle,
        accountStyle: finalAccountStyle,
      })
      accountId = vol.account?.id ?? null
      vendorAccountId = vol.volumetricaAccountId ?? null
      emailSent = vol.emailSent === true

      if (vol.vendorEnabled !== true) {
        await audit(
          'failure',
          `vol_enable_failed: ${vol.vendorEnableError ?? 'unknown'}`,
          trader.id,
          accountId,
        )
        return supportJson(
          {
            error: 'The Volumetrica account was created but the platform did not confirm it was enabled, '
              + 'so the trader cannot trade it and no welcome email was sent. It is flagged in failed-provisioning — '
              + 'escalate to an admin to enable it. Do NOT grant again; that would create a second account.',
            accountId,
            vendorAccountId,
          },
          { status: 502 },
        )
      }
    }

    await logWebhook({
      source: 'admin-account-grant',
      entityId: accountId ?? trader.id,
      entityType: accountId ? 'account' : 'user',
      statusBefore: 'none',
      statusAfter: 'granted',
      payload: {
        admin: user.email,
        adminId: user.id,
        via: 'support-portal',

        provider,
        targetEmail: trader.email,
        accountType,
        accountSize,
        billingStyle: finalBillingStyle,
        accountStyle: finalAccountStyle,
        accountId,
        vendorAccountId,
        grantedBy: grantedByName,
        reason,
        relatedOrderId,
      },
      processed: true,
    }).catch(() => {})
    if (accountId) {
      await setAccountGrantAudit(accountId, grantedByName, reason).catch(() => {})
    }
    await audit(
      'success',
      `grantedBy=${grantedByName} provider=${provider} ${accountType} $${Number(accountSize).toLocaleString()} ${finalBillingStyle}/${finalAccountStyle}`,
      trader.id,
      accountId,
    )

    const platformLabel = provider === 'wealthcharts' ? 'WealthCharts' : 'DeepCharts'
    const baseMsg = `${platformLabel} ${accountType === 'funded' ? 'funded' : 'evaluation'} account ($${Number(accountSize).toLocaleString()}) with ${finalBillingStyle} billing granted to ${trader.email}`
    return supportJson({
      success: true,
      accountId,
      provider,
      vendorAccountId,
      emailSent,
      message: emailSent
        ? `${baseMsg}. Welcome email sent.`
        : `${baseMsg}. Welcome email FAILED to send — escalate to an admin to resend.`,
    })
  } catch (error: any) {
    console.error('[SupportGrant] failed:', error?.message || error)
    await audit('failure', error?.message || 'unknown_error')
    if (error instanceof GrantAccountError) {
      return supportJson(
        { error: redactSupportFreeText(error.message) || 'Grant failed' },
        { status: 500 },
      )
    }

    if (error instanceof WealthChartsGrantError) {
      const status = error.stage === 'precondition' ? 400 : 500
      return supportJson(
        {
          error: redactSupportFreeText(error.message) || 'WealthCharts grant failed',
          stage: error.stage,
          ...(error.stage !== 'precondition' && error.vendorAccountId
            ? { note: 'A WealthCharts account may already have been created. Do NOT retry — escalate to an admin so it is reused rather than duplicated.' }
            : {}),
        },
        { status },
      )
    }
    return supportJson({ error: 'Failed to grant account' }, { status: 500 })
  }
}
