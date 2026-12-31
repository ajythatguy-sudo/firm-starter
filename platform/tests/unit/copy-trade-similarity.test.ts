import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getCycleAnchorIsoBefore: vi.fn(),
  getTradeseaFillsInWindow: vi.fn(),
  getWealthchartsFillsInWindow: vi.fn(),
  normalizeTradeseaFillsWithCoverage: vi.fn((fills: readonly any[]) => ({
    trades: fills,
    coverage: { complete: true },
  })),
  normalizeWealthchartsFillsWithCoverage: vi.fn((fills: readonly any[]) => ({
    trades: fills,
    coverage: { complete: true },
  })),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  getCycleAnchorIsoBefore: mocks.getCycleAnchorIsoBefore,
  getTradeseaFillsInWindow: mocks.getTradeseaFillsInWindow,
  getWealthchartsFillsInWindow: mocks.getWealthchartsFillsInWindow,
}))
vi.mock('@/lib/tradesea-trade-normalize', () => ({
  normalizeTradeseaFillsWithCoverage: mocks.normalizeTradeseaFillsWithCoverage,
}))
vi.mock('@/lib/wealthcharts-trade-normalize', () => ({
  normalizeWealthchartsFillsWithCoverage: mocks.normalizeWealthchartsFillsWithCoverage,
}))

import { findCopyTradePeers, screenCopyTradePeers } from '@/lib/copy-trade-similarity'

const BASE_MS = Date.parse('2026-07-10T14:00:00.000Z')

function trades(symbols: readonly string[], compact = false): any[] {
  return symbols.map((symbol, index) => {
    const entryDate = BASE_MS + index * 120_000
    const root = compact ? `${symbol}U6` : symbol
    return {
      contract: compact ? undefined : root,
      symbol: compact ? root : undefined,
      entryDate,
      exitDate: entryDate + 60_000,
    }
  })
}

function selfRow(snapshotTrades = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])): any {
  return {
    id: 'self-payout',
    user_id: 'self-user',
    account_id: 'self-account',
    status: 'pending',
    trade_data_snapshot: { trades: snapshotTrades },
    created_at: '2026-07-10T18:00:00.000Z',
    provider: 'volumetrica',
    external_account_id: 'self-current-external',
    account_created_at: '2026-06-01T00:00:00.000Z',
  }
}

