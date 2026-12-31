import { sessionDateOf, epochOf } from './cme-sessions'
import { FEED_SHUTDOWN_MESSAGE, isFeedActivationBlocked } from './feed-shutdown'

const API_HOST = process.env.VOLUMETRICA_API_HOST || 'https://dxfeed.volumetricaprop.com'
const API_KEY = process.env.VOLUMETRICA_API_KEY || ''

if (process.env.NODE_ENV === 'production') {
  const ruleEnvVars = [
    'VOLUMETRICA_RULE_ID_25K_EVAL', 'VOLUMETRICA_RULE_ID_25K_FUNDED',
    'VOLUMETRICA_RULE_ID_50K_EVAL', 'VOLUMETRICA_RULE_ID_50K_FUNDED',
    'VOLUMETRICA_RULE_ID_100K_EVAL', 'VOLUMETRICA_RULE_ID_100K_FUNDED',
    'VOLUMETRICA_RULE_ID_150K_EVAL', 'VOLUMETRICA_RULE_ID_150K_FUNDED',
  ]
  const missing = ruleEnvVars.filter(k => !process.env[k])
  if (missing.length > 0) {
    console.warn(`[Volumetrica] WARNING: Missing rule ID env vars: ${missing.join(', ')}. Account grants require their corresponding rule IDs.`)
  }
}

export const ACCOUNT_CONFIGS = {
  '25k': {
    size: 25000,
    evalRuleId: process.env.VOLUMETRICA_RULE_ID_25K_EVAL || '',
    fundedRuleId: process.env.VOLUMETRICA_RULE_ID_25K_FUNDED || '',
    profitTarget: 1375,
    maxDrawdown: 1000,
    description: '$25K Evaluation',
  },
  '50k': {
    size: 50000,
    evalRuleId: process.env.VOLUMETRICA_RULE_ID_50K_EVAL || '',
    fundedRuleId: process.env.VOLUMETRICA_RULE_ID_50K_FUNDED || '',
    profitTarget: 2750,
    maxDrawdown: 2000,
    description: '$50K Evaluation',
  },
  '100k': {
    size: 100000,
    evalRuleId: process.env.VOLUMETRICA_RULE_ID_100K_EVAL || '',
    fundedRuleId: process.env.VOLUMETRICA_RULE_ID_100K_FUNDED || '',
    profitTarget: 5500,
    maxDrawdown: 3500,
    description: '$100K Evaluation',
  },
  '150k': {
    size: 150000,
    evalRuleId: process.env.VOLUMETRICA_RULE_ID_150K_EVAL || '',
    fundedRuleId: process.env.VOLUMETRICA_RULE_ID_150K_FUNDED || '',
    profitTarget: 8250,
    maxDrawdown: 5000,
    description: '$150K Evaluation',
  },
}

export type AccountStyle = 'track' | 'street'

export function normalizeAccountStyle(style: string | null | undefined): AccountStyle {
  return style === 'street' ? 'street' : 'track'
}

const STREET_FUNDED_RULE_ENV: Record<keyof typeof ACCOUNT_CONFIGS, string> = {
  '25k': 'VOLUMETRICA_RULE_ID_25K_FUNDED_STREET',
  '50k': 'VOLUMETRICA_RULE_ID_50K_FUNDED_STREET',
  '100k': 'VOLUMETRICA_RULE_ID_100K_FUNDED_STREET',
  '150k': 'VOLUMETRICA_RULE_ID_150K_FUNDED_STREET',
}

const STREET_EVAL_RULE_ENV: Record<keyof typeof ACCOUNT_CONFIGS, string> = {
  '25k': 'VOLUMETRICA_RULE_ID_25K_EVAL_STREET',
  '50k': 'VOLUMETRICA_RULE_ID_50K_EVAL_STREET',
  '100k': 'VOLUMETRICA_RULE_ID_100K_EVAL_STREET',
  '150k': 'VOLUMETRICA_RULE_ID_150K_EVAL_STREET',
}

export function getAccountConfig(sizeKey: string, style: AccountStyle = 'track') {
  const key = (sizeKey in ACCOUNT_CONFIGS ? sizeKey : '50k') as keyof typeof ACCOUNT_CONFIGS
  if (!(sizeKey in ACCOUNT_CONFIGS)) {
    console.warn(`[Volumetrica] Unknown account size key: "${sizeKey}", defaulting to 50k`)
  }
  const track = ACCOUNT_CONFIGS[key]

  if (style !== 'street') return track

  const evalStreet = process.env[STREET_EVAL_RULE_ENV[key]] || ''
  const fundedStreet = process.env[STREET_FUNDED_RULE_ENV[key]] || ''
  return {
    ...track,
    evalRuleId: evalStreet,
    fundedRuleId: fundedStreet,
  }
}

export function numericToSizeKey(size: number): string {
  if (size >= 150000) return '150k'
  if (size >= 100000) return '100k'
  if (size >= 50000) return '50k'
  return '25k'
}

export interface ApiResponse<T> {
  success: boolean
  data?: T
  statusCode?: number
  message?: string
  details?: string[]
}

