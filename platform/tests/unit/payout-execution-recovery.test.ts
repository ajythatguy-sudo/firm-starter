import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getMercury: vi.fn(),
  getWise: vi.fn(),
  executeMercury: vi.fn(),
  executeWise: vi.fn(),
  mercuryConfigured: vi.fn(),
  wiseConfigured: vi.fn(),
}))

vi.mock('../../services/discord-bot/src/db', () => ({
  getRecoverableMercuryPayoutExecutions: mocks.getMercury,
  getRecoverableWisePayoutExecutions: mocks.getWise,
}))
vi.mock('../../services/discord-bot/src/payout-proposal', () => ({
  executeApprovedPayout: mocks.executeMercury,
}))
vi.mock('../../services/discord-bot/src/wise-payout-proposal', () => ({
  executeApprovedWisePayout: mocks.executeWise,
}))
vi.mock('../../services/discord-bot/src/mercury', () => ({
  isMercuryWriteConfigured: mocks.mercuryConfigured,
}))
vi.mock('../../services/discord-bot/src/wise', () => ({
  isWiseWriteConfigured: mocks.wiseConfigured,
}))

import { recoverStalePayoutExecutions } from '../../services/discord-bot/src/payout-execution-recovery'

describe('stale payout execution recovery sweep', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.mercuryConfigured.mockReturnValue(true)
    mocks.wiseConfigured.mockReturnValue(true)
    mocks.executeMercury.mockResolvedValue(undefined)
    mocks.executeWise.mockResolvedValue(undefined)
    mocks.getMercury.mockResolvedValue([{
      payout_request_id: 'payout-m',
      proposal_id: 17,
      execution_attempt_id: 'attempt-m',
      payment_terms_sha256: 'a'.repeat(64),
      approval_evidence_sha256: 'b'.repeat(64),
    }])
    mocks.getWise.mockResolvedValue([{
      payout_request_id: 'payout-w',
      execution_attempt_id: 'attempt-w',
      payment_terms_sha256: 'c'.repeat(64),
      approval_evidence_sha256: 'd'.repeat(64),
    }])
  })

  it('replays only the persisted attempt and immutable hashes', async () => {
    await expect(recoverStalePayoutExecutions(7)).resolves.toMatchObject({
      mercuryFound: 1,
      mercuryResumed: 1,
      wiseFound: 1,
      wiseResumed: 1,
      errors: [],
    })

    expect(mocks.executeMercury).toHaveBeenCalledWith(
      17,
      'attempt-m',
      'a'.repeat(64),
      'b'.repeat(64),
      'payout-m',
    )
    expect(mocks.executeWise).toHaveBeenCalledWith(
      'payout-w',
      'attempt-w',
      'c'.repeat(64),
      'd'.repeat(64),
    )
    expect(mocks.getMercury).toHaveBeenCalledWith(7)
    expect(mocks.getWise).toHaveBeenCalledWith(7)
  })

  it('does not inspect or execute a rail whose provider is disabled', async () => {
    mocks.mercuryConfigured.mockReturnValue(false)
    mocks.wiseConfigured.mockReturnValue(false)

    await expect(recoverStalePayoutExecutions()).resolves.toEqual({
      mercuryFound: 0,
      mercuryResumed: 0,
      wiseFound: 0,
      wiseResumed: 0,
      errors: [],
    })
    expect(mocks.getMercury).not.toHaveBeenCalled()
    expect(mocks.getWise).not.toHaveBeenCalled()
  })
})
