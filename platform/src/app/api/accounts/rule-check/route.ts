import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { computeAccountRuleCheck } from '@/lib/account-rule-check'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const accountId = searchParams.get('accountId')
    if (!accountId) {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
    }

    const accounts = await getAccountsByUserId(payload.userId)
    const account = accounts.find(
      a => a.id === accountId || a.volumetricaAccountId === accountId,
    )
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const ruleCheck = await computeAccountRuleCheck(account)
    return NextResponse.json({ ruleCheck })
  } catch (error) {
    console.error('[RuleCheck] route error:', error)
    return NextResponse.json({ error: 'Failed to compute rule check' }, { status: 500 })
  }
}
