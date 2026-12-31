import { describe, it, expect } from 'vitest'
import {
  analyzeDoublingDown,
  analyzeBotLikeExecution,
  type LogicalPosition,
} from '@/lib/payout-conduct-checks'
import { isExpectedBarGap } from '@/lib/mae-reconstruction'
import { resolvePayoutRulesVerdict } from '@/lib/payout-rules-verdict'

let n = 0
function pos(over: Partial<LogicalPosition>): LogicalPosition {
  n++
  return {
    positionId: `p${n}`,
    symbol: 'NQ',
    side: 'BUY',
    quantity: 1,
    openedAt: null,
    closedAt: null,
    grossPnl: 0,
    netPnl: 0,
    mae: 0,
    mfe: 0,
    holdSeconds: 60,
    sourceTradeIds: [],
    ...over,
  } as LogicalPosition
}

const T = (hhmm: string) => `2026-06-16T${hhmm}:00.000Z`

describe('P0-1: probe trade no longer cloaks a martingale', () => {
  it('flags loser -> tiny winning probe -> 2x re-entry as a hard doubling', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ', quantity: 5, netPnl: -500, openedAt: T('14:00'), closedAt: T('14:05') }),
      pos({ symbol: 'NQ', quantity: 1, netPnl: 2, openedAt: T('14:08'), closedAt: T('14:09') }),
      pos({ symbol: 'NQ', quantity: 10, netPnl: -900, openedAt: T('14:12'), closedAt: T('14:30') }),
    ])
    expect(r.hardDoublings).toBeGreaterThanOrEqual(1)
  })

  it('still exempts a >1h gap from the LOSS (not from the probe)', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ', quantity: 5, netPnl: -500, openedAt: T('13:00'), closedAt: T('13:05') }),
      pos({ symbol: 'NQ', quantity: 1, netPnl: 2, openedAt: T('14:20'), closedAt: T('14:21') }),
      pos({ symbol: 'NQ', quantity: 10, netPnl: -900, openedAt: T('14:30'), closedAt: T('14:45') }),
    ])

    expect(r.hardDoublings).toBe(0)
  })
})

describe('P0-2: micro/full swap counts by notional; instrument switch stays exempt', () => {
  it('lose 1 NQ -> open 20 MNQ (2x notional) is a hard doubling', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ', quantity: 1, netPnl: -400, openedAt: T('14:00'), closedAt: T('14:05') }),
      pos({ symbol: 'MNQ', quantity: 20, netPnl: -100, openedAt: T('14:10'), closedAt: T('14:20') }),
    ])
    expect(r.hardDoublings).toBe(1)
  })

  it('lose 1 NQ -> open 2 MNQ (0.2x notional) is NOT a size-up', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'NQ', quantity: 1, netPnl: -400, openedAt: T('14:00'), closedAt: T('14:05') }),
      pos({ symbol: 'MNQ', quantity: 2, netPnl: 50, openedAt: T('14:10'), closedAt: T('14:20') }),
    ])
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
  })

  it('a genuine instrument switch (YM -> MNQ) remains exempt', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'YM', quantity: 1, netPnl: -400, openedAt: T('14:00'), closedAt: T('14:05') }),
      pos({ symbol: 'MNQ', quantity: 30, netPnl: -100, openedAt: T('14:10'), closedAt: T('14:20') }),
    ])
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
  })

  it('plain same-symbol 2x doubling still fires (regression)', () => {
    const r = analyzeDoublingDown([
      pos({ symbol: 'MNQ', quantity: 2, netPnl: -100, openedAt: T('14:00'), closedAt: T('14:05') }),
      pos({ symbol: 'MNQ', quantity: 4, netPnl: -50, openedAt: T('14:10'), closedAt: T('14:20') }),
    ])
    expect(r.hardDoublings).toBe(1)
  })
})

describe('P0-3: unknown hold duration never fabricates an instant win', () => {
  it('null holdSeconds does not count toward instantBigWins or rapidRoundTrips', () => {
    const winners = Array.from({ length: 5 }, () =>
      pos({ netPnl: 500, holdSeconds: null }))
    const r = analyzeBotLikeExecution(winners)
    expect(r.instantBigWins).toBe(0)
    expect(r.rapidRoundTrips).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('a genuine 1-second $500 win still counts (regression)', () => {
    const r = analyzeBotLikeExecution([
      pos({ netPnl: 500, holdSeconds: 1 }),
    ])
    expect(r.rapidRoundTrips).toBe(1)
  })
})

describe('P0-4: MAE gap may end ONLY at exactly 17:00:00.000 CT', () => {

  const CT_1600 = Date.parse('2026-06-16T21:00:00.000Z')
  const CT_1700 = Date.parse('2026-06-16T22:00:00.000Z')

  it('gap ending exactly at the reopen instant is expected', () => {
    expect(isExpectedBarGap(new Date(CT_1600).toISOString(), new Date(CT_1700).toISOString())).toBe(true)
  })

  it('gap ending at 17:00:30 CT is a DATA GAP (was excused before the fix)', () => {
    expect(isExpectedBarGap(new Date(CT_1600).toISOString(), new Date(CT_1700 + 30_000).toISOString())).toBe(false)
  })

  it('gap ending at 17:00:59.999 CT is a DATA GAP', () => {
    expect(isExpectedBarGap(new Date(CT_1600).toISOString(), new Date(CT_1700 + 59_999).toISOString())).toBe(false)
  })
})

describe('unprovable eligibility still never releases — now per-rule', () => {
  it('an unevaluable POSITIVE rule never releases, and names itself', () => {

    const r = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'min_trading_days', passed: true, verifiable: false }],
    })
    expect(r.verdict).not.toBe('APPROVE')
    expect(r.verdict).toBe('DENY')
    expect(r).toMatchObject({ failedRules: ['min_trading_days'] })
    expect(r.reason).toContain('minimum trading days')
  })

  it('an unevaluable NEGATIVE rule does NOT hold and does NOT deny', () => {
    const r = resolvePayoutRulesVerdict({
      outcomes: [
        { id: 'min_trading_days', passed: true, verifiable: true },
        { id: 'doubling_down', passed: false, verifiable: false },
      ],
    })
    expect(r.verdict).toBe('APPROVE')
    expect(r).toMatchObject({ notEvaluated: ['doubling_down'] })
  })

  it('an EVALUATED negative rule still denies (the breach half of the audit)', () => {
    const r = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'doubling_down', passed: false, verifiable: true }],
    })
    expect(r).toMatchObject({ verdict: 'DENY', failedRules: ['doubling_down'] })
  })
})
