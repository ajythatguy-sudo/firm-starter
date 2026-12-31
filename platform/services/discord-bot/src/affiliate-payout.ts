import {
  createRecipient,
  requestSendMoney,
  isMercuryWriteConfigured,
  PER_AFFILIATE_PAYOUT_CAP_USD,
  MercuryWriteError,
  type CreateRecipientInput,
  type ElectronicAccountType,
} from './mercury'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  cachePayoutRecipient,
  getCachedPayoutRecipient,
  logBotEvent,
  ProviderAuditPersistenceError,
} from './db'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''

interface AffiliatePayoutAddress {
  address1: string
  address2?: string | null
  city: string
  state: string
  postalCode: string
  country: string
}

export interface IncomingAffiliatePayoutPayload {
  affiliatePayoutId: string
  affiliateUserId: string
  userEmail: string | null
  userName: string | null

  amountUsd: number
  paymentMethod: 'ach' | 'international_wire'
  paymentDetails: {
    accountHolderName: string

    routingNumber?: string
    accountNumber?: string
    accountType?: string

    swiftBic?: string
    iban?: string
    bankName?: string
    bankCountry?: string
    address: AffiliatePayoutAddress
  }
}

function validateAffiliateMercuryPayoutInput(
  input: IncomingAffiliatePayoutPayload,
): string | null {
  const amount = Number(input?.amountUsd)
  if (!Number.isFinite(amount) || amount <= 0 || amount > PER_AFFILIATE_PAYOUT_CAP_USD) {
    return 'Affiliate Mercury amount is invalid or exceeds the configured cap'
  }
  if (input?.paymentMethod !== 'ach' && input?.paymentMethod !== 'international_wire') {
    return 'Affiliate Mercury payment method is unsupported'
  }
  const details = input?.paymentDetails
  if (!details?.accountHolderName?.trim() || !details.address) {
    return 'Affiliate Mercury recipient identity/address is incomplete'
  }
  if (input.paymentMethod === 'ach') {
    if (!details.routingNumber?.trim() || !details.accountNumber?.trim()) {
      return 'Affiliate Mercury ACH routing/account details are incomplete'
    }
  } else if (
    !details.swiftBic?.trim()
    || (!details.iban?.trim() && !details.accountNumber?.trim())
  ) {
    return 'Affiliate Mercury international wire details are incomplete'
  }
  return null
}

function mapAccountType(t?: string): ElectronicAccountType {
  return String(t || '').toLowerCase() === 'savings' ? 'personalSavings' : 'personalChecking'
}

export async function handleIncomingAffiliatePayout(
  input: IncomingAffiliatePayoutPayload,
): Promise<{ ok: boolean; providerBoundary: 'not_entered' | 'accepted'; reason?: string }> {
  if (process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED !== 'true') {
    return { ok: false, providerBoundary: 'not_entered', reason: 'Affiliate provider dispatch is disabled' }
  }
  await assertPayoutMoneyAuthoritySchemaReady()
  if (!isMercuryWriteConfigured()) {
    return { ok: false, providerBoundary: 'not_entered', reason: 'Mercury write token not configured on bot' }
  }
  if (!input?.affiliatePayoutId || !input?.affiliateUserId) {
    return { ok: false, providerBoundary: 'not_entered', reason: 'affiliatePayoutId and affiliateUserId required' }
  }
  const validationError = validateAffiliateMercuryPayoutInput(input)
  if (validationError) {
    return { ok: false, providerBoundary: 'not_entered', reason: validationError }
  }
  void executeAffiliatePayout(input).catch(err => {
    console.error('[affiliate-payout] asynchronous execution failed; see typed provider audit', {
      errorType: err?.name ?? 'Error',
    })
  })
  return { ok: true, providerBoundary: 'accepted' }
}

