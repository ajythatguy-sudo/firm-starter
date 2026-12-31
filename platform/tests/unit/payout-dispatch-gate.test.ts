import { describe, it, expect } from 'vitest'
import { enforcePayoutDispatchGate } from '@/lib/payout-ai-pipeline'

const payout = (aiEvalDecision: any) => ({
  id: 'p1',
  aiEvalDecision,
  aiEvalStatus: 'complete',
} as any)

describe('enforcePayoutDispatchGate — verdict allow-list (layer 1)', () => {
  it('refuses a never-evaluated (NULL) payout — conduct analysis never ran', async () => {
    const r = await enforcePayoutDispatchGate(payout(null))
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.gate).toBe('ai_not_evaluated'); expect(r.status).toBe(403) }
  })

  it('refuses undefined/empty verdict the same way', async () => {
    for (const v of [undefined, '', '   ']) {
      const r = await enforcePayoutDispatchGate(payout(v))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.gate).toBe('ai_not_evaluated')
    }
  })

  it('refuses every non-APPROVE verdict (DENY/REVIEW/legacy terminal)', async () => {
    for (const v of ['DENY', 'REVIEW', 'HOLD_VERIFICATION', 'DENY_AND_TERMINATE', 'FLAG_FOR_REVIEW']) {
      const r = await enforcePayoutDispatchGate(payout(v))
      expect(r.ok, `verdict ${v} must be blocked`).toBe(false)
      if (!r.ok) { expect(r.gate).toBe('ai_verdict'); expect(r.status).toBe(403) }
    }
  })

  it('normalizes case/whitespace — a lowercase "deny" still blocks', async () => {
    const r = await enforcePayoutDispatchGate(payout('  deny  '))
    expect(r.ok).toBe(false)
  })

  it('refuses a legacy approval without the current evidence contract', async () => {
    const r = await enforcePayoutDispatchGate(payout('APPROVE'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.gate).toBe('ai_approval_evidence_invalid')
  })

  it('refuses the retired APPROVE_WITH_WARNING alias', async () => {
    const r = await enforcePayoutDispatchGate(payout('APPROVE_WITH_WARNING'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.gate).toBe('ai_verdict')
  })

})
