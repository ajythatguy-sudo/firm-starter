import { readFileSync } from 'fs'
import { describe, expect, it, vi } from 'vitest'

import { fireFencedVolReset } from '@/lib/payout-vol-reset'

const deps = (over: Partial<Parameters<typeof fireFencedVolReset>[0]> = {}) => ({
  payoutId: 'p1',
  volAccountId: 'VOL-1',
  claim: vi.fn().mockResolvedValue('claimed' as const),
  reset: vi.fn().mockResolvedValue({ success: true }),
  commit: vi.fn().mockResolvedValue(true),
  ...over,
})

describe('the vendor call is impossible without a successful claim', () => {
  it('already_attempted → vendor NOT called', async () => {
    const d = deps({ claim: vi.fn().mockResolvedValue('already_attempted' as const) })
    const r = await fireFencedVolReset(d)
    expect(r).toEqual({ outcome: 'not_claimed', detail: 'already_attempted' })
    expect(d.reset).not.toHaveBeenCalled()
  })

  it('claim error → vendor NOT called (an unrecorded Reset is unrecoverable)', async () => {
    const d = deps({ claim: vi.fn().mockResolvedValue('error' as const) })
    const r = await fireFencedVolReset(d)
    expect(r.outcome).toBe('not_claimed')
    expect(d.reset).not.toHaveBeenCalled()
  })

  it('the claim is written BEFORE the vendor call', async () => {
    const order: string[] = []
    const d = deps({
      claim: vi.fn().mockImplementation(async () => { order.push('claim'); return 'claimed' as const }),
      reset: vi.fn().mockImplementation(async () => { order.push('reset'); return { success: true } }),
    })
    await fireFencedVolReset(d)
    expect(order).toEqual(['claim', 'reset'])
  })
})

describe('terminal states are checked, never assumed', () => {
  it('success + landed commit → reset_confirmed', async () => {
    const d = deps()
    const r = await fireFencedVolReset(d)
    expect(r.outcome).toBe('reset_confirmed')
    expect(d.commit).toHaveBeenCalledWith('p1', { status: 'verified' })
  })

  it('THE REGRESSION: success + LOST commit is an alarm, not a success', async () => {

    const d = deps({ commit: vi.fn().mockResolvedValue(false) })
    const r = await fireFencedVolReset(d)
    expect(r.outcome).toBe('applied_unrecorded')
  })

  it('vendor refusal leaves the claim for the sweep — no commit written', async () => {
    const d = deps({ reset: vi.fn().mockResolvedValue({ success: false, message: 'maintenance' }) })
    const r = await fireFencedVolReset(d)
    expect(r).toEqual({ outcome: 'vendor_refused', detail: 'maintenance' })
    expect(d.commit).not.toHaveBeenCalled()
  })

  it('a thrown vendor call is UNKNOWN — no commit, row stays attempted-unconfirmed', async () => {

    const d = deps({ reset: vi.fn().mockRejectedValue(new Error('socket hang up')) })
    const r = await fireFencedVolReset(d)
    expect(r.outcome).toBe('unknown_outcome')
    expect(d.commit).not.toHaveBeenCalled()
  })

  it('exactly ONE vendor attempt — the helper never retries', async () => {
    const d = deps({ reset: vi.fn().mockRejectedValue(new Error('timeout')) })
    await fireFencedVolReset(d)
    expect(d.reset).toHaveBeenCalledTimes(1)
  })
})

describe('the route wires the fence, and the flag governs the request path', () => {
  const src = () => readFileSync(new URL('../../src/app/api/payouts/route.ts', import.meta.url), 'utf8')

  it('the legacy fire-and-forget writer is gone from the submit path', () => {
    expect(src()).not.toContain('setPayoutVolResetFired')
  })

  it('the submit path is gated on auto_vol_reset_enabled, fail-safe to OFF', () => {
    const s = src()
    expect(s).toContain('auto_vol_reset_enabled')

    expect(s).toMatch(/catch \{ autoResetEnabled = false \}/)
  })

  it('the vendor call goes through fireFencedVolReset with the real CAS helpers', () => {
    const s = src()
    expect(s).toContain('fireFencedVolReset({')
    expect(s).toContain('claim: beginPayoutVolResetAttempt')
    expect(s).toContain('commit: commitPayoutVolResetFired')

    expect(s).not.toMatch(/await volumetrica\.resetTradingAccount/)
  })
})
