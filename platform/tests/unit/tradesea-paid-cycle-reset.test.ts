import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchema: vi.fn(),
  getAccountById: vi.fn(),
  shipAdminOp: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getAccountById: mocks.getAccountById,
}))
vi.mock('@/lib/rithmic/admin-ops', () => ({ shipAdminOp: mocks.shipAdminOp }))

import {
  ensureTradeseaPaidCycleAnchorReset,
  retryPendingTradeseaPaidCycleAnchorResets,
} from '@/lib/tradesea-payout-cycle-reset'

const claimRow = {
  payout_id: 'payout-ts-1',
  account_id: 'account-ts-1',
  external_account_id: 'red00000147',
  reset_generation: 4,
  reset_balance: '51234.50',
}

const account = {
  id: 'account-ts-1',
  userId: 'user-1',
  volumetricaAccountId: '',
  accountType: '50k',
  accountSize: 50_000,
  status: 'funded',
  provider: 'tradesea',
  externalAccountId: 'red00000147',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-20T00:00:00.000Z',
}

function isClaim(statement: unknown): boolean {
  return String(statement).includes('WITH candidate AS')
}

describe('durable Tradesea paid-cycle reset', () => {
  beforeEach(() => {
    process.env.RITHMIC_IB_ID = 'PFM-IB'
    mocks.query.mockReset()
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.getAccountById.mockReset().mockResolvedValue(account)
    mocks.shipAdminOp.mockReset().mockResolvedValue({
      ok: true,
      outcome: 'submitted',
      batchId: 'rab-reset-1',
      filename: 'reset.csv',
    })
  })

  it('atomically claims only paid Tradesea work and freezes the as-of-paid balance', async () => {
    mocks.query.mockImplementation(async (statement: unknown, params?: unknown[]) => {
      const text = String(statement)
      if (isClaim(statement)) {
        expect(params).toEqual(['payout-ts-1'])
        expect(text).toContain("pr.status = 'paid'")
        expect(text).toContain("LOWER(COALESCE(a.provider, '')) = 'tradesea'")
        expect(text).toContain('s.dump_observed_at <= COALESCE(pr.paid_at, NOW())')
        expect(text).toContain('pr.tradesea_cycle_reset_balance')
        expect(text).toContain("pr.tradesea_cycle_reset_status IN ('pending', 'failed')")
        expect(text).not.toContain('pr.tradesea_cycle_reset_status IS NULL')
        expect(text).not.toContain("pr.tradesea_cycle_reset_status = 'sending'")
        expect(text).not.toContain('prior_batch')
        expect(text).toContain('FOR UPDATE OF pr SKIP LOCKED')
        expect(text).toContain('tradesea_cycle_reset_generation = candidate.reset_generation')
        return { rows: [claimRow], rowCount: 1 }
      }
      if (text.includes("tradesea_cycle_reset_status = 'submitted'")) {
        expect(params).toEqual(['payout-ts-1', 4, 'rab-reset-1'])
        expect(text).toContain('tradesea_cycle_reset_generation = $2')
        expect(text).toContain("tradesea_cycle_reset_status = 'sending'")
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toEqual({
      payoutId: 'payout-ts-1',
      outcome: 'submitted',
      generation: 4,
      balance: 51_234.5,
      batchId: 'rab-reset-1',
    })

    expect(mocks.shipAdminOp).toHaveBeenCalledTimes(1)
    expect(mocks.shipAdminOp).toHaveBeenCalledWith({
      releaseCapability: 'vendor_reconciliation',
      account,
      opType: 'reset_cycle_anchor',
      ops: [
        { op: 'set_peak_account_balance', fields: ['PFM-IB', 'red00000147', 51_234.5] },
        { op: 'equity_run', fields: ['set', '', 'PFM-IB', 'red00000147', 51_234.5, ''] },
      ],
      payload: {
        payoutId: 'payout-ts-1',
        postPayoutBalance: 51_234.5,
        resetGeneration: 4,
        reason: 'cycle anchor reset on payout paid',
      },
    })
  })

  it('collapses duplicate callbacks after the first submitted claim', async () => {
    let claimCount = 0
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (isClaim(statement)) {
        claimCount++
        return claimCount === 1
          ? { rows: [claimRow], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      }
      if (text.includes("tradesea_cycle_reset_status = 'submitted'")) {
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1'))
      .resolves.toMatchObject({ outcome: 'submitted' })
    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1'))
      .resolves.toEqual({ payoutId: 'payout-ts-1', outcome: 'skipped' })
    expect(mocks.shipAdminOp).toHaveBeenCalledTimes(1)
  })

  it('persists a generation-fenced failure so the exact frozen balance can retry', async () => {
    mocks.shipAdminOp.mockResolvedValue({
      ok: false,
      outcome: 'not_dispatched',
      batchId: 'rab-reset-failed',
      filename: 'reset.csv',
      error: 'temporary SFTP outage',
    })
    mocks.query.mockImplementation(async (statement: unknown, params?: unknown[]) => {
      const text = String(statement)
      if (isClaim(statement)) return { rows: [claimRow], rowCount: 1 }
      if (text.includes("tradesea_cycle_reset_status = 'failed'")) {
        expect(text).toContain('tradesea_cycle_reset_generation = $2')
        expect(text).toContain("tradesea_cycle_reset_status = 'sending'")
        expect(params).toEqual([
          'payout-ts-1',
          4,
          'temporary SFTP outage',
          'rab-reset-failed',
        ])
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toEqual({
      payoutId: 'payout-ts-1',
      outcome: 'failed',
      generation: 4,
      balance: 51_234.5,
      batchId: 'rab-reset-failed',
      error: 'temporary SFTP outage',
    })
  })

  it('quarantines an unknown SFTP outcome for manual reconciliation without retry', async () => {
    mocks.shipAdminOp.mockResolvedValue({
      ok: false,
      outcome: 'unknown_outcome',
      batchId: 'rab-reset-unknown',
      filename: 'reset.csv',
      error: 'rename acknowledgement lost',
    })
    mocks.query.mockImplementation(async (statement: unknown, params?: unknown[]) => {
      const text = String(statement)
      if (isClaim(statement)) return { rows: [claimRow], rowCount: 1 }
      if (text.includes("tradesea_cycle_reset_status = 'needs_review'")) {
        expect(text).toContain('tradesea_cycle_reset_generation = $2')
        expect(text).toContain("tradesea_cycle_reset_status = 'sending'")
        expect(params).toEqual([
          'payout-ts-1',
          4,
          'rename acknowledgement lost',
          'rab-reset-unknown',
        ])
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toEqual({
      payoutId: 'payout-ts-1',
      outcome: 'needs_review',
      generation: 4,
      balance: 51_234.5,
      batchId: 'rab-reset-unknown',
      error: 'rename acknowledgement lost',
    })
  })

  it('fails closed instead of coercing a missing paid-time balance to zero', async () => {
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (isClaim(statement)) {
        return { rows: [{ ...claimRow, reset_balance: null }], rowCount: 1 }
      }
      if (text.includes("tradesea_cycle_reset_status = 'failed'")) {
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toMatchObject({
      outcome: 'failed',
      error: 'No finite Tradesea balance was available at payout time',
    })
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
  })

  it('does not let an expired worker overwrite a newer generation', async () => {
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (isClaim(statement)) return { rows: [claimRow], rowCount: 1 }
      if (text.includes("tradesea_cycle_reset_status = 'submitted'")) {
        return { rows: [], rowCount: 0 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toMatchObject({
      outcome: 'superseded',
      generation: 4,
      batchId: 'rab-reset-1',
    })
  })

  it('never marks an untyped dispatch exception as retryable', async () => {
    mocks.shipAdminOp.mockRejectedValue(new Error('expired worker lost SFTP'))
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (isClaim(statement)) return { rows: [claimRow], rowCount: 1 }
      if (text.includes("tradesea_cycle_reset_status = 'needs_review'")) {
        return { rows: [], rowCount: 0 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1')).resolves.toMatchObject({
      outcome: 'needs_review',
      generation: 4,
      error: 'expired worker lost SFTP',
    })
    expect(mocks.query.mock.calls.some(([statement]) =>
      String(statement).includes("tradesea_cycle_reset_status = 'failed'"),
    )).toBe(false)
  })

  it('recovers only explicitly initialized rows, in paid-cycle order, with a bounded batch', async () => {
    let recoverySql = ''
    let staleClaimSql = ''
    mocks.query.mockImplementation(async (statement: unknown, params?: unknown[]) => {
      const text = String(statement)
      if (
        text.includes("tradesea_cycle_reset_status = 'needs_review'") &&
        text.includes("tradesea_cycle_reset_status = 'sending'")
      ) {
        staleClaimSql = text
        return { rows: [], rowCount: 0 }
      }
      if (text.includes('SELECT pr.id') && text.includes('ORDER BY COALESCE(pr.paid_at')) {
        recoverySql = text
        expect(params).toEqual([20])
        return { rows: [{ id: 'payout-oldest' }, { id: 'payout-newest' }], rowCount: 2 }
      }
      if (isClaim(statement)) return { rows: [], rowCount: 0 }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(retryPendingTradeseaPaidCycleAnchorResets(99)).resolves.toEqual({
      attempted: 2,
      submitted: 0,
      failed: 0,
      needs_review: 0,
      skipped: 2,
      superseded: 0,
    })
    expect(staleClaimSql).toContain("tradesea_cycle_reset_status = 'sending'")
    expect(staleClaimSql).toContain("NOW() - INTERVAL '15 minutes'")
    expect(recoverySql).toContain("tradesea_cycle_reset_status IN ('pending', 'failed')")
    expect(recoverySql).not.toContain("tradesea_cycle_reset_status = 'sending'")
    expect(recoverySql).not.toContain('prior_batch')
    expect(recoverySql).not.toContain("'needs_review'")
    expect(recoverySql).not.toContain("'submitted'")
    expect(recoverySql).not.toContain('pr.tradesea_cycle_reset_status IS NULL')
    expect(recoverySql).toContain('ORDER BY COALESCE(pr.paid_at, pr.updated_at, pr.created_at) ASC')
  })

  it('quarantines a post-dispatch payout projection failure instead of retrying', async () => {
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (isClaim(statement)) return { rows: [claimRow], rowCount: 1 }
      if (text.includes("tradesea_cycle_reset_status = 'submitted'")) {
        throw new Error('payout update unavailable')
      }
      if (text.includes("tradesea_cycle_reset_status = 'needs_review'")) {
        return { rows: [{ id: 'payout-ts-1' }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(ensureTradeseaPaidCycleAnchorReset('payout-ts-1'))
      .resolves.toMatchObject({
        outcome: 'needs_review',
        batchId: 'rab-reset-1',
        error: 'payout update unavailable',
      })

    expect(mocks.query.mock.calls.some(([statement]) =>
      String(statement).includes("tradesea_cycle_reset_status = 'failed'"),
    )).toBe(false)
  })

  it('quarantines stale sending claims without shipping another vendor action', async () => {
    mocks.query.mockImplementation(async (statement: unknown) => {
      const text = String(statement)
      if (
        text.includes("tradesea_cycle_reset_status = 'needs_review'") &&
        text.includes("tradesea_cycle_reset_status = 'sending'")
      ) {
        return { rows: [{ id: 'payout-stale' }], rowCount: 1 }
      }
      if (text.includes('SELECT pr.id') && text.includes('ORDER BY COALESCE(pr.paid_at')) {
        return { rows: [], rowCount: 0 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    await expect(retryPendingTradeseaPaidCycleAnchorResets(2)).resolves.toEqual({
      attempted: 0,
      submitted: 0,
      failed: 0,
      needs_review: 0,
      skipped: 0,
      superseded: 0,
    })
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
  })
})

describe('Tradesea reset paid-path wiring', () => {
  const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

  it('initializes the outbox atomically in manual, Mercury, and Wise paid writes', () => {
    const db = source('src/lib/db.ts')
    const mercury = source('src/app/api/cron/poll-mercury-sends/route.ts')
    const wise = source('src/app/api/admin/payouts/wise-callback/route.ts')

    expect(db).toContain("tradesea_cycle_reset_status IS NULL")
    expect(db).toContain("THEN 'pending'")
    for (const route of [mercury, wise]) {
      expect(route).toContain('tradesea_cycle_reset_status = CASE')
      expect(route).toContain("owned.status <> 'paid'")
      expect(route).toContain("LOWER(COALESCE(paid_account.provider, '')) = 'tradesea'")
      expect(route).toContain("THEN 'pending'")
    }
  })

  it('schedules the shared helper before email/fraud branching on all three paths', () => {
    const manual = source('src/app/api/admin/payouts/route.ts')
    const mercury = source('src/app/api/cron/poll-mercury-sends/route.ts')
    const wise = source('src/app/api/admin/payouts/wise-callback/route.ts')

    expect(manual).toContain('waitUntil(ensureTradeseaPaidCycleAnchorReset(payout.id)')
    const mercuryReset = mercury.indexOf('waitUntil(ensureTradeseaPaidCycleAnchorReset(payoutRequestId)')
    const mercuryFraudBranch = mercury.indexOf('let typedFraud = row.ai_eval_reason_code')
    const wiseReset = wise.indexOf('waitUntil(ensureTradeseaPaidCycleAnchorReset(body.payoutRequestId)')
    const wiseFraudBranch = wise.indexOf('let typedFraud = paidRow.ai_eval_reason_code')
    const recovery = mercury.indexOf('retryPendingTradeseaPaidCycleAnchorResets(2)')
    const botConfig = mercury.indexOf('const botUrl = process.env.DISCORD_BOT_INTERNAL_URL')

    for (const index of [mercuryReset, mercuryFraudBranch, wiseReset, wiseFraudBranch, recovery, botConfig]) {
      expect(index).toBeGreaterThan(-1)
    }
    expect(mercuryReset).toBeLessThan(mercuryFraudBranch)
    expect(wiseReset).toBeLessThan(wiseFraudBranch)
    expect(recovery).toBeLessThan(botConfig)
  })
})
