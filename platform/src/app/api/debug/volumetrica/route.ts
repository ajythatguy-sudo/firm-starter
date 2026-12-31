import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (process.env.ENABLE_DEBUG_ENDPOINTS !== 'true') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const { verifyToken } = await import('@/lib/auth')
  const { getUserById, getUserByEmail: getLocalUserByEmail, getAccountsByUserId } = await import('@/lib/db')
  const { getAccount: getVolAccount } = await import('@/lib/volumetrica')

  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const currentUser = await getUserById(payload.userId)
  if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  const testEmail = request.nextUrl.searchParams.get('email')
  if (!testEmail) return NextResponse.json({ error: 'email parameter required' }, { status: 400 })
  const localUser = await getLocalUserByEmail(testEmail)
  if (!localUser) return NextResponse.json({ error: 'User not found' })

  const localAccounts = await getAccountsByUserId(localUser.id)
  const results: any[] = []

  for (const acc of localAccounts.slice(0, 2)) {
    if (acc.volumetricaAccountId) {
      const result = await getVolAccount(acc.volumetricaAccountId)
      results.push({
        volumetricaAccountId: acc.volumetricaAccountId,
        success: result.success,
        normalized: result.data ? {
          header: result.data.header,
          balance: result.data.balance,
          equity: result.data.equity,
          status: result.data.status,
        } : null,
      })
    }
  }

  return NextResponse.json({ testingUser: testEmail, accounts: results })
}