async function request<T>(
  endpoint: string,
  method: string = 'GET',
  body?: any,
  opts?: { retries?: number },
): Promise<ApiResponse<T>> {
  if (isFeedActivationBlocked('volumetrica', method, endpoint, body)) {
    return { success: false, statusCode: 409, message: FEED_SHUTDOWN_MESSAGE }
  }
  if (!API_KEY) return { success: false, message: 'VOLUMETRICA_API_KEY is not configured' }
  const url = `${API_HOST}/api/v2/propsite${endpoint}`

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (API_KEY) headers['x-api-key'] = API_KEY

  const maxRetries = opts?.retries !== undefined
    ? Math.max(0, opts.retries)
    : (method === 'DELETE' ? 0 : 2)

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[Volumetrica] ${method} ${endpoint} (attempt ${attempt + 1})`)

      const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
      })

      const text = await res.text()
      let parsed: any = null
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = { message: text }
      }

      const parsedKeys = parsed && typeof parsed === 'object' ? Object.keys(parsed) : typeof parsed
      const dataKeys = parsed?.data && typeof parsed.data === 'object' ? Object.keys(parsed.data) : 'n/a'
      console.log("[Volumetrica] Response [lib/volumetrica.ts:151]")

      if (res.ok) {

        if (parsed && typeof parsed === 'object' && ('success' in parsed || 'data' in parsed)) {
          if (!('success' in parsed)) parsed.success = true
          return parsed as ApiResponse<T>
        }

        return { success: true, data: parsed } as ApiResponse<T>
      }

      const errResp: ApiResponse<T> = {
        success: false,
        statusCode: res.status,
        message: parsed?.message || `HTTP ${res.status}`,
        details: parsed?.details || undefined,
        data: parsed?.data || undefined,
      }

      if (attempt < maxRetries && (res.status === 429 || res.status >= 500)) {
        const retryAfterHeader = res.headers.get('Retry-After')
        let backoff: number
        if (retryAfterHeader) {
          const seconds = parseFloat(retryAfterHeader)
          if (!isNaN(seconds)) {
            backoff = Math.min(seconds * 1000, 30000)
          } else {
            const retryMs = new Date(retryAfterHeader).getTime() - Date.now()
            backoff = isNaN(retryMs) ? 200 * Math.pow(2, attempt) : Math.min(Math.max(0, retryMs), 30000)
          }
        } else {
          backoff = 200 * Math.pow(2, attempt)
        }
        await new Promise(r => setTimeout(r, backoff))
        continue
      }

      return errResp
    } catch (error: any) {
      console.error('Volumetrica API network/error:', error)

      if (attempt < maxRetries) {
        const backoff = 200 * Math.pow(2, attempt)
        await new Promise(r => setTimeout(r, backoff))
        continue
      }

      return { success: false, message: error?.message || 'API request failed' }
    }
  }

  return { success: false, message: 'API request failed after retries' }
}

export interface VolumetricaAccount {
  accountId: string
  userId: string
  header: string
  description: string
  status: number

  statusFieldPresent?: boolean
  reason?: string
  initialBalance: number | undefined
  balance: number | undefined
  equity: number | undefined
  currency: number
  tradingRuleId?: string

  tradingRuleOrganizationReferenceId?: string

  enabled?: boolean
  createdAt: string
  openPnl?: number
  orders?: any[]
  positions?: any[]

  positionsFieldPresent?: boolean

  ordersFieldPresent?: boolean

  tradingDays?: number
  winningDays?: number
  dailyPL?: number
  dailyNetPL?: number

  stopDrawdownBalance?: number
  maximumBalance?: number
  maximumSessionClosedBalance?: number

  _raw?: Record<string, any>
}

export function accountMatchesRuleId(
  account: Pick<VolumetricaAccount, 'tradingRuleId' | 'tradingRuleOrganizationReferenceId'>,
  configRuleId: string | undefined,
): boolean {
  if (!configRuleId) return false
  return account.tradingRuleId === configRuleId || account.tradingRuleOrganizationReferenceId === configRuleId
}

function normalizeAccountData(raw: Record<string, any>): VolumetricaAccount {

  let data = raw
  if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
    if ('snapshot' in raw.data || 'status' in raw.data || 'tradingRuleId' in raw.data) {
      console.log(`[Volumetrica] Unwrapping nested data object`)
      data = raw.data
    }
  }

  const snapshot = data.snapshot || data.Snapshot || {}

  console.log(`[Volumetrica] normalizeAccountData: top-level keys=${Object.keys(data).join(',')}, snapshot keys=${Object.keys(snapshot).join(',') || '(empty)'}`)

  const findField = (...names: string[]): any => {
    for (const name of names) {

      if (snapshot[name] !== undefined) return snapshot[name]

      if (data[name] !== undefined) return data[name]
    }
    return undefined
  }

  const balance = findField('balance', 'Balance', 'currentBalance', 'CurrentBalance')
  const equity = findField('equity', 'Equity', 'currentEquity', 'CurrentEquity')
  const initialBalance = findField('startBalance', 'StartBalance', 'initialBalance', 'InitialBalance')
  const rawStatus = findField('status', 'Status')

  console.log(`[Volumetrica] normalizeAccountData: balance=${balance}, equity=${equity}, initialBalance=${initialBalance}`)

  const rawPositions = Object.prototype.hasOwnProperty.call(data, 'positions')
    ? data.positions
    : Object.prototype.hasOwnProperty.call(data, 'Positions')
      ? data.Positions
      : undefined
  const positionsFieldPresent = Array.isArray(rawPositions)

  const rawOrders = Array.isArray(data.orders) ? data.orders
    : Array.isArray(data.Orders) ? data.Orders
    : undefined
  const ordersFieldPresent = Array.isArray(rawOrders)

  const result: VolumetricaAccount = {

    accountId: String(data.accountId ?? data.AccountId ?? findField('accountId', 'AccountId') ?? ''),
    userId: String(findField('userId', 'UserId') ?? ''),
    header: '',
    description: String(findField('description', 'Description') ?? ''),
    status: rawStatus ?? 0,
    statusFieldPresent: typeof rawStatus === 'number'
      && [0, 1, 2, 4, 8].includes(rawStatus),
    reason: findField('reason', 'Reason') ?? undefined,

    initialBalance,
    balance,
    equity,
    currency: findField('currency', 'Currency') ?? 1,
    tradingRuleId: findField('tradingRuleId', 'TradingRuleId') ?? undefined,
    tradingRuleOrganizationReferenceId: findField('tradingRuleOrganizationReferenceId', 'TradingRuleOrganizationReferenceId') ?? undefined,
    enabled: (() => { const v = findField('enabled', 'Enabled'); return typeof v === 'boolean' ? v : undefined })(),
    createdAt: String(findField('createdAt', 'CreatedAt', 'creationDate', 'CreationDate', 'updateUtc') ?? ''),
    openPnl: findField('openPnl', 'OpenPnl', 'dailyPL', 'dailyNetPL') ?? 0,
    orders: ordersFieldPresent ? rawOrders : [],
    ordersFieldPresent,
    positions: positionsFieldPresent ? rawPositions : [],
    positionsFieldPresent,

    tradingDays: (() => { const v = findField('sessionNumbers', 'SessionNumbers', 'tradingDays', 'TradingDays', 'tradingSessions', 'TradingSessions'); return typeof v === 'number' && v >= 0 && v < 500 ? v : undefined })(),

    winningDays: (() => {
      const v = findField('winningTradingSessions', 'WinningTradingSessions', 'winningDays', 'WinningDays', 'winningSessionNumbers', 'WinningSessionNumbers')
      if (Array.isArray(v)) return v.length < 500 ? v.length : undefined
      return typeof v === 'number' && v >= 0 && v < 500 ? v : undefined
    })(),
    dailyPL: findField('dailyPL', 'DailyPL') ?? undefined,
    dailyNetPL: findField('dailyNetPL', 'DailyNetPL') ?? undefined,

    stopDrawdownBalance: (() => { const v = findField('stopDrawdownBalance', 'StopDrawdownBalance'); return typeof v === 'number' && isFinite(v) ? v : undefined })(),
    maximumBalance: (() => { const v = findField('maximumBalance', 'MaximumBalance'); return typeof v === 'number' && isFinite(v) ? v : undefined })(),
    maximumSessionClosedBalance: (() => { const v = findField('maximumSessionClosedBalance', 'MaximumSessionClosedBalance'); return typeof v === 'number' && isFinite(v) ? v : undefined })(),
    _raw: raw,
  }

  console.log(`[Volumetrica] Trading stats: tradingDays=${result.tradingDays}, winningDays=${result.winningDays}, snapshot.sessionNumbers=${snapshot.sessionNumbers}, snapshot.winningTradingSessions=${snapshot.winningTradingSessions}`)

  const numericId = snapshot.accountId || snapshot.AccountId
  if (numericId) {
    const prefix = process.env.ACCOUNT_HEADER_PREFIX || 'KIT'
    result.header = `${prefix}${String(numericId).padStart(5, '0')}`
  }

  return result
}

export async function createUser(params: {
  email: string
  name: string
  surname: string
  mobilePhone?: string
  country?: string
}) {

  const payload: any = {
    email: params.email,
    firstName: params.name,
    lastName: params.surname,
    country: params.country || 'US',
    encryptionMode: 0,
    forceNewPassword: true,
  }

  if (params.mobilePhone && params.mobilePhone.trim()) {
    payload.mobilePhone = params.mobilePhone.trim()
  }

  return request<{ userId: string; password: string }>('/user', 'POST', payload)
}

async function getUserByEmail(email: string) {

  const listResult = await request<any[]>(`/User/List?filter=${encodeURIComponent(email)}&take=5`)
  if (listResult.success && Array.isArray(listResult.data) && listResult.data.length > 0) {

    const match = listResult.data.find((u: any) =>
      (u.email || u.Email || '').toLowerCase() === email.toLowerCase()
    )
    if (match) {
      return {
        success: true,
        data: {
          userId: match.userId || match.UserId || match.id,
          email: match.email || match.Email,
          name: match.firstName || match.name || '',
          surname: match.lastName || match.surname || '',
        },
      } as ApiResponse<{ userId: string; email: string; name: string; surname: string }>
    }
  }

  return request<{ userId: string; email: string; name: string; surname: string }>(`/user?email=${encodeURIComponent(email)}`)
}

export async function getOrCreateUser(params: {
  email: string
  name: string
  surname: string
  mobilePhone?: string
  country?: string
}): Promise<ApiResponse<{ userId: string; password?: string }>> {

  const createResult = await createUser(params)

  if (!createResult.success && createResult.message === FEED_SHUTDOWN_MESSAGE) {
    return createResult
  }

  if (createResult.success && createResult.data) {
    return createResult
  }

  const errorMsg = (createResult.message || '').toLowerCase()
  const errorDetails = (createResult.details || []).join(' ').toLowerCase()
  const isExistsError =
    createResult.statusCode === 409 ||
    createResult.statusCode === 400 ||
    errorMsg.includes('exist') || errorMsg.includes('duplicate') ||
    errorMsg.includes('already') || errorDetails.includes('exist') ||
    errorDetails.includes('duplicate') || errorDetails.includes('already')

  if (isExistsError) {
    console.log('[Volumetrica] User already exists, fetching existing user...')

    const existingUser = await getUserByEmail(params.email)

    if (existingUser.success && existingUser.data?.userId) {
      console.log('[Volumetrica] Found existing user:', existingUser.data.userId)
      return {
        success: true,
        data: { userId: existingUser.data.userId }
      }
    }

    return {
      success: false,
      message: 'User exists in Volumetrica but could not be retrieved. Please contact support.',
      details: createResult.details
    }
  }

  return createResult
}

export async function generateLoginUrl(userId: string) {
  console.log('[Volumetrica] Generating login URL for userId:', userId)
  return request<{ url: string }>('/user/loginurl', 'POST', { userId })
}

export async function getAccount(
  accountId: string,

  opts?: { retries?: number },
): Promise<ApiResponse<VolumetricaAccount>> {
  const result = await request<any>(`/tradingAccount?accountId=${accountId}`, 'GET', undefined, opts)

  if (result.success && result.data) {
    result.data = normalizeAccountData(result.data)
  }

  return result as ApiResponse<VolumetricaAccount>
}

export async function getOpenPositionsState(
  volId: string,
): Promise<{ checked: boolean; open: boolean; count: number }> {
  const res = await getAccount(volId)
  if (!res.success || !res.data) {
    return { checked: false, open: false, count: 0 }
  }
  const rawPositions = Array.isArray((res.data as any).positions)
    ? (res.data as any).positions
    : []
  const live = rawPositions.filter((p: any) => {
    const q = Number(p?.quantity ?? p?.Quantity ?? 0)
    return Number.isFinite(q) && q !== 0
  })
  return { checked: true, open: live.length > 0, count: live.length }
}

export async function getAccountsByUserId(userId: string): Promise<ApiResponse<VolumetricaAccount[]>> {
  let result = await request<any>(`/TradingAccount/ListByUserId?userId=${encodeURIComponent(userId)}`)

  if (!result.success && result.statusCode === 404) {
    console.log(`[Volumetrica] ListByUserId 404, falling back to legacy /tradingAccount?userId=`)
    result = await request<any>(`/tradingAccount?userId=${userId}`)
  }

  if (result.success && result.data) {

    if (Array.isArray(result.data)) {
      result.data = result.data.map((item: any) => normalizeAccountData(item))
    } else {
      result.data = [normalizeAccountData(result.data)]
    }
  }

  return result as ApiResponse<VolumetricaAccount[]>
}

export const CME_GROUP_L1_DATA_FEEDS = [0, 1, 2, 3]

const DEFAULT_PLATFORM = 0

export async function createTradingAccount(params: {
  userId: string
  description?: string
  accountRuleId: string
  header?: string
  platform?: number

  expirationDays?: number
}) {
  if (!params.accountRuleId?.trim()) throw new Error('Account rule ID is not configured')
  const dataFeeds = CME_GROUP_L1_DATA_FEEDS
  const platformId = params.platform ?? DEFAULT_PLATFORM

  const expiresInDays = params.expirationDays && params.expirationDays > 0 ? Math.round(params.expirationDays) : 0

  const body: any = {
    userId: params.userId,
    description: params.description || 'Trading Account',
    accountRuleId: params.accountRuleId,

    expirationMode: expiresInDays > 0 ? 1 : 0,
    disableOtherAccountsEnabled: false,
    subscriptionDetail: {
      dataFeedProducts: dataFeeds,
      platform: platformId,
    },
  }

  if (expiresInDays > 0) {
    body.endDate = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
  }

  if (params.header) body.header = params.header

  return request<{ accountId: string; tradingRuleId?: string }>('/tradingAccount', 'POST', body, { retries: 0 })
}

export function getEvalExpiryDays(): number {
  const n = parseInt(process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS || '25', 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export async function enableAccount(accountId: string) {
  return request('/tradingAccount/Enable', 'POST', { accountId })
}

const MAX_DISABLE_REASON_LEN = 80
function clampReason(reason: string | undefined): string | undefined {
  if (!reason) return reason
  return reason.length > MAX_DISABLE_REASON_LEN ? reason.slice(0, MAX_DISABLE_REASON_LEN) : reason
}

export async function disableAccount(accountId: string, reason: string = 'Disabled by admin') {
  return request('/tradingAccount/Disable', 'POST', { accountId, reason: clampReason(reason), forceClose: true })
}

export async function disableAccountOnce(
  accountId: string,
  reason: string = 'Disabled by admin',
) {
  return request(
    '/tradingAccount/Disable',
    'POST',
    { accountId, reason: clampReason(reason), forceClose: true },
    { retries: 0 },
  )
}

export async function resetUserPassword(userId: string, email?: string) {
  console.log('[Volumetrica] Resetting password for userId:', userId)

  const lookup = await request<any>(
    `/User/List?filter=${encodeURIComponent(email || userId)}&take=10`,
  )
  const rows = (lookup as any)?.data?.data
  const profile = Array.isArray(rows)
    ? rows.find((u: any) => u.id === userId)
      || (email ? rows.find((u: any) => (u.email || '').toLowerCase() === email.toLowerCase()) : null)
    : null

  if (!profile || !profile.email) {
    console.error('[Volumetrica] Reset aborted — could not load existing profile for', userId)
    return {
      success: false,
      statusCode: 0,
      message: 'Could not load Volumetrica profile to reset password. Provide the user email or contact support.',
    } as ApiResponse<{ userId: string; password: string }>
  }

  const payload: any = {
    id: profile.id || userId,
    userId,
    email: profile.email,
    firstName: profile.firstName,
    lastName: profile.lastName,
    country: profile.country || 'US',
    encryptionMode: 0,
    forceNewPassword: true,
  }
  if (profile.mobilePhone) payload.mobilePhone = profile.mobilePhone

  const result = await request<{ userId: string; password: string }>(
    `/user?userId=${encodeURIComponent(userId)}`,
    'PUT',
    payload,
  )

  if (result.success && result.data?.password) {
    console.log('[Volumetrica] Password reset successful')
    return result
  }

  console.error('[Volumetrica] Password reset failed:', result)
  return result
}

export async function changeAccountStatus(accountId: string, status: number, reason?: string, forceClose: boolean = true) {
  return request('/tradingAccount/ChangeStatus', 'POST', { accountId, status, reason: clampReason(reason), forceClose })
}

export async function changeTradingRuleForAccount(accountId: string, tradingRuleId: string) {
  if (!tradingRuleId?.trim()) throw new Error('Account rule ID is not configured')
  return request('/tradingAccount/changeTradingRule', 'POST', { accountId, ruleId: tradingRuleId })
}

export async function deleteTradingAccount(accountId: string) {
  return request(`/TradingAccount?accountId=${encodeURIComponent(accountId)}`, 'DELETE')
}

export async function activateSubscription(subscriptionId: string) {
  return request('/subscription/active', 'POST', { subscriptionId })
}

export async function deactivateSubscription(subscriptionId: string) {
  return request('/subscription/deactive', 'POST', { subscriptionId })
}

export async function confirmSubscription(subscriptionId: string, confirmationId: string) {
  return request('/subscription/confirm', 'POST', { subscriptionId, confirmationId })
}

export async function getTradingRule(tradingRuleId: string) {
  return request<any>(`/TradingRule?ruleId=${encodeURIComponent(tradingRuleId)}`)
}

export async function getSubscription(userId: string) {
  return request<any>(`/subscription?userId=${userId}`)
}

export async function resetUserToNonProfessional(userId: string) {
  return forceUserOnboarding(userId, { allowedSelfCertification: 1 })
}

export async function forceUserOnboarding(
  userId: string,
  options: { allowedSelfCertification?: 0 | 1 | 2 } = {},
) {

  const subResult = await getSubscription(userId)
  if (!subResult.success) {
    return { success: false as const, message: `Could not load subscription for user ${userId}: ${subResult.message}` }
  }
  const subscriptionId =
    (subResult.data as any)?.subscriptionId ??
    (subResult.data as any)?.SubscriptionId ??
    (subResult.data as any)?.id
  if (!subscriptionId) {
    return { success: false as const, message: `Subscription found but has no subscriptionId — Vol shape: ${JSON.stringify(subResult.data).slice(0, 200)}` }
  }

  const body: Record<string, any> = {
    userId,
    forceUserOnboarding: true,
  }
  if (options.allowedSelfCertification !== undefined) {
    body.allowedSelfCertification = options.allowedSelfCertification
  }

  return request<any>(`/subscription?subscriptionId=${encodeURIComponent(subscriptionId)}`, 'PUT', body)
}

export async function reactivateUserSubscription(volumetricaUserId: string): Promise<boolean> {
  try {
    const subResult = await getSubscription(volumetricaUserId)
    if (!subResult.success || !subResult.data) {

      console.log(`[Volumetrica] No subscription found for user ${volumetricaUserId}, creating one`)
      const createResult = await createSubscription({
        userId: volumetricaUserId,
        platform: DEFAULT_PLATFORM,
        dataFeedProducts: CME_GROUP_L1_DATA_FEEDS,
      })
      if (!createResult.success || !createResult.data) {
        console.error(`[Volumetrica] Failed to create subscription for ${volumetricaUserId}:`, createResult.message)
        return false
      }
      const newSubId = (createResult.data as any).subscriptionId || (createResult.data as any).SubscriptionId
      console.log(`[Volumetrica] Created subscription ${newSubId}, activating`)
      const activateResult = await activateSubscription(newSubId)
      if (activateResult.success) {
        console.log(`[Volumetrica] Subscription ${newSubId} created and activated`)
        return true
      }
      console.error(`[Volumetrica] Failed to activate new subscription ${newSubId}:`, activateResult.message)
      return false
    }

    const sub = subResult.data as any
    const subscriptionId = sub.subscriptionId || sub.SubscriptionId
    if (!subscriptionId) {
      console.log(`[Volumetrica] Subscription response missing subscriptionId for user ${volumetricaUserId}`)
      return false
    }

    const status = sub.status ?? sub.Status

    if (status === 1) {
      console.log(`[Volumetrica] Subscription ${subscriptionId} already active`)
      return true
    }
    if (status === 2) {
      console.log(`[Volumetrica] Subscription ${subscriptionId} is Scheduled — waiting on Vol activation, no-op`)
      return true
    }

    if (status === 4) {
      console.warn(
        `[Volumetrica] Subscription ${subscriptionId} is PropfirmOnHold — trader self-certified PROFESSIONAL. `
        + 'Firm policy is non-professional only: resetting their dxFeed certification to NoPRO.',
      )
      const reset = await resetUserToNonProfessional(volumetricaUserId)
      if (!reset.success) {
        console.error(
          `[ALERT][Volumetrica] Could not reset ${volumetricaUserId} to NON-professional: ${reset.message}. `
          + 'The subscription stays on PropfirmOnHold and the trader cannot receive market data. '
          + 'Resolve via Admin -> Subscriptions, or POST /api/admin/users/reset-dxfeed-onboarding.',
        )
        return false
      }
      console.log(
        `[Volumetrica] ${volumetricaUserId} reset to NoPRO — the trader must log into the platform to re-sign `
        + 'the standard market-data agreement before their feed activates.',
      )
      return false
    }

    if (status === 5) {
      console.error(`[Volumetrica] Subscription ${subscriptionId} status=Error (dxFeed-side). No API call clears this — escalate to Volumetrica support.`)
      return false
    }

    console.log(`[Volumetrica] Re-activating subscription ${subscriptionId} (status was ${status})`)
    const activateResult = await activateSubscription(subscriptionId)
    if (activateResult.success) {
      console.log(`[Volumetrica] Subscription ${subscriptionId} re-activated`)
      return true
    }

    console.error(`[Volumetrica] Failed to re-activate subscription ${subscriptionId}:`, activateResult.message)
    return false
  } catch (err: any) {
    console.error(`[Volumetrica] reactivateUserSubscription error:`, err.message)
    return false
  }
}

export const AccountStatus = {
  INITIALIZED: 0,
  ENABLED: 1,
  CHALLENGE_SUCCESS: 2,
  CHALLENGE_FAILED: 4,
  DISABLED: 8,
} as const

export function getStatusLabel(status: number): string {
  switch (status) {
    case 0: return 'initialized'
    case 1: return 'active'
    case 2: return 'passed'
    case 4: return 'failed'
    case 8: return 'disabled'
    default: return 'unknown'
  }
}

export async function validateTradingRule(params: any) {
  return request('/tradingRule/validate', 'POST', params)
}

export async function createTradingRule(params: any) {
  return request('/tradingRule', 'POST', params)
}

export async function updateTradingRule(tradingRuleId: string, params: any) {
  return request(`/TradingRule?id=${encodeURIComponent(tradingRuleId)}`, 'PUT', params)
}

export async function changeGroupUniverse(tradingRuleId: string, groupUniverseId: string) {
  return request('/tradingRule/changeGroupUniverse', 'POST', { ruleId: tradingRuleId, groupId: groupUniverseId })
}

export async function cancelOrder(accountId: string, orderId: string) {
  return request('/Trading/CancelOrder', 'POST', { accountId, orderId })
}

export async function flatPosition(accountId: string, contractId: string) {
  return request('/Trading/FlatPosition', 'POST', { accountId, contractId })
}

export async function getHistoricalTrades(
  accountId: string,
  startDt: string,
  endDt: string,
  opts?: { retries?: number },
) {
  const result = await request<any>(
    `/TradingAccount/HistoricalTrades?accountId=${encodeURIComponent(accountId)}&startDt=${encodeURIComponent(startDt)}&endDt=${encodeURIComponent(endDt)}`,
    'GET',
    undefined,
    opts,
  )
  return normalizeHistoricalTradesResponse(result)
}

export function normalizeHistoricalTradesResponse(
  result: ApiResponse<any>,
): ApiResponse<any[]> {
  if (!result.success) return result as ApiResponse<any[]>
  if (Array.isArray(result.data)) return result as ApiResponse<any[]>
  if (result.data != null
    && typeof result.data === 'object'
    && Array.isArray((result.data as any).trades)) {
    return { ...result, data: (result.data as any).trades }
  }

  const keys = result.data != null && typeof result.data === 'object'
    ? Object.keys(result.data).join(',')
    : String(result.data)
  console.warn('[Volumetrica] HistoricalTrades unexpected shape, keys=', keys)
  return {
    ...result,
    success: false,
    data: undefined,
    message: 'HistoricalTrades returned an unsupported response shape.',
  }
}

export async function getHistoricalOrders(accountId: string, startDt: string, endDt: string, filterStatus?: string) {
  let endpoint = `/TradingAccount/HistoricalOrders?accountId=${encodeURIComponent(accountId)}&startDt=${encodeURIComponent(startDt)}&endDt=${encodeURIComponent(endDt)}`
  if (filterStatus) endpoint += `&filterStatus=${encodeURIComponent(filterStatus)}`
  return request<any[]>(endpoint)
}

export async function resetTradingAccount(accountId: string) {
  return request('/TradingAccount/Reset', 'POST', { accountId }, { retries: 0 })
}

export async function enableAccountsBulk(ruleId: string, opts?: { tradingPermission?: number; visibility?: number }) {
  return request('/TradingAccount/EnableBulk', 'POST', {
    ruleId,
    tradingPermission: opts?.tradingPermission,
    visibility: opts?.visibility,
  })
}

export async function disableAccountsBulk(ruleId: string, opts?: { forceClose?: boolean; reason?: string }) {
  return request('/TradingAccount/DisableBulk', 'POST', {
    ruleId,
    forceClose: opts?.forceClose,
    reason: opts?.reason,
  })
}

export async function updateAccountBalance(accountId: string, value: number, action: number) {
  return request('/TradingAccount/UpdateBalance', 'POST', { accountId, value, action })
}

export async function updateAccountBalanceOnce(accountId: string, value: number, action: number) {
  return request<{ success?: boolean }>(
    '/TradingAccount/UpdateBalance',
    'POST',
    { accountId, value, action },
    { retries: 0 },
  )
}

export async function changeAccountPermission(accountId: string, tradingPermission: number) {
  return request('/TradingAccount/ChangePermission', 'POST', { accountId, tradingPermission })
}

export async function changeAccountVisibility(accountId: string, visibility: number) {
  return request('/TradingAccount/ChangeVisibility', 'POST', { accountId, visibility })
}

export async function getBulkTradesList(utcStartDt: string, utcEndDt: string, options?: { extendedTradeDetails?: boolean; rawPositions?: boolean; nextPageToken?: string }) {
  let endpoint = `/Bulk/TradesList?utcStartDt=${encodeURIComponent(utcStartDt)}&utcEndDt=${encodeURIComponent(utcEndDt)}`
  if (options?.extendedTradeDetails) endpoint += '&extendedTradeDetails=true'
  if (options?.rawPositions) endpoint += '&rawPositions=true'
  if (options?.nextPageToken) endpoint += `&nextPageToken=${encodeURIComponent(options.nextPageToken)}`
  return request<any>(endpoint)
}

export async function getBulkOrderList(utcStartDt: string, utcEndDt: string, filterStatus?: string, nextPageToken?: string) {
  let endpoint = `/Bulk/OrderList?utcStartDt=${encodeURIComponent(utcStartDt)}&utcEndDt=${encodeURIComponent(utcEndDt)}`
  if (filterStatus) endpoint += `&filterStatus=${encodeURIComponent(filterStatus)}`
  if (nextPageToken) endpoint += `&nextPageToken=${encodeURIComponent(nextPageToken)}`
  return request<any>(endpoint)
}

export async function getSubscriptionList(options?: {
  subscriptionStatus?: number
  platform?: number
  skip?: number
  take?: number

  retries?: number
}) {
  const params: string[] = []
  if (options?.subscriptionStatus !== undefined) params.push(`subscriptionStatus=${options.subscriptionStatus}`)
  if (options?.platform !== undefined) params.push(`platform=${options.platform}`)
  if (options?.skip !== undefined) params.push(`skip=${options.skip}`)
  if (options?.take !== undefined) params.push(`take=${options.take}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  return request<any[]>(`/Subscription/List${qs}`, 'GET', undefined, { retries: options?.retries })
}

