import type { PayoutRuleId } from './payout-verdict-binding'

export interface ConductRuleEvidence {
  detail: string | null
  evidence: string[]
}

const EMPTY: ConductRuleEvidence = { detail: null, evidence: [] }
const SAMPLE_LIMIT = 5

function usd(value: unknown): string | null {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return `$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: Math.abs(n) % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

function pct(value: unknown): string | null {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return `${Math.round(n * 10) / 10}%`
}

function count(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

function plural(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many
}

function duration(seconds: unknown): string | null {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n < 0) return null
  if (n < 1) return `${Math.round(n * 10) / 10} seconds`
  if (n < 90) return `${Math.round(n)} ${plural(Math.round(n), 'second')}`
  const mins = Math.floor(n / 60)
  const rem = Math.round(n % 60)
  return rem === 0
    ? `${mins} ${plural(mins, 'minute')}`
    : `${mins} ${plural(mins, 'minute')} ${rem} ${plural(rem, 'second')}`
}

function symbolOf(value: unknown): string {
  const s = typeof value === 'string' ? value.trim() : ''
  return s.length > 0 ? s : 'this contract'
}

function dateOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null

  const iso = value.trim()
  return iso.length >= 10 ? iso.slice(0, 10) : iso
}

function timeOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = value.match(/T(\d{2}:\d{2}:\d{2})/)
  return m ? `${m[1]} UTC` : null
}

function samplesOf(flag: any): any[] {
  return Array.isArray(flag?.samples) ? flag.samples.slice(0, SAMPLE_LIMIT) : []
}

function describeMaeLimit(
  flag: any,
  maeDenyPct: number | null,
  drawdownLimit: number | null,
): ConductRuleEvidence {
  const worst = pct(flag?.maxMaePctDd)
  const limit = pct(maeDenyPct)
  const allowance = usd(drawdownLimit)
  const breaching = [
    ...(Array.isArray(flag?.over50) ? flag.over50 : []),
    ...(Array.isArray(flag?.over40) ? flag.over40 : []),
    ...(Array.isArray(flag?.over20) ? flag.over20 : []),
  ].filter(p => Number(p?.maePctDd) >= Number(maeDenyPct))

  const detail = worst && limit
    ? `${breaching.length > 0 ? `${breaching.length} ${plural(breaching.length, 'trade')} went ` : 'Your worst trade went '}`
      + `beyond the ${limit} limit${allowance ? ` on your ${allowance} drawdown allowance` : ''}; `
      + `the worst reached ${worst} of it at its lowest point.`
    : null

  return {
    detail,
    evidence: breaching.slice(0, SAMPLE_LIMIT).map(p => {
      const amount = usd(p?.mae)
      const share = pct(p?.maePctDd)
      return `${symbolOf(p?.symbol)} — went ${amount ?? 'unrecorded'} against you at its worst point`
        + (share ? ` (${share} of your allowance)` : '')
    }),
  }
}

function describeConsistency(flag: any): ConductRuleEvidence {
  const share = pct(flag?.topDayPct)
  const day = dateOf(flag?.topDayDate)
  const dayNet = usd(flag?.topDayNetProfit)
  const total = usd(flag?.totalNetProfit)
  if (!share || !dayNet) return EMPTY
  return {
    detail: `Your best day${day ? ` (${day})` : ''} netted ${dayNet}`
      + `${total ? ` out of ${total} for the whole cycle` : ''} — ${share} of the total, above the 30% limit.`,
    evidence: [],
  }
}

function describeProfitConcentration(flag: any): ConductRuleEvidence {
  const top1 = pct(flag?.top1Pct)
  const top2 = pct(flag?.top2Pct)
  if (!top1 && !top2) return EMPTY
  const parts: string[] = []
  if (top1) parts.push(`your single largest winning trade produced ${top1} of the cycle's gross winnings (limit 75%)`)
  if (top2) parts.push(`your top two combined produced ${top2} (limit 90%)`)
  return { detail: `${parts.join(', and ')}.`, evidence: [] }
}

function describeDoublingDown(flag: any): ConductRuleEvidence {
  const hard = count(flag?.hardDoublings)
  const soft = count(flag?.sizeUpsAfterLoss)
  if (hard === 0 && soft === 0) return EMPTY
  const parts: string[] = []
  if (hard > 0) {
    parts.push(`${hard} ${plural(hard, 'time')} you at least doubled your position size in the same contract immediately after a loss`)
  }
  if (soft > 0) {
    parts.push(`${soft} further ${plural(soft, 'increase')} in size after a loss short of doubling`)
  }
  return {
    detail: `${parts.join('; ')}.`,
    evidence: samplesOf(flag)
      .filter(s => s?.type === 'doubling' || s?.type === 'size_up')
      .map(s => {
        const gap = duration(s?.gapSeconds)
        return `${dateOf(s?.date) ?? 'date unrecorded'} — went from ${count(s?.from)} to ${count(s?.to)} contracts`
          + (gap ? ` ${gap} after the losing trade closed` : '')
      }),
  }
}

