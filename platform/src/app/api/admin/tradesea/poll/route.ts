import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { runRithmicPoll } from '@/lib/rithmic/poll'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function POST(request: NextRequest) {
  const t0 = Date.now()
  console.log('[api/admin/tradesea/poll] POST start')
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) {
      console.warn('[api/admin/tradesea/poll] no auth cookie')
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      console.warn('[api/admin/tradesea/poll] invalid token')
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/poll] non-admin attempted: [poll/route.ts:30]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }
    console.log("[api/admin/tradesea/poll] [poll/route.ts:33]")

    const result = await runRithmicPoll()
    console.log(`[api/admin/tradesea/poll] OK scanned=${result.scanned} processed=${result.processed} rejected=${result.rejected} stillPending=${result.stillPending} errors=${result.errors.length} totalMs=${Date.now() - t0}`)
    return NextResponse.json({ success: true, ...result })
  } catch (err: any) {
    console.error(`[api/admin/tradesea/poll] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json({ error: 'Poll failed: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
