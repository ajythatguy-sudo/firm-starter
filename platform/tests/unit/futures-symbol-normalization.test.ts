import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getCycleAnchorIsoBefore: vi.fn(),
  getTradeseaFillsInWindow: vi.fn(),
  getWealthchartsFillsInWindow: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  getCycleAnchorIsoBefore: mocks.getCycleAnchorIsoBefore,
  getTradeseaFillsInWindow: mocks.getTradeseaFillsInWindow,
  getWealthchartsFillsInWindow: mocks.getWealthchartsFillsInWindow,
}))

import {
  analyzeDoublingDown,
  futuresRootOf,
  type LogicalPosition,
} from '@/lib/payout-conduct-checks'
import { contractSpecFor, parseContractSymbol } from '@/lib/futures-contract-specs'
import { findCopyTradePeers } from '@/lib/copy-trade-similarity'

describe('futuresRootOf — live symbol shapes', () => {
  it.each([

    ['MNQ 09-2026', 'NQ'],
    ['MES 12-2026', 'ES'],
    ['NQ 09-2026', 'NQ'],
    ['ES 12-2026', 'ES'],
    ['MGC 02-2027', 'GC'],
    ['QG 09-2026', 'NG'],

    ['M2K 09-2026', 'RTY'],
    ['6E 12-2026', '6E'],
    ['10Y 09-2026', '10Y'],
    ['M2K', 'RTY'],
    ['6E', '6E'],
    ['10Y', '10Y'],
    ['M2KU6', 'RTY'],
    ['6EU6', '6E'],
    ['10YU6', '10Y'],

    ['MNQ', 'NQ'],
    ['MESU6', 'ES'],
    ['CM.MESU6', 'ES'],
    ['ESZ25', 'ES'],
    ['NQ', 'NQ'],
    ['GC', 'GC'],

    ['MESZ2026', 'MESZ2026'],
    ['/NQU6', '/NQ'],
    ['DEEPCHRT.NQU6', 'DEEPCHRT.NQ'],
  ])('futuresRootOf(%s) → %s', (input, expected) => {
    expect(futuresRootOf(input)).toBe(expected)
  })

  it('returns null for empty / unusable input rather than a bogus root', () => {
    expect(futuresRootOf(null)).toBeNull()
    expect(futuresRootOf(undefined)).toBeNull()
    expect(futuresRootOf('')).toBeNull()
    expect(futuresRootOf('   ')).toBeNull()
    expect(futuresRootOf('-NQ')).toBeNull()
  })
})

const SPEC_CASES: Array<[string, string, number]> = [
  ['MNQ 09-2026', 'MNQ', 2],
  ['MES 12-2026', 'MES', 5],
  ['NQ 09-2026', 'NQ', 20],
  ['ES 12-2026', 'ES', 50],
  ['M2K 09-2026', 'M2K', 5],
  ['6E 12-2026', '6E', 125000],
  ['10Y 09-2026', '10Y', 1000],
]

describe('parseContractSymbol — Volumetrica expiry token', () => {
  it.each(SPEC_CASES)('resolves %s → root %s with its own point value', (symbol, root, pointValue) => {
    expect(parseContractSymbol(symbol)).toMatchObject({ root, monthCode: null, yearDigits: null })
    expect(contractSpecFor(symbol)?.pointValueUsd).toBe(pointValue)
  })

  it('keeps micro and full-size specs DISTINCT after the strip', () => {

    expect(contractSpecFor('MNQ 09-2026')?.root).toBe('MNQ')
    expect(contractSpecFor('NQ 09-2026')?.root).toBe('NQ')
    expect(contractSpecFor('MNQ 09-2026')?.pointValueUsd)
      .not.toBe(contractSpecFor('NQ 09-2026')?.pointValueUsd)
  })

  it('still parses the dated shapes and still fails closed on unknown roots', () => {
    expect(parseContractSymbol('CM.MESU6')).toMatchObject({ root: 'MES', monthCode: 'U', yearDigits: '6' })
    expect(parseContractSymbol('ESZ25')).toMatchObject({ root: 'ES', monthCode: 'Z', yearDigits: '25' })
    expect(parseContractSymbol('M2KU6')?.root).toBe('M2K')
    expect(parseContractSymbol('6EU6')?.root).toBe('6E')
    expect(parseContractSymbol('10YU6')?.root).toBe('10Y')

    expect(contractSpecFor('XYZ 09-2026')).toBeNull()
    expect(contractSpecFor('MESZ2026')).toBeNull()
    expect(contractSpecFor('/NQU6')).toBeNull()
    expect(contractSpecFor('')).toBeNull()
    expect(contractSpecFor(null)).toBeNull()
    expect(parseContractSymbol('-NQ')).toBeNull()
  })
})

