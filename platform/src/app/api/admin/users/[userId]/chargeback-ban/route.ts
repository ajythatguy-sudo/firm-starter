import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { enforceChargebackBan } from '@/lib/chargeback-ban'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()
    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const reason = typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 1000)
      : `Chargeback — sitewide ban (${target.email})`

    const result = await enforceChargebackBan(userId, { actor: auth.adminId, reason })

    console.log("Application diagnostic [chargeback-ban/route.ts:38]"
    )
    return NextResponse.json({ ok: true, ...result })
  } catch (error: any) {
    console.error('[Admin/chargeback-ban POST] error:', error?.message)
    return NextResponse.json({ error: 'Chargeback ban failed — re-run to retry' }, { status: 500 })
  }
}
