import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserByEmail,
  getUserById,
  getAccountsByUserId,
} from '@/lib/db'
import { getAccountsByUserId as volGetAccountsByUserId } from '@/lib/volumetrica'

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
    const email = searchParams.get('email')?.trim().toLowerCase()
    const userId = searchParams.get('userId')?.trim()

    if (!email && !userId) {
      return NextResponse.json({ error: 'email or userId query param required' }, { status: 400 })
    }

    const user = email ? await getUserByEmail(email) : userId ? await getUserById(userId) : null
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const localAccounts = await getAccountsByUserId(user.id)

    let volAccounts: any[] = []
    let volError: string | undefined
    if (user.volumetricaUserId) {
      const v = await volGetAccountsByUserId(user.volumetricaUserId)
      if (v.success && v.data) {
        volAccounts = v.data
      } else {
        volError = v.message || 'Volumetrica list failed'
      }
    }

    const linkedVolIds = new Set(localAccounts.map(a => a.volumetricaAccountId))
    const orphans = volAccounts.filter(v => v.accountId && !linkedVolIds.has(v.accountId))

    const volIdsSet = new Set(volAccounts.map(v => v.accountId).filter(Boolean))
    const stale = localAccounts.filter(a =>
      a.volumetricaAccountId &&
      a.volumetricaAccountId !== 'pending' &&
      !volIdsSet.has(a.volumetricaAccountId),
    )

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        surname: user.surname,
        volumetricaUserId: user.volumetricaUserId,
        platform: user.platform,
        subscriptionStatus: user.subscriptionStatus,
      },
      localAccounts: localAccounts.map(a => ({
        id: a.id,
        volumetricaAccountId: a.volumetricaAccountId,
        accountType: a.accountType,
        accountSize: a.accountSize,
        status: a.status,
        billingStyle: a.billingStyle,
        fundedEvalAccountId: a.fundedEvalAccountId,
        provisioningStatus: a.provisioningStatus,
        stripePaymentId: a.stripePaymentId,
        createdAt: a.createdAt,
      })),
      volAccounts: volAccounts.map(v => ({
        accountId: v.accountId,
        header: v.header,
        description: v.description,
        status: v.status,
        statusLabel: typeof v.status === 'number'
          ? ({ 0: 'init', 1: 'active', 2: 'passed', 3: 'paused', 4: 'failed', 8: 'disabled' } as Record<number, string>)[v.status] || `vol-status-${v.status}`
          : String(v.status),
        tradingRuleId: v.tradingRuleId,
        balance: v.balance,
        equity: v.equity,
        initialBalance: v.initialBalance,
      })),
      diff: {
        volOrphansNotLinkedLocally: orphans.map(v => ({
          accountId: v.accountId,
          header: v.header,
          description: v.description,
          status: v.status,
          tradingRuleId: v.tradingRuleId,
        })),
        localStaleNotInVol: stale.map(a => ({
          id: a.id,
          volumetricaAccountId: a.volumetricaAccountId,
          accountType: a.accountType,
          status: a.status,
        })),
      },
      volError,
    })
  } catch (error: any) {
    console.error('[AdminUserInspect] Error:', error)
    return NextResponse.json({ error: error?.message || 'Inspect failed' }, { status: 500 })
  }
}
