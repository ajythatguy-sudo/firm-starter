import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, createTrade } from '@/lib/db'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow } from '@/lib/volumetrica'
import {
  ADMIN_ACCOUNT_IDENTITY_CHANGED,
  admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'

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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { accountId, startDt, endDt } = await request.json()

    if (!accountId) {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: accountId },
      operation: 'Admin Volumetrica trade backfill',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const account = admission.account
    const vendorAccountId = admission.vendorAccountId!

    const end = endDt || new Date().toISOString()
    const start = startDt || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()

    if (!await revalidateExactAdminAccountStrict(admission.identity)) {
      return NextResponse.json(
        ADMIN_ACCOUNT_IDENTITY_CHANGED,
        { status: 409 },
      )
    }

    console.log(`[Backfill] Fetching trades for account ${vendorAccountId} from ${start} to ${end}`)

    const result = await getHistoricalTrades(vendorAccountId, start, end)

    if (!result.success) {
      return NextResponse.json({
        error: 'Failed to fetch historical trades: ' + (result.message || 'Unknown error'),
      }, { status: 500 })
    }

    const trades = Array.isArray(result.data) ? result.data : []

    if (trades.length > 0) {
      console.log("[Backfill] Trade payload keys [backfill-trades/route.ts:71]")
    }

    const symbolMap = await getSymbolMap()
    if (!await revalidateExactAdminAccountStrict(admission.identity)) {
      return NextResponse.json(
        ADMIN_ACCOUNT_IDENTITY_CHANGED,
        { status: 409 },
      )
    }
    let inserted = 0
    let skipped = 0

    for (const trade of trades) {
      const t = normalizeTradeRow(trade, symbolMap)
      const webhookId = t.tradeId != null
        ? `backfill-${vendorAccountId}-${t.tradeId}`
        : null

      try {
        await createTrade({
          accountId: account.id,
          volumetricaAccountId: vendorAccountId,
          webhookId,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          pnl: t.pnl,
          commission: t.commission,
          netPnl: t.netPnl,
          openedAt: t.openedAt,
          closedAt: t.closedAt,
          durationSeconds: t.durationSeconds,
          maxAdverseExcursion: t.maxAdverseExcursion,
          maxFavorableExcursion: t.maxFavorableExcursion,
          webhookPayload: trade,
        })
        inserted++
      } catch {

        skipped++
      }
    }

    console.log(`[Backfill] Done: ${trades.length} trades found, ${inserted} inserted, ${skipped} skipped`)

    return NextResponse.json({
      success: true,
      message: `Backfilled ${inserted} trades (${skipped} already existed)`,
      total: trades.length,
      inserted,
      skipped,
    })
  } catch (error: any) {
    console.error('[Backfill] Error:', error)
    return NextResponse.json({ error: 'Backfill failed: ' + error.message }, { status: 500 })
  }
}
