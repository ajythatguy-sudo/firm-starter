import { describe, expect, it } from 'vitest'
import {
  validateCurrentNotice,
  MANUAL_ADMIN_DENIAL_REASON_CODE,
} from '@/lib/payout-customer-notice-outbox'

const account: any = {
  id: 'acct-1',
  provider: 'volumetrica',
  volumetricaAccountId: 'VOL-1',
  externalAccountId: null,
  externalUserId: null,
}

function manualDenialPayout(over: Record<string, unknown> = {}): any {
  return {
    id: 'payout-1',
    accountId: 'acct-1',
    status: 'rejected',
    provider: 'volumetrica',
    aiEvalStatus: null,
    aiEvalDecision: null,
    aiEvalReasonCode: null,
    aiEvalMessage: null,
    aiEvalGeneration: null,
    tradeDataSnapshot: { provider: 'volumetrica' },
    ...over,
  }
}

function notice(over: Record<string, unknown> = {}): any {
  return {
    payoutRequestId: 'payout-1',
    evalGeneration: 1,
    noticeType: 'rejected_generic',
    status: 'pending',
    reasonCode: MANUAL_ADMIN_DENIAL_REASON_CODE,
    customerMessage: 'Denied — the account did not meet the minimum trading days.',
    ...over,
  }
}

const binding = (payout: any, n: any = notice()): any =>
  ({ payout, account, notice: n, hasDispatchCommand: false, manualAuthority: null })

describe('a manual admin denial passes the delivery gate', () => {
  it('is accepted even though the payout was never AI-evaluated', () => {
    const n = notice()

    expect(validateCurrentNotice(n, binding(manualDenialPayout(), n))).toEqual({ ok: true })
  })

  it('is accepted when an evaluation exists but disagrees with the notice code', () => {

    const n = notice()
    const p = manualDenialPayout({
      aiEvalStatus: 'complete',
      aiEvalDecision: 'APPROVE',
      aiEvalReasonCode: 'clean',
    })
    expect(validateCurrentNotice(n, binding(p, n))).toEqual({ ok: true })
  })
})

describe('the manual branch keeps every carve-out the AI branch has', () => {
  it('refuses once the payout is no longer rejected', () => {
    const n = notice()
    const out = validateCurrentNotice(n, binding(manualDenialPayout({ status: 'approved' }), n))
    expect(out.ok).toBe(false)
  })

  it('stays silent on a confirmed-fraud denial', () => {
    const n = notice()
    const p = manualDenialPayout({ aiEvalReasonCode: 'fraud_confirmed' })
    const out = validateCurrentNotice(n, binding(p, n))
    expect(out.ok).toBe(false)
  })

  it('refuses an empty customer message rather than mailing a blank denial', () => {
    const n = notice({ customerMessage: '   ' })
    const out = validateCurrentNotice(n, binding(manualDenialPayout(), n))
    expect(out.ok).toBe(false)
  })

  it('refuses when provider attribution is conflicted', () => {

    const n = notice()
    const conflicted = { ...account, externalAccountId: 'WC-1' }
    const out = validateCurrentNotice(n, {
      payout: manualDenialPayout(),
      account: conflicted,
      notice: n,
      hasDispatchCommand: false,
      manualAuthority: null,
    } as any)
    expect(out.ok).toBe(false)
  })
})
