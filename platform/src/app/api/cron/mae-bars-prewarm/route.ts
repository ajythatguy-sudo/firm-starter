import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensurePrewarmSchema,
  pickPrewarmCandidates,
  prewarmPayoutBars,
  recordPrewarm,
} from '@/lib/mae-bars-prewarm'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const BATCH = 4
const BUDGET_MS = 230_000

const PER_PAYOUT_MS = 55_000

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  try {
    await ensurePrewarmSchema()
  } catch (err: any) {
    console.error('[cron/mae-bars-prewarm] schema failed:', err?.message)
    return NextResponse.json({ ok: false, error: 'schema', detail: err?.message })
  }

  let candidates: Awaited<ReturnType<typeof pickPrewarmCandidates>> = []
  try {
    candidates = await pickPrewarmCandidates(BATCH)
  } catch (err: any) {
    console.error('[cron/mae-bars-prewarm] candidate pick failed:', err?.message)
    return NextResponse.json({ ok: false, error: 'candidates', detail: err?.message })
  }

  const results = []
  for (const c of candidates) {
    const spent = Date.now() - startedAt
    if (spent > BUDGET_MS - 20_000) break
    const share = Math.min(PER_PAYOUT_MS, BUDGET_MS - spent)
    const r = await prewarmPayoutBars(c, share)
    await recordPrewarm(r)
    results.push({
      id: r.payoutId, provider: r.provider, positions: r.positions,
      resolved: r.resolved, unresolved: r.unresolved,
      source: r.barsSource, failures: r.failures, error: r.error,
    })
    console.log(`[cron/mae-bars-prewarm] ${r.payoutId}: ${r.resolved}/${r.positions} resolved`
      + ` (${r.unresolved} unresolved)` + (r.error ? ` err=${r.error}` : ''))
  }

  return NextResponse.json({
    ok: true,
    attempted: results.length,
    warmed: results.filter(r => !r.error).length,
    results,
  })
}
