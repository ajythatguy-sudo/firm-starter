import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import {
  verifyPayoutApprovalPin,
  PAYOUT_APPROVAL_PIN_HEADER,
} from '@/lib/payout-approval-pin'

function req(pin?: string | null): NextRequest {
  const headers = new Headers()
  if (typeof pin === 'string') headers.set(PAYOUT_APPROVAL_PIN_HEADER, pin)
  return { headers } as unknown as NextRequest
}

const REAL = 'test-pin-not-the-production-one'

describe('verifyPayoutApprovalPin', () => {
  const prior = process.env.PAYOUT_APPROVAL_PIN

  beforeEach(() => {
    process.env.PAYOUT_APPROVAL_PIN = REAL
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    if (prior === undefined) delete process.env.PAYOUT_APPROVAL_PIN
    else process.env.PAYOUT_APPROVAL_PIN = prior
    vi.restoreAllMocks()
  })

  it('allows the action when the PIN matches exactly', () => {
    expect(verifyPayoutApprovalPin(req(REAL))).toBeNull()
  })

  it('tolerates surrounding whitespace (operators paste, and a trailing space must not lock them out)', () => {
    expect(verifyPayoutApprovalPin(req(`  ${REAL}  `))).toBeNull()
  })

  it('refuses a wrong PIN with 403', () => {
    const f = verifyPayoutApprovalPin(req('0000'))
    expect(f?.gate).toBe('payout_pin_invalid')
    expect(f?.status).toBe(403)
  })

  it('refuses a missing header with 403', () => {
    const f = verifyPayoutApprovalPin(req())
    expect(f?.gate).toBe('payout_pin_required')
    expect(f?.status).toBe(403)
  })

  it('refuses a blank/whitespace-only PIN rather than treating it as absent-but-fine', () => {
    expect(verifyPayoutApprovalPin(req('   '))?.gate).toBe('payout_pin_required')
    expect(verifyPayoutApprovalPin(req(''))?.gate).toBe('payout_pin_required')
  })

  it('is not fooled by a prefix of the real PIN', () => {
    expect(verifyPayoutApprovalPin(req(REAL.slice(0, -1)))?.gate).toBe('payout_pin_invalid')
    expect(verifyPayoutApprovalPin(req(REAL + 'x'))?.gate).toBe('payout_pin_invalid')
  })

  it('FAILS CLOSED when PAYOUT_APPROVAL_PIN is unset — never falls through to allow', () => {
    delete process.env.PAYOUT_APPROVAL_PIN
    const f = verifyPayoutApprovalPin(req(REAL))
    expect(f).not.toBeNull()
    expect(f?.gate).toBe('payout_pin_not_configured')
    expect(f?.status).toBe(503)
  })

  it('FAILS CLOSED when PAYOUT_APPROVAL_PIN is blank — a cleared var must not disable the gate', () => {
    process.env.PAYOUT_APPROVAL_PIN = '   '
    expect(verifyPayoutApprovalPin(req('   '))?.gate).toBe('payout_pin_not_configured')
  })

  it('never leaks the PIN in an error message', () => {
    for (const f of [
      verifyPayoutApprovalPin(req('0000')),
      verifyPayoutApprovalPin(req()),
    ]) {
      expect(f!.error).not.toContain(REAL)
    }
    delete process.env.PAYOUT_APPROVAL_PIN
    expect(verifyPayoutApprovalPin(req(REAL))!.error).not.toContain(REAL)
  })

  it('never logs the submitted PIN (a near-miss would leak the secret to log readers)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const nearMiss = REAL.slice(0, -1) + 'Z'
    verifyPayoutApprovalPin(req(nearMiss))
    for (const call of warn.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(nearMiss)
    }
  })
})
