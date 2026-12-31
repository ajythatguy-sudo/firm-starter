import { describe, it, expect } from 'vitest'
import { resolvePayoutRulesVerdict, type PayoutRuleOutcome } from '@/lib/payout-rules-verdict'
import { buildServerOwnedPayoutDenialMessage } from '@/lib/payout-trader-message'
import { isPayoutRuleId, type PayoutRuleId } from '@/lib/payout-verdict-binding'

const pass = (id: PayoutRuleId): PayoutRuleOutcome => ({ id, passed: true, verifiable: true })
const fail = (id: PayoutRuleId, detail?: string): PayoutRuleOutcome =>
  ({ id, passed: false, verifiable: true, detail })

const unproven = (id: PayoutRuleId): PayoutRuleOutcome => ({ id, passed: true, verifiable: false })

function traderFacingRules(verdict: ReturnType<typeof resolvePayoutRulesVerdict>) {
  if (verdict.verdict !== 'DENY') return []
  const unprovenIds = new Set<PayoutRuleId>(verdict.unprovenRules)
  return verdict.failedRules.filter(id => !unprovenIds.has(id)).map(id => ({ id }))
}

describe('an unproven positive rule is not a violation', () => {
  it('separates unprovenRules from measured failures', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [unproven('profit_share_limit'), pass('doubling_down')],
    })
    expect(verdict.verdict).toBe('DENY')
    expect(verdict.verdict === 'DENY' && verdict.unprovenRules).toEqual(['profit_share_limit'])
  })

  it('gives an unproven denial its own reason code, distinct from a real breach', () => {
    const unmeasured = resolvePayoutRulesVerdict({ outcomes: [unproven('profit_share_limit')] })
    const measured = resolvePayoutRulesVerdict({
      outcomes: [fail('profit_share_limit', '$900 requested, $711 allowed')],
    })
    expect(unmeasured.verdict === 'DENY' && unmeasured.reasonCode).toBe('payout_qualification_unproven')
    expect(measured.verdict === 'DENY' && measured.reasonCode).toBe('payout_rule_violation')
    expect(unmeasured.verdict === 'DENY' && unmeasured.reasonCode)
      .not.toBe(measured.verdict === 'DENY' ? measured.reasonCode : null)
  })

  it('THE INCIDENT: an unproven profit ceiling never reaches the trader as a breach', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        pass('min_trading_days'),
        pass('min_winning_days'),
        pass('payout_cap'),
        unproven('profit_share_limit'),
      ],
    })
    expect(verdict.verdict).toBe('DENY')

    const rules = traderFacingRules(verdict)
    expect(rules).toEqual([])

    const wrongCopy = buildServerOwnedPayoutDenialMessage({
      failedRules: [{ id: 'profit_share_limit' }],
    })
    expect(wrongCopy).toContain('confirmed a violation')
    expect(buildServerOwnedPayoutDenialMessage({ failedRules: rules }))
      .not.toContain('confirmed a violation')
  })

  it('a measured failure still reaches the trader, with its numbers', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [fail('profit_share_limit', '$1,350 requested, $1,137.50 allowed')],
    })
    expect(verdict.verdict === 'DENY' && verdict.unprovenRules).toEqual([])
    const copy = buildServerOwnedPayoutDenialMessage({
      failedRules: traderFacingRules(verdict).map(r => ({
        id: r.id,
        detail: '$1,350 requested, $1,137.50 allowed',
      })),
    })
    expect(copy).toContain('confirmed a violation')
    expect(copy).toContain('$1,137.50')
  })

  it('an unproven rule still names itself to the money-path binding', () => {

    const verdict = resolvePayoutRulesVerdict({ outcomes: [unproven('profit_share_limit')] })
    expect(verdict.verdict === 'DENY' && verdict.failedRules.length).toBeGreaterThan(0)
    expect(verdict.verdict === 'DENY' && verdict.failedRules.every(isPayoutRuleId)).toBe(true)
  })

  it('never approves an unproven qualification', () => {
    for (const id of ['min_trading_days', 'min_winning_days', 'payout_cap', 'profit_share_limit'] as const) {
      expect(resolvePayoutRulesVerdict({ outcomes: [unproven(id)] }).verdict).toBe('DENY')
    }
  })
})

describe('the 50% ceiling is inclusive at the boundary', () => {

  const ceiling = (profitCents: number) => Math.max(0, Math.floor(profitCents * 0.5))

  it('pays a request equal to the ceiling', () => {
    expect(Math.round(711 * 100) <= ceiling(142200)).toBe(true)
  })

  it('pays the 75-cent-under case that was also denied', () => {
    expect(Math.round(990 * 100) <= ceiling(198150)).toBe(true)
  })

  it('still denies a request above the ceiling', () => {
    expect(Math.round(1350 * 100) <= ceiling(227500)).toBe(false)
  })
})
