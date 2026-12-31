import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn() }))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlQuery(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureSchema: vi.fn().mockResolvedValue(undefined),
}))

import { pickPrewarmCandidates, prewarmPayoutBars } from '@/lib/mae-bars-prewarm'

const src = (rel: string) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

describe('candidate selection never wastes vendor spend', () => {
  beforeEach(() => mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [] }))

  it('skips payouts already fully resolved, and re-warms only after a cooldown', async () => {
    await pickPrewarmCandidates(4)
    const q = String(mocks.sqlQuery.mock.calls.at(-1)?.[0] ?? '')

    expect(q).toContain("last_warmed_at < NOW() - INTERVAL '6 hours'")
    expect(q).toContain("ai_eval_evidence->'mae'->>'unresolved')::int, 1) > 0")
    expect(q).toContain("status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')")

    expect(q).toContain('ORDER BY w.last_warmed_at ASC NULLS FIRST')
  })

  it('bounds the batch size', async () => {
    await pickPrewarmCandidates(9999)
    expect(mocks.sqlQuery.mock.calls.at(-1)?.[1]).toEqual([20])
  })
})

describe('the warmer cannot touch a verdict', () => {
  it('writes no payout state — only the prewarm marker', () => {
    const s = src('src/lib/mae-bars-prewarm.ts')
    expect(s).not.toContain('setPayoutAiEvalResult')
    expect(s).not.toContain('UPDATE payout_requests')
    expect(s).not.toContain('ai_eval_decision')

    expect(s).toContain('INSERT INTO mae_prewarm_state')
  })

  it('never throws into the cron', async () => {
    const r = await prewarmPayoutBars({
      id: 'p1', userId: 'u', accountId: 'a', provider: 'wealthcharts',
      createdAt: new Date().toISOString(), cycleStartIso: null, snapshot: null,
      volResetFired: false, accountSize: 50000, accountStyle: 'street',
      externalAccountId: null, volAccountId: null, accountCreatedAt: null,
    } as any, 1_000)
    expect(r.error).toBeTruthy()
    expect(r.positions).toBe(0)
  })

  it('refuses an unsupported provider rather than guessing', async () => {
    const r = await prewarmPayoutBars({
      id: 'p2', userId: 'u', accountId: 'a', provider: 'tradesea',
      createdAt: new Date().toISOString(), cycleStartIso: null, snapshot: { trades: [] },
      volResetFired: false, accountSize: 50000, accountStyle: 'street',
      externalAccountId: 'x', volAccountId: null, accountCreatedAt: null,
    } as any, 1_000)
    expect(r.error).toContain('unsupported_provider')
  })
})

describe('wiring', () => {
  it('the cron exists, is scheduled, and is budget-bounded', () => {
    const vercel = JSON.parse(src('vercel.json'))
    expect(vercel.crons.some((c: any) => c.path === '/api/cron/mae-bars-prewarm')).toBe(true)
    const route = src('src/app/api/cron/mae-bars-prewarm/route.ts')
    expect(route).toContain('verifyCronAuth')
    expect(route).toContain('BUDGET_MS')
    expect(route).toContain('PER_PAYOUT_MS')
  })

  it('reuses the evaluator builders so cache keys match exactly', () => {
    const s = src('src/lib/mae-bars-prewarm.ts')
    expect(s).toContain('positionsFromWealthcharts')
    expect(s).toContain('positionsFromVolumetricaFills')
    expect(s).toContain('resolveExecutionLedgerSource')
    expect(s).toContain('runMaeReconstruction')
  })
})
