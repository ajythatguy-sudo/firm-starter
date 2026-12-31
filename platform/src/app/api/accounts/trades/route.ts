import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getAccountsByUserId,
  getTradesByVolAccountId,
  getTradesByAccountId,
  getTradeseaFillsByExternalAccountId,
  getWealthchartsFillsByExternalAccountId,
  getCycleAnchorIso,
  getPaidResetFenceIso,
  getSessionBoostCreditsByAccount,
  type TradeseaFillRow,
  type WcFillRow,
} from '@/lib/db'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow } from '@/lib/volumetrica'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { isDemoAccount, buildDemoTrades } from '@/lib/demo-data'

export const dynamic = 'force-dynamic'

function mapVolTrade(trade: any, volAccountId: string, symbolMap: Map<number, string>) {
  const t = normalizeTradeRow(trade, symbolMap)
  return {
    id: `vol-${volAccountId}-${t.tradeId ?? Date.now()}`,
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
    createdAt: t.closedAt || t.openedAt || new Date().toISOString(),
  }
}

function mapTradeseaFill(fill: TradeseaFillRow) {
  const id = `tsea-${fill.externalAccountId}-${fill.fillId ?? fill.sourceFilename + '-' + fill.fillTime}`
  return {
    id,
    symbol: fill.symbol,
    side: fill.side,
    quantity: fill.quantity,
    entryPrice: null,
    exitPrice: fill.price,
    pnl: fill.grossPnl,
    commission: fill.commission,
    netPnl: fill.netPnl,
    openedAt: null,
    closedAt: fill.fillTime,
    durationSeconds: null,
    maxAdverseExcursion: null,
    maxFavorableExcursion: null,
    createdAt: fill.fillTime,
  }
}

function wcSideToBuySell(side: string | null | undefined): string {
  const s = String(side || '').toLowerCase()
  if (s === 'enterlong' || s === 'exitshort') return 'BUY'
  if (s === 'entershort' || s === 'exitlong') return 'SELL'
  return side ?? ''
}

function mapWcFill(fill: WcFillRow) {
  const id = `wc-${fill.externalAccountId}-${fill.fillId ?? (fill.redisMessageId ?? fill.fillTime)}`
  return {
    id,
    symbol: fill.symbol,
    side: wcSideToBuySell(fill.side),
    quantity: fill.quantity,
    entryPrice: null,
    exitPrice: fill.price,
    pnl: fill.grossPnl,
    commission: fill.commission,
    netPnl: fill.netPnl,
    openedAt: null,
    closedAt: fill.fillTime,
    durationSeconds: fill.holdSeconds ?? null,
    maxAdverseExcursion: fill.mae ?? null,
    maxFavorableExcursion: fill.mfe ?? null,
    createdAt: fill.fillTime,
  }
}

