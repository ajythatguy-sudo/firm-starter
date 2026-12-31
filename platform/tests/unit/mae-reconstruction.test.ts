import { describe, expect, it } from 'vitest'

import {
  contractSpecFor,
  parseContractSymbol,
  FUTURES_CONTRACT_SPECS,
} from '@/lib/futures-contract-specs'
import {
  isExpectedBarGap,
  reconstructPositionMae,
  summarizeCycleMaeReconstruction,
  type ReconstructablePosition,
  type ReconstructionBar,
} from '@/lib/mae-reconstruction'
import { WC_PRODUCT_CODES } from '@/lib/wealthcharts'

const T0 = Date.parse('2026-07-15T12:00:00.000Z')
const at = (offsetSeconds: number) => new Date(T0 + offsetSeconds * 1000).toISOString()

const minuteBar = (startOffsetSeconds: number, low: number, high: number): ReconstructionBar => ({
  timeIso: at(startOffsetSeconds),
  open: (low + high) / 2,
  high,
  low,
  close: (low + high) / 2,
})

const simpleLong: ReconstructablePosition = {
  positionId: 'pos-1',
  symbol: 'CM.MESU6',
  side: 'LONG',
  entries: [{ timeIso: at(0), price: 5000, quantity: 1 }],
  exits: [{ timeIso: at(300), price: 5001, quantity: 1 }],
  realizedGrossPnl: 5,
}

const fullCoverage = (low: number): ReconstructionBar[] =>
  [0, 60, 120, 180, 240].map(s => minuteBar(s, low, 5002))

describe('futures contract specs', () => {
  it('parses all three live symbol formats and keeps micros distinct', () => {
    expect(parseContractSymbol('CM.MESU6')).toMatchObject({ root: 'MES', monthCode: 'U', yearDigits: '6' })
    expect(parseContractSymbol('ESZ25')).toMatchObject({ root: 'ES', monthCode: 'Z', yearDigits: '25' })
    expect(parseContractSymbol('MNQ')).toMatchObject({ root: 'MNQ', monthCode: null })

    expect(parseContractSymbol('M2KU6')?.root).toBe('M2K')
    expect(parseContractSymbol('6EU6')?.root).toBe('6E')
    expect(parseContractSymbol('10YU6')?.root).toBe('10Y')

    expect(contractSpecFor('MESU6')?.pointValueUsd).toBe(5)
    expect(contractSpecFor('ESU6')?.pointValueUsd).toBe(50)
    expect(contractSpecFor('MNQZ5')?.pointValueUsd).toBe(2)
    expect(contractSpecFor('NQZ5')?.pointValueUsd).toBe(20)
  })

  it('fails closed on unknown roots', () => {
    expect(contractSpecFor('SILZ5')).toBeNull()
    expect(contractSpecFor('')).toBeNull()
    expect(contractSpecFor(null)).toBeNull()
  })

  it('covers every product WealthCharts can trade', () => {
    for (const root of WC_PRODUCT_CODES) {
      expect(contractSpecFor(root), root).not.toBeNull()
    }

    for (const spec of FUTURES_CONTRACT_SPECS) {
      expect(spec.pointValueUsd, spec.root).toBeGreaterThan(0)
    }
  })
})

describe('reconciliation gate', () => {
  it('rejects a position whose ledger P&L does not match price × multiplier (unit_mismatch)', () => {
    const wrongUnits = {
      ...simpleLong,

      entries: [{ timeIso: at(0), price: 500.0, quantity: 1 }],
      exits: [{ timeIso: at(300), price: 500.1, quantity: 1 }],
    }
    const result = reconstructPositionMae({
      position: wrongUnits, bars: fullCoverage(499), barResolutionSeconds: 60, denyLineUsd: 600,
    })
    expect(result.status).toBe('unresolved')
    expect(result.reason).toBe('unit_mismatch')
  })

  it('rejects a position with no ledger ground truth', () => {
    const result = reconstructPositionMae({
      position: { ...simpleLong, realizedGrossPnl: null },
      bars: fullCoverage(4980), barResolutionSeconds: 60, denyLineUsd: 600,
    })
    expect(result.reason).toBe('realized_pnl_unavailable')
  })

  it('rejects unmapped symbols and unbalanced legs', () => {
    expect(reconstructPositionMae({
      position: { ...simpleLong, symbol: 'SILZ5' },
      bars: [], barResolutionSeconds: 60, denyLineUsd: 600,
    }).reason).toBe('unmapped_symbol')
    expect(reconstructPositionMae({
      position: { ...simpleLong, exits: [{ timeIso: at(300), price: 5001, quantity: 2 }] },
      bars: [], barResolutionSeconds: 60, denyLineUsd: 600,
    }).reason).toBe('incomplete_legs')
  })
})

