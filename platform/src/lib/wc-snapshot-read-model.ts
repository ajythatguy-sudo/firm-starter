export type WcSnapshotFieldSource = 'provider' | 'local' | 'seed' | 'unknown'

export interface WcSnapshotLatest {
  externalAccountId: string

  observedAt: string

  anyObservedAt: string

  balanceObservedAt: string | null
  balanceSource: WcSnapshotFieldSource

  statusObservedAt: string | null
  statusSource: WcSnapshotFieldSource

  liquidationThresholdObservedAt: string | null
  liquidationThresholdSource: WcSnapshotFieldSource
  wcStatus: string | null
  balance: number | null
  equity: number | null
  peakBalance: number | null
  dailyPnl: number | null
  openPositionCount: number | null
  lossLimit: number | null
  minAccountBalance: number | null
  maxMinAccountBalance: number | null

  liquidationThreshold: number | null
}

function iso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

function numberOrNull(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function fieldSource(value: unknown): WcSnapshotFieldSource {
  const id = typeof value === 'string' ? value : ''
  if (/^[0-9]+-[0-9]+$/.test(id)) return 'provider'
  if (id.startsWith('seed:')) return 'seed'
  if (/^local[-:]/.test(id)) return 'local'
  return 'unknown'
}

export function mapWcSnapshotLatestRow(row: Record<string, unknown>): WcSnapshotLatest | null {
  const externalAccountId = row.external_account_id == null
    ? ''
    : String(row.external_account_id)
  const anyObservedAt = iso(row.any_observed_at ?? row.observed_at)
  if (!externalAccountId || !anyObservedAt) return null

  return {
    externalAccountId,
    observedAt: anyObservedAt,
    anyObservedAt,
    balanceObservedAt: iso(row.balance_observed_at),
    balanceSource: fieldSource(row.balance_redis_message_id),
    statusObservedAt: iso(row.status_observed_at),
    statusSource: fieldSource(row.status_redis_message_id),
    liquidationThresholdObservedAt: iso(row.threshold_observed_at),
    liquidationThresholdSource: fieldSource(row.threshold_redis_message_id),
    wcStatus: row.wc_status == null ? null : String(row.wc_status),
    balance: numberOrNull(row.balance),
    equity: numberOrNull(row.equity),
    peakBalance: numberOrNull(row.peak_balance),
    dailyPnl: numberOrNull(row.daily_pnl),
    openPositionCount: numberOrNull(row.open_position_count),
    lossLimit: numberOrNull(row.loss_limit),
    minAccountBalance: numberOrNull(row.min_account_balance),
    maxMinAccountBalance: numberOrNull(row.max_min_account_balance),
    liquidationThreshold: numberOrNull(row.liquidation_threshold),
  }
}
