import { describe, it, expect } from 'vitest'
import {
  classifyFailure,
  resolveRuleContext,
  resolveBalanceContext,
  isDeadStatus,
  daysSince,
  productLabel,
  FAILURE_CAUSE_LABEL,
  type FailureLifecycleContext,
  type FailureActivityContext,
} from '@/lib/support-failure'
import type { DrawdownFloorAssessment } from '@/lib/support-drawdown'

const NOW = Date.parse('2026-08-01T00:00:00Z')

function lifecycle(over: Partial<FailureLifecycleContext> = {}): FailureLifecycleContext {
  return {
    status: 'active',
    createdAt: '2026-06-01T00:00:00Z',
    failedAt: null,
    inactivityClosedAt: null,
    refundedAt: null,
    adminReactivatedAt: null,
    resetCount: 0,
    resetEligibleUntil: null,
    provisioningStatus: 'completed',
    provisioningError: null,
    grantedBy: null,
    grantReason: null,
    ...over,
  }
}

function activity(over: Partial<FailureActivityContext> = {}): FailureActivityContext {
  return {
    tradingDays: 5,
    winningDays: 3,
    tradeCount: 40,
    lastActivityAt: '2026-07-20T00:00:00Z',
    daysSinceLastActivity: 12,
    ...over,
  }
}

function drawdown(over: Partial<DrawdownFloorAssessment> = {}): DrawdownFloorAssessment {
  return {
    verdict: 'no_breach_seen',
    floorKind: 'trailing_intraday',
    maxLoss: 2000,
    currentFloor: 48_000,
    currentRiskValue: 49_500,
    currentBuffer: 1500,
    worst: { at: '2026-07-10T00:00:00Z', riskValue: 48_600, floor: 48_000, buffer: 600 },
    framesChecked: 30,
    framesSkipped: 0,
    truncated: false,
    source: 'volumetrica_daily_snapshots',
    providerTerminalStatus: null,
    limitation: 'x',
    summary: 'x',
    ...over,
  }
}

const RULES = resolveRuleContext({
  accountSize: 50_000,
  style: 'track',
  billingStyle: 'standard',
  accountType: 'evaluation',
  usesEodDrawdown: false,
})

const BALANCE = resolveBalanceContext({
  startingBalance: 50_000,
  currentBalance: 49_500,
  peakBalance: 50_600,
  profitTarget: RULES.profitTarget,
  isEvaluation: true,
})

const call = (over: {
  lifecycle?: Partial<FailureLifecycleContext>
  drawdown?: Partial<DrawdownFloorAssessment> | null
} = {}) =>
  classifyFailure({
    lifecycle: lifecycle(over.lifecycle),
    drawdown: over.drawdown === null ? null : drawdown(over.drawdown ?? {}),
    balance: BALANCE,
    activity: activity(),
    rules: RULES,
  })

describe('isDeadStatus', () => {
  it('recognises the closed-account vocabulary regardless of punctuation/case', () => {
    for (const s of ['failed', 'FAILED', 'blown', 'blownup', 'blown_up', 'liquidated', 'cancelled', 'canceled', 'disabled', 'expired', 'forfeited']) {
      expect(isDeadStatus(s), s).toBe(true)
    }
  })

  it('does not treat a live account as dead', () => {
    for (const s of ['active', 'passed', 'funded', 'initialized', '', null, undefined]) {
      expect(isDeadStatus(s as any), String(s)).toBe(false)
    }
  })
})