describe('two-sided MAE bounds', () => {
  it('proves clean when complete contained bars keep the worst mark under the line', () => {

    const result = reconstructPositionMae({
      position: simpleLong, bars: fullCoverage(4980), barResolutionSeconds: 60, denyLineUsd: 150,
    })
    expect(result.status).toBe('clean_proven')
    expect(result.maeLowerBoundUsd).toBe(100)
    expect(result.maeUpperBoundUsd).toBe(100)
  })

  it('proves breach from the lower bound even with missing bars', () => {

    const bars = fullCoverage(4980).filter((_, i) => i !== 2 && i !== 3)
    const result = reconstructPositionMae({

      position: simpleLong, bars, barResolutionSeconds: 60, denyLineUsd: 70,
    })
    expect(result.status).toBe('breach_proven')
    expect(result.maeLowerBoundUsd).toBe(100)
    expect(result.maeUpperBoundUsd).toBeNull()
  })

  it('cannot prove clean across an unexplained bar gap (bars_incomplete)', () => {
    const bars = fullCoverage(4990).filter((_, i) => i !== 2 && i !== 3)
    const result = reconstructPositionMae({
      position: simpleLong, bars, barResolutionSeconds: 60, denyLineUsd: 150,
    })
    expect(result.status).toBe('unresolved')
    expect(result.reason).toBe('bars_incomplete')
    expect(result.maeUpperBoundUsd).toBeNull()
  })

  it('keeps a boundary-bar extreme out of the lower bound (indeterminate stays honest)', () => {

    const midBarEntry: ReconstructablePosition = {
      ...simpleLong,
      entries: [{ timeIso: at(30), price: 5000, quantity: 1 }],
    }
    const bars = [
      minuteBar(0, 4900, 5002),
      minuteBar(60, 4995, 5002),
      minuteBar(120, 4995, 5002),
      minuteBar(180, 4995, 5002),
      minuteBar(240, 4995, 5002),
    ]
    const result = reconstructPositionMae({
      position: midBarEntry, bars, barResolutionSeconds: 60, denyLineUsd: 300,
    })

    expect(result.maeLowerBoundUsd).toBe(25)
    expect(result.maeUpperBoundUsd).toBe(500)
    expect(result.status).toBe('unresolved')
    expect(result.reason).toBe('indeterminate_between_bounds')
  })

  it('handles shorts with the sign flipped', () => {
    const short: ReconstructablePosition = {
      positionId: 'pos-s',
      symbol: 'MNQZ6',
      side: 'SHORT',
      entries: [{ timeIso: at(0), price: 18000, quantity: 2 }],
      exits: [{ timeIso: at(300), price: 17990, quantity: 2 }],
      realizedGrossPnl: 40,
    }
    const bars = [0, 60, 120, 180, 240].map(s => ({
      timeIso: at(s), open: 18000, high: 18030, low: 17980, close: 18000,
    }))

    const result = reconstructPositionMae({

      position: short, bars, barResolutionSeconds: 60, denyLineUsd: 85,
    })
    expect(result.status).toBe('breach_proven')
    expect(result.maeLowerBoundUsd).toBe(120)
  })

  it('uses average-cost basis across scale-ins', () => {
    const scaleIn: ReconstructablePosition = {
      positionId: 'pos-scale',
      symbol: 'CM.MESU6',
      side: 'LONG',
      entries: [
        { timeIso: at(0), price: 5000, quantity: 1 },
        { timeIso: at(120), price: 5010, quantity: 1 },
      ],
      exits: [{ timeIso: at(240), price: 5006, quantity: 2 }],
      realizedGrossPnl: 10,
    }

    const bars = [minuteBar(180, 4990, 5012)]
    const result = reconstructPositionMae({
      position: scaleIn, bars, barResolutionSeconds: 60, denyLineUsd: 100,
    })
    expect(result.status).toBe('breach_proven')
    expect(result.maeLowerBoundUsd).toBe(150)
  })
})

describe('expected market breaks', () => {
  it('allows the daily maintenance hour and the weekend, nothing else', () => {
    expect(isExpectedBarGap('2026-07-15T21:00:00.000Z', '2026-07-15T22:00:00.000Z')).toBe(true)

    expect(isExpectedBarGap('2026-07-17T21:00:00.000Z', '2026-07-19T22:00:00.000Z')).toBe(true)

    expect(isExpectedBarGap('2026-07-17T21:00:00.000Z', '2026-07-19T22:01:00.000Z')).toBe(false)

    expect(isExpectedBarGap('2026-07-15T14:00:00.000Z', '2026-07-15T15:00:00.000Z')).toBe(false)

    expect(isExpectedBarGap('2026-07-15T21:00:00.000Z', '2026-07-16T04:00:00.000Z')).toBe(false)
  })
})

describe('cycle rollup', () => {
  it('is complete only when every position resolved to a proof', () => {

    const clean = reconstructPositionMae({
      position: simpleLong, bars: fullCoverage(4980), barResolutionSeconds: 60, denyLineUsd: 145,
    })
    const breach = reconstructPositionMae({
      position: { ...simpleLong, positionId: 'pos-2' },
      bars: fullCoverage(4960), barResolutionSeconds: 60, denyLineUsd: 145,
    })
    const unresolved = reconstructPositionMae({
      position: { ...simpleLong, positionId: 'pos-3', symbol: 'SILZ5' },
      bars: [], barResolutionSeconds: 60, denyLineUsd: 150,
    })

    const summary = summarizeCycleMaeReconstruction([clean, breach, unresolved])
    expect(summary.breachedPositionIds).toEqual(['pos-2'])
    expect(summary.cleanCount).toBe(1)
    expect(summary.unresolvedCount).toBe(1)
    expect(summary.complete).toBe(false)

    const allResolved = summarizeCycleMaeReconstruction([clean, breach])
    expect(allResolved.complete).toBe(true)
  })
})
