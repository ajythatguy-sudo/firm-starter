export interface TradeRow {
  id: string
  symbol?: string | null
  side?: string | null
  quantity?: number | null
  entryPrice?: number | null
  exitPrice?: number | null
  pnl?: number | null
  netPnl?: number | null
  commission?: number | null
  openedAt?: string | null
  closedAt?: string | null
  createdAt?: string | null
  durationSeconds?: number | null
  maxAdverseExcursion?: number | null
  maxFavorableExcursion?: number | null
}

function tradeAt(t: TradeRow): string | null {
  return t.closedAt ?? t.openedAt ?? t.createdAt ?? null
}

function tradePnl(t: TradeRow): number | null {
  if (typeof t.netPnl === 'number') return t.netPnl
  if (typeof t.pnl === 'number') return t.pnl
  return null
}

function chronological(trades: TradeRow[]): TradeRow[] {
  return [...trades]
    .filter(t => tradePnl(t) != null && tradeAt(t) != null)
    .sort((a, b) => {
      const ta = new Date(tradeAt(a)!).getTime()
      const tb = new Date(tradeAt(b)!).getTime()
      return ta - tb
    })
}

export interface AggregateStats {
  totalTrades: number
  winners: number
  losers: number
  breakeven: number
  winRate: number
  totalPnl: number
  grossWin: number
  grossLoss: number
  netCommission: number
  avgWin: number
  avgLoss: number
  avgTrade: number
  profitFactor: number | null
  expectancy: number
  bestTrade: number
  worstTrade: number
  avgDurationSeconds: number | null
  avgMae: number | null
  avgMfe: number | null
  longestWinStreak: number
  longestLossStreak: number
  currentStreak: number
  maxDrawdownDollars: number
}

export function computeStats(trades: TradeRow[]): AggregateStats {
  const sorted = chronological(trades)
  const n = sorted.length
  if (n === 0) {
    return {
      totalTrades: 0, winners: 0, losers: 0, breakeven: 0, winRate: 0,
      totalPnl: 0, grossWin: 0, grossLoss: 0, netCommission: 0,
      avgWin: 0, avgLoss: 0, avgTrade: 0, profitFactor: null, expectancy: 0,
      bestTrade: 0, worstTrade: 0, avgDurationSeconds: null,
      avgMae: null, avgMfe: null,
      longestWinStreak: 0, longestLossStreak: 0, currentStreak: 0,
      maxDrawdownDollars: 0,
    }
  }

  let winners = 0, losers = 0, breakeven = 0
  let grossWin = 0, grossLoss = 0, totalPnl = 0
  let netCommission = 0
  let bestTrade = -Infinity, worstTrade = Infinity
  let durSum = 0, durCnt = 0
  let maeSum = 0, maeCnt = 0
  let mfeSum = 0, mfeCnt = 0
  let winStreak = 0, lossStreak = 0
  let longestWin = 0, longestLoss = 0
  let cumPeak = 0, cumDrawdown = 0
  let cum = 0

  for (const t of sorted) {
    const pnl = tradePnl(t)!
    totalPnl += pnl

    if (pnl > 0) {
      winners++
      grossWin += pnl
      winStreak++
      lossStreak = 0
      if (winStreak > longestWin) longestWin = winStreak
    } else if (pnl < 0) {
      losers++
      grossLoss += pnl
      lossStreak++
      winStreak = 0
      if (lossStreak > longestLoss) longestLoss = lossStreak
    } else {
      breakeven++
    }

    if (pnl > bestTrade) bestTrade = pnl
    if (pnl < worstTrade) worstTrade = pnl

    if (typeof t.commission === 'number') netCommission += t.commission
    if (typeof t.durationSeconds === 'number' && t.durationSeconds >= 0) {
      durSum += t.durationSeconds; durCnt++
    }
    if (typeof t.maxAdverseExcursion === 'number') {
      maeSum += t.maxAdverseExcursion; maeCnt++
    }
    if (typeof t.maxFavorableExcursion === 'number') {
      mfeSum += t.maxFavorableExcursion; mfeCnt++
    }

    cum += pnl
    if (cum > cumPeak) cumPeak = cum
    const dd = cumPeak - cum
    if (dd > cumDrawdown) cumDrawdown = dd
  }

  const winRate = ((winners) / n) * 100
  const avgWin = winners > 0 ? grossWin / winners : 0
  const avgLoss = losers > 0 ? grossLoss / losers : 0
  const avgTrade = totalPnl / n
  const profitFactor = grossLoss < 0 ? grossWin / Math.abs(grossLoss) : (grossWin > 0 ? Infinity : null)
  const expectancy = (winRate / 100) * avgWin + ((100 - winRate) / 100) * avgLoss

  const currentStreak = winStreak > 0 ? winStreak : -lossStreak

  return {
    totalTrades: n, winners, losers, breakeven, winRate,
    totalPnl, grossWin, grossLoss, netCommission,
    avgWin, avgLoss, avgTrade,
    profitFactor: profitFactor === Infinity ? null : profitFactor,
    expectancy,
    bestTrade: Number.isFinite(bestTrade) ? bestTrade : 0,
    worstTrade: Number.isFinite(worstTrade) ? worstTrade : 0,
    avgDurationSeconds: durCnt > 0 ? durSum / durCnt : null,
    avgMae: maeCnt > 0 ? maeSum / maeCnt : null,
    avgMfe: mfeCnt > 0 ? mfeSum / mfeCnt : null,
    longestWinStreak: longestWin,
    longestLossStreak: longestLoss,
    currentStreak,
    maxDrawdownDollars: cumDrawdown,
  }
}

