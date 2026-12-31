import { describe, it, expect } from 'vitest'
import {
  isPowerupConsumed,
  isPowerupHeld,
  isWaiverActiveForPayout,
  activePowerupsForPayout,
  consumableWaiverTypes,
  getPowerup,
} from '@/lib/powerups'
import {
  applyPowerupExemptions,
  computeConductRollup,
  type ConductFlags,
  type ConductSeverity,
} from '@/lib/payout-conduct-checks'

const PAY_A = 'payout_AAA'
const PAY_B = 'payout_BBB'

const unspent = { purchasedAt: '2026-06-09T00:00:00Z', orderRef: 'ref' }

const spentBy = (payoutId: string) => ({
  purchasedAt: '2026-06-09T00:00:00Z',
  orderRef: 'ref',
  consumedByPayoutId: payoutId,
  consumedAt: '2026-06-09T01:00:00Z',
})

describe('consumable catalog flags', () => {
  it('all 6 conduct waivers are consumable; balance_boost / profit_bonus are not', () => {
    for (const t of ['mae', 'bot', 'doubling', 'over_trading', 'scheduled_event', 'profit_concentration']) {
      expect(getPowerup(t)?.consumable).toBe(true)
    }
    expect(getPowerup('balance_boost')?.consumable).not.toBe(true)
    expect(getPowerup('profit_bonus')?.consumable).not.toBe(true)
  })

  it('consumableWaiverTypes() is exactly the 6 conduct waivers', () => {
    expect(new Set(consumableWaiverTypes())).toEqual(
      new Set(['mae', 'bot', 'doubling', 'over_trading', 'scheduled_event', 'profit_concentration']),
    )
  })
})

describe('isPowerupConsumed', () => {
  it('true only when consumedByPayoutId is present', () => {
    expect(isPowerupConsumed(spentBy(PAY_A))).toBe(true)
    expect(isPowerupConsumed(unspent)).toBe(false)
    expect(isPowerupConsumed(null)).toBe(false)
    expect(isPowerupConsumed(undefined)).toBe(false)
    expect(isPowerupConsumed('nope' as any)).toBe(false)
  })
})

describe('isPowerupHeld', () => {
  it('an unspent conduct waiver is held', () => {
    expect(isPowerupHeld('over_trading', unspent)).toBe(true)
  })
  it('a SPENT conduct waiver is NOT held (re-buyable)', () => {
    expect(isPowerupHeld('over_trading', spentBy(PAY_A))).toBe(false)
  })
  it('a non-consumable powerup stays held even with a stray consumedByPayoutId', () => {

    expect(isPowerupHeld('profit_bonus', spentBy(PAY_A))).toBe(true)
  })
  it('an absent entry is not held', () => {
    expect(isPowerupHeld('over_trading', undefined)).toBe(false)
    expect(isPowerupHeld('over_trading', null)).toBe(false)
  })
})

describe('isWaiverActiveForPayout', () => {
  it('an unspent waiver is active for any payout', () => {
    expect(isWaiverActiveForPayout('over_trading', unspent, PAY_A)).toBe(true)
    expect(isWaiverActiveForPayout('over_trading', unspent, PAY_B)).toBe(true)
  })
  it('a waiver spent BY THIS payout is still active (consistent re-eval)', () => {
    expect(isWaiverActiveForPayout('over_trading', spentBy(PAY_A), PAY_A)).toBe(true)
  })
  it('a waiver spent by a DIFFERENT payout is not active (next payout sees it gone)', () => {
    expect(isWaiverActiveForPayout('over_trading', spentBy(PAY_A), PAY_B)).toBe(false)
  })
  it('a non-conduct powerup is never an active waiver', () => {
    expect(isWaiverActiveForPayout('balance_boost', unspent, PAY_A)).toBe(false)
  })
})

describe('activePowerupsForPayout', () => {
  it('keeps an unspent conduct waiver', () => {
    const out = activePowerupsForPayout({ over_trading: unspent }, PAY_B)
    expect(Object.keys(out)).toContain('over_trading')
  })
  it('drops a waiver spent by a PRIOR payout when evaluating a new one', () => {
    const out = activePowerupsForPayout({ over_trading: spentBy(PAY_A) }, PAY_B)
    expect(Object.keys(out)).not.toContain('over_trading')
  })
  it('keeps a waiver spent by THIS payout (re-eval of the same payout)', () => {
    const out = activePowerupsForPayout({ over_trading: spentBy(PAY_A) }, PAY_A)
    expect(Object.keys(out)).toContain('over_trading')
  })
  it('keeps non-conduct entries verbatim (balance_boost / profit_bonus / unknown)', () => {
    const powerups = { balance_boost: unspent, profit_bonus: unspent, mystery: unspent }
    const out = activePowerupsForPayout(powerups, PAY_A)
    expect(Object.keys(out).sort()).toEqual(['balance_boost', 'mystery', 'profit_bonus'])
  })
  it('handles null / undefined powerups', () => {
    expect(activePowerupsForPayout(null, PAY_A)).toEqual({})
    expect(activePowerupsForPayout(undefined, PAY_A)).toEqual({})
  })
})

function overTradingFlags(severity: ConductSeverity): ConductFlags {
  const flags: ConductFlags = {
    excessive_single_trade_risk: { maxMaePctDd: 0, over50: [], over40: [], over20: [], severity: 'none' },
    doubling_down: { hardDoublings: 0, sizeUpsAfterLoss: 0, samples: [], severity: 'none' },
    scheduled_event_pre_positioning: { instances: 0, samples: [], severity: 'none' },
    over_trading: {
      medianTradesPerDay: 5,
      maxTradesPerDay: severity === 'none' ? 5 : 40,
      worstDay: severity === 'none' ? null : { date: '2026-06-02', trades: 40, netPnl: -50, consecutiveLosses: 6 },
      severity,
    },
    profit_concentration: { top1Pct: 30, top2Pct: 50, severity: 'none' },
    bot_like_execution: { instantBigWins: 0, samples: [], severity: 'none' },
    worst_severity: 'none',
    rationale: [],
    warn_flag_count: 0,
    warn_flag_names: [],
    lone_doubling_first_offense: false,
    lone_warn_flag_type: null,
  }
  return computeConductRollup(flags)
}

describe('single-use waiver — applied via activePowerupsForPayout', () => {
  it('SPENT over_trading waiver does NOT waive on a LATER payout (flag stays warn)', () => {
    const account = { powerups: { over_trading: spentBy(PAY_A) } }
    const effective = activePowerupsForPayout(account.powerups, PAY_B)
    const out = applyPowerupExemptions({ powerups: effective }, overTradingFlags('warn'))
    expect(out.over_trading.severity).toBe('warn')
  })

  it('SAME-payout re-eval still waives (spent-by-this-payout stays active)', () => {
    const account = { powerups: { over_trading: spentBy(PAY_A) } }
    const effective = activePowerupsForPayout(account.powerups, PAY_A)
    const out = applyPowerupExemptions({ powerups: effective }, overTradingFlags('warn'))
    expect(out.over_trading.severity).toBe('none')
  })

  it('UNSPENT over_trading waiver waives on its first payout', () => {
    const account = { powerups: { over_trading: unspent } }
    const effective = activePowerupsForPayout(account.powerups, PAY_A)
    const out = applyPowerupExemptions({ powerups: effective }, overTradingFlags('warn'))
    expect(out.over_trading.severity).toBe('none')
  })
})
