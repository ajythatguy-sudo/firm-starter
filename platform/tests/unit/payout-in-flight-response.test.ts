import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

describe('canonical payout in-flight response', () => {
  it('uses the database guard set and returns a structured blocker', () => {
    const route = source('src/app/api/payouts/route.ts')
    const db = source('src/lib/db.ts')

    expect(db).toContain('export const PAYOUT_IN_FLIGHT_STATUSES')
    expect(route).toContain('PAYOUT_IN_FLIGHT_STATUSES.includes(')
    expect(route).not.toContain(
      "['pending', 'awaiting_kyc', 'pending_review', 'approved', 'processing'].includes(p.status)",
    )
    expect(route).toContain("code: 'payout_in_flight'")
    expect(route).toContain('blockingPayout: {')
    expect(route).toContain('id: inFlightPayout.id')
    expect(route).toContain('status: inFlightPayout.status')
    expect(route).toContain('requestedAt: inFlightPayout.createdAt')
    expect(route).toContain('ageSeconds:')
    expect(route).toContain("? 'awaiting_payment'")
    expect(route).toContain("? 'payment_processing'")
  })
})
