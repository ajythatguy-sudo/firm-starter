import { ACCOUNT_STATUS } from '@/lib/accountRules'

export const WEALTHCHARTS_SEAT_LIVE_STATUSES = [
  ACCOUNT_STATUS.ACTIVE,
  ACCOUNT_STATUS.PASSED,
  ACCOUNT_STATUS.PROVISIONING,
  ACCOUNT_STATUS.AWAITING_AGREEMENT,
  ACCOUNT_STATUS.AWAITING_ACTIVATION,
  ACCOUNT_STATUS.PENDING_ACTIVATION,
  ACCOUNT_STATUS.WAITING_SLOT,
  'initialized',
] as const

const WEALTHCHARTS_SEAT_LIVE_STATUS_SET: ReadonlySet<string> = new Set(
  WEALTHCHARTS_SEAT_LIVE_STATUSES,
)

export function isWealthchartsSeatLiveStatus(
  status: string | null | undefined,
): boolean {
  return typeof status === 'string'
    && WEALTHCHARTS_SEAT_LIVE_STATUS_SET.has(status)
}

export function wealthchartsProviderAccountStatusForLocalWinner(
  status: string | null | undefined,
): 'enabled' | 'disabled' | null {
  if (status === ACCOUNT_STATUS.ACTIVE || status === ACCOUNT_STATUS.AWAITING_AGREEMENT) {
    return 'enabled'
  }
  if (
    status === 'disabled'
    || status === 'failed'
    || status === 'breached'
    || status === 'upgraded'
    || status === 'refunded'
    || status === 'expired'
    || status === 'cancelled'
    || status === 'canceled'
    || status === ACCOUNT_STATUS.PROVISIONING
    || status === ACCOUNT_STATUS.PASSED
    || status === ACCOUNT_STATUS.AWAITING_ACTIVATION
    || status === ACCOUNT_STATUS.PENDING_ACTIVATION
    || status === ACCOUNT_STATUS.WAITING_SLOT
  ) return 'disabled'
  return null
}
