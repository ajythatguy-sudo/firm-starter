import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  assertV2Schema: vi.fn(),
}))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlQuery(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureSchema: vi.fn().mockResolvedValue(undefined),
  assertWcPayoutRiskResetV2SchemaReady: mocks.assertV2Schema,
}))

import { initializeWealthchartsRequestRiskReset } from '@/lib/wealthcharts-payout-risk-reset'

const lib = () => readFileSync(
  new URL('../../src/lib/wealthcharts-payout-risk-reset.ts', import.meta.url), 'utf8')
const submitRoute = () => readFileSync(
  new URL('../../src/app/api/payouts/route.ts', import.meta.url), 'utf8')

describe('CHRONOLOGY — the anchor is the request instant', () => {
  it('the claim anchors the frozen balance at pr.created_at, never paid_at', () => {
    const s = lib()

    expect(s).toContain('AND s.observed_at <= pr.created_at')
    expect(s).not.toContain('s.observed_at <= COALESCE(pr.paid_at')
  })

  it('anchors only to a canonical provider frame and never account_size', () => {
    const claim = lib().slice(
      lib().indexOf('WITH candidate AS'),
      lib().indexOf('const claim = claimed.rows[0]'),
    )
    expect(claim).toContain('AND s.raw_payload IS NOT NULL')
    expect(claim).toContain("AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'")
    expect(claim).toContain('ORDER BY s.observed_at DESC, s.id DESC')
    expect(claim).toContain('AND candidate.reset_balance IS NOT NULL')
    expect(claim).not.toMatch(/a\.account_size\s*\)\s+AS reset_balance/)
  })

  it('freeze-once survives: an already-frozen balance is never re-derived', () => {

    const claim = lib().slice(lib().indexOf('WITH candidate AS'))
    expect(claim.indexOf('COALESCE(\n                pr.wc_risk_reset_balance')).toBeGreaterThanOrEqual(0)
  })
})

describe('REJECTED-PREDECESSOR — rejection must not strand the next cycle', () => {
  it('the claim is status-blind: no pr.status filter remains', () => {
    const s = lib()
    expect(s).not.toMatch(/AND pr\.status = 'paid'/)
  })

  it('the sweep retries regardless of payout status, in cycle (created_at) order', () => {
    const sweep = lib().slice(lib().indexOf('retryPendingWealthchartsPaidRiskResets'))
    expect(sweep).not.toContain(`pr.status = 'paid'`)
    expect(sweep).toContain('ORDER BY pr.created_at ASC')
  })
})

describe('SINGLE-FIRE — request-init and paid-flip-init cannot both fire', () => {
  beforeEach(() => {
    mocks.sqlQuery.mockReset()
    mocks.assertV2Schema.mockReset().mockResolvedValue(undefined)
  })

  it('the request-time initializer claims ONLY a NULL marker', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 'p1' }], rowCount: 1 })
    await expect(initializeWealthchartsRequestRiskReset('p1')).resolves.toBe(true)
    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')
    expect(q).toContain('pr.wc_risk_reset_status IS NULL')
    expect(q).toContain(`LOWER(COALESCE(a.provider, '')) = 'wealthcharts'`)
  })

  it('reports false when the marker was already owned (paid-flip won, or a dupe request)', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(initializeWealthchartsRequestRiskReset('p1')).resolves.toBe(false)
  })

  it('paid-flip rails use the versioned initializer rather than legacy SQL literals', () => {
    for (const path of [
      'src/app/api/admin/payouts/wise-callback/route.ts',
      'src/app/api/cron/poll-mercury-sends/route.ts',
    ]) {
      const s = readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
      expect(s, path).toContain('initializeWealthchartsRequestRiskReset(')
      expect(s, path).not.toContain("THEN 'pending'\n                  ELSE pr.wc_risk_reset_status")
    }
  })
})

describe('LATE-RETRY and WRONG-GENERATION', () => {
  it('only pending or ledger-proven pre-call failures are retryable', () => {
    const s = lib()
    expect(s).toContain(`pr.wc_risk_reset_status = 'v2_pending'`)
    expect(s).toContain(`pr.wc_risk_reset_status = 'v2_retryable'`)
    expect(s).toContain('prior_attempt.call_started_at IS NOT NULL')
    const sweep = s.slice(s.indexOf('retryPendingWealthchartsPaidRiskResets'))
    expect(sweep).toContain("wc_risk_reset_status = 'v2_needs_review'")
    expect(sweep).not.toContain("pr.wc_risk_reset_status = 'v2_sending'")
  })

  it('the generation fence still guards the submitted stamp', () => {
    const s = lib()
    expect(s).toContain('AND wc_risk_reset_generation = $2')
    expect(s).toContain(`AND wc_risk_reset_status = 'v2_sending'`)
  })
})

