import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountByVolumetricaId } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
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

    const body = await request.json()
    const { accountId, tradingRuleId } = body

    if (!accountId || !tradingRuleId) {
      return NextResponse.json({ error: 'Account ID and Trading Rule ID required' }, { status: 400 })
    }

    const localAccount = await getAccountByVolumetricaId(accountId)
    if (!localAccount) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const providerFence = adminAccountProviderFencePayload(
      'Trading rule change',
      resolveStoredAccountProvider(localAccount),
      ['volumetrica'],
    )
    if (providerFence) {
      return NextResponse.json(providerFence, { status: 400 })
    }

    console.log(`[Admin] Changing trading rule for ${accountId} to ${tradingRuleId}`)

    const result = await volumetrica.changeTradingRuleForAccount(accountId, tradingRuleId)

    if (!result.success) {
      return NextResponse.json({
        error: 'Failed to change trading rule: ' + (result.message || 'Unknown error'),
      }, { status: 500 })
    }

    return NextResponse.json({
      success: true,
      message: 'Trading rule changed successfully',
    })
  } catch (error: any) {
    console.error('[Admin] Change rule error:', error)
    return NextResponse.json({ error: 'Failed to change trading rule: ' + error.message }, { status: 500 })
  }
}
