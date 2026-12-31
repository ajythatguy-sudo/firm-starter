import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUsersPaginated } from '@/lib/db'
import { redactAdminUserSecrets } from '@/lib/admin-secret-egress'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50')))

    const { users, total } = await getUsersPaginated({
      page,
      limit,
      search: searchParams.get('search') || undefined,
      sortBy: searchParams.get('sortBy') || undefined,
      sortDir: (searchParams.get('sortDir') as 'asc' | 'desc') || undefined,
      status: searchParams.get('status') || undefined,
      kycStatus: searchParams.get('kycStatus') || undefined,
      isAffiliate: searchParams.get('isAffiliate') || undefined,
      emailVerified: searchParams.get('emailVerified') || undefined,
      isProfessional: searchParams.get('isProfessional') || undefined,
    })
    const sanitized = users.map(user => redactAdminUserSecrets(user as unknown as Record<string, unknown>))

    return NextResponse.json({
      users: sanitized,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total,
      }
    })
  } catch (error: any) {
    console.error('[Admin Users API] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 })
  }
}