describe('classifyFailure precedence', () => {
  it('a refund outranks everything — the account was voided, not lost', () => {

    const r = call({
      lifecycle: {
        status: 'failed',
        refundedAt: '2026-07-01T00:00:00Z',
        inactivityClosedAt: '2026-07-02T00:00:00Z',
        failedAt: '2026-07-03T00:00:00Z',
      },
      drawdown: { verdict: 'breached', providerTerminalStatus: 'blownup' },
    })
    expect(r.cause).toBe('refunded')
    expect(r.confidence).toBe('recorded')
    expect(r.explanation).toMatch(/not a trading failure/i)
  })

  it('an inactivity forfeiture is NOT reported as a blown account', () => {
    const r = call({
      lifecycle: { status: 'failed', inactivityClosedAt: '2026-07-15T00:00:00Z', failedAt: '2026-07-15T00:00:00Z' },
    })
    expect(r.cause).toBe('inactivity_forfeiture')
    expect(r.confidence).toBe('recorded')

    expect(r.headline).toMatch(/NOT a blown account/i)
    expect(r.explanation).toMatch(/Do NOT tell them they hit their max loss/i)
  })

  it('refuses to pick a side when a forfeiture and a proven breach co-exist', () => {
    const r = call({
      lifecycle: { status: 'failed', inactivityClosedAt: '2026-07-15T00:00:00Z' },
      drawdown: { verdict: 'breached', worst: { at: '2026-07-02T00:00:00Z', riskValue: 47_900, floor: 48_000, buffer: -100 } },
    })
    expect(r.cause).toBe('inactivity_forfeiture')

    expect(r.confidence).toBe('inferred')
    expect(r.headline).toMatch(/ALSO on record/i)
    expect(r.explanation).toMatch(/escalate/i)
  })

  it('a provider liquidation status is proven and outranks our own frame walk', () => {
    const r = call({
      lifecycle: { status: 'failed' },
      drawdown: { verdict: 'breached', providerTerminalStatus: 'blownup' },
    })
    expect(r.cause).toBe('provider_liquidation')
    expect(r.confidence).toBe('proven')
    expect(r.headline).toContain('blownup')
  })

  it('a breach we hold a sample for is proven, and names the crossing', () => {
    const r = call({
      lifecycle: { status: 'failed', failedAt: '2026-07-22T00:00:00Z' },
      drawdown: {
        verdict: 'breached',
        worst: { at: '2026-07-22T14:00:00Z', riskValue: 47_687.5, floor: 48_000, buffer: -312.5 },
      },
    })
    expect(r.cause).toBe('drawdown_breach')
    expect(r.confidence).toBe('proven')
    expect(r.headline).toContain('2026-07-22')
    expect(r.headline).toContain('312.50')

    expect(r.limitation).toMatch(/EARLIER/i)
  })

  it('reports "undetermined" rather than guessing when a dead account has no evidence', () => {
    const r = call({
      lifecycle: { status: 'failed', failedAt: '2026-07-22T00:00:00Z' },
      drawdown: { verdict: 'no_breach_seen' },
    })
    expect(r.cause).toBe('undetermined')
    expect(r.confidence).toBe('none')
    expect(r.explanation).toMatch(/escalate to an admin/i)
  })

  it('surfaces a disabled account as closed without inventing a drawdown breach', () => {
    const r = call({
      lifecycle: { status: 'disabled', failedAt: null },
      drawdown: { verdict: 'no_breach_seen', providerTerminalStatus: null },
    })
    expect(r.cause).toBe('undetermined')
    expect(r.confidence).toBe('none')
    expect(r.headline).not.toMatch(/breach|liquidat/i)
    expect(r.explanation).toMatch(/escalate/i)
  })

  it('infers an admin closure only from a grant marker, and flags it as inferred', () => {
    const r = call({
      lifecycle: { status: 'failed', grantedBy: 'admin@example.com', grantReason: 'comp for outage' },
      drawdown: { verdict: 'no_breach_seen' },
    })
    expect(r.cause).toBe('admin_action')
    expect(r.confidence).toBe('inferred')
    expect(r.limitation).toMatch(/INFERRED, not proven/i)
  })

  it('a live account is never classified as failed, and reports its remaining room', () => {
    const r = call({ lifecycle: { status: 'active' }, drawdown: { currentBuffer: 1500 } })
    expect(r.cause).toBe('not_failed')
    expect(r.headline).toMatch(/live/i)
    expect(r.headline).toContain('1,500.00')
  })

  it('never returns an empty limitation, on any branch', () => {
    const branches = [
      call({ lifecycle: { refundedAt: '2026-07-01T00:00:00Z' } }),
      call({ lifecycle: { inactivityClosedAt: '2026-07-01T00:00:00Z' } }),
      call({ lifecycle: { status: 'failed' }, drawdown: { providerTerminalStatus: 'blownup' } }),
      call({ lifecycle: { status: 'failed' }, drawdown: { verdict: 'breached' } }),
      call({ lifecycle: { status: 'failed' } }),
      call({ lifecycle: { status: 'active' } }),
      call({ lifecycle: { status: 'failed' }, drawdown: null }),
    ]
    for (const b of branches) {
      expect(b.limitation.length, b.cause).toBeGreaterThan(20)
      expect(b.headline.length, b.cause).toBeGreaterThan(10)
      expect(FAILURE_CAUSE_LABEL[b.cause]).toBeTruthy()
    }
  })

  it('survives a null drawdown assessment without throwing', () => {
    const r = call({ lifecycle: { status: 'failed' }, drawdown: null })
    expect(r.cause).toBe('undetermined')
  })
})

