import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {

  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  process.env.MAIN_APP_BASE_URL = 'https://main.internal'
  return {
  getPayoutProposalById: vi.fn(),
  claimMercury: vi.fn(),
  claimWise: vi.fn(),
  getWisePayoutById: vi.fn(),
  requestSendMoney: vi.fn(),
  createRecipient: vi.fn(),
  createQuote: vi.fn(),
  createEmailRecipient: vi.fn(),
  createTransfer: vi.fn(),
  fundTransfer: vi.fn(),
  getCachedPayoutRecipient: vi.fn(),
  cachePayoutRecipient: vi.fn(),
  persistMercury: vi.fn(),
  markMercuryPreFailed: vi.fn(),
  markMercuryUncertain: vi.fn(),
  getCachedWiseRecipient: vi.fn(),
  cacheWiseRecipient: vi.fn(),
  persistWiseQuote: vi.fn(),
  persistWiseRecipient: vi.fn(),
  persistWiseTransfer: vi.fn(),
  persistWiseFunded: vi.fn(),
  markWisePreFailed: vi.fn(),
  markWiseUncertain: vi.fn(),
  logBotEvent: vi.fn(),
  insertPayoutProposal: vi.fn(),
  setPayoutProposalStatus: vi.fn(),
  notifyPayoutFiled: vi.fn(),
  isMercuryConfigured: vi.fn(),
  isWiseConfigured: vi.fn(),
  withLease: vi.fn(),
  getTransferStatus: vi.fn(),
  isPaidWiseStatus: vi.fn(),
  isTerminalWiseStatus: vi.fn(),
  }
})

vi.mock('discord.js', () => ({ Client: class {} }))
vi.mock('../../services/discord-bot/src/db', () => ({
  getPayoutProposalById: mocks.getPayoutProposalById,
  claimApprovedMercuryPayoutExecution: mocks.claimMercury,
  insertPayoutProposal: mocks.insertPayoutProposal,
  setPayoutProposalStatus: mocks.setPayoutProposalStatus,
  getCachedPayoutRecipient: mocks.getCachedPayoutRecipient,
  cachePayoutRecipient: mocks.cachePayoutRecipient,
  persistMercuryPayoutAcceptance: mocks.persistMercury,
  markMercuryPreExecutionFailed: mocks.markMercuryPreFailed,
  markMercuryExecutionUncertain: mocks.markMercuryUncertain,
  getCachedWiseRecipient: mocks.getCachedWiseRecipient,
  cacheWiseRecipient: mocks.cacheWiseRecipient,
  persistWiseQuoteForExecution: mocks.persistWiseQuote,
  persistWiseRecipientForExecution: mocks.persistWiseRecipient,
  persistWiseTransferAcceptance: mocks.persistWiseTransfer,
  persistWiseFundedStatus: mocks.persistWiseFunded,
  markWisePreExecutionFailed: mocks.markWisePreFailed,
  markWiseExecutionUncertain: mocks.markWiseUncertain,
  claimApprovedWisePayoutExecution: mocks.claimWise,
  getWisePayoutById: mocks.getWisePayoutById,
  getWisePayoutsToPoll: vi.fn(),
  withPayoutExecutionLease: mocks.withLease,
  logBotEvent: mocks.logBotEvent,
}))
vi.mock('../../services/discord-bot/src/mercury', () => ({
  createRecipient: mocks.createRecipient,
  requestSendMoney: mocks.requestSendMoney,
  isMercuryWriteConfigured: mocks.isMercuryConfigured,
  PER_PAYOUT_CAP_USD: 2_500,
  PER_PAYOUT_NET_CAP_USD: 2_250,
  traderSharePctForAccount: () => 0.9,
  maxPayoutGrossForAccount: () => 2_500,
  maxPayoutNetForAccount: () => 2_250,
  generationForAccount: () => 3,
  MercuryWriteError: class MercuryWriteError extends Error {},
}))
vi.mock('../../services/discord-bot/src/wise', () => ({
  createQuote: mocks.createQuote,
  createEmailRecipient: mocks.createEmailRecipient,
  createTransfer: mocks.createTransfer,
  fundTransfer: mocks.fundTransfer,
  getTransferStatus: mocks.getTransferStatus,
  isPaidWiseStatus: mocks.isPaidWiseStatus,
  isTerminalWiseStatus: mocks.isTerminalWiseStatus,
  isWiseWriteConfigured: mocks.isWiseConfigured,
  PER_PAYOUT_CAP_USD: 2_500,
  PER_PAYOUT_NET_CAP_USD: 2_250,
  traderSharePctForAccount: () => 0.9,
  maxPayoutGrossForAccount: () => 2_500,
  maxPayoutNetForAccount: () => 2_250,
  generationForAccount: () => 3,
  WiseWriteError: class WiseWriteError extends Error {},
}))
vi.mock('../../services/discord-bot/src/telegram', () => ({ notifyPayoutFiled: mocks.notifyPayoutFiled }))

