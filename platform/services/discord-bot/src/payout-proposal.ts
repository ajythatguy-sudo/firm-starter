import { Client } from 'discord.js'
import {
  getPayoutProposalById,
  claimApprovedMercuryPayoutExecution,
  insertPayoutProposal,
  setPayoutProposalStatus,
  getCachedPayoutRecipient,
  cachePayoutRecipient,
  persistMercuryPayoutAcceptance,
  markMercuryPreExecutionFailed,
  markMercuryExecutionUncertain,
  withPayoutExecutionLease,
  logBotEvent,
} from './db'
import {
  createRecipient,
  requestSendMoney,
  isMercuryWriteConfigured,
  PER_PAYOUT_CAP_USD,
  PER_PAYOUT_NET_CAP_USD,
  MercuryWriteError,
} from './mercury'
import { notifyPayoutFiled } from './telegram'
import { validateImmutableDispatchCommand } from './payout-payment-terms'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''

export interface IncomingPayoutProposalPayload {
  payoutRequestId: string
  executionClaimProtocol?: number
  executionAttemptId?: string
  paymentTermsSha256?: string
  approvalEvidenceSha256?: string
}

export const PAYOUT_EXECUTION_CLAIM_PROTOCOL = 3
const SHA256 = /^[a-f0-9]{64}$/

async function failMercuryBeforeExecution(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
  callback?: boolean
}): Promise<boolean> {
  const reason = String(input.reason || 'Unknown pre-execution Mercury refusal').slice(0, 2000)
  const marked = await markMercuryPreExecutionFailed({
    payoutRequestId: input.payoutRequestId,
    executionAttemptId: input.executionAttemptId,
    reason,
  }).catch(err => {
    console.error('[payout-proposal] failed to persist pre-execution Mercury failure:', err?.message)
    return false
  })
  if (!marked) {
    console.warn(
      `[payout-proposal] pre-execution failure CAS refused for payout=${input.payoutRequestId}; ` +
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
      console.error('[payout-proposal] pre-execution failure callback failed:', err?.message)
    })
  }
  return marked
}

export async function handleIncomingPayoutProposal(
  _client: Client,
  input: IncomingPayoutProposalPayload,
): Promise<{ ok: boolean; proposalId?: number; reason?: string }> {

  if (input.executionClaimProtocol !== PAYOUT_EXECUTION_CLAIM_PROTOCOL) {
    const attempt = String(input.executionAttemptId ?? '').trim()
    if (input.payoutRequestId && attempt && attempt.length <= 64) {
      await failMercuryBeforeExecution({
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
    await failMercuryBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
      callback: false,
    })
    return { ok: false, reason }
  }
  if (!isMercuryWriteConfigured()) {
    const reason = 'Mercury write token not configured on bot'
    await failMercuryBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
      callback: false,
    })
    return { ok: false, reason }
  }

  let id: number
  try {
    ;({ id } = await insertPayoutProposal({
      payoutRequestId: input.payoutRequestId,
      requiredApprovals: 0,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }))

    await setPayoutProposalStatus(id, 'approved', { decidedAt: true })
  } catch (err: any) {
    const reason = `Mercury proposal setup failed before execution: ${err?.message ?? 'unknown error'}`
    await failMercuryBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
      callback: false,
    })
    return { ok: false, reason }
  }
  void executeApprovedPayout(
    id,
    executionAttemptId,
    paymentTermsSha256,
    approvalEvidenceSha256,
    input.payoutRequestId,
  ).catch(async err => {
    const reason = `Mercury executor failed before final claim: ${err?.message ?? 'unknown error'}`
    console.error('[payout-proposal] executeApprovedPayout threw:', err?.message)
    await failMercuryBeforeExecution({
      payoutRequestId: input.payoutRequestId,
      executionAttemptId,
      reason,
    })
  })

  return { ok: true, proposalId: id }
}

