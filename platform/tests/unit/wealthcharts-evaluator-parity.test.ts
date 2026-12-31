import { describe, expect, it } from 'vitest'

import type { WcFillRow } from '@/lib/db'
import {
  analyzeConduct,
  verdictFromConduct,
} from '@/lib/payout-conduct-checks'
import { resolvePayoutRulesVerdict } from '@/lib/payout-rules-verdict'
import type { PayoutRuleId } from '@/lib/payout-verdict-binding'

const CONDUCT_RULE_IDS: PayoutRuleId[] = [
  'mae_limit',
  'consistency',
  'profit_concentration',
  'doubling_down',
  'over_trading',
  'bot_like_execution',
  'scheduled_event_pre_positioning',
  'cross_account_hedge',
]
import {
  normalizeWealthchartsExactConductWithCoverage,
  wealthchartsFillsToTradeRows,
} from '@/lib/wealthcharts-trade-normalize'
import { scanWealthchartsProviderTradeIntervals } from '@/lib/wealthcharts-trade-history-scanner'

function fill(partial: Partial<WcFillRow>): WcFillRow {
  return {
    externalAccountId: 'rlwc-evaluator-test',
    fillTime: '2026-07-01T16:05:00.000Z',
    symbol: 'CM.ESU6',
    side: 'EnterLong',
    quantity: 1,
    price: 6_000,
    grossPnl: 0,
    netPnl: 0,
    commission: 0,
    isClosing: false,
    ...partial,
  }
}

describe('WealthCharts excursion coverage', () => {
  it('preserves the largest-magnitude MAE and MFE when every fill supplies them', () => {
    const trades = wealthchartsFillsToTradeRows([
      fill({ fillId: 'metric-open', mae: -25, mfe: 40 }),
      fill({
        fillId: 'metric-close',
        fillTime: '2026-07-01T16:06:00.000Z',
        side: 'ExitLong',
        price: 6_001,
        grossPnl: 50,
        netPnl: 50,
        isClosing: true,
        mae: -80,
        mfe: 120,
      }),
    ])

    expect(trades).toHaveLength(1)
    expect(trades[0].maxAdverseExcursion).toBe(-80)
    expect(trades[0].maxFavorableExcursion).toBe(120)

    const { positions, flags } = analyzeConduct(trades, 2_000, {
      style: 'track',
      generation: 3,
      accountCreatedAt: '2026-07-01T00:00:00.000Z',
      siblingIntervals: [],
    })
    expect(positions[0]).toMatchObject({
      mae: -80,
      maeAvailable: true,
      mfe: 120,
      mfeAvailable: true,
    })
    expect(flags.excessive_single_trade_risk).toMatchObject({
      dataComplete: true,
      positionsChecked: 1,
      positionsMissingMae: 0,
    })
    expect(flags.scheduled_event_pre_positioning).toMatchObject({
      dataComplete: true,
      positionsMissingMae: 0,
    })
  })

  it('keeps partial MAE/MFE null and marks MAE-dependent checks incomplete', () => {
    const trades = wealthchartsFillsToTradeRows([
      fill({ fillId: 'partial-open', mae: -25, mfe: 40 }),
      fill({
        fillId: 'partial-close',
        fillTime: '2026-07-01T16:06:00.000Z',
        side: 'ExitLong',
        price: 6_001,
        grossPnl: 50,
        netPnl: 50,
        isClosing: true,
        mae: null,
        mfe: null,
      }),
    ])

    expect(trades).toHaveLength(1)
    expect(trades[0].maxAdverseExcursion).toBeNull()
    expect(trades[0].maxFavorableExcursion).toBeNull()

    const { positions, flags } = analyzeConduct(trades, 2_000, {
      style: 'track',
      generation: 3,
      accountCreatedAt: '2026-07-01T00:00:00.000Z',
      siblingIntervals: [],
    })
    expect(positions[0]).toMatchObject({
      mae: 0,
      maeAvailable: false,
      mfe: 0,
      mfeAvailable: false,
    })
    expect(flags.excessive_single_trade_risk).toMatchObject({
      dataComplete: false,
      positionsChecked: 0,
      positionsMissingMae: 1,
      severity: 'none',
    })
    expect(flags.scheduled_event_pre_positioning).toMatchObject({
      dataComplete: false,
      positionsMissingMae: 1,
      instances: 0,
    })
  })

  it('tracks MAE and MFE completeness independently', () => {
    const trades = wealthchartsFillsToTradeRows([
      fill({ fillId: 'mixed-open', mae: -25, mfe: 40 }),
      fill({
        fillId: 'mixed-close',
        fillTime: '2026-07-01T16:06:00.000Z',
        side: 'ExitLong',
        price: 6_001,
        grossPnl: 50,
        netPnl: 50,
        isClosing: true,
        mae: -80,
        mfe: null,
      }),
    ])

    expect(trades[0]).toMatchObject({
      maxAdverseExcursion: -80,
      maxFavorableExcursion: null,
    })
    const { positions, flags } = analyzeConduct(trades, 2_000)
    expect(positions[0]).toMatchObject({ maeAvailable: true, mfeAvailable: false })
    expect(flags.excessive_single_trade_risk.dataComplete).toBe(true)
  })
})

