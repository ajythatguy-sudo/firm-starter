import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getAccountById, getUserById } from '@/lib/db'
import { getResetPriceUsd, RESET_WINDOW_HOURS } from '@/lib/stripe'
import { isLegacyAccount, MAX_RESETS_PER_ACCOUNT } from '@/lib/accountRules'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { accountId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const account = await getAccountById(params.accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (account.userId !== payload.userId) {
      const requester = await getUserById(payload.userId)
      if (!requester?.isAdmin) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      }
    }

    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[Reset Quote] invalid provider attribution account=${account.id} reason=${providerResolution.reason}`,
      )
      return NextResponse.json({
        eligible: false,
        code: 'account_provider_attribution_invalid',
        reason: 'Account provider attribution is invalid. Please contact support.',
      }, { status: 409 })
    }
    const provider = providerResolution.provider

    if (
      provider === 'tradesea'
      && !getTradeseaReleaseDecision('reset_purchase').allowed
    ) {
      return NextResponse.json({
        eligible: false,
        provider,
        code: 'tradesea_paid_reset_unavailable',
        reason: 'TradeSea resets are unavailable while the integration is Coming Soon.',
      })
    }

    await ensureSchema()
    if (isLegacyAccount(account.splitBasisAt ?? account.createdAt)) {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: 'Resets are no longer available for accounts created before the 2026-06-07 update. Please purchase a new evaluation.',
      })
    }

    const billingStyle = (account.billingStyle || 'standard') as 'standard' | 'activation' | 'instant'

    if (account.accountType !== 'evaluation' && account.accountType !== 'funded') {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: 'Resets are only available for evaluation and funded accounts.',
      })
    }

    if (account.accountType === 'evaluation' && billingStyle !== 'standard' && billingStyle !== 'activation') {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: 'Resets are only available for regular and activation-style evaluations.',
      })
    }
    if (account.status !== 'failed') {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: `Account is currently '${account.status}', not 'failed' — nothing to reset.`,
      })
    }
    if (!account.resetEligibleUntil) {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: 'No reset window on this account. Contact support if you think this is wrong.',
      })
    }

    const expiresMs = new Date(account.resetEligibleUntil).getTime()
    const nowMs = Date.now()
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: `Reset offer expired. The ${RESET_WINDOW_HOURS}-hour window has closed.`,
        expiresAt: account.resetEligibleUntil,
      })
    }

    const resetCount = account.resetCount ?? 0
    if (resetCount >= MAX_RESETS_PER_ACCOUNT) {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: `This account has reached the ${MAX_RESETS_PER_ACCOUNT}-reset lifetime limit. Please purchase a new evaluation.`,
        atResetCap: true,
        resetCount,
        maxResets: MAX_RESETS_PER_ACCOUNT,
      })
    }

    const priceUsd = getResetPriceUsd(account.accountSize, billingStyle, account.accountType, account.accountStyle)
    if (priceUsd == null) {
      return NextResponse.json({
        eligible: false,
        provider,
        reason: 'Pricing unavailable. Contact support.',
      })
    }

    return NextResponse.json({
      eligible: true,
      provider,
      accountId: account.id,
      accountType: account.accountType,
      accountSize: account.accountSize,
      billingStyle,
      priceUsd,
      expiresAt: account.resetEligibleUntil,
      secondsRemaining: Math.max(0, Math.floor((expiresMs - nowMs) / 1000)),
    })
  } catch (err: any) {
    console.error('[Reset Quote] error:', err?.message || err)
    return NextResponse.json({ error: 'Failed to load reset offer' }, { status: 500 })
  }
}