describe('resolveRuleContext', () => {
  it('resolves 25k to REAL 25k values, not the 50k fall-through', () => {
    const r = resolveRuleContext({
      accountSize: 25_000, style: 'track', billingStyle: 'standard',
      accountType: 'evaluation', usesEodDrawdown: false,
    })
    expect(r.profitTarget).toBe(1375)
    expect(r.maxDrawdown).toBe(1000)
  })

  it('takes drawdownType from the caller, NOT from the style table', () => {

    const grandfathered = resolveRuleContext({
      accountSize: 50_000, style: 'street', billingStyle: 'instant',
      accountType: 'funded', usesEodDrawdown: true,
    })
    const modern = resolveRuleContext({
      accountSize: 50_000, style: 'street', billingStyle: 'instant',
      accountType: 'funded', usesEodDrawdown: false,
    })
    expect(grandfathered.drawdownType).toBe('eod')
    expect(modern.drawdownType).toBe('trailing')
  })

  it('names the product the trader actually bought', () => {
    expect(productLabel('track', 'standard')).toBe('Gas')
    expect(productLabel('street', 'standard')).toBe('Electric')
    expect(productLabel('street', 'instant')).toBe('Diesel')
  })
})

describe('resolveBalanceContext', () => {
  it('computes net P&L, give-back and eval target progress', () => {
    const b = resolveBalanceContext({
      startingBalance: 50_000, currentBalance: 51_000, peakBalance: 52_000,
      profitTarget: 2750, isEvaluation: true,
    })
    expect(b.netPnl).toBe(1000)
    expect(b.givenBackFromPeak).toBe(1000)
    expect(b.targetProgressPct).toBeCloseTo(36.4, 1)
    expect(b.targetRemaining).toBe(1750)
  })

  it('does NOT quote a profit target on a funded account', () => {

    const b = resolveBalanceContext({
      startingBalance: 50_000, currentBalance: 48_000, peakBalance: 50_000,
      profitTarget: 2750, isEvaluation: false,
    })
    expect(b.targetProgressPct).toBeNull()
    expect(b.targetRemaining).toBeNull()
    expect(b.netPnl).toBe(-2000)
  })

  it('clears targetRemaining once the target is met', () => {
    const b = resolveBalanceContext({
      startingBalance: 50_000, currentBalance: 53_000, peakBalance: 53_000,
      profitTarget: 2750, isEvaluation: true,
    })
    expect(b.targetRemaining).toBeNull()
    expect(b.targetProgressPct).toBeGreaterThan(100)
  })

  it('returns nulls rather than a phantom zero when no balance is held', () => {

    const b = resolveBalanceContext({
      startingBalance: 50_000, currentBalance: null, peakBalance: null,
      profitTarget: 2750, isEvaluation: true,
    })
    expect(b.currentBalance).toBeNull()
    expect(b.netPnl).toBeNull()
    expect(b.givenBackFromPeak).toBeNull()
    expect(b.targetProgressPct).toBeNull()
  })
})

describe('daysSince', () => {
  it('counts whole days and tolerates junk', () => {
    expect(daysSince('2026-07-22T00:00:00Z', NOW)).toBe(10)
    expect(daysSince(null, NOW)).toBeNull()
    expect(daysSince('not-a-date', NOW)).toBeNull()
  })
})
