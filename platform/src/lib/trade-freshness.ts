import { sql } from '@vercel/postgres'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow } from '@/lib/volumetrica'
import { bulkUpsertTrades, type BulkTradeRow } from '@/lib/db'

const FRESH_WINDOW_MIN = 5

const DELTA_OVERLAP_HOURS = 48

const COLD_START_DAYS = 90

const REFRESH_DEADLINE_MS = 5_000

const FAILURE_COOLOFF_MS = 90_000

export interface FreshnessResult {
  refreshed: boolean
  reason: 'fresh' | 'refreshed' | 'not-vol' | 'no-vol-id' | 'error' | 'timeout' | 'cooloff'
  tradesUpserted?: number
}

const inFlight = new Map<string, Promise<FreshnessResult>>()
const failedUntil = new Map<string, number>()

export async function ensureFreshTrades(account: {
  id: string
  volumetricaAccountId?: string | null
  provider?: string | null
}): Promise<FreshnessResult> {
  try {
    const volId = account.volumetricaAccountId
    if (!volId || volId === 'pending') return { refreshed: false, reason: 'no-vol-id' }

    if (volId.startsWith('TEST-')) return { refreshed: false, reason: 'not-vol' }

    if (account.provider && account.provider !== 'volumetrica') {
      return { refreshed: false, reason: 'not-vol' }
    }

    const parkedUntil = failedUntil.get(account.id)
    if (parkedUntil && Date.now() < parkedUntil) {
      return { refreshed: false, reason: 'cooloff' }
    }

    const existing = inFlight.get(account.id)
    const work = existing ?? runRefresh(account.id, volId)
    if (!existing) {
      inFlight.set(account.id, work)
      work.finally(() => inFlight.delete(account.id)).catch(() => {})
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<FreshnessResult>((resolve) => {
      timer = setTimeout(() => resolve({ refreshed: false, reason: 'timeout' }), REFRESH_DEADLINE_MS)
    })
    const result = await Promise.race([work, deadline])
    if (timer) clearTimeout(timer)
    return result
  } catch (err: any) {
    console.error('[trade-freshness] ensureFreshTrades failed:', err?.message || err)
    return { refreshed: false, reason: 'error' }
  }
}

async function runRefresh(accountId: string, volId: string): Promise<FreshnessResult> {
  try {

    const { rows } = await sql.query(
      `SELECT a.trades_synced_at,
              (SELECT MAX(COALESCE(t.closed_at, t.created_at)) FROM trades t
                WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
              ) AS newest_trade
         FROM accounts a WHERE a.id = $1`,
      [accountId],
    )
    const syncedAt: Date | null = rows[0]?.trades_synced_at ?? null
    const newestTrade: Date | null = rows[0]?.newest_trade ?? null
    if (syncedAt && Date.now() - new Date(syncedAt).getTime() < FRESH_WINDOW_MIN * 60_000) {
      return { refreshed: false, reason: 'fresh' }
    }

    const coldStartMs = Date.now() - COLD_START_DAYS * 86_400_000
    const anchorMs = newestTrade
      ? Math.max(new Date(newestTrade).getTime() - DELTA_OVERLAP_HOURS * 3_600_000, coldStartMs)
      : coldStartMs
    const startDt = new Date(anchorMs).toISOString()
    const endDt = new Date().toISOString()

    const result = await getHistoricalTrades(volId, startDt, endDt)
    if (!result.success) {
      failedUntil.set(accountId, Date.now() + FAILURE_COOLOFF_MS)
      return { refreshed: false, reason: 'error' }
    }
    const trades = Array.isArray(result.data) ? result.data : []

    let upserted = 0
    if (trades.length > 0) {
      const symbolMap = await getSymbolMap().catch(() => new Map<number, string>())
      const upsertRows: BulkTradeRow[] = trades
        .map((trade: any) => ({ trade, t: normalizeTradeRow(trade, symbolMap) }))

        .filter(({ t }) => t.tradeId != null)
        .map(({ trade, t }) => ({
          accountId,
          volumetricaAccountId: volId,
          webhookId: `trade-${volId}-${t.tradeId}`,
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
          webhookPayload: { source: 'on-demand-freshness', trade },
        }))
      if (upsertRows.length > 0) upserted = await bulkUpsertTrades(upsertRows)
    }

    await sql.query(`UPDATE accounts SET trades_synced_at = NOW() WHERE id = $1`, [accountId])
    failedUntil.delete(accountId)
    return { refreshed: true, reason: 'refreshed', tradesUpserted: upserted }
  } catch (err: any) {
    failedUntil.set(accountId, Date.now() + FAILURE_COOLOFF_MS)
    console.error('[trade-freshness] refresh failed:', err?.message || err)
    return { refreshed: false, reason: 'error' }
  }
}