export async function bulkDeactivateSubscriptions(opts?: {
  includeWithActiveTradingAccounts?: boolean
  considerScheduledTradingAccountAsActive?: boolean
}) {
  return request('/Subscription/BulkDeactive', 'POST', {
    includeWithActiveTradingAccounts: opts?.includeWithActiveTradingAccounts,
    considerScheduledTradingAccountAsActive: opts?.considerScheduledTradingAccountAsActive,
  })
}

export async function getTradingRuleList(skip?: number, take?: number): Promise<ApiResponse<any[]> & { total?: number }> {
  const params: string[] = []
  if (skip !== undefined) params.push(`skip=${skip}`)
  if (take !== undefined) params.push(`take=${take}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  const result = await request<any>(`/TradingRule/List${qs}`)
  const envelope = result.data
  const rules = Array.isArray(envelope?.data) ? envelope.data : Array.isArray(envelope) ? envelope : []
  return {
    success: result.success,
    data: rules,
    total: envelope?.recordsTotal,
    statusCode: result.statusCode,
    message: result.message,
    details: result.details,
  }
}

export async function duplicateTradingRule(tradingRuleId: string) {
  return request('/TradingRule/Duplicate', 'POST', { tradingRuleId })
}

export async function getGroupUniverse(groupId: string, reference?: string) {
  let endpoint = `/GroupUniverse?groupId=${encodeURIComponent(groupId)}`
  if (reference) endpoint += `&reference=${encodeURIComponent(reference)}`
  return request<any>(endpoint)
}

export async function getGroupUniverseList(filter?: string, skip?: number, take?: number) {
  let endpoint = '/GroupUniverse/List'
  const params: string[] = []
  if (filter) params.push(`filter=${encodeURIComponent(filter)}`)
  if (skip !== undefined) params.push(`skip=${skip}`)
  if (take !== undefined) params.push(`take=${take}`)
  if (params.length) endpoint += `?${params.join('&')}`
  return request<any[]>(endpoint)
}

export async function createGroupUniverse(params: any) {
  return request('/GroupUniverse', 'POST', params)
}

export async function updateGroupUniverse(id: string, params: any, reference?: string) {
  let endpoint = `/GroupUniverse?id=${encodeURIComponent(id)}`
  if (reference) endpoint += `&reference=${encodeURIComponent(reference)}`
  return request(endpoint, 'PUT', params)
}

export async function getTradingAccountList(options?: {
  mode?: number; status?: number; permission?: number;
  familyId?: string; groupUniverseId?: string; tradingRuleId?: string;
  filter?: string; skip?: number; take?: number;
}) {
  const params: string[] = []
  if (options?.mode !== undefined) params.push(`mode=${options.mode}`)
  if (options?.status !== undefined) params.push(`status=${options.status}`)
  if (options?.permission !== undefined) params.push(`permission=${options.permission}`)
  if (options?.familyId) params.push(`familyId=${encodeURIComponent(options.familyId)}`)
  if (options?.groupUniverseId) params.push(`groupUniverseId=${encodeURIComponent(options.groupUniverseId)}`)
  if (options?.tradingRuleId) params.push(`tradingRuleId=${encodeURIComponent(options.tradingRuleId)}`)
  if (options?.filter) params.push(`filter=${encodeURIComponent(options.filter)}`)
  if (options?.skip !== undefined) params.push(`skip=${options.skip}`)
  if (options?.take !== undefined) params.push(`take=${options.take}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  return request<any[]>(`/TradingAccount/List${qs}`)
}

export async function getEnabledAccountIds() {
  return request<any>('/TradingAccount/EnabledAccountsId')
}

export async function getAccountsByRuleId(ruleId: string, includeDisabled?: boolean) {
  let endpoint = `/TradingAccount/ListByRuleId?ruleId=${encodeURIComponent(ruleId)}`
  if (includeDisabled !== undefined) endpoint += `&includeDisabled=${includeDisabled}`
  return request<any[]>(endpoint)
}

export async function getAccountReport(accountId: string, startDt: string, endDt?: string) {
  let endpoint = `/TradingAccount/Report?accountId=${encodeURIComponent(accountId)}&startDt=${encodeURIComponent(startDt)}`
  if (endDt) endpoint += `&endDt=${encodeURIComponent(endDt)}`
  return request<any>(endpoint)
}

export async function getAccountDailySnapshots(accountId: string, startDt?: string) {
  let endpoint = `/TradingAccount/DailySnapshots?accountId=${encodeURIComponent(accountId)}`
  if (startDt) endpoint += `&startDt=${encodeURIComponent(startDt)}`
  return request<any[]>(endpoint)
}

export async function getHistoricalTransactions(
  accountId: string,
  startDt: string,
  endDt?: string,
  opts?: { retries?: number },
) {
  let endpoint = `/TradingAccount/HistoricalTransactions?accountId=${encodeURIComponent(accountId)}&startDt=${encodeURIComponent(startDt)}`
  if (endDt) endpoint += `&endDt=${encodeURIComponent(endDt)}`
  return request<any[]>(endpoint, 'GET', undefined, opts)
}

export type VolWithdrawalTypeCode = 2

export interface VolLedgerTransaction {
  transactionId: string
  utcIso: string

  type: string
  amount: number
}

export type PriorWithdrawalEvidence =
  | { kind: 'found'; matches: VolLedgerTransaction[] }
  | { kind: 'absent'; scanned: number }
  | { kind: 'unknown'; detail: string }

function isWithdrawalType(raw: unknown): boolean {
  if (raw == null) return false
  if (typeof raw === 'number') return raw === 2
  const s = String(raw).trim()
  if (s === '2') return true

  return /withdrawal/i.test(s)
}

function normaliseLedgerRow(r: any): VolLedgerTransaction | null {
  if (!r || typeof r !== 'object') return null
  const id = r.transactionId ?? r.TransactionId ?? r.transactionID ?? r.id
  const utc = r.utc ?? r.Utc ?? r.utcDate ?? r.UtcDate
  const type = r.type ?? r.Type
  const amountRaw = r.amount ?? r.Amount
  if (id == null || utc == null || type == null || amountRaw == null) return null
  const amount = Number(amountRaw)
  if (!Number.isFinite(amount)) return null
  const utcIso = String(utc)
  if (!Number.isFinite(Date.parse(utcIso))) return null
  return { transactionId: String(id), utcIso, type: String(type), amount }
}

export async function findPriorWithdrawal(opts: {
  accountId: string
  sinceIso: string
  expectedAmount: number
  toleranceUsd?: number
}): Promise<PriorWithdrawalEvidence> {
  const tol = opts.toleranceUsd ?? 0.01
  let res: ApiResponse<any[]>
  try {

    res = await getHistoricalTransactions(opts.accountId, opts.sinceIso, undefined, { retries: 0 })
  } catch (err: any) {
    return { kind: 'unknown', detail: `transactions call threw: ${err?.message ?? 'error'}` }
  }
  if (!res?.success) {

    const code = res?.statusCode
    const known = code != null && code >= 500
      ? ' (HistoricalTransactions has been returning 5xx vendor-side since 2026-07-26 — see the note on this function)'
      : ''
    return { kind: 'unknown', detail: `transactions call failed: ${res?.message ?? `http ${code ?? '?'}`}${known}` }
  }
  const rows = res.data
  if (!Array.isArray(rows)) {
    return { kind: 'unknown', detail: 'transactions response had no data array' }
  }
  const parsed: VolLedgerTransaction[] = []
  for (const r of rows) {
    const row = normaliseLedgerRow(r)

    if (!row) return { kind: 'unknown', detail: 'unrecognised transaction row shape' }
    parsed.push(row)
  }
  const since = Date.parse(opts.sinceIso)
  const matches = parsed.filter(t =>
    isWithdrawalType(t.type)
    && (!Number.isFinite(since) || Date.parse(t.utcIso) >= since - 1000)
    && Math.abs(Math.abs(t.amount) - Math.abs(opts.expectedAmount)) <= tol)
  return matches.length > 0
    ? { kind: 'found', matches }
    : { kind: 'absent', scanned: parsed.length }
}

export async function findPostRequestTradeActivity(opts: {
  accountId: string
  sinceIso: string
}): Promise<{ kind: 'found'; count: number; netAmount: number } | { kind: 'absent' } | { kind: 'unknown'; detail: string }> {
  let res: ApiResponse<any[]>
  try {
    res = await getHistoricalTransactions(opts.accountId, opts.sinceIso, undefined, { retries: 0 })
  } catch (err: any) {
    return { kind: 'unknown', detail: `transactions call threw: ${err?.message ?? 'error'}` }
  }
  if (!res?.success || !Array.isArray(res.data)) {
    return { kind: 'unknown', detail: 'transactions unavailable' }
  }
  const since = Date.parse(opts.sinceIso)
  let count = 0
  let netAmount = 0
  for (const r of res.data) {
    const row = normaliseLedgerRow(r)
    if (!row) return { kind: 'unknown', detail: 'unrecognised transaction row shape' }
    const isTrade = row.type === '5' || /trade/i.test(row.type)
    if (!isTrade) continue
    if (Number.isFinite(since) && Date.parse(row.utcIso) < since - 1000) continue
    count++
    netAmount += row.amount
  }
  return count > 0 ? { kind: 'found', count, netAmount: Number(netAmount.toFixed(2)) } : { kind: 'absent' }
}

export async function changeAccountSchedule(
  accountId: string,
  startDate?: string,
  endDate?: string,
  opts?: { retries?: number },
) {
  return request('/TradingAccount/ChangeSchedule', 'POST', { accountId, startDate, endDate }, opts)
}

export async function getBulkAccountsEnabled() {
  return request<any[]>('/Bulk/AccountsEnabled')
}

export async function getBulkAccountsInfosEnabled() {
  return request<any[]>('/Bulk/AccountsInfosEnabled')
}

export async function getBulkAccountsInfoByRule(ruleId: string) {
  return request<any[]>(`/Bulk/AccountsInfoByRule?ruleId=${encodeURIComponent(ruleId)}`)
}

export async function getBulkAccountsDisabled(utcStartDt: string, utcEndDt: string) {
  return request<any[]>(`/Bulk/AccountsDisabled?utcStartDt=${encodeURIComponent(utcStartDt)}&utcEndDt=${encodeURIComponent(utcEndDt)}`)
}

export async function getBulkFillList(
  utcStartDt: string, utcEndDt?: string, nextPageToken?: string,
  opts?: { retries?: number },
) {
  let endpoint = `/Bulk/FillList?utcStartDt=${encodeURIComponent(utcStartDt)}`
  if (utcEndDt) endpoint += `&utcEndDt=${encodeURIComponent(utcEndDt)}`
  if (nextPageToken) endpoint += `&nextPageToken=${encodeURIComponent(nextPageToken)}`
  return request<any>(endpoint, 'GET', undefined, opts)
}

export interface VolFill {
  fillId: string
  accountId: string
  contractId: string
  executeDtUtc: string
  price: number

  quantity: number
  symbolName: string | null
  commissions: number | null
}

function normaliseFill(raw: any): VolFill | null {
  if (!raw || typeof raw !== 'object') return null
  const price = Number(raw.price ?? raw.Price)
  const quantity = Number(raw.quantity ?? raw.Quantity)
  const executeDtUtc = raw.executeDtUtc ?? raw.ExecuteDtUtc
  const fillId = raw.fillId ?? raw.FillId
  const accountId = raw.accountId ?? raw.AccountId
  const contractId = raw.contractId ?? raw.ContractId
  if (fillId == null || accountId == null || contractId == null || executeDtUtc == null) return null
  if (!Number.isFinite(price) || price <= 0) return null
  if (!Number.isFinite(quantity) || quantity === 0) return null
  const t = Date.parse(String(executeDtUtc))
  if (!Number.isFinite(t)) return null
  const comm = raw.commissions ?? raw.Commissions
  return {
    fillId: String(fillId),
    accountId: String(accountId),
    contractId: String(contractId),
    executeDtUtc: new Date(t).toISOString(),
    price,
    quantity,
    symbolName: raw.symbolName ?? raw.SymbolName ?? null,
    commissions: comm == null ? null : (Number.isFinite(Number(comm)) ? Number(comm) : null),
  }
}

export async function getAccountExecutionsInWindow(
  accountId: string,
  utcStartDt: string,
  utcEndDt: string,
  opts?: { deadlineAtMs?: number },
): Promise<{ fills: VolFill[]; complete: boolean; reason?: string }> {
  const startMs = Date.parse(utcStartDt)
  const endMs = Date.parse(utcEndDt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { fills: [], complete: false, reason: 'invalid_window' }
  }

  const CHUNK_MS = 27 * 86400000
  const MAX_CHUNKS = 6
  const slices: Array<{ from: number; to: number }> = []
  for (let from = startMs; from < endMs; from += CHUNK_MS) {
    slices.push({ from, to: Math.min(from + CHUNK_MS, endMs) })
    if (slices.length > MAX_CHUNKS) {
      return { fills: [], complete: false, reason: 'window_exceeds_chunk_cap' }
    }
  }

  const raw: any[] = []
  for (const slice of slices) {
    if (opts?.deadlineAtMs != null && Date.now() >= opts.deadlineAtMs) {
      return { fills: [], complete: false, reason: 'deadline_reached' }
    }
    let res: ApiResponse<any[]>
    try {

      res = await request<any[]>(
        `/TradingAccount/HistoricalOrders?accountId=${encodeURIComponent(accountId)}`
        + `&startDt=${encodeURIComponent(new Date(slice.from).toISOString())}`
        + `&endDt=${encodeURIComponent(new Date(slice.to).toISOString())}`,
        'GET', undefined, { retries: 0 })
    } catch (err: any) {
      return { fills: [], complete: false, reason: `orders_error:${err?.message ?? 'unknown'}` }
    }
    if (!res?.success || !Array.isArray(res.data)) {
      return { fills: [], complete: false, reason: `orders_unavailable:${res?.message ?? 'no array'}` }
    }
    raw.push(...res.data)
  }

  const out: VolFill[] = []
  for (const o of raw) {
    const qty = Number(o?.filledQty)

    if (!Number.isFinite(qty) || qty === 0) continue
    const price = Number(o?.executePrice)
    const t = Date.parse(String(o?.executeDtUtc ?? ''))
    const contractId = o?.contractId
    const orderId = o?.orderId

    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(t) || contractId == null || orderId == null) {
      return { fills: [], complete: false, reason: 'unreadable_executed_order' }
    }
    out.push({
      fillId: String(orderId),
      accountId: String(accountId),
      contractId: String(contractId),
      executeDtUtc: new Date(t).toISOString(),
      price,
      quantity: qty,
      symbolName: o?.symbolName ?? null,
      commissions: null,
    })
  }

  const seen = new Map<string, VolFill>()
  for (const f of out) if (!seen.has(f.fillId)) seen.set(f.fillId, f)
  const deduped = Array.from(seen.values())
  deduped.sort((a, b) => Date.parse(a.executeDtUtc) - Date.parse(b.executeDtUtc))
  return { fills: deduped, complete: true }
}

