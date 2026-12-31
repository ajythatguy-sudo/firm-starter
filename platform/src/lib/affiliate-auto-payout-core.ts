import {
  assertPayoutMoneyAuthoritySchemaReady,
  getAffiliateAvailableBalance,
  getAffiliatePaymentMethod,
  getUserById,
  getAffiliateLifetimePaidAndPending,
  createAffiliateAutoPayout,
  updateAffiliatePayout,
  type AffiliatePaymentMethod,
  type AffiliatePayoutDetails,
} from './db'
import { flagAffiliateSelfDealing } from './affiliate-fraud'
import {
  dispatchAffiliatePayoutToBot,
  isAffiliatePayoutDispatchEnabled,
  AFFILIATE_PAYOUT_CAP_USD,
} from './affiliate-payout-dispatch'
import { maskTail4 } from './affiliate-payment-crypto'
import { loadBotConfig } from './claude-config'

export const AFFILIATE_MIN_PAYOUT_CENTS = 30_000
export const AFFILIATE_TAX_FORM_THRESHOLD_CENTS = 200_000

export type PayNowResult =
  | { ok: true; status: 'sent'; payoutId: string; amountCents: number }
  | { ok: false; status: 'blocked'; reason: string }
  | { ok: false; status: 'error'; reason: string }

export function buildRedactedDetails(pm: AffiliatePaymentMethod): AffiliatePayoutDetails {
  const addr = {
    address1: pm.addressLine1 || '',
    address2: pm.addressLine2 || undefined,
    city: pm.city || '',
    state: pm.state || '',
    postalCode: pm.postalCode || '',
    country: pm.country || (pm.method === 'international_wire' ? (pm.bankCountry || 'US') : 'US'),
  }
  if (pm.method === 'wise') {

    return {
      type: 'wise',
      accountHolderName: pm.accountHolderName || '',
      email: pm.wiseEmail || '',
      currency: pm.wiseCurrency || 'USD',
      country: pm.wiseCountry || undefined,
    }
  }
  if (pm.method === 'international_wire') {
    return {
      type: 'international_wire',
      accountHolderName: pm.accountHolderName || '',
      swiftBic: pm.swiftBic || '',
      iban: maskTail4(pm.ibanEnc) || undefined,
      bankName: pm.bankName || '',
      bankCountry: pm.bankCountry || '',
      address: addr,
    }
  }
  return {
    type: 'ach',
    accountHolderName: pm.accountHolderName || '',
    routingNumber: pm.routingNumber || '',
    accountNumber: maskTail4(pm.accountNumberEnc) || '••••',
    accountType: pm.accountType === 'savings' ? 'savings' : 'checking',
    address: addr,
  }
}

export async function payAffiliateNow(opts: {
  affiliateUserId: string
  triggeredBy: string
}): Promise<PayNowResult> {
  const { affiliateUserId, triggeredBy } = opts
  try {
    if (!isAffiliatePayoutDispatchEnabled()) {
      return {
        ok: false,
        status: 'blocked',
        reason: 'Affiliate provider dispatch is disabled during the money-authority rollout.',
      }
    }
    await assertPayoutMoneyAuthoritySchemaReady()

    let sendEnabled = true
    try {
      const cfg = loadBotConfig()
      sendEnabled = cfg.botPolicy?.mercury_send_enabled === true
    } catch (e: any) {
      console.error('[payAffiliateNow] loadBotConfig failed:', e?.message)
      sendEnabled = false
    }
    if (!sendEnabled) {
      return { ok: false, status: 'blocked', reason: 'Mercury sending is disabled (mercury_send_enabled=false).' }
    }

    const banUser = await getUserById(affiliateUserId)
    if (banUser?.purchaseBlocked) {
      console.warn(
        `[payAffiliateNow] SKIP — affiliate ${affiliateUserId} is chargeback-banned (purchase_blocked); no payout proposed or sent.`,
      )
      return { ok: false, status: 'blocked', reason: 'This affiliate is banned (chargeback) and is not eligible for payout.' }
    }

    const owedCents = await getAffiliateAvailableBalance(affiliateUserId)
    if (owedCents <= 0) {
      return { ok: false, status: 'blocked', reason: 'No owed balance to pay.' }
    }

    if (owedCents < AFFILIATE_MIN_PAYOUT_CENTS) {
      return {
        ok: false,
        status: 'blocked',
        reason: `Owed $${(owedCents / 100).toFixed(2)} is below the $${AFFILIATE_MIN_PAYOUT_CENTS / 100} minimum — accruing until it reaches $${AFFILIATE_MIN_PAYOUT_CENTS / 100}.`,
      }
    }

    const fraud = await flagAffiliateSelfDealing(affiliateUserId)
    if (fraud.flagged) {
      return { ok: false, status: 'blocked', reason: `Self-deal hold: ${fraud.summary}` }
    }

    const pm = await getAffiliatePaymentMethod(affiliateUserId)
    if (!pm) {
      return { ok: false, status: 'blocked', reason: 'No banking info on file for this affiliate.' }
    }

    const user = await getUserById(affiliateUserId)
    if (!user || !user.taxFormOnFile) {
      const lifetime = await getAffiliateLifetimePaidAndPending(affiliateUserId)
      if (lifetime + owedCents >= AFFILIATE_TAX_FORM_THRESHOLD_CENTS) {
        return {
          ok: false,
          status: 'blocked',
          reason: 'Tax form (W-9/W-8BEN) required before payout — lifetime would exceed $2,000.',
        }
      }
    }

    if (owedCents / 100 > AFFILIATE_PAYOUT_CAP_USD) {
      return {
        ok: false,
        status: 'blocked',
        reason: `Owed $${(owedCents / 100).toFixed(2)} exceeds the $${AFFILIATE_PAYOUT_CAP_USD} auto-payout cap — pay manually.`,
      }
    }

    const method: 'ach' | 'international_wire' | 'wise' =
      pm.method === 'wise' ? 'wise' : pm.method === 'international_wire' ? 'international_wire' : 'ach'

    const payout = await createAffiliateAutoPayout({
      affiliateUserId,
      amount: owedCents,
      payoutMethod: method,
      payoutDetails: buildRedactedDetails(pm),
      status: 'approved',
      source: 'manual',
    })
    if (!payout) {
      return { ok: false, status: 'blocked', reason: 'A payout is already in flight for this affiliate.' }
    }

    const dispatch = await dispatchAffiliatePayoutToBot(payout.id, { triggeredBy })
    if (!dispatch.ok) {
      await updateAffiliatePayout(payout.id, {
        heldReason: `manual pay-now dispatch failed: ${dispatch.error ?? 'unknown'}`,
      }).catch(() => {})
      return { ok: false, status: 'error', reason: dispatch.error ?? 'Dispatch to bot failed.' }
    }

    return { ok: true, status: 'sent', payoutId: payout.id, amountCents: owedCents }
  } catch (err: any) {
    console.error('[payAffiliateNow] error:', err?.message)
    return { ok: false, status: 'error', reason: err?.message ?? 'Unexpected error.' }
  }
}
