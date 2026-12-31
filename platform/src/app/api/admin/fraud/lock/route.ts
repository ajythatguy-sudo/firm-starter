import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { lockUsersForReview } from '@/lib/fraud-lock'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const userIds = Array.isArray(body.userIds)
      ? body.userIds
          .filter((x: unknown) => typeof x === 'string' && x.trim())
          .map((x: string) => x.trim())
          .slice(0, 200)
      : []
    if (userIds.length === 0) {
      return NextResponse.json({ error: 'Body must include userIds: string[] (1-200 ids)' }, { status: 400 })
    }
    const reason = typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 100)
      : 'manual_review'

    const { locked, alreadyLocked, failed } = await lockUsersForReview(userIds, {
      reason,
      actor: `admin:${auth.adminId}`,
    })

    console.warn(
      `[Admin/fraud-lock] ${auth.adminId} reason=${reason}: ` +
      `locked ${locked.length}, alreadyLocked ${alreadyLocked.length}, failed ${failed.length}`,
    )
    return NextResponse.json({ ok: true, locked, alreadyLocked, failed })
  } catch (error: any) {
    console.error('[Admin/fraud-lock POST] error:', error?.message)
    return NextResponse.json({ error: 'Fraud lock failed' }, { status: 500 })
  }
}