export function buildCumulativePnlCurve(trades: TradeRow[], startingBalance: number): Array<{
  time: string
  cumPnl: number
  balance: number
  tradeIndex: number
  symbol: string | null
}> {
  const sorted = chronological(trades)
  if (sorted.length === 0) return []
  const out: Array<any> = []

  const first = sorted[0]
  const firstTime = tradeAt(first)!
  out.push({
    time: firstTime,
    cumPnl: 0,
    balance: startingBalance,
    tradeIndex: 0,
    symbol: null,
  })
  let cum = 0
  sorted.forEach((t, i) => {
    cum += tradePnl(t)!
    out.push({
      time: tradeAt(t)!,
      cumPnl: cum,
      balance: startingBalance + cum,
      tradeIndex: i + 1,
      symbol: t.symbol ?? null,
    })
  })
  return out
}

export function pnlByDay(trades: TradeRow[]): Array<{ date: string; pnl: number; trades: number; wins: number; losses: number }> {
  const byDay = new Map<string, { pnl: number; trades: number; wins: number; losses: number }>()
  for (const t of trades) {
    const at = tradeAt(t)
    const pnl = tradePnl(t)
    if (!at || pnl == null) continue
    const d = new Date(at)
    const date = d.toISOString().slice(0, 10)
    const cur = byDay.get(date) ?? { pnl: 0, trades: 0, wins: 0, losses: 0 }
    cur.pnl += pnl
    cur.trades++
    if (pnl > 0) cur.wins++
    else if (pnl < 0) cur.losses++
    byDay.set(date, cur)
  }
  return Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, ...v }))
}

export function pnlBySymbol(trades: TradeRow[]): Array<{ symbol: string; pnl: number; trades: number; winRate: number }> {
  const bySym = new Map<string, { pnl: number; trades: number; wins: number }>()
  for (const t of trades) {
    const pnl = tradePnl(t)
    if (pnl == null) continue
    const sym = t.symbol || 'Unknown'
    const cur = bySym.get(sym) ?? { pnl: 0, trades: 0, wins: 0 }
    cur.pnl += pnl
    cur.trades++
    if (pnl > 0) cur.wins++
    bySym.set(sym, cur)
  }
  return Array.from(bySym.entries())
    .map(([symbol, v]) => ({
      symbol,
      pnl: v.pnl,
      trades: v.trades,
      winRate: v.trades > 0 ? (v.wins / v.trades) * 100 : 0,
    }))
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
}

export function pnlByHourOfDay(trades: TradeRow[]): Array<{ hour: number; label: string; pnl: number; trades: number }> {
  const buckets = new Array(24).fill(null).map((_, h) => ({
    hour: h,
    label: `${h.toString().padStart(2, '0')}:00`,
    pnl: 0,
    trades: 0,
  }))
  for (const t of trades) {
    const at = tradeAt(t)
    const pnl = tradePnl(t)
    if (!at || pnl == null) continue
    const d = new Date(at)
    const h = d.getUTCHours()
    buckets[h].pnl += pnl
    buckets[h].trades++
  }
  return buckets
}

export function pnlByDayOfWeek(trades: TradeRow[]): Array<{ dow: number; label: string; pnl: number; trades: number }> {
  const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const buckets = labels.map((label, dow) => ({ dow, label, pnl: 0, trades: 0 }))
  for (const t of trades) {
    const at = tradeAt(t)
    const pnl = tradePnl(t)
    if (!at || pnl == null) continue
    const d = new Date(at)
    const dow = d.getUTCDay()
    buckets[dow].pnl += pnl
    buckets[dow].trades++
  }

  return buckets.filter(b => b.trades > 0 || (b.dow >= 1 && b.dow <= 5))
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.round(seconds)}s`
  const mins = Math.floor(seconds / 60)
  if (mins < 60) {
    const s = Math.round(seconds - mins * 60)
    return s > 0 ? `${mins}m ${s}s` : `${mins}m`
  }
  const hours = Math.floor(mins / 60)
  if (hours < 24) {
    const m = mins - hours * 60
    return m > 0 ? `${hours}h ${m}m` : `${hours}h`
  }
  const days = Math.floor(hours / 24)
  const h = hours - days * 24
  return h > 0 ? `${days}d ${h}h` : `${days}d`
}

export function formatPnl(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const sign = v >= 0 ? '+' : '−'
  const abs = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${sign}$${abs}`
}
