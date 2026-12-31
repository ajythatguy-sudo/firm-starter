import { describe, expect, it } from 'vitest'

import {
  classifyWisePaidRailEvidence,
  parseWiseRecipientEmail,
} from '@/lib/payout-paid-reconciliation'

describe('paid Wise rail reconciliation', () => {
  it.each([
    {
      name: 'provider-confirmed sent transfer',
      evidence: { wiseTransferId: 'transfer-1', wiseSendStatus: 'outgoing_payment_sent' },
      classification: 'provider_confirmed_sent',
      providerConfirmed: true,
    },
    {
      name: 'cancelled provider transfer',
      evidence: { wiseTransferId: 'transfer-2', wiseSendStatus: 'cancelled' },
      classification: 'provider_terminal_not_sent',
      providerConfirmed: false,
    },
    {
      name: 'refunded provider transfer',
      evidence: { wiseTransferId: 'transfer-3', wiseSendStatus: 'funds_refunded' },
      classification: 'provider_terminal_not_sent',
      providerConfirmed: false,
    },
    {
      name: 'charged-back provider transfer',
      evidence: { wiseTransferId: 'transfer-4', wiseSendStatus: 'charged_back' },
      classification: 'provider_terminal_not_sent',
      providerConfirmed: false,
    },
    {
      name: 'ambiguous failed marker after transfer creation',
      evidence: { wiseTransferId: 'transfer-5', wiseSendStatus: 'failed' },
      classification: 'provider_state_unresolved',
      providerConfirmed: false,
    },
    {
      name: 'transfer with missing provider state',
      evidence: { wiseTransferId: 'transfer-6', wiseSendStatus: null },
      classification: 'provider_state_unresolved',
      providerConfirmed: false,
    },
    {
      name: 'non-terminal transfer',
      evidence: { wiseTransferId: 'transfer-7', wiseSendStatus: 'processing' },
      classification: 'provider_state_unresolved',
      providerConfirmed: false,
    },
    {
      name: 'definitive pre-transfer failure',
      evidence: { wiseExecutionAttemptId: 'attempt-1', wiseSendStatus: 'failed' },
      classification: 'pre_transfer_failed',
      providerConfirmed: false,
    },
    {
      name: 'local attempt missing provider cursor',
      evidence: { wiseExecutionAttemptId: 'attempt-2', wiseSendStatus: null },
      classification: 'provider_state_unresolved',
      providerConfirmed: false,
    },
    {
      name: 'no provider evidence',
      evidence: {},
      classification: 'no_provider_evidence',
      providerConfirmed: false,
    },
    {
      name: 'success status without transfer identity',
      evidence: { wiseSendStatus: 'outgoing_payment_sent' },
      classification: 'inconsistent_local_evidence',
      providerConfirmed: false,
    },
    {
      name: 'cancelled status without transfer identity',
      evidence: { wiseSendStatus: 'cancelled' },
      classification: 'inconsistent_local_evidence',
      providerConfirmed: false,
    },
    {
      name: 'unowned failed marker',
      evidence: { wiseSendStatus: 'failed' },
      classification: 'inconsistent_local_evidence',
      providerConfirmed: false,
    },
  ] as const)('$name', ({ evidence, classification, providerConfirmed }) => {
    const result = classifyWisePaidRailEvidence(evidence)
    expect(result.classification).toBe(classification)
    expect(result.providerConfirmed).toBe(providerConfirmed)
    expect(result.requiresReconciliation).toBe(!providerConfirmed)
  })

  it('normalizes current and legacy wrapped Wise recipient emails', () => {
    expect(parseWiseRecipientEmail({ email: '  Trader@Example.COM ' }))
      .toBe('trader@example.com')
    expect(parseWiseRecipientEmail({
      value: JSON.stringify({ email: 'Legacy@Example.com' }),
    })).toBe('legacy@example.com')
    expect(parseWiseRecipientEmail(JSON.stringify({ wise_email: 'old@example.com' })))
      .toBe('old@example.com')
    expect(parseWiseRecipientEmail(JSON.stringify(JSON.stringify({
      email: '\tDouble@Example.com\u00a0',
    })))).toBe('double@example.com')
    expect(parseWiseRecipientEmail({ value: '{not json' })).toBeNull()
    expect(parseWiseRecipientEmail({})).toBeNull()
  })
})