let seq = 0
function pos(opts: {
  symbol: string
  quantity: number
  netPnl: number

  openedAt: string
  closedAt?: string
}): LogicalPosition {
  const id = `pos_${seq++}`
  const open = `${opts.openedAt}:00-05:00`
  const close = opts.closedAt
    ? `${opts.closedAt}:00-05:00`
    : new Date(new Date(open).getTime() + 60_000).toISOString()
  return {
    positionId: id,
    symbol: opts.symbol,
    side: 'long',
    quantity: opts.quantity,
    openedAt: open,
    closedAt: close,
    grossPnl: opts.netPnl,
    netPnl: opts.netPnl,
    mae: 0,
    mfe: 0,
    holdSeconds: 60,
    sourceTradeIds: [id],
  }
}

describe('analyzeDoublingDown — Volumetrica expiry-token symbols', () => {
  it('counts "lose 1 NQ → open 20 MNQ" (2x notional) written the Volumetrica way', () => {

    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ 09-2026', quantity: 1, netPnl: -400, openedAt: '2026-06-10T09:00' }),
      pos({ symbol: 'MNQ 09-2026', quantity: 20, netPnl: 120, openedAt: '2026-06-10T09:10' }),
    ])
    expect(r.hardDoublings).toBe(1)
  })

  it('does NOT count "lose 1 NQ → open 2 MNQ" (0.2x notional) as any doubling', () => {

    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ 09-2026', quantity: 1, netPnl: -400, openedAt: '2026-06-10T09:00' }),
      pos({ symbol: 'MNQ 09-2026', quantity: 2, netPnl: 60, openedAt: '2026-06-10T09:10' }),
    ])
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
  })

  it('keeps the genuine instrument-switch exemption (YM → MNQ stays exempt)', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'YM 09-2026', quantity: 1, netPnl: -300, openedAt: '2026-06-10T09:00' }),
      pos({ symbol: 'MNQ 09-2026', quantity: 30, netPnl: 90, openedAt: '2026-06-10T09:10' }),
    ])
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
  })

  it('NEWLY counts a same-root size-up across EXPIRIES (accepted 2026-08-24)', () => {

    const r = analyzeDoublingDown([
      pos({ symbol: 'MNQ 09-2026', quantity: 1, netPnl: -150, openedAt: '2026-06-10T09:00' }),
      pos({ symbol: 'MNQ 12-2026', quantity: 3, netPnl: 45, openedAt: '2026-06-10T09:10' }),
    ])
    expect(r.hardDoublings).toBe(1)
  })
})

const BASE_MS = Date.parse('2026-07-10T14:00:00.000Z')

function tradeSet(symbol: string, field: 'contract' | 'symbol' | 'symbolName' = 'contract'): any[] {
  return Array.from({ length: 6 }, (_, index) => {
    const entryDate = BASE_MS + index * 120_000
    return { [field]: symbol, entryDate, exitDate: entryDate + 60_000 }
  })
}

function volPayoutRow(id: string, userId: string, snapshotTrades: any[]): any {
  return {
    id,
    user_id: userId,
    account_id: `${id}-account`,
    status: 'pending',
    trade_data_snapshot: { trades: snapshotTrades },
    created_at: '2026-07-10T18:00:00.000Z',
    email: `${userId}@example.com`,
    provider: 'volumetrica',
    external_account_id: `${id}-external`,
    account_created_at: '2026-06-01T00:00:00.000Z',
  }
}

const SYM_ROOT_CASES: Array<[string, string, 'contract' | 'symbol' | 'symbolName']> = [
  ['NQ', '/NQU6', 'symbol'],
  ['NQ', 'DEEPCHRT.NQU6', 'symbol'],
  ['MES', 'MESZ2026', 'symbol'],
  ['NQ 09-2026', 'NQU6', 'symbol'],
]

describe('copy-trade symRoot — wider shapes still normalize', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each(SYM_ROOT_CASES)('twins own %s against peer %s', async (ownSymbol, peerSymbol, peerField) => {
    mocks.query
      .mockResolvedValueOnce({ rows: [volPayoutRow('self-payout', 'self-user', tradeSet(ownSymbol))] })
      .mockResolvedValueOnce({
        rows: [volPayoutRow('peer-payout', 'peer-user', tradeSet(peerSymbol, peerField))],
      })

    const matches = await findCopyTradePeers('self-payout')

    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ peerPayoutId: 'peer-payout', matchedTrades: 6, similarity: 1 })
  })

  it('still does not twin two genuinely different markets', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [volPayoutRow('self-payout', 'self-user', tradeSet('NQ'))] })
      .mockResolvedValueOnce({
        rows: [volPayoutRow('peer-payout', 'peer-user', tradeSet('/CLU6', 'symbol'))],
      })

    expect(await findCopyTradePeers('self-payout')).toHaveLength(0)
  })
})
