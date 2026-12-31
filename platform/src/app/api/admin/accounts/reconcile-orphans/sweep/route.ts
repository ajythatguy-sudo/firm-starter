import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUsersForOrphanScan, markOrphanScanned } from '@/lib/db'
import { reconcileUserOrphans, type OrphanFinding } from '@/lib/orphan-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const dryRun: boolean = body.dryRun !== false
    const limit: number = Math.max(1, Math.min(500, body.limit ?? 100))
    const autoApplyOnly: boolean = body.autoApplyOnly !== false

    const users = await getUsersForOrphanScan(limit)

    let usersScanned = 0
    let totalOrphans = 0
    let totalApplied = 0
    let totalSkipped = 0
    let totalErrors = 0
    const perUser: Array<{
      userId: string
      email: string
      orphanCount: number
      applied: number
      skipped: number
      errors: number
      orphans: OrphanFinding[]
    }> = []

    for (const u of users) {
      try {
        const r = await reconcileUserOrphans(u.id, { dryRun, autoApplyOnly })
        if ('error' in r) {
          totalErrors++
          perUser.push({
            userId: u.id, email: u.email,
            orphanCount: 0, applied: 0, skipped: 0, errors: 1,
            orphans: [],
          })
          continue
        }
        usersScanned++
        totalOrphans += r.orphans.length
        totalApplied += r.applied.length
        totalSkipped += r.skipped.length
        totalErrors += r.errors.length

        if (!dryRun) {
          await markOrphanScanned(u.id)
        }

        if (r.orphans.length > 0) {
          perUser.push({
            userId: r.userId,
            email: r.email,
            orphanCount: r.orphans.length,
            applied: r.applied.length,
            skipped: r.skipped.length,
            errors: r.errors.length,
            orphans: r.orphans,
          })
        }
      } catch (err: any) {
        console.error('[AdminReconcileSweep] per-user error', u.id, err?.message)
        totalErrors++
      }
    }

    console.log("Application diagnostic [sweep/route.ts:81]"
    )

    return NextResponse.json({
      success: true,
      dryRun,
      autoApplyOnly,
      usersConsidered: users.length,
      usersScanned,
      totalOrphans,
      totalApplied,
      totalSkipped,
      totalErrors,
      perUser,
    })
  } catch (error: any) {
    console.error('[AdminReconcileSweep] Error:', error)
    return NextResponse.json({ error: error?.message || 'Sweep failed' }, { status: 500 })
  }
}
