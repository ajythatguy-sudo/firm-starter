import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildRequestPayoutCapBasis,
  resolveRequestBoundPayoutCapBasis,
  toPayoutCapBasisProof,
} from '@/lib/payout-cap-proof'

const BOUNDARY = '2026-08-20T12:00:00.000Z'

function basisAt(capturedAt: string) {
  return buildRequestPayoutCapBasis({
    capturedAt,
    accountId: 'acc-1',
    requestAmountUsd: 500,
    accountSize: 50000,
    accountStyle: 'street',
    splitBasisAt: '2026-07-01T00:00:00.000Z',
    legacyMigrationBonus: false,
  })
}

function resolveAgainstBoundary(capturedAt: string, requestCreatedAt: string) {
  const built = basisAt(capturedAt)
  expect(built.exact).toBe(true)
  const proof = toPayoutCapBasisProof(built)
  expect(proof).not.toBeNull()
  return resolveRequestBoundPayoutCapBasis({
    snapshot: { payoutCapBasis: proof },
    expectedAccountId: 'acc-1',
    expectedRequestAmountUsd: 500,
    expectedRequestCreatedAt: requestCreatedAt,
  })
}

describe('cap basis vs request boundary ordering', () => {
  it('REPRODUCES the outage: a basis captured after the boundary is refused', () => {

    const res = resolveAgainstBoundary('2026-08-20T12:00:00.004Z', BOUNDARY)
    expect(res.exact).toBe(false)
    expect((res as any).reason).toBe('basis_timestamp_after_request')
  })

  it('accepts a basis stamped exactly AT the boundary — the fix', () => {
    const res = resolveAgainstBoundary(BOUNDARY, BOUNDARY)
    expect(res.exact).toBe(true)
  })

  it('still accepts a basis captured before the boundary (the non-WC path)', () => {
    const res = resolveAgainstBoundary('2026-08-20T11:59:59.000Z', BOUNDARY)
    expect(res.exact).toBe(true)
  })
})

describe('the submit route binds the basis to the request boundary', () => {
  const route = readFileSync('src/app/api/payouts/route.ts', 'utf8')

  it('stamps capturedAt at the WealthCharts boundary when one exists', () => {

    expect(route).toContain(
      'capturedAt: wcRiskResetV2RequestBoundary ?? new Date().toISOString()',
    )
  })

  it('still derives the request boundary from that same fence', () => {

    expect(route).toContain('wcRiskResetV2RequestBoundary == null')
    expect(route).toContain(': wcRiskResetV2RequestBoundary')
  })
})
