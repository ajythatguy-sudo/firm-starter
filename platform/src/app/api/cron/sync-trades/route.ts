import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { bulkUpsertTrades, type BulkTradeRow } from '@/lib/db'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow } from '@/lib/volumetrica'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const ACCOUNTS_PER_TICK = Number(process.env.SYNC_TRADES_ACCOUNTS_PER_TICK || 150)

const FETCH_CONCURRENCY = 3

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {

    const { rows } = await sql`
      SELECT a.id, a.volumetrica_account_id, a.created_at, a.trades_synced_at,
             (SELECT MAX(COALESCE(t.closed_at, t.created_at)) FROM trades t
               WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
             ) AS newest_trade
      FROM accounts a
      WHERE a.volumetrica_account_id IS NOT NULL
        AND a.volumetrica_account_id != 'pending'
        AND (
          a.provider IS NULL
          OR LOWER(BTRIM(a.provider)) = 'volumetrica'
        )
        AND a.external_account_id IS NULL
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'
        AND (
          a.status IN ('active', 'Active')
          OR (a.status = 'failed' AND a.failed_at > NOW() - INTERVAL '72 hours')
        )
      ORDER BY a.trades_synced_at ASC NULLS FIRST, a.created_at ASC
      LIMIT ${ACCOUNTS_PER_TICK}
    `

    if (rows.length === 0) {
      return NextResponse.json({ message: 'No active accounts', synced: 0 })
    }

    const endDt = new Date().toISOString()
    const coldStartMs = Date.now() - 90 * 24 * 60 * 60 * 1000

    const startDtFor = (newestTrade: Date | string | null): string =>
      new Date(
        newestTrade
          ? Math.max(new Date(newestTrade).getTime() - 48 * 3_600_000, coldStartMs)
          : coldStartMs,
      ).toISOString()

    const startedAt = Date.now()
    const TIME_BUDGET_MS = 180_000

    const symbolMap = await getSymbolMap()

    let totalSynced = 0
    let totalAccounts = 0
    const errors: string[] = []
    const syncedAccountIds: string[] = []

    let timedOut = false
    for (let i = 0; i < rows.length; i += FETCH_CONCURRENCY) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        timedOut = true
        break
      }
      const batch = rows.slice(i, i + FETCH_CONCURRENCY)
      const results = await Promise.all(batch.map(async (account) => {
        try {
          const result = await getHistoricalTrades(
            account.volumetrica_account_id,
            startDtFor(account.newest_trade ?? null),
            endDt,
          )
          if (!result.success || !result.data) return 0

          const trades = Array.isArray(result.data) ? result.data : []
          if (trades.length === 0) return 0

          const upsertRows: BulkTradeRow[] = trades.filter((trade) => {
            const t = normalizeTradeRow(trade, symbolMap)
            return t.tradeId != null
          }).map((trade) => {
            const t = normalizeTradeRow(trade, symbolMap)
            const webhookId = t.tradeId != null
              ? `trade-${account.volumetrica_account_id}-${t.tradeId}`
              : null
            return {
              accountId: account.id,
              volumetricaAccountId: account.volumetrica_account_id,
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
              webhookPayload: { source: 'cron-sync', trade },
            }
          })

          try {
            const synced = await bulkUpsertTrades(upsertRows)
            return synced
          } catch (err: any) {

            console.error(`[sync-trades] bulkUpsertTrades failed for account ${account.id}:`, err?.message || err)
            errors.push(`${account.volumetrica_account_id}: bulk upsert failed`)
            return 0
          }
        } catch (err: any) {
          errors.push(`${account.volumetrica_account_id}: ${err.message || err}`)
          return 0
        }
      }))

      for (const synced of results) {
        if (synced > 0) totalAccounts++
        totalSynced += synced
      }

      const batchIds = batch.map((account) => account.id)
      syncedAccountIds.push(...batchIds)
      await sql.query(
        `UPDATE accounts SET trades_synced_at = NOW() WHERE id = ANY($1::text[])`,
        [batchIds]
      ).catch((err: any) =>
        console.error('[sync-trades] batch watermark stamp failed:', err?.message)
      )
    }

    console.log(`[Cron Sync Trades] ${rows.length} accounts checked (paged), ${totalSynced} trades upserted across ${totalAccounts} accounts${errors.length ? `, ${errors.length} errors` : ''}`)

    return NextResponse.json({
      accountsChecked: rows.length,
      accountsWithNewTrades: totalAccounts,
      tradesSynced: totalSynced,
      cursorAdvanced: syncedAccountIds.length,
      timedOut: timedOut || undefined,
      errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
    })
  } catch (error: any) {
    console.error('[Cron Sync Trades] Error:', error)
    return NextResponse.json({ error: 'Trade sync failed' }, { status: 500 })
  }
}
