import { randomBytes } from 'crypto'
import { FEED_SHUTDOWN_MESSAGE, isFeedActivationBlocked } from './feed-shutdown'
import { getAccountRules, streetAccountUsesEodDrawdown, type AccountStyle } from './accountRules'
import {
  withWealthchartsAccountMutationLease,
  withWealthchartsUserSeatMutationLease,
} from './wealthcharts-account-mutation-lease'

const SANDBOX_API_BASE = 'https://test-datawarehouseapis.wealthcharts.com'
const API_BASE = (process.env.WEALTHCHARTS_API_BASE || SANDBOX_API_BASE).replace(/\/+$/, '')
const API_KEY = process.env.WEALTHCHARTS_API_KEY || ''
const BASE_FROM_ENV = !!process.env.WEALTHCHARTS_API_BASE

const WC_REQUEST_TIMEOUT_MS = 10_000

if (process.env.NODE_ENV === 'production') {
  const missing: string[] = []
  if (!process.env.WEALTHCHARTS_API_BASE) missing.push('WEALTHCHARTS_API_BASE')
  if (!process.env.WEALTHCHARTS_API_KEY) missing.push('WEALTHCHARTS_API_KEY')
  if (missing.length > 0) {
    console.warn(`[WealthCharts] WARNING: missing env vars: ${missing.join(', ')}. Calls will fail loudly until set.`)
  }
}

export class WealthChartsError extends Error {
  constructor(
    message: string,
    public status: number,
    public step: string,
    public body?: any,
  ) {
    super(message)
    this.name = 'WealthChartsError'
  }
}

export interface WcResult<T = any> {
  success: boolean
  status: number
  data?: T
  message?: string
}

async function wcRequest<T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: any,
  step = path,
): Promise<WcResult<T>> {
  if (isFeedActivationBlocked('wealthcharts', method, path, body)) {
    return { success: false, status: 409, message: FEED_SHUTDOWN_MESSAGE }
  }

  if (!API_KEY) {
    throw new WealthChartsError('WEALTHCHARTS_API_KEY is not set', 0, step)
  }
  if (process.env.NODE_ENV === 'production' && !BASE_FROM_ENV) {
    throw new WealthChartsError('WEALTHCHARTS_API_BASE is not set in production — refusing to call the sandbox base', 0, step)
  }
  const url = `${API_BASE}${path}`
  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers: {
        'key': API_KEY,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,

      cache: 'no-store',

      signal: AbortSignal.timeout(WC_REQUEST_TIMEOUT_MS),
    })
  } catch (err: any) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    throw new WealthChartsError(
      `${timedOut ? `WealthCharts ${method} ${path} timed out after ${WC_REQUEST_TIMEOUT_MS}ms` : `Network error calling WealthCharts ${method} ${path}: ${err?.message ?? err}`}`,
      0,
      step,
    )
  }

  let parsed: any = null
  const text = await res.text().catch(() => '')
  if (text) {
    try { parsed = JSON.parse(text) } catch { parsed = { message: text } }
  }

  if (!res.ok) {

    const msg =
      parsed?.message ||
      parsed?.response ||
      (typeof parsed?.error === 'string' ? parsed.error : `HTTP ${res.status}`)
    return { success: false, status: res.status, message: String(msg), data: parsed }
  }
  return { success: true, status: res.status, data: parsed as T, message: parsed?.message }
}

export function wcUserIdForLocalUser(localUserId: string): string {
  return `pf-${localUserId}`.slice(0, 64)
}

