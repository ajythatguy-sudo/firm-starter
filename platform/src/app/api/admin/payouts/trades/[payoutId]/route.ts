import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getPayoutRequestById,
  getAccountById,
  getCycleAnchorIsoBefore,
  getTradesByVolAccountId,
  getWealthchartsFillsInWindow,
  getTradeseaFillsInWindow,
} from '@/lib/db'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import { tradeseaFillsToTradeRows } from '@/lib/tradesea-trade-normalize'
import { normalizeTradeRow } from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

const isoOrEmpty = (d: any): string =>
  d ? (typeof d === 'string' ? d : new Date(d).toISOString()) : ''

function escapeCsvCell(value: any): string {
  let str = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(str)) str = "'" + str
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export async function GET(
  request: NextRequest,
  { params }: { params: { payoutId: string } }
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user || !user.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const payout = await getPayoutRequestById(params.payoutId)
    if (!payout) {
      return NextResponse.json({ error: 'Payout request not found' }, { status: 404 })
    }

    if (!payout.tradeDataSnapshot) {
      return new NextResponse('No trade data snapshot available for this payout', {
        status: 404,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    const snapshot = payout.tradeDataSnapshot
    const accountData = snapshot.account || {}

    let liveTrades: any[] | null = null
    let liveAnchorIso: string | null = null
    let liveSource = 'live trades table'
    try {
      const account = await getAccountById(payout.accountId)
      if (account?.provider === 'wealthcharts' && account?.externalAccountId) {

        liveAnchorIso = await getCycleAnchorIsoBefore(
          { id: account.id, createdAt: account.createdAt },
          payout.createdAt,
        ).catch(() => null)
        const windowStartIso = liveAnchorIso ?? account.createdAt
        const windowEndIso = payout.createdAt
          ? new Date(payout.createdAt).toISOString()
          : new Date().toISOString()
        const evidenceWindow = snapshot.wealthchartsEvidenceWindow
        const fills = await getWealthchartsFillsInWindow(
          account.externalAccountId,
          windowStartIso,
          windowEndIso,
          {
            startExclusiveCursor: evidenceWindow?.startVerified === true
              ? evidenceWindow.startExclusive ?? null
              : null,
            endInclusiveCursor:
              evidenceWindow?.endInclusive
              ?? snapshot.wealthchartsEvidenceEndCursor
              ?? null,
          },
        )
        liveTrades = wealthchartsFillsToDisplayRows(fills)
          .sort((a: any, b: any) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime())
        liveSource = 'wc_fills (canonical provider executions, frozen cycle window)'
      } else if (account?.provider === 'tradesea' && account?.externalAccountId) {

        liveAnchorIso = await getCycleAnchorIsoBefore(
          { id: account.id, createdAt: account.createdAt },
          payout.createdAt,
        ).catch(() => null)
        const windowStartIso = liveAnchorIso ?? new Date(Date.now() - 90 * 86400000).toISOString()
        const windowEndIso = payout.createdAt
          ? new Date(payout.createdAt).toISOString()
          : new Date().toISOString()
        const lookbackIso = new Date(new Date(windowStartIso).getTime() - 3 * 86400000).toISOString()
        const windowFills = await getTradeseaFillsInWindow(
          account.externalAccountId,
          lookbackIso,
          windowEndIso,
        )

        const anchorMs = new Date(windowStartIso).getTime()
        const inCycleFills = windowFills.filter(f => new Date(f.fillTime).getTime() >= anchorMs)

        liveTrades = tradeseaFillsToTradeRows(inCycleFills)
        liveSource = 'tradesea_fills (eval-paired trade rows, cycle window)'
      } else if (account?.volumetricaAccountId && account.volumetricaAccountId !== 'pending') {
        liveAnchorIso = await getCycleAnchorIsoBefore(
          { id: account.id, createdAt: account.createdAt },
          payout.createdAt,
        ).catch(() => null)
        const anchorMs = liveAnchorIso ? new Date(liveAnchorIso).getTime() : 0
        const all = await getTradesByVolAccountId(account.volumetricaAccountId, 1000)
        liveTrades = all
          .filter((t: any) => t.closedAt && new Date(t.closedAt).getTime() >= anchorMs)
          .sort((a: any, b: any) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime())
      }
    } catch {
      liveTrades = null
    }
    const useLive = !!(liveTrades && liveTrades.length > 0)

    const metadata = [
      `# Payout Request: ${params.payoutId}`,
      `# Account ID: ${snapshot.accountId || 'Unknown'}`,
      `# Database Account ID: ${snapshot.databaseAccountId || 'Unknown'}`,
      `# Captured At: ${snapshot.capturedAt || 'Unknown'}`,
      `# Payout Amount: $${payout.amount}`,
      `# Trading Days: ${payout.tradingDays || 'N/A'}`,
      `# Winning Days: ${payout.winningDays || 'N/A'}`,
      `# Account Balance: ${accountData.balance ?? 'N/A'}`,
      `# Account Equity: ${accountData.equity ?? 'N/A'}`,
      `# Initial Balance: ${accountData.startBalance ?? accountData.initialBalance ?? 'N/A'}`,
      `# Trades Source: ${useLive
        ? `${liveSource} (cycle anchor ${liveAnchorIso || 'account creation'})`
        : 'submit-time snapshot (live fetch unavailable)'}`,
      `#`,
    ].join('\n')

    const sections: string[] = [metadata]

    const tradeHeaders = [
      'Entry Time', 'Exit Time', 'Hold Duration (s)',
      'Symbol', 'Side', 'Quantity',
      'Entry Price', 'Exit Price',
      'Gross P&L', 'Commission', 'Net P&L',
      'MAE (worst unrealized)', 'MFE (best unrealized)',
    ]
    if (useLive) {

      const tradeRows = liveTrades!.map((t: any) => [
        escapeCsvCell(isoOrEmpty(t.openedAt)),
        escapeCsvCell(isoOrEmpty(t.closedAt)),
        escapeCsvCell(t.durationSeconds ?? ''),
        escapeCsvCell(t.symbol ?? ''),
        escapeCsvCell(t.side ?? ''),
        escapeCsvCell(t.quantity ?? ''),
        escapeCsvCell(t.entryPrice ?? ''),
        escapeCsvCell(t.exitPrice ?? ''),
        escapeCsvCell(t.pnl ?? ''),
        escapeCsvCell(t.commission ?? ''),
        escapeCsvCell(t.netPnl ?? ''),
        escapeCsvCell(t.maxAdverseExcursion ?? ''),
        escapeCsvCell(t.maxFavorableExcursion ?? ''),
      ].join(','))
      sections.push(`\n# TRADES (${liveTrades!.length} total, live)\n${tradeHeaders.join(',')}\n${tradeRows.join('\n')}`)
    } else {

      const trades = snapshot.trades || []
      if (trades.length > 0) {
        const emptySymbolMap = new Map<number, string>()
        const tradeRows = trades.map((t: any) => {
          const n = normalizeTradeRow(t, emptySymbolMap)
          return [
            escapeCsvCell(n.openedAt ?? ''),
            escapeCsvCell(n.closedAt ?? ''),
            escapeCsvCell(n.durationSeconds ?? ''),
            escapeCsvCell(n.symbol ?? ''),
            escapeCsvCell(n.side ?? ''),
            escapeCsvCell(n.quantity ?? ''),
            escapeCsvCell(n.entryPrice ?? ''),
            escapeCsvCell(n.exitPrice ?? ''),
            escapeCsvCell(n.grossPnl ?? ''),
            escapeCsvCell(n.commission ?? ''),
            escapeCsvCell(n.netPnl ?? ''),
            escapeCsvCell(n.maxAdverseExcursion ?? ''),
            escapeCsvCell(n.maxFavorableExcursion ?? ''),
          ].join(',')
        })
        sections.push(`\n# TRADES (${trades.length} total)\n${tradeHeaders.join(',')}\n${tradeRows.join('\n')}`)
      }
    }

    const orders = accountData.orders || []
    if (orders.length > 0) {
      const orderHeaders = ['Type', 'Order ID', 'Symbol', 'Side', 'Quantity', 'Price', 'Status', 'Order Type', 'Filled Qty', 'Avg Fill Price', 'Commission', 'P&L', 'Timestamp']
      const orderRows = orders.map((o: any) => [
        'Order',
        escapeCsvCell(o.id || o.orderId || ''),
        escapeCsvCell(o.symbol || ''),
        escapeCsvCell(o.side || ''),
        escapeCsvCell(o.quantity || o.qty || ''),
        escapeCsvCell(o.price || ''),
        escapeCsvCell(o.status || ''),
        escapeCsvCell(o.orderType || o.type || ''),
        escapeCsvCell(o.filledQuantity || o.filledQty || ''),
        escapeCsvCell(o.averageFillPrice || o.avgFillPrice || ''),
        escapeCsvCell(o.commission || ''),
        escapeCsvCell(o.realizedPnL || o.pnl || ''),
        escapeCsvCell(o.timestamp || o.createdAt || ''),
      ].join(','))
      sections.push(`\n# ORDERS (${orders.length} total)\n${orderHeaders.join(',')}\n${orderRows.join('\n')}`)
    }

    const positions = accountData.positions || []
    if (positions.length > 0) {
      const posHeaders = ['Symbol', 'Side', 'Quantity', 'Avg Price', 'Status', 'Unrealized P&L']
      const posRows = positions.map((p: any) => [
        escapeCsvCell(p.symbol || ''),
        escapeCsvCell(p.side || ''),
        escapeCsvCell(p.quantity || p.qty || ''),
        escapeCsvCell(p.averagePrice || p.avgPrice || ''),
        escapeCsvCell(p.status || 'Open'),
        escapeCsvCell(p.unrealizedPnL || p.pnl || ''),
      ].join(','))
      sections.push(`\n# POSITIONS (${positions.length} total)\n${posHeaders.join(',')}\n${posRows.join('\n')}`)
    }

    const dailySnapshots = snapshot.dailySnapshots || []
    if (dailySnapshots.length > 0) {
      const dsHeaders = ['Date', 'Balance', 'Equity', 'Daily P&L', 'Daily Net P&L', 'Cumulative P&L']
      const dsRows = dailySnapshots.map((d: any) => [
        escapeCsvCell(d.date || d.Date || d.snapshotDate || d.SnapshotDate || ''),
        escapeCsvCell(d.balance ?? d.Balance ?? ''),
        escapeCsvCell(d.equity ?? d.Equity ?? ''),
        escapeCsvCell(d.dailyPL ?? d.DailyPL ?? ''),
        escapeCsvCell(d.dailyNetPL ?? d.DailyNetPL ?? ''),
        escapeCsvCell(d.cumulativePL ?? d.CumulativePL ?? d.totalPL ?? d.TotalPL ?? ''),
      ].join(','))
      sections.push(`\n# DAILY SNAPSHOTS (${dailySnapshots.length} days)\n${dsHeaders.join(',')}\n${dsRows.join('\n')}`)
    }

    const tradeCount = useLive ? liveTrades!.length : (snapshot.trades?.length || 0)
    if (tradeCount === 0 && orders.length === 0 && positions.length === 0 && dailySnapshots.length === 0) {
      sections.push('\n# No trade data available in snapshot')
    }

    const fullContent = sections.join('\n')

    return new NextResponse(fullContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="payout-${params.payoutId}-trades-${new Date().toISOString().split('T')[0]}.csv"`,
      },
    })

  } catch (error: any) {
    console.error('[Admin] Payout trade data export error:', error)
    return NextResponse.json({
      error: error.message || 'Failed to export trade data'
    }, { status: 500 })
  }
}