async function fetchVolTrades(volAccountId: string, limit: number, sinceIso?: string | null) {
  const endDt = new Date().toISOString()

  const anchorMs = sinceIso ? new Date(sinceIso).getTime() : NaN
  const startDt = Number.isFinite(anchorMs)
    ? new Date(anchorMs).toISOString()
    : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
  const result = await getHistoricalTrades(volAccountId, startDt, endDt)
  if (!result.success || !result.data) return []
  const trades = Array.isArray(result.data) ? result.data : []

  if (trades.length > 0) {
    console.log("[Trades API] Trade payload keys [trades/route.ts:103]")
  }

  const symbolMap = await getSymbolMap()
  const mapped = trades.slice(0, limit).map(t => mapVolTrade(t, volAccountId, symbolMap))

  if (!Number.isFinite(anchorMs)) return mapped
  return mapped.filter(t => {
    const ms = t?.closedAt ? new Date(t.closedAt).getTime() : NaN
    return Number.isFinite(ms) && ms >= anchorMs
  })
}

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
    const limit = Math.min(200, parseInt(searchParams.get('limit') || '100'))

    const cycleScoped = searchParams.get('scope') === 'cycle'

    const accounts = await getAccountsByUserId(payload.userId)

    if (accountId) {

      const account = accounts.find(
        a => a.id === accountId || a.volumetricaAccountId === accountId
      )
      if (!account) {
        return NextResponse.json({ error: 'Account not found' }, { status: 404 })
      }

      if (isDemoAccount(account.volumetricaAccountId)) {
        const demoTrades = buildDemoTrades(account, limit)
        return NextResponse.json({
          trades: demoTrades,
          account: {
            id: account.id,
            volumetricaAccountId: account.volumetricaAccountId,
            accountType: account.accountType,
            accountSize: account.accountSize,
            provider: account.provider ?? 'volumetrica',
          },
          cycleStartDt: null,
          total: demoTrades.length,
        })
      }

      const cycleStartDt = await getCycleAnchorIso(account).catch(() => null)

      const bound = cycleScoped ? await getPaidResetFenceIso(account) : null

      let trades: any[]
      if (account.provider === 'tradesea' && account.externalAccountId) {
        const fills = await getTradeseaFillsByExternalAccountId(account.externalAccountId, limit, bound)
        trades = fills.map(mapTradeseaFill)
      } else if (account.provider === 'wealthcharts' && account.externalAccountId) {

        const fills = await getWealthchartsFillsByExternalAccountId(account.externalAccountId, limit, bound)
        trades = fills.map(mapWcFill)
      } else {

        trades = await getTradesByVolAccountId(account.volumetricaAccountId, limit, bound)
        if (trades.length === 0) {
          trades = await getTradesByAccountId(account.id, limit, bound)
        }
        if (trades.length === 0 && account.volumetricaAccountId && account.volumetricaAccountId !== 'pending') {
          trades = await fetchVolTrades(account.volumetricaAccountId, limit, bound)
        }
      }

      const boostCredits = await getSessionBoostCreditsByAccount(account.id).catch(
        () => ({}) as Awaited<ReturnType<typeof getSessionBoostCreditsByAccount>>,
      )
      const boostKeys = Object.keys(boostCredits)
      if (boostKeys.length > 0) {
        for (const row of trades) {
          const rowId = String((row as any)?.id ?? '')
          const key = boostKeys.find(k => rowId === k || rowId.endsWith(`-${k}`))
          if (key) {
            const c = boostCredits[key]
            ;(row as any).boostCredit = {
              creditUsd: Math.round(c.creditCents) / 100,
              sessionVariant: c.sessionVariant,
              status: c.status,
            }
          }
        }
      }

      return NextResponse.json({
        trades,
        account: {
          id: account.id,
          volumetricaAccountId: account.volumetricaAccountId,
          accountType: account.accountType,
          accountSize: account.accountSize,
          provider: account.provider ?? 'volumetrica',
        },
        cycleStartDt,
        total: trades.length,

        boostCredits,
      })
    }

    const allTrades: any[] = []
    for (const account of accounts) {
      if (account.provider === 'tradesea' && account.externalAccountId) {
        const fills = await getTradeseaFillsByExternalAccountId(account.externalAccountId, limit)
        allTrades.push(...fills.map(mapTradeseaFill))
        continue
      }
      if (account.provider === 'wealthcharts' && account.externalAccountId) {
        const fills = await getWealthchartsFillsByExternalAccountId(account.externalAccountId, limit)
        allTrades.push(...fills.map(mapWcFill))
        continue
      }
      let trades = await getTradesByVolAccountId(account.volumetricaAccountId, limit)
      if (trades.length === 0) {
        trades = await getTradesByAccountId(account.id, limit)
      }
      if (trades.length === 0 && account.volumetricaAccountId && account.volumetricaAccountId !== 'pending') {
        trades = await fetchVolTrades(account.volumetricaAccountId, limit)
      }
      allTrades.push(...trades)
    }

    allTrades.sort((a, b) => {
      const dateA = a.closedAt ? new Date(a.closedAt).getTime() : a.createdAt ? new Date(a.createdAt).getTime() : 0
      const dateB = b.closedAt ? new Date(b.closedAt).getTime() : b.createdAt ? new Date(b.createdAt).getTime() : 0
      return dateB - dateA
    })

    return NextResponse.json({
      trades: allTrades.slice(0, limit),
      total: allTrades.length,
    })
  } catch (error: any) {
    console.error('Trades API error:', error)
    return NextResponse.json({ error: 'Failed to fetch trades' }, { status: 500 })
  }
}
