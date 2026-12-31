import { describe, expect, it } from 'vitest'
import {
  CME_FUTURES_POINT_VALUES,
  parseCmeFuturesContract,
  scanWealthchartsTradeHistoryMae,
  type WealthchartsMaeFill,
} from '../../src/lib/wealthcharts-mae-scanner'
import { WC_PRODUCT_CODES } from '../../src/lib/wealthcharts'

const ACCOUNT = 'rlwc-mae-test'
const T0 = '2026-07-20T14:00:00.000Z'
const T1 = '2026-07-20T14:01:00.000Z'
const T2 = '2026-07-20T14:02:00.000Z'
const T3 = '2026-07-20T14:03:00.000Z'

function fill(partial: Partial<WealthchartsMaeFill>): WealthchartsMaeFill {
  return {
    externalAccountId: ACCOUNT,
    providerTradeId: 'trade-0',
    redisMessageId: '1753020000000-0',
    fillId: 'fill-0',
    fillTime: T0,
    executionTimeVerified: true,
    symbol: 'CM.MNQU6',
    side: 'EnterLong',
    quantity: 1,
    price: 100,
    isClosing: false,
    mae: null,
    ...partial,
  }
}

function scan(fills: WealthchartsMaeFill[], thresholdDollars = 100) {
  return scanWealthchartsTradeHistoryMae({
    accountId: ACCOUNT,
    fills,
    thresholdDollars,
  })
}

describe('parseCmeFuturesContract', () => {
  it('parses exchange prefixes, dated contracts, digit-bearing roots, and bare roots exactly', () => {
    expect(parseCmeFuturesContract('CM.MESU6')).toEqual({
      contract: 'MESU6',
      root: 'MES',
      pointValueDollars: 5,
      monthCode: 'U',
      yearCode: '6',
    })
    expect(parseCmeFuturesContract('cme:/MNQZ26')).toMatchObject({
      contract: 'MNQZ26',
      root: 'MNQ',
      pointValueDollars: 2,
    })
    expect(parseCmeFuturesContract('M2KZ2026')).toMatchObject({
      contract: 'M2KZ2026',
      root: 'M2K',
      pointValueDollars: 5,
    })
    expect(parseCmeFuturesContract('6E')).toMatchObject({
      contract: '6E',
      root: '6E',
      pointValueDollars: 125_000,
    })
    expect(parseCmeFuturesContract('SILZ26')).toMatchObject({ root: 'SIL', pointValueDollars: 1_000 })
    expect(parseCmeFuturesContract('MHGZ26')).toMatchObject({ root: 'MHG', pointValueDollars: 2_500 })
    expect(parseCmeFuturesContract('TNZ26')).toMatchObject({ root: 'TN', pointValueDollars: 1_000 })
  })

  it('does not guess multipliers for unsupported or malformed symbols', () => {
    expect(parseCmeFuturesContract('CM.UNKNOWNU6')).toBeNull()
    expect(parseCmeFuturesContract('MES-Q3')).toBeNull()
    expect(parseCmeFuturesContract('')).toBeNull()
  })

  it('has an explicit point value for every WealthCharts-enabled product', () => {
    const missing = WC_PRODUCT_CODES.filter(code => !Object.prototype.hasOwnProperty.call(
      CME_FUTURES_POINT_VALUES,
      code,
    ))
    expect(missing).toEqual([])
    expect(CME_FUTURES_POINT_VALUES).toMatchObject({
      '10Y': 1_000,
      LE: 400,
      HE: 400,
      GF: 500,
      ZC: 50,
      ZL: 600,
      ZM: 100,
      ZS: 50,
      ZW: 50,
    })
  })
})

