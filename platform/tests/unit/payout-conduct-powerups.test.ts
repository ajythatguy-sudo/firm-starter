import { describe, it, expect } from 'vitest'
import {
  applyPowerupExemptions,
  computeConductRollup,
  type ConductFlags,
  type ConductSeverity,
} from '@/lib/payout-conduct-checks'
import { getPowerup, computeBalanceBoostPriceUsd } from '@/lib/powerups'

function excessive(severity: ConductSeverity): ConductFlags['excessive_single_trade_risk'] {

  const over50 =
    severity === 'deny' || severity === 'terminate'
      ? [{ positionId: 'p1', symbol: 'NQ', maePctDd: 55, mae: -1100 }]
      : []
  return {
    maxMaePctDd: over50.length > 0 ? 55 : 0,
    over50,
    over40: [],
    over20: [],
    severity,
  }
}

function doubling(severity: ConductSeverity): ConductFlags['doubling_down'] {

  const hard = severity === 'none' ? 0 : 1
  return {
    hardDoublings: hard,
    sizeUpsAfterLoss: 0,
    samples:
      hard > 0
        ? [{ date: '2026-06-01', from: 1, to: 2, gapSeconds: 30, symbolChange: false, type: 'doubling' as const }]
        : [],
    severity,
  }
}

function scheduled(severity: ConductSeverity): ConductFlags['scheduled_event_pre_positioning'] {
  const instances = severity === 'none' ? 0 : 1
  return {
    instances,
    samples:
      instances > 0
        ? [{ positionId: 'p2', symbol: 'NQ', entryUtc: '2026-06-01T13:30:00Z', holdSeconds: 2, quantity: 5, netPnl: 400, window: 'US 8:30 ET' }]
        : [],
    severity,
  }
}

function overTrading(severity: ConductSeverity): ConductFlags['over_trading'] {
  return {
    medianTradesPerDay: 5,
    maxTradesPerDay: severity === 'none' ? 5 : 40,
    worstDay:
      severity === 'none'
        ? null
        : { date: '2026-06-02', trades: 40, netPnl: -50, consecutiveLosses: 6 },
    severity,
  }
}

function profitConcentration(severity: ConductSeverity): ConductFlags['profit_concentration'] {
  const hot = severity === 'deny' || severity === 'terminate'
  return {
    top1Pct: hot ? 88 : 30,
    top2Pct: hot ? 95 : 50,
    severity,
  }
}

function botLike(severity: ConductSeverity): ConductFlags['bot_like_execution'] {
  const count = severity === 'none' ? 0 : 1
  return {
    instantBigWins: count,
    samples:
      count > 0
        ? [{ positionId: 'p3', symbol: 'NQ', holdSeconds: 1, quantity: 3, netPnl: 300, closedAt: '2026-06-01T14:00:00Z' }]
        : [],
    severity,
  }
}

function buildFlags(opts: {
  excessive?: ConductSeverity
  doubling?: ConductSeverity
  scheduled?: ConductSeverity
  overTrading?: ConductSeverity
  profitConcentration?: ConductSeverity
  botLike?: ConductSeverity
}): ConductFlags {
  const flags: ConductFlags = {
    excessive_single_trade_risk: excessive(opts.excessive ?? 'none'),
    doubling_down: doubling(opts.doubling ?? 'none'),
    scheduled_event_pre_positioning: scheduled(opts.scheduled ?? 'none'),
    over_trading: overTrading(opts.overTrading ?? 'none'),
    profit_concentration: profitConcentration(opts.profitConcentration ?? 'none'),
    bot_like_execution: botLike(opts.botLike ?? 'none'),
    worst_severity: 'none',
    rationale: [],
    warn_flag_count: 0,
    warn_flag_names: [],
    lone_doubling_first_offense: false,
    lone_warn_flag_type: null,
  }

  return computeConductRollup(flags)
}

