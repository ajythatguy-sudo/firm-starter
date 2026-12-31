import { describe, expect, it } from 'vitest'

import {
  classifyPayoutFraud,
  isConfirmedFraudReasonCode,
} from '@/lib/payout-fraud-disposition'

describe('classifyPayoutFraud', () => {
  it.each([
    ['fraud_blocklist', { integritySignals: [{ type: 'fraud_blocklist', hold: true }] }],
    ['exact shared payout destination', { integritySignals: [{ type: 'multi_account_payment_method', hold: true }] }],
    ['purchase block', { accountSignals: ['purchase_blocked'] }],
    ['chargeback', { accountSignals: ['chargeback_order'] }],
    ['processor chargeback', { accountSignals: ['processor_chargeback'] }],
    ['shared-bank ring', { sharedPayoutDestination: true }],
  ])('classifies %s as a confirmed denial', (_label, input) => {
    const result = classifyPayoutFraud(input as any)
    expect(result.disposition).toBe('deny')
    expect(result.reasonCode).toBe('fraud_confirmed')
    expect(result.customerMessage).toContain('payout request was denied')
    expect(result.customerMessage).not.toMatch(/user[_ -]?id|endpoint|signal|routing|account number/i)
  })

  it.each([
    ['name mismatch', { integritySignals: [{ type: 'payment_name_mismatch', hold: true }] }],
    ['shared address', { integritySignals: [{ type: 'multi_account_address', hold: true }] }],
    ['copy similarity', { copyTradeSimilarity: true }],
    ['soft awareness flag', { accountSignals: ['awareness_flag'] }],
    ['ordinary refund record', { accountSignals: ['refunded_order'] }],
  ])('keeps %s as non-blocking audit context', (_label, input) => {
    expect(classifyPayoutFraud(input as any)).toMatchObject({
      disposition: 'none',
      reasonCode: null,
      customerMessage: null,
    })
    expect(classifyPayoutFraud(input as any).reviewSignals.length).toBeGreaterThan(0)
  })

  it('does not relabel an owner-email mismatch as confirmed fraud', () => {
    expect(classifyPayoutFraud({
      integritySignals: [{ type: 'wise_email_mismatch', hold: true }],
    })).toMatchObject({
      disposition: 'none',
      reasonCode: null,
      confirmedSignals: [],
      customerMessage: null,
    })
  })

  it('keeps a failed lookup data-unverifiable and does not fabricate fraud', () => {
    expect(classifyPayoutFraud({ dataUnverifiable: true })).toMatchObject({
      disposition: 'data_unverifiable',
      reasonCode: 'fraud_data_unverifiable',
      confirmedSignals: [],
      customerMessage: null,
    })
  })

  it('names the failing checks in the data-unverifiable adminSummary (deduped and trimmed)', () => {
    const result = classifyPayoutFraud({
      dataUnverifiable: true,
      unverifiableChecks: ['copy_trade_screen', '  identity_overlap ', 'copy_trade_screen', '', '   '],
    })
    expect(result.disposition).toBe('data_unverifiable')
    expect(result.adminSummary).toBe(
      'Fraud/integrity check(s) could not be verified: copy_trade_screen, identity_overlap.',
    )
    expect(result.customerMessage).toBeNull()
  })

  it('falls back to the generic data-unverifiable copy when no check names are supplied', () => {
    expect(classifyPayoutFraud({ dataUnverifiable: true, unverifiableChecks: [] }).adminSummary).toBe(
      'One or more fraud/integrity checks could not be verified.',
    )
  })

  it('does not let an unrelated failed lookup soften independently confirmed fraud', () => {
    expect(classifyPayoutFraud({
      accountSignals: ['chargeback_order'],
      dataUnverifiable: true,
    }).disposition).toBe('deny')
  })

  it('ignores non-holding informational integrity signals', () => {
    expect(classifyPayoutFraud({
      integritySignals: [{ type: 'awareness_flag', hold: false }],
    }).disposition).toBe('none')
  })

  it('recognizes only the typed persisted confirmed-fraud reason code', () => {
    expect(isConfirmedFraudReasonCode('fraud_confirmed')).toBe(true)
    expect(isConfirmedFraudReasonCode('Fraud detected in prose')).toBe(false)
    expect(isConfirmedFraudReasonCode(null)).toBe(false)
  })
})
