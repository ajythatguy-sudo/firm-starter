import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, getUserById } from '@/lib/db'
import { PAYOUT_RULES, accountTraderSharePct } from '@/lib/accountRules'
import { payoutTraderNetUsd } from '@/lib/payout-dispatch-terms'
import { PAYOUT_TOS_VERSION, renderPayoutTosText, type PayoutTosFacts } from '@/lib/payoutTos'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const url = new URL(request.url)
    const accountId = (url.searchParams.get('accountId') || '').trim()
    const method = (url.searchParams.get('method') || 'ach').trim().toLowerCase()
    const amountRaw = Number(url.searchParams.get('amount'))
    const amount = Number.isFinite(amountRaw) && amountRaw > 0 ? Math.round(amountRaw) : 0

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    const holderName = `${user.name || ''} ${(user as any).surname || ''}`.trim() || (user.name || '')

    const accounts = await getAccountsByUserId(payload.userId)
    const account = accounts.find(
      (a) => a.id === accountId || a.volumetricaAccountId === accountId || a.externalAccountId === accountId,
    )
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    const splitBasis = account.splitBasisAt ?? account.createdAt
    const traderSharePct = accountTraderSharePct(splitBasis)
    const methodLabelMap: Record<string, string> = {
      ach: 'Bank transfer (ACH)',
      wire: 'Domestic wire',
      wise: 'Wise (international)',
    }
    const facts: PayoutTosFacts = {
      grossAmount: amount,
      sizeLabel: `$${Number(account.accountSize).toLocaleString('en-US')}`,
      accountRef: `${account.accountStyle ? `${account.accountStyle} ` : ''}${Math.round(Number(account.accountSize) / 1000)}K`,
      methodLabel: methodLabelMap[method] ?? method,
      traderSharePct,

      netEstimate: payoutTraderNetUsd(amount, traderSharePct) ?? 0,
      processingMaxDays: PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS,
    }
    const text = renderPayoutTosText(facts)
    return NextResponse.json({ version: PAYOUT_TOS_VERSION, text, holderName, facts })
  } catch (error: any) {
    console.error('[Payouts][GET /tos] error:', error?.message)
    return NextResponse.json({ error: 'Failed to load payout agreement' }, { status: 500 })
  }
}