async function executeAffiliatePayout(input: IncomingAffiliatePayoutPayload): Promise<void> {
  const amount = Number(input.amountUsd)

  if (!Number.isFinite(amount) || amount <= 0 || amount > PER_AFFILIATE_PAYOUT_CAP_USD) {
    throw new Error('Affiliate Mercury amount failed defensive validation')
  }
  const d = input.paymentDetails
  if (!d?.accountHolderName || !d?.address) {
    throw new Error('Affiliate Mercury recipient failed defensive validation')
  }

  try {
    const recipientId = await ensureRecipient(input)
    const sendPaymentMethod: 'ach' | 'internationalWire' =
      input.paymentMethod === 'international_wire' ? 'internationalWire' : 'ach'

    const resp = await requestSendMoney({
      recipientId,
      amount,
      paymentMethod: sendPaymentMethod,
      payoutRequestId: input.affiliatePayoutId,
      kind: 'affiliate',
      externalMemo: `Pilot affiliate payout ${input.affiliatePayoutId.slice(0, 18)}`,
      note: `Affiliate ${input.userName ?? input.userEmail ?? input.affiliateUserId} — $${amount} (100% commission)`,
      initiatedVia: `affiliate_auto_${input.affiliatePayoutId}`,
    })

    await logBotEvent({
      type: 'mercury_affiliate_send_filed',
      data: {
        affiliatePayoutId: input.affiliatePayoutId,
        mercuryRequestId: resp.requestId,
        mercuryStatus: resp.status,
      },
    })
    await callbackToMainApp({
      affiliatePayoutId: input.affiliatePayoutId,
      stage: 'filed',
      mercuryRequestId: resp.requestId,
      mercurySendStatus: resp.status,
      mercuryRecipientId: recipientId,
    })
  } catch (err: any) {
    if (err instanceof ProviderAuditPersistenceError) {
      console.error('[ALERT][affiliate-payout] provider outcome quarantined; do not retry blindly', {
        affiliatePayoutId: input.affiliatePayoutId,
        phase: err.phase,
        rail: err.rail,
      })
      return
    }
    const isMerc = err instanceof MercuryWriteError
    const reason = isMerc
      ? `Mercury provider request failed (HTTP ${err.statusCode})`
      : 'Affiliate Mercury execution failed; see typed provider audit'
    await logBotEvent({
      type: 'mercury_affiliate_send_failed',
      data: { affiliatePayoutId: input.affiliatePayoutId, reason },
    })

  }
}

async function ensureRecipient(input: IncomingAffiliatePayoutPayload): Promise<string> {
  const d = input.paymentDetails
  const isIntl = input.paymentMethod === 'international_wire'
  const last4 = String(isIntl ? (d.iban || d.accountNumber || '') : (d.accountNumber || '')).slice(-4)

  const routingForKey = (isIntl ? (d.swiftBic || '') : (d.routingNumber || '')) || 'none'

  const cached = await getCachedPayoutRecipient({
    userId: input.affiliateUserId,
    paymentMethod: input.paymentMethod,
    routingNumber: routingForKey,
    accountNumberLast4: last4,
  })
  if (cached && cached.mercury_recipient_status !== 'deleted') {
    return cached.mercury_recipient_id
  }

  let region = (d.address.state ?? '').trim()
  if (!region) region = isIntl ? (d.bankCountry || d.address.country || 'N/A') : 'N/A'

  const common = {
    name: d.accountHolderName,
    emails: input.userEmail ? [input.userEmail] : [],
    routingNumber: d.routingNumber || undefined,
    accountNumber: d.accountNumber || undefined,
    address: {
      address1: d.address.address1,
      address2: d.address.address2 ?? null,
      city: d.address.city,
      region,
      postalCode: d.address.postalCode,
      country: isIntl ? (d.address.country || d.bankCountry || 'US') : 'US',
    },
    payoutRequestId: input.affiliatePayoutId,
    initiatedVia: `affiliate_auto_${input.affiliatePayoutId}`,
    moneyRecordKind: 'affiliate_payout' as const,
  }

  let recipientInput: CreateRecipientInput
  if (isIntl) {
    if (!d.swiftBic) throw new Error('international_wire affiliate payout missing swiftBic')
    recipientInput = {
      ...common,
      paymentMethod: 'international_wire',
      intl: {
        swiftCode: d.swiftBic.toUpperCase(),
        iban: d.iban ? d.iban.toUpperCase().replace(/\s+/g, '') : undefined,
        bankName: d.bankName || '',
        bankCityState: `${d.address.city || ''}${region && region !== 'N/A' ? `, ${region}` : ''}`,
        bankCountry: (d.bankCountry || d.address.country || '').toUpperCase(),
      },
    }
  } else {
    if (!d.routingNumber || !d.accountNumber) {
      throw new Error('ACH affiliate payout missing routingNumber/accountNumber')
    }
    recipientInput = {
      ...common,
      paymentMethod: 'ach',
      electronicAccountType: mapAccountType(d.accountType),
    }
  }

  const created = await createRecipient(recipientInput)
  await cachePayoutRecipient({
    userId: input.affiliateUserId,
    paymentMethod: input.paymentMethod,
    routingNumber: routingForKey,
    accountNumberLast4: last4,
    mercuryRecipientId: created.id,
    mercuryRecipientStatus: created.status,
    recipientName: d.accountHolderName,
    recipientEmail: input.userEmail,
  })
  return created.id
}

