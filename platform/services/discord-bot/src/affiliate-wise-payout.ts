import {
  assertPayoutMoneyAuthoritySchemaReady,
  getCachedWiseRecipient,
  cacheWiseRecipient,
  logBotEvent,
  ProviderAuditPersistenceError,
} from './db'
import {
  createQuote,
  createEmailRecipient,
  createTransfer,
  fundTransfer,
  getTransferStatus,
  isPaidWiseStatus,
  isTerminalWiseStatus,
  isWiseWriteConfigured,
  PER_AFFILIATE_PAYOUT_CAP_USD,
  WiseWriteError,
} from './wise'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''
const WISE_PROFILE_ID = process.env.WISE_PROFILE_ID || ''

export interface IncomingAffiliateWisePayoutPayload {
  affiliatePayoutId: string
  affiliateUserId: string
  userEmail: string | null
  userName: string | null

  amountUsd: number

  accountHolderName: string

  wiseEmail: string

  wiseCurrency: string

  reference?: string
}

interface AffiliateWiseCallbackBinding {
  affiliatePayoutId: string
  wiseTransferId: string
  executionAttemptId: string
}

class AffiliateWiseBindingAcknowledgementError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'AffiliateWiseBindingAcknowledgementError'
  }
}

const AFFILIATE_WISE_BINDING_ACK_ATTEMPTS = 3

function validateAffiliateWisePayoutInput(
  input: IncomingAffiliateWisePayoutPayload,
): string | null {
  const amount = Number(input?.amountUsd)
  if (!Number.isFinite(amount) || amount <= 0 || amount > PER_AFFILIATE_PAYOUT_CAP_USD) {
    return 'Affiliate Wise amount is invalid or exceeds the configured cap'
  }
  const accountHolderName = (input?.accountHolderName ?? '').trim()
    || (input?.userName ?? '').trim()
  if (!accountHolderName) return 'Wise account-holder name is required'
  const email = String(input?.wiseEmail ?? '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Wise destination email is invalid'
  }
  if (!/^[A-Za-z]{3}$/.test(String(input?.wiseCurrency ?? '').trim())) {
    return 'Wise destination currency must be a three-letter ISO code'
  }
  return null
}

export async function handleIncomingAffiliateWisePayout(
  input: IncomingAffiliateWisePayoutPayload,
): Promise<{ ok: boolean; providerBoundary: 'not_entered' | 'accepted'; reason?: string }> {
  if (process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED !== 'true') {
    return { ok: false, providerBoundary: 'not_entered', reason: 'Affiliate provider dispatch is disabled' }
  }
  await assertPayoutMoneyAuthoritySchemaReady()
  if (!isWiseWriteConfigured()) {
    return { ok: false, providerBoundary: 'not_entered', reason: 'Wise write token/profile/private-key not configured on bot' }
  }
  if (!input?.affiliatePayoutId || !input?.affiliateUserId) {
    return { ok: false, providerBoundary: 'not_entered', reason: 'affiliatePayoutId and affiliateUserId required' }
  }
  if (!input?.wiseEmail || !input?.wiseCurrency) {
    return { ok: false, providerBoundary: 'not_entered', reason: 'wiseEmail and wiseCurrency required' }
  }
  const validationError = validateAffiliateWisePayoutInput(input)
  if (validationError) {
    return { ok: false, providerBoundary: 'not_entered', reason: validationError }
  }
  void executeAffiliateWisePayout(input).catch(err => {
    console.error('[affiliate-wise-payout] asynchronous execution failed; see typed provider audit', {
      errorType: err?.name ?? 'Error',
    })
  })
  return { ok: true, providerBoundary: 'accepted' }
}