function describeOverTrading(flag: any): ConductRuleEvidence {
  const worst = flag?.worstDay
  const max = count(flag?.maxTradesPerDay)
  const median = Number(flag?.medianTradesPerDay)
  if (max === 0) return EMPTY
  const day = dateOf(worst?.date)
  const net = usd(worst?.netPnl)
  return {
    detail: `${max} trades on your heaviest day${day ? ` (${day})` : ''}`
      + (Number.isFinite(median) && median > 0
        ? `, against a median of ${Math.round(median * 10) / 10} trades on your other days this cycle`
        : '')
      + '.',
    evidence: worst
      ? [`${day ?? 'that day'} — ${count(worst?.trades)} trades`
        + (net ? `, ${Number(worst?.netPnl) < 0 ? 'losing' : 'netting'} ${net}` : '')
        + (count(worst?.consecutiveLosses) > 1
          ? `, including ${count(worst.consecutiveLosses)} losses in a row`
          : '')]
      : [],
  }
}

function describeBotLike(flag: any): ConductRuleEvidence {
  const wins = count(flag?.instantBigWins)
  if (wins === 0) return EMPTY
  return {
    detail: `${wins} ${plural(wins, 'position')} held one second or less that each netted $200 or more.`,
    evidence: samplesOf(flag).map(s => {
      const held = duration(s?.holdSeconds)
      const net = usd(s?.netPnl)
      return `${symbolOf(s?.symbol)}${dateOf(s?.closedAt) ? ` on ${dateOf(s?.closedAt)}` : ''}`
        + ` — ${count(s?.quantity)} ${plural(count(s?.quantity), 'contract')}`
        + (held ? ` held ${held}` : '')
        + (net ? `, netted ${net}` : '')
    }),
  }
}

function describeScheduledEvent(flag: any): ConductRuleEvidence {
  const instances = count(flag?.instances)
  if (instances === 0) return EMPTY
  return {
    detail: `${instances} ${plural(instances, 'entry', 'entries')} placed inside a scheduled economic-release window and closed within seconds.`,
    evidence: samplesOf(flag).map(s => {
      const held = duration(s?.holdSeconds)
      const net = usd(s?.netPnl)
      const at = timeOf(s?.entryUtc)
      const day = dateOf(s?.entryUtc)
      return `${symbolOf(s?.symbol)}${day ? ` on ${day}` : ''}`
        + ` — ${count(s?.quantity)} ${plural(count(s?.quantity), 'contract')} entered${at ? ` at ${at}` : ''}`
        + (typeof s?.window === 'string' && s.window ? ` (${s.window})` : '')
        + (held ? `, held ${held}` : '')
        + (net ? `, netted ${net}` : '')
    }),
  }
}

function describeCrossAccountHedge(flag: any): ConductRuleEvidence {
  const hedges = count(flag?.hedgeInstances)
  if (hedges === 0) return EMPTY
  const overlap = duration(flag?.totalHedgedOverlapSeconds)
  return {
    detail: `${hedges} ${plural(hedges, 'position')} on this account were held opposite to a position in the same contract on another of your Pilot accounts`
      + (overlap ? `, overlapping for ${overlap} in total` : '') + '.',
    evidence: samplesOf(flag)
      .filter(s => s?.kind === 'hedge')
      .map(s => {
        const held = duration(s?.overlapSeconds)
        return `${symbolOf(s?.symbol)} — ${count(s?.quantity)} ${String(s?.side ?? '').toLowerCase() || 'position'} here`
          + ` while ${count(s?.siblingQuantity)} ${String(s?.siblingSide ?? '').toLowerCase() || 'opposite'} was open on another account`
          + (held ? `, overlapping ${held}` : '')
      }),
  }
}

export function describeConductRuleForTrader(
  ruleId: PayoutRuleId,
  flag: any,
  opts?: { maeDenyPct?: number | null; drawdownLimit?: number | null },
): ConductRuleEvidence {
  if (!flag || typeof flag !== 'object') return EMPTY
  switch (ruleId) {
    case 'mae_limit':
      return describeMaeLimit(flag, opts?.maeDenyPct ?? null, opts?.drawdownLimit ?? null)
    case 'consistency':
      return describeConsistency(flag)
    case 'profit_concentration':
      return describeProfitConcentration(flag)
    case 'doubling_down':
      return describeDoublingDown(flag)
    case 'over_trading':
      return describeOverTrading(flag)
    case 'bot_like_execution':
      return describeBotLike(flag)
    case 'scheduled_event_pre_positioning':
      return describeScheduledEvent(flag)
    case 'cross_account_hedge':
      return describeCrossAccountHedge(flag)
    default:
      return EMPTY
  }
}

export function describeConductCombination(
  warnFlagNames: readonly string[],
  labelFor: (name: string) => string,
): ConductRuleEvidence {
  const names = warnFlagNames.filter(n => typeof n === 'string' && n.length > 0)
  if (names.length < 2) return EMPTY
  return {
    detail: `${names.length} separate conduct warnings occurred on this one cycle: ${names.map(labelFor).join('; ')}.`,
    evidence: [],
  }
}