import {
  executeApprovedPayout,
  handleIncomingPayoutProposal,
} from '../../services/discord-bot/src/payout-proposal'
import {
  executeApprovedWisePayout,
  handleIncomingWisePayoutProposal,
} from '../../services/discord-bot/src/wise-payout-proposal'
import {
  payoutDestinationFingerprintSha256,
  payoutJsonSha256,
} from '../../services/discord-bot/src/payout-payment-terms'

const TERMS_HASH_INPUT = {
  version: 1,
  source: 'request_payment_terms_v1',
  accountId: 'account-1',
  requestCreatedAt: '2026-08-01T00:00:00.000Z',
  capBasis: { effectiveCapGrossCents: 250_000 },
  payoutTosVersion: 'v1',
  payoutTosSha256: 'c'.repeat(64),
}

function immutableTerms(
  payoutRequestId: string,
  rail: 'mercury' | 'wise',
  paymentMethod: 'ach' | 'wire' | 'wise',
  paymentDetails: unknown,
) {
  const payload = {
    ...TERMS_HASH_INPUT,
    payoutId: payoutRequestId,
    grossAmountCents: 100_000,
    netAmountCents: 90_000,
    traderShareBps: 9_000,
    paymentMethod,
    paymentRail: rail,
    destinationFingerprintSha256:
      payoutDestinationFingerprintSha256(paymentDetails) as string,
  }
  const paymentTerms = {
    ...payload,
    termsSha256: payoutJsonSha256(payload),
  }
  const evidence = { run: { decision: 'APPROVE' }, payment_terms: paymentTerms }
  return {
    command_id: 1,
    command_status: 'pending',
    command_gross_amount_cents: 100_000,
    command_net_amount_cents: 90_000,
    command_trader_share_bps: 9_000,
    command_payment_method: paymentMethod,
    command_destination_fingerprint_sha256:
      payload.destinationFingerprintSha256,
    command_approval_evidence_sha256: payoutJsonSha256(evidence),
    command_payment_terms_sha256: paymentTerms.termsSha256,
    snapshot_payment_terms: paymentTerms,
    evidence_payment_terms: paymentTerms,
    ai_eval_evidence: evidence,
  }
}

function mercuryPayout(overrides: Record<string, unknown> = {}) {
  const paymentDetails = {
    type: 'ach', accountHolderName: 'Trader', routingNumber: '021000021',
    accountNumber: '123456789', accountType: 'personalChecking',
    address: {
      address1: '1 Main St', city: 'New York', state: 'NY',
      postalCode: '10001',
    },
  }
  return {
    payout_request_id: 'payout-mercury',
    user_id: 'user-1',
    user_email: 'trader@example.com',
    user_email_verified: true,
    user_name: 'Trader',
    amount: 1_000,
    payment_method: 'ach',
    payment_details: paymentDetails,
    ...immutableTerms('payout-mercury', 'mercury', 'ach', paymentDetails),
    kyc_status: 'approved',
    kyc_provider: 'idenfy',
    account_created_at: '2026-07-01T00:00:00.000Z',
    account_size: 50_000,
    account_style: 'track',
    legacy_migration_bonus: false,
    ...overrides,
  }
}

function wisePayout(overrides: Record<string, unknown> = {}) {
  const paymentDetails = {
    type: 'wise',
    accountHolderName: 'Trader',
    email: 'trader@example.com',
    country: 'GB',
    currency: 'EUR',
    emailConfirmed: true,
  }
  return {
    id: 'payout-wise',
    user_id: 'user-1',
    user_email: 'trader@example.com',
    user_email_verified: true,
    user_name: 'Trader',
    amount: 1_000,
    payment_method: 'wise',
    payment_details: paymentDetails,
    wise_transfer_id: null,
    wise_quote_id: null,
    wise_recipient_id: null,
    wise_execution_attempt_id: 'attempt-wise',
    wise_send_status: 'proposing_v2',
    ...immutableTerms('payout-wise', 'wise', 'wise', paymentDetails),
    kyc_status: 'approved',
    kyc_provider: 'idenfy',
    account_created_at: '2026-07-01T00:00:00.000Z',
    account_size: 50_000,
    account_style: 'track',
    legacy_migration_bonus: false,
    ...overrides,
  }
}

