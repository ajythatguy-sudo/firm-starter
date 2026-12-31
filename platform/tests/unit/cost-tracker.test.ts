import { describe, it, expect, vi, beforeEach } from 'vitest'

let ledger: Map<string, { reserved: number; committed: number; cap: number }>
let reservations: Map<string, { day: string; cents: number; committed: boolean; createdAt: Date }>

vi.mock('@vercel/postgres', () => ({
  sql: {
    query: vi.fn(async (text: string, params: unknown[] = []) => {

      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('CREATE TABLE') || t.startsWith('CREATE INDEX')) {
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('WITH upserted AS')) {
        const [day, addCents, cap] = params as [string, number, number]
        const cur = ledger.get(day) || { reserved: 0, committed: 0, cap }
        if (cur.reserved + cur.committed + addCents > cap) {
          return { rows: [], rowCount: 0 }
        }
        cur.reserved += addCents
        cur.cap = cap
        ledger.set(day, cur)
        return { rows: [{ day }], rowCount: 1 }
      }

      if (t.startsWith('INSERT INTO claude_cost_reservations')) {
        const [day, cents] = params as [string, number]
        const id = `r_${reservations.size + 1}`
        reservations.set(id, { day, cents, committed: false, createdAt: new Date() })
        return { rows: [{ id }], rowCount: 1 }
      }

      if (t.startsWith('SELECT day, cents, committed FROM claude_cost_reservations')) {
        const [id] = params as [string]
        const r = reservations.get(id)
        return r
          ? { rows: [{ day: r.day, cents: r.cents, committed: r.committed }], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      }

      if (t.startsWith('UPDATE claude_cost_ledger')) {

        if (t.includes('committed_cents = committed_cents + $2')) {
          const [reserved, committed, day] = params as [number, number, string]
          const cur = ledger.get(day)
          if (!cur) return { rows: [], rowCount: 0 }
          cur.reserved = Math.max(0, cur.reserved - reserved)
          cur.committed += committed
          ledger.set(day, cur)
        } else {
          const [reserved, day] = params as [number, string]
          const cur = ledger.get(day)
          if (!cur) return { rows: [], rowCount: 0 }
          cur.reserved = Math.max(0, cur.reserved - reserved)
          ledger.set(day, cur)
        }
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('INSERT INTO ai_pipeline_switch')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('SELECT enabled FROM ai_pipeline_switch')) {
        return { rows: [{ enabled: true }], rowCount: 1 }
      }

      if (t.startsWith('UPDATE claude_cost_reservations')) {
        const [actual, id] = params as [number, string]
        const r = reservations.get(id)
        if (r) {
          r.committed = true
          r.cents = actual
        }
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('DELETE FROM claude_cost_reservations')) {
        const [id] = params as [string]
        reservations.delete(id)
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('SELECT reserved_cents, committed_cents FROM claude_cost_ledger')) {
        const [day] = params as [string]
        const cur = ledger.get(day)
        return cur
          ? { rows: [{ reserved_cents: cur.reserved, committed_cents: cur.committed }], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      }

      if (t.startsWith('SELECT id FROM claude_cost_reservations')) {
        const cutoffMin = (params[0] as number) || 30
        const cutoff = Date.now() - cutoffMin * 60_000
        const stale = Array.from(reservations.entries())
          .filter(([, r]) => !r.committed && r.createdAt.getTime() < cutoff)
          .map(([id]) => ({ id }))
        return { rows: stale, rowCount: stale.length }
      }

      throw new Error(`Unmocked SQL in cost-tracker test: ${t.slice(0, 80)}…`)
    }),
  },
}))

import {
  reserveBudget, commitSpend, releaseBudget,
  centsForUsage, getDailySpend, dailyCapCents,
} from '@/lib/cost-tracker'

beforeEach(() => {
  ledger = new Map()
  reservations = new Map()
  vi.clearAllMocks()
})

describe('reserveBudget', () => {
  it('reserves under the cap and returns a reservation', async () => {
    const r = await reserveBudget(1000)
    expect(r).not.toBeNull()
    expect(r!.cents).toBe(1000)
  })

  it('blocks at the cap', async () => {
    const cap = dailyCapCents()
    const r1 = await reserveBudget(cap - 100)
    expect(r1).not.toBeNull()
    const r2 = await reserveBudget(200)
    expect(r2).toBeNull()
  })

  it('rejects negative or zero estimates', async () => {
    await expect(reserveBudget(0)).rejects.toThrow()
    await expect(reserveBudget(-1)).rejects.toThrow()
  })
})

describe('commitSpend', () => {
  it('moves cents from reserved → committed', async () => {
    const r = await reserveBudget(1000)
    const before = await getDailySpend()
    expect(before.reservedCents).toBe(1000)
    expect(before.committedCents).toBe(0)

    await commitSpend(r!.id, 850)
    const after = await getDailySpend()
    expect(after.reservedCents).toBe(0)
    expect(after.committedCents).toBe(850)
  })

  it('is idempotent on repeated commits', async () => {
    const r = await reserveBudget(500)
    await commitSpend(r!.id, 400)
    await commitSpend(r!.id, 400)
    const spend = await getDailySpend()
    expect(spend.committedCents).toBe(400)
  })
})

describe('releaseBudget', () => {
  it('frees an unused reservation back to the cap', async () => {
    const r = await reserveBudget(5000)
    await releaseBudget(r!.id)
    const spend = await getDailySpend()
    expect(spend.reservedCents).toBe(0)

    const cap = dailyCapCents()
    const r2 = await reserveBudget(cap)
    expect(r2).not.toBeNull()
  })
})

describe('centsForUsage', () => {
  it('computes cents from per-Mtok rates', () => {

    const cents = centsForUsage('claude-opus-4-5-20250929', 1000, 1000)
    expect(cents).toBe(9)
  })

  it('falls back to Opus rate for unknown models (conservative)', () => {
    const cents = centsForUsage('claude-fake-model', 1000, 1000)
    expect(cents).toBeGreaterThan(0)
  })

  it('handles zero usage', () => {
    expect(centsForUsage('claude-opus-4-5-20250929', 0, 0)).toBe(0)
  })
})

describe('cap = 0 (disabled) sentinel', () => {
  it('returns the unbounded sentinel reservation', async () => {

    const cap = dailyCapCents()
    if (cap === 0) {
      const r = await reserveBudget(999_999)
      expect(r?.id).toBe('unbounded')
    }
  })
})
