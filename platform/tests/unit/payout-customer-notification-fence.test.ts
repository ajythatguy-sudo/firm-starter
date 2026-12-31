import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  claimPayoutCustomerNotice: vi.fn(),
  recordPayoutEvent: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  claimPayoutCustomerNotice: mocks.claimPayoutCustomerNotice,
  recordPayoutEvent: mocks.recordPayoutEvent,
}))

import { claimStageEmail } from '@/lib/payoutEvents'

describe('customer payout notification verdict fence', () => {
  it.each([
    ['processing', 'approved'],
    ['paid', 'paid'],
  ] as const)('routes %s through the fresh payout-row CAS', async (stage, status) => {
    mocks.claimPayoutCustomerNotice.mockReset().mockResolvedValue(true)
    await expect(claimStageEmail('payout-1', stage)).resolves.toBe(true)
    expect(mocks.claimPayoutCustomerNotice).toHaveBeenCalledWith('payout-1', stage, status)
    expect(mocks.recordPayoutEvent).not.toHaveBeenCalled()
  })

  it.each(['approved', 'rejected_generic'])(
    'refuses the retired claim-before-send path for %s',
    async stage => {
      mocks.claimPayoutCustomerNotice.mockReset()
      mocks.recordPayoutEvent.mockReset()
      await expect(claimStageEmail('payout-1', stage)).resolves.toBe(false)
      expect(mocks.claimPayoutCustomerNotice).not.toHaveBeenCalled()
      expect(mocks.recordPayoutEvent).not.toHaveBeenCalled()
    },
  )

  it('keeps unrelated stage mail on the ordinary unique event claim', async () => {
    mocks.claimPayoutCustomerNotice.mockReset()
    mocks.recordPayoutEvent.mockReset().mockResolvedValue({ inserted: true })
    await expect(claimStageEmail('payout-1', 'under_review')).resolves.toBe(true)
    expect(mocks.claimPayoutCustomerNotice).not.toHaveBeenCalled()
    expect(mocks.recordPayoutEvent).toHaveBeenCalledWith(expect.objectContaining({
      dedupeKey: 'payout-1:email:under_review',
    }))
  })

  it('pins the remaining processing/paid claim to a complete proven approval', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const start = source.indexOf('export async function claimPayoutCustomerNotice')
    const end = source.indexOf('/** All events for a payout', start)
    const block = source.slice(start, end)
    expect(block).toContain('INSERT INTO payout_events')
    expect(block).toContain('FROM payout_requests pr')
    expect(block).toContain('pr.status = $6')
    expect(block).toContain("pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(block).toContain("pr.ai_eval_status = 'complete'")
    expect(block).toContain(
      "pr.ai_eval_evidence->'adjudication'->>'decision' = 'APPROVE'",
    )
    expect(block).toContain('ON CONFLICT (dedupe_key)')
  })
})
