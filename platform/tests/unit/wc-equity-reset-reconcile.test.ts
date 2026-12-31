import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  wcPaidRiskResetChanges: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
}))
vi.mock('@/lib/wealthcharts-payout-risk-reset', () => ({
  wcPaidRiskResetChanges: mocks.wcPaidRiskResetChanges,
}))

import {
  previewWealthchartsEquityResetReconciliation,
  reconcileWealthchartsEquityResetMarkers,
} from '@/lib/wealthcharts-equity-reset-reconcile'

const exactRow = {
  payout_id: 'payout-1',
  account_id: 'account-1',
  risk_contract_version: 1,
  risk_generation: 1,
  attempt_at: new Date('2026-08-13T12:00:00.000Z'),
  frozen: '52122.50',
  account_size: '50000.00',
  external_account_id: 'wc-1',
  email: 'trader@example.com',
  before_balance: '52122.50',
  before_at: new Date('2026-08-13T11:59:59.000Z'),
  before_redis_message_id: '1000-1',
  after_balance: '50000.00',
  after_at: new Date('2026-08-13T12:00:01.250Z'),
  after_redis_message_id: '2000-1',
  fill_count: 0,
  quarantine_gap_count: 0,
  ingest_prefix_verified: true,
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.wcPaidRiskResetChanges.mockReturnValue({ eodTrailingStatus: 'enabled' })
})

describe('previewWealthchartsEquityResetReconciliation', () => {
  it('requires exact provider-frame proof and no intervening fill', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [exactRow] })
      .mockResolvedValueOnce({ rows: [] })

    const preview = await previewWealthchartsEquityResetReconciliation()

    expect(preview.proven).toHaveLength(1)
    expect(preview.proven[0]).toMatchObject({
      payoutId: 'payout-1',
      accountId: 'account-1',
      riskContractVersion: 1,
      riskGeneration: 1,
      gapSeconds: 1.25,
    })
    expect(preview.proven[0]).not.toHaveProperty('email')
    expect(preview.proven[0]).not.toHaveProperty('externalAccountId')
    expect(preview.proven[0]).not.toHaveProperty('beforeBalance')
    expect(preview.proven[0]).not.toHaveProperty('afterBalance')
    expect(preview.proven[0]).not.toHaveProperty('expectedDebit')
    const proofSql = String(mocks.query.mock.calls[0][0])
    expect(proofSql).toContain('s.raw_payload IS NOT NULL')
    expect(proofSql).toContain("s.redis_message_id ~ '^[0-9]+-[0-9]+$'")
    expect(proofSql).toContain('f.fill_time > pr.wc_equity_reset_attempt_at')
    expect(proofSql).toContain("split_part(f.redis_message_id, '-', 1)::numeric")
    expect(proofSql).toContain('FROM wc_stream_ingest_state AS ingest_state')
    expect(proofSql).toContain("pr.wc_equity_reset_status = 'v2_sending'")
    expect(proofSql).toContain("pr.wc_equity_reset_status = 'sending'")
    expect(preview.proven[0]?.ingestPrefixVerified).toBe(true)
  })

  it('leaves a transition unproven when the pre-frame is not the frozen anchor', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ ...exactRow, before_balance: '52100.00' }] })
      .mockResolvedValueOnce({ rows: [] })

    const preview = await previewWealthchartsEquityResetReconciliation()

    expect(preview.proven).toEqual([])
    expect(preview.unproven[0]?.reason).toContain('does not equal frozen anchor')
  })

  it('leaves exact frames unproven until the ingest prefix is freshly complete through the after frame', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ ...exactRow, ingest_prefix_verified: false }],
      })
      .mockResolvedValueOnce({ rows: [] })

    const preview = await previewWealthchartsEquityResetReconciliation()

    expect(preview.proven).toEqual([])
    expect(preview.unproven[0]).toMatchObject({
      ingestPrefixVerified: false,
    })
    expect(preview.unproven[0]?.reason).toContain('ingest prefix')
  })

  it('classifies only canonical trailing pending rows for local skip repair', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          payout_id: 'payout-trailing',
          account_id: 'account-trailing',
          account_size: 50000,
          account_style: 'track',
          billing_style: 'monthly',
          created_at: new Date('2026-08-01T00:00:00Z'),
          email: 'trailing@example.com',
        }],
      })
    mocks.wcPaidRiskResetChanges.mockReturnValue({ eodTrailingStatus: 'disabled' })

    const preview = await previewWealthchartsEquityResetReconciliation()

    expect(preview.localMarkerRepairs).toEqual([
      expect.objectContaining({ payoutId: 'payout-trailing', to: 'skipped_trailing' }),
    ])
  })
})

