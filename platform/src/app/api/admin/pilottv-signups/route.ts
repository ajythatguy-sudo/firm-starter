import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  listPilotTVSignups,
  updatePilotTVSignupStatus,
  deletePilotTVSignup,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

const ALLOWED_STATUSES = new Set(['new', 'contacted', 'scheduled', 'done', 'skipped'])

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Unauthorized', status: 403 as const }
  return { user }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const signups = await listPilotTVSignups(1000)
    return NextResponse.json({ signups })
  } catch (error: any) {
    console.error('[Admin PilotTV] GET error:', error?.message)
    return NextResponse.json({ error: 'Failed to load signups' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const body = await request.json().catch(() => ({}))
    const id = Number(body.id)
    const status = typeof body.status === 'string' ? body.status.toLowerCase() : ''
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: 'Invalid id' }, { status: 400 })
    }
    if (!ALLOWED_STATUSES.has(status)) {
      return NextResponse.json({ error: `Invalid status: ${status}` }, { status: 400 })
    }
    const ok = await updatePilotTVSignupStatus(id, status)
    if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Admin PilotTV] PATCH error:', error?.message)
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: 'Invalid id' }, { status: 400 })
    }
    const ok = await deletePilotTVSignup(id)
    if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Admin PilotTV] DELETE error:', error?.message)
    return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
  }
}
