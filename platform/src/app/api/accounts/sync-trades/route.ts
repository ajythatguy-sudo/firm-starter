import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, createTrade } from '@/lib/db'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow } from '@/lib/volumetrica'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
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

    const accounts = await getAccountsByUserId(payload.userId)
    if (accounts.length === 0) {
      return NextResponse.json({ synced: 0, message: 'No accounts found' })
    }

    let totalSynced = 0
    let totalTradesFound = 0
    const accountResults: any[] = []

    const validAccounts = accounts.filter(a =>
      a.volumetricaAccountId && a.volumetricaAccountId !== 'pending'
    )

    const endDt = new Date().toISOString()
    const startDt = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()

    const symbolMap = await getSymbolMap()

    const volIds = validAccounts.map(a => a.volumetricaAccountId)
    if (volIds.length > 0) {
      try {
        const placeholders = volIds.map((_, i) => `$${i + 1}`).join(', ')
        const { rowCount } = await sql.query(
          `DELETE FROM trades WHERE volumetrica_account_id IN (${placeholders}) AND symbol ~ '^[0-9]+$'`,
          volIds
        )
        if (rowCount && rowCount > 0) {
          console.log(`[Sync Trades] Cleaned up ${rowCount} trades with numeric-only symbols`)
        }
      } catch (err) {
        console.error('[Sync Trades] Cleanup error (non-fatal):', err)
      }
    }

    const BATCH_SIZE = 3
    for (let i = 0; i < validAccounts.length; i += BATCH_SIZE) {
      const batch = validAccounts.slice(i, i + BATCH_SIZE)
      const batchResults = await Promise.all(batch.map(async (account) => {
        try {
          const result = await getHistoricalTrades(account.volumetricaAccountId, startDt, endDt)

          if (!result.success || !result.data) {
            console.log(`[Sync Trades] No data for account ${account.volumetricaAccountId}: ${result.message}`)
            return { accountId: account.volumetricaAccountId, tradesFound: 0, synced: 0 }
          }

          const trades = Array.isArray(result.data) ? result.data : []
          if (trades.length === 0) {
            return { accountId: account.volumetricaAccountId, tradesFound: 0, synced: 0 }
          }

          if (trades.length > 0) {
            console.log("[Sync Trades] Trade payload keys for [sync-trades/route.ts:77]")
          }

          let synced = 0
          for (const trade of trades) {
            const t = normalizeTradeRow(trade, symbolMap)

            const webhookId = t.tradeId != null
              ? `trade-${account.volumetricaAccountId}-${t.tradeId}`
              : null

            try {
              await createTrade({
                accountId: account.id,
                volumetricaAccountId: account.volumetricaAccountId,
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
                webhookPayload: { source: 'api-sync', trade },
              })
              synced++
            } catch {

            }
          }

          return {
            accountId: account.volumetricaAccountId,
            tradesFound: trades.length,
            synced,
          }
        } catch (err) {
          console.error(`[Sync Trades] Error for account ${account.volumetricaAccountId}:`, err)
          return null
        }
      }))

      for (const result of batchResults) {
        if (result) {
          totalSynced += result.synced
          totalTradesFound += result.tradesFound
          accountResults.push(result)
        }
      }
    }

    return NextResponse.json({
      synced: totalSynced,
      totalTradesFound,
      accounts: accountResults,
    })
  } catch (error: any) {
    console.error('[Sync Trades] Error:', error)
    return NextResponse.json({ error: 'Failed to sync trades' }, { status: 500 })
  }
}
