import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccountsByUserId: vi.fn(),
  getWealthchartsAccountEvidenceCheckpoint: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getAccountsByUserId: mocks.getAccountsByUserId,
  getWealthchartsAccountEvidenceCheckpoint: mocks.getWealthchartsAccountEvidenceCheckpoint,
  getWealthchartsFillsForWindow: vi.fn().mockResolvedValue({ fills: [], complete: true }),
  getLatestWealthchartsStreamCursor: vi.fn().mockResolvedValue(null),
  getWealthchartsSnapshotAtOrBeforeCursor: vi.fn().mockResolvedValue(null),
  getTradeseaFillsIngestWatermark: vi.fn().mockResolvedValue(null),
  getTradeseaFillsForWindow: vi.fn().mockResolvedValue({ fills: [], complete: true }),
}))
vi.mock('@/lib/volumetrica', () => ({
  getSymbolMap: vi.fn().mockResolvedValue(new Map()),
  getAccountReport: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('@/lib/wealthcharts-evidence-window', () => ({
  compareWealthchartsEvidenceCursors: vi.fn().mockReturnValue(0),
}))
vi.mock('@/lib/wealthcharts-trade-history-scanner', () => ({
  scanWealthchartsProviderTradeIntervals: vi.fn().mockResolvedValue({ intervals: [], complete: true, skips: [] }),
}))

import { assembleSiblingPositionIntervals } from '@/lib/cross-account-positions'

const WINDOW_START = '2026-07-01T00:00:00.000Z'
const WINDOW_END = '2026-07-20T00:00:00.000Z'
const BEFORE_WINDOW = '2026-06-15T00:00:00.000Z'
const DURING_WINDOW = '2026-07-10T00:00:00.000Z'

let n = 0
function acct(over: Record<string, unknown> = {}) {
  n++
  return {
    id: `acc_test_${n}`,
    userId: 'user_test',
    provider: 'volumetrica',
    status: 'active',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: DURING_WINDOW,
    volumetricaAccountId: null,
    externalAccountId: null,
    ...over,
  }
}

function runScan(accounts: any[], frozenSiblingIds?: string[]) {
  mocks.getAccountsByUserId.mockResolvedValue(accounts)
  return assembleSiblingPositionIntervals({
    userId: 'user_test',
    excludeAccountId: accounts[0].id,
    windowStartIso: WINDOW_START,
    windowEndIso: WINDOW_END,

    ...(frozenSiblingIds
      ? {
          expectedSiblingAccountIds: frozenSiblingIds,
          payoutId: 'payout_test',
          payoutCreatedAt: WINDOW_END,
        }
      : {}),
  } as any)
}

beforeEach(() => {
  mocks.getAccountsByUserId.mockReset()
})

describe('sibling-scan provably-inert prune', () => {
  it('prunes pre-window terminal siblings WITHOUT marking the scan partial', async () => {
    const evalAcct = acct({ status: 'active' })
    const deadHistory = Array.from({ length: 30 }, () =>
      acct({ status: 'failed', updatedAt: BEFORE_WINDOW }))
    const res = await runScan(
      [evalAcct, ...deadHistory],
      deadHistory.map(a => a.id),
    )

    const inertExclusions = res.excluded.filter(s => s.reason === 'inert_terminal_prewindow')
    expect(inertExclusions.length).toBe(30)

    expect(res.blockingFailures).toEqual([])
    expect(res.skipped).toEqual([])
    expect(res.complete).toBe(true)
  })

  it('does NOT prune a sibling that went terminal DURING the window', async () => {
    const evalAcct = acct({ status: 'active' })
    const midWindowFail = acct({ status: 'failed', updatedAt: DURING_WINDOW })
    const res = await runScan([evalAcct, midWindowFail])

    expect(res.excluded.some(
      s => s.accountId === midWindowFail.id && s.reason === 'inert_terminal_prewindow',
    )).toBe(false)
  })

  it('attempts the complete relevant universe when there are >24 LIVE siblings', async () => {
    const evalAcct = acct({ status: 'active' })
    const liveSiblings = Array.from({ length: 30 }, () => acct({ status: 'active' }))
    const res = await runScan([evalAcct, ...liveSiblings])

    expect(res.accountsConsidered).toBe(30)
    expect(res.accountsAttempted).toBe(30)
    expect(res.blockingFailures.some(s => s.reason === 'sibling_cap')).toBe(false)

    expect(res.complete).toBe(false)
  })
})
