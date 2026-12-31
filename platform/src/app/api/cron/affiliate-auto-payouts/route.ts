import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getAffiliatesEligibleForAutoPayout,
  getAffiliatePaymentMethod,
  getUserById,
  getAffiliateLifetimePaidAndPending,
  createAffiliateAutoPayout,
  updateAffiliatePayout,
  claimAffiliatePayoutRun,
  finishAffiliatePayoutRun,
  type AffiliatePaymentMethod,
  type AffiliatePayoutDetails,
} from '@/lib/db'
import { flagAffiliateSelfDealing } from '@/lib/affiliate-fraud'
import {
  dispatchAffiliatePayoutToBot,
  isAffiliatePayoutDispatchEnabled,
  AFFILIATE_PAYOUT_CAP_USD,
} from '@/lib/affiliate-payout-dispatch'
import { sendAffiliateBankingEnrollmentEmail, sendAffiliateAutoPayoutAdminSummaryEmail, sendAffiliateTaxFormRequestEmail } from '@/lib/email'
import { maskTail4 } from '@/lib/affiliate-payment-crypto'
import { loadBotConfig } from '@/lib/claude-config'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MIN_PAYOUT_CENTS = 30_000
const TAX_FORM_THRESHOLD_CENTS = 200_000

function laParts(): { day: number; hour: number; runMonth: string } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  })
  const parts = Object.fromEntries(fmt.formatToParts(new Date()).map(p => [p.type, p.value])) as Record<string, string>
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0
  return { day: Number(parts.day), hour, runMonth: `${parts.year}-${parts.month}` }
}

