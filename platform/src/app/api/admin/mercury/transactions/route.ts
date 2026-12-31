import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getMercuryTransactionsPaginated } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const page = Number(searchParams.get('page')) || 1
    const limit = Number(searchParams.get('limit')) || 50
    const categoryRaw = searchParams.get('category')
    const allowedCategories = ['ads', 'volumetrica', 'payouts', 'other', 'unreviewed'] as const
    const category = (allowedCategories as readonly string[]).includes(categoryRaw || '')
      ? (categoryRaw as typeof allowedCategories[number])
      : undefined
    const search = searchParams.get('search') || undefined

    const { rows, total } = await getMercuryTransactionsPaginated({ page, limit, category, search })

    return NextResponse.json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      rows,
    })
  } catch (error: any) {
    console.error('[AdminMercuryTransactions] Error:', error)
    return NextResponse.json({ error: error?.message || 'Fetch failed' }, { status: 500 })
  }
}
