import { describe, expect, it } from 'vitest'

import {
  conductRuleOutcome,
  MEASURED_FAILURE_CONCLUSIVE_RULE_IDS,
} from '@/lib/payout-conduct-rule-outcome'
import {
  conductSeverityFails,
  resolvePayoutRulesVerdict,
  type PayoutRuleOutcome,
} from '@/lib/payout-rules-verdict'
import { type PayoutRuleId } from '@/lib/payout-verdict-binding'

const outcomeFor = (
  ruleId: PayoutRuleId,
  flag: { severity?: string; dataComplete?: boolean } | undefined,
): PayoutRuleOutcome => ({
  id: ruleId,
  ...conductRuleOutcome(ruleId, flag),
  kind: 'negative',
})

const pass = (id: PayoutRuleId): PayoutRuleOutcome =>
  ({ id, passed: true, verifiable: true })

describe('the carve-out list is deliberate and closed', () => {
  it('contains exactly mae_limit — extending it requires a measured-only severity proof', () => {
    expect(MEASURED_FAILURE_CONCLUSIVE_RULE_IDS).toEqual(['mae_limit'])
  })

  it('the helper agrees with conductSeverityFails on every severity — drift guard for the deliberate duplicate', () => {
    for (const severity of ['deny', 'terminate', 'warn', 'none', 'DENY', '', undefined, null]) {

      const viaHelper = !conductRuleOutcome('mae_limit', { severity, dataComplete: true }).passed
      expect(viaHelper, `severity=${String(severity)}`).toBe(conductSeverityFails(severity))
    }
  })
})

describe('mae_limit outcome construction', () => {
  it('INCIDENT SHAPE: severity deny + dataComplete false is failed AND verifiable', () => {

    expect(outcomeFor('mae_limit', { severity: 'deny', dataComplete: false }))
      .toMatchObject({ passed: false, verifiable: true })
  })

  it('terminate-level breach under incomplete coverage is equally conclusive', () => {
    expect(outcomeFor('mae_limit', { severity: 'terminate', dataComplete: false }))
      .toMatchObject({ passed: false, verifiable: true })
  })

  it('clean-so-far + incomplete coverage stays NOT EVALUATED — missing data never manufactures a breach', () => {
    expect(outcomeFor('mae_limit', { severity: 'none', dataComplete: false }))
      .toMatchObject({ passed: true, verifiable: false })
  })

  it('complete clean evidence passes verifiably', () => {
    expect(outcomeFor('mae_limit', { severity: 'none', dataComplete: true }))
      .toMatchObject({ passed: true, verifiable: true })
  })

  it('complete breached evidence fails verifiably', () => {
    expect(outcomeFor('mae_limit', { severity: 'deny', dataComplete: true }))
      .toMatchObject({ passed: false, verifiable: true })
  })

  it('a waived flag (severity reset to none by a powerup) is NOT resurrected by the carve-out', () => {

    expect(outcomeFor('mae_limit', { severity: 'none', dataComplete: false }))
      .toMatchObject({ passed: true })
    expect(outcomeFor('mae_limit', { severity: 'warn', dataComplete: false }))
      .toMatchObject({ passed: true, verifiable: false })
  })

  it('a missing flag entirely is a verifiable pass, as before', () => {
    expect(outcomeFor('mae_limit', undefined))
      .toMatchObject({ passed: true, verifiable: true })
  })
})

describe('scope honesty: the other conduct rules keep the incomplete-data shield', () => {
  it('doubling_down failed + incomplete stays unverifiable — the pattern is not monotone', () => {
    expect(outcomeFor('doubling_down', { severity: 'deny', dataComplete: false }))
      .toMatchObject({ passed: false, verifiable: false })
  })

  it('scheduled_event_pre_positioning terminate + incomplete stays unverifiable (known, deliberate)', () => {

    expect(outcomeFor('scheduled_event_pre_positioning', { severity: 'terminate', dataComplete: false }))
      .toMatchObject({ passed: false, verifiable: false })
  })
})

describe('composed with the resolver (the verdict the route persists)', () => {
  const eligibility = [
    pass('min_trading_days'), pass('min_winning_days'),
    pass('payout_cap'), pass('profit_share_limit'),
  ]

  it('INCIDENT REPLAY: proven breach + 2 unresolved positions DENIES and names mae_limit', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        ...eligibility,
        outcomeFor('mae_limit', { severity: 'deny', dataComplete: false }),
      ],
    })
    expect(verdict.verdict).toBe('DENY')
    if (verdict.verdict === 'DENY') {
      expect(verdict.failedRules).toContain('mae_limit')
    }
    expect(verdict.notEvaluated).not.toContain('mae_limit')
  })

  it('clean-but-incomplete MAE still APPROVES with mae_limit reported not evaluated', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        ...eligibility,
        outcomeFor('mae_limit', { severity: 'none', dataComplete: false }),
      ],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toContain('mae_limit')
  })

  it('complete clean evidence remains APPROVE with nothing unevaluated', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        ...eligibility,
        outcomeFor('mae_limit', { severity: 'none', dataComplete: true }),
      ],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toEqual([])
  })

  it('an unrelated failed-but-unverifiable negative rule remains non-denying', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        ...eligibility,
        outcomeFor('mae_limit', { severity: 'none', dataComplete: true }),
        outcomeFor('doubling_down', { severity: 'deny', dataComplete: false }),
      ],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toContain('doubling_down')
  })

  it('MAE deny + incomplete + a doubling warning can never compose into APPROVE', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        ...eligibility,
        outcomeFor('mae_limit', { severity: 'deny', dataComplete: false }),
        outcomeFor('doubling_down', { severity: 'warn', dataComplete: true }),
      ],
    })
    expect(verdict.verdict).toBe('DENY')
    if (verdict.verdict === 'DENY') {
      expect(verdict.failedRules).toEqual(['mae_limit'])
    }
  })
})
