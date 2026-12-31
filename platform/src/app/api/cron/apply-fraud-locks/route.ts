import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  listUsersWithPendingVendorPause,
  clearCaseFreezeVendorPending,
} from '@/lib/db'
import { applyVendorPausesForCase } from '@/lib/case-freeze'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()

    const pending = await listUsersWithPendingVendorPause(25)
    let cleared = 0
    let retained = 0
    const results: Array<{ userId: string; actions: number; failures: number; cleared: boolean }> = []

    for (const u of pending) {
      try {
        const res = await applyVendorPausesForCase(u.id, {
          actor: 'system:apply-fraud-locks',
          reason: u.caseFreezeReason,
          caseGeneration: u.caseVendorGeneration,
        })

        if (res.failures.length === 0) {
          const didClear = await clearCaseFreezeVendorPending(
            u.id,
            u.caseVendorGeneration,
          )
          if (didClear) {
            cleared++
          } else {
            retained++
            console.warn(
              `[cron/apply-fraud-locks] ${u.id}: generation advanced while worker ran — newer marker kept`,
            )
          }
          results.push({
            userId: u.id,
            actions: res.actions.length,
            failures: 0,
            cleared: didClear,
          })
        } else {
          retained++
          console.warn(
            `[cron/apply-fraud-locks] ${u.id}: ${res.failures.length} vendor pause(s) failed — marker kept for retry`,
          )
          results.push({ userId: u.id, actions: res.actions.length, failures: res.failures.length, cleared: false })
        }
      } catch (err: any) {

        retained++
        console.error(`[cron/apply-fraud-locks] user ${u.id} threw (marker kept for retry):`, err?.message)
        results.push({ userId: u.id, actions: 0, failures: -1, cleared: false })
      }
    }

    console.log(
      `[cron/apply-fraud-locks] processed ${pending.length}: cleared ${cleared}, retained ${retained}`,
    )
    return NextResponse.json({ ok: true, processed: pending.length, cleared, retained, results })
  } catch (err: any) {
    console.error('[cron/apply-fraud-locks] failed:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message }, { status: 200 })
  }
}
