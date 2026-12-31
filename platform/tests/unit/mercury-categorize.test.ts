import { describe, it, expect } from 'vitest'
import { categorizeTransaction } from '@/lib/mercury-categorize'

const debit = (counterpartyName: string, extra: { mercuryCategory?: string; kind?: string } = {}) =>
  categorizeTransaction({ amount: -100, counterpartyName, ...extra })

const credit = (counterpartyName: string) =>
  categorizeTransaction({ amount: 100, counterpartyName })

describe('software/infra/insurance vendors → other (not payouts/ads)', () => {
  it('Anthropic debit → other', () => {
    expect(debit('Anthropic')).toBe('other')
  })

  it('Vercel debit → other', () => {
    expect(debit('Vercel')).toBe('other')
  })

  it('Fly.io debit → other', () => {
    expect(debit('Fly.io')).toBe('other')
  })

  it('Google Workspace debit → other (beats the google-llc ads fallback)', () => {
    expect(debit('Google Workspace')).toBe('other')
  })

  it('AUTHNET GATEWAY debit with advertising auto-category → other (not ads)', () => {
    expect(debit('AUTHNET GATEWAY', { mercuryCategory: 'advertising' })).toBe('other')
  })
})

describe('Wise = international trader-payout rail → payouts', () => {
  it('WISE US INC debit → payouts (INC suffix must not null it)', () => {
    expect(debit('WISE US INC')).toBe('payouts')
  })

  it('WISE INC debit → payouts', () => {
    expect(debit('WISE INC')).toBe('payouts')
  })
})

describe('internal Mercury self-transfers vs real Mercury income', () => {
  it('Mercury Credit debit (IO-card autopay) → other, not payouts', () => {
    expect(debit('Mercury Credit')).toBe('other')
  })

  it('Mercury IO Cashback credit → other (credits are always other)', () => {
    expect(credit('Mercury IO Cashback')).toBe('other')
  })

  it('MERCURY TECHNOLO credit → other (real external credit)', () => {
    expect(credit('MERCURY TECHNOLO')).toBe('other')
  })
})

describe('existing buckets unchanged', () => {
  it('plain Google debit with advertising auto-category → ads', () => {
    expect(debit('Google', { mercuryCategory: 'advertising' })).toBe('ads')
  })

  it('Facebook debit → ads', () => {
    expect(debit('Facebook')).toBe('ads')
  })

  it('Devexperts Inc. debit → volumetrica', () => {
    expect(debit('Devexperts Inc.')).toBe('volumetrica')
  })

  it('Tradium Inc debit → tradesea', () => {
    expect(debit('Tradium Inc')).toBe('tradesea')
  })

  it('MENTOM debit → other (chargebacks must not look like payouts)', () => {
    expect(debit('MENTOM')).toBe('other')
  })

  it('person-name debit → payouts', () => {
    expect(debit('John Smith')).toBe('payouts')
  })

  it('externalTransfer with bank-ish counterparty → payouts', () => {
    expect(debit('JPMORGAN CHASE BANK NA', { kind: 'externalTransfer' })).toBe('payouts')
  })

  it('unknown business with suffix → null (admin reviews)', () => {
    expect(debit('Acme Holdings LLC')).toBe(null)
  })
})