describe('WealthCharts normalization -> shared conduct -> provider verdict', () => {
  it('runs every shared conduct category and preserves a clean, fully-covered APPROVE', () => {
    const fills: WcFillRow[] = []
    for (let i = 0; i < 3; i++) {
      const minute = 5 + (i * 10)
      fills.push(
        fill({
          fillId: `clean-open-${i}`,
          fillTime: `2026-07-01T16:${String(minute).padStart(2, '0')}:00.000Z`,
          price: 6_000 + i,
          mae: -20 - i,
          mfe: 80 + i,
        }),
        fill({
          fillId: `clean-close-${i}`,
          fillTime: `2026-07-01T16:${String(minute + 1).padStart(2, '0')}:00.000Z`,
          side: 'ExitLong',
          price: 6_001 + i,
          grossPnl: 100,
          netPnl: 100,
          isClosing: true,
          mae: -20 - i,
          mfe: 80 + i,
        }),
      )
    }

    const trades = wealthchartsFillsToTradeRows(fills)
    expect(trades).toHaveLength(3)

    const { flags } = analyzeConduct(trades, 2_000, {
      style: 'track',
      isFunded: false,
      generation: 3,
      accountCreatedAt: '2026-07-01T00:00:00.000Z',
      siblingIntervals: [],
    })
    expect(flags).toMatchObject({
      excessive_single_trade_risk: { severity: 'none', dataComplete: true },
      consistency: { severity: 'none' },
      doubling_down: { severity: 'none' },
      scheduled_event_pre_positioning: { severity: 'none', dataComplete: true },
      over_trading: { severity: 'none' },
      profit_concentration: { severity: 'none' },
      bot_like_execution: { severity: 'none' },
      cross_account_hedging: { applies: true, severity: 'none' },
      worst_severity: 'none',
    })

    expect(verdictFromConduct(true, flags, false)).toMatchObject({
      verdict: 'APPROVE',
      reasonCode: 'approve_clean',
    })

    expect(resolvePayoutRulesVerdict({
      outcomes: CONDUCT_RULE_IDS.map(id => ({ id, passed: true, verifiable: true })),
    })).toMatchObject({ verdict: 'APPROVE', failedRules: [], notEvaluated: [] })
  })

  it('keeps concurrent same-contract provider UUID wins separate and avoids a synthetic concentration DENY', () => {
    const exactFill = (
      providerTradeId: string,
      movementType: 'EnterLong' | 'ExitLong',
      fillTime: string,
      netPnl: number,
      price: number,
    ): WcFillRow => fill({
      fillId: `${providerTradeId}-${movementType}`,
      redisMessageId: `${Date.parse(fillTime)}-${providerTradeId.charCodeAt(providerTradeId.length - 1)}`,
      providerTradeId,
      movementType,
      movementQuantity: 1,
      executionTimeVerified: true,
      fillTime,
      side: movementType,
      quantity: 1,
      price,
      grossPnl: netPnl,
      netPnl,
      commission: 0,
      isClosing: movementType === 'ExitLong',
      mae: -10,
      mfe: 50,
    })
    const fills = [

      exactFill('uuid-a', 'EnterLong', '2026-07-01T16:05:00.000Z', 0, 6_000),
      exactFill('uuid-b', 'EnterLong', '2026-07-01T16:05:10.000Z', 0, 6_001),
      exactFill('uuid-a', 'ExitLong', '2026-07-01T16:06:00.000Z', 500, 6_010),
      exactFill('uuid-b', 'ExitLong', '2026-07-01T16:06:00.000Z', 500, 6_010),
      exactFill('uuid-c', 'EnterLong', '2026-07-01T16:10:00.000Z', 0, 6_005),
      exactFill('uuid-c', 'ExitLong', '2026-07-01T16:11:00.000Z', 300, 6_011),
    ]
    const lifecycleScan = scanWealthchartsProviderTradeIntervals('acct-wc', fills)
    expect(lifecycleScan.complete).toBe(true)

    const normalization = normalizeWealthchartsExactConductWithCoverage({
      fills,
      lifecycleScan,
      cycleStartIso: '2026-07-01T16:00:00.000Z',
      cycleEndIso: '2026-07-01T17:00:00.000Z',
    })
    expect(normalization.coverage.complete).toBe(true)
    expect(normalization.trades).toHaveLength(3)
    expect(normalization.trades.map(trade => trade.providerPositionId).sort()).toEqual([
      'uuid-a',
      'uuid-b',
      'uuid-c',
    ])
    expect(normalization.trades.map(trade => trade.netPnl).sort((a, b) => Number(b) - Number(a))).toEqual([
      500,
      500,
      300,
    ])

    const { positions, flags } = analyzeConduct(normalization.trades, 2_000, {
      style: 'track',
      isFunded: false,
      generation: 3,
      accountCreatedAt: '2026-07-01T00:00:00.000Z',
      siblingIntervals: [],
    })

    expect(positions).toHaveLength(3)
    expect(flags.profit_concentration).toEqual({
      top1Pct: 38.5,
      top2Pct: 76.9,
      severity: 'none',
    })
    expect(verdictFromConduct(true, flags, false).verdict).not.toBe('DENY')
  })
})
