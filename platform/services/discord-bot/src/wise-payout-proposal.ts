import {
  getCachedWiseRecipient,
  cacheWiseRecipient,
  claimApprovedWisePayoutExecution,
  persistWiseQuoteForExecution,
  persistWiseRecipientForExecution,
  persistWiseTransferAcceptance,
  persistWiseFundedStatus,
  markWisePreExecutionFailed,
  markWiseExecutionUncertain,
  withPayoutExecutionLease,
  getWisePayoutById,
  getWisePayoutsToPoll,
  type WisePayoutRow,
  logBotEvent,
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
  PER_PAYOUT_CAP_USD,
  PER_PAYOUT_NET_CAP_USD,
  WiseWriteError,
} from './wise'
import { notifyPayoutFiled } from './telegram'
import { validateImmutableDispatchCommand } from './payout-payment-terms'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''
const WISE_PROFILE_ID = process.env.WISE_PROFILE_ID || ''

export interface IncomingWisePayoutProposalPayload {
  payoutRequestId: string
  executionClaimProtocol?: number
  executionAttemptId?: string
  paymentTermsSha256?: string
  approvalEvidenceSha256?: string
}

export const WISE_PAYOUT_EXECUTION_CLAIM_PROTOCOL = 3
const SHA256 = /^[a-f0-9]{64}$/

async function failWiseBeforeExecution(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
  callback?: boolean
}): Promise<boolean> {
  const reason = String(input.reason || 'Unknown pre-execution Wise refusal').slice(0, 2000)
  const marked = await markWisePreExecutionFailed({
    payoutRequestId: input.payoutRequestId,
    executionAttemptId: input.executionAttemptId,
    reason,
  }).catch(err => {
    console.error('[wise-payout-proposal] failed to persist pre-execution Wise failure:', err?.message)
    return false
  })
  if (!marked) {
    console.warn(
      `[wise-payout-proposal] pre-execution failure CAS refused for payout=${input.payoutRequestId}; ` +
      'the attempt is stale or vendor work may already own the rail',
    )
  }
  if (input.callback !== false) {
    await callbackToMainApp({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId: input.executionAttemptId,
      stage: 'failed',
      error: reason,
    }).catch(err => {
      console.error('[wise-payout-proposal] pre-execution failure callback failed:', err?.message)
    })
  }
  return marked
}

interface ParsedWiseDetails {
  accountHolderName: string
  email: string
  country: string
  currency: string
  reference?: string
}

function parseWiseDetails(raw: any): ParsedWiseDetails | null {
  if (!raw) return null
  let p: any = raw
  if (typeof raw === 'string') {
    try { p = JSON.parse(raw) } catch { return null }
  }

  if (p && typeof p === 'object' && typeof p.value === 'string' && !p.email) {
    try { p = JSON.parse(p.value) } catch { return null }
  }
  if (!p?.accountHolderName || !p?.email || !p?.currency) return null
  return {
    accountHolderName: String(p.accountHolderName),
    email: String(p.email).toLowerCase(),
    country: p.country ? String(p.country) : '',
    currency: String(p.currency).toUpperCase(),
    reference: p.reference ? String(p.reference) : undefined,
  }
}

export async function handleIncomingWisePayoutProposal(
  input: IncomingWisePayoutProposalPayload,
): Promise<{ ok: boolean; reason?: string }> {

  if (input.executionClaimProtocol !== WISE_PAYOUT_EXECUTION_CLAIM_PROTOCOL) {
    const attempt = String(input.executionAttemptId ?? '').trim()
    if (input.payoutRequestId && attempt && attempt.length <= 64) {
      await failWiseBeforeExecution({
        payoutRequestId: input.payoutRequestId,
        executionAttemptId: attempt,
        reason: 'payout execution claim protocol v3 required',
        callback: false,
      })
    }
    return { ok: false, reason: 'payout execution claim protocol v3 required' }
  }
  const executionAttemptId = String(input.executionAttemptId ?? '').trim()
  if (!executionAttemptId || executionAttemptId.length > 64) {
    return { ok: false, reason: 'valid executionAttemptId required' }
  }
  const paymentTermsSha256 = String(input.paymentTermsSha256 ?? '')
    .trim()
    .toLowerCase()
  const approvalEvidenceSha256 = String(input.approvalEvidenceSha256 ?? '')
    .trim()
    .toLowerCase()
  if (!SHA256.test(paymentTermsSha256) || !SHA256.test(approvalEvidenceSha256)) {
    const reason = 'valid immutable payment/evidence hashes required'
    await failWiseBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
      callback: false,
    })
    return { ok: false, reason }
  }
  if (!isWiseWriteConfigured()) {
    const reason = 'Wise write token/profile/private-key not configured on bot'
    await failWiseBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
      callback: false,
    })
    return { ok: false, reason }
  }

  void executeApprovedWisePayout(
    input.payoutRequestId,
    executionAttemptId,
    paymentTermsSha256,
    approvalEvidenceSha256,
  ).catch(async err => {
    const reason = `Wise executor failed before final claim: ${err?.message ?? 'unknown error'}`
    console.error('[wise-payout-proposal] executeApprovedWisePayout threw:', err?.message)
    await failWiseBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
    })
  })
  return { ok: true }
}

