import {
  getTradesByVolAccountId,
  getTradesByAccountId,
} from './db'
import * as volumetrica from './volumetrica'

export interface ComputeCycleDayCountOpts {

  accountId: string

  volAccountId: string | null

  cycleStartDt: string | undefined

  cycleStartIso: string | undefined

  winningPnlMin: number

  skipVolLive?: boolean

  cycleEndIso?: string
}

export interface CycleDayCountResult {
  tradingDays: number
  winningDays: number

  source: 'local_vol_id' | 'local_account_id' | 'vol_live' | 'empty'

  tradeCount: number

  trades: any[]
}

function clampToCycle(rows: any[], startIso?: string, endIso?: string): any[] {
  const startMs = startIso ? new Date(startIso).getTime() : NaN
  const endMs = endIso ? new Date(endIso).getTime() : NaN
  const hasStart = Number.isFinite(startMs)
  const hasEnd = Number.isFinite(endMs)
  if (!hasStart && !hasEnd) return rows
  return rows.filter((t: any) => {
    const c = t?.closedAt ?? t?.closed_at ?? null
    const ms = c ? new Date(c).getTime() : NaN
    if (!Number.isFinite(ms)) return false
    if (hasEnd && ms > endMs) return false
    if (hasStart && ms < startMs) return false
    return true
  })
}

export async function computeCycleDayCount(
  opts: ComputeCycleDayCountOpts,
): Promise<CycleDayCountResult> {
  let trades: any[] = []
  let source: CycleDayCountResult['source'] = 'empty'

  if (opts.volAccountId && opts.volAccountId !== 'pending') {
    try {
      trades = await getTradesByVolAccountId(opts.volAccountId, 500)
      if (trades.length > 0) source = 'local_vol_id'
    } catch {
      trades = []
    }
  }

  if (trades.length === 0) {
    try {
      trades = await getTradesByAccountId(opts.accountId, 500)
      if (trades.length > 0) source = 'local_account_id'
    } catch {
      trades = []
    }
  }

  if (opts.cycleEndIso && trades.length > 0) {
    trades = clampToCycle(trades, undefined, opts.cycleEndIso)
    if (trades.length === 0) source = 'empty'
  }

  if (trades.length === 0 && !opts.skipVolLive && opts.volAccountId && opts.volAccountId !== 'pending'
      && !/^(tradesea|wealthcharts):/.test(String(opts.volAccountId))) {
    try {
      const endDt = opts.cycleEndIso ?? new Date().toISOString()
      const fetchStart = opts.cycleStartDt
        ? `${opts.cycleStartDt}T00:00:00.000Z`
        : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
      const vol = await volumetrica.getHistoricalTrades(opts.volAccountId, fetchStart, endDt)
      if (vol?.success && Array.isArray(vol.data)) {
        const symbolMap = await volumetrica.getSymbolMap().catch(() => new Map<number, string>())

        trades = clampToCycle(
          vol.data.map(t => volumetrica.normalizeTradeRow(t, symbolMap)),
          opts.cycleStartIso,
          opts.cycleEndIso,
        )
        if (trades.length > 0) source = 'vol_live'
      }
    } catch {
      trades = []
    }
  }

  if (opts.cycleStartIso && trades.length > 0) {
    trades = clampToCycle(trades, opts.cycleStartIso, undefined)
  }

  if (trades.length === 0) {
    return { tradingDays: 0, winningDays: 0, source: 'empty', tradeCount: 0, trades: [] }
  }

  const counts = volumetrica.countWinningDaysFromTrades(
    trades,
    opts.winningPnlMin,
    opts.cycleStartDt,
    opts.cycleStartIso,
    opts.cycleEndIso,
  )
  return {
    tradingDays: counts.tradingDays,
    winningDays: counts.winningDays,
    source,
    tradeCount: trades.length,
    trades,
  }
}
