/**
 * Illustrative terms for a simulation. Money is USD and ratios are fractions.
 * A firm must replace these numbers with its published rules.
 */
export const defaultRules = Object.freeze({
  profitTarget: 1800, maxDrawdown: 1250, maxDailyLoss: 750,
  minDays: 4, minWinningDays: 3, winningDay: 100, consistency: 0.45,
  maxContracts: 8, maxMAE: 625, profitSplit: 0.8, payoutCap: 1200,
  minPayout: 200, reserve: 300, timeZone: 'America/Chicago', sessionHour: 17
})

/** Reject nonnumeric values, unsafe magnitudes and negative quantities. */
function number(value, name, floor = 0) {
  if (!Number.isFinite(value) || value < floor || Math.abs(value) > 1e10) {
    throw new RangeError(`Invalid ${name}`)
  }
  return value
}

/** Round trade amounts once, then accumulate integer cents. */
function cents(usd) {
  return Math.sign(usd) * Math.round(Math.abs(number(usd, 'amount', -Infinity)) * 100)
}

/** Validate rule inputs before any trade or payout is evaluated. */
function terms(overrides) {
  const r = { ...defaultRules, ...overrides }
  for (const field of Object.keys(defaultRules)) {
    if (field === 'timeZone') continue
    number(r[field], field)
    if (['minDays', 'minWinningDays', 'maxContracts', 'sessionHour'].includes(field)
        && !Number.isInteger(r[field])) throw new RangeError(`Invalid ${field}`)
  }
  if (!r.maxContracts || !r.maxDrawdown || !r.maxDailyLoss || !r.profitTarget ||
      !r.profitSplit || r.profitSplit > 1 || !r.consistency || r.consistency > 1 ||
      r.sessionHour > 23 || typeof r.timeZone !== 'string' || !r.timeZone ||
      r.minPayout > r.payoutCap) throw new RangeError('Invalid evaluation rules')
  return r
}

/** Require absolute instants so a host time zone cannot change a result. */
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10)).toISOString().slice(0,10) !== value.slice(0,10)) {
    throw new RangeError('Use valid ISO timestamps with an explicit time zone')
  }
  return Date.parse(value)
}

/** Assign a close to the date its session starts, in local exchange time. */
function sessionKey(clock, time, hour) {
  const local = Object.fromEntries(clock.formatToParts(time).map(p => [p.type, +p.value]))
  const start = Date.UTC(local.year, local.month - 1, local.day - Number(local.hour < hour))
  return new Date(start).toISOString().slice(0, 10)
}

/** Normalize an immutable round trip. Point value is USD per point per contract. */
function roundTrip(t, account, seen) {
  if (!t || !t.id || seen.has(t.id)) throw new Error('Missing or duplicate trade ID')
  seen.add(t.id)
  if ((t.accountId != null && t.accountId !== account.id) ||
      (t.traderId != null && t.traderId !== account.traderId)) throw new Error('Trade ownership mismatch')
  if (!['long', 'short'].includes(t.side) || typeof t.symbol !== 'string' || !t.symbol.trim()
      || !Number.isSafeInteger(t.quantity) || t.quantity < 1) throw new Error('Invalid trade contract')
  const open = instant(t.openedAt)
  const close = instant(t.closedAt)
  if (close < open) throw new RangeError('Trade closes before it opens')
  const delta = number(t.exitPrice, 'exitPrice', -Infinity) - number(t.entryPrice, 'entryPrice', -Infinity)
  const multiplier = number(t.pointValue, 'pointValue', Number.EPSILON)
  const fees = number(t.fees ?? 0, 'fees')
  const result = cents(delta * (t.side === 'short' ? -1 : 1) * multiplier * t.quantity - fees)
  const adverse = t.mae == null ? null : cents(number(t.mae, 'mae'))
  return {open, close, quantity: t.quantity, result, adverse, loss: Math.max(0, -result, adverse ?? 0)}
}

/** Sum simultaneous gross contracts. Exits free capacity before new entries. */
function exposure(trades) {
  const events = []
  for (const t of trades) {
    events.push([t.open, 1, t.quantity], [t.close, t.open === t.close ? 2 : 0, -t.quantity])
  }
  let peak = 0, current = 0
  for (const [, , change] of events.sort((a,b) => a[0]-b[0] || a[1]-b[1])) {
    current += change
    peak = Math.max(peak, current)
  }
  return peak
}

