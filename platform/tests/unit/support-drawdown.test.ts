import { describe, it, expect } from 'vitest'
import {
  assessWealthchartsFloor,
  assessTrailingFloor,
  assessVolumetricaLiveFloor,
  defaultMaxLossForSize,
  isTerminalProviderStatus,
} from '@/lib/support-drawdown'

const wcFrame = (over: Partial<{
  observedAt: string
  balance: number | null
  equity: number | null
  liquidationThreshold: number | null
  providerPayloadPresent: boolean
}> = {}) => ({
  observedAt: '2026-07-20T15:00:00.000Z',
  balance: 51_000,
  equity: 51_000,
  liquidationThreshold: 48_000,
  providerPayloadPresent: true,
  ...over,
})

describe('WealthCharts floor walk', () => {
  it('proves a breach from a single frame at or below the published line', () => {
    const result = assessWealthchartsFloor({
      frames: [
        wcFrame({ observedAt: '2026-07-20T15:00:00.000Z', equity: 51_000 }),
        wcFrame({ observedAt: '2026-07-21T15:00:00.000Z', equity: 47_900, balance: 47_900 }),
        wcFrame({ observedAt: '2026-07-22T15:00:00.000Z', equity: 49_500, balance: 49_500 }),
      ],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('breached')
    expect(result.worst?.buffer).toBeCloseTo(-100, 5)
    expect(result.worst?.at).toBe('2026-07-21T15:00:00.000Z')
    expect(result.framesChecked).toBe(3)
    expect(result.summary).toContain('BREACHED')
  })

  it('treats an exact touch of the line as a breach, not a near miss', () => {

    const result = assessWealthchartsFloor({
      frames: [wcFrame({ equity: 48_000, balance: 48_000, liquidationThreshold: 48_000 })],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('breached')
  })

  it('never reports a clean pass — a surviving walk is only "no breach seen"', () => {
    const result = assessWealthchartsFloor({
      frames: [wcFrame(), wcFrame({ observedAt: '2026-07-21T15:00:00.000Z' })],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('no_breach_seen')
    expect(result.limitation).toMatch(/does not prove/i)
    expect(result.summary).not.toMatch(/clean|passed|safe/i)
  })

  it('enforces against equity, not balance, when both are present', () => {

    const result = assessWealthchartsFloor({
      frames: [wcFrame({ balance: 47_000, equity: 49_000, liquidationThreshold: 48_000 })],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('no_breach_seen')
    expect(result.currentRiskValue).toBe(49_000)
  })

  it('ignores locally-minted seed rows instead of counting them as coverage gaps', () => {
    const result = assessWealthchartsFloor({
      frames: [
        wcFrame({ providerPayloadPresent: false, balance: 0, equity: 0, liquidationThreshold: null }),
        wcFrame(),
      ],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('no_breach_seen')
    expect(result.framesChecked).toBe(1)
    expect(result.framesSkipped).toBe(0)
  })

  it('counts a real frame with no published line as a skipped sample', () => {
    const result = assessWealthchartsFloor({
      frames: [wcFrame({ liquidationThreshold: null })],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.verdict).toBe('unverifiable')
    expect(result.framesSkipped).toBe(1)
    expect(result.limitation).toMatch(/Do not tell the trader the account is clean/i)
  })

  it('short-circuits on a terminal provider status without inferring anything', () => {
    const result = assessWealthchartsFloor({
      frames: [],
      truncated: false,
      maxLoss: 2_000,
      providerStatus: 'blownup',
    })
    expect(result.verdict).toBe('breached')
    expect(result.providerTerminalStatus).toBe('blownup')
    expect(result.limitation).toMatch(/Conclusive/i)
  })

  it('says so when the walk was capped', () => {
    const result = assessWealthchartsFloor({
      frames: [wcFrame()],
      truncated: true,
      maxLoss: 2_000,
      providerStatus: 'enabled',
    })
    expect(result.truncated).toBe(true)
    expect(result.limitation).toMatch(/row cap/i)
  })
})

describe('trailing floor walk (Tradesea / Volumetrica)', () => {
  const samples = (values: Array<[string, number]>) =>
    values.map(([at, balance]) => ({ at, balance }))

  it('ratchets the floor with the running peak', () => {

    const result = assessTrailingFloor({
      samples: samples([
        ['2026-07-01', 50_000],
        ['2026-07-02', 53_000],
        ['2026-07-03', 50_500],
      ]),
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('breached')
    expect(result.worst?.floor).toBe(51_000)
    expect(result.worst?.buffer).toBe(-500)
  })

  it('seeds the peak at the starting balance so an early dip is measured correctly', () => {

    const result = assessTrailingFloor({
      samples: samples([['2026-07-01', 47_900]]),
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('breached')
    expect(result.worst?.floor).toBe(48_000)
  })

  it('honours a provider-published peak that predates our first sample', () => {
    const result = assessTrailingFloor({
      samples: [{ at: '2026-07-03', balance: 51_500, peakBalance: 54_000 }],
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })

    expect(result.verdict).toBe('breached')
    expect(result.worst?.floor).toBe(52_000)
  })

  it('returns unverifiable rather than guessing when there is no loss allowance', () => {
    const result = assessTrailingFloor({
      samples: samples([['2026-07-01', 50_000]]),
      truncated: false,
      maxLoss: null,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('unverifiable')
    expect(result.currentFloor).toBeNull()
  })

  it('returns unverifiable on an empty series instead of a vacuous pass', () => {
    const result = assessTrailingFloor({
      samples: [],
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('unverifiable')
    expect(result.framesChecked).toBe(0)
  })

  it('skips null-balance samples rather than reading them as a $0 crossing', () => {
    const result = assessTrailingFloor({
      samples: [
        { at: '2026-07-01', balance: null },
        { at: '2026-07-02', balance: 51_000 },
      ],
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('no_breach_seen')
    expect(result.framesSkipped).toBe(1)
    expect(result.framesChecked).toBe(1)
  })

  it('reports the closest approach when nothing breached', () => {
    const result = assessTrailingFloor({
      samples: samples([
        ['2026-07-01', 50_000],
        ['2026-07-02', 48_600],
      ]),
      truncated: false,
      maxLoss: 2_000,
      startingBalance: 50_000,
      floorKind: 'trailing_intraday',
      providerStatus: 'active',
      source: 'test',
    })
    expect(result.verdict).toBe('no_breach_seen')
    expect(result.worst?.buffer).toBe(600)
    expect(result.summary).toContain('Closest approach')
  })
})

describe('terminal provider statuses', () => {
  it('matches the risk-engine verdicts regardless of case or separator', () => {
    for (const s of ['blownup', 'BLOWNUP', 'challenge_failed', 'CHALLENGE FAILED', 'Liquidated']) {
      expect(isTerminalProviderStatus(s), s).toBe(true)
    }
  })

  it('does not treat a healthy or unknown status as terminal', () => {
    for (const s of ['enabled', 'active', 'ACTIVE', 'initialized', '', null, undefined]) {
      expect(isTerminalProviderStatus(s as any), String(s)).toBe(false)
    }
  })

  it('does not treat our OWN lifecycle statuses as a liquidation verdict', () => {

    for (const s of ['failed', 'FAILED', 'Done for Day', 'done_for_day', 'disabled', 'inactive', 'admin only']) {
      expect(isTerminalProviderStatus(s), s).toBe(false)
    }
  })

  it('treats Volumetrica TRADING_RULE_MAX_DD as a risk-engine verdict', () => {

    for (const s of ['TRADING_RULE_MAX_DD', 'trading_rule_max_dd', 'Trading Rule Max DD']) {
      expect(isTerminalProviderStatus(s), s).toBe(true)
    }
  })

  it('does not treat a Vol DAILY-loss trip as a max-loss breach', () => {

    for (const s of ['TRADING_RULE_DAILY_LOSS', 'TRADING_RULE_WEEKLY_LOSS', 'TRADING_RULE_MAX_POSITIONS']) {
      expect(isTerminalProviderStatus(s), s).toBe(false)
    }
  })
})

describe('Volumetrica live floor (used when daily_snapshots holds nothing)', () => {

  const red02643 = {
    observedAt: '2026-08-02T21:05:30.005Z',
    balance: 48_344.3,
    equity: 48_344.3,
    stopDrawdownBalance: 48_347.5,
    maxLoss: 2_000,
    providerStatus: 'TRADING_RULE_MAX_DD',
  }

  it('reports the breach Vol actually enforced, with the margin attached', () => {
    const a = assessVolumetricaLiveFloor(red02643)
    expect(a.verdict).toBe('breached')
    expect(a.providerTerminalStatus).toBe('TRADING_RULE_MAX_DD')
    expect(a.floorKind).toBe('provider_reported')
    expect(a.source).toBe('volumetrica_live_account')

    expect(a.currentFloor).toBe(48_347.5)
    expect(a.currentRiskValue).toBe(48_344.3)
    expect(a.currentBuffer).toBeCloseTo(-3.2, 2)
    expect(a.worst?.buffer).toBeCloseTo(-3.2, 2)
    expect(a.framesChecked).toBe(1)
  })

  it('takes the floor from Vol and never recomputes it from maxLoss', () => {

    const a = assessVolumetricaLiveFloor({ ...red02643, providerStatus: null, maxLoss: 999_999 })
    expect(a.currentFloor).toBe(48_347.5)
    expect(a.verdict).toBe('breached')
  })

  it('still proves a breach from the numbers when Vol reports no reason', () => {
    const a = assessVolumetricaLiveFloor({ ...red02643, providerStatus: null })
    expect(a.verdict).toBe('breached')
    expect(a.providerTerminalStatus).toBeNull()
    expect(a.currentBuffer).toBeCloseTo(-3.2, 2)
  })

  it('reads a healthy account as no_breach_seen, never as a pass', () => {
    const a = assessVolumetricaLiveFloor({
      ...red02643,
      balance: 50_000,
      equity: 50_000,
      providerStatus: null,
    })
    expect(a.verdict).toBe('no_breach_seen')
    expect(a.currentBuffer).toBeCloseTo(1_652.5, 2)
    expect(a.limitation).toContain('does not prove')
  })

  it('prefers live equity over realized balance as the enforced value', () => {

    const a = assessVolumetricaLiveFloor({
      ...red02643,
      balance: 50_000,
      equity: 48_000,
      providerStatus: null,
    })
    expect(a.currentRiskValue).toBe(48_000)
    expect(a.verdict).toBe('breached')
  })

  it('says unverifiable — not clean — when Vol publishes no floor', () => {
    const a = assessVolumetricaLiveFloor({ ...red02643, stopDrawdownBalance: null, providerStatus: null })
    expect(a.verdict).toBe('unverifiable')
    expect(a.currentBuffer).toBeNull()
    expect(a.limitation).toContain('Do not tell the trader the account is clean')
  })

  it('does not manufacture a breach from a missing balance', () => {

    const a = assessVolumetricaLiveFloor({
      ...red02643,
      balance: null,
      equity: null,
      providerStatus: null,
    })
    expect(a.verdict).toBe('unverifiable')
    expect(a.framesSkipped).toBe(1)
  })
})

describe('the route passes a RISK status only where one exists', () => {
  it('sends null for Volumetrica and Tradesea, wc_status for WealthCharts', async () => {
    const { readFileSync } = await import('fs')
    const { resolve } = await import('path')
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/support/drawdown-check/route.ts'),
      'utf8',
    )

    expect(route).toContain('providerStatus: latest?.wcStatus ?? null')

    expect(route).not.toContain('providerStatus: acc.status')
    expect(route).not.toContain('providerStatus: latest?.rithmicStatus')
  })

  it('feeds the Vol live fallback its RISK reason, not the status label', () => {

    const route = readFileSyncSync('src/app/api/support/drawdown-check/route.ts')
    expect(route).toContain('providerStatus: raw?.reason ?? null')

    expect(route).not.toMatch(/providerStatus:[^\n]*getStatusLabel/)
    expect(route).not.toMatch(/^\s*import[^\n]*getStatusLabel/m)

    expect(route).toContain("assessment.verdict === 'unverifiable' && acc.volumetricaAccountId")
  })

  it('reports unverifiable separately so it can never read as no-breach', () => {
    const route = readFileSyncSync('src/app/api/support/drawdown-check/route.ts')
    expect(route).toContain('unverifiableCount')
    expect(route).toContain('unverifiable=${unverifiableCount}')
  })
})

function readFileSyncSync(rel: string): string {

  const { readFileSync } = require('fs')

  const { resolve } = require('path')
  return readFileSync(resolve(process.cwd(), rel), 'utf8')
}

describe('per-size max-loss fallback', () => {
  it('matches the tables in both providers and /api/accounts/stats', () => {
    expect(defaultMaxLossForSize(25_000)).toBe(1_000)
    expect(defaultMaxLossForSize(50_000)).toBe(2_000)
    expect(defaultMaxLossForSize(100_000)).toBe(3_500)
    expect(defaultMaxLossForSize(150_000)).toBe(5_000)
  })

  it('does not fall through 25K to a larger allowance', () => {

    expect(defaultMaxLossForSize(25_000)).not.toBe(2_000)
    expect(defaultMaxLossForSize(10_000)).toBe(1_000)
  })
})
