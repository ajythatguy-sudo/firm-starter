import { describe, it, expect } from 'vitest'
import { resolveWealthchartsEvidenceWindow } from '@/lib/wealthcharts-evidence-window'
import { sessionDateOf } from '@/lib/cme-sessions'
import {
  analyzeOverTrading,
  analyzeProfitConcentration,
  futuresRootOf,
  type LogicalPosition,
} from '@/lib/payout-conduct-checks'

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

const DAY = (d: number, hhmm = '15:00') => `2026-06-${String(15 + d).padStart(2, '0')}T${hhmm}:00.000Z`

const REQ_ISO = '2026-07-20T18:00:00.000Z'
const REQ_MS = Date.parse(REQ_ISO)
const cur = (msOffset: number) => `${REQ_MS + msOffset}-0`

describe('W2-3: frozen window shape defines first-cycle', () => {
  const frozenFirstCycle = {
    endInclusive: cur(-1000),
    startExclusive: '',
    startProof: { cursor: cur(-100_000), observedAt: new Date(REQ_MS - 100_000).toISOString(), source: 'provider_account_added_event' },
    ingestPrefixVerified: true,
    startVerified: true,
    riskResetVerified: false,
    retainedFirstCursorAtFreeze: cur(-200_000),
  }

  it('verifies a frozen first-cycle window even when the live heuristic says NOT first cycle', () => {
    const r = resolveWealthchartsEvidenceWindow({
      frozenWindow: frozenFirstCycle,
      requestCreatedAt: REQ_ISO,
      firstCycle: false,
      currentVerifiedPrefix: null,
    })
    expect(r.source).toBe('frozen_verified')
    expect(r.startVerified).toBe(true)

    expect(r.riskResetVerified).toBe(true)
  })
})

describe('W2-1: continuity floor prefers the chained watermark', () => {
  it('freeze-time continuityFloorCursorAtFreeze beats the raw retention floor', () => {
    const r = resolveWealthchartsEvidenceWindow({
      frozenWindow: {
        endInclusive: cur(-1000),
        startExclusive: '',
        startProof: { cursor: cur(-500_000), observedAt: new Date(REQ_MS - 500_000).toISOString(), source: 'provider_account_added_event' },
        ingestPrefixVerified: true,
        startVerified: true,

        retainedFirstCursorAtFreeze: cur(-100_000),

        continuityFloorCursorAtFreeze: cur(-900_000),
      },
      requestCreatedAt: REQ_ISO,
      firstCycle: true,
      currentVerifiedPrefix: null,
    })
    expect(r.source).toBe('frozen_verified')
  })
})

describe('W2-4: frozen window rescued by TODAY\'s watermark', () => {
  const frozen = {
    endInclusive: cur(-1000),
    startExclusive: '',
    startProof: { cursor: cur(-500_000), observedAt: new Date(REQ_MS - 500_000).toISOString(), source: 'provider_account_added_event' },
    ingestPrefixVerified: true,
    startVerified: true,

    retainedFirstCursorAtFreeze: cur(-100_000),
  }

  it('rescues when live watermark ≤ cycle start AND live prefix ≥ frozen end', () => {
    const r = resolveWealthchartsEvidenceWindow({
      frozenWindow: frozen,
      requestCreatedAt: REQ_ISO,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: cur(60_000),
        continuousSinceCursor: cur(-600_000),
      },
    })
    expect(r.source).toBe('frozen_verified')
    expect(r.startVerified).toBe(true)
  })

  it('does NOT rescue when the watermark starts after the cycle start', () => {
    const r = resolveWealthchartsEvidenceWindow({
      frozenWindow: frozen,
      requestCreatedAt: REQ_ISO,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: cur(60_000),
        continuousSinceCursor: cur(-200_000),
      },
    })
    expect(r.source).not.toBe('frozen_verified')
    expect(r.startVerified).toBe(false)
    expect(r.failureReason).toBeTruthy()
  })

  it('does NOT rescue when the live prefix has not reached the frozen end', () => {
    const r = resolveWealthchartsEvidenceWindow({
      frozenWindow: frozen,
      requestCreatedAt: REQ_ISO,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: cur(-5_000),
        continuousSinceCursor: cur(-600_000),
      },
    })
    expect(r.source).not.toBe('frozen_verified')
  })
})