export async function executeApprovedWisePayout(
  payoutRequestId: string,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
): Promise<void> {
  const payout = await getWisePayoutById(
    payoutRequestId,
    executionAttemptId,
    paymentTermsSha256,
    approvalEvidenceSha256,
  )
  if (!payout) {
    console.warn(`[wise-payout-proposal] no payout row for ${payoutRequestId}`)
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason: 'Wise payout row was not found before execution',
    })
    return
  }

  if (payout.kyc_status !== 'approved' || payout.kyc_provider !== 'idenfy') {
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason: `KYC not iDenfy-verified (kyc_status='${payout.kyc_status ?? 'none'}', kyc_provider='${payout.kyc_provider ?? 'none'}') — manual/legacy approval no longer qualifies for payout`,
    })
    return
  }

  const details = parseWiseDetails(payout.payment_details)
  if (!details) {
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason: 'payment_details missing or unparseable (Wise expects {accountHolderName, email, currency})',
    })
    return
  }

  const ownerEmail = String(payout.user_email ?? '').trim().toLowerCase()
  const wiseEmail = details.email.trim().toLowerCase()
  if (payout.user_email_verified !== true) {
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason: 'Wise payout owner account email is not verified',
    })
    return
  }
  if (!ownerEmail || wiseEmail !== ownerEmail) {
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason: 'Wise payout email does not match the payout owner account email',
    })
    return
  }

  const commandValidation = validateImmutableDispatchCommand({
    rail: 'wise',
    terms: {
      payoutRequestId,
      grossAmountCents: Number(payout.command_gross_amount_cents),
      netAmountCents: Number(payout.command_net_amount_cents),
      traderShareBps: Number(payout.command_trader_share_bps),
      paymentMethod: String(payout.command_payment_method),
      destinationFingerprintSha256:
        String(payout.command_destination_fingerprint_sha256),
      approvalEvidenceSha256:
        String(payout.command_approval_evidence_sha256),
      paymentTermsSha256: String(payout.command_payment_terms_sha256),
      snapshotPaymentTerms: payout.snapshot_payment_terms,
      evidencePaymentTerms: payout.evidence_payment_terms,
      approvalEvidence: payout.ai_eval_evidence,
      paymentDetails: payout.payment_details,
    },
    maxGrossCents: PER_PAYOUT_CAP_USD * 100,
    maxNetCents: PER_PAYOUT_NET_CAP_USD * 100,
  })
  if (!commandValidation.ok) {
    await failWiseBeforeExecution({
      payoutRequestId,
      executionAttemptId,
      reason:
        `Immutable Wise dispatch command refused: ${commandValidation.reason}`,
    })
    return
  }
  const grossAmount = Number(payout.command_gross_amount_cents) / 100
  const netAmountToSend = Number(payout.command_net_amount_cents) / 100

  const initiatedVia = `auto_post_eval_${payoutRequestId}`
  const leaseAcquired = await withPayoutExecutionLease({
    rail: 'wise',
    payoutRequestId,
    executionAttemptId,
  }, async () => {
    const executionClaimed = await claimApprovedWisePayoutExecution(
      payoutRequestId,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
    )
    if (!executionClaimed) {
      console.warn(
        `[wise-payout-proposal] execution claim refused for payout=${payoutRequestId}; ` +
        'status is no longer approved/claimable or the same-attempt recovery row is not stale',
      )
      return
    }

    const current = await getWisePayoutById(
      payoutRequestId,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
    )
    if (!current || current.wise_execution_attempt_id !== executionAttemptId) {
      console.warn(`[wise-payout-proposal] attempt changed after claim for payout=${payoutRequestId}`)
      return
    }

    try {
      if (current.wise_transfer_id) {
        await resumeExistingWiseTransfer({
          payout: current,
          details,
          grossAmount,
          netAmountToSend,
          executionAttemptId,
          initiatedVia,
        })
        return
      }

      let quoteId = current.wise_quote_id
      if (!quoteId) {
        const quote = await createQuote({
          sourceCurrency: 'USD',
          targetCurrency: details.currency,
          sourceAmount: netAmountToSend,
          payoutRequestId,
          initiatedVia,
        })
        quoteId = quote.id
        if (!await persistWiseQuoteForExecution({
          payoutRequestId,
          executionAttemptId,
          wiseQuoteId: quoteId,
        })) {
          throw new Error('Wise accepted the quote, but attempt-owned quote persistence was refused')
        }
      }

      let recipientId = current.wise_recipient_id
      if (!recipientId) {
        const cached = await getCachedWiseRecipient({
          userId: current.user_id,
          email: details.email,
          currency: details.currency,
        })
        if (cached?.wise_recipient_id) {
          recipientId = cached.wise_recipient_id
        } else {
          const recipient = await createEmailRecipient({
            accountHolderName: details.accountHolderName,
            email: details.email,
            currency: details.currency,
            payoutRequestId,
            initiatedVia,
          })
          recipientId = recipient.id
          await cacheWiseRecipient({
            userId: current.user_id,
            email: details.email,
            currency: details.currency,
            wiseRecipientId: recipient.id,
            recipientName: details.accountHolderName,
            wiseProfileId: WISE_PROFILE_ID || null,
          })
        }
        if (!await persistWiseRecipientForExecution({
          payoutRequestId,
          executionAttemptId,
          wiseRecipientId: recipientId,
        })) {
          throw new Error('Wise accepted/resolved the recipient, but attempt-owned persistence was refused')
        }
      }

      const transfer = await createTransfer({
        recipientId,
        quoteId,
        payoutRequestId,
        idempotencyKey: executionAttemptId,
        reference: details.reference || 'Pilot payout',
        initiatedVia,
      })
      if (!await persistWiseTransferAcceptance({
        payoutRequestId,
        executionAttemptId,
        wiseTransferId: transfer.id,
        wiseQuoteId: quoteId,
        wiseRecipientId: recipientId,
        wiseSendStatus: 'incoming_payment_waiting',
      })) {
        throw new Error('Wise accepted the transfer, but attempt-owned provider persistence was refused')
      }

      await callbackToMainApp({
        payoutRequestId,
        executionAttemptId,
        stage: 'transfer_created',
        wiseTransferId: transfer.id,
        wiseQuoteId: quoteId,
        wiseRecipientId: recipientId,
        wiseSendStatus: 'incoming_payment_waiting',
      }).catch(err => {
        console.warn('[wise-payout-proposal] transfer_created callback failed after durable persistence; continuing to fund:', err?.message)
      })

      await fundAndPublishWiseTransfer({
        payout: current,
        details,
        grossAmount,
        netAmountToSend,
        executionAttemptId,
        initiatedVia,
        transferId: transfer.id,
        quoteId,
      })
    } catch (err: any) {
      const isWise = err instanceof WiseWriteError
      const reason = isWise ? `Wise ${err.statusCode}: ${err.message}` : (err?.message ?? 'unknown error')
      const uncertainReason = `UNCERTAIN after Wise execution claim ${executionAttemptId}: ${reason}`
      await markWiseExecutionUncertain({
        payoutRequestId,
        executionAttemptId,
        reason: uncertainReason,
      }).catch(dbErr => {
        console.error('[wise-payout-proposal] failed to persist uncertain Wise state:', dbErr?.message)
        return false
      })
      await logBotEvent({
        type: 'wise_send_uncertain',
        data: { payoutRequestId, executionAttemptId, reason },
      })
    }
  })
  if (!leaseAcquired) {
    console.warn(
      `[wise-payout-proposal] execution lease busy for payout=${payoutRequestId}; ` +
      `attempt=${executionAttemptId} already has a live worker`,
    )
  }
}