export async function executeAffiliateWisePayout(input: IncomingAffiliateWisePayoutPayload): Promise<void> {
  const affiliatePayoutId = input.affiliatePayoutId
  const amount = Number(input.amountUsd)

  if (!Number.isFinite(amount) || amount <= 0 || amount > PER_AFFILIATE_PAYOUT_CAP_USD) {
    throw new Error('Affiliate Wise amount failed defensive validation')
  }

  const accountHolderName = (input.accountHolderName ?? '').trim() || (input.userName ?? '').trim()
  if (!accountHolderName) {
    throw new Error('Affiliate Wise account-holder name failed defensive validation')
  }
  const email = String(input.wiseEmail).toLowerCase()
  const currency = String(input.wiseCurrency).toUpperCase()

  const initiatedVia = `affiliate_wise_${affiliatePayoutId}`

  try {

    const quote = await createQuote({
      sourceCurrency: 'USD',
      targetCurrency: currency,
      sourceAmount: amount,
      payoutRequestId: affiliatePayoutId,
      initiatedVia,
      moneyRecordKind: 'affiliate_payout',
    })

    let recipientId: string
    const cached = await getCachedWiseRecipient({
      userId: input.affiliateUserId,
      email,
      currency,
    })
    if (cached?.wise_recipient_id) {
      recipientId = cached.wise_recipient_id
    } else {
      const recipient = await createEmailRecipient({
        accountHolderName,
        email,
        currency,
        payoutRequestId: affiliatePayoutId,
        initiatedVia,
        moneyRecordKind: 'affiliate_payout',
      })
      recipientId = recipient.id
      await cacheWiseRecipient({
        userId: input.affiliateUserId,
        email,
        currency,
        wiseRecipientId: recipient.id,
        recipientName: accountHolderName,
        wiseProfileId: WISE_PROFILE_ID || null,
      })
    }

    const transfer = await createTransfer({
      recipientId,
      quoteId: quote.id,
      payoutRequestId: affiliatePayoutId,
      reference: input.reference || 'Pilot affiliate payout',
      initiatedVia,
      moneyRecordKind: 'affiliate_payout',
    })

    const executionAttemptId = affiliatePayoutId
    await callbackToMainApp({
      affiliatePayoutId,
      stage: 'transfer_created',
      wiseTransferId: transfer.id,
      wiseQuoteId: quote.id,
      wiseRecipientId: recipientId,
      wiseSendStatus: 'incoming_payment_waiting',
      executionAttemptId,
    }, {
      affiliatePayoutId,
      wiseTransferId: transfer.id,
      executionAttemptId,
    })

    const fundResult = await fundTransfer({
      transferId: transfer.id,
      payoutRequestId: affiliatePayoutId,
      initiatedVia,
      moneyRecordKind: 'affiliate_payout',
    })

    await callbackToMainApp({
      affiliatePayoutId,
      stage: 'funded',
      wiseTransferId: transfer.id,
      wiseSendStatus: 'processing',
    })

    await logBotEvent({
      type: 'wise_affiliate_send_filed',
      data: {
        affiliatePayoutId,
        wiseTransferId: transfer.id,
        wiseQuoteId: quote.id,
        sourceCurrency: 'USD',
        targetCurrency: currency,
        amount,
        scaChallenged: fundResult.scaChallenged,
      },
    })
  } catch (err: any) {
    if (err instanceof ProviderAuditPersistenceError) {
      console.error('[ALERT][affiliate-wise-payout] provider outcome quarantined; do not retry blindly', {
        affiliatePayoutId,
        phase: err.phase,
        rail: err.rail,
      })
      return
    }
    if (err instanceof AffiliateWiseBindingAcknowledgementError) {
      console.error('[ALERT][affiliate-wise-payout] transfer created but local binding acknowledgement is unknown; transfer left unfunded', {
        affiliatePayoutId,
      })
      return
    }
    const isWise = err instanceof WiseWriteError
    const reason = isWise
      ? `Wise provider request failed (HTTP ${err.statusCode})`
      : 'Affiliate Wise execution failed; see typed provider audit'
    await logBotEvent({
      type: 'wise_affiliate_send_failed',
      data: { affiliatePayoutId, reason },
    })

  }
}

export interface AffiliateWisePollItem {
  affiliatePayoutId: string
  wiseTransferId: string
}

export interface AffiliateWisePollResult {
  checked: number
  terminal: number
  errors: string[]
}

