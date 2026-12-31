import { describe, it, expect, vi, beforeEach } from 'vitest'

type Redemption = { id: string; couponId: string; userId: string; email: string | null; orderId: string | null }

let redemptions: Map<string, Redemption>

let coupons: Map<string, { useCount: number; maxUses: number | null }>

class PgUniqueViolation extends Error {
  code = '23505'
  constraint: string
  constructor(constraint: string) {
    super(`duplicate key value violates unique constraint "${constraint}"`)
    this.constraint = constraint
  }
}

vi.mock('@vercel/postgres', () => ({
  sql: {

    query: vi.fn(async (text: string, params: any[] = []) => {
      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('INSERT INTO coupon_redemptions')) {
        const [id, couponId, userId, email, orderId] = params as [
          string, string, string, string | null, string | null,
        ]

        for (const r of redemptions.values()) {
          if (r.couponId === couponId && r.userId === userId) {
            return { rows: [], rowCount: 0 }
          }
        }

        if (email != null) {
          const low = String(email).toLowerCase()
          for (const r of redemptions.values()) {
            if (r.couponId === couponId && r.email != null && r.email.toLowerCase() === low) {
              throw new PgUniqueViolation('idx_coupon_redemptions_coupon_email')
            }
          }
        }
        redemptions.set(id, { id, couponId, userId, email, orderId })
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('SELECT order_id FROM coupon_redemptions') && t.includes('lower(email) = $2')) {
        const [couponId, lowEmail] = params as [string, string]
        for (const r of redemptions.values()) {
          if (r.couponId === couponId && r.email != null && r.email.toLowerCase() === lowEmail) {
            return { rows: [{ order_id: r.orderId }], rowCount: 1 }
          }
        }
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('SELECT order_id FROM coupon_redemptions') && t.includes('user_id = $2')) {
        const [couponId, userId] = params as [string, string]
        for (const r of redemptions.values()) {
          if (r.couponId === couponId && r.userId === userId) {
            return { rows: [{ order_id: r.orderId }], rowCount: 1 }
          }
        }
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('UPDATE coupon_codes')) {
        const [id] = params as [string]
        const c = coupons.get(id)
        if (!c) return { rows: [], rowCount: 0 }
        if (c.maxUses != null && c.useCount >= c.maxUses) return { rows: [], rowCount: 0 }
        c.useCount += 1
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('DELETE FROM coupon_redemptions')) {
        const [id] = params as [string]
        const existed = redemptions.delete(id)
        return { rows: [], rowCount: existed ? 1 : 0 }
      }

      if (t.startsWith('CREATE TABLE') || t.startsWith('CREATE INDEX') || t.startsWith('CREATE UNIQUE INDEX')) {
        return { rows: [], rowCount: 0 }
      }

      throw new Error(`Unmocked SQL in coupon-free-slot test: ${t.slice(0, 120)}`)
    }),
  },
}))

import { reserveFreeCouponSlot } from '@/lib/db'

const COUPON = 'cpn_deepxred'

beforeEach(() => {
  redemptions = new Map()
  coupons = new Map([[COUPON, { useCount: 0, maxUses: 10 }]])
})

describe('reserveFreeCouponSlot — per-user + per-email + global cap', () => {
  it('(a) first email+user reserves and consumes exactly one slot', async () => {
    const r = await reserveFreeCouponSlot(COUPON, 'user_1', 'alice@example.com', 'ord_1')
    expect(r.status).toBe('reserved')
    expect(r.orderId).toBe('ord_1')
    expect(coupons.get(COUPON)!.useCount).toBe(1)
    expect(redemptions.size).toBe(1)
  })

  it('(b) SAME user_id again -> already_claimed, no 2nd slot consumed', async () => {
    await reserveFreeCouponSlot(COUPON, 'user_1', 'alice@example.com', 'ord_1')
    const again = await reserveFreeCouponSlot(COUPON, 'user_1', 'alice@example.com', 'ord_retry')
    expect(again.status).toBe('already_claimed')
    expect(again.orderId).toBe('ord_1')
    expect(coupons.get(COUPON)!.useCount).toBe(1)
    expect(redemptions.size).toBe(1)
  })

  it('(c) DIFFERENT user_id but SAME email -> already_claimed, no 2nd slot (anti-farming)', async () => {
    await reserveFreeCouponSlot(COUPON, 'user_1', 'alice@example.com', 'ord_1')

    const farm = await reserveFreeCouponSlot(COUPON, 'user_2', 'ALICE@example.com', 'ord_2')
    expect(farm.status).toBe('already_claimed')
    expect(farm.orderId).toBe('ord_1')
    expect(coupons.get(COUPON)!.useCount).toBe(1)
    expect(redemptions.size).toBe(1)
  })

  it('(c2) same-email retry is idempotent — grants nothing, consumes nothing, repeatedly', async () => {
    await reserveFreeCouponSlot(COUPON, 'user_1', '  Alice@Example.com ', 'ord_1')
    for (let i = 0; i < 3; i++) {
      const farm = await reserveFreeCouponSlot(COUPON, `user_x${i}`, 'alice@example.com', `ord_x${i}`)
      expect(farm.status).toBe('already_claimed')
    }
    expect(coupons.get(COUPON)!.useCount).toBe(1)
    expect(redemptions.size).toBe(1)
  })

  it('(d) 10 distinct emails consume exactly 10, then the 11th -> limit_reached', async () => {
    for (let i = 1; i <= 10; i++) {
      const r = await reserveFreeCouponSlot(COUPON, `user_${i}`, `u${i}@example.com`, `ord_${i}`)
      expect(r.status).toBe('reserved')
    }
    expect(coupons.get(COUPON)!.useCount).toBe(10)
    expect(redemptions.size).toBe(10)

    const eleventh = await reserveFreeCouponSlot(COUPON, 'user_11', 'u11@example.com', 'ord_11')
    expect(eleventh.status).toBe('limit_reached')
    expect(eleventh.orderId).toBeNull()
    expect(coupons.get(COUPON)!.useCount).toBe(10)
    expect(redemptions.size).toBe(10)
  })

  it('empty/null email falls back to user_id-only behavior (no crash, reserves)', async () => {
    const r1 = await reserveFreeCouponSlot(COUPON, 'user_a', '', 'ord_a')
    expect(r1.status).toBe('reserved')

    const r2 = await reserveFreeCouponSlot(COUPON, 'user_b', '   ', 'ord_b')
    expect(r2.status).toBe('reserved')
    expect(coupons.get(COUPON)!.useCount).toBe(2)
  })
})