export async function getAccountFillsInWindow(
  accountId: string,
  utcStartDt: string,
  utcEndDt: string,
  opts?: { maxPages?: number; deadlineAtMs?: number },
): Promise<{ fills: VolFill[]; complete: boolean; reason?: string }> {
  const maxPages = opts?.maxPages ?? 12
  const out: VolFill[] = []
  let token: string | undefined
  for (let page = 0; page < maxPages; page++) {
    if (opts?.deadlineAtMs != null && Date.now() >= opts.deadlineAtMs) {
      return { fills: out, complete: false, reason: 'deadline_reached' }
    }

    const res = await getBulkFillList(utcStartDt, utcEndDt, token, { retries: 0 })
    if (!res?.success) return { fills: out, complete: false, reason: `vendor_failed:${res?.message ?? 'unknown'}` }
    const dict = (res as any).data
    if (dict && typeof dict === 'object') {
      for (const key of Object.keys(dict)) {
        const arr = dict[key]
        if (!Array.isArray(arr)) continue
        for (const raw of arr) {
          const f = normaliseFill(raw)

          if (!f) return { fills: out, complete: false, reason: 'unreadable_fill_row' }
          if (f.accountId === String(accountId)) out.push(f)
        }
      }
    }
    token = (res as any).nextPageToken || undefined
    if (!token) {
      out.sort((a, b) => Date.parse(a.executeDtUtc) - Date.parse(b.executeDtUtc))
      return { fills: out, complete: true }
    }
  }
  return { fills: out, complete: false, reason: 'page_cap_reached' }
}

