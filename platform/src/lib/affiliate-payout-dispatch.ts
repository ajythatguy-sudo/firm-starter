import { sql } from '@vercel/postgres'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getAffiliatePayoutById,
  getAffiliatePaymentMethod,
  getUserById,
  type AffiliatePayout,
  type AffiliatePaymentMethod,
} from './db'
import { decryptAffiliateField } from './affiliate-payment-crypto'
import { logClaudeEvent } from './claude-events'

export const AFFILIATE_PAYOUT_CAP_USD = 7500

export function isAffiliatePayoutDispatchEnabled(): boolean {
  return process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED === 'true'
}

export interface DispatchResult {
  ok: boolean
  status: number
  error?: string
}

interface BotHandoffResponse {
  ok: boolean
  providerBoundary: 'not_entered' | 'accepted'
  reason?: string
}

async function readBotHandoffResponse(response: Response): Promise<BotHandoffResponse | null> {
  const body = await response.json().catch(() => null) as Partial<BotHandoffResponse> | null
  if (
    !body
    || typeof body.ok !== 'boolean'
    || (body.providerBoundary !== 'not_entered' && body.providerBoundary !== 'accepted')
    || (body.reason !== undefined && typeof body.reason !== 'string')
  ) {
    return null
  }
  return body as BotHandoffResponse
}