describe('reconcileWealthchartsEquityResetMarkers', () => {
  it('keeps trader/provider PII and raw balance proof out of response and audit payloads', () => {
    const source = readFileSync(resolve(
      process.cwd(),
      'src/lib/wealthcharts-equity-reset-reconcile.ts',
    ), 'utf8')
    expect(source).not.toContain('u.email')
    expect(source).not.toContain('externalAccountId: base.externalAccountId')
    expect(source).not.toContain('actor: { id: actorId, email: actorEmail }')
    expect(source).not.toContain('...proof,')
    expect(source).not.toContain('...repair,')
    expect(source).toContain('publicWcEquityResetReconcilePreview')
  })

  it('performs local CAS updates only for the proof and canonical skip', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [exactRow] })
      .mockResolvedValueOnce({
        rows: [{
          payout_id: 'payout-trailing',
          account_id: 'account-trailing',
          account_size: 50000,
          account_style: 'track',
          billing_style: 'monthly',
          created_at: new Date('2026-08-01T00:00:00Z'),
          email: 'trailing@example.com',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-trailing' }], rowCount: 1 })
    mocks.wcPaidRiskResetChanges.mockReturnValue({ eodTrailingStatus: 'disabled' })

    const result = await reconcileWealthchartsEquityResetMarkers({
      payoutId: 'payout-1',
      actor: { id: 'admin-1', email: 'Admin@Example.com' },
    })

    expect(result.results).toEqual([
      { payoutId: 'payout-1', outcome: 'submitted' },
      { payoutId: 'payout-trailing', outcome: 'skipped_trailing' },
    ])
    const writes = mocks.query.mock.calls
      .map(call => String(call[0]))
      .filter(sql => sql.includes('WITH payout_update AS'))
    expect(writes).toHaveLength(2)
    expect(writes[0]).toContain("wc_equity_reset_status = 'submitted'")
    expect(writes[0]).toContain("wc_equity_reset_status = 'sending'")
    expect(writes[0]).toContain('INSERT INTO webhook_logs')
    expect(writes[1]).toContain("wc_equity_reset_status = 'skipped_trailing'")
    expect(writes[1]).toContain('wc_equity_reset_attempt_at IS NULL')
    const proofPayload = JSON.parse(String(mocks.query.mock.calls[2][1][9]))
    expect(proofPayload.actorId).toBe('admin-1')
    expect(JSON.stringify(proofPayload)).not.toContain('admin@example.com')
    expect(proofPayload).not.toHaveProperty('beforeBalance')
    expect(proofPayload).not.toHaveProperty('afterBalance')
  })

  it('does not treat a lost compare-and-swap as success', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [exactRow] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })

    const result = await reconcileWealthchartsEquityResetMarkers({
      payoutId: 'payout-1',
      actor: { id: 'admin-1', email: 'admin@example.com' },
    })

    expect(result.results).toEqual([{ payoutId: 'payout-1', outcome: 'lost_cas' }])
  })

  it('atomically binds v2 provider evidence, marker, and authenticated actor audit', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{
        ...exactRow,
        risk_contract_version: 2,
        risk_generation: 7,
        ledger_anchor: '52122.50',
        ledger_expected_debit: '2122.50',
        ledger_equity_intent: 'debit_required',
      }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }], rowCount: 1 })

    const result = await reconcileWealthchartsEquityResetMarkers({
      payoutId: 'payout-1',
      actor: { id: 'admin-2', email: 'ADMIN2@example.com' },
    })

    expect(result.results).toEqual([{ payoutId: 'payout-1', outcome: 'submitted' }])
    const [statement, params] = mocks.query.mock.calls[2]
    expect(String(statement)).toContain('UPDATE wc_payout_risk_reset_attempts AS attempt')
    expect(String(statement)).toContain("equity_confirmation_status = 'provider_confirmed'")
    expect(String(statement)).toContain('FROM wc_account_snapshots AS before_frame')
    expect(String(statement)).toContain('FROM wc_account_snapshots AS after_frame')
    expect(String(statement)).toContain('FROM wc_fills AS fill')
    expect(String(statement)).toContain('FROM wc_stream_quarantine AS gap')
    expect(String(statement)).toContain('FROM wc_stream_ingest_state AS ingest_state')
    expect(String(statement)).toContain('before_frame.raw_payload IS NOT NULL')
    expect(String(statement)).toContain('after_frame.raw_payload IS NOT NULL')
    expect(String(statement)).toContain('INSERT INTO webhook_logs')
    expect(String(statement)).toContain("wc_equity_reset_status = 'v2_submitted'")
    expect(String(statement)).toContain("wc_equity_reset_status = 'v2_sending'")
    expect(String(statement)).toContain('payout.wc_risk_reset_contract_version = 2')
    expect(params[3]).toBe(7)
    expect(params[4]).toBe('1000-1')
    expect(params[6]).toBe('2000-1')
    const payload = JSON.parse(String(params[12]))
    expect(payload).toMatchObject({
      actorId: 'admin-2',
      payoutId: 'payout-1',
      accountId: 'account-1',
      riskContractVersion: 2,
      riskGeneration: 7,
    })
    expect(JSON.stringify(payload)).not.toContain('admin2@example.com')
    expect(payload).not.toHaveProperty('beforeBalance')
    expect(payload).not.toHaveProperty('afterBalance')
  })

  it('refuses a proof candidate when unresolved quarantine overlaps the provider transition', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ ...exactRow, quarantine_gap_count: 1 }],
      })
      .mockResolvedValueOnce({ rows: [] })

    const result = await reconcileWealthchartsEquityResetMarkers({
      payoutId: 'payout-1',
      actor: { id: 'admin-3', email: 'admin3@example.com' },
    })

    expect(result.preview.proven).toEqual([])
    expect(result.preview.unproven[0]?.reason).toContain('quarantine gap')
    expect(result.results).toEqual([])
    expect(mocks.query).toHaveBeenCalledTimes(2)
  })
})