describe('scanWealthchartsTradeHistoryMae — own-execution lower bounds', () => {
  it('proves a long-position threshold breach from its own closing execution', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'open', price: 5_000 }),
      fill({
        redisMessageId: '2-0',
        fillId: 'close',
        fillTime: T1,
        side: 'ExitLong',
        price: 4_940,
        isClosing: true,
      }),
    ])

    expect(result.conclusion).toBe('threshold_breached')
    expect(result.conclusiveThresholdBreach).toBe(true)
    expect(result.canConcludeClean).toBe(false)
    expect(result.complete).toBe(false)
    expect(result.maxLowerBoundDollars).toBe(120)
    expect(result.positions[0]).toMatchObject({
      contract: 'MNQU6',
      root: 'MNQ',
      source: 'observed_execution_loss_lower_bound',
      observedExecutionCount: 1,
      observedExecutionLossLowerBoundDollars: 120,
      lowerBoundDollars: 120,
      complete: false,
      isLowerBound: true,
      thresholdBreached: true,
    })
  })

  it('never turns a below-threshold execution lower bound into a clean pass', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'open', symbol: 'MESU6', price: 5_000 }),
      fill({
        redisMessageId: '2-0',
        fillId: 'close',
        fillTime: T1,
        symbol: 'CM.MESU6',
        side: 'ExitLong',
        price: 4_990,
        isClosing: true,
      }),
    ])

    expect(result.maxLowerBoundDollars).toBe(50)
    expect(result.conclusion).toBe('unknown')
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.canConcludeClean).toBe(false)
  })

  it('replays scaling and partial closes as one continuous exact-contract position', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'open-1', price: 100 }),
      fill({
        redisMessageId: '2-0',
        fillId: 'scale',
        fillTime: T1,
        side: 'EnterLong',
        price: 98,
        isClosing: false,
      }),
      fill({
        redisMessageId: '3-0',
        fillId: 'partial',
        fillTime: T2,
        side: 'ExitLong',
        price: 90,
        isClosing: true,
      }),
      fill({
        redisMessageId: '4-0',
        fillId: 'flat',
        fillTime: T3,
        side: 'ExitLong',
        price: 95,
        isClosing: true,
      }),
    ], 30)

    expect(result.positions).toHaveLength(1)

    expect(result.positions[0]).toMatchObject({
      peakQuantity: 2,
      observedExecutionCount: 3,
      observedExecutionLossLowerBoundDollars: 36,
      lowerBoundDollars: 36,
    })
    expect(result.conclusiveThresholdBreach).toBe(true)
  })

  it('computes short exposure with the correct sign', () => {
    const result = scan([
      fill({
        redisMessageId: '1-0',
        fillId: 'short',
        symbol: 'NQZ26',
        side: 'EnterShort',
        quantity: 2,
        price: 20_000,
      }),
      fill({
        redisMessageId: '2-0',
        fillId: 'partial',
        fillTime: T1,
        symbol: 'CM.NQZ26',
        side: 'ExitShort',
        quantity: 1,
        price: 20_005,
        isClosing: true,
      }),
      fill({
        redisMessageId: '3-0',
        fillId: 'flat',
        fillTime: T2,
        symbol: 'NQZ26',
        side: 'ExitShort',
        quantity: 1,
        price: 20_003,
        isClosing: true,
      }),
    ], 200)

    expect(result.positions[0].direction).toBe('SHORT')
    expect(result.positions[0].lowerBoundDollars).toBe(200)
    expect(result.conclusiveThresholdBreach).toBe(true)
  })

  it('isolates adjacent provider UUID lifecycles and does not copy closing MAE', () => {
    const result = scan([
      fill({ providerTradeId: 'long-trade', redisMessageId: '1-0', fillId: 'long', symbol: 'ESU6', price: 100 }),
      fill({
        providerTradeId: 'long-trade',
        redisMessageId: '2-0',
        fillId: 'long-close',
        fillTime: T1,
        symbol: 'ESU6',
        side: 'ExitLong',
        quantity: 1,
        price: 90,
        isClosing: true,
        mae: 500,
      }),
      fill({
        providerTradeId: 'short-trade',
        redisMessageId: '3-0',
        fillId: 'short-open',
        fillTime: T1,
        symbol: 'ESU6',
        side: 'EnterShort',
        quantity: 1,
        price: 90,
        isClosing: false,
      }),
      fill({
        providerTradeId: 'short-trade',
        redisMessageId: '4-0',
        fillId: 'cover',
        fillTime: T2,
        symbol: 'ESU6',
        side: 'ExitShort',
        quantity: 1,
        price: 95,
        isClosing: true,
      }),
    ], 400)

    expect(result.positions).toHaveLength(2)
    expect(result.positions[0]).toMatchObject({
      direction: 'LONG',
      lowerBoundDollars: 500,
      thresholdBreached: true,
    })
    expect(result.positions[1]).toMatchObject({
      direction: 'SHORT',
      providerReportedMaeDollars: null,
      observedExecutionLossLowerBoundDollars: 250,
      lowerBoundDollars: 250,
    })
  })

  it('never mixes prices or positions across expiry contracts', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'u-open', symbol: 'MNQU6', price: 100 }),
      fill({ providerTradeId: 'trade-z', redisMessageId: '2-0', fillId: 'z-open', fillTime: T1, symbol: 'MNQZ6', price: 200 }),
      fill({
        redisMessageId: '3-0',
        fillId: 'u-close',
        fillTime: T2,
        symbol: 'CM.MNQU6',
        side: 'ExitLong',
        price: 90,
        isClosing: true,
      }),
      fill({
        redisMessageId: '4-0',
        providerTradeId: 'trade-z',
        fillId: 'z-close',
        fillTime: T3,
        symbol: 'CM.MNQZ6',
        side: 'ExitLong',
        price: 210,
        isClosing: true,
      }),
    ], 15)

    expect(result.positions).toHaveLength(2)
    expect(result.positions.map(position => [position.contract, position.lowerBoundDollars]))
      .toEqual([
        ['MNQU6', 20],
        ['MNQZ6', 0],
      ])
    expect(result.conclusiveThresholdBreach).toBe(true)
  })

  it('does not mistake Redis publication order for execution order at the same timestamp', () => {
    const result = scan([

      fill({
        redisMessageId: '10-10',
        fillId: 'close',
        fillTime: T0,
        side: 'ExitLong',
        price: 40,
        isClosing: true,
      }),
      fill({
        redisMessageId: '10-2',
        fillId: 'open',
        fillTime: T0,
        side: 'EnterLong',
        price: 100,
        isClosing: false,
      }),
    ])

    expect(result.positions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('ambiguous_same_time_order')
    expect(result.conclusiveThresholdBreach).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('refuses to guess same-time order when a Redis cursor is unavailable', () => {
    const result = scan([
      fill({ redisMessageId: null, fillId: 'open', fillTime: T0, price: 100 }),
      fill({
        redisMessageId: '10-2',
        fillId: 'close',
        fillTime: T0,
        side: 'ExitLong',
        price: 1,
        isClosing: true,
      }),
    ])

    expect(result.positions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('ambiguous_same_time_order')
    expect(result.maxLowerBoundDollars).toBeNull()
    expect(result.conclusion).toBe('unknown')
    expect(result.conclusiveThresholdBreach).toBe(false)
  })
})

describe('scanWealthchartsTradeHistoryMae — provider coverage and fail-closed behavior', () => {
  it('rejects coercible non-numeric runtime values instead of manufacturing fills', () => {
    const result = scan([
      fill({
        redisMessageId: '1-0',
        fillId: 'boolean-quantity',
        quantity: true as unknown as number,
      }),
      fill({
        redisMessageId: '2-0',
        fillId: 'array-price',
        fillTime: T1,
        price: [4_900] as unknown as number,
      }),
    ])

    expect(result.coverage.acceptedFillCount).toBe(0)
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'invalid_quantity',
      'invalid_price',
    ]))
    expect(result.conclusiveThresholdBreach).toBe(false)
  })

  it('keeps complete finite provider MAE authoritative and can conclude clean', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'open', mae: -25 }),
      fill({
        redisMessageId: '2-0',
        fillId: 'close',
        fillTime: T1,
        side: 'ExitLong',
        price: 90,
        isClosing: true,
        mae: 75,
      }),
    ])

    expect(result.positions[0]).toMatchObject({
      providerReportedMaeDollars: 75,
      maeDollars: 75,
      lowerBoundDollars: 75,
      source: 'provider_reported',
      complete: true,
      isLowerBound: false,
    })
    expect(result.complete).toBe(true)
    expect(result.canConcludeClean).toBe(true)
    expect(result.conclusion).toBe('clean')
  })

  it('keeps partial provider MAE as evidence but never treats it as complete', () => {
    const result = scan([
      fill({ redisMessageId: '1-0', fillId: 'open', mae: 80 }),
      fill({
        redisMessageId: '2-0',
        fillId: 'close',
        fillTime: T1,
        side: 'ExitLong',
        price: 99,
        isClosing: true,
        mae: null,
      }),
    ])

    expect(result.positions[0]).toMatchObject({
      providerReportedMaeDollars: 80,
      maeDollars: null,
      lowerBoundDollars: 80,
      source: 'provider_reported',
      complete: false,
      isLowerBound: true,
    })
    expect(result.complete).toBe(false)
    expect(result.canConcludeClean).toBe(false)
    expect(result.conclusion).toBe('unknown')
  })

  it('returns unknown/null rather than zero/pass for unsupported or incomplete fills', () => {
    const unsupported = scan([
      fill({ symbol: 'CM.MADEUPU6' }),
    ])
    expect(unsupported.positions).toEqual([])
    expect(unsupported.maxLowerBoundDollars).toBeNull()
    expect(unsupported.issues.map(issue => issue.code)).toContain('unsupported_symbol')
    expect(unsupported.conclusion).toBe('unknown')

    const stillOpen = scan([
      fill({ symbol: 'MCLU6', price: -1 }),
    ])
    expect(stillOpen.positions).toEqual([expect.objectContaining({
      contract: 'MCLU6',
      closedAt: null,
      source: 'unavailable',
      lowerBoundDollars: null,
      complete: false,
    })])
    expect(stillOpen.maxLowerBoundDollars).toBeNull()
    expect(stillOpen.conclusion).toBe('unknown')
  })

  it('never merges concurrent same-contract provider UUIDs into a false MAE breach', () => {
    const result = scan([
      fill({ providerTradeId: 'trade-a', redisMessageId: '1-0', fillId: 'a-open', symbol: 'MESU6', price: 5_000 }),
      fill({ providerTradeId: 'trade-b', redisMessageId: '2-0', fillId: 'b-open', fillTime: T1, symbol: 'MESU6', price: 5_000 }),
      fill({ providerTradeId: 'trade-a', redisMessageId: '3-0', fillId: 'a-close', fillTime: T2, symbol: 'MESU6', side: 'ExitLong', isClosing: true, price: 4_989 }),
      fill({ providerTradeId: 'trade-b', redisMessageId: '4-0', fillId: 'b-close', fillTime: T3, symbol: 'MESU6', side: 'ExitLong', isClosing: true, price: 4_989 }),
    ], 100)

    expect(result.positions).toHaveLength(2)
    expect(result.positions.map(position => position.lowerBoundDollars)).toEqual([55, 55])
    expect(result.maxLowerBoundDollars).toBe(55)
    expect(result.conclusiveThresholdBreach).toBe(false)
  })

  it('omits mixed and over-closed UUID groups instead of emitting partial MAE evidence', () => {
    const mixed = scan([
      fill({ providerTradeId: 'mixed', redisMessageId: '1-0', symbol: 'MESU6' }),
      fill({ providerTradeId: 'mixed', redisMessageId: '2-0', fillTime: T1, symbol: 'MNQU6', side: 'ExitLong', isClosing: true }),
    ])
    expect(mixed.positions).toEqual([])
    expect(mixed.conclusiveThresholdBreach).toBe(false)

    const overclosed = scan([
      ...[1, 2, 3].map((n) => fill({
        providerTradeId: 'brian-overclose', redisMessageId: `${n}-0`, fillId: `enter-${n}`,
        fillTime: new Date(Date.parse(T0) + n * 1_000).toISOString(), side: 'EnterLong', quantity: 5, price: 5_000,
      })),
      ...[4, 5, 6, 7, 8].map((n) => fill({
        providerTradeId: 'brian-overclose', redisMessageId: `${n}-0`, fillId: `exit-${n}`,
        fillTime: new Date(Date.parse(T0) + n * 1_000).toISOString(), side: 'ExitLong', isClosing: true, quantity: 5, price: 4_900,
      })),
    ])
    expect(overclosed.positions).toEqual([])
    expect(overclosed.maxLowerBoundDollars).toBeNull()
    expect(overclosed.conclusiveThresholdBreach).toBe(false)
  })

  it('requires the provider trade UUID for conclusive MAE evidence', () => {
    const result = scan([
      fill({ providerTradeId: null, redisMessageId: '1-0', price: 5_000 }),
      fill({ providerTradeId: null, redisMessageId: '2-0', fillTime: T1, side: 'ExitLong', isClosing: true, price: 4_000 }),
    ])
    expect(result.positions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('missing_provider_trade_id')
    expect(result.conclusiveThresholdBreach).toBe(false)
  })

  it('rejects cross-account rows instead of using peer executions as evidence', () => {
    const result = scan([
      fill({ externalAccountId: 'some-other-account', price: 1 }),
    ])

    expect(result.coverage).toMatchObject({ acceptedFillCount: 0, rejectedFillCount: 1 })
    expect(result.positions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('mixed_account')
    expect(result.conclusiveThresholdBreach).toBe(false)
  })
})
