import { describe, it, expect } from 'vitest'
import {
  analyzeConduct,
  analyzeCrossAccountHedging,
  applyPowerupExemptions,
  futuresRootOf,
  verdictFromConduct,
  type LogicalPosition,
  type PositionInterval,
} from '@/lib/payout-conduct-checks'
import { fillsToPositionIntervals, walkEndForFills, FILL_WINDOW_READER_LIMIT } from '@/lib/cross-account-positions'

const T0 = Date.parse('2026-06-15T14:00:00.000Z')

const iso = (offsetSec: number) => new Date(T0 + offsetSec * 1000).toISOString()

let seq = 0
function pos(opts: {
  symbol: string
  side: string
  openSec: number
  closeSec: number
  quantity?: number
  netPnl?: number
}): LogicalPosition {
  const id = `pos_${seq++}`
  return {
    positionId: id,
    symbol: opts.symbol,
    side: opts.side,
    quantity: opts.quantity ?? 1,
    openedAt: iso(opts.openSec),
    closedAt: iso(opts.closeSec),
    grossPnl: opts.netPnl ?? 100,
    netPnl: opts.netPnl ?? 100,
    mae: 0,
    mfe: 0,
    holdSeconds: opts.closeSec - opts.openSec,
    sourceTradeIds: [id],
  }
}

function sib(opts: {
  symbol: string
  side: string
  openSec: number
  closeSec: number
  quantity?: number
  accountId?: string
}): PositionInterval {
  return {
    accountId: opts.accountId ?? 'sibling_acct_1',
    symbol: opts.symbol,
    side: opts.side,
    quantity: opts.quantity ?? 1,
    openedAt: iso(opts.openSec),
    closedAt: iso(opts.closeSec),
  }
}

describe('futuresRootOf', () => {
  it('normalizes the three live symbol formats to a root', () => {
    expect(futuresRootOf('MNQ')).toBe('NQ')
    expect(futuresRootOf('MESU6')).toBe('ES')
    expect(futuresRootOf('CM.MESU6')).toBe('ES')
    expect(futuresRootOf('ESZ25')).toBe('ES')
    expect(futuresRootOf('NQ')).toBe('NQ')
    expect(futuresRootOf('GC')).toBe('GC')
  })

  it('maps micros to their full-size sibling', () => {
    expect(futuresRootOf('MES')).toBe('ES')
    expect(futuresRootOf('M2K')).toBe('RTY')
    expect(futuresRootOf('M2KU6')).toBe('RTY')
    expect(futuresRootOf('MGC')).toBe('GC')
    expect(futuresRootOf('MCL')).toBe('CL')
  })

  it('handles null/empty', () => {
    expect(futuresRootOf(null)).toBeNull()
    expect(futuresRootOf('')).toBeNull()
    expect(futuresRootOf(undefined)).toBeNull()
  })

  it.each([
    ['MNQ 09-2026', 'NQ'],
    ['MES 12-2026', 'ES'],
    ['NQ 09-2026', 'NQ'],
    ['ES 03-2027', 'ES'],
    ['QM 09-2026', 'CL'],
    ['M2K 09-2026', 'RTY'],
    ['6E 12-2026', '6E'],
    ['10Y 09-2026', '10Y'],
  ])('normalizes the Volumetrica space-separated expiry form %s → %s', (input, expected) => {
    expect(futuresRootOf(input)).toBe(expected)
  })

  it('buckets a Volumetrica leg and a WealthCharts leg of the same market together', () => {

    expect(futuresRootOf('MNQ 09-2026')).toBe(futuresRootOf('CM.NQU6'))
    expect(futuresRootOf('MES 12-2026')).toBe(futuresRootOf('ESZ25'))
  })

  it('leaves digit-bearing roots and the already-supported shapes untouched', () => {

    expect(futuresRootOf('M2K')).toBe('RTY')
    expect(futuresRootOf('6E')).toBe('6E')
    expect(futuresRootOf('10Y')).toBe('10Y')
    expect(futuresRootOf('6EU6')).toBe('6E')
    expect(futuresRootOf('10YU6')).toBe('10Y')
    expect(futuresRootOf('CM.MESU6')).toBe('ES')
    expect(futuresRootOf('ESZ25')).toBe('ES')
    expect(futuresRootOf('  mnq 09-2026 ')).toBe('NQ')
  })

  it('stays NARROWER than copy-trade-similarity symRoot on three shapes', () => {

    expect(futuresRootOf('MESZ2026')).toBe('MESZ2026')
    expect(futuresRootOf('/NQU6')).toBe('/NQ')
    expect(futuresRootOf('DEEPCHRT.NQU6')).toBe('DEEPCHRT.NQ')
  })
})