async function resumeExistingWiseTransfer(input: {
  payout: WisePayoutRow
  details: ParsedWiseDetails
  grossAmount: number
  netAmountToSend: number
  executionAttemptId: string
  initiatedVia: string
}): Promise<void> {
  const transferId = input.payout.wise_transfer_id as string
  const state = await getTransferStatus(transferId, input.payout.id)
  if (String(state.id) !== String(transferId)) {
    throw new Error(`Wise recovery transfer-id mismatch (expected ${transferId}, got ${state.id})`)
  }

  if (state.status === 'incoming_payment_waiting') {
    await fundAndPublishWiseTransfer({
      ...input,
      transferId,
      quoteId: input.payout.wise_quote_id ?? 'persisted-transfer',
    })
    return
  }

  const paid = isPaidWiseStatus(state.status)
  const terminal = isTerminalWiseStatus(state.status)
  if (!paid && !terminal) {

    await persistWiseFundedStatus({
      payoutRequestId: input.payout.id,
      executionAttemptId: input.executionAttemptId,
      wiseTransferId: transferId,
      wiseSendStatus: state.status,
    }).catch(() => false)
  }
  await callbackToMainApp({
    payoutRequestId: input.payout.id,
    executionAttemptId: input.executionAttemptId,
    stage: paid ? 'paid' : (terminal ? 'terminal_other' : 'funded'),
    wiseTransferId: transferId,
    wiseSendStatus: state.status as WiseCallbackBody['wiseSendStatus'],
    ...(terminal && !paid ? { error: `Terminal Wise status: ${state.status}` } : {}),
  })
}

