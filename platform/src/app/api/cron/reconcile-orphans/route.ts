import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getUsersForOrphanScan, markOrphanScanned } from '@/lib/db'
import { reconcileUserOrphans } from '@/lib/orphan-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const users = await getUsersForOrphanScan(50)

    let usersScanned = 0
    let totalOrphans = 0
    let totalApplied = 0
    let totalSkipped = 0
    let totalDisabled = 0
    let totalErrors = 0

    for (const u of users) {
      try {

        const r = await reconcileUserOrphans(u.id, { dryRun: false, autoApplyOnly: true })

        if ('error' in r) {
          totalErrors++

          await markOrphanScanned(u.id).catch(() => {})
          continue
        }

        usersScanned++
        totalOrphans += r.orphans.length
        totalApplied += r.applied.length
        totalSkipped += r.skipped.length
        totalDisabled += r.disabled.length
        totalErrors += r.errors.length

        if (r.applied.length > 0 || r.skipped.length > 0 || r.disabled.length > 0 || r.errors.length > 0) {
          console.log("Application diagnostic [reconcile-orphans/route.ts:44]"
          )
        }

        await markOrphanScanned(u.id)
      } catch (err: any) {
        console.error('[CronReconcile] per-user error', u.id, err?.message)
        totalErrors++

        await markOrphanScanned(u.id).catch(() => {})
      }
    }

    console.log(
      `[CronReconcile] tick: ${usersScanned}/${users.length} users, ${totalOrphans} orphans, ` +
      `${totalApplied} applied, ${totalSkipped} skipped, ${totalDisabled} disabled, ${totalErrors} errors`,
    )

    return NextResponse.json({
      processed: usersScanned,
      considered: users.length,
      totalOrphans,
      totalApplied,
      totalSkipped,
      totalDisabled,
      totalErrors,
    })
  } catch (error: any) {
    console.error('[CronReconcile] Error:', error)
    return NextResponse.json({ error: error?.message || 'Cron failed' }, { status: 500 })
  }
}
