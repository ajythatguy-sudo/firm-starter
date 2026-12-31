import crypto from 'crypto'
import type { NextRequest } from 'next/server'

export const PAYOUT_APPROVAL_PIN_HEADER = 'x-payout-approval-pin'

export type PayoutApprovalPinGate =
  | 'payout_pin_not_configured'
  | 'payout_pin_required'
  | 'payout_pin_invalid'

export type PayoutApprovalPinFailure = {
  gate: PayoutApprovalPinGate

  error: string
  status: number
}

function constantTimeSecretEqual(submitted: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(submitted, 'utf8').digest()
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest()
  return crypto.timingSafeEqual(a, b)
}

export function verifyPayoutApprovalPin(request: NextRequest): PayoutApprovalPinFailure | null {
  const expected = (process.env.PAYOUT_APPROVAL_PIN ?? '').trim()
  if (!expected) {

    console.error(
      '[PayoutApprovalPin] PAYOUT_APPROVAL_PIN is not set on this deployment — '
      + 'refusing every payout money action until it is configured.',
    )
    return {
      gate: 'payout_pin_not_configured',
      error:
        'Payout approvals are disabled on this deployment: the approval PIN is not configured. '
        + 'Set the PAYOUT_APPROVAL_PIN environment variable and redeploy. No payout action was taken.',
      status: 503,
    }
  }

  const submitted = (request.headers.get(PAYOUT_APPROVAL_PIN_HEADER) ?? '').trim()
  if (!submitted) {
    return {
      gate: 'payout_pin_required',
      error: 'A payout approval PIN is required for this action. No payout action was taken.',
      status: 403,
    }
  }

  if (!constantTimeSecretEqual(submitted, expected)) {

    console.warn('[PayoutApprovalPin] rejected a payout money action: incorrect PIN')
    return {
      gate: 'payout_pin_invalid',
      error: 'Incorrect payout approval PIN. No payout action was taken.',
      status: 403,
    }
  }

  return null
}