describe('analyzeCrossAccountHedging — Volumetrica expiry-token symbols', () => {
  it('flags a Vol micro leg against an opposite WealthCharts full-size leg', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'MNQ 09-2026', side: 'long', openSec: 0, closeSec: 600 })],
      [sib({ symbol: 'CM.NQU6', side: 'SELL', openSec: 0, closeSec: 600 })],
    )
    expect(r.applies).toBe(true)
    expect(r.hedgeInstances).toBe(1)
    expect(r.severity).not.toBe('none')
  })

  it('flags opposite Vol legs written with DIFFERENT expiries of one root', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ 09-2026', side: 'long', openSec: 0, closeSec: 600 })],
      [sib({ symbol: 'NQ 12-2026', side: 'SELL', openSec: 0, closeSec: 600 })],
    )
    expect(r.hedgeInstances).toBe(1)
  })

  it('still does not flag two DIFFERENT markets carrying expiry tokens', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'MNQ 09-2026', side: 'long', openSec: 0, closeSec: 600 })],
      [sib({ symbol: 'CL 09-2026', side: 'SELL', openSec: 0, closeSec: 600 })],
    )
    expect(r.applies).toBe(true)
    expect(r.hedgeInstances).toBe(0)
    expect(r.severity).toBe('none')
  })
})

