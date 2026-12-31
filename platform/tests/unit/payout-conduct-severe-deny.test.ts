import { describe, it, expect } from 'vitest'
import {
  computeConductRollup,
  verdictFromConduct,
  type ConductSeverity,
} from '@/lib/payout-conduct-checks'

const CATEGORIES = [
  'excessive_single_trade_risk',
  'doubling_down',
  'scheduled_event_pre_positioning',
  'over_trading',
  'profit_concentration',
  'bot_like_execution',
] as const

function buildFlags(overrides: Partial<Record<(typeof CATEGORIES)[number], ConductSeverity>> = {}) {
  const sev = (k: (typeof CATEGORIES)[number]): ConductSeverity => overrides[k] ?? 'none'
  const base: any = {
    excessive_single_trade_risk: { maxMaePctDd: 0, over50: [], over40: [], over20: [], severity: sev('excessive_single_trade_risk') },
    doubling_down: { hardDoublings: 0, sizeUpsAfterLoss: 0, samples: [], severity: sev('doubling_down') },
    scheduled_event_pre_positioning: { instances: 0, samples: [], severity: sev('scheduled_event_pre_positioning') },
    over_trading: { medianTradesPerDay: 0, maxTradesPerDay: 0, worstDay: null, severity: sev('over_trading') },
    profit_concentration: { top1Pct: 0, top2Pct: 0, severity: sev('profit_concentration') },
    bot_like_execution: { instantBigWins: 0, samples: [], severity: sev('bot_like_execution') },
    worst_severity: 'none', rationale: [], warn_flag_count: 0, warn_flag_names: [],
    lone_doubling_first_offense: false, lone_warn_flag_type: null, severe_flag_names: [],
  }
  return computeConductRollup(base)
}

describe('severe conduct → DENY invariant', () => {
  it('a standalone deny-severity flag forces DENY and lands in severe_flag_names', () => {
    for (const cat of ['excessive_single_trade_risk', 'profit_concentration'] as const) {
      const f = buildFlags({ [cat]: 'deny' })
      expect(f.worst_severity).toBe('deny')
      expect(f.severe_flag_names).toContain(cat)
      expect(verdictFromConduct(true, f, false).verdict).toBe('DENY')
    }
  })

  it('a terminate-severity flag (e.g. 5+ bot-like) forces DENY and is severe', () => {
    const f = buildFlags({ bot_like_execution: 'terminate' })
    expect(f.worst_severity).toBe('terminate')
    expect(f.severe_flag_names).toContain('bot_like_execution')
    expect(verdictFromConduct(true, f, false).verdict).toBe('DENY')
  })

  it('a LONE warn flag is APPROVE and is NOT severe', () => {
    const f = buildFlags({ bot_like_execution: 'warn' })
    expect(f.worst_severity).toBe('warn')
    expect(f.severe_flag_names).toEqual([])
    expect(f.warn_flag_names).toContain('bot_like_execution')
    expect(verdictFromConduct(true, f, false).verdict).toBe('APPROVE')
  })

  it('TWO warn flags DENY by combination but severe_flag_names stays EMPTY (no double-record)', () => {
    const f = buildFlags({ bot_like_execution: 'warn', over_trading: 'warn' })
    expect(f.worst_severity).toBe('deny')
    expect(f.severe_flag_names).toEqual([])
    expect(verdictFromConduct(true, f, false).verdict).toBe('DENY')
  })

  it('a clean cycle is APPROVE with no severe flags', () => {
    const f = buildFlags()
    expect(f.worst_severity).toBe('none')
    expect(f.severe_flag_names).toEqual([])
    expect(verdictFromConduct(true, f, false).verdict).toBe('APPROVE')
  })

  it('eligibility failure DENIES even when conduct is clean (cannot be masked to pay)', () => {
    const f = buildFlags()
    expect(verdictFromConduct(false, f, false).verdict).toBe('DENY')
  })
})
