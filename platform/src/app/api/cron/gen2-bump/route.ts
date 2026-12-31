import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getGen2BumpPlan, bumpAccountToGen3, type BumpResult } from '@/lib/gen2-bump'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const live = process.env.GEN2_BUMP_LIVE === 'true'
  const t0 = Date.now()

  const plan = await getGen2BumpPlan().catch((err: any) => {
    console.error('[gen2-bump] plan failed:', err?.message)
    return []
  })
  const ready = plan.filter((p) => p.bucket === 'BUMP_READY')

  const results: BumpResult[] = []
  for (const p of ready) {
    const r = await bumpAccountToGen3(p.accountId, { execute: live }).catch(
      (err: any): BumpResult => ({ accountId: p.accountId, bumped: false, reason: err?.message || 'threw' }),
    )
    results.push(r)
  }

  const bumped = results.filter((r) => r.bumped)
  const summary = {
    live,
    tookMs: Date.now() - t0,
    cohortAccts: plan.length,
    ready: ready.length,
    bumped: bumped.length,
    afterCycle: plan.filter((p) => p.bucket === 'BUMP_AFTER_CYCLE').length,
    blockedUnsigned: plan.filter((p) => p.bucket === 'BLOCKED_UNSIGNED').length,
    bumpedIds: bumped.map((r) => r.accountId),
    skipped: results.filter((r) => !r.bumped).map((r) => ({ acct: r.accountId, reason: r.reason })),
  }
  console.log("[gen2-bump] [gen2-bump/route.ts:41]")
  return NextResponse.json(summary)
}