async function fundAndPublishWiseTransfer(input: {
  payout: WisePayoutRow
  details: ParsedWiseDetails
  grossAmount: number
  netAmountToSend: number
  executionAttemptId: string
  initiatedVia: string
  transferId: string
  quoteId: string
}): Promise<void> {
  const fundResult = await fundTransfer({
    transferId: input.transferId,
    payoutRequestId: input.payout.id,
    initiatedVia: input.initiatedVia,
  })
  if (!await persistWiseFundedStatus({
    payoutRequestId: input.payout.id,
    executionAttemptId: input.executionAttemptId,
    wiseTransferId: input.transferId,
    wiseSendStatus: 'processing',
  })) {
    throw new Error('Wise accepted transfer funding, but attempt-owned funded-state persistence was refused')
  }
  await callbackToMainApp({
    payoutRequestId: input.payout.id,
    executionAttemptId: input.executionAttemptId,
    stage: 'funded',
    wiseTransferId: input.transferId,
    wiseSendStatus: 'processing',
  })
  await logBotEvent({
    type: 'wise_send_filed',
    data: {
      payoutRequestId: input.payout.id,
      wiseTransferId: input.transferId,
      wiseQuoteId: input.quoteId,
      sourceCurrency: 'USD',
      targetCurrency: input.details.currency,
      netAmount: input.netAmountToSend,
      scaChallenged: fundResult.scaChallenged,
    },
  })
  await notifyPayoutFiled({
    rail: 'wise',
    payoutRequestId: input.payout.id,
    traderName: input.payout.user_name ?? input.payout.user_email ?? input.payout.user_id,
    grossAmountUsd: input.grossAmount,
    netAmountUsd: input.netAmountToSend,
    paymentMethod: 'wise',
    vendorTransferId: input.transferId,
    vendorStatus: 'processing',
    targetCurrency: input.details.currency,
  }).catch(err => {
    console.warn('[wise-payout-proposal] notifyPayoutFiled (wise) swallowed:', err?.message)
  })
}

export interface WisePollResult {
  checked: number
  terminal: number
  errors: string[]
}

export async function pollWiseTransfers(limit = 25): Promise<WisePollResult> {
  const result: WisePollResult = { checked: 0, terminal: 0, errors: [] }
  if (!isWiseWriteConfigured()) {
    result.errors.push('Wise write not configured on bot')
    return result
  }

  const pending = await getWisePayoutsToPoll(limit)
  for (const row of pending) {
    result.checked++
    try {
      const state = await getTransferStatus(row.wise_transfer_id, row.payout_request_id)
      const isTerminal = isTerminalWiseStatus(state.status)
      const isPaid = isPaidWiseStatus(state.status)

      await callbackToMainApp({
        payoutRequestId: row.payout_request_id,
        executionAttemptId: row.wise_execution_attempt_id ?? undefined,
        stage: isPaid ? 'paid' : (isTerminal ? 'terminal_other' : 'in_progress'),
        wiseTransferId: row.wise_transfer_id,
        wiseSendStatus: state.status as any,
        ...(isTerminal && !isPaid
          ? { error: `Terminal Wise status: ${state.status}` }
          : {}),
      })

      if (isTerminal) result.terminal++
    } catch (err: any) {
      result.errors.push(`${row.payout_request_id}: ${err?.message ?? 'unknown'}`)
    }
  }

  return result
}

interface WiseCallbackBody {
  payoutRequestId: string
  executionAttemptId?: string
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
}

async function callbackToMainApp(body: WiseCallbackBody): Promise<void> {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    console.error('[wise-payout-proposal] DISCORD_BOT_INTERNAL_SECRET not set — cannot callback')
    return
  }
  const url = `${MAIN_APP_BASE_URL}/api/admin/payouts/wise-callback`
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
    console.error('[wise-payout-proposal] callback returned non-2xx:', res.status, await res.text().catch(() => ''))
  }
}