export async function pollAffiliateWiseTransfers(
  items: AffiliateWisePollItem[],
): Promise<AffiliateWisePollResult> {
  if (process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED !== 'true') {
    throw new Error('Affiliate provider dispatch is disabled')
  }
  await assertPayoutMoneyAuthoritySchemaReady()
  const result: AffiliateWisePollResult = { checked: 0, terminal: 0, errors: [] }
  if (!isWiseWriteConfigured()) {
    result.errors.push('Wise write not configured on bot')
    return result
  }
  if (!Array.isArray(items) || items.length === 0) return result

  for (const row of items) {
    if (!row.wiseTransferId) continue
    result.checked++
    try {
      const state = await getTransferStatus(
        row.wiseTransferId,
        row.affiliatePayoutId,
        'affiliate_payout',
      )
      const isTerminal = isTerminalWiseStatus(state.status)
      const isPaid = isPaidWiseStatus(state.status)

      await callbackToMainApp({
        affiliatePayoutId: row.affiliatePayoutId,
        stage: isPaid ? 'paid' : (isTerminal ? 'terminal_other' : 'in_progress'),
        wiseTransferId: row.wiseTransferId,
        wiseSendStatus: state.status as any,
        ...(isTerminal && !isPaid
          ? { error: `Terminal Wise status: ${state.status}` }
          : {}),
      })

      if (isTerminal) result.terminal++
    } catch (err: any) {
      const status = err instanceof WiseWriteError ? ` HTTP ${err.statusCode}` : ''
      result.errors.push(`${row.affiliatePayoutId}: Wise provider poll failed${status}`)
    }
  }

  return result
}

interface AffiliateWiseCallbackBody {
  affiliatePayoutId: string
  stage: 'transfer_created' | 'funded' | 'paid' | 'terminal_other' | 'in_progress' | 'failed'
  wiseTransferId?: string
  wiseRecipientId?: string
  wiseQuoteId?: string
  wiseSendStatus?:
    | 'proposing'
    | 'incoming_payment_waiting'
    | 'incoming_payment_initiated'
    | 'processing'
    | 'funds_converted'
    | 'outgoing_payment_sent'
    | 'bounced_back'
    | 'cancelled'
    | 'funds_refunded'
    | 'charged_back'
    | 'unknown'
    | 'failed'
  error?: string
  executionAttemptId?: string
}

async function callbackToMainApp(
  body: AffiliateWiseCallbackBody,
  expectedBinding?: AffiliateWiseCallbackBinding,
): Promise<void> {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    if (expectedBinding) {
      throw new AffiliateWiseBindingAcknowledgementError(
        'Internal callback secret is unavailable',
      )
    }
    console.error('[affiliate-wise-payout] internal callback secret is unavailable')
    return
  }
  const url = `${MAIN_APP_BASE_URL}/api/admin/affiliate-payouts/wise-callback`
  if (expectedBinding) {
    for (let attempt = 1; attempt <= AFFILIATE_WISE_BINDING_ACK_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        })
        const acknowledgement = await res.json().catch(() => null) as {
          ok?: unknown
          binding?: Partial<AffiliateWiseCallbackBinding>
        } | null
        if (
          res.ok
          && acknowledgement?.ok === true
          && acknowledgement.binding?.affiliatePayoutId === expectedBinding.affiliatePayoutId
          && acknowledgement.binding?.wiseTransferId === expectedBinding.wiseTransferId
          && acknowledgement.binding?.executionAttemptId === expectedBinding.executionAttemptId
        ) {
          return
        }
        if (res.status >= 400 && res.status < 500) {
          throw new AffiliateWiseBindingAcknowledgementError(
            `Transfer binding callback was refused (HTTP ${res.status})`,
          )
        }
      } catch (error) {
        if (
          error instanceof AffiliateWiseBindingAcknowledgementError
          && !error.retryable
        ) {
          throw error
        }
      }
      if (attempt < AFFILIATE_WISE_BINDING_ACK_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, attempt * 50))
      }
    }
    throw new AffiliateWiseBindingAcknowledgementError(
      'Transfer binding callback acknowledgement remained unknown after bounded retries',
    )
  }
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
    console.error('[affiliate-wise-payout] callback returned non-2xx', { status: res.status })
  }
}