function providerPeer(overrides: Record<string, any> = {}): any {
  return {
    id: 'peer-payout',
    user_id: 'peer-user',
    account_id: 'mutable-account-id',
    status: 'pending_review',
    trade_data_snapshot: {
      provider: 'wealthcharts',
      accountId: 'snapshot-external-id',
      databaseAccountId: 'snapshot-database-id',
      accountCreatedAt: '2026-05-01T00:00:00.000Z',
      cycleStartIso: '2026-07-01T00:00:00.000Z',
      cycleEndAt: '2026-07-10T18:04:00.000Z',
      wealthchartsEvidenceWindow: {
        startExclusive: '1782864000000-1',
        endInclusive: '1783706640000-9',
        startVerified: true,
        ingestPrefixVerified: true,
      },
    },
    created_at: '2026-07-10T18:05:00.000Z',
    email: 'peer@example.com',
    provider: 'tradesea',
    external_account_id: 'mutable-external-id',
    account_created_at: '2026-06-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('copy-trade provider reconstruction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCycleAnchorIsoBefore.mockResolvedValue('2026-07-01T00:00:00.000Z')
    mocks.getTradeseaFillsInWindow.mockResolvedValue([])
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([])
    mocks.normalizeTradeseaFillsWithCoverage.mockImplementation((fills: readonly any[]) => ({
      trades: fills,
      coverage: { complete: true },
    }))
    mocks.normalizeWealthchartsFillsWithCoverage.mockImplementation((fills: readonly any[]) => ({
      trades: fills,
      coverage: { complete: true },
    }))
  })

  it('uses immutable provider/account/anchor fields and matches digit-bearing futures roots', async () => {
    const roots = ['M2K', 'M2K', 'M6E', 'M6E', '6E', '6E']
    const own = trades(roots)
    const peerTrades = trades(roots, true)
    const peer = providerPeer()
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(own)] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: peerTrades,
      coverage: { complete: true },
    })

    const matches = await findCopyTradePeers('self-payout')

    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      peerPayoutId: 'peer-payout',
      matchedTrades: 6,
      ownTradeCount: 6,
      peerTradeCount: 6,
      similarity: 1,
    })
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'snapshot-external-id',
      '2026-07-01T00:00:00.000Z',
      '2026-07-10T18:04:00.000Z',
      {
        startExclusiveCursor: '1782864000000-1',
        endInclusiveCursor: '1783706640000-9',
      },
    )
    expect(mocks.getTradeseaFillsInWindow).not.toHaveBeenCalled()
    expect(mocks.getCycleAnchorIsoBefore).not.toHaveBeenCalled()
  })

  it('uses immutable account metadata when a legacy snapshot has no cycle anchor', async () => {
    const peer = providerPeer({
      trade_data_snapshot: {
        provider: 'wealthcharts',
        accountId: 'snapshot-external-id',
        databaseAccountId: 'snapshot-database-id',
        accountCreatedAt: '2026-04-15T00:00:00.000Z',
        wealthchartsEvidenceWindow: {
          startExclusive: null,
          endInclusive: '1783706640000-9',
          startVerified: true,
          ingestPrefixVerified: true,
        },
      },
    })
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    await findCopyTradePeers('self-payout')

    expect(mocks.getCycleAnchorIsoBefore).toHaveBeenCalledWith(
      { id: 'snapshot-database-id', createdAt: '2026-04-15T00:00:00.000Z' },
      '2026-07-10T18:05:00.000Z',
      { strict: true },
    )
    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'snapshot-external-id',
      '2026-07-01T00:00:00.000Z',
      '2026-07-10T18:05:00.000Z',
      {
        startExclusiveCursor: null,
        endInclusiveCursor: '1783706640000-9',
      },
    )
  })

  it('resolves an uncertified WealthCharts peer best-effort and still surfaces the match', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const peer = providerPeer({
      trade_data_snapshot: {
        provider: 'wealthcharts',
        accountId: 'snapshot-external-id',
        databaseAccountId: 'snapshot-database-id',
        accountCreatedAt: '2026-05-01T00:00:00.000Z',
        cycleStartIso: '2026-07-01T00:00:00.000Z',
      },
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].peerPayoutId).toBe('peer-payout')
    expect(result.coverage).toMatchObject({
      candidates: 1,
      viable: 1,
      resolved: 1,
      bestEffort: 1,
      truncated: false,
      complete: true,
    })
    expect(result.coverage.unresolved).toEqual([])

    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'snapshot-external-id',
      '2026-07-01T00:00:00.000Z',
      '2026-07-10T18:05:00.000Z',
    )
  })

  it('resolves a peer with an uncertified ingest prefix best-effort instead of aborting', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const peer = providerPeer()
    peer.trade_data_snapshot.wealthchartsEvidenceWindow.ingestPrefixVerified = false
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(1)
    expect(result.coverage.bestEffort).toBe(1)
    expect(result.coverage.complete).toBe(true)
  })

  it('reports truncation instead of throwing when the candidate query overflows', async () => {
    const peerRows = Array.from({ length: 251 }, (_, index) => providerPeer({
      id: `peer-${index}`,
      user_id: `user-${index}`,
    }))
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow()] })
      .mockResolvedValueOnce({ rows: peerRows })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.coverage.truncated).toBe(true)
    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.candidates).toBe(250)
    const [queryText, params] = mocks.query.mock.calls[1]
    expect(queryText).toContain('ORDER BY CASE p.status')
    expect(queryText).toContain('LIMIT $4')
    expect(params[3]).toBe(251)
  })

  it('treats a viable peer with no historical fills as a coverage gap (missing ledger evidence)', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow()] })
      .mockResolvedValueOnce({ rows: [providerPeer()] })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toEqual([])
    expect(result.coverage.resolved).toBe(0)
    expect(result.coverage.unresolved).toHaveLength(1)
    expect(result.coverage.unresolved[0].reason).toMatch(/returned no fills/)
    expect(result.coverage.complete).toBe(false)
  })

  it('treats a best-effort fill read that hits the provider row cap as a coverage gap', async () => {
    const peer = providerPeer({

      trade_data_snapshot: {
        accountId: 'snapshot-external-id',
        databaseAccountId: 'snapshot-database-id',
        accountCreatedAt: '2026-05-01T00:00:00.000Z',
        cycleStartIso: '2026-07-01T00:00:00.000Z',
      },
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow()] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getTradeseaFillsInWindow.mockResolvedValue(new Array(5000).fill({}))

    const result = await screenCopyTradePeers('self-payout')

    expect(result.coverage.resolved).toBe(0)
    expect(result.coverage.unresolved).toHaveLength(1)
    expect(result.coverage.unresolved[0].reason).toMatch(/hit the 5000-row limit/)
    expect(result.coverage.complete).toBe(false)
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('does not let a widened best-effort window dilute similarity below the match threshold', async () => {
    const roots = ['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ']
    const own = trades(roots)

    const oldNoise = Array.from({ length: 40 }, (_, i) => ({
      contract: 'ES',
      entryDate: BASE_MS - 10 * 86_400_000 + i * 60_000,
      exitDate: BASE_MS - 10 * 86_400_000 + i * 60_000 + 30_000,
    }))
    const peerTrades = [...trades(roots), ...oldNoise]
    const peer = providerPeer({
      trade_data_snapshot: {
        provider: 'wealthcharts',
        accountId: 'snapshot-external-id',
        databaseAccountId: 'snapshot-database-id',
        accountCreatedAt: '2026-05-01T00:00:00.000Z',

      },
    })
    mocks.getCycleAnchorIsoBefore.mockRejectedValue(new Error('anchor lookup down'))
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(own)] })
      .mockResolvedValueOnce({ rows: [peer] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: peerTrades,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].similarity).toBe(1)
    expect(result.matches[0].peerTradeCount).toBe(6)
    expect(result.coverage.bestEffort).toBe(1)

    expect(mocks.getWealthchartsFillsInWindow).toHaveBeenCalledWith(
      'snapshot-external-id',
      '2026-05-01T00:00:00.000Z',
      '2026-07-10T18:05:00.000Z',
    )
  })

  it('counts bestEffort separately from certified resolutions in a mixed peer set', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const certified = providerPeer({ id: 'certified-peer', user_id: 'certified-user' })
    const uncertified = providerPeer({
      id: 'uncertified-peer',
      user_id: 'uncertified-user',
      trade_data_snapshot: {
        provider: 'wealthcharts',
        accountId: 'snapshot-external-id',
        databaseAccountId: 'snapshot-database-id',
        accountCreatedAt: '2026-05-01T00:00:00.000Z',
        cycleStartIso: '2026-07-01T00:00:00.000Z',
      },
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [certified, uncertified] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(2)
    expect(result.coverage).toMatchObject({
      viable: 2,
      resolved: 2,
      bestEffort: 1,
      complete: true,
    })
  })

  it('converts a prefilter throw (garbage peer timestamp) into a coverage gap and scans the rest', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const garbage = providerPeer({
      id: 'garbage-peer',
      user_id: 'garbage-user',
      created_at: 'not-a-date',
    })
    const certified = providerPeer({ id: 'certified-peer', user_id: 'certified-user' })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [garbage, certified] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].peerPayoutId).toBe('certified-peer')
    expect(result.coverage.unresolved).toHaveLength(1)
    expect(result.coverage.unresolved[0]).toMatchObject({ peerPayoutId: 'garbage-peer' })
    expect(result.coverage.complete).toBe(false)
  })

  it('still throws when the payout\'s OWN provider evidence cannot be resolved', async () => {
    const providerSelf = {
      ...selfRow(),
      provider: 'wealthcharts',
      trade_data_snapshot: { provider: 'wealthcharts' },
      external_account_id: null,
      account_id: null,
    }
    mocks.query.mockResolvedValueOnce({ rows: [providerSelf] })

    await expect(screenCopyTradePeers('self-payout')).rejects.toThrow(/missing account metadata/)
  })

  it('records a peer that fails both strict and best-effort resolution as a coverage gap', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const broken = providerPeer({
      id: 'broken-peer',
      user_id: 'broken-user',
      account_id: null,
      external_account_id: null,
      trade_data_snapshot: { provider: 'wealthcharts' },
    })
    const certified = providerPeer({ id: 'certified-peer', user_id: 'certified-user' })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: [broken, certified] })
    mocks.getWealthchartsFillsInWindow.mockResolvedValue([{}])
    mocks.normalizeWealthchartsFillsWithCoverage.mockReturnValue({
      trades: matching,
      coverage: { complete: true },
    })

    const result = await screenCopyTradePeers('self-payout')

    expect(result.matches).toHaveLength(1)
    expect(result.matches[0].peerPayoutId).toBe('certified-peer')
    expect(result.coverage.unresolved).toHaveLength(1)
    expect(result.coverage.unresolved[0]).toMatchObject({ peerPayoutId: 'broken-peer' })
    expect(result.coverage.unresolved[0].reason).toMatch(/missing account metadata/)
    expect(result.coverage.complete).toBe(false)
  })

  it('does not resolve a corrupt peer that is too old to reach six twins', async () => {
    const definitelyTooOld = providerPeer({
      created_at: '2026-07-09T00:00:00.000Z',
      trade_data_snapshot: { provider: 'wealthcharts' },
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow()] })

      .mockResolvedValueOnce({ rows: [definitelyTooOld] })

    await expect(findCopyTradePeers('self-payout')).resolves.toEqual([])
    expect(mocks.getWealthchartsFillsInWindow).not.toHaveBeenCalled()
  })

  it('caps provider reconstruction concurrency at eight', async () => {
    const matching = trades(['NQ', 'NQ', 'NQ', 'NQ', 'NQ', 'NQ'])
    const peerRows = Array.from({ length: 17 }, (_, index) => providerPeer({
      id: `peer-${index}`,
      user_id: `user-${index}`,
      email: `peer-${index}@example.com`,
    }))
    mocks.query
      .mockResolvedValueOnce({ rows: [selfRow(matching)] })
      .mockResolvedValueOnce({ rows: peerRows })

    let active = 0
    let maximumActive = 0
    mocks.getWealthchartsFillsInWindow.mockImplementation(async () => {
      active++
      maximumActive = Math.max(maximumActive, active)
      await new Promise(resolve => setTimeout(resolve, 2))
      active--
      return matching
    })

    const matches = await findCopyTradePeers('self-payout')

    expect(matches).toHaveLength(17)
    expect(maximumActive).toBeGreaterThan(1)
    expect(maximumActive).toBeLessThanOrEqual(8)
  })
})
