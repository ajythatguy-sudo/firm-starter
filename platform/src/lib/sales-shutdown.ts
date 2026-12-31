export const SALES_DISABLED = process.env.NEXT_PUBLIC_SALES_ENABLED !== 'true'

export const SALES_DISABLED_CODE = 'sales_disabled'
export const SALES_DISABLED_MESSAGE =
  'New purchases are unavailable. No payment has been processed.'

const BLOCKED_POST_PATHS = [
  /^\/api\/checkout(?:\/|$)/,
  /^\/api\/activate\/?$/,
  /^\/api\/powerups\/purchase\/?$/,
  /^\/api\/accounts\/[^/]+\/reset\/start\/?$/,
  /^\/api\/upgrades\/l2\/start\/?$/,
]

export function isSalesRequestBlocked(pathname: string, method: string): boolean {
  if (!SALES_DISABLED || method.toUpperCase() !== 'POST') return false
  return BLOCKED_POST_PATHS.some(pattern => pattern.test(pathname))
}

export function assertSalesEnabled(): void {
  if (SALES_DISABLED) {
    const error = new Error(SALES_DISABLED_MESSAGE) as Error & { code: string }
    error.code = SALES_DISABLED_CODE
    throw error
  }
}