export async function executeApprovedPayout(
  proposalId: number,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
  expectedPayoutRequestId?: string,
): Promise<void> {
  const proposal = await getPayoutProposalById(
    proposalId,
    executionAttemptId,
    paymentTermsSha256,
    approvalEvidenceSha256,
  )
  if (!proposal) {
    if (expectedPayoutRequestId) {
      await failMercuryBeforeExecution({
        payoutRequestId: expectedPayoutRequestId,
        executionAttemptId,
        reason: `Mercury proposal audit row ${proposalId} was not found before execution`,
      })
    }
    return
  }
  if (
    expectedPayoutRequestId
    && proposal.payout_request_id !== expectedPayoutRequestId
  ) {
    console.error(
      `[payout-proposal] proposal ${proposalId} belongs to ` +
      `${proposal.payout_request_id}, expected ${expectedPayoutRequestId}`,
    )
    return
  }

  if (proposal.kyc_status !== 'approved' || proposal.kyc_provider !== 'idenfy') {
    const reason = `KYC not iDenfy-verified (kyc_status='${proposal.kyc_status ?? 'none'}', kyc_provider='${proposal.kyc_provider ?? 'none'}') — manual/legacy approval no longer qualifies for payout`
    await failMercuryBeforeExecution({
      payoutRequestId: proposal.payout_request_id,
      executionAttemptId,
      reason,
    })
    await setPayoutProposalStatus(proposalId, 'failed', { sentAt: true, failureReason: reason })
    return
  }

  const paymentDetails = parsePaymentDetails(proposal.payment_details)
  if (!paymentDetails) {
    const reason = 'payment_details missing or unparseable'
    await failMercuryBeforeExecution({
      payoutRequestId: proposal.payout_request_id,
      executionAttemptId,
      reason,
    })
    await setPayoutProposalStatus(proposalId, 'failed', {
      sentAt: true,
      failureReason: reason,
    })
    return
  }

  const commandValidation = validateImmutableDispatchCommand({
    rail: 'mercury',
    terms: {
      payoutRequestId: proposal.payout_request_id,
      grossAmountCents: Number(proposal.command_gross_amount_cents),
      netAmountCents: Number(proposal.command_net_amount_cents),
      traderShareBps: Number(proposal.command_trader_share_bps),
      paymentMethod: String(proposal.command_payment_method),
      destinationFingerprintSha256:
        String(proposal.command_destination_fingerprint_sha256),
      approvalEvidenceSha256:
        String(proposal.command_approval_evidence_sha256),
      paymentTermsSha256: String(proposal.command_payment_terms_sha256),
      snapshotPaymentTerms: proposal.snapshot_payment_terms,
      evidencePaymentTerms: proposal.evidence_payment_terms,
      approvalEvidence: proposal.ai_eval_evidence,
      paymentDetails: proposal.payment_details,
    },
    maxGrossCents: PER_PAYOUT_CAP_USD * 100,
    maxNetCents: PER_PAYOUT_NET_CAP_USD * 100,
  })
  if (!commandValidation.ok) {
    const reason =
      `Immutable Mercury dispatch command refused: ${commandValidation.reason}`
    await failMercuryBeforeExecution({
      payoutRequestId: proposal.payout_request_id,
      executionAttemptId,
      reason,
    })
    await setPayoutProposalStatus(proposalId, 'failed', { sentAt: true, failureReason: reason })
    return
  }
  const grossAmount = Number(proposal.command_gross_amount_cents) / 100
  const netAmountToWire = Number(proposal.command_net_amount_cents) / 100
  const commandPaymentMethod = String(proposal.command_payment_method)

  const leaseAcquired = await withPayoutExecutionLease({
    rail: 'mercury',
    payoutRequestId: proposal.payout_request_id,
    executionAttemptId,
  }, async () => {
    const executionClaimed = await claimApprovedMercuryPayoutExecution(
      proposal.payout_request_id,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
    )
    if (!executionClaimed) {
      console.warn(
        `[payout-proposal] execution claim refused for payout=${proposal.payout_request_id}; ` +
        'status is no longer approved/claimable or the same-attempt recovery row is not stale',
      )
      return
    }

    try {
      const recipientId = await ensureMercuryRecipient(
        { ...proposal, payment_method: commandPaymentMethod },
        paymentDetails,
      )

      const pm = commandPaymentMethod.toLowerCase()
      const sendPaymentMethod: 'ach' | 'domesticWire' | 'internationalWire' =
        pm === 'international_wire' ? 'internationalWire'
        : pm === 'wire' ? 'domesticWire'
        : 'ach'
      const mercuryResp = await requestSendMoney({
        recipientId,
        amount: netAmountToWire,
        paymentMethod: sendPaymentMethod,
        payoutRequestId: proposal.payout_request_id,
        idempotencyKey: executionAttemptId,
        externalMemo: `Pilot payout #${proposal.payout_request_id.slice(0, 12)} (${proposal.command_trader_share_bps / 100}% of gross)`,
        note: `Trader: ${proposal.user_name ?? proposal.user_email ?? proposal.user_id} — gross $${grossAmount} → net $${netAmountToWire}`,
        initiatedVia: `auto_post_eval_${proposalId}`,
      })

      const persisted = await persistMercuryPayoutAcceptance({
        payoutRequestId: proposal.payout_request_id,
        executionAttemptId,
        mercuryRequestId: mercuryResp.requestId,
        mercuryRecipientId: recipientId,
        mercurySendStatus: mercuryResp.status,
      })
      if (!persisted) {
        throw new Error('Mercury accepted the request, but attempt-owned provider persistence was refused')
      }

      await setPayoutProposalStatus(proposalId, 'sent', { sentAt: true })
      await logBotEvent({
        type: 'mercury_send_filed',
        data: {
          proposalId,
          payoutRequestId: proposal.payout_request_id,
          mercuryRequestId: mercuryResp.requestId,
          mercuryStatus: mercuryResp.status,
        },
      })

      await callbackToMainApp({
        payoutRequestId: proposal.payout_request_id,
        executionAttemptId,
        stage: 'filed',
        mercuryRequestId: mercuryResp.requestId,
        mercurySendStatus: mercuryResp.status,
        mercuryRecipientId: recipientId,
      })

      await notifyPayoutFiled({
        rail: 'mercury',
        payoutRequestId: proposal.payout_request_id,
        traderName: proposal.user_name ?? proposal.user_email ?? proposal.user_id,
        grossAmountUsd: grossAmount,
        netAmountUsd: netAmountToWire,
        paymentMethod: sendPaymentMethod,
        vendorTransferId: mercuryResp.requestId,
        vendorStatus: mercuryResp.status,
      }).catch(err => {
        console.warn('[payout-proposal] notifyPayoutFiled (mercury) swallowed:', err?.message)
      })
    } catch (err: any) {
      const isMerc = err instanceof MercuryWriteError
      const reason = isMerc ? `Mercury ${err.statusCode}: ${err.message}` : (err?.message ?? 'unknown error')
      const uncertainReason = `UNCERTAIN after Mercury execution claim ${executionAttemptId}: ${reason}`
      await markMercuryExecutionUncertain({
        payoutRequestId: proposal.payout_request_id,
        executionAttemptId,
        reason: uncertainReason,
      }).catch(dbErr => {
        console.error('[payout-proposal] failed to persist uncertain Mercury state:', dbErr?.message)
        return false
      })
      await setPayoutProposalStatus(proposalId, 'approved', { failureReason: uncertainReason })
      await logBotEvent({
        type: 'mercury_send_uncertain',
        data: { proposalId, payoutRequestId: proposal.payout_request_id, executionAttemptId, reason },
      })
    }
  })
  if (!leaseAcquired) {
    console.warn(
      `[payout-proposal] execution lease busy for payout=${proposal.payout_request_id}; ` +
      `attempt=${executionAttemptId} already has a live worker`,
    )
  }
}

