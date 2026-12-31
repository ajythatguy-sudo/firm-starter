import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  sqlTag: vi.fn(),
  sqlConnect: vi.fn(),
  loadBotConfig: vi.fn(),
}))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlTag(...a)
  tag.query = mocks.sqlQuery
  tag.connect = mocks.sqlConnect
  return { sql: tag }
})
vi.mock('@/lib/claude-config', () => ({
  loadBotConfig: mocks.loadBotConfig,
}))

import {
  createPayoutRequest,
  PAYOUT_IN_FLIGHT_STATUSES,
  PAYOUT_INFLIGHT_ARBITER_SQL,
  resolveProviderCycleStartBalanceRow,
  WEALTHCHARTS_PROVIDER_CYCLE_START_SQL,
} from '@/lib/db'

const DATA = {
  userId: 'u1', accountId: 'a1', amount: 1_000,
  paymentMethod: 'ach', paymentDetails: '{}',
}
const insertText = () => String(
  mocks.sqlQuery.mock.calls.find(c => String(c[0]).includes('INSERT INTO payout_requests'))?.[0] ?? '')

const IN_FLIGHT = ['pending', 'awaiting_kyc', 'pending_review', 'approved', 'processing']

const wcCertification = {
  control_ready: true,
  control_shape_ready: true,
  control_constraints_ready: true,
  trigger_ready: true,
  payout_columns_ready: true,
  attempt_columns_ready: true,
  attempt_required_columns_ready: true,
  attempt_identity_ready: true,
  attempt_constraints_ready: true,
}

function mockPayoutInsert(result: { rows: any[]; rowCount: number }): void {
  mocks.sqlQuery.mockImplementation(async (query: string) => {
    if (String(query).includes('AS control_ready')) {
      return { rows: [wcCertification], rowCount: 1 }
    }
    return result
  })
}

