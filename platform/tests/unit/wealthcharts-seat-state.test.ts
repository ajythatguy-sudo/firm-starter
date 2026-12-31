import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { computeExpiresAt } from '@/lib/expenses'
import {
  isWealthchartsSeatLiveStatus,
  wealthchartsProviderAccountStatusForLocalWinner,
  WEALTHCHARTS_SEAT_LIVE_STATUSES,
} from '@/lib/wealthcharts-seat-state'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('WealthCharts seat lifecycle state', () => {
  it('keeps shared-seat liveness distinct from individual account tradeability', () => {
    expect(wealthchartsProviderAccountStatusForLocalWinner('active')).toBe('enabled')
    expect(wealthchartsProviderAccountStatusForLocalWinner('awaiting_agreement')).toBe('enabled')
    for (const parked of [
      'provisioning',
      'passed',
      'awaiting_activation',
      'pending_activation',
      'waiting_slot',
    ]) {
      expect(isWealthchartsSeatLiveStatus(parked)).toBe(true)
      expect(wealthchartsProviderAccountStatusForLocalWinner(parked)).toBe('disabled')
    }
    expect(wealthchartsProviderAccountStatusForLocalWinner('future_unknown')).toBeNull()
  })

  it.each(WEALTHCHARTS_SEAT_LIVE_STATUSES)(
    'recognizes %s as positively live',
    (status) => {
      expect(isWealthchartsSeatLiveStatus(status)).toBe(true)
    },
  )

  it.each([
    'upgraded',
    'cancelled',
    'canceled',
    'expired',
    'provisioning_failed',
    'failed',
    'disabled',
    'breached',
    'refunded',
    'unknown_future_status',
    ' active ',
    null,
    undefined,
  ])('fails closed for historical, terminal, or unknown state %j', (status) => {
    expect(isWealthchartsSeatLiveStatus(status)).toBe(false)
  })

  it('uses the same positive allowlist in every seat reconciliation path', () => {
    const db = source('src/lib/db.ts')
    const seatHelpers = db.slice(
      db.indexOf('export async function deactivateWealthchartsSeatIfIdle'),
      db.indexOf('export async function getExpenseReport'),
    )
    const oneShot = source('src/app/api/admin/wealthcharts/reconcile-seats/route.ts')

    expect(seatHelpers).toContain('isWealthchartsSeatLiveStatus(String(row.status))')
    expect(seatHelpers.match(/WEALTHCHARTS_SEAT_LIVE_STATUSES/g)).toHaveLength(2)
    expect(seatHelpers).not.toContain("status NOT IN ('disabled','failed','breached')")
    expect(oneShot).toContain('WEALTHCHARTS_SEAT_LIVE_STATUSES')
    expect(oneShot).toContain('w.status = ANY($1::text[])')
    expect(oneShot).not.toContain("w.status NOT IN ('disabled','failed','breached')")
  })

  it('never treats an unclassified vendor 400 as confirmed seat state', () => {
    const db = source('src/lib/db.ts')
    const seatHelpers = db.slice(
      db.indexOf('export async function deactivateWealthchartsSeatIfIdle'),
      db.indexOf('// Invariant-sweep tunables.'),
    )

    expect(seatHelpers).toContain('wc.applyWcAccountChangesWithLeaseHeld(')
    expect(seatHelpers).not.toMatch(/status \?\? ''\)[\s\S]{0,60}!== 'disabled'/)
    expect(source('src/lib/wealthcharts.ts')).toMatch(
      /isWcUserStatusAlreadyAtRequestedState[\s\S]*?return false/,
    )
    expect(seatHelpers).not.toMatch(/res\.success\s*\|\|\s*res\.status\s*===\s*400/)
    expect(seatHelpers).not.toMatch(/ar\.success\s*\|\|\s*ar\.status\s*===\s*400/)
  })

  it('uses a positive-only, identity-bound seat proof with no legacy promotion', () => {
    const db = source('src/lib/db.ts')
    const proof = db.slice(
      db.indexOf('export async function wealthchartsSeatConfirmedEnabledExact'),
      db.indexOf('/** Stamp only after a positively accepted (2xx) user-seat enable.'),
    )

    expect(db).toContain("safeAddCol('users', 'wc_seat_confirmed_enabled_at', 'TIMESTAMPTZ')")
    expect(db).not.toContain('wc_seat_confirmation_epoch_at')
    expect(db).not.toContain('wc_seat_legacy_bootstrap_at')
    expect(db).not.toContain('bootstrapLegacyWealthchartsSeat')
    expect(db).toContain('wcSeatConfirmedEnabledAt?: string | null')
    expect(db).toContain('wcSeatConfirmedEnabledAt: row.wc_seat_confirmed_enabled_at')
    expect(proof).toContain("$2 = LEFT('pf-' || u.id, 64)")
    expect(proof).toContain("a.status IN ('active', 'awaiting_agreement')")

    expect(proof).not.toContain("INTERVAL '20 hours'")
    expect(proof).not.toContain('wc_seat_reconciled_at IS NOT NULL')
    expect(db.indexOf('clearWealthchartsSeatConfirmedEnabledExact(userId, euid)'))
      .toBeLessThan(db.indexOf("setWcUserStatusWithLeaseHeld(euid, 'disabled')"))
  })
})

describe('subscription expiry lifecycle anchors', () => {
  const now = new Date('2026-08-20T12:00:00.000Z')

  it.each([
    'upgraded',
    'blown',
    'blownup',
    'cancelled',
    'canceled',
    'chargeback',
    'closed',
    'deleted',
    'disabled',
    'expired',
    'failed_terminal',
    'forfeited',
    'inactive',
    'liquidated',
    'provisioning_failed',
    'refunded',
    'terminal',
    'terminated',
    'voided',
    'breached',
  ])('does not let %s history anchor a subscription window', (status) => {
    const expiry = computeExpiresAt([
      {
        accountType: 'evaluation',
        status,
        createdAt: '2026-08-19T12:00:00.000Z',
        lastTradeAt: '2026-08-20T11:00:00.000Z',
      },
    ], now)

    expect(expiry?.toISOString()).toBe('2026-08-19T12:00:00.000Z')
  })

  it('ignores newer upgraded history when a surviving account is older', () => {
    const expiry = computeExpiresAt([
      {
        accountType: 'evaluation',
        status: 'active',
        createdAt: '2026-06-01T00:00:00.000Z',
      },
      {
        accountType: 'evaluation',
        status: 'upgraded',
        createdAt: '2026-08-19T00:00:00.000Z',
        adminReactivatedAt: '2026-08-20T00:00:00.000Z',
      },
    ], now)

    expect(expiry?.toISOString()).toBe('2026-07-01T00:00:00.000Z')
  })

  it('does not treat historical funded rows as perpetually billable', () => {
    for (const status of ['upgraded', 'cancelled', 'expired', 'provisioning_failed']) {
      expect(computeExpiresAt([{
        accountType: 'funded',
        status,
        createdAt: '2026-08-19T00:00:00.000Z',
      }], now)).not.toBeNull()
    }
  })

  it('preserves the failed-evaluation reset window', () => {
    const expiry = computeExpiresAt([{
      accountType: 'evaluation',
      status: 'failed',
      createdAt: '2026-08-10T15:30:00.000Z',
    }], now)

    expect(expiry?.toISOString()).toBe('2026-09-10T15:30:00.000Z')
  })
})
