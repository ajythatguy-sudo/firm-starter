import { getPayoutsToPoll, type PollablePayout } from './db'
import {
  requestSendMoney,
  isMercuryWriteConfigured,
  traderSharePctForAccount,
  PER_PAYOUT_CAP_USD,
  PER_PAYOUT_NET_CAP_USD,
  type SendMoneyRequestResult,
  MercuryWriteError,
} from './mercury'
import { validateImmutableDispatchCommand } from './payout-payment-terms'

export interface PollOutcome {
  payoutRequestId: string
  mercuryRequestId: string
  executionAttemptId?: string
  status: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled' | 'error'
  error?: string
}

export function mercuryReplayMethod(
  paymentMethod: string | null | undefined,
): 'ach' | 'domesticWire' | 'internationalWire' {
  if (paymentMethod === 'international_wire') return 'internationalWire'
  if (paymentMethod === 'wire') return 'domesticWire'
  return 'ach'
}

export async function pollPendingMercurySends(limit = 25): Promise<{
  polled: number
  outcomes: PollOutcome[]
}> {
  if (!isMercuryWriteConfigured()) {
    return { polled: 0, outcomes: [] }
  }

  const pending = await getPayoutsToPoll(limit)
  if (pending.length === 0) {
    return { polled: 0, outcomes: [] }
  }

  const outcomes: PollOutcome[] = []
  for (const p of pending) {
    outcomes.push(await pollOne(p))
  }

  return { polled: pending.length, outcomes }
}

async function pollOne(p: PollablePayout): Promise<PollOutcome> {
  if (!p.mercury_recipient_id) {

    return {
      payoutRequestId: p.payout_request_id,
      mercuryRequestId: p.mercury_request_id,
      executionAttemptId: p.mercury_execution_attempt_id ?? undefined,
      status: 'error',
      error: 'no cached recipient on payout row',
    }
  }

  try {
    let replayPaymentMethod = p.payment_method
    let netToReplay: number
    if (p.mercury_execution_attempt_id) {
      const commandValidation = validateImmutableDispatchCommand({
        rail: 'mercury',
        terms: {
          payoutRequestId: p.payout_request_id,
          grossAmountCents: Number(p.command_gross_amount_cents),
          netAmountCents: Number(p.command_net_amount_cents),
          traderShareBps: Number(p.command_trader_share_bps),
          paymentMethod: String(p.command_payment_method),
          destinationFingerprintSha256:
            String(p.command_destination_fingerprint_sha256),
          approvalEvidenceSha256:
            String(p.command_approval_evidence_sha256),
          paymentTermsSha256: String(p.command_payment_terms_sha256),
          snapshotPaymentTerms: p.snapshot_payment_terms,
          evidencePaymentTerms: p.evidence_payment_terms,
          approvalEvidence: p.ai_eval_evidence,
          paymentDetails: p.payment_details,
        },
        maxGrossCents: PER_PAYOUT_CAP_USD * 100,
        maxNetCents: PER_PAYOUT_NET_CAP_USD * 100,
      })
      if (!commandValidation.ok) {
        return {
          payoutRequestId: p.payout_request_id,
          mercuryRequestId: p.mercury_request_id,
          executionAttemptId: p.mercury_execution_attempt_id,
          status: 'error',
          error:
            `immutable dispatch command is invalid for Mercury replay: ` +
            commandValidation.reason,
        }
      }
      replayPaymentMethod = String(p.command_payment_method)
      netToReplay = Number(p.command_net_amount_cents) / 100
    } else {

      netToReplay =
        Math.round(
          p.amount * traderSharePctForAccount(p.account_created_at) * 100,
        ) / 100
    }
    const method = mercuryReplayMethod(replayPaymentMethod)

    const result: SendMoneyRequestResult = await requestSendMoney({
      recipientId: p.mercury_recipient_id,
      amount: netToReplay,
      paymentMethod: method,
      payoutRequestId: p.payout_request_id,

      idempotencyKey: p.mercury_execution_attempt_id ?? p.payout_request_id,
      initiatedVia: 'cron_poll',
    })

    if (String(result.requestId) !== String(p.mercury_request_id)) {
      return {
        payoutRequestId: p.payout_request_id,
        mercuryRequestId: p.mercury_request_id,
        executionAttemptId: p.mercury_execution_attempt_id ?? undefined,
        status: 'error',
        error: `Mercury poll request-id mismatch (expected ${p.mercury_request_id}, got ${result.requestId})`,
      }
    }

    return {
      payoutRequestId: p.payout_request_id,
      mercuryRequestId: result.requestId,
      executionAttemptId: p.mercury_execution_attempt_id ?? undefined,
      status: result.status,
    }
  } catch (err: any) {
    const isMerc = err instanceof MercuryWriteError
    return {
      payoutRequestId: p.payout_request_id,
      mercuryRequestId: p.mercury_request_id,
      executionAttemptId: p.mercury_execution_attempt_id ?? undefined,
      status: 'error',
      error: isMerc ? `Mercury ${err.statusCode}: ${err.message}` : (err?.message ?? 'unknown'),
    }
  }
}
