export const VOLUMETRICA_COST_PER_USER_USD = Number(
  process.env.VOLUMETRICA_COST_PER_USER_USD || 0,
)

export const VOLUMETRICA_BASE_FEE_USD = Number(
  process.env.VOLUMETRICA_BASE_FEE_USD || 0,
)

export function computeVolumetricaMonthlyCost(usersBillable: number): number {
  if (!Number.isFinite(usersBillable) || usersBillable <= 0) return 0
  const perUser = usersBillable * VOLUMETRICA_COST_PER_USER_USD
  return Math.max(VOLUMETRICA_BASE_FEE_USD, perUser)
}

export const TRADESEA_COST_PER_USER_USD = Number(
  process.env.TRADESEA_COST_PER_USER_USD || 0,
)

export const TRADESEA_COST_PER_ACCOUNT_USD = Number(
  process.env.TRADESEA_COST_PER_ACCOUNT_USD || 0,
)

export function computeTradeseaMonthlyCost(
  usersBillable: number,
  accountsBillable: number,
): number {
  const users = Number.isFinite(usersBillable) && usersBillable > 0 ? usersBillable : 0
  const accts = Number.isFinite(accountsBillable) && accountsBillable > 0 ? accountsBillable : 0
  return (users * TRADESEA_COST_PER_USER_USD) + (accts * TRADESEA_COST_PER_ACCOUNT_USD)
}

export const BILLING_CYCLE_DAY = 1

export function getBillingCycleAt(date: Date): { start: Date; end: Date } {
  const y = date.getUTCFullYear()
  const m = date.getUTCMonth()
  const start = new Date(Date.UTC(y, m, 1, 0, 0, 0))
  const endY = m === 11 ? y + 1 : y
  const endM = (m + 1) % 12
  const end = new Date(Date.UTC(endY, endM, 1, 0, 0, 0))
  return { start, end }
}

export function getCurrentBillingCycle(): { start: Date; end: Date } {
  return getBillingCycleAt(new Date())
}

export function getBillingCyclesBetween(firstDate: Date, now: Date): Array<{ start: Date; end: Date }> {
  const cycles: Array<{ start: Date; end: Date }> = []
  let cursor = getBillingCycleAt(firstDate).start
  const lastStart = getBillingCycleAt(now).start

  for (let i = 0; i < 500 && cursor.getTime() <= lastStart.getTime(); i++) {
    const cycle = getBillingCycleAt(cursor)
    cycles.push(cycle)

    cursor = new Date(cycle.end.getTime())
  }
  return cycles
}

export function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export function addOneMonth(d: Date): Date {
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth()
  const day = d.getUTCDate()
  const hh = d.getUTCHours()
  const mm = d.getUTCMinutes()
  const ss = d.getUTCSeconds()
  const ms = d.getUTCMilliseconds()
  const targetY = m === 11 ? y + 1 : y
  const targetM = (m + 1) % 12

  const lastDay = new Date(Date.UTC(targetY, targetM + 1, 0)).getUTCDate()
  const clampedDay = Math.min(day, lastDay)
  return new Date(Date.UTC(targetY, targetM, clampedDay, hh, mm, ss, ms))
}

export function computeExpiresAt(
  accounts: Array<{
    accountType: string
    status: string
    createdAt: Date | string

    lastTradeAt?: Date | string | null

    adminReactivatedAt?: Date | string | null
  }>,
  now: Date = new Date(),
): Date | null {

  const HISTORICAL_OR_TERMINAL: ReadonlySet<string> = new Set([
    'breached',
    'blown',
    'blownup',
    'cancelled',
    'canceled',
    'chargeback',
    'closed',
    'deleted',
    'disabled',
    'expired',
    'failed_terminal',
    'forfeited',
    'inactive',
    'liquidated',
    'provisioning_failed',
    'refunded',
    'terminal',
    'terminated',
    'upgraded',
    'voided',
  ])

  const hasLiveFunded = accounts.some(
    a => a.accountType === 'funded'
      && a.status !== 'failed'
      && !HISTORICAL_OR_TERMINAL.has(a.status),
  )
  if (hasLiveFunded) return null

  const surviving = accounts.filter(a => !HISTORICAL_OR_TERMINAL.has(a.status))

  if (surviving.length === 0) {

    return new Date(now.getTime() - 86_400_000)
  }

  let latest = 0
  for (const a of surviving) {
    for (const raw of [a.createdAt, a.lastTradeAt, a.adminReactivatedAt]) {
      if (raw == null) continue
      const t = raw instanceof Date ? raw.getTime() : new Date(raw).getTime()
      if (Number.isFinite(t) && t > latest) latest = t
    }
  }
  if (latest === 0) return new Date(now.getTime() - 86_400_000)
  return addOneMonth(new Date(latest))
}
