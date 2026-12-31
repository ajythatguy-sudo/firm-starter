import { describe, expect, it } from 'vitest'

import {
  isManualRejectionRailSafe,
  MANUAL_REJECTION_SAFE_RAIL_SQL,
} from '@/lib/payout-rail-safety'

describe('manual payout rejection rail safety', () => {
  it('allows only fully unclaimed or reconciled non-payment terminal rails', () => {
    expect(isManualRejectionRailSafe({})).toBe(true)
    expect(isManualRejectionRailSafe({
      mercurySendStatus: 'failed',
      mercuryExecutionAttemptId: 'definitive-pre-execution-failure',
    })).toBe(true)
    expect(isManualRejectionRailSafe({
      mercurySendStatus: 'rejected',
      mercuryRequestId: 'mercury-terminal',
      wiseSendStatus: 'funds_refunded',
      wiseTransferId: 'wise-terminal',
    })).toBe(true)
  })

  it.each([
    { mercurySendStatus: 'proposing_v2', mercuryExecutionAttemptId: 'attempt' },
    { mercurySendStatus: 'executing', mercuryExecutionAttemptId: 'attempt' },
    { mercurySendStatus: 'pendingApproval', mercuryRequestId: 'request' },
    { mercurySendStatus: 'failed' },
    { mercuryTransactionId: 'legacy-money-id' },
    { wiseSendStatus: 'proposing_v2', wiseExecutionAttemptId: 'attempt' },
    { wiseSendStatus: 'processing', wiseTransferId: 'transfer' },
    { wiseSendStatus: 'bounced_back', wiseTransferId: 'live-transfer' },
    { wiseSendStatus: 'failed', wiseTransferId: 'uncertain-transfer' },
  ])('blocks unsafe or uncertain rail state %#', state => {
    expect(isManualRejectionRailSafe(state)).toBe(false)
  })

  it('keeps the SQL guard conservative around versioned handoffs', () => {
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).toContain('mercury_transaction_id IS NULL')
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).toContain('mercury_execution_attempt_id IS NOT NULL')
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).toContain('wise_execution_attempt_id IS NOT NULL')
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).toContain("mercury_send_status IN ('rejected', 'cancelled')")
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).toContain("wise_send_status IN ('cancelled', 'funds_refunded')")
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).not.toContain('bounced_back')
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).not.toContain("mercury_send_status = 'proposing_v2'")
    expect(MANUAL_REJECTION_SAFE_RAIL_SQL).not.toContain("wise_send_status = 'proposing_v2'")
  })
})
