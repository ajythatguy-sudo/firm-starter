import { describe, it, expect } from 'vitest'
import {
  fingerprintMessage, signatureForError,
  symptomSimilarity, pickBestLink, DEFAULT_LINK_THRESHOLD,
} from '@/lib/bug-report-linker'

describe('fingerprintMessage', () => {
  it('strips UUIDs', () => {
    const fp = fingerprintMessage('failed for user 550e8400-e29b-41d4-a716-446655440000')
    expect(fp).toContain('<UUID>')
    expect(fp).not.toContain('550e8400')
  })

  it('strips line numbers', () => {
    const fp = fingerprintMessage('error', 'at handler (src/lib/db.ts:3621:14)')
    expect(fp).toContain('src/lib/db.ts:<L>')
  })

  it('strips quoted strings', () => {
    const fp = fingerprintMessage('Cannot find user "abc-123"')
    expect(fp).toContain('<STR>')
  })

  it('redacts PII before fingerprinting', () => {
    const fp = fingerprintMessage('failed for user@example.com')
    expect(fp).toContain('[REDACTED_EMAIL]')
  })

  it('produces the same fingerprint for the same bug from different requests', () => {
    const a = fingerprintMessage(
      'Cannot read property "balance" of null',
      'at getBalance (src/lib/db.ts:3621:14)\n  at handler (src/app/api/accounts/stats/route.ts:88:12)',
    )
    const b = fingerprintMessage(
      'Cannot read property "balance" of null',
      'at getBalance (src/lib/db.ts:3621:18)\n  at handler (src/app/api/accounts/stats/route.ts:91:12)',
    )
    expect(a).toBe(b)
  })
})

describe('signatureForError', () => {
  it('produces a stable 64-char hex signature', () => {
    const sig = signatureForError({
      errorClass: 'TypeError',
      message: 'cannot read x of null',
      filePath: 'src/lib/db.ts',
      line: 100,
    })
    expect(sig).toMatch(/^[a-f0-9]{64}$/)
  })

  it('same input → same signature (deterministic)', () => {
    const a = signatureForError({ errorClass: 'X', message: 'y', filePath: 'a.ts', line: 1 })
    const b = signatureForError({ errorClass: 'X', message: 'y', filePath: 'a.ts', line: 1 })
    expect(a).toBe(b)
  })

  it('different files → different signatures', () => {
    const a = signatureForError({ errorClass: 'X', message: 'y', filePath: 'a.ts' })
    const b = signatureForError({ errorClass: 'X', message: 'y', filePath: 'b.ts' })
    expect(a).not.toBe(b)
  })
})

describe('symptomSimilarity', () => {
  it('1.0 for identical strings', () => {
    expect(symptomSimilarity('payouts page broken', 'payouts page broken')).toBe(1)
  })

  it('high for symptoms describing the same bug', () => {
    const score = symptomSimilarity(
      'payouts page shows zero trading days after my payout was denied',
      'after denial my trading days didnt reset on the payouts page',
    )
    expect(score).toBeGreaterThan(0.3)
  })

  it('low for unrelated symptoms', () => {
    const score = symptomSimilarity(
      'payouts page broken',
      'kyc verification stuck',
    )
    expect(score).toBeLessThan(0.2)
  })

  it('ignores stopwords', () => {
    const score = symptomSimilarity('the the the broken broken', 'the broken')
    expect(score).toBe(1)
  })
})

describe('pickBestLink', () => {
  const candidates = [
    {
      errorReportId: 1,
      signature: 'aaa',
      message: 'TypeError: Cannot read property balance of null',
      stack: 'at getBalance (src/lib/db.ts:3621)',
      status: 'open',
    },
    {
      errorReportId: 2,
      signature: 'bbb',
      message: 'KYC verification queue timeout',
      stack: 'at verifyKyc (src/lib/kyc.ts:42)',
      status: 'open',
    },
  ]

  it('matches a relevant symptom to the right error_report', () => {
    const result = pickBestLink(
      'my balance is showing as null on the dashboard',
      candidates,
      0.1,
    )
    expect(result.matched?.errorReportId).toBe(1)
  })

  it('returns null below threshold', () => {
    const result = pickBestLink(
      'something completely unrelated about giveaway',
      candidates,
      0.5,
    )
    expect(result.matched).toBeNull()
  })

  it('uses default threshold when none provided', () => {
    expect(DEFAULT_LINK_THRESHOLD).toBeGreaterThan(0)
    expect(DEFAULT_LINK_THRESHOLD).toBeLessThan(1)
  })
})
