export const EVAL_LIFESPAN_DAYS = 25

export function evalLifespanAnchorSql(alias = ''): string {
  return `GREATEST(COALESCE(${alias}cycle_started_at, ${alias}created_at), ${alias}created_at)`
}

export function toIsoTimestamp(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null
  const ms = Date.parse(String(value))
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export interface EvalLifespanInput {
  createdAt: string
  cycleStartedAt?: string | null
}

export function evalLifespanAnchorIso(account: EvalLifespanInput): string {
  const created = Date.parse(account.createdAt)
  const cycle = account.cycleStartedAt ? Date.parse(account.cycleStartedAt) : NaN
  const anchor = Number.isFinite(cycle) && (!Number.isFinite(created) || cycle > created)
    ? cycle
    : created
  return new Date(anchor).toISOString()
}

export function evalLifespanDeadlineIso(
  account: EvalLifespanInput,
  lifespanDays: number = EVAL_LIFESPAN_DAYS,
): string {
  const anchor = Date.parse(evalLifespanAnchorIso(account))
  return new Date(anchor + lifespanDays * 86_400_000).toISOString()
}

export function evalDaysRemaining(
  account: EvalLifespanInput,
  nowMs: number = Date.now(),
  lifespanDays: number = EVAL_LIFESPAN_DAYS,
): number {
  const deadline = Date.parse(evalLifespanDeadlineIso(account, lifespanDays))
  const remaining = Math.ceil((deadline - nowMs) / 86_400_000)
  return remaining > 0 ? remaining : 0
}