function buildRedactedDetails(pm: AffiliatePaymentMethod): AffiliatePayoutDetails {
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

async function createHeldPayout(affiliateUserId: string, amountCents: number, reason: string): Promise<void> {
  const payout = await createAffiliateAutoPayout({
    affiliateUserId,
    amount: amountCents,
    status: 'pending',
    source: 'auto_cron',
  })
  if (payout) await updateAffiliatePayout(payout.id, { heldReason: reason })
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const force = url.searchParams.get('force') === '1'
  const rerun = url.searchParams.get('rerun') === '1'
  const dryRun = url.searchParams.get('dry') === '1'
  const { hour, runMonth } = laParts()

  if (!dryRun && !isAffiliatePayoutDispatchEnabled()) {
    return NextResponse.json({
      ok: true,
      skipped: 'affiliate provider dispatch rollout gate is disabled',
      runMonth,
    })
  }

  await assertPayoutMoneyAuthoritySchemaReady()

  if (!force && hour !== 15) {
    return NextResponse.json({ ok: true, skipped: `not 3pm PT (LA hour=${hour})`, runMonth })
  }

  let sendEnabled = true
  try {
    const cfg = loadBotConfig()
    sendEnabled = cfg.botPolicy?.mercury_send_enabled === true
  } catch (e: any) {
    console.error('[affiliate-auto-payouts] loadBotConfig failed:', e?.message)
    sendEnabled = false
  }
  if (!sendEnabled && !dryRun) {
    return NextResponse.json({ ok: true, skipped: 'mercury_send_enabled=false', runMonth })
  }

  if (!dryRun) {
    const claimed = await claimAffiliatePayoutRun(runMonth)
    if (!claimed && !rerun) {
      return NextResponse.json({ ok: true, skipped: `already ran for ${runMonth} (pass ?rerun=1 to force a second batch)`, runMonth })
    }
    if (!claimed && rerun) {
      console.warn(`[affiliate-auto-payouts] RERUN — month ${runMonth} already claimed; running a second batch by explicit ?rerun=1`)
    }
  }

  const candidates = await getAffiliatesEligibleForAutoPayout(MIN_PAYOUT_CENTS)

  const paid: Array<{ email: string; amountUsd: number; method: string }> = []
  const held: Array<{ email: string; amountUsd: number; reason: string }> = []
  const missingBankInfo: Array<{ email: string; owedUsd: number }> = []
  const taxGated: Array<{ email: string; owedUsd: number }> = []
  const errors: Array<{ email: string; error: string }> = []

  for (const c of candidates) {
    const owedUsd = c.owedCents / 100
    try {

      const user = await getUserById(c.affiliateUserId)
      if (user?.caseFrozenAt) {
        held.push({ email: c.email, amountUsd: owedUsd, reason: 'case-freeze investigation hold' })
        if (!dryRun) await createHeldPayout(c.affiliateUserId, c.owedCents, 'case-freeze investigation hold')
        continue
      }

      const fraud = await flagAffiliateSelfDealing(c.affiliateUserId)
      if (fraud.flagged) {
        held.push({ email: c.email, amountUsd: owedUsd, reason: `self-deal: ${fraud.summary}` })
        if (!dryRun) await createHeldPayout(c.affiliateUserId, c.owedCents, `self-deal hold: ${fraud.summary}`)
        continue
      }

      const pm = await getAffiliatePaymentMethod(c.affiliateUserId)
      if (!pm) {
        missingBankInfo.push({ email: c.email, owedUsd })
        if (!dryRun) await sendAffiliateBankingEnrollmentEmail(c.email, c.name, owedUsd, false).catch(() => {})
        continue
      }

      if (!user || !user.taxFormOnFile) {
        const lifetime = await getAffiliateLifetimePaidAndPending(c.affiliateUserId)
        if (lifetime + c.owedCents >= TAX_FORM_THRESHOLD_CENTS) {
          taxGated.push({ email: c.email, owedUsd })
          if (!dryRun) {
            await createHeldPayout(c.affiliateUserId, c.owedCents, 'tax form (W-9/W-8BEN) required before payout')

            await sendAffiliateTaxFormRequestEmail(c.email, c.name, owedUsd).catch(() => {})
          }
          continue
        }
      }

      if (owedUsd > AFFILIATE_PAYOUT_CAP_USD) {
        held.push({ email: c.email, amountUsd: owedUsd, reason: `exceeds $${AFFILIATE_PAYOUT_CAP_USD} cap — manual` })
        if (!dryRun) await createHeldPayout(c.affiliateUserId, c.owedCents, `exceeds $${AFFILIATE_PAYOUT_CAP_USD} auto-payout cap`)
        continue
      }

      const method: 'ach' | 'international_wire' | 'wise' =
        pm.method === 'wise' ? 'wise' : pm.method === 'international_wire' ? 'international_wire' : 'ach'

      if (dryRun) {
        paid.push({ email: c.email, amountUsd: owedUsd, method })
        continue
      }

      const payout = await createAffiliateAutoPayout({
        affiliateUserId: c.affiliateUserId,
        amount: c.owedCents,
        payoutMethod: method,
        payoutDetails: buildRedactedDetails(pm),
        status: 'approved',
        source: 'auto_cron',
      })
      if (!payout) continue

      const dispatch = await dispatchAffiliatePayoutToBot(payout.id, { triggeredBy: 'auto_cron' })
      if (dispatch.ok) {
        paid.push({ email: c.email, amountUsd: owedUsd, method })
      } else {
        errors.push({ email: c.email, error: dispatch.error ?? 'dispatch failed' })
        held.push({ email: c.email, amountUsd: owedUsd, reason: `dispatch failed: ${dispatch.error ?? 'unknown'}` })
      }
    } catch (err: any) {
      errors.push({ email: c.email, error: err?.message ?? 'unknown' })
    }
  }

  const totalPaidUsd = Math.round(paid.reduce((s, p) => s + p.amountUsd, 0) * 100) / 100
  const summary = { runMonth, totalPaidUsd, paidCount: paid.length, held, missingBankInfo, taxGated, errors, candidates: candidates.length, dryRun }

  if (!dryRun) {
    await finishAffiliatePayoutRun(runMonth, summary)
    await sendAffiliateAutoPayoutAdminSummaryEmail({ runMonth, totalPaidUsd, paid, held, missingBankInfo, taxGated }).catch(err =>
      console.error("[affiliate-auto-payouts] admin summary email failed [affiliate-auto-payouts/route.ts:232]"),
    )
  }

  return NextResponse.json({ ok: true, ...summary, paid })
}
