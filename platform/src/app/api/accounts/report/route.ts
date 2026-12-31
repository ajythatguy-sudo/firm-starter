import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountById } from '@/lib/db'
import { getAccountReport } from '@/lib/volumetrica'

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

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const { searchParams } = new URL(request.url)
    const accountId = searchParams.get('accountId')
    const startDt = searchParams.get('startDt')

    if (!accountId || !startDt) {
      return NextResponse.json({ error: 'accountId and startDt are required' }, { status: 400 })
    }

    const account = await getAccountById(accountId)
    if (!account || account.userId !== user.id) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const provider = (account.provider || 'volumetrica').toLowerCase()
    if (provider === 'tradesea' || provider === 'wealthcharts') {
      return NextResponse.json({
        success: true,
        report: null,
        available: false,
        provider,
        message: 'Detailed Volumetrica-style report export is not available for this provider.',
      })
    }

    if (!account.volumetricaAccountId) {
      return NextResponse.json({ error: 'Account not provisioned' }, { status: 400 })
    }

    const result = await getAccountReport(account.volumetricaAccountId, startDt)

    if (!result.success) {
      return NextResponse.json({ error: 'Failed to fetch report: ' + (result.message || 'Unknown error') }, { status: 500 })
    }

    return NextResponse.json({ success: true, report: result.data })
  } catch (error: any) {
    console.error('[Account Report] Error:', error)
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  }
}
