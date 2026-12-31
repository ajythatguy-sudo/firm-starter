import {
  claimEligiblePayoutCertificate,
  type PayoutCertificateRow,
  type PayoutRequest,
  type User,
} from './db'
import { sendPayoutAchievementEmail } from './email'
import { convertUsdToCurrency } from './fx-rates'
import { renderPayoutCardPng } from './payout-card-image'
import { postPayoutAnnouncement } from './discord-bot-client'
import { isTestPayoutEmail } from './test-payout'

function formatPayoutDisplayId(payoutRequestId: string): string {

  const tail = payoutRequestId.replace(/^payout[_-]?/i, '').slice(-8).toUpperCase()
  return `RFP-${tail}`
}

function extractWiseTargetCurrency(payout: PayoutRequest): string | null {
  if (payout.paymentMethod !== 'wise') return null

  let parsed: any = null
  const raw = payout.paymentDetails
  if (raw && typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { parsed = null }
  } else if (raw && typeof raw === 'object') {
    parsed = raw
  }
  if (!parsed || typeof parsed !== 'object') return null
  const cur = String(parsed.currency || '').trim().toUpperCase()
  return cur && cur !== 'USD' ? cur : null
}

async function announcePayoutCertToDiscord(input: {
  payout: PayoutRequest
  user: Pick<User, 'id' | 'email' | 'name' | 'surname'>
  usdAmount: number
  cert: PayoutCertificateRow
  localCurrency: string | null
  localAmount: number | null
}): Promise<void> {
  if (isTestPayoutEmail(input.user.email)) return
  try {
    const firstName = (input.user.name || '').trim().split(/\s+/)[0] || 'Funded Trader'

    const png = await renderPayoutCardPng({
      firstName,
      amount: input.usdAmount,
      payoutId: formatPayoutDisplayId(input.payout.id),
      verifyHost: 'example.com',
    })
    if (png) {
      await postPayoutAnnouncement({
        amountUsd: input.usdAmount,
        firstName,
        fileBase64: png.toString('base64'),
        filename: `Pilot-Payout-${firstName.replace(/[^A-Za-z0-9]/g, '')}.png`,
      })
    }
  } catch (err: any) {
    console.error('[issue-payout-cert] discord payout announcement failed (non-fatal):', err?.message)
  }
}

export interface IssuePayoutCertResult {

  cert: PayoutCertificateRow | null

  created: boolean

  emailed: boolean

  localCurrency: string | null
  localAmount: number | null
}

export async function issuePayoutCertForPaidPayout(opts: {
  payout: PayoutRequest
  user: Pick<User, 'id' | 'email' | 'name' | 'surname'>
  sendEmail?: boolean
  isBackfill?: boolean
}): Promise<IssuePayoutCertResult> {
  const { payout, user } = opts
  const sendEmail = opts.sendEmail !== false

  if (String(payout.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
    return { cert: null, created: false, emailed: false, localCurrency: null, localAmount: null }
  }

  const traderName = `${user.name || ''} ${user.surname || ''}`.trim() || 'Funded Trader'
  const usdAmount = Number(payout.amount) || 0

  let localCurrency: string | null = null
  let localAmount: number | null = null
  const targetCurrency = extractWiseTargetCurrency(payout)
  if (targetCurrency) {
    const converted = await convertUsdToCurrency(usdAmount, targetCurrency)
    if (converted) {
      localCurrency = converted.currency
      localAmount = converted.amount
    }
  }

  const claimed = await claimEligiblePayoutCertificate({
    userId: user.id,
    traderName,
    lifetimeAmount: usdAmount,
    payoutRequestId: payout.id,
    localAmount,
    localCurrency,
  })
  if (!claimed) {
    return { cert: null, created: false, emailed: false, localCurrency, localAmount }
  }
  const cert = claimed.cert
  if (!claimed.created) {
    return {
      cert,
      created: false,
      emailed: false,
      localCurrency: cert.localCurrency,
      localAmount: cert.localAmount,
    }
  }
  const created = claimed.created

  let emailed = false
  if (sendEmail && user.email) {
    try {
      const payoutDisplayId = formatPayoutDisplayId(payout.id)
      await sendPayoutAchievementEmail({
        to: user.email,
        name: traderName,
        amount: usdAmount,
        payoutId: payoutDisplayId,
        verificationToken: cert.verificationToken,
        local: localCurrency && localAmount != null
          ? { amount: localAmount, currency: localCurrency }
          : null,
        isBackfill: opts.isBackfill,
      })
      emailed = true
    } catch (err: any) {

      console.error("[issue-payout-cert] email send failed [lib/issue-payout-cert.ts:145]")
    }
  }

  if (created && !opts.isBackfill) {
    await announcePayoutCertToDiscord({ payout, user, usdAmount, cert, localCurrency, localAmount })
  }

  return { cert, created: !!created, emailed, localCurrency, localAmount }
}

export { formatPayoutDisplayId }

export async function issuePayoutCertForApprovedPayout(opts: {
  payout: PayoutRequest
  user: Pick<User, 'id' | 'email' | 'name' | 'surname'>
}): Promise<IssuePayoutCertResult> {
  const { payout, user } = opts

  if (String(payout.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
    return { cert: null, created: false, emailed: false, localCurrency: null, localAmount: null }
  }

  const traderName = `${user.name || ''} ${user.surname || ''}`.trim() || 'Funded Trader'
  const usdAmount = Number(payout.amount) || 0

  let localCurrency: string | null = null
  let localAmount: number | null = null
  const targetCurrency = extractWiseTargetCurrency(payout)
  if (targetCurrency) {
    const converted = await convertUsdToCurrency(usdAmount, targetCurrency)
    if (converted) {
      localCurrency = converted.currency
      localAmount = converted.amount
    }
  }

  const claimed = await claimEligiblePayoutCertificate({
    userId: user.id,
    traderName,
    lifetimeAmount: usdAmount,
    payoutRequestId: payout.id,
    localAmount,
    localCurrency,
  })
  if (!claimed) {
    return { cert: null, created: false, emailed: false, localCurrency, localAmount }
  }
  const cert = claimed.cert
  if (!claimed.created) {
    return {
      cert,
      created: false,
      emailed: false,
      localCurrency: cert.localCurrency,
      localAmount: cert.localAmount,
    }
  }

  if (claimed.created) {
    await announcePayoutCertToDiscord({ payout, user, usdAmount, cert, localCurrency, localAmount })
  }

  return {
    cert,
    created: claimed.created,
    emailed: false,
    localCurrency,
    localAmount,
  }
}