export async function getBulkTransactionList(utcStartDt: string, utcEndDt?: string, nextPageToken?: string) {
  let endpoint = `/Bulk/TransactionList?utcStartDt=${encodeURIComponent(utcStartDt)}`
  if (utcEndDt) endpoint += `&utcEndDt=${encodeURIComponent(utcEndDt)}`
  if (nextPageToken) endpoint += `&nextPageToken=${encodeURIComponent(nextPageToken)}`
  return request<any>(endpoint)
}

export async function getBulkDailySnapshots(utcStartDt: string, nextPageToken?: string) {
  let endpoint = `/Bulk/DailySnapshots?utcStartDt=${encodeURIComponent(utcStartDt)}`
  if (nextPageToken) endpoint += `&nextPageToken=${encodeURIComponent(nextPageToken)}`
  return request<any>(endpoint)
}

export async function getBulkSessionLogs(utcStartDt?: string, utcEndDt?: string, platform?: number, nextPageToken?: string) {
  const params: string[] = []
  if (utcStartDt) params.push(`utcStartDt=${encodeURIComponent(utcStartDt)}`)
  if (utcEndDt) params.push(`utcEndDt=${encodeURIComponent(utcEndDt)}`)
  if (platform !== undefined) params.push(`platform=${platform}`)
  if (nextPageToken) params.push(`nextPageToken=${encodeURIComponent(nextPageToken)}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  return request<any>(`/Bulk/SessionLogs${qs}`)
}

export async function getCurrencyRates() {
  return request<any[]>('/CurrencyRates')
}

export async function updateCurrencyRates(rates: Array<{ currency: string; rate: number }>) {
  return request('/CurrencyRates', 'POST', rates)
}

export async function getEconomicNews() {
  return request<any[]>('/EconomicNews')
}

export async function configureEconomicNewsInhibit(config: any) {
  return request('/EconomicNews', 'POST', config)
}

export async function exportTradeListCsv(startDt: string, endDt?: string, rawPositions?: boolean) {
  let endpoint = `/Export/TradeListCsv?startDt=${encodeURIComponent(startDt)}`
  if (endDt) endpoint += `&endDt=${encodeURIComponent(endDt)}`
  if (rawPositions) endpoint += '&rawPositions=true'

  if (!API_KEY) return { success: false, message: 'VOLUMETRICA_API_KEY is not configured' }
  const url = `${API_HOST}/api/v2/propsite${endpoint}`
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (API_KEY) headers['x-api-key'] = API_KEY

  const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(30000), cache: 'no-store' })
  if (!res.ok) {
    return { success: false, message: `CSV export failed: HTTP ${res.status}` }
  }
  const csvText = await res.text()
  return { success: true, data: csvText }
}

export async function getSymbolList() {
  return request<any[]>('/Symbol/List')
}

export async function getSymbolContractName(contractId: number) {
  return request<any>(`/Symbol/ContractName?contractId=${contractId}`)
}

export async function getSymbolName(contractId: number) {
  return request<any>(`/Symbol/SymbolName?contractId=${contractId}`)
}

let symbolMapCache: { map: Map<number, string>; fetchedAt: number } | null = null

export async function getSymbolMap(): Promise<Map<number, string>> {
  if (symbolMapCache && Date.now() - symbolMapCache.fetchedAt < 3600_000) {
    return symbolMapCache.map
  }
  const result = await getSymbolList()
  const map = new Map<number, string>()
  if (result.success && Array.isArray(result.data)) {
    for (const sym of result.data) {
      const id = sym.symbolId ?? sym.id ?? sym.contractId ?? sym.SymbolId ?? sym.Id ?? sym.ContractId
      const name = sym.name ?? sym.symbol ?? sym.description ?? sym.contractName ??
        sym.Name ?? sym.Symbol ?? sym.Description ?? sym.ContractName
      if (id != null && name) {
        map.set(Number(id), String(name))
      }
    }
    console.log(`[Volumetrica] Symbol map loaded: ${map.size} symbols`, Object.fromEntries(map))
  } else {
    console.warn(`[Volumetrica] Failed to load symbol list: ${result.message}`)
  }
  symbolMapCache = { map, fetchedAt: Date.now() }
  return map
}

export function resolveSymbolName(raw: any, symbolMap: Map<number, string>): string | null {
  if (raw == null) return null
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number') return symbolMap.get(raw) ?? String(raw)
  if (typeof raw === 'object') {

    const name = raw.name ?? raw.Name ?? raw.description ?? raw.Description ??
      raw.contractName ?? raw.ContractName ?? raw.symbol ?? raw.Symbol
    if (name && typeof name === 'string') return name

    const id = raw.symbolId ?? raw.SymbolId ?? raw.contractId ?? raw.ContractId ?? raw.id ?? raw.Id
    if (id != null) {
      const resolved = symbolMap.get(Number(id))
      if (resolved) return resolved
      return String(id)
    }
    return null
  }
  return String(raw)
}

export function extractTradePnl(trade: any): number | null {
  const v =

    trade.netPl ?? trade.NetPl ?? trade.netPL ?? trade.NetPL
    ?? trade.convertedNetPl ?? trade.ConvertedNetPl
    ?? trade.grossPl ?? trade.GrossPl ?? trade.grossPL ?? trade.GrossPL
    ?? trade.convertedGrossPl ?? trade.ConvertedGrossPl
    ?? trade.tradePl ?? trade.TradePl ?? trade.tradePL ?? trade.TradePL
    ?? trade.convertedTradePl ?? trade.ConvertedTradePl

    ?? trade.pnl ?? trade.Pnl ?? trade.PnL
    ?? trade.realizedPnl ?? trade.RealizedPnl ?? trade.realizedPnL ?? trade.RealizedPnL
    ?? trade.pl ?? trade.PL ?? trade.Pl
    ?? trade.profit ?? trade.Profit
    ?? trade.closedPnl ?? trade.ClosedPnl ?? trade.closedPnL ?? trade.ClosedPnL
    ?? trade.grossPnl ?? trade.GrossPnl ?? trade.grossPnL ?? trade.GrossPnL
    ?? trade.netPnl ?? trade.NetPnl ?? trade.netPnL ?? trade.NetPnL
    ?? trade.profitLoss ?? trade.ProfitLoss
    ?? trade.totalPnl ?? trade.TotalPnl
    ?? trade.amount ?? trade.Amount
    ?? trade.closedProfit ?? trade.ClosedProfit
    ?? trade.tradePnl ?? trade.TradePnl
    ?? null
  return v != null ? Number(v) : null
}

export function countTradingAndWinningDays(
  snapshots: any[] | null | undefined,
  minWinningPnl: number,
  cycleStartDt?: string,
): { tradingDays: number; winningDays: number } {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return { tradingDays: 0, winningDays: 0 }
  }

  const INTRADAY_TRADE_FIELDS = [
    'intradayNumberOfTrades', 'IntradayNumberOfTrades',
    'numberOfTrades', 'NumberOfTrades',
    'tradeCount', 'TradeCount',
    'tradesCount', 'TradesCount',
    'numTrades', 'NumTrades',
  ] as const
  function intradayTradeCount(s: any): number | null {
    for (const f of INTRADAY_TRADE_FIELDS) {
      if (s?.[f] != null) return Number(s[f]) || 0
    }
    return null
  }
  const fieldPresent = snapshots.some(s => intradayTradeCount(s) != null)

  const cycleStartDay = cycleStartDt ? cycleStartDt.slice(0, 10) : null

  let tradingDays = 0
  let winningDays = 0
  for (const s of snapshots) {
    if (cycleStartDay) {
      const sessionDate: string | null =
        (typeof s?.utcDate === 'string' ? s.utcDate.slice(0, 10) : null)
        ?? (typeof s?.UtcDate === 'string' ? s.UtcDate.slice(0, 10) : null)
        ?? (typeof s?.sessionDate === 'string' ? s.sessionDate.slice(0, 10) : null)
        ?? (typeof s?.SessionDate === 'string' ? s.SessionDate.slice(0, 10) : null)
        ?? null
      if (sessionDate && sessionDate < cycleStartDay) continue
    }
    const dailyPnl = Number(
      s?.dailyPL ?? s?.DailyPL ?? s?.dailyNetPL ?? s?.DailyNetPL
      ?? s?.netPnl ?? s?.NetPnl ?? s?.pnl ?? s?.Pnl
      ?? s?.realizedPnl ?? s?.RealizedPnl ?? 0,
    )
    if (fieldPresent) {
      const trades = intradayTradeCount(s)

      if ((trades == null || trades <= 0) && Math.abs(dailyPnl) < 0.005) continue
    }
    tradingDays++

    if (Math.round(dailyPnl * 100) >= Math.round(minWinningPnl * 100)) winningDays++
  }
  return { tradingDays, winningDays }
}

export function countWinningDaysFromTrades(
  trades: any[] | null | undefined,
  minWinningPnl: number,
  cycleStartDt?: string,
  cycleStartIso?: string,

  cycleEndIso?: string,
): { tradingDays: number; winningDays: number; dailyTotals: Record<string, number> } {
  if (!Array.isArray(trades) || trades.length === 0) {
    return { tradingDays: 0, winningDays: 0, dailyTotals: {} }
  }

  const cycleStartDay = cycleStartDt ? cycleStartDt.slice(0, 10) : null
  const cycleStartEpoch = cycleStartIso
    ? (epochOf(cycleStartIso) ?? null)
    : null
  const cycleEndEpoch = cycleEndIso ? (epochOf(cycleEndIso) ?? null) : null
  const dailyTotals: Record<string, number> = {}
  for (const t of trades) {
    const closedAt: any =
      t?.closedAt ?? t?.ClosedAt
      ?? t?.exitDate ?? t?.ExitDate
      ?? t?.closed_at
      ?? t?.exitTime ?? t?.ExitTime
      ?? null
    if (closedAt == null) continue
    const ep = epochOf(closedAt)
    if (ep == null) continue

    if (cycleStartEpoch != null) {
      if (ep < cycleStartEpoch) continue
    } else if (cycleStartDay) {
      const { sessionDate } = sessionDateOf(ep)
      if (sessionDate < cycleStartDay) continue
    }

    if (cycleEndEpoch != null && ep > cycleEndEpoch) continue
    const { sessionDate } = sessionDateOf(ep)
    const pnl = Number(
      t?.netPnl ?? t?.NetPnl ?? t?.netPnL ?? t?.NetPnL
      ?? t?.net_pnl
      ?? t?.pnl ?? t?.Pnl
      ?? t?.realizedPnl ?? t?.RealizedPnl
      ?? 0,
    )
    if (!Number.isFinite(pnl)) continue
    dailyTotals[sessionDate] = (dailyTotals[sessionDate] || 0) + pnl
  }
  let tradingDays = 0
  let winningDays = 0
  const minCents = Math.round(minWinningPnl * 100)
  for (const day of Object.keys(dailyTotals)) {
    tradingDays++
    if (Math.round(dailyTotals[day] * 100) >= minCents) winningDays++
  }
  return { tradingDays, winningDays, dailyTotals }
}

function int64ToIso(t: any): string | null {
  if (t == null) return null
  const n = Number(t)
  if (!Number.isFinite(n) || n <= 0) return null
  const ms = n < 1e12 ? n * 1000 : n
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export type NormalizedTradeTimestampPrecision = 'exact' | 'session_date' | 'missing'
export type NormalizedTradeTimestampSource =
  | 'provider_epoch'
  | 'provider_timestamp'
  | 'provider_session_date'
  | 'missing'

export interface NormalizedVolumetricaTradeRow {
  tradeId: string | number | null

  providerPositionId?: string | null
  symbol: string | null
  side: 'BUY' | 'SELL' | null
  quantity: number | null
  entryPrice: number | null
  exitPrice: number | null
  grossPnl: number | null
  netPnl: number | null
  commission: number | null
  pnl: number | null
  openedAt: string | null
  closedAt: string | null
  openedAtPrecision: NormalizedTradeTimestampPrecision
  closedAtPrecision: NormalizedTradeTimestampPrecision
  openedAtSource: NormalizedTradeTimestampSource
  closedAtSource: NormalizedTradeTimestampSource
  durationSeconds: number | null
  maxAdverseExcursion: number | null
  maxFavorableExcursion: number | null
  currency: string | null
  isCloseTrade: boolean | null
  overnight: boolean | null
  overweekend: boolean | null
}

function finiteTradeNumber(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function canonicalTradeSide(value: unknown): 'BUY' | 'SELL' | null {
  const normalized = String(value ?? '').trim().toUpperCase()
  if (normalized === 'BUY' || normalized === 'B' || normalized === 'LONG') return 'BUY'
  if (normalized === 'SELL' || normalized === 'S' || normalized === 'SHORT') return 'SELL'
  return null
}

function parseExactTimestamp(value: unknown): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null
  if (typeof value === 'number') return int64ToIso(value)
  const raw = String(value).trim()

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const epoch = Date.parse(raw)
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null
}

function normalizeProviderTradeTimestamp(input: {
  epoch: unknown
  exactCandidates: unknown[]
  sessionDate: unknown
}): {
  value: string | null
  precision: NormalizedTradeTimestampPrecision
  source: NormalizedTradeTimestampSource
} {
  const epochValue = int64ToIso(input.epoch)
  if (epochValue) {
    return { value: epochValue, precision: 'exact', source: 'provider_epoch' }
  }
  for (const candidate of input.exactCandidates) {
    const value = parseExactTimestamp(candidate)
    if (value) return { value, precision: 'exact', source: 'provider_timestamp' }
  }
  const sessionEpoch = Date.parse(String(input.sessionDate ?? ''))
  if (Number.isFinite(sessionEpoch)) {
    return {
      value: new Date(sessionEpoch).toISOString(),
      precision: 'session_date',
      source: 'provider_session_date',
    }
  }
  return { value: null, precision: 'missing', source: 'missing' }
}

export function normalizeTradeRow(
  trade: any,
  symbolMap: Map<number, string>,
): NormalizedVolumetricaTradeRow {
  const rawTradeId = trade.tradeId ?? trade.TradeId ?? trade.id ?? trade.Id ?? null
  const tradeId = typeof rawTradeId === 'string'
    ? (rawTradeId.trim() || null)
    : rawTradeId
  const rawProviderPositionId =
    trade.providerPositionId ?? trade.ProviderPositionId ?? null
  const providerPositionId = typeof rawProviderPositionId === 'string'
    ? rawProviderPositionId.trim() || null
    : null

  const rawSymbol = trade.symbolName ?? trade.SymbolName
    ?? trade.symbol ?? trade.Symbol
    ?? trade.contract ?? trade.Contract
    ?? trade.instrument ?? trade.Instrument
    ?? null
  const symbol = resolveSymbolName(rawSymbol, symbolMap)

  const rawQty = trade.quantity ?? trade.Quantity ?? trade.contracts ?? trade.size ?? null
  const qtyNum = finiteTradeNumber(rawQty)
  const explicitSide = trade.side ?? trade.Side ?? trade.direction ?? null
  const side = explicitSide != null
    ? canonicalTradeSide(explicitSide)
    : qtyNum != null && qtyNum > 0
      ? 'BUY'
      : qtyNum != null && qtyNum < 0
        ? 'SELL'
        : null
  const quantity = qtyNum != null && qtyNum !== 0 ? Math.abs(qtyNum) : null

  const grossPl = trade.grossPl ?? trade.GrossPl ?? trade.grossPL ?? trade.GrossPL
    ?? trade.convertedGrossPl ?? trade.ConvertedGrossPl ?? null
  const netPl = trade.netPl ?? trade.NetPl ?? trade.netPL ?? trade.NetPL
    ?? trade.convertedNetPl ?? trade.ConvertedNetPl
    ?? trade.netPnl ?? trade.NetPnl ?? null
  const grossPnl = finiteTradeNumber(grossPl)
  const netPnl = finiteTradeNumber(netPl)

  const commission = (grossPnl != null && netPnl != null)
    ? Math.round((grossPnl - netPnl) * 100) / 100
    : finiteTradeNumber(trade.commission ?? trade.fees ?? trade.Commission ?? null)

  const pnl = netPnl ?? grossPnl ?? finiteTradeNumber(extractTradePnl(trade))

  const entryEpoch = (() => {
    const v = trade.entryDate ?? trade.EntryDate
    const parsed = finiteTradeNumber(v)
    return parsed != null && parsed > 0 ? parsed : null
  })()
  const exitEpoch = (() => {
    const v = trade.exitDate ?? trade.ExitDate
    const parsed = finiteTradeNumber(v)
    return parsed != null && parsed > 0 ? parsed : null
  })()

  const openedTimestamp = normalizeProviderTradeTimestamp({
    epoch: entryEpoch,
    exactCandidates: [
      trade.openedAt, trade.openTime, trade.OpenTime, trade.entryTime, trade.EntryTime,
    ],
    sessionDate: trade.entrySessionDate ?? trade.EntrySessionDate,
  })
  const closedTimestamp = normalizeProviderTradeTimestamp({
    epoch: exitEpoch,
    exactCandidates: [
      trade.closedAt, trade.closeTime, trade.CloseTime, trade.exitTime, trade.ExitTime,
      trade.timestamp,
    ],
    sessionDate: trade.exitSessionDate ?? trade.ExitSessionDate,
  })
  const openedAt = openedTimestamp.value
  const closedAt = closedTimestamp.value

  let durationSeconds: number | null = null
  if (entryEpoch != null && exitEpoch != null && exitEpoch > entryEpoch) {
    const ms = entryEpoch < 1e12 ? (exitEpoch - entryEpoch) * 1000 : (exitEpoch - entryEpoch)
    durationSeconds = Math.round(ms / 1000)
  } else if (typeof trade.durationSeconds === 'number') {
    durationSeconds = trade.durationSeconds
  } else if (typeof trade.duration === 'number') {
    durationSeconds = trade.duration
  }

  const maxAdverseExcursion = trade.maxDrawdown ?? trade.MaxDrawdown ?? null
  const maxFavorableExcursion = trade.maxRunup ?? trade.MaxRunup ?? null

  return {
    tradeId,
    ...(providerPositionId ? { providerPositionId } : {}),
    symbol,
    side,
    quantity,
    entryPrice: finiteTradeNumber(trade.entryPrice ?? trade.EntryPrice ?? trade.openPrice ?? trade.avgEntryPrice ?? null),
    exitPrice: finiteTradeNumber(trade.exitPrice ?? trade.ExitPrice ?? trade.closePrice ?? trade.avgExitPrice ?? null),
    grossPnl,
    netPnl,
    commission,
    pnl,
    openedAt,
    closedAt,
    openedAtPrecision: openedTimestamp.precision,
    closedAtPrecision: closedTimestamp.precision,
    openedAtSource: openedTimestamp.source,
    closedAtSource: closedTimestamp.source,
    durationSeconds,
    maxAdverseExcursion: finiteTradeNumber(maxAdverseExcursion),
    maxFavorableExcursion: finiteTradeNumber(maxFavorableExcursion),
    currency: trade.currency ?? trade.Currency ?? null,
    isCloseTrade: trade.isCloseTrade ?? trade.IsCloseTrade ?? null,
    overnight: trade.overnight ?? trade.Overnight ?? null,
    overweekend: trade.overweekend ?? trade.Overweekend ?? null,
  }
}

export async function getUserList(options?: {
  userType?: number; organizationStatus?: number; subscriptionStatus?: number;
  platform?: number; filter?: string; skip?: number; take?: number;
}) {
  const params: string[] = []
  if (options?.userType !== undefined) params.push(`userType=${options.userType}`)
  if (options?.organizationStatus !== undefined) params.push(`organizationStatus=${options.organizationStatus}`)
  if (options?.subscriptionStatus !== undefined) params.push(`subscriptionStatus=${options.subscriptionStatus}`)
  if (options?.platform !== undefined) params.push(`platform=${options.platform}`)
  if (options?.filter) params.push(`filter=${encodeURIComponent(options.filter)}`)
  if (options?.skip !== undefined) params.push(`skip=${options.skip}`)
  if (options?.take !== undefined) params.push(`take=${options.take}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  return request<any[]>(`/User/List${qs}`)
}

export async function createSubscription(params: {
  userId: string; platform?: number; dataFeedProducts?: number[];
}) {
  return request('/Subscription', 'POST', params)
}

export async function updateSubscription(params: {
  subscriptionId: string; platform?: number; dataFeedProducts?: number[];
}) {

  const { subscriptionId, ...body } = params
  return request(`/Subscription?subscriptionId=${encodeURIComponent(subscriptionId)}`, 'PUT', body)
}

export async function deleteSubscription(subscriptionId: string) {
  return request(`/Subscription?subscriptionId=${encodeURIComponent(subscriptionId)}`, 'DELETE')
}

export async function authTradingWss(userId: string) {
  return request<{ token: string }>('/User/AuthTradingWss', 'POST', { userId })
}

export async function generateTradingToken(userId: string) {
  return request<{ token: string }>('/User/GenerateTradingToken', 'POST', { userId })
}

export async function getUserIFrame(userId: string) {
  return request<{ url: string }>('/User/IFrame', 'POST', { userId })
}

export async function getUserIFrameEconomicCalendar(userId: string) {
  return request<{ url: string }>('/User/IFrameEconomicCalendar', 'POST', { userId })
}

export async function getUserIFramePortfolio(userId: string) {
  return request<{ url: string }>('/User/IFramePortfolio', 'POST', { userId })
}

export async function getUserIFrameUserGoal(userId: string) {
  return request<{ url: string }>('/User/IFrameUserGoal', 'POST', { userId })
}

export async function inviteUser(params: { email: string; firstName?: string; lastName?: string }) {
  return request('/User/Invite', 'POST', params)
}

export async function getVolumetricaWebAppUrl(userId: string) {
  return request<{ url: string }>('/User/VolumetricaWebApp', 'POST', { userId })
}

export async function getWebhookModel() {
  return request<any>('/Webhook/GetModel')
}

export async function getWebhookBulkModel() {
  return request<any>('/Webhook/GetBulkModel')
}