export async function dispatchAffiliatePayoutToBot(
  payoutId: string,
  opts?: { triggeredBy?: string },
): Promise<DispatchResult> {
  if (!isAffiliatePayoutDispatchEnabled()) {
    return {
      ok: false,
      status: 503,
      error: 'Affiliate provider dispatch is disabled during the money-authority rollout.',
    }
  }
  await assertPayoutMoneyAuthoritySchemaReady()

  const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
  const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
  if (!botUrl || !botSecret) {
    return { ok: false, status: 503, error: 'Discord bot not configured (DISCORD_BOT_INTERNAL_URL/SECRET missing)' }
  }

  const payout = await getAffiliatePayoutById(payoutId)
  if (!payout) return { ok: false, status: 404, error: 'Affiliate payout not found' }
  if (payout.status !== 'approved') {
    return { ok: false, status: 409, error: `Affiliate payout must be 'approved' to send; current status: ${payout.status}` }
  }
  const amountUsd = Number(payout.amount) / 100
  if (!(amountUsd > 0) || amountUsd > AFFILIATE_PAYOUT_CAP_USD) {
    return { ok: false, status: 422, error: `Amount $${amountUsd} exceeds affiliate cap $${AFFILIATE_PAYOUT_CAP_USD}` }
  }

  const affiliateUser = await getUserById(payout.affiliateUserId)
  if (!affiliateUser) {
    return { ok: false, status: 422, error: 'Affiliate user not found — cannot confirm case-freeze state; dispatch refused' }
  }
  if (affiliateUser.caseFrozenAt) {
    return { ok: false, status: 403, error: 'Affiliate is case-frozen (investigation hold) — payout dispatch refused' }
  }

  const pmForRoute = await getAffiliatePaymentMethod(payout.affiliateUserId)
  if (!pmForRoute) {
    return { ok: false, status: 422, error: 'No payout banking info on file for this affiliate' }
  }
  if (pmForRoute.method === 'wise') {
    return dispatchAffiliateWisePayoutToBot(payout, pmForRoute, amountUsd, botUrl, botSecret, opts)
  }

  if (payout.mercurySendStatus === 'failed') {
    return { ok: false, status: 409, error: 'Previous Mercury send is quarantined for provider reconciliation.' }
  }

  const claim = await sql.query(
    `UPDATE affiliate_payouts
        SET mercury_send_status = 'proposing'
      WHERE id = $1
        AND status = 'approved'
        AND payout_kind = 'cash'
        AND mercury_request_id IS NULL
        AND (mercury_send_status IS NULL OR mercury_send_status = 'proposing')
      RETURNING id`,
    [payoutId],
  )
  if (claim.rows.length === 0) {
    return { ok: false, status: 409, error: 'Affiliate payout already has a Mercury send in flight or completed.' }
  }

  const rollback = async () => {
    await sql.query(
      `UPDATE affiliate_payouts
          SET mercury_send_status = NULL
        WHERE id = $1
          AND status = 'approved'
          AND payout_kind = 'cash'
          AND mercury_request_id IS NULL
          AND mercury_send_status = 'proposing'`,
      [payoutId],
    ).catch(() => {})
  }

  let handoffAttempted = false
  try {
    const pm = await getAffiliatePaymentMethod(payout.affiliateUserId)
    if (!pm) {
      await rollback()
      return { ok: false, status: 422, error: 'No payout banking info on file for this affiliate' }
    }
    const user = await getUserById(payout.affiliateUserId)
    const isIntl = pm.method === 'international_wire'

    const accountNumber = decryptAffiliateField(pm.accountNumberEnc) || undefined
    const iban = decryptAffiliateField(pm.ibanEnc) || undefined

    if (isIntl && !pm.swiftBic) {
      await rollback()
      return { ok: false, status: 422, error: 'International wire on file is missing SWIFT/BIC' }
    }
    if (isIntl && !iban && !accountNumber) {
      await rollback()
      return { ok: false, status: 422, error: 'International wire on file is missing IBAN/account number' }
    }
    if (!isIntl && (!pm.routingNumber || !accountNumber)) {
      await rollback()
      return { ok: false, status: 422, error: 'ACH on file is missing routing/account number' }
    }

    const paymentDetails = {
      accountHolderName: pm.accountHolderName || user?.name || '',
      routingNumber: pm.routingNumber || undefined,
      accountNumber: isIntl ? (iban ? undefined : accountNumber) : accountNumber,
      accountType: pm.accountType || undefined,
      swiftBic: pm.swiftBic || undefined,
      iban: isIntl ? iban : undefined,
      bankName: pm.bankName || undefined,
      bankCountry: pm.bankCountry || undefined,
      address: {
        address1: pm.addressLine1 || '',
        address2: pm.addressLine2 || null,
        city: pm.city || '',
        state: pm.state || '',
        postalCode: pm.postalCode || '',
        country: pm.country || (isIntl ? (pm.bankCountry || 'US') : 'US'),
      },
    }

    let botResp: Response
    try {

      handoffAttempted = true
      botResp = await fetch(`${botUrl}/affiliate-payout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${botSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          affiliatePayoutId: payout.id,
          affiliateUserId: payout.affiliateUserId,
          userEmail: user?.email ?? null,
          userName: user?.name ?? null,
          amountUsd,
          paymentMethod: isIntl ? 'international_wire' : 'ach',
          paymentDetails,
        }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      return {
        ok: false,
        status: 502,
        error: 'Bot handoff outcome unknown; send remains quarantined in proposing',
      }
    }

    const handoff = await readBotHandoffResponse(botResp)
    if (handoff?.ok === false && handoff.providerBoundary === 'not_entered') {
      await rollback()
      return {
        ok: false,
        status: botResp.status >= 400 && botResp.status < 500 ? botResp.status : 422,
        error: handoff.reason || 'Bot rejected the request before entering the provider boundary',
      }
    }
    if (!botResp.ok || handoff?.ok !== true || handoff.providerBoundary !== 'accepted') {
      return {
        ok: false,
        status: 502,
        error: `Bot handoff outcome unknown (HTTP ${botResp.status}); send remains quarantined in proposing`,
      }
    }

    await logClaudeEvent({
      type: 'admin_dm_posted',
      surface: 'affiliate_payout',
      userId: payout.affiliateUserId,
      data: {
        triggeredBy: opts?.triggeredBy ?? 'cron',
        affiliatePayoutId: payout.id,
        amount: payout.amount,
        paymentMethod: isIntl ? 'international_wire' : 'ach',
      },
    }).catch(() => {})

    return { ok: true, status: 200 }
  } catch {
    if (!handoffAttempted) await rollback()
    return {
      ok: false,
      status: 502,
      error: handoffAttempted
        ? 'Bot handoff outcome unknown; send remains quarantined in proposing'
        : 'Affiliate payout dispatch failed before provider handoff',
    }
  }
}

async function dispatchAffiliateWisePayoutToBot(
  payout: AffiliatePayout,
  pm: AffiliatePaymentMethod,
  amountUsd: number,
  botUrl: string,
  botSecret: string,
  opts?: { triggeredBy?: string },
): Promise<DispatchResult> {
  const payoutId = payout.id

  if (payout.wiseSendStatus === 'failed') {
    return { ok: false, status: 409, error: 'Previous Wise send is quarantined for provider reconciliation.' }
  }
  if (!pm.wiseEmail || !pm.wiseCurrency) {
    return { ok: false, status: 422, error: 'Wise destination on file is missing login email/currency' }
  }

  const claim = await sql.query(
    `UPDATE affiliate_payouts
        SET wise_send_status = 'proposing',
            wise_send_proposed_at = NOW()
      WHERE id = $1
        AND status = 'approved'
        AND payout_kind = 'cash'
        AND wise_transfer_id IS NULL
        AND (wise_send_status IS NULL OR wise_send_status = 'proposing')
      RETURNING id`,
    [payoutId],
  )
  if (claim.rows.length === 0) {
    return { ok: false, status: 409, error: 'Affiliate payout already has a Wise transfer in flight or completed.' }
  }

  const rollback = async () => {
    await sql.query(
      `UPDATE affiliate_payouts
          SET wise_send_status = NULL,
              wise_send_proposed_at = NULL
        WHERE id = $1
          AND status = 'approved'
          AND payout_kind = 'cash'
          AND wise_transfer_id IS NULL
          AND wise_send_status = 'proposing'`,
      [payoutId],
    ).catch(() => {})
  }

  let handoffAttempted = false
  try {
    const user = await getUserById(payout.affiliateUserId)

    let botResp: Response
    try {
      handoffAttempted = true
      botResp = await fetch(`${botUrl}/affiliate-wise-payout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${botSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          affiliatePayoutId: payout.id,
          affiliateUserId: payout.affiliateUserId,
          userEmail: user?.email ?? null,
          userName: user?.name ?? null,
          amountUsd,
          accountHolderName: pm.accountHolderName || user?.name || '',
          wiseEmail: pm.wiseEmail,
          wiseCurrency: pm.wiseCurrency,
          reference: `Pilot affiliate payout ${payout.id.slice(0, 18)}`,
        }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      return {
        ok: false,
        status: 502,
        error: 'Bot handoff outcome unknown; transfer remains quarantined in proposing',
      }
    }

    const handoff = await readBotHandoffResponse(botResp)
    if (handoff?.ok === false && handoff.providerBoundary === 'not_entered') {
      await rollback()
      return {
        ok: false,
        status: botResp.status >= 400 && botResp.status < 500 ? botResp.status : 422,
        error: handoff.reason || 'Bot rejected the request before entering the provider boundary',
      }
    }
    if (!botResp.ok || handoff?.ok !== true || handoff.providerBoundary !== 'accepted') {
      return {
        ok: false,
        status: 502,
        error: `Bot handoff outcome unknown (HTTP ${botResp.status}); transfer remains quarantined in proposing`,
      }
    }

    await logClaudeEvent({
      type: 'admin_dm_posted',
      surface: 'affiliate_payout',
      userId: payout.affiliateUserId,
      data: {
        triggeredBy: opts?.triggeredBy ?? 'cron',
        affiliatePayoutId: payout.id,
        amount: payout.amount,
        paymentMethod: 'wise',
      },
    }).catch(() => {})

    return { ok: true, status: 200 }
  } catch {
    if (!handoffAttempted) await rollback()
    return {
      ok: false,
      status: 502,
      error: handoffAttempted
        ? 'Bot handoff outcome unknown; transfer remains quarantined in proposing'
        : 'Affiliate Wise payout dispatch failed before provider handoff',
    }
  }
}
