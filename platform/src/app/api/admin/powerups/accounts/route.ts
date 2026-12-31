import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema, listAccountsWithPowerups } from '@/lib/db'

export const dynamic = 'force-dynamic'

const ACCOUNTS_LIMIT = 500

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await ensureSchema()

    const query = (request.nextUrl.searchParams.get('query') ?? '').trim()
    const accounts = await listAccountsWithPowerups(query || undefined, ACCOUNTS_LIMIT)

    const truncated = accounts.length >= ACCOUNTS_LIMIT
    if (truncated) {
      console.warn("Application diagnostic [accounts/route.ts:27]"
      )
    }

    return NextResponse.json({
      success: true,
      accounts,
      count: accounts.length,
      truncated,
      limit: ACCOUNTS_LIMIT,
    })
  } catch (error: any) {
    console.error('[AdminPowerupsAccounts][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Failed to load powerup holders' }, { status: 500 })
  }
}
