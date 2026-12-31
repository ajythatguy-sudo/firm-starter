import { describe, expect, it } from 'vitest'

import {
  buildDeepchartsEvaluationCoverage,
  coverageBlockingComplete,
  deepchartsMaeCoverage,
} from '@/lib/payout-provider-eval-policy'

const base = {
  mappingMissing: 3,
  mappingComplete: false,
  groupApplied: 0,
  reconstructionApplied: 0,
  issuesAreMaeOnly: true,
  riskPositionsMissingMae: 0,
  scheduledPositionsMissingMae: 0,
  riskDataComplete: true as boolean | undefined,
  scheduledDataComplete: true as boolean | undefined,
}

describe('reconstruction RELEASES, not just denies', () => {
  it('clears the pin when reconstruction resolved every missing position', () => {

    const cov = deepchartsMaeCoverage({ ...base, reconstructionApplied: 3 })
    expect(cov.residual).toBe(0)
    expect(cov.dataComplete).toBe(true)
  })

  it('counts BOTH passes together, not one or the other', () => {

    const cov = deepchartsMaeCoverage({ ...base, groupApplied: 1, reconstructionApplied: 2 })
    expect(cov.resolvedApplied).toBe(3)
    expect(cov.residual).toBe(0)
    expect(cov.dataComplete).toBe(true)
  })

  it('a proven BREACH is resolved coverage too', () => {

    const cov = deepchartsMaeCoverage({ ...base, mappingMissing: 1, reconstructionApplied: 1 })
    expect(cov.dataComplete).toBe(true)
  })

  it('releases the blocking token end to end, so the payout can actually clear', () => {

    const cov = deepchartsMaeCoverage({ ...base, reconstructionApplied: 3 })
    const coverage = buildDeepchartsEvaluationCoverage({
      externalAccountIdPresent: true,
      cycleAnchorPresent: true,
      dayCountDataComplete: true,
      openPositionDataComplete: true,
  profitShareVerifiable: true,
      tradeHistoryStartBoundaryVerified: true,
      tradeHistoryFetchSucceeded: true,
      tradeHistoryTruncated: false,
      tradeRecordCount: 12,
      invalidTradeTimestampCount: 0,
      inexactTradeTimestampCount: 0,
      invalidTradeRecordCount: 0,
      invalidTradeSymbolCount: 0,
      invalidTradeSideCount: 0,
      invalidTradeQuantityCount: 0,
      invalidTradePriceCount: 0,
      invalidTradePnlCount: 0,
      maeDataComplete: cov.dataComplete,
      positionsMissingMae: cov.positionsMissingMae,
      crossAccountHedgingComplete: true,
    })
    expect(coverage.missing.filter(t => t.startsWith('mae_unavailable_for_'))).toEqual([])
    expect(coverageBlockingComplete(coverage.missing)).toBe(true)
  })
})

describe('it still PINS everything that is genuinely unproven', () => {
  it('keeps the pin when reconstruction resolved only some', () => {
    const cov = deepchartsMaeCoverage({ ...base, reconstructionApplied: 2 })
    expect(cov.residual).toBe(1)
    expect(cov.dataComplete).toBe(false)
  })

  it('keeps the pin when NOTHING resolved it', () => {

    const cov = deepchartsMaeCoverage({ ...base, mappingMissing: 0 })
    expect(cov.dataComplete).toBe(false)
  })

  it('keeps the pin on a STRUCTURAL mapping issue even at zero residual', () => {

    const cov = deepchartsMaeCoverage({
      ...base, reconstructionApplied: 3, issuesAreMaeOnly: false,
    })
    expect(cov.residual).toBe(0)
    expect(cov.dataComplete).toBe(false)
  })

  it('an analyzer that still reports missing MAE overrides a closed mapping gap', () => {

    const cov = deepchartsMaeCoverage({
      ...base, reconstructionApplied: 3, riskPositionsMissingMae: 2,
    })
    expect(cov.positionsMissingMae).toBe(2)
  })

  it('an analyzer with INCOMPLETE data blocks regardless of the counts', () => {
    const cov = deepchartsMaeCoverage({
      ...base, reconstructionApplied: 3, riskDataComplete: false,
    })
    expect(cov.dataComplete).toBe(false)
  })

  it('undefined analyzer data is not treated as incomplete', () => {

    const cov = deepchartsMaeCoverage({
      ...base, reconstructionApplied: 3, riskDataComplete: undefined,
      scheduledDataComplete: undefined,
    })
    expect(cov.dataComplete).toBe(true)
  })

  it('cannot be driven negative by an over-count', () => {

    const cov = deepchartsMaeCoverage({ ...base, reconstructionApplied: 99 })
    expect(cov.residual).toBe(0)
    expect(cov.positionsMissingMae).toBe(0)
  })
})

describe('the route wires the real thing', () => {
  it('uses deepchartsMaeCoverage and does NOT re-derive the residual inline', async () => {

    const { readFileSync } = await import('fs')
    const src = readFileSync(
      new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url),
      'utf8')
    expect(src).toContain('deepchartsMaeCoverage({')
    expect(src).toContain('reconstructionApplied: deepchartsReconstructionApplied')

    expect(src).not.toContain('deepchartsMappingMissing - deepchartsGroupMaeApplied')
  })

  it('reconstruction increments the counter on BOTH the breach and clean branches', async () => {
    const { readFileSync } = await import('fs')
    const src = readFileSync(
      new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url),
      'utf8')
    const block = src.slice(
      src.indexOf('if (deepchartsMaeReconstructionMode === \'enforcing\')'),
      src.indexOf('const refreshedRisk'))

    expect(block.match(/deepchartsReconstructionApplied\+\+/g)?.length).toBe(2)
  })
})
