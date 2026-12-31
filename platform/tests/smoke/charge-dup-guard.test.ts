import { describe, it, expect, vi, beforeEach } from 'vitest'

let store: Map<string, { count: number; firstAttempt: number }>
let failNextQuery = false

vi.mock('@vercel/postgres', () => ({
  sql: {

    query: vi.fn(async (text: string, params: any[] = []) => {
      if (failNextQuery) {
        failNextQuery = false
        throw new Error('simulated DB hiccup')
      }
      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('INSERT INTO rate_limits') && t.includes('RETURNING count')) {
        const [key, windowMs] = params as [string, number]
        const now = Date.now()
        const existing = store.get(key)
        let count: number
        if (!existing || now - existing.firstAttempt >= windowMs) {
          count = 1
          store.set(key, { count, firstAttempt: now })
        } else {
          count = existing.count + 1
          store.set(key, { count, firstAttempt: existing.firstAttempt })
        }
        return { rows: [{ count }], rowCount: 1 }
      }

      if (t.startsWith('DELETE FROM rate_limits WHERE key = $1')) {
        const [key] = params as [string]
        store.delete(key)
        return { rows: [], rowCount: 1 }
      }

      return { rows: [], rowCount: 0 }
    }),
  },
}))

import { claimRateSlot, clearRateSlot } from '@/lib/db'
import { claimChargeDup, releaseChargeDup, CHARGE_DUP_WINDOW_MS } from '@/lib/rate-limit'

const EMAIL = 'ops@example.test'
const SIG = 'standard_50k|50k|street|wealthcharts|9500||s1'

beforeEach(() => {
  store = new Map()
  failNextQuery = false
})

describe('claimRateSlot / clearRateSlot — atomic single-claim counter', () => {
  it('first claim returns 1, second returns 2 (a duplicate is detectable)', async () => {
    expect(await claimRateSlot('k', 60_000)).toBe(1)
    expect(await claimRateSlot('k', 60_000)).toBe(2)
    expect(await claimRateSlot('k', 60_000)).toBe(3)
  })

  it('clearRateSlot releases the key so the next claim starts fresh', async () => {
    expect(await claimRateSlot('k', 60_000)).toBe(1)
    await clearRateSlot('k')
    expect(await claimRateSlot('k', 60_000)).toBe(1)
  })

  it('an expired window resets the count to 1', async () => {
    expect(await claimRateSlot('k', 60_000)).toBe(1)

    store.set('k', { count: 5, firstAttempt: Date.now() - 120_000 })
    expect(await claimRateSlot('k', 60_000)).toBe(1)
  })

  it('fails OPEN (returns 1) on a DB error — never blocks a paid checkout', async () => {
    failNextQuery = true
    expect(await claimRateSlot('k', 60_000)).toBe(1)
  })
})

describe('claimChargeDup — pre-charge duplicate-charge gate', () => {
  it('lets the FIRST charge through (returns null)', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
  })

  it('BLOCKS an identical re-submit within the window (409)', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
    const blocked = await claimChargeDup(EMAIL, SIG)
    expect(blocked).not.toBeNull()
    expect(blocked!.status).toBe(409)
    const body = await blocked!.json()
    expect(body.code).toBe('duplicate_charge_blocked')
  })

  it('does NOT block a genuinely different cart (different signature)', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
    expect(await claimChargeDup(EMAIL, 'standard_100k|100k|street|wealthcharts|19000||s1')).toBeNull()
  })

  it('does NOT block a different buyer with the same cart', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
    expect(await claimChargeDup('someone.else@example.com', SIG)).toBeNull()
  })

  it('after a decline release, the buyer can retry the same cart immediately', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
    await releaseChargeDup(EMAIL, SIG)
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
  })

  it('normalizes the email so casing/whitespace cannot dodge the guard', async () => {
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
    const blocked = await claimChargeDup('  ops@example.test ', SIG)
    expect(blocked).not.toBeNull()
    expect(blocked!.status).toBe(409)
  })

  it('fails OPEN — a DB hiccup never blocks the buyer', async () => {
    failNextQuery = true
    expect(await claimChargeDup(EMAIL, SIG)).toBeNull()
  })

  it('window constant is long enough to cover a manual retry burst', () => {
    expect(CHARGE_DUP_WINDOW_MS).toBeGreaterThanOrEqual(4 * 60 * 1000)
  })
})