describe('analyzeCrossAccountHedging', () => {
  it('applies:false with severity none when NO sibling data was supplied', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 300 })],
      null,
    )
    expect(r.applies).toBe(false)
    expect(r.severity).toBe('none')
    expect(r.hedgeInstances).toBe(0)
  })

  it('applies:true with severity none when siblings exist but never overlap opposite', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 300 })],
      [sib({ symbol: 'NQ', side: 'SELL', openSec: 400, closeSec: 700 })],
    )
    expect(r.applies).toBe(true)
    expect(r.severity).toBe('none')
    expect(r.hedgeInstances).toBe(0)
  })

  it('counts successfully scanned flat siblings even though they emit no intervals', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 300 })],
      [],
      undefined,
      4,
    )
    expect(r.applies).toBe(true)
    expect(r.siblingPositionCount).toBe(0)
    expect(r.siblingAccountsScanned).toBe(4)
    expect(r.severity).toBe('none')
  })

  it('flags a brief opposite-side same-root overlap as ONE warn instance', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 30 })],
      [sib({ symbol: 'NQ', side: 'SELL', openSec: 10, closeSec: 120 })],
    )
    expect(r.hedgeInstances).toBe(1)
    expect(r.sustainedHedgeInstances).toBe(0)
    expect(r.severity).toBe('warn')
    expect(r.samples[0]?.kind).toBe('hedge')
  })

  it('ignores overlap below the 10s jitter floor', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 12 })],
      [sib({ symbol: 'NQ', side: 'SELL', openSec: 8, closeSec: 60 })],
    )
    expect(r.hedgeInstances).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('a single SUSTAINED overlap (≥60s) is a deny', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'ES', side: 'long', openSec: 0, closeSec: 600 })],
      [sib({ symbol: 'ES', side: 'short', openSec: 100, closeSec: 400 })],
    )
    expect(r.hedgeInstances).toBe(1)
    expect(r.sustainedHedgeInstances).toBe(1)
    expect(r.severity).toBe('deny')
  })

  it('detects micro↔full hedges (MES short on sibling vs ES long on eval)', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'ESU6', side: 'BUY', openSec: 0, closeSec: 200 })],
      [sib({ symbol: 'CM.MESU6', side: 'SELL', openSec: 50, closeSec: 180 })],
    )
    expect(r.hedgeInstances).toBe(1)
  })

  it('does NOT match unrelated roots (ES vs GC)', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'ES', side: 'long', openSec: 0, closeSec: 600 })],
      [sib({ symbol: 'GC', side: 'short', openSec: 0, closeSec: 600 })],
    )
    expect(r.hedgeInstances).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('same-direction mirroring is informational only — never drives severity', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 300 })],
      [sib({ symbol: 'NQ', side: 'BUY', openSec: 5, closeSec: 290 })],
    )
    expect(r.mirrorInstances).toBe(1)
    expect(r.hedgeInstances).toBe(0)
    expect(r.severity).toBe('none')
    expect(r.samples[0]?.kind).toBe('mirror')
  })

  it('2-4 brief instances escalate to deny', () => {
    const r = analyzeCrossAccountHedging(
      [
        pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 30 }),
        pos({ symbol: 'NQ', side: 'long', openSec: 1000, closeSec: 1030 }),
      ],
      [
        sib({ symbol: 'NQ', side: 'SELL', openSec: 0, closeSec: 25 }),
        sib({ symbol: 'NQ', side: 'SELL', openSec: 1005, closeSec: 1040 }),
      ],
    )
    expect(r.hedgeInstances).toBe(2)
    expect(r.severity).toBe('deny')
  })

  it('5+ instances terminate', () => {
    const positions: LogicalPosition[] = []
    const siblings: PositionInterval[] = []
    for (let i = 0; i < 5; i++) {
      const start = i * 500
      positions.push(pos({ symbol: 'NQ', side: 'long', openSec: start, closeSec: start + 30 }))
      siblings.push(sib({ symbol: 'NQ', side: 'SELL', openSec: start, closeSec: start + 30 }))
    }
    const r = analyzeCrossAccountHedging(positions, siblings)
    expect(r.hedgeInstances).toBe(5)
    expect(r.severity).toBe('terminate')
  })

  it('≥30min total hedged overlap terminates even as a single instance', () => {
    const r = analyzeCrossAccountHedging(
      [pos({ symbol: 'ES', side: 'long', openSec: 0, closeSec: 2400 })],
      [sib({ symbol: 'ES', side: 'short', openSec: 0, closeSec: 2400 })],
    )
    expect(r.hedgeInstances).toBe(1)
    expect(r.totalHedgedOverlapSeconds).toBeGreaterThanOrEqual(1800)
    expect(r.severity).toBe('terminate')
  })

  it('caps per-position overlap at its own hold time (scalps vs one long sibling swing)', () => {

    const positions = [
      pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 30 }),
      pos({ symbol: 'NQ', side: 'long', openSec: 600, closeSec: 630 }),
      pos({ symbol: 'NQ', side: 'long', openSec: 1200, closeSec: 1230 }),
    ]
    const r = analyzeCrossAccountHedging(positions, [
      sib({ symbol: 'NQ', side: 'SELL', openSec: 0, closeSec: 86400 }),
    ])
    expect(r.hedgeInstances).toBe(3)
    expect(r.totalHedgedOverlapSeconds).toBeLessThanOrEqual(90)
    expect(r.severity).toBe('deny')
  })

  it('uses evalIntervalsOverride instead of positions when provided', () => {

    const syntheticDayRow = pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 6 * 3600 })
    const override: PositionInterval[] = [{
      accountId: 'eval_acct',
      symbol: 'NQ',
      side: 'BUY',
      quantity: 1,
      openedAt: iso(0),
      closedAt: iso(60),
    }]
    const siblings = [sib({ symbol: 'NQ', side: 'SELL', openSec: 3600, closeSec: 7200 })]
    const withOverride = analyzeCrossAccountHedging([syntheticDayRow], siblings, override)
    const withoutOverride = analyzeCrossAccountHedging([syntheticDayRow], siblings)
    expect(withOverride.hedgeInstances).toBe(0)
    expect(withoutOverride.hedgeInstances).toBe(1)
  })

  it('ignores zero/NaN quantities defensively instead of manufacturing a hedge', () => {
    const invalidSibling = analyzeCrossAccountHedging(
      [pos({ symbol: 'NQ', side: 'long', openSec: 0, closeSec: 600 })],
      [{ ...sib({ symbol: 'NQ', side: 'SELL', openSec: 0, closeSec: 600 }), quantity: 0 }],
    )
    expect(invalidSibling.hedgeInstances).toBe(0)
    expect(invalidSibling.severity).toBe('none')

    const invalidEval = analyzeCrossAccountHedging(
      [],
      [sib({ symbol: 'NQ', side: 'SELL', openSec: 0, closeSec: 600 })],
      [{
        accountId: 'eval', symbol: 'NQ', side: 'BUY', quantity: Number.NaN,
        openedAt: iso(0), closedAt: iso(600),
      }],
    )
    expect(invalidEval.hedgeInstances).toBe(0)
    expect(invalidEval.severity).toBe('none')
  })
})