export interface AffiliatePollItem {
  affiliatePayoutId: string
  mercuryRecipientId: string
  amountUsd: number
  paymentMethod: 'ach' | 'international_wire'
}

export interface AffiliatePollOutcome {
  affiliatePayoutId: string
  mercuryRequestId: string
  status: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled' | 'error'
  error?: string
}

export async function pollAffiliateMercurySends(items: AffiliatePollItem[]): Promise<{
  polled: number
  outcomes: AffiliatePollOutcome[]
}> {
  if (process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED !== 'true') {
    throw new Error('Affiliate provider dispatch is disabled')
  }
  await assertPayoutMoneyAuthoritySchemaReady()
  if (!isMercuryWriteConfigured() || !Array.isArray(items) || items.length === 0) {
    return { polled: 0, outcomes: [] }
  }
  const outcomes: AffiliatePollOutcome[] = []
  for (const it of items) {
    if (!it.mercuryRecipientId) {
      outcomes.push({ affiliatePayoutId: it.affiliatePayoutId, mercuryRequestId: '', status: 'error', error: 'no cached recipient on payout row' })
      continue
    }
    try {
      const method: 'ach' | 'internationalWire' =
        it.paymentMethod === 'international_wire' ? 'internationalWire' : 'ach'
      const result = await requestSendMoney({
        recipientId: it.mercuryRecipientId,
        amount: Number(it.amountUsd),
        paymentMethod: method,
        payoutRequestId: it.affiliatePayoutId,
        kind: 'affiliate',
        initiatedVia: 'affiliate_cron_poll',
      })
      outcomes.push({ affiliatePayoutId: it.affiliatePayoutId, mercuryRequestId: result.requestId, status: result.status })
    } catch (err: any) {
      const isMerc = err instanceof MercuryWriteError
      outcomes.push({
        affiliatePayoutId: it.affiliatePayoutId,
        mercuryRequestId: '',
        status: 'error',
        error: isMerc
          ? `Mercury provider poll failed (HTTP ${err.statusCode})`
          : 'Affiliate Mercury poll failed; see typed provider audit',
      })
    }
  }
  return { polled: items.length, outcomes }
}

async function callbackToMainApp(body: Record<string, unknown>): Promise<void> {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    console.error('[affiliate-payout] DISCORD_BOT_INTERNAL_SECRET not set — cannot callback')
    return
  }
  const url = `${MAIN_APP_BASE_URL}/api/admin/affiliate-payouts/mercury-callback`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    console.error('[affiliate-payout] callback returned non-2xx', { status: res.status })
  }
}