async function ensureMercuryRecipient(
  proposal: { user_id: string; user_email: string | null; user_name: string | null; payout_request_id: string; payment_method: string | null },
  details: ParsedPaymentDetails,
): Promise<string> {
  const last4 = String(details.accountNumber).slice(-4)
  const cached = await getCachedPayoutRecipient({
    userId: proposal.user_id,
    paymentMethod: proposal.payment_method ?? 'ach',
    routingNumber: details.routingNumber,
    accountNumberLast4: last4,
  })
  if (cached && cached.mercury_recipient_status !== 'deleted') {
    return cached.mercury_recipient_id
  }

  const pm = (proposal.payment_method ?? 'ach').toLowerCase()

  const explicitState = (details.address.state ?? '').trim()
  let region = explicitState
  if (!region && pm === 'international_wire' && details.intl?.bankCityState) {
    const parts = String(details.intl.bankCityState)
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    if (parts.length >= 2) region = parts[parts.length - 1]
  }
  if (!region && pm === 'international_wire') {
    region = details.address.country || details.intl?.bankCountry || 'N/A'
  }
  if (!region) region = 'N/A'

  const recipientInput: any = {
    name: details.accountHolderName,
    emails: proposal.user_email ? [proposal.user_email] : [],
    routingNumber: details.routingNumber,
    accountNumber: details.accountNumber,
    address: {
      address1: details.address.address1,
      address2: details.address.address2 ?? null,
      city: details.address.city,
      region,
      postalCode: details.address.postalCode,

      country: pm === 'international_wire' ? (details.address.country || details.intl?.bankCountry || 'US') : 'US',
    },
    payoutRequestId: proposal.payout_request_id,
    initiatedVia: `auto_post_eval_${proposal.payout_request_id}`,
  }
  if (pm === 'international_wire') {
    if (!details.intl) {
      throw new Error('international_wire payout missing intl{} block in payment_details')
    }
    recipientInput.paymentMethod = 'international_wire'
    recipientInput.intl = details.intl
  } else if (pm === 'wire') {
    recipientInput.paymentMethod = 'wire'
  } else {
    recipientInput.paymentMethod = 'ach'
    recipientInput.electronicAccountType = details.accountType
  }
  const created = await createRecipient(recipientInput)

  await cachePayoutRecipient({
    userId: proposal.user_id,
    paymentMethod: proposal.payment_method ?? 'ach',
    routingNumber: details.routingNumber,
    accountNumberLast4: last4,
    mercuryRecipientId: created.id,
    mercuryRecipientStatus: created.status,
    recipientName: details.accountHolderName,
    recipientEmail: proposal.user_email,
  })

  return created.id
}

