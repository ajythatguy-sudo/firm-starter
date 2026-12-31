import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn() }))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlQuery(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})

import {
  findWcEodRecoveryCandidates,
  findWealthchartsT1ReevalCandidates,
} from '@/lib/db'

const cronSrc = () => readFileSync(
  new URL('../../src/app/api/cron/run-payout-evals/route.ts', import.meta.url), 'utf8')
const evalSrc = () => readFileSync(
  new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url), 'utf8')

describe('candidate selection is scoped and self-terminating', () => {
  beforeEach(() => mocks.sqlQuery.mockReset())

  it('selects due current-generation pending WC bars claims plus legacy REVIEW rows', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [] })
    await findWealthchartsT1ReevalCandidates(2)
    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')
    expect(q).toContain(`volumetrica_account_id LIKE 'wealthcharts:%'`)
    expect(q).toContain(`pr.ai_eval_status = 'pending'`)
    expect(q).toContain(`pr.ai_eval_decision IS NULL`)
    expect(q).toContain(`pr.ai_eval_next_retry_at <= NOW()`)
    expect(q).toContain(`= pr.ai_eval_generation::text`)
    expect(q).toContain(`{evidence_contract,claims}`)
    expect(q).toContain(`claim->>'id' = 'drawdown_curve_unverifiable'`)
    expect(q).toContain(`ai_eval_decision = 'REVIEW'`)
    expect(q).toContain(`INTERVAL '26 hours'`)

    expect(q).toContain(`ai_eval_evaluated_at < pr.created_at + INTERVAL '26 hours'`)
  })

  it('fails to an empty list, never throws into the cron', async () => {

    mocks.sqlQuery.mockImplementation((q: any) =>
      String(q).includes('wealthcharts:%')
        ? Promise.reject(new Error('pg down'))
        : Promise.resolve({ rows: [] }))
    await expect(findWealthchartsT1ReevalCandidates(2)).resolves.toEqual([])
  })
})

describe('the sweep is wired where it can actually run', () => {
  it('runs BEFORE the master-switch early-return as evidence-queue maintenance', () => {
    const src = cronSrc()
    const sweep = src.indexOf('Phase 3 — WealthCharts T+1 re-evaluation sweep')
    const gate = src.indexOf('if (!isPayoutAutoEvalEnabled())')
    expect(sweep).toBeGreaterThan(0)
    expect(gate).toBeGreaterThan(0)
    expect(sweep).toBeLessThan(gate)
  })

  it('requeues into the standard evaluator and never calls the persist-only route', () => {
    const cron = cronSrc()
    expect(cron).toContain('requeuePayoutAiEval(payout.id)')
    expect(cron).not.toContain('?persist=1&caller=t1-sweep')
    expect(cron).not.toContain('?persist=1&caller=bars-vendor-recovery')
    expect(cron).not.toContain('?persist=1&caller=revision-sweep')

    expect(evalSrc()).toContain("searchParams.get('persist') === '1'")
  })

  it('is gated on wc_t1_reeval_enabled and budget-bounded', () => {
    const src = cronSrc()
    expect(src).toContain("wc_t1_reeval_enabled === true")
    const sweepBlock = src.slice(
      src.indexOf('Phase 3 — WealthCharts T+1'),
      src.indexOf('Master pause switch'))
    expect(sweepBlock).toContain('PAYOUT_EVAL_CLAIM_BUDGET_MS')
  })

  it('the flag exists in the schema and ships ENABLED', () => {
    expect(readFileSync(new URL('../../src/lib/claude-config.ts', import.meta.url), 'utf8'))
      .toContain('wc_t1_reeval_enabled: z.boolean()')
    expect(readFileSync(new URL('../../config/bot/bot-policy.yaml', import.meta.url), 'utf8'))
      .toMatch(/^wc_t1_reeval_enabled: true$/m)
  })
})