describe('cross_account_hedging in the conduct rollup', () => {

  const hedgedTrades = [
    { tradeId: 1, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(0), closedAt: iso(600) },
    { tradeId: 2, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(7200), closedAt: iso(7800) },
    { tradeId: 3, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(14400), closedAt: iso(15000) },
    { tradeId: 4, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(21600), closedAt: iso(22200) },
  ]
  const denySiblings = [sib({ symbol: 'NQ', side: 'SELL', openSec: 100, closeSec: 400 })]

  it('a hedging deny drives worst_severity → DENY verdict and a severe strike name', () => {
    const { flags } = analyzeConduct(hedgedTrades, 2000, {
      siblingIntervals: denySiblings,

      siblingAccountsScanned: 4,
    })
    expect(flags.cross_account_hedging.severity).toBe('deny')
    expect(flags.cross_account_hedging.siblingAccountsScanned).toBe(4)
    expect(flags.worst_severity).toBe('deny')
    expect(flags.severe_flag_names).toContain('cross_account_hedging')
    expect(flags.rationale.join(' ')).toMatch(/Cross-account hedging \(section 2\.7\)/)
    expect(flags.rationale.join(' ')).toMatch(/across 4 sibling account\(s\)/)
    const verdict = verdictFromConduct(true, flags, false)
    expect(verdict.verdict).toBe('DENY')
  })

  it('a lone brief hedge is a recorded warn (APPROVE + warning, ledger hook set)', () => {
    const briefTrades = [
      { tradeId: 1, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(0), closedAt: iso(30) },
      { tradeId: 2, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(7200), closedAt: iso(7800) },
      { tradeId: 3, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(14400), closedAt: iso(15000) },
      { tradeId: 4, symbol: 'NQ', side: 'BUY', quantity: 1, netPnl: 200, grossPnl: 200, openedAt: iso(21600), closedAt: iso(22200) },
    ]
    const briefSiblings = [sib({ symbol: 'NQ', side: 'SELL', openSec: 10, closeSec: 120 })]
    const { flags } = analyzeConduct(briefTrades, 2000, { siblingIntervals: briefSiblings })
    expect(flags.cross_account_hedging.severity).toBe('warn')
    expect(flags.warn_flag_names).toContain('cross_account_hedging')
    expect(flags.lone_warn_flag_type).toBe('cross_account_hedging')
    const verdict = verdictFromConduct(true, flags, false)
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.warnings.join(' ')).toMatch(/cross_account_hedging/)
  })

  it('no sibling data → applies:false and a clean rollup (backfill-cron safety)', () => {
    const { flags } = analyzeConduct(hedgedTrades, 2000, {})
    expect(flags.cross_account_hedging.applies).toBe(false)
    expect(flags.cross_account_hedging.severity).toBe('none')
    expect(flags.worst_severity).toBe('none')
  })

  it('NO powerup waives hedging — all six conduct waivers leave the deny intact', () => {
    const { flags } = analyzeConduct(hedgedTrades, 2000, { siblingIntervals: denySiblings })
    const allWaivers = {
      mae: { purchasedAt: iso(0) },
      bot: { purchasedAt: iso(0) },
      doubling: { purchasedAt: iso(0) },
      over_trading: { purchasedAt: iso(0) },
      scheduled_event: { purchasedAt: iso(0) },
      profit_concentration: { purchasedAt: iso(0) },
    }
    const after = applyPowerupExemptions({ powerups: allWaivers }, flags)
    expect(after.cross_account_hedging.severity).toBe('deny')
    expect(after.worst_severity).toBe('deny')
  })
})

