import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  getStuckCommissionCreditClaims,
  resolveStuckCommissionCreditClaim,
} from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const STUCK_AFTER_MINUTES = 15

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  const stuck = await getStuckCommissionCreditClaims(STUCK_AFTER_MINUTES, 100)

  const resolved: Array<{ payoutId: string; affiliateUserId: string; action: string; restored: boolean; restoredCents: number; accountId?: string }> = []
  const skipped: Array<{ payoutId: string; reason: string }> = []
  const errors: Array<{ payoutId: string; error: string }> = []

  for (const row of stuck) {
    try {
      const result = await resolveStuckCommissionCreditClaim(row.id)
      if (!result.resolved) {

        skipped.push({ payoutId: row.id, reason: 'no longer stuck (concurrent finalize/resolve)' })
        continue
      }

      resolved.push({
        payoutId: row.id,
        affiliateUserId: result.payout.affiliateUserId,
        action: result.action,
        restored: result.restored,
        restoredCents: result.restoredCents,
        ...(result.action === 'finalized-recovered' ? { accountId: result.accountId } : {}),
      })
    } catch (err: any) {
      errors.push({ payoutId: row.id, error: err?.message ?? 'unknown' })
    }
  }

  const restoredCount = resolved.filter(r => r.restored).length
  const finalizedRecoveredCount = resolved.filter(r => r.action === 'finalized-recovered').length

  if (resolved.length || errors.length) {
    console.log(
      `[cron/sweep-stuck-credit-redemptions] found ${stuck.length} stuck (>${STUCK_AFTER_MINUTES}m); ` +
      `resolved ${resolved.length} (${restoredCount} with balance restore, ${finalizedRecoveredCount} finalized-recovered), ` +
      `skipped ${skipped.length}, errors ${errors.length}.`,
    )
  }

  return NextResponse.json({
    ok: true,
    found: stuck.length,
    resolvedCount: resolved.length,
    restoredCount,
    finalizedRecoveredCount,
    skippedCount: skipped.length,
    errorCount: errors.length,
    resolved,
    skipped,
    errors,
  })
}
