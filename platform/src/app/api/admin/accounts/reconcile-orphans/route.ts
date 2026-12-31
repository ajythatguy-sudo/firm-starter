import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { reconcileUserOrphans } from '@/lib/orphan-reconcile'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const userId: string | undefined = body.userId
    const dryRun: boolean = body.dryRun !== false

    if (!userId || typeof userId !== 'string') {
      return NextResponse.json({ error: 'userId required' }, { status: 400 })
    }

    const result = await reconcileUserOrphans(userId, { dryRun })
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    console.log("Application diagnostic [reconcile-orphans/route.ts:32]"
    )

    return NextResponse.json({ success: true, dryRun, ...result })
  } catch (error: any) {
    console.error('[AdminReconcile] Error:', error)
    return NextResponse.json({ error: error?.message || 'Reconcile failed' }, { status: 500 })
  }
}
