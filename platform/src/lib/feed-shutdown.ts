export const FEEDS_DISABLED = process.env.FEED_ACTIVATION_ENABLED !== 'true'

export const FEED_SHUTDOWN_MESSAGE =
  'Trading-account and market-data activation is disabled.'

const VOL_ACTIVATION_POSTS = new Set([
  '/user',
  '/user/invite',
  '/tradingaccount',
  '/tradingaccount/enable',
  '/tradingaccount/enablebulk',
  '/tradingaccount/reset',
  '/tradingaccount/changeschedule',
  '/subscription',
  '/subscription/active',
  '/subscription/confirm',
])

export function isFeedActivationBlocked(
  provider: 'volumetrica' | 'wealthcharts',
  method: string,
  pathname: string,
  body?: unknown,
): boolean {
  if (!FEEDS_DISABLED) return false
  const verb = method.toUpperCase()
  if (verb === 'GET' || verb === 'HEAD') return false
  const path = pathname.split('?')[0].replace(/\/+$/, '').toLowerCase()
  const input = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {}

  if (provider === 'volumetrica') {
    if (verb === 'POST' && VOL_ACTIVATION_POSTS.has(path)) return true
    if (verb === 'PUT' && path === '/subscription') return true

    if (verb === 'POST' && path === '/tradingaccount/changestatus') {
      return input.status !== 4 && input.status !== 8
    }

    if (verb === 'POST' && path === '/tradingaccount/changepermission') {
      return ![1, 2, 3].includes(input.tradingPermission as number)
    }
    return false
  }

  if (verb === 'POST' && ['/v2/vendors/users', '/v2/vendors/accounts'].includes(path)) {
    return true
  }
  const enabled = (value: unknown) => typeof value === 'string'
    && value.trim().toLowerCase() === 'enabled'
  if (verb === 'PUT' && path === '/v2/vendors/users') {
    return enabled(input.userStatus)
  }
  if (verb === 'PUT' && path === '/v2/vendors/accounts') {
    return enabled(input.accountStatus)
  }
  if (verb === 'PUT' && path === '/v2/vendors/users/permissions') {
    return Array.isArray(input.items) && input.items.some(item =>
      enabled(item?.productExchangeStatus) || enabled(item?.productExchangeDepth),
    )
  }
  if (verb === 'PATCH' && /^\/v2\/vendors\/accounts\/[^/]+\/liquidate-only$/.test(path)) {
    return typeof input.liquidateOnlyStatus === 'string'
      && input.liquidateOnlyStatus.trim().toLowerCase() === 'disabled'
  }
  return false
}
