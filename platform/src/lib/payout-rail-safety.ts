export interface PayoutRailSafetyState {
  mercuryTransactionId?: string | null
  mercuryRequestId?: string | null
  mercuryExecutionAttemptId?: string | null
  mercurySendStatus?: string | null
  wiseTransferId?: string | null
  wiseExecutionAttemptId?: string | null
  wiseSendStatus?: string | null
}

export function isManualRejectionRailSafe(state: PayoutRailSafetyState): boolean {
  const mercuryStatus = state.mercurySendStatus ?? null
  const mercurySafe = !state.mercuryTransactionId && (
    (mercuryStatus === null
      && !state.mercuryRequestId
      && !state.mercuryExecutionAttemptId)
    || (mercuryStatus === 'failed'
      && !state.mercuryRequestId
      && !!state.mercuryExecutionAttemptId)
    || mercuryStatus === 'rejected'
    || mercuryStatus === 'cancelled'
  )

  const wiseStatus = state.wiseSendStatus ?? null
  const wiseSafe = (
    (wiseStatus === null
      && !state.wiseTransferId
      && !state.wiseExecutionAttemptId)
    || (wiseStatus === 'failed'
      && !state.wiseTransferId
      && !!state.wiseExecutionAttemptId)
    || wiseStatus === 'cancelled'
    || wiseStatus === 'funds_refunded'
  )

  return mercurySafe && wiseSafe
}

export const MANUAL_REJECTION_SAFE_RAIL_SQL = `(
  mercury_transaction_id IS NULL
  AND (
    (
      mercury_send_status IS NULL
      AND mercury_request_id IS NULL
      AND mercury_execution_attempt_id IS NULL
    )
    OR (
      mercury_send_status = 'failed'
      AND mercury_request_id IS NULL
      AND mercury_execution_attempt_id IS NOT NULL
    )
    OR mercury_send_status IN ('rejected', 'cancelled')
  )
  AND (
    (
      wise_send_status IS NULL
      AND wise_transfer_id IS NULL
      AND wise_execution_attempt_id IS NULL
    )
    OR (
      wise_send_status = 'failed'
      AND wise_transfer_id IS NULL
      AND wise_execution_attempt_id IS NOT NULL
    )
    OR wise_send_status IN ('cancelled', 'funds_refunded')
  )
)`