const MERCURY_TERMS_HASH =
  mercuryPayout().command_payment_terms_sha256 as string
const MERCURY_EVIDENCE_HASH =
  mercuryPayout().command_approval_evidence_sha256 as string
const WISE_TERMS_HASH =
  wisePayout().command_payment_terms_sha256 as string
const WISE_EVIDENCE_HASH =
  wisePayout().command_approval_evidence_sha256 as string

describe('bot payout executor final status boundary', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.logBotEvent.mockResolvedValue(undefined)
    mocks.cachePayoutRecipient.mockResolvedValue(undefined)
    mocks.cacheWiseRecipient.mockResolvedValue(undefined)
    mocks.persistMercury.mockResolvedValue(true)
    mocks.persistWiseQuote.mockResolvedValue(true)
    mocks.persistWiseRecipient.mockResolvedValue(true)
    mocks.persistWiseTransfer.mockResolvedValue(true)
    mocks.persistWiseFunded.mockResolvedValue(true)
    mocks.markMercuryPreFailed.mockResolvedValue(true)
    mocks.markWisePreFailed.mockResolvedValue(true)
    mocks.markMercuryUncertain.mockResolvedValue(true)
    mocks.markWiseUncertain.mockResolvedValue(true)
    mocks.notifyPayoutFiled.mockResolvedValue(undefined)
    mocks.isMercuryConfigured.mockReturnValue(true)
    mocks.isWiseConfigured.mockReturnValue(true)
    mocks.withLease.mockImplementation(async (
      _input: unknown,
      work: () => Promise<void>,
    ) => {
      await work()
      return true
    })
    mocks.isPaidWiseStatus.mockReturnValue(false)
    mocks.isTerminalWiseStatus.mockReturnValue(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('refuses legacy Mercury and Wise callers before scheduling vendor work', async () => {
    await expect(handleIncomingPayoutProposal({} as any, {
      payoutRequestId: 'legacy-mercury',
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('protocol v3') })
    await expect(handleIncomingWisePayoutProposal({
      payoutRequestId: 'legacy-wise',
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('protocol v3') })

    expect(mocks.insertPayoutProposal).not.toHaveBeenCalled()
    expect(mocks.setPayoutProposalStatus).not.toHaveBeenCalled()
    expect(mocks.getWisePayoutById).not.toHaveBeenCalled()
    expect(mocks.requestSendMoney).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
  })

  it('requires an execution attempt token even from protocol-v3 callers', async () => {
    await expect(handleIncomingPayoutProposal({} as any, {
      payoutRequestId: 'no-token-mercury',
      executionClaimProtocol: 3,
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('executionAttemptId') })
    await expect(handleIncomingWisePayoutProposal({
      payoutRequestId: 'no-token-wise',
      executionClaimProtocol: 3,
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('executionAttemptId') })

    expect(mocks.insertPayoutProposal).not.toHaveBeenCalled()
    expect(mocks.getWisePayoutById).not.toHaveBeenCalled()
  })

  it('terminalizes definitive v3 configuration refusals before returning non-2xx', async () => {
    mocks.isMercuryConfigured.mockReturnValue(false)
    mocks.isWiseConfigured.mockReturnValue(false)

    await expect(handleIncomingPayoutProposal({} as any, {
      payoutRequestId: 'config-mercury',
      executionClaimProtocol: 3,
      executionAttemptId: 'attempt-mercury',
      paymentTermsSha256: MERCURY_TERMS_HASH,
      approvalEvidenceSha256: MERCURY_EVIDENCE_HASH,
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('not configured') })
    await expect(handleIncomingWisePayoutProposal({
      payoutRequestId: 'config-wise',
      executionClaimProtocol: 3,
      executionAttemptId: 'attempt-wise',
      paymentTermsSha256: WISE_TERMS_HASH,
      approvalEvidenceSha256: WISE_EVIDENCE_HASH,
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('not configured') })

    expect(mocks.markMercuryPreFailed).toHaveBeenCalledWith({
      payoutRequestId: 'config-mercury',
      executionAttemptId: 'attempt-mercury',
      reason: 'Mercury write token not configured on bot',
    })
    expect(mocks.markWisePreFailed).toHaveBeenCalledWith({
      payoutRequestId: 'config-wise',
      executionAttemptId: 'attempt-wise',
      reason: 'Wise write token/profile/private-key not configured on bot',
    })
    expect(mocks.insertPayoutProposal).not.toHaveBeenCalled()
    expect(mocks.getWisePayoutById).not.toHaveBeenCalled()
  })

  it('terminalizes a version mismatch when the v3 handoff supplied an owned attempt', async () => {
    await expect(handleIncomingPayoutProposal({} as any, {
      payoutRequestId: 'protocol-mercury',
      executionClaimProtocol: 1,
      executionAttemptId: 'attempt-mercury',
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('protocol v3') })
    await expect(handleIncomingWisePayoutProposal({
      payoutRequestId: 'protocol-wise',
      executionClaimProtocol: 1,
      executionAttemptId: 'attempt-wise',
    })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('protocol v3') })

    expect(mocks.markMercuryPreFailed).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'protocol-mercury', executionAttemptId: 'attempt-mercury',
    }))
    expect(mocks.markWisePreFailed).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'protocol-wise', executionAttemptId: 'attempt-wise',
    }))
  })

  it.each([
    ['KYC', { kyc_status: 'pending' }, 'KYC not iDenfy-verified'],
    ['payment-details', { payment_details: null }, 'payment_details missing or unparseable'],
    ['cap', { command_gross_amount_cents: 300_000 }, 'immutable command amount/share terms'],
  ])('terminalizes Mercury %s refusal before its final claim', async (_case, overrides, reason) => {
    const callbackFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', callbackFetch)
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout(overrides))

    await executeApprovedPayout(
      17,
      'attempt-mercury',
      MERCURY_TERMS_HASH,
      MERCURY_EVIDENCE_HASH,
    )

    expect(mocks.markMercuryPreFailed).toHaveBeenCalledWith({
      payoutRequestId: 'payout-mercury',
      executionAttemptId: 'attempt-mercury',
      reason: expect.stringContaining(reason),
    })
    expect(mocks.markMercuryPreFailed.mock.invocationCallOrder[0])
      .toBeLessThan(callbackFetch.mock.invocationCallOrder[0])
    expect(mocks.claimMercury).not.toHaveBeenCalled()
    expect(mocks.createRecipient).not.toHaveBeenCalled()
    expect(mocks.requestSendMoney).not.toHaveBeenCalled()
  })

  it.each([
    ['KYC', { kyc_status: 'pending' }, 'KYC not iDenfy-verified'],
    ['payment-details', { payment_details: null }, 'payment_details missing or unparseable'],
    ['unverified owner email', { user_email_verified: false }, 'owner account email is not verified'],
    ['owner-email mismatch', {
      user_email: 'owner@example.com',
      payment_details: {
        type: 'wise',
        accountHolderName: 'Trader',
        email: 'someone-else@example.com',
        country: 'GB',
        currency: 'EUR',
        emailConfirmed: true,
      },
    }, 'does not match the payout owner account email'],
    ['missing owner email', { user_email: null }, 'does not match the payout owner account email'],
    ['cap', { command_gross_amount_cents: 300_000 }, 'immutable command amount/share terms'],
  ])('terminalizes Wise %s refusal before its final claim', async (_case, overrides, reason) => {
    const callbackFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', callbackFetch)
    mocks.getWisePayoutById.mockResolvedValue(wisePayout(overrides))

    await executeApprovedWisePayout(
      'payout-wise',
      'attempt-wise',
      WISE_TERMS_HASH,
      WISE_EVIDENCE_HASH,
    )

    expect(mocks.markWisePreFailed).toHaveBeenCalledWith({
      payoutRequestId: 'payout-wise',
      executionAttemptId: 'attempt-wise',
      reason: expect.stringContaining(reason),
    })
    expect(mocks.markWisePreFailed.mock.invocationCallOrder[0])
      .toBeLessThan(callbackFetch.mock.invocationCallOrder[0])
    expect(mocks.claimWise).not.toHaveBeenCalled()
    expect(mocks.createQuote).not.toHaveBeenCalled()
    expect(mocks.createEmailRecipient).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
    expect(mocks.fundTransfer).not.toHaveBeenCalled()
  })

  it('does not touch Mercury when the approved/proposing CAS loses', async () => {
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout())
    mocks.claimMercury.mockResolvedValue(false)

    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )

    expect(mocks.claimMercury).toHaveBeenCalledWith(
      'payout-mercury', 'attempt-mercury',
      MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )
    expect(mocks.createRecipient).not.toHaveBeenCalled()
    expect(mocks.requestSendMoney).not.toHaveBeenCalled()
  })

  it('does not touch Wise when the approved/proposing CAS loses', async () => {
    mocks.getWisePayoutById.mockResolvedValue(wisePayout())
    mocks.claimWise.mockResolvedValue(false)

    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.claimWise).toHaveBeenCalledWith(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )
    expect(mocks.createQuote).not.toHaveBeenCalled()
    expect(mocks.createEmailRecipient).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
    expect(mocks.fundTransfer).not.toHaveBeenCalled()
  })

  it('keeps a post-CAS Mercury exception uncertain instead of marking the rail failed', async () => {
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout())
    mocks.claimMercury.mockResolvedValue(true)
    mocks.getCachedPayoutRecipient.mockResolvedValue({
      mercury_recipient_id: 'recipient-1',
      mercury_recipient_status: 'active',
    })
    mocks.requestSendMoney.mockRejectedValue(new Error('provider timeout'))

    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )

    expect(mocks.markMercuryUncertain).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'payout-mercury',
      executionAttemptId: 'attempt-mercury',
      reason: expect.stringContaining('UNCERTAIN after Mercury execution claim'),
    }))
    expect(mocks.markMercuryPreFailed).not.toHaveBeenCalled()
    expect(mocks.setPayoutProposalStatus).not.toHaveBeenCalledWith(17, 'failed', expect.anything())
  })

  it('persists Mercury acceptance directly before posting the callback', async () => {
    const callbackFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', callbackFetch)
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout())
    mocks.claimMercury.mockResolvedValue(true)
    mocks.getCachedPayoutRecipient.mockResolvedValue({
      mercury_recipient_id: 'recipient-1', mercury_recipient_status: 'active',
    })
    mocks.requestSendMoney.mockResolvedValue({ requestId: 'request-1', status: 'pendingApproval' })

    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )

    expect(mocks.requestSendMoney).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'payout-mercury',
      idempotencyKey: 'attempt-mercury',
    }))
    expect(mocks.persistMercury).toHaveBeenCalledWith({
      payoutRequestId: 'payout-mercury', executionAttemptId: 'attempt-mercury',
      mercuryRequestId: 'request-1', mercuryRecipientId: 'recipient-1',
      mercurySendStatus: 'pendingApproval',
    })
    expect(mocks.persistMercury.mock.invocationCallOrder[0]).toBeLessThan(callbackFetch.mock.invocationCallOrder[0])
    expect(JSON.parse(String(callbackFetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      executionAttemptId: 'attempt-mercury', mercuryRequestId: 'request-1', stage: 'filed',
    })
  })

  it('keeps a post-CAS Wise exception uncertain instead of emitting a failed callback', async () => {
    mocks.getWisePayoutById.mockResolvedValue(wisePayout())
    mocks.claimWise.mockResolvedValue(true)
    mocks.createQuote.mockRejectedValue(new Error('provider timeout'))

    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.markWiseUncertain).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'payout-wise',
      executionAttemptId: 'attempt-wise',
      reason: expect.stringContaining('UNCERTAIN after Wise execution claim'),
    }))
    expect(mocks.markWisePreFailed).not.toHaveBeenCalled()
  })

  it('uses the Wise execution attempt as the provider transfer idempotency seed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })))
    mocks.getWisePayoutById.mockResolvedValue(
      wisePayout({ wise_execution_attempt_id: 'attempt-wise-2' }),
    )
    mocks.claimWise.mockResolvedValue(true)
    mocks.createQuote.mockResolvedValue({ id: 'quote-2' })
    mocks.getCachedWiseRecipient.mockResolvedValue({ wise_recipient_id: 'recipient-1' })
    mocks.createTransfer.mockResolvedValue({ id: 'transfer-2' })
    mocks.fundTransfer.mockResolvedValue({ scaChallenged: false })

    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise-2', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.createTransfer).toHaveBeenCalledWith(expect.objectContaining({
      payoutRequestId: 'payout-wise',
      idempotencyKey: 'attempt-wise-2',
      quoteId: 'quote-2',
      recipientId: 'recipient-1',
    }))
  })

  it('replays the same Mercury attempt after acceptance persistence crashes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 200 })),
    )
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout())
    mocks.claimMercury.mockResolvedValue(true)
    mocks.getCachedPayoutRecipient.mockResolvedValue({
      mercury_recipient_id: 'recipient-1',
      mercury_recipient_status: 'active',
    })
    mocks.requestSendMoney.mockResolvedValue({
      requestId: 'request-1',
      status: 'pendingApproval',
    })
    mocks.persistMercury
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )
    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )

    expect(mocks.requestSendMoney).toHaveBeenCalledTimes(2)
    expect(mocks.requestSendMoney.mock.calls.map(([input]) => input.idempotencyKey))
      .toEqual(['attempt-mercury', 'attempt-mercury'])
    expect(mocks.markMercuryUncertain).toHaveBeenCalledTimes(1)
    expect(mocks.persistMercury).toHaveBeenLastCalledWith(
      expect.objectContaining({ mercuryRequestId: 'request-1' }),
    )
  })

  it('resumes persisted Wise quote/recipient and replays one transfer attempt', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 200 })),
    )
    const fresh = wisePayout()
    const resumed = wisePayout({
      wise_quote_id: 'quote-1',
      wise_recipient_id: 'recipient-1',
      wise_send_status: 'executing',
    })
    mocks.getWisePayoutById
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(resumed)
      .mockResolvedValueOnce(resumed)
    mocks.claimWise.mockResolvedValue(true)
    mocks.createQuote.mockResolvedValue({ id: 'quote-1' })
    mocks.getCachedWiseRecipient.mockResolvedValue({
      wise_recipient_id: 'recipient-1',
    })
    mocks.createTransfer
      .mockRejectedValueOnce(new Error('accepted but response lost'))
      .mockResolvedValueOnce({ id: 'transfer-1' })
    mocks.fundTransfer.mockResolvedValue({ scaChallenged: false })

    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )
    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.createQuote).toHaveBeenCalledTimes(1)
    expect(mocks.createTransfer).toHaveBeenCalledTimes(2)
    expect(mocks.createTransfer.mock.calls.map(([input]) => input.idempotencyKey))
      .toEqual(['attempt-wise', 'attempt-wise'])
    expect(mocks.createTransfer.mock.calls[1][0]).toMatchObject({
      quoteId: 'quote-1',
      recipientId: 'recipient-1',
    })
  })

  it('reconciles and funds the exact persisted Wise transfer without creating another', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 200 })),
    )
    const persisted = wisePayout({
      wise_transfer_id: 'transfer-1',
      wise_quote_id: 'quote-1',
      wise_recipient_id: 'recipient-1',
      wise_send_status: 'incoming_payment_waiting',
      command_status: 'applied',
    })
    mocks.getWisePayoutById.mockResolvedValue(persisted)
    mocks.claimWise.mockResolvedValue(true)
    mocks.getTransferStatus.mockResolvedValue({
      id: 'transfer-1',
      status: 'incoming_payment_waiting',
    })
    mocks.fundTransfer.mockResolvedValue({ scaChallenged: false })

    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.getTransferStatus).toHaveBeenCalledWith(
      'transfer-1',
      'payout-wise',
    )
    expect(mocks.fundTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ transferId: 'transfer-1' }),
    )
    expect(mocks.createQuote).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
  })

  it('does not call either provider while another worker owns the lease', async () => {
    mocks.withLease.mockResolvedValue(false)
    mocks.getPayoutProposalById.mockResolvedValue(mercuryPayout())
    mocks.getWisePayoutById.mockResolvedValue(wisePayout())

    await executeApprovedPayout(
      17, 'attempt-mercury', MERCURY_TERMS_HASH, MERCURY_EVIDENCE_HASH,
    )
    await executeApprovedWisePayout(
      'payout-wise', 'attempt-wise', WISE_TERMS_HASH, WISE_EVIDENCE_HASH,
    )

    expect(mocks.claimMercury).not.toHaveBeenCalled()
    expect(mocks.claimWise).not.toHaveBeenCalled()
    expect(mocks.requestSendMoney).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
  })
})