describe('bars-vendor recovery sweep (2026-07-28)', () => {
  beforeEach(() => mocks.sqlQuery.mockReset())

  it('selects payouts whose evidence records a vendor_* bar failure', async () => {
    const { findBarsVendorFailureReevalCandidates } = await import('@/lib/db')
    mocks.sqlQuery.mockResolvedValue({ rows: [] })
    await findBarsVendorFailureReevalCandidates(2)
    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')
    expect(q).toContain("jsonb_object_keys")
    expect(q).toContain("{evidence_receipts,bars_recovery,bars_failures}")
    expect(q).toContain("k LIKE 'vendor_%'")
    expect(q).toContain("ai_eval_status = 'pending'")
    expect(q).toContain("ai_eval_decision IS NULL")
    expect(q).toContain("= ai_eval_generation::text")

    expect(q).not.toContain('26 hours')
    expect(q).toContain("minutes')::interval")
  })

  it('fails to an empty list, never throws into the cron', async () => {
    mocks.sqlQuery.mockImplementation((q: any) =>
      String(q).includes("k LIKE 'vendor_%'")
        ? Promise.reject(new Error('pg down'))
        : Promise.resolve({ rows: [] }))
    const { findBarsVendorFailureReevalCandidates } = await import('@/lib/db')
    await expect(findBarsVendorFailureReevalCandidates(2)).resolves.toEqual([])
  })

  it('the cron PROBES vendor health and defers while it is down', () => {
    const src = cronSrc()
    const block = src.slice(src.indexOf('Phase 3b'), src.indexOf('Master pause switch'))
    expect(block).toContain('barsVendorHealthy()')

    expect(block).toContain('if (!vendorHealthy)')
    expect(block).toContain('deferring')

    expect(block.indexOf('findBarsVendorFailureReevalCandidates'))
      .toBeLessThan(block.indexOf('barsVendorHealthy()'))
  })

  it('the health probe treats zero bars as UNHEALTHY, not as proof', async () => {
    const src = readFileSync(
      new URL('../../src/lib/mae-reconstruction-run.ts', import.meta.url), 'utf8')
    const fn = src.slice(src.indexOf('export async function barsVendorHealthy'))

    expect(fn).toContain('r.bars.length > 0')
    expect(fn).toMatch(/catch \s*\{\s*return false/)
  })
})

describe('historical WealthCharts EOD evidence recovery', () => {
  beforeEach(() => mocks.sqlQuery.mockReset())

  it('selects named pending receipt dates only after report availability and with retry cooldown', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [] })

    await findWcEodRecoveryCandidates(1)

    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')
    expect(q).toContain('{evidence_receipts,wealthcharts_eod_boundary,gaps}')
    expect(q).toContain("gap LIKE 'session_unrecorded:%'")
    expect(q).toContain("gap LIKE 'session_not_clean:%'")
    expect(q).toContain("pr.ai_eval_status = 'pending'")
    expect(q).toContain("INTERVAL '5 hours 30 minutes'")
    expect(q).toContain("INTERVAL '6 hours'")
    expect(q).toContain("r.outcome IN ('ok', 'retention_expired')")
  })

  it('replays an improved ledger without probing and probes an unresolved date', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [
        {
          report_date: '2026-07-01',
          payout_ids: ['payout-a'],
          prior_outcome: 'ok',
        },
        {
          report_date: '2026-07-02',
          payout_ids: ['payout-b', 'payout-c'],
          prior_outcome: 'vendor_error',
        },
      ],
    })

    await expect(findWcEodRecoveryCandidates(2)).resolves.toEqual([
      {
        reportDate: '2026-07-01',
        payoutIds: ['payout-a'],
        probeRequired: false,
        priorOutcome: 'ok',
      },
      {
        reportDate: '2026-07-02',
        payoutIds: ['payout-b', 'payout-c'],
        probeRequired: true,
        priorOutcome: 'vendor_error',
      },
    ])
  })

  it('does not mistake the vendor cron HTTP 200 failure contract for recovered evidence', () => {
    const cron = cronSrc()
    const block = cron.slice(
      cron.indexOf('WealthCharts historical EOD evidence recovery'),
      cron.indexOf('Phase 3 — WealthCharts T+1'),
    )
    expect(block).toContain('response.json()')
    expect(block).toContain("responseBody?.ok === true")
    expect(block).toContain("responseBody?.recoveryOutcome === 'retention_expired'")
    expect(block).toContain('ledgerReadyForReplay = response.ok\n            && (')
  })
})
