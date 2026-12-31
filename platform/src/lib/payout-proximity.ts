import { computeCycleDayCount } from './payout-day-count'
import { ACCOUNT_RULES, PAYOUT_RULES } from './accountRules'
import { getCycleAnchorIso } from './db'
import { epochOf } from './cme-sessions'

export interface ProximityInput {
  id: string
  userId: string
  volumetricaAccountId: string | null
  accountType: string
  accountSize: number
  cycleStartedAt?: string | null
  createdAt?: string
  tradingDaysOverride?: number | null
  winningDaysOverride?: number | null
}

export interface ProximityResult {
  accountId: string
  userId: string
  accountType: string
  accountSize: number
  volAccountId: string | null
  goal: 'eval_pass' | 'funded_payout'
  tradingDays: number
  winningDays: number
  cycleProfitCents: number
  profitTargetCents: number
  daysToGo: number | null
  amountToGoCents: number | null

  pace: number | null
  estEligibleDate: string | null
  eligibleNow: boolean
  flags: string[]
  countSource: string
}

const netPnlOf = (t: any): number =>
  Number(t?.netPnl ?? t?.NetPnl ?? t?.net_pnl ?? t?.pnl ?? t?.Pnl ?? 0)

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}
function addDaysIso(from: Date, n: number): string {
  const d = new Date(from.getTime() + n * 86_400_000)
  return d.toISOString().slice(0, 10)
}

export async function computeProximity(
  acc: ProximityInput,
  opts?: { skipVolLive?: boolean },
): Promise<ProximityResult> {
  const rules = ACCOUNT_RULES[acc.accountSize as keyof typeof ACCOUNT_RULES]
  const flags: string[] = []

  const cycleStartIso =
    (await getCycleAnchorIso({
      id: acc.id,
      cycleStartedAt: acc.cycleStartedAt,
      createdAt: acc.createdAt,
    }).catch(() => null)) || acc.createdAt || undefined
  const cycleStartDt = cycleStartIso
    ? new Date(cycleStartIso).toISOString().slice(0, 10)
    : undefined

  let dc: { tradingDays: number; winningDays: number; source: string; trades: any[] } = {
    tradingDays: 0,
    winningDays: 0,
    source: 'empty',
    trades: [],
  }
  if (acc.volumetricaAccountId && acc.volumetricaAccountId !== 'pending') {
    try {
      dc = (await computeCycleDayCount({
        accountId: acc.id,
        volAccountId: acc.volumetricaAccountId,
        cycleStartDt,
        cycleStartIso,
        winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
        skipVolLive: opts?.skipVolLive,
      })) as any
    } catch {

    }
  }

  let tradingDays = dc.tradingDays
  let winningDays = dc.winningDays
  if (typeof acc.tradingDaysOverride === 'number') tradingDays = Math.max(tradingDays, acc.tradingDaysOverride)
  if (typeof acc.winningDaysOverride === 'number') winningDays = Math.max(winningDays, acc.winningDaysOverride)

  const cycleEpoch = cycleStartIso ? epochOf(cycleStartIso) : null
  const eps: number[] = []
  let cycleProfit = 0
  for (const t of dc.trades || []) {
    const closedAt = t?.closedAt ?? t?.closed_at ?? t?.ClosedAt ?? t?.exitDate ?? null
    const ep = closedAt != null ? epochOf(closedAt) : null
    if (ep == null) continue
    if (cycleEpoch != null && ep < cycleEpoch) continue
    cycleProfit += netPnlOf(t)
    eps.push(ep)
  }
  const cycleProfitCents = Math.round(cycleProfit * 100)
  if ((dc.trades || []).length === 0) flags.push('no_trades')

  const spanDays = eps.length ? Math.max(1, (Math.max(...eps) - Math.min(...eps)) / 86_400_000) : 0
  const spanWeeks = Math.max(spanDays / 7, 1 / 7)
  const now = new Date()

  if (acc.accountType === 'funded') {
    const daysToGo = Math.max(
      PAYOUT_RULES.MIN_TRADING_DAYS - tradingDays,
      PAYOUT_RULES.MIN_WINNING_DAYS - winningDays,
      0,
    )
    const underMin = cycleProfitCents < PAYOUT_RULES.MIN_PAYOUT * 100
    if (daysToGo === 0 && underMin) flags.push('under_min_profit')
    const eligibleNow = daysToGo === 0 && !underMin
    const pace = winningDays > 0 ? winningDays / spanWeeks : null
    let est: string | null = null
    if (eligibleNow) est = todayIso()
    else if (daysToGo > 0 && pace && pace > 0) est = addDaysIso(now, Math.ceil(daysToGo / (pace / 7)))
    return {
      accountId: acc.id, userId: acc.userId, accountType: acc.accountType, accountSize: acc.accountSize,
      volAccountId: acc.volumetricaAccountId, goal: 'funded_payout',
      tradingDays, winningDays, cycleProfitCents, profitTargetCents: 0,
      daysToGo, amountToGoCents: null, pace, estEligibleDate: est, eligibleNow, flags, countSource: dc.source,
    }
  }

  const targetCents = (rules?.profitTarget ?? 0) * 100
  const amountToGoCents = Math.max(targetCents - cycleProfitCents, 0)
  const eligibleNow = targetCents > 0 && cycleProfitCents >= targetCents
  const activeDays = tradingDays > 0 ? tradingDays : Math.round(spanDays)
  const pace = activeDays > 0 && cycleProfitCents > 0 ? cycleProfitCents / activeDays : null
  let est: string | null = null
  if (eligibleNow) est = todayIso()
  else if (amountToGoCents > 0 && pace && pace > 0) est = addDaysIso(now, Math.ceil(amountToGoCents / pace))
  return {
    accountId: acc.id, userId: acc.userId, accountType: acc.accountType, accountSize: acc.accountSize,
    volAccountId: acc.volumetricaAccountId, goal: 'eval_pass',
    tradingDays, winningDays, cycleProfitCents, profitTargetCents: targetCents,
    daysToGo: null, amountToGoCents, pace, estEligibleDate: est, eligibleNow, flags, countSource: dc.source,
  }
}