/**
 * Evaluate one complete cycle of closed trades, without placing orders or paying funds.
 * Drawdown trails realized closes. MAE is a separate per-trade risk limit.
 * Execution order resolves ties at a shared close timestamp. Open-equity rules need a live feed.
 */
export function evaluate(account, fills, rules = {}) {
  if (!account?.id || !account.traderId || !['evaluation','funded'].includes(account.phase)
      || !Array.isArray(fills)) throw new Error('Invalid account or trade history')
  const r = terms(rules)
  const initial = cents(number(account.startingBalance, 'startingBalance', 0.01))
  const funded = account.phase === 'funded'
  const seen = new Set()
  const trades = fills.map(t => roundTrip(t, account, seen)).sort((a,b) => a.close - b.close)
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: r.timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23'
  })
  let net = 0, high = 0, drawdown = 0, dailyLoss = 0, adverse = 0, unmeasured = 0
  const bySession = new Map()
  for (const t of trades) {
    const date = sessionKey(clock, t.close, r.sessionHour)
    const day = bySession.get(date) ?? {date, trades: 0, net: 0, loss: 0}
    day.net += t.result
    day.trades++
    day.loss = Math.max(day.loss, -day.net)
    bySession.set(date, day)
    net += t.result
    if (!Number.isSafeInteger(net) || !Number.isSafeInteger(net + initial) || !Number.isSafeInteger(day.net)) {
      throw new RangeError('Trade history exceeds safe USD precision')
    }
    high = Math.max(high, net)
    drawdown = Math.max(drawdown, high - net)
    dailyLoss = Math.max(dailyLoss, day.loss)
    adverse = Math.max(adverse, t.loss)
    if (t.adverse === null) unmeasured++
  }
  let best = 0, winningDays = 0
  const sessions = Array.from(bySession.values(), day => {
    best = Math.max(best, day.net)
    if (day.net > 0 && day.net >= cents(r.winningDay)) winningDays++
    return {date: day.date, trades: day.trades, netPnl: day.net / 100, maxLoss: day.loss / 100}
  })
  const consistency = net > 0 ? best / net : null
  const maxContracts = exposure(trades)
  const breaches = [], reasons = [], flags = []
  if (drawdown >= cents(r.maxDrawdown)) breaches.push('trailing_drawdown')
  if (dailyLoss >= cents(r.maxDailyLoss)) breaches.push('daily_loss')
  if (maxContracts > r.maxContracts) breaches.push('position_size')
  if (r.maxMAE && adverse > cents(r.maxMAE)) breaches.push('trade_mae')
  if (!funded && net < cents(r.profitTarget)) reasons.push('profit_target')
  if (!trades.length) reasons.push('no_trades')
  if (sessions.length < r.minDays) reasons.push('trading_days')
  if (winningDays < r.minWinningDays) reasons.push('winning_days')
  if (consistency === null || consistency > r.consistency) reasons.push('consistency')
  if (unmeasured && r.maxMAE) flags.push('mae_incomplete')
  if (account.identityHold) flags.push('identity_hold')
  if (funded && account.kycVerified !== true) flags.push('identity_unverified')
  if (account.hasOpenPositions) flags.push('positions_open')
  if (account.historyComplete === false) flags.push('history_incomplete')
  const share = Math.floor(Math.max(0, net - cents(r.reserve)) * r.profitSplit + 1e-8)
  const limit = funded ? Math.min(share, cents(r.payoutCap)) : 0
  const requested = cents(number(account.requestedPayout ?? 0, 'requestedPayout'))
  if (funded && (!limit || limit < cents(r.minPayout))) reasons.push('below_payout_minimum')
  if (requested > limit) reasons.push('requested_above_limit')
  if (requested > 0 && requested < cents(r.minPayout)) reasons.push('requested_below_minimum')
  const status = breaches.length ? 'breached' : flags.length ? 'review'
    : reasons.length ? 'pending' : funded ? 'eligible' : 'passed'
  const eligible = status === 'eligible'
  return {
    status, eligible, breaches, reasons, flags, sessions,
    metrics: { netPnl: net/100, balance: (initial+net)/100, maxDrawdown: drawdown/100,
      maxDailyLoss: dailyLoss/100, maxMAE: adverse/100, consistency, tradingDays: sessions.length,
      winningDays, bestDay: best/100, maxContracts, tradeCount: trades.length, missingMAE: unmeasured },
    payout: { eligible, requested: requested/100, available: eligible ? limit/100 : 0,
      projected: limit/100, manualApprovalRequired: true }
  }
}