function accountWith(...powerupTypes: string[]) {
  const powerups: Record<string, { purchasedAt: string; orderRef: string }> = {}
  for (const t of powerupTypes) {
    powerups[t] = { purchasedAt: '2026-06-04T00:00:00Z', orderRef: 'ref' }
  }
  return { powerups }
}

describe('powerup catalog ruleKey mapping', () => {
  it('maps mae → excessive_single_trade_risk and doubling → doubling_down', () => {
    expect(getPowerup('mae')?.ruleKey).toBe('excessive_single_trade_risk')
    expect(getPowerup('doubling')?.ruleKey).toBe('doubling_down')
  })
  it('balance_boost is NOT a conduct waiver (ruleKey null)', () => {
    expect(getPowerup('balance_boost')?.ruleKey).toBeNull()
  })
  it('funded_cap powerup was removed from the catalog', () => {
    expect(getPowerup('funded_cap')).toBeNull()
  })
})

describe('balance_boost catalog — amount-based pricing', () => {
  it('uses a per-$100 rate, not a fixed usd / balanceAddUsd', () => {
    const bb = getPowerup('balance_boost')!

    expect(bb.pricePer100Usd).toBe(10)

    expect((bb as any).usd).toBeUndefined()
    expect((bb as any).balanceAddUsd).toBeUndefined()

    expect(bb.balanceUpdateAction).toBe(0)
  })

  it('computeBalanceBoostPriceUsd = round((amountUsd/100) * pricePer100Usd)', () => {

    expect(computeBalanceBoostPriceUsd(100)).toBe(10)
    expect(computeBalanceBoostPriceUsd(500)).toBe(50)
    expect(computeBalanceBoostPriceUsd(2500)).toBe(250)

    const rate = getPowerup('balance_boost')!.pricePer100Usd as number
    for (const amt of [100, 300, 700, 1900]) {
      expect(computeBalanceBoostPriceUsd(amt)).toBe(Math.round((amt / 100) * rate))
    }
  })

  it('rejects non-positive / non-finite amounts (null, never a free credit)', () => {
    expect(computeBalanceBoostPriceUsd(0)).toBeNull()
    expect(computeBalanceBoostPriceUsd(-100)).toBeNull()
    expect(computeBalanceBoostPriceUsd(Number.NaN)).toBeNull()
    expect(computeBalanceBoostPriceUsd(Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('session_boost catalog shape', () => {

  it('the legacy profit_bonus slug is gone from the catalog', () => {
    expect(getPowerup('profit_bonus')).toBeNull()
  })

  it('each session_boost SKU has a fixed usd price and is not a conduct waiver', () => {
    for (const slug of ['session_boost_ny', 'session_boost_asia', 'session_boost_london']) {
      const sb = getPowerup(slug)!
      expect(sb).toBeTruthy()
      expect(typeof sb.usd).toBe('number')
      expect(sb.usd).toBeGreaterThan(0)
      expect(sb.ruleKey).toBeNull()
      expect(sb.scope).toBe('funded')
      expect(sb.sessionVariant).toBeTruthy()
    }

    expect(getPowerup('session_boost_ny')!.usd).toBe(30)
    expect(getPowerup('session_boost_asia')!.usd).toBe(20)
    expect(getPowerup('session_boost_london')!.usd).toBe(20)
  })

  it('a session_boost-only account waives nothing (not a conduct flag)', () => {

    const flags = buildFlags({ excessive: 'deny' })
    const waived = applyPowerupExemptions(accountWith('session_boost_ny'), flags)
    expect(waived.excessive_single_trade_risk.severity).toBe('deny')
    expect(waived.worst_severity).toBe('deny')
  })
})

describe('applyPowerupExemptions — waived MAE deny', () => {
  it('downgrades a lone MAE deny to none and clears worst_severity', () => {
    const flags = buildFlags({ excessive: 'deny' })

    expect(flags.excessive_single_trade_risk.severity).toBe('deny')
    expect(flags.worst_severity).toBe('deny')

    const out = applyPowerupExemptions(accountWith('mae'), flags)

    expect(out.excessive_single_trade_risk.severity).toBe('none')
    expect(out.excessive_single_trade_risk.over50).toEqual([])
    expect(out.excessive_single_trade_risk.maxMaePctDd).toBe(0)

    expect(out.worst_severity).toBe('none')

    expect(out.rationale.join(' ')).not.toMatch(/Excessive single-trade risk/)
  })
})

describe('applyPowerupExemptions — waived doubling', () => {
  it('clears doubling severity and lone_doubling_first_offense', () => {
    const flags = buildFlags({ doubling: 'warn' })

    expect(flags.doubling_down.severity).toBe('warn')
    expect(flags.lone_doubling_first_offense).toBe(true)
    expect(flags.warn_flag_names).toContain('doubling_down')

    const out = applyPowerupExemptions(accountWith('doubling'), flags)

    expect(out.doubling_down.severity).toBe('none')
    expect(out.doubling_down.hardDoublings).toBe(0)
    expect(out.lone_doubling_first_offense).toBe(false)
    expect(out.warn_flag_names).not.toContain('doubling_down')
    expect(out.warn_flag_count).toBe(0)
    expect(out.worst_severity).toBe('none')
  })
})

describe('applyPowerupExemptions — correlatedTerminate', () => {
  it('doubling(warn) + MAE(deny) terminates; waiving MAE drops it below terminate', () => {
    const flags = buildFlags({ doubling: 'warn', excessive: 'deny' })

    expect(flags.worst_severity).toBe('terminate')
    expect(flags.rationale.join(' ')).toMatch(/auto-terminate correlation/)

    const out = applyPowerupExemptions(accountWith('mae'), flags)

    expect(out.excessive_single_trade_risk.severity).toBe('none')

    expect(out.worst_severity).toBe('warn')
    expect(out.rationale.join(' ')).not.toMatch(/auto-terminate correlation/)
    expect(out.lone_doubling_first_offense).toBe(true)
  })
})

describe('applyPowerupExemptions — combinationDeny', () => {
  it('two warn flags deny; waiving one drops the cycle to a lone warn', () => {
    const flags = buildFlags({ overTrading: 'warn', botLike: 'warn' })

    expect(flags.warn_flag_count).toBe(2)
    expect(flags.worst_severity).toBe('deny')
    expect(flags.rationale.join(' ')).toMatch(/Two or more conduct flags/)

    const out = applyPowerupExemptions(accountWith('bot'), flags)

    expect(out.bot_like_execution.severity).toBe('none')
    expect(out.over_trading.severity).toBe('warn')
    expect(out.warn_flag_count).toBe(1)

    expect(out.worst_severity).toBe('warn')
    expect(out.rationale.join(' ')).not.toMatch(/Two or more conduct flags/)
  })
})

describe('applyPowerupExemptions — idempotency', () => {
  it('produces identical flags when applied twice', () => {
    const once = applyPowerupExemptions(
      accountWith('mae', 'bot'),
      buildFlags({ excessive: 'deny', botLike: 'warn', overTrading: 'warn' }),
    )
    const twice = applyPowerupExemptions(accountWith('mae', 'bot'), once)
    expect(twice).toEqual(once)
  })

  it('no powerups → flags untouched', () => {
    const flags = buildFlags({ excessive: 'deny' })
    const out = applyPowerupExemptions({ powerups: {} }, flags)
    expect(out.worst_severity).toBe('deny')
    expect(out.excessive_single_trade_risk.severity).toBe('deny')
  })

  it('non-conduct powerups (funded_cap) waive nothing', () => {
    const flags = buildFlags({ excessive: 'deny' })
    const out = applyPowerupExemptions(accountWith('funded_cap'), flags)
    expect(out.worst_severity).toBe('deny')
    expect(out.excessive_single_trade_risk.severity).toBe('deny')
  })
})