describe('the submit route fires the outbox at request time', () => {
  it('the ENABLE ALWAYS admission trigger atomically arms the marker and the route registers execution with waitUntil', () => {
    const s = submitRoute()
    const db = readFileSync(new URL('../../src/lib/db.ts', import.meta.url), 'utf8')
    const admission = readFileSync(
      new URL('../../src/lib/wc-payout-risk-reset-v2-admission.ts', import.meta.url),
      'utf8',
    )
    expect(db).toContain('wc_risk_reset_contract_version')
    expect(admission).toContain("NEW.wc_risk_reset_status := 'v2_pending'")
    expect(admission).toContain("WHEN COALESCE(funded_account, FALSE) THEN 'v2_pending'")
    expect(admission).toContain('wc_equity_reset_status')
    expect(admission).toContain('ENABLE ALWAYS TRIGGER trg_payout_requests_wc_risk_reset_v2')
    expect(s).toContain('waitUntil(ensureWealthchartsPaidRiskReset(payout.id)')
  })

  it('fails WC submission closed while Phase B is dark and arms before allocating the request boundary', () => {
    const s = submitRoute()
    const disabledGate = s.indexOf('wealthcharts_risk_reset_v2_not_enabled')
    const schemaCertification = s.indexOf('await assertWcPayoutRiskResetV2SchemaReady()')
    const executionArm = s.indexOf('await allocateWcPayoutRiskResetV2Boundary()')
    const identityAllocation = s.indexOf(
      'const payoutRequestIdentity = createPayoutRequestIdentity()',
    )
    const payoutInsert = s.indexOf('await createPayoutRequest({')
    const resetDispatch = s.indexOf(
      'waitUntil(ensureWealthchartsPaidRiskReset(payout.id)',
    )

    expect(disabledGate).toBeGreaterThanOrEqual(0)
    expect(s).toContain("code: 'wealthcharts_risk_reset_v2_not_enabled'")
    expect(schemaCertification).toBeGreaterThan(disabledGate)
    expect(executionArm).toBeGreaterThan(schemaCertification)
    expect(identityAllocation).toBeGreaterThan(executionArm)
    expect(payoutInsert).toBeGreaterThan(identityAllocation)
    expect(resetDispatch).toBeGreaterThan(payoutInsert)
    expect(s).toContain(').boundaryCreatedAt')
    expect(s).toContain(': wcRiskResetV2RequestBoundary')
    expect(s).toContain('const payoutRequestBoundaryCreatedAt =')
  })

  it('requires a fresh complete WC prefix before INSERT and rechecks it before dispatch', () => {
    const s = submitRoute()
    const firstPrefixGate = s.indexOf(
      'if (!verifiedPrefix || !wealthchartsEvidenceEndCursor)',
    )
    const finalPrefixGate = s.indexOf('if (!finalVerifiedPrefix)')
    const payoutInsert = s.indexOf('await createPayoutRequest({')
    const resetDispatch = s.indexOf(
      'waitUntil(ensureWealthchartsPaidRiskReset(payout.id)',
    )

    expect(firstPrefixGate).toBeGreaterThanOrEqual(0)
    expect(finalPrefixGate).toBeGreaterThan(firstPrefixGate)
    expect(payoutInsert).toBeGreaterThan(finalPrefixGate)
    expect(resetDispatch).toBeGreaterThan(payoutInsert)
    expect(s.slice(firstPrefixGate, payoutInsert)).toContain('status: 503')
  })

  it('refuses an aged v2 request boundary before the payout INSERT', () => {
    const db = readFileSync(new URL('../../src/lib/db.ts', import.meta.url), 'utf8')
    const ageGate = db.indexOf(
      'requestedAtMs < wcV2DatabaseNowMs - 5 * 60 * 1_000',
    )
    const payoutInsert = db.indexOf('INSERT INTO payout_requests', ageGate)

    expect(ageGate).toBeGreaterThanOrEqual(0)
    expect(db.slice(ageGate, payoutInsert)).toContain(
      'Payout request boundary is too old for WealthCharts v2 execution',
    )
    expect(payoutInsert).toBeGreaterThan(ageGate)
  })

  it('scopes execution epoch and age checks to canonical WC account authority', () => {
    const db = readFileSync(new URL('../../src/lib/db.ts', import.meta.url), 'utf8')
    const canonicalLookup = db.indexOf(
      "SELECT LOWER(COALESCE(provider, '')) AS provider",
    )
    const canonicalDecision = db.indexOf(
      "String(authority.rows[0]?.provider ?? '') === 'wealthcharts'",
      canonicalLookup,
    )
    const executionAllocation = db.indexOf(
      'if (wcV2ExecutionEnabled && canonicalWealthchartsAccount)',
      canonicalDecision,
    )
    const payoutInsert = db.indexOf('INSERT INTO payout_requests', executionAllocation)

    expect(canonicalLookup).toBeGreaterThanOrEqual(0)
    expect(canonicalDecision).toBeGreaterThan(canonicalLookup)
    expect(executionAllocation).toBeGreaterThan(canonicalDecision)
    expect(payoutInsert).toBeGreaterThan(executionAllocation)
    expect(db.slice(executionAllocation, payoutInsert)).toContain(
      'canonicalWealthchartsAccount\n    && wcV2DatabaseNowMs != null',
    )
  })

  it('payout-history read failure at submit stays fail-closed on the NEXT request', () => {

    expect(submitRoute()).toContain('riskResetVerified')
  })
})