describe('fillsToPositionIntervals', () => {
  const fill = (side: string, qty: number, sec: number, symbol = 'MNQ') => ({
    fillTime: iso(sec),
    symbol,
    side,
    quantity: qty,
  })

  it('pairs a simple open/close into one interval', () => {
    const ivs = fillsToPositionIntervals('acct1', [
      fill('BUY', 2, 0),
      fill('SELL', 2, 300),
    ], iso(9999))
    expect(ivs).toHaveLength(1)
    expect(ivs[0].side).toBe('BUY')
    expect(ivs[0].quantity).toBe(2)
    expect(ivs[0].openedAt).toBe(iso(0))
    expect(ivs[0].closedAt).toBe(iso(300))
  })

  it('tracks adds + partial closes as one interval with max-net quantity', () => {
    const ivs = fillsToPositionIntervals('acct1', [
      fill('BUY', 1, 0),
      fill('BUY', 2, 60),
      fill('SELL', 1, 120),
      fill('SELL', 2, 180),
    ], iso(9999))
    expect(ivs).toHaveLength(1)
    expect(ivs[0].quantity).toBe(3)
    expect(ivs[0].closedAt).toBe(iso(180))
  })

  it('splits a direct sign flip into two opposite intervals', () => {
    const ivs = fillsToPositionIntervals('acct1', [
      fill('BUY', 1, 0),
      fill('SELL', 3, 100),
      fill('BUY', 2, 200),
    ], iso(9999))
    expect(ivs).toHaveLength(2)
    expect(ivs[0].side).toBe('BUY')
    expect(ivs[0].closedAt).toBe(iso(100))
    expect(ivs[1].side).toBe('SELL')
    expect(ivs[1].openedAt).toBe(iso(100))
    expect(ivs[1].closedAt).toBe(iso(200))
  })

  it('closes a still-open position at the window end', () => {
    const ivs = fillsToPositionIntervals('acct1', [fill('SELL', 1, 0)], iso(500))
    expect(ivs).toHaveLength(1)
    expect(ivs[0].side).toBe('SELL')
    expect(ivs[0].closedAt).toBe(iso(500))
  })

  it('walks symbols independently', () => {
    const ivs = fillsToPositionIntervals('acct1', [
      fill('BUY', 1, 0, 'MNQ'),
      fill('BUY', 1, 10, 'MES'),
      fill('SELL', 1, 100, 'MNQ'),
      fill('SELL', 1, 110, 'MES'),
    ], iso(9999))
    expect(ivs).toHaveLength(2)
    const syms = ivs.map(i => i.symbol).sort()
    expect(syms).toEqual(['MES', 'MNQ'])
  })

  it('skips a CLOSING fill at net=0 (position opened before the window) instead of inverting it', () => {

    const ivs = fillsToPositionIntervals('acct1', [
      { ...fill('SELL', 2, 100), isClosing: true },
    ], iso(86400))
    expect(ivs).toHaveLength(0)
  })

  it('clamps a CLOSING fill that would cross zero to flat instead of flipping sign', () => {

    const ivs = fillsToPositionIntervals('acct1', [
      { ...fill('BUY', 1, 0), isClosing: false },
      { ...fill('SELL', 3, 100), isClosing: true },
    ], iso(86400))
    expect(ivs).toHaveLength(1)
    expect(ivs[0].side).toBe('BUY')
    expect(ivs[0].closedAt).toBe(iso(100))
  })

  it('still lets a NON-closing sign flip open the opposite interval (real reversal)', () => {
    const ivs = fillsToPositionIntervals('acct1', [
      { ...fill('BUY', 1, 0), isClosing: false },
      { ...fill('SELL', 3, 100), isClosing: false },
      { ...fill('BUY', 2, 200), isClosing: true },
    ], iso(86400))
    expect(ivs).toHaveLength(2)
    expect(ivs[1].side).toBe('SELL')
  })

  it('walkEndForFills closes a LIMIT-truncated stream at its last fill, not the window end', () => {
    const fills = Array.from({ length: FILL_WINDOW_READER_LIMIT }, (_, i) => fill('BUY', 1, i))
    expect(walkEndForFills(fills, iso(999999))).toBe(fills[fills.length - 1].fillTime)
    expect(walkEndForFills(fills.slice(0, 10), iso(999999))).toBe(iso(999999))
  })
})