export function newWcAccountId(accountType: 'evaluation' | 'funded' = 'evaluation', suffix?: string): string {
  const tag = accountType === 'funded' ? 'FUNDED' : 'EVAL'
  const body = (suffix && suffix.trim()) ? suffix.trim() : randomBytes(8).toString('hex')
  return `PILOT-${tag}-${body}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80)
}

const SIZE_LIST = [25000, 50000, 100000, 150000] as const
function numericToSize(size: number): 25000 | 50000 | 100000 | 150000 {
  if (SIZE_LIST.includes(size as any)) return size as any

  return 50000
}

export const WC_PRODUCT_CODES = [
  'M6J','M6E','M6A','MET','MYM','MNQ','MES','MCL','M2K','10Y','MGC','QG','ZT','ZF','QI','ZN','QO','UB','ZB','QM',
  'CL','RB','HO','NG','YM','EMD','RTY','NKD','NQ','ES','HG','PA','PL','SI','GC','6A','6S','6N','6J','6E','6C','6B',
  'MBT','LE','HE','GF','ZC','ZL','ZM','ZS','ZW',
] as const

export const WC_USER_EXCHANGES = ['CBOT', 'CME', 'COMEX', 'NYMEX'] as const

export interface WcAccountRiskFields {
  accountStatus: 'enabled' | 'disabled'
  eodTrailingStatus: 'enabled' | 'disabled'
  endOfDayTrailingValue?: number
  targetBalance: number
  autoLiquidateValue: number
  initialBalance: number
  buyLimit: number
  sellLimit: number
  totalLimit: number
  dailyLossLimitState: 'enabled' | 'disabled'
  dailyLossLimit?: number
}

const NEVER_LOCK_TARGET = 9999999999.99

const WC_MICRO_CODES: ReadonlySet<string> = new Set([
  'M6J', 'M6E', 'M6A', 'MET', 'MYM', 'MNQ', 'MES', 'MCL', 'M2K', 'MGC', 'MBT', '10Y',
])

export function isWcMicro(productCode: string): boolean {
  return WC_MICRO_CODES.has(productCode)
}

export function wcContractCaps(
  size: number,
  style: AccountStyle,
  accountType: 'evaluation' | 'funded',
): { mini: number; micro: number } {
  const rule = getAccountRules(numericToSize(size), style)
  const mini = accountType === 'funded' ? rule.fundedContracts : rule.evalContracts
  return { mini, micro: mini * 10 }
}

export function wcAccountUsesEodDrawdown(
  style: AccountStyle,
  opts?: { billingStyle?: string | null; createdAt?: string | Date | null },
): boolean {
  return streetAccountUsesEodDrawdown(style, opts)
}

export function wcAccountRiskFields(
  size: number,
  style: AccountStyle,
  accountType: 'evaluation' | 'funded',

  opts?: { billingStyle?: string | null; createdAt?: string | Date | null },
): WcAccountRiskFields {
  const sized = numericToSize(size)
  const rule = getAccountRules(sized, style)
  const { micro } = wcContractCaps(sized, style, accountType)
  const isFunded = accountType === 'funded'

  const useEod = streetAccountUsesEodDrawdown(style, opts)
  const fields: WcAccountRiskFields = {
    accountStatus: 'enabled',
    eodTrailingStatus: useEod ? 'enabled' : 'disabled',

    targetBalance: isFunded ? NEVER_LOCK_TARGET : sized + rule.profitTarget,
    autoLiquidateValue: rule.maxDrawdown,
    initialBalance: sized,
    buyLimit: micro,
    sellLimit: micro,
    totalLimit: micro,
    dailyLossLimitState: rule.dailyLossLimit != null ? 'enabled' : 'disabled',
  }

  if (useEod) fields.endOfDayTrailingValue = sized - rule.maxDrawdown
  if (rule.dailyLossLimit != null) fields.dailyLossLimit = rule.dailyLossLimit
  return fields
}

export interface WcCreateUserInput {
  vendorUserId: string
  firstName: string
  lastName: string
  email: string
  address1: string
  city: string
  country: string
  zipcode: string
  state?: string
  cellphone?: string
  userStatus?: 'enabled' | 'disabled'
}

export function createWcUser(input: WcCreateUserInput): Promise<WcResult> {
  return wcRequest('POST', '/v2/vendors/users', {
    vendorUserId: input.vendorUserId,
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email,
    address1: input.address1,
    city: input.city,
    country: input.country,
    zipcode: input.zipcode,
    ...(input.state ? { state: input.state } : {}),
    ...(input.cellphone ? { cellphone: input.cellphone } : {}),
    userStatus: input.userStatus || 'enabled',
  }, 'wc_user')
}

export function setWcUserStatusWithLeaseHeld(
  vendorUserId: string,
  status: 'enabled' | 'disabled',
): Promise<WcResult> {
  return wcRequest('PUT', '/v2/vendors/users', { vendorUserId, userStatus: status }, 'wc_user_status')
}

export function setWcUserStatus(
  vendorUserId: string,
  status: 'enabled' | 'disabled',
): Promise<WcResult> {
  return withWealthchartsUserSeatMutationLease(
    vendorUserId,
    () => setWcUserStatusWithLeaseHeld(vendorUserId, status),
  )
}

export function isWcUserStatusAlreadyAtRequestedState(
  _result: WcResult,
  _requested: 'enabled' | 'disabled',
): boolean {
  return false
}

export interface WcCreateAccountInput extends WcAccountRiskFields {
  vendorAccountId: string
  vendorUserId: string
}

export function createWcAccountWithLeaseHeld(input: WcCreateAccountInput): Promise<WcResult> {
  const { vendorAccountId, vendorUserId, ...risk } = input
  return wcRequest('POST', '/v2/vendors/accounts', {
    vendorAccountId,
    vendorUserId,
    ...risk,
  }, 'wc_account')
}

export function createWcAccount(input: WcCreateAccountInput): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    input.vendorAccountId,
    () => createWcAccountWithLeaseHeld(input),
  )
}

export function setWcUserPermissions(
  vendorUserId: string,
  exchanges: readonly string[] = WC_USER_EXCHANGES,
): Promise<WcResult> {
  return wcRequest('PUT', '/v2/vendors/users/permissions', {
    vendorUserId,
    items: exchanges.map((productExchange) => ({
      productExchange,
      productExchangeStatus: 'enabled',
      productExchangeDepth: 'enabled',
    })),
  }, 'wc_permissions')
}

export function setWcAccountProductRiskWithLeaseHeld(
  vendorAccountId: string,
  miniCap: number,
  productCodes: readonly string[] = WC_PRODUCT_CODES,
): Promise<WcResult> {
  return wcRequest('PUT', '/v2/vendors/accounts/product-risk', {
    vendorAccountId,
    items: productCodes.map((productCode) => {
      const cap = isWcMicro(productCode) ? miniCap * 10 : miniCap
      return { productCode, productExchange: 'CME', buyLimit: cap, sellLimit: cap }
    }),
  }, 'wc_product_risk')
}

export function setWcAccountProductRisk(
  vendorAccountId: string,
  miniCap: number,
  productCodes: readonly string[] = WC_PRODUCT_CODES,
): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => setWcAccountProductRiskWithLeaseHeld(
      vendorAccountId,
      miniCap,
      productCodes,
    ),
  )
}

export function wcEquityRunWithLeaseHeld(vendorAccountId: string, command: 'set' | 'credit' | 'debit', value: number): Promise<WcResult> {
  return wcRequest('POST', '/v2/vendors/equity-run', { vendorAccountId, command, value }, 'wc_equity_run')
}

export function wcEquityRun(vendorAccountId: string, command: 'set' | 'credit' | 'debit', value: number): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => wcEquityRunWithLeaseHeld(vendorAccountId, command, value),
  )
}

export function wcEquityRunSet(vendorAccountId: string, value: number): Promise<WcResult> {
  return wcEquityRun(vendorAccountId, 'set', value)
}

export function wcEquityRunSetWithLeaseHeld(vendorAccountId: string, value: number): Promise<WcResult> {
  return wcEquityRunWithLeaseHeld(vendorAccountId, 'set', value)
}

export function getWcAccount(vendorAccountId: string): Promise<WcResult<{ account_id: string; current_balance: number | null; status: string }>> {
  return wcRequest('GET', `/v2/vendors/accounts/${encodeURIComponent(vendorAccountId)}`, undefined, 'wc_get_account')
}

export type WcAccountChanges = Partial<WcAccountRiskFields> & {
  accountStatus?: 'enabled' | 'disabled' | 'admin only' | 'done for the day'
}

const WC_READ_TOKENS_PARKED: ReadonlySet<string> = new Set([
  'inactive',
  'disabled',
  'adminonly',
])
const WC_READ_TOKENS_LIVE: ReadonlySet<string> = new Set([
  'active',
  'enabled',
  'donefortheday',
])

export function classifyWcReadToken(
  token: string | null | undefined,
): 'parked' | 'live' | 'unknown' {
  const normalized = String(token ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!normalized) return 'unknown'
  if (WC_READ_TOKENS_PARKED.has(normalized)) return 'parked'
  if (WC_READ_TOKENS_LIVE.has(normalized)) return 'live'
  return 'unknown'
}

export function wcAccountIdentity(
  result: WcResult<{ account_id: string; current_balance: number | null; status: string }>,
  vendorAccountId: string,
): { matched: boolean; token: string | null; balance: number | null } {
  const matched = result.success
    && String(result.data?.account_id ?? '').trim() === vendorAccountId
  if (!matched) return { matched: false, token: null, balance: null }
  const rawBalance = result.data?.current_balance
  return {
    matched: true,
    token: String(result.data?.status ?? '').trim() || null,
    balance: typeof rawBalance === 'number' && Number.isFinite(rawBalance)
      ? rawBalance
      : null,
  }
}

export function recordWcReadVocabulary(
  site: string,
  vendorAccountId: string,
  intent: string,
  identity: { matched: boolean; token: string | null },
): void {
  console.log("Application diagnostic [lib/wealthcharts.ts:388]"
  )
}

export async function applyWcAccountChangesWithLeaseHeld(
  vendorAccountId: string,
  changes: WcAccountChanges,
  site: string,
): Promise<{ ok: true; readToken: string | null } | { ok: false; error: string }> {
  const before = await getWcAccount(vendorAccountId)
  const beforeId = wcAccountIdentity(before, vendorAccountId)
  if (!beforeId.matched) {
    return { ok: false, error: `WC state read ${before.status}: ${before.message}` }
  }

  const applied = await modifyWcAccountWithLeaseHeld(vendorAccountId, changes)
  if (!applied.success) {
    return { ok: false, error: `WC ${site} ${applied.status}: ${applied.message}` }
  }

  const after = await getWcAccount(vendorAccountId).catch(() => null)
  const afterId = after
    ? wcAccountIdentity(after, vendorAccountId)
    : { matched: false, token: null }
  recordWcReadVocabulary(
    site,
    vendorAccountId,
    String(changes.accountStatus ?? 'risk-only'),
    afterId,
  )
  return { ok: true, readToken: afterId.token }
}

export function modifyWcAccountWithLeaseHeld(
  vendorAccountId: string,
  changes: WcAccountChanges,
): Promise<WcResult> {
  return wcRequest('PUT', '/v2/vendors/accounts', { vendorAccountId, ...changes }, 'wc_modify_account')
}

export function modifyWcAccount(
  vendorAccountId: string,
  changes: WcAccountChanges,
): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => modifyWcAccountWithLeaseHeld(vendorAccountId, changes),
  )
}

export function deleteWcAccountWithLeaseHeld(vendorAccountId: string): Promise<WcResult> {
  return wcRequest('DELETE', `/v2/vendors/accounts/${encodeURIComponent(vendorAccountId)}`, undefined, 'wc_delete_account')
}

export function deleteWcAccount(vendorAccountId: string): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => deleteWcAccountWithLeaseHeld(vendorAccountId),
  )
}

export function liquidateWcAccountWithLeaseHeld(vendorAccountId: string): Promise<WcResult> {
  return wcRequest('PATCH', `/v2/vendors/accounts/${encodeURIComponent(vendorAccountId)}/liquidate`, undefined, 'wc_liquidate')
}

export function liquidateWcAccount(vendorAccountId: string): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => liquidateWcAccountWithLeaseHeld(vendorAccountId),
  )
}

export function setWcLiquidateOnlyWithLeaseHeld(vendorAccountId: string, enabled: boolean): Promise<WcResult> {
  return wcRequest('PATCH', `/v2/vendors/accounts/${encodeURIComponent(vendorAccountId)}/liquidate-only`, { liquidateOnlyStatus: enabled ? 'enabled' : 'disabled' }, 'wc_liquidate_only')
}

export function setWcLiquidateOnly(vendorAccountId: string, enabled: boolean): Promise<WcResult> {
  return withWealthchartsAccountMutationLease(
    vendorAccountId,
    () => setWcLiquidateOnlyWithLeaseHeld(vendorAccountId, enabled),
  )
}

export { API_BASE as WC_API_BASE }