interface ParsedPaymentDetails {
  accountHolderName: string

  routingNumber: string
  accountNumber: string
  accountType?: string
  address: {
    address1: string
    address2?: string | null
    city: string
    state: string
    postalCode: string
    country?: string
  }

  intl?: {
    swiftCode: string
    iban?: string
    bankName: string
    bankCityState: string
    bankCountry: string
  }
}

function parsePaymentDetails(raw: any): ParsedPaymentDetails | null {
  if (!raw) return null
  let p: any = raw

  if (typeof raw === 'string') {
    try { p = JSON.parse(raw) } catch { return null }
  }

  if (p && typeof p === 'object' && typeof p.value === 'string' && !p.accountHolderName) {
    try { p = JSON.parse(p.value) } catch { return null }
  }
  if (!p?.accountHolderName || !p?.address) return null

  const isIntl = p.type === 'international_wire' || !!p.intl
  if (!isIntl && (!p.routingNumber || !p.accountNumber)) return null
  if (isIntl && (!p.intl?.swiftCode || (!p.intl?.iban && !p.accountNumber))) return null
  return {
    accountHolderName: String(p.accountHolderName),
    routingNumber: p.routingNumber ? String(p.routingNumber) : '',
    accountNumber: p.accountNumber ? String(p.accountNumber) : '',
    accountType: p.accountType ? String(p.accountType) : undefined,
    address: {
      address1: String(p.address.address1 ?? ''),
      address2: p.address.address2 ? String(p.address.address2) : null,
      city: String(p.address.city ?? ''),
      state: String(p.address.state ?? p.address.region ?? ''),
      postalCode: String(p.address.postalCode ?? ''),
      country: p.address.country ? String(p.address.country).toUpperCase() : undefined,
    },
    ...(isIntl ? {
      intl: {
        swiftCode: String(p.intl.swiftCode).toUpperCase(),
        iban: p.intl.iban ? String(p.intl.iban).toUpperCase().replace(/\s+/g, '') : undefined,
        bankName: String(p.intl.bankName ?? ''),
        bankCityState: String(p.intl.bankCityState ?? ''),
        bankCountry: String(p.intl.bankCountry ?? '').toUpperCase(),
      },
    } : {}),
  }
}

async function callbackToMainApp(body: Record<string, unknown>): Promise<void> {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    console.error('[payout-proposal] DISCORD_BOT_INTERNAL_SECRET not set — cannot callback')
    return
  }
  const url = `${MAIN_APP_BASE_URL}/api/admin/payouts/mercury-callback`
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
    console.error('[payout-proposal] callback returned non-2xx:', res.status, await res.text().catch(() => ''))
  }
}