describe('W3-4: no phantom Saturday sessions', () => {
  it('Friday 20:00 CT close attributes to MONDAY, not Saturday', () => {

    const r = sessionDateOf(Date.parse('2026-06-20T01:00:00.000Z'))
    expect(r.sessionDate).toBe('2026-06-22')
  })

  it('Friday 10:00 CT close still attributes to Friday (regression)', () => {
    const r = sessionDateOf(Date.parse('2026-06-19T15:00:00.000Z'))
    expect(r.sessionDate).toBe('2026-06-19')
  })

  it('Sunday 18:00 CT open attributes to Monday (regression)', () => {
    const r = sessionDateOf(Date.parse('2026-06-21T23:00:00.000Z'))
    expect(r.sessionDate).toBe('2026-06-22')
  })
})

describe('W3-5: over-trading uses a leave-one-out baseline', () => {
  it('a 125-trade blowup day on a 2-day cycle now flags (was mathematically unflaggable)', () => {
    const positions: LogicalPosition[] = []
    for (let i = 0; i < 3; i++) positions.push(pos({ openedAt: DAY(0), closedAt: DAY(0, '15:05'), netPnl: 50 }))
    for (let i = 0; i < 125; i++) positions.push(pos({ openedAt: DAY(1), closedAt: DAY(1, '15:05'), netPnl: -10 }))
    const r = analyzeOverTrading(positions)
    expect(r.severity).not.toBe('none')
  })

  it('a single-day cycle has no baseline and stays unflagged by volume', () => {
    const positions: LogicalPosition[] = []
    for (let i = 0; i < 80; i++) positions.push(pos({ openedAt: DAY(0), closedAt: DAY(0, '15:05'), netPnl: 10 }))
    const r = analyzeOverTrading(positions)
    expect(r.severity).toBe('none')
  })

  it('uniform trading across days stays clean (regression)', () => {
    const positions: LogicalPosition[] = []
    for (let d = 0; d < 4; d++) for (let i = 0; i < 10; i++) {
      positions.push(pos({ openedAt: DAY(d), closedAt: DAY(d, '15:05'), netPnl: 20 }))
    }
    expect(analyzeOverTrading(positions).severity).toBe('none')
  })
})

describe('W3-6: profit concentration requires ≥3 winners to deny', () => {
  it('one winner + small losers is NOT a lone-flag DENY (100% by construction)', () => {
    const r = analyzeProfitConcentration([
      pos({ netPnl: 800 }),
      pos({ netPnl: -50 }),
      pos({ netPnl: -30 }),
      pos({ netPnl: -20 }),
    ])
    expect(r.top1Pct).toBe(100)
    expect(r.severity).toBe('none')
  })

  it('two winners (top2 ≡ 100%) is also NOT a DENY', () => {
    const r = analyzeProfitConcentration([
      pos({ netPnl: 500 }),
      pos({ netPnl: 400 }),
      pos({ netPnl: -100 }),
    ])
    expect(r.severity).toBe('none')
  })

  it('a genuine 3+ winner concentration still denies (regression)', () => {
    const r = analyzeProfitConcentration([
      pos({ netPnl: 9000 }),
      pos({ netPnl: 100 }),
      pos({ netPnl: 100 }),
      pos({ netPnl: -50 }),
    ])
    expect(r.severity).toBe('deny')
  })
})

describe('W3-7: micro roots collapse onto full-size siblings', () => {
  it('maps every audited micro pair', () => {
    expect(futuresRootOf('MNQ')).toBe('NQ')
    expect(futuresRootOf('MES')).toBe('ES')
    expect(futuresRootOf('M2KU6')).toBe('RTY')
    expect(futuresRootOf('CM.MESU6')).toBe('ES')
  })
})