describe('the duplicate guard is enforced by PostgreSQL', () => {
  beforeEach(() => {
    mocks.sqlQuery.mockReset()
    mocks.sqlTag.mockReset()
    mocks.sqlConnect.mockReset()
    mocks.loadBotConfig.mockReset().mockReturnValue({
      botPolicy: { wc_payout_risk_reset_v2_enabled: false },
    })
  })

  const arbiterClause = (statement: string) => {
    const from = statement.indexOf('ON CONFLICT')
    expect(from).toBeGreaterThan(-1)
    const to = statement.indexOf('RETURNING', from)
    return statement.slice(from, to > from ? to : undefined)
  }
  const statusesIn = (sqlFragment: string) =>
    (sqlFragment.match(/'([a-z_]+)'/g) ?? []).map(x => x.replace(/'/g, '')).sort()

  it('the ARBITER CLAUSE itself carries the full predicate', async () => {
    mockPayoutInsert({ rows: [{ id: 'x' }], rowCount: 1 })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    await createPayoutRequest(DATA as any)
    const arb = arbiterClause(insertText())
    expect(arb).toContain('ON CONFLICT (account_id)')
    expect(arb).toContain('DO NOTHING')

    expect(arb).toMatch(/WHERE\s+status\s+IN\s*\(/)

    expect(statusesIn(arb)).toEqual([...IN_FLIGHT].sort())
  })

  it('the exported arbiter is the ONE definition the statement uses', async () => {
    mockPayoutInsert({ rows: [{ id: 'x' }], rowCount: 1 })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    await createPayoutRequest(DATA as any)

    expect(insertText()).toContain(PAYOUT_INFLIGHT_ARBITER_SQL)
    expect([...PAYOUT_IN_FLIGHT_STATUSES].sort()).toEqual([...IN_FLIGHT].sort())
  })

  it('a losing insert (rowCount 0) reports a duplicate', async () => {
    mockPayoutInsert({ rows: [], rowCount: 0 })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(createPayoutRequest(DATA as any)).rejects.toThrow(/already exists/i)
  })

  it('a unique violation reports a duplicate, not a 500', async () => {
    mocks.sqlQuery.mockImplementation(async (q: string) => {
      if (String(q).includes('AS control_ready')) {
        return { rows: [wcCertification], rowCount: 1 }
      }
      if (String(q).includes('INSERT INTO payout_requests')) {
        const e: any = new Error('duplicate key value violates unique constraint')
        e.code = '23505'; e.constraint = 'uq_payout_requests_account_inflight'
        throw e
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(createPayoutRequest(DATA as any)).rejects.toThrow(/already exists/i)
  })

  it('REFUSES when PostgreSQL reports no matching index (42P10)', async () => {

    mocks.sqlQuery.mockImplementation(async (q: string) => {
      if (String(q).includes('AS control_ready')) {
        return { rows: [wcCertification], rowCount: 1 }
      }
      if (String(q).includes('INSERT INTO payout_requests')) {
        const e: any = new Error('no unique or exclusion constraint matching the ON CONFLICT specification')
        e.code = '42P10'
        throw e
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(createPayoutRequest(DATA as any))
      .rejects.toThrow(/duplicate-protection guard missing/i)
  })

  it('succeeds normally when the insert lands', async () => {
    mockPayoutInsert({ rows: [{ id: 'x' }], rowCount: 1 })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    const res = await createPayoutRequest(DATA as any)
    expect(res.accountId).toBe('a1')
  })

  it('locks and rechecks a Wise owner before its final insert', async () => {
    const ordered: string[] = []
    const client = {
      query: vi.fn(async (statement: string) => {
        ordered.push(String(statement))
        if (String(statement).includes('SELECT id, email, email_verified')) {
          return {
            rows: [{
              id: 'u1',
              email: 'owner@example.com',
              email_verified: true,
            }],
            rowCount: 1,
          }
        }
        if (String(statement).includes('INSERT INTO payout_requests')) {
          return { rows: [{ id: 'x' }], rowCount: 1 }
        }
        return { rows: [], rowCount: 0 }
      }),
      release: vi.fn(),
    }
    mocks.sqlConnect.mockResolvedValue(client)
    mocks.sqlQuery.mockImplementation(async (query: string) => {
      if (String(query).includes('AS control_ready')) {
        return { rows: [wcCertification], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await createPayoutRequest({
      ...DATA,
      paymentMethod: 'wise',
      paymentDetails: JSON.stringify({
        type: 'wise',
        email: 'owner@example.com',
      }),
    } as any)

    const beginAt = ordered.findIndex(q => q.includes('BEGIN ISOLATION LEVEL'))
    const advisoryAt = ordered.findIndex(q => q.includes('pg_advisory_xact_lock'))
    const ownerAt = ordered.findIndex(q => q.includes('SELECT id, email, email_verified'))
    const insertAt = ordered.findIndex(q => q.includes('INSERT INTO payout_requests'))
    const commitAt = ordered.findIndex((q, index) => index > insertAt && q === 'COMMIT')
    expect(beginAt).toBeGreaterThanOrEqual(0)
    expect(advisoryAt).toBeGreaterThan(beginAt)
    expect(ownerAt).toBeGreaterThan(advisoryAt)
    expect(insertAt).toBeGreaterThan(ownerAt)
    expect(commitAt).toBeGreaterThan(insertAt)
    expect(client.release).toHaveBeenCalledWith(false)
  })

  it('rolls back before insert when the locked Wise identity changed', async () => {
    const ordered: string[] = []
    const client = {
      query: vi.fn(async (statement: string) => {
        ordered.push(String(statement))
        if (String(statement).includes('SELECT id, email, email_verified')) {
          return {
            rows: [{
              id: 'u1',
              email: 'new-owner@example.com',
              email_verified: false,
            }],
            rowCount: 1,
          }
        }
        return { rows: [], rowCount: 0 }
      }),
      release: vi.fn(),
    }
    mocks.sqlConnect.mockResolvedValue(client)
    mocks.sqlQuery.mockImplementation(async (query: string) => {
      if (String(query).includes('AS control_ready')) {
        return { rows: [wcCertification], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await expect(createPayoutRequest({
      ...DATA,
      paymentMethod: 'wise',
      paymentDetails: JSON.stringify({
        type: 'wise',
        email: 'owner@example.com',
      }),
    } as any)).rejects.toMatchObject({
      gate: 'wise_email_mismatch',
    })

    expect(ordered.some(q => q.includes('INSERT INTO payout_requests'))).toBe(false)
    expect(ordered).toContain('ROLLBACK')
    expect(client.release).toHaveBeenCalledWith(false)
  })

  it('the migration index predicate EQUALS the arbiter predicate', async () => {

    const { readFileSync } = await import('fs')
    const db = readFileSync(new URL('../../src/lib/db.ts', import.meta.url), 'utf8')
    const start = db.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_requests_account_inflight')
    expect(start).toBeGreaterThan(-1)

    const idx = db.slice(start, db.indexOf('`', start))
    expect(idx).toContain('(account_id)')
    const idxStatuses = statusesIn(idx.slice(idx.indexOf('WHERE')))
    expect(idxStatuses).toEqual([...IN_FLIGHT].sort())
    expect(idxStatuses).toEqual(statusesIn(PAYOUT_INFLIGHT_ARBITER_SQL))
  })

  it('does not arm the WC execution epoch for the first canonical non-WC payout', async () => {
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: { wc_payout_risk_reset_v2_enabled: true },
    })
    mockPayoutInsert({ rows: [{ id: 'x' }], rowCount: 1 })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await expect(createPayoutRequest(DATA as any)).resolves.toMatchObject({
      accountId: 'a1',
    })

    const statements = mocks.sqlQuery.mock.calls.map(call => String(call[0]))
    expect(statements).toContainEqual(
      expect.stringContaining("SELECT LOWER(COALESCE(provider, '')) AS provider"),
    )
    expect(statements).not.toContainEqual(
      expect.stringContaining('SET execution_armed_at = COALESCE'),
    )
  })

  it('rejects a canonical WC boundary older than DB-now minus five minutes before INSERT', async () => {
    const databaseNow = new Date()
    const executionEpoch = new Date(databaseNow.getTime() - 10 * 60_000)
    const agedBoundary = new Date(databaseNow.getTime() - 6 * 60_000)
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: { wc_payout_risk_reset_v2_enabled: true },
    })
    mocks.sqlQuery.mockImplementation(async (query: string) => {
      const text = String(query)
      if (text.includes('AS control_ready')) {
        return { rows: [wcCertification], rowCount: 1 }
      }
      if (text.includes("SELECT LOWER(COALESCE(provider, '')) AS provider")) {
        return { rows: [{ provider: 'wealthcharts' }], rowCount: 1 }
      }
      if (text.includes('SET execution_armed_at = COALESCE')) {
        return {
          rows: [{
            execution_armed_at: executionEpoch,
            boundary_created_at: databaseNow,
          }],
          rowCount: 1,
        }
      }
      if (text.includes('INSERT INTO payout_requests')) {
        throw new Error('payout INSERT must be unreachable for an aged boundary')
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await expect(createPayoutRequest({
      ...DATA,
      id: 'payout_aged_wc_boundary',
      createdAt: agedBoundary.toISOString(),
    } as any)).rejects.toThrow(
      'Payout request boundary is too old for WealthCharts v2 execution',
    )

    expect(mocks.sqlQuery.mock.calls.map(call => String(call[0])))
      .not.toContainEqual(expect.stringContaining('INSERT INTO payout_requests'))
  })
})

describe('WealthCharts provider cycle-start balance', () => {
  it('does not trust a v2 transport marker before exact provider confirmation', () => {
    expect(resolveProviderCycleStartBalanceRow({
      contract_version: 2,
      eq_status: 'v2_submitted',
      v2_equity_proven: false,
      v2_equity_valid_from: '2026-08-13T12:00:01.000Z',
      frozen_balance: '52892.50',
    }, 50_000)).toEqual({
      startBalance: 52_892.5,
      balanceValidFromIso: null,
    })
  })

  it('uses account size from the exact current-generation confirmed after frame', () => {
    expect(resolveProviderCycleStartBalanceRow({
      contract_version: 2,
      eq_status: 'v2_submitted',
      v2_equity_proven: true,
      v2_equity_valid_from: new Date('2026-08-13T12:00:01.000Z'),
      frozen_balance: '52892.50',
    }, 50_000)).toEqual({
      startBalance: 50_000,
      balanceValidFromIso: '2026-08-13T12:00:01.000Z',
    })
  })

  it('preserves the legacy submitted-marker behavior separately', () => {
    expect(resolveProviderCycleStartBalanceRow({
      contract_version: 1,
      eq_status: 'submitted',
      eq_reset_at: '2026-08-12T08:00:00.000Z',
      frozen_balance: '52892.50',
    }, 50_000)).toEqual({
      startBalance: 50_000,
      balanceValidFromIso: '2026-08-12T08:00:00.000Z',
    })
  })

  it('binds v2 proof to the current generation and exact canonical after frame', () => {
    expect(WEALTHCHARTS_PROVIDER_CYCLE_START_SQL).toContain(
      'attempt.generation = pr.wc_risk_reset_generation',
    )
    expect(WEALTHCHARTS_PROVIDER_CYCLE_START_SQL).toContain(
      "attempt.equity_confirmation_status = 'provider_confirmed'",
    )
    expect(WEALTHCHARTS_PROVIDER_CYCLE_START_SQL).toContain(
      'after_frame.redis_message_id =',
    )
    expect(WEALTHCHARTS_PROVIDER_CYCLE_START_SQL).toContain(
      'after_frame.observed_at = attempt.equity_after_observed_at',
    )
    expect(WEALTHCHARTS_PROVIDER_CYCLE_START_SQL).toContain(
      'after_frame.raw_payload IS NOT NULL',
    )
  })
})
