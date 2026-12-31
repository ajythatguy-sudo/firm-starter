import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPayoutsToPoll: vi.fn(),
  requestSendMoney: vi.fn(),
  validateImmutableDispatchCommand: vi.fn(),
}))
vi.mock('../../services/discord-bot/src/db', () => ({
  getPayoutsToPoll: mocks.getPayoutsToPoll,
}))
vi.mock('../../services/discord-bot/src/mercury', () => ({
  requestSendMoney: mocks.requestSendMoney,
  isMercuryWriteConfigured: vi.fn().mockReturnValue(true),
  traderSharePctForAccount: vi.fn().mockReturnValue(0.9),
  PER_PAYOUT_CAP_USD: 2_500,
  PER_PAYOUT_NET_CAP_USD: 2_250,
  MercuryWriteError: class extends Error {},
}))
vi.mock('../../services/discord-bot/src/payout-payment-terms', () => ({
  validateImmutableDispatchCommand:
    mocks.validateImmutableDispatchCommand,
}))

import {
  mercuryReplayMethod,
  pollPendingMercurySends,
} from '../../services/discord-bot/src/mercury-poll'

describe('Mercury poll payment method replay', () => {
  beforeEach(() => {
    mocks.getPayoutsToPoll.mockReset()
    mocks.requestSendMoney.mockReset()
    mocks.validateImmutableDispatchCommand.mockReset()
      .mockReturnValue({ ok: true })
  })

  it('preserves each supported database rail instead of downgrading international wires to ACH', () => {
    expect(mercuryReplayMethod('international_wire')).toBe('internationalWire')
    expect(mercuryReplayMethod('wire')).toBe('domesticWire')
    expect(mercuryReplayMethod('ach')).toBe('ach')
    expect(mercuryReplayMethod(null)).toBe('ach')
  })

  it('replays current attempts with immutable command cents, never mutable amount', async () => {
    mocks.getPayoutsToPoll.mockResolvedValue([{
      payout_request_id: 'payout-1',
      mercury_request_id: 'request-1',
      mercury_execution_attempt_id: 'attempt-1',
      mercury_recipient_id: 'recipient-1',
      amount: 2_500,
      payment_method: 'wire',
      payment_details: { type: 'ach' },
      command_gross_amount_cents: 100_000,
      command_net_amount_cents: 90_000,
      command_trader_share_bps: 9_000,
      command_payment_method: 'ach',
      command_destination_fingerprint_sha256: 'c'.repeat(64),
      command_payment_terms_sha256: 'a'.repeat(64),
      command_approval_evidence_sha256: 'b'.repeat(64),
      snapshot_payment_terms: { termsSha256: 'a'.repeat(64) },
      evidence_payment_terms: { termsSha256: 'a'.repeat(64) },
      ai_eval_evidence: { payment_terms: { termsSha256: 'a'.repeat(64) } },
      account_created_at: null,
      account_size: null,
      account_style: null,
      account_raw_created_at: null,
      legacy_migration_bonus: false,
    }])
    mocks.requestSendMoney.mockResolvedValue({
      requestId: 'request-1',
      status: 'pendingApproval',
    })

    await expect(pollPendingMercurySends()).resolves.toMatchObject({
      polled: 1,
      outcomes: [{ status: 'pendingApproval' }],
    })
    expect(mocks.requestSendMoney).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 900,
        paymentMethod: 'ach',
        idempotencyKey: 'attempt-1',
      }),
    )
    expect(mocks.validateImmutableDispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        rail: 'mercury',
        terms: expect.objectContaining({
          payoutRequestId: 'payout-1',
          grossAmountCents: 100_000,
          netAmountCents: 90_000,
          traderShareBps: 9_000,
          paymentMethod: 'ach',
        }),
      }),
    )
  })
})
