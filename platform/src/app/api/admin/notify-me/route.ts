import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  listNotifyMe,
  deleteNotifyMe,
  notifyMeCountsByCategory,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

const ALLOWED_CATEGORIES = new Set(['checkout', 'tradesea'])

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

    const category = request.nextUrl.searchParams.get('category')?.trim() || undefined
    if (category && !ALLOWED_CATEGORIES.has(category)) {
      return NextResponse.json({ error: `Invalid category: ${category}` }, { status: 400 })
    }

    const requestedLimit = Number(request.nextUrl.searchParams.get('limit') || 500)
    const requestedOffset = Number(request.nextUrl.searchParams.get('offset') || 0)
    if (
      !Number.isSafeInteger(requestedLimit)
      || requestedLimit < 1
      || requestedLimit > 500
      || !Number.isSafeInteger(requestedOffset)
      || requestedOffset < 0
    ) {
      return NextResponse.json({ error: 'Invalid pagination' }, { status: 400 })
    }

    const [entries, counts] = await Promise.all([
      listNotifyMe({
        category,
        limit: requestedLimit,
        offset: requestedOffset,
      }),
      notifyMeCountsByCategory(),
    ])
    const total = category
      ? counts[category] || 0
      : Object.values(counts).reduce((sum, count) => sum + count, 0)
    return NextResponse.json({
      entries,
      counts,
      pagination: {
        limit: requestedLimit,
        offset: requestedOffset,
        total,
        hasMore: requestedOffset + entries.length < total,
      },
    })
  } catch (error: any) {
    console.error('[Admin Notify-Me] GET error:', error?.message)
    return NextResponse.json({ error: 'Failed to load waitlist' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const email = request.nextUrl.searchParams.get('email')?.trim() || ''
    const category = request.nextUrl.searchParams.get('category')?.trim() || ''
    if (!email || !category) {
      return NextResponse.json({ error: 'email and category required' }, { status: 400 })
    }
    if (!ALLOWED_CATEGORIES.has(category)) {
      return NextResponse.json({ error: `Invalid category: ${category}` }, { status: 400 })
    }

    const ok = await deleteNotifyMe(email, category)
    if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Admin Notify-Me] DELETE error:', error?.message)
    return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
  }
}
