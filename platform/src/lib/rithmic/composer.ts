const OP_PRIORITY: Record<string, number> = {
  add_account: 1,
  add_user: 2,
  assign_account_to_user: 3,
  remove_account_from_user: 4,
  modify_account: 5,
  modify_user: 6,
  set_user_status: 7,
  equity_run: 8,
  set_rms_account: 9,
  set_rms_product: 10,
  reset_auto_liquidate_threshold_value: 11,
  load_fill: 12,
  set_fcm_multiple_liquidation_criteria: 13,
  set_user_exchange_entitlements: 14,
  set_peak_account_balance: 15,
  set_tbill_balance: 16,
  reset_password: 17,
  set_ib_auto_liquidate: 18,
  set_ib_auto_liquidate_product: 19,
  set_user_auto_liquidate: 20,
  set_user_auto_liquidate_product: 21,
  set_ib_multiple_liquidation_criteria: 22,
  set_liq_only: 23,
  set_ib_liq_only: 24,
  reset_auto_liquidate_eod_threshold_value: 25,
}

const ALPHANUMERIC = /^[A-Za-z0-9]+$/
const FILENAME_SAFE = /^[A-Za-z0-9.\-]+$/

export function isSafeAccountId(id: string): boolean {
  return ALPHANUMERIC.test(id)
}

export function isSafeUserId(id: string): boolean {
  return ALPHANUMERIC.test(id)
}

export function isSafeFilename(name: string): boolean {

  return FILENAME_SAFE.test(name) && name.length <= 200
}

export type RithmicOpType =
  | 'add_user'
  | 'add_account'
  | 'assign_account_to_user'
  | 'modify_account'
  | 'modify_user'
  | 'equity_run'
  | 'set_rms_account'
  | 'set_rms_product'
  | 'set_peak_account_balance'
  | 'reset_auto_liquidate_threshold_value'
  | 'reset_auto_liquidate_eod_threshold_value'
  | 'set_ib_auto_liquidate'
  | 'set_ib_multiple_liquidation_criteria'
  | 'set_liq_only'
  | 'reset_password'
  | 'set_user_status'
  | 'set_user_exchange_entitlements'

export interface RithmicOp {
  op: RithmicOpType
  fields: (string | number | null | undefined)[]

  minCells?: number
}

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const s = String(value)
  if (s.includes(',') || s.includes('\n') || s.includes('"')) {
    throw new Error(`Field value contains forbidden char (, " or newline): ${JSON.stringify(s)}`)
  }
  return s
}

function rowToCsv(op: RithmicOp): string {
  const cells = [op.op as string, ...op.fields.map(csvEscape)]
  const floor = Math.max(1, op.minCells ?? 1)
  while (cells.length > floor && cells[cells.length - 1] === '') {
    cells.pop()
  }
  while (cells.length < floor) {
    cells.push('')
  }
  return cells.join(',')
}

export function composeBatch(ops: RithmicOp[]): { csv: string; rowCount: number } {
  if (ops.length === 0) {
    throw new Error('composeBatch: empty op list')
  }
  if (ops.length > 1000) {
    throw new Error(`composeBatch: ${ops.length} rows exceeds Rithmic 1000-row cap`)
  }

  const sorted = [...ops].sort((a, b) => {
    const pa = OP_PRIORITY[a.op] ?? 999
    const pb = OP_PRIORITY[b.op] ?? 999
    return pa - pb
  })

  const lines = sorted.map(rowToCsv)
  return { csv: lines.join('\n'), rowCount: lines.length }
}

export interface AddUserInput {
  ibId: string
  userId: string
  firstName: string
  lastName: string
  password: string
  email: string
  country: string
  city: string
  postalCode: string
  userType?: 'Trader' | 'IB Admin'
  state?: string
  cmeUserId?: string
  loginExpirationUtc?: string
  lifeSpan?: string
  goLiveTimeUtc?: string
  tradingStatus?: 'Enabled' | 'Disabled'

  address1?: string
  address2?: string

  mobilePhone?: string
}

export function addUser(input: AddUserInput): RithmicOp {
  if (!isSafeUserId(input.userId)) {
    throw new Error(`add_user: userId must be alphanumeric, got ${JSON.stringify(input.userId)}`)
  }
  const cmeUserId = input.cmeUserId ?? input.userId
  if (!isSafeUserId(cmeUserId)) {
    throw new Error(`add_user: cmeUserId must be alphanumeric, got ${JSON.stringify(cmeUserId)}`)
  }

  const f: (string | number | null | undefined)[] = new Array(88).fill('')

  f[0]  = input.userType ?? 'Trader'
  f[1]  = input.ibId
  f[2]  = input.userId
  f[3]  = input.firstName
  f[4]  = input.lastName
  f[5]  = input.password
  f[6]  = input.email
  f[7]  = 1
  f[8]  = input.loginExpirationUtc ?? ''
  f[9]  = input.lifeSpan ?? ''
  f[10] = input.tradingStatus ?? 'Enabled'
  f[12] = cmeUserId

  f[31] = input.address1 ?? ''
  f[32] = input.address2 ?? ''
  f[33] = input.city
  f[34] = input.country
  f[35] = input.state ?? ''
  f[36] = input.postalCode
  f[39] = input.mobilePhone ?? ''
  f[48] = 'Enabled'

  f[79] = parseInt(process.env.RITHMIC_MAX_SESSION_COUNT_ORDERS || '30', 10)

  f[80] = Math.min(2, parseInt(process.env.RITHMIC_MAX_SESSION_COUNT_MARKET_DATA || '1', 10))
  if (input.goLiveTimeUtc) f[82] = input.goLiveTimeUtc

  return { op: 'add_user', fields: f }
}

export interface AddAccountInput {
  ibId: string
  accountId: string
  accountName: string
  currency?: 'USD' | 'EUR' | 'JPY' | 'GBP'
  accountType?: 'Own Account (1)' | 'Proprietary Account (2)' | 'Control Account (3)' | 'Customer Account (4)'
  customerOrFirm?: 'Customer' | 'Firm'
  status?: 'Active' | 'Inactive' | 'Admin Only' | 'Done for Day'
  riskAlgorithm?: 'Max Loss' | 'Minimum Account Balance' | 'Maximum Net Open Value' | 'Maximum Available Margin' | 'Allow All' | 'Quantity Limits' | 'Pattern Day Trader' | 'Margin and Quantity Limits'
  rms?: 'Enabled' | 'Disabled'
  liquidatingOnly?: boolean
}

export function addAccount(input: AddAccountInput): RithmicOp {
  if (!isSafeAccountId(input.accountId)) {
    throw new Error(`add_account: accountId must be alphanumeric, got ${JSON.stringify(input.accountId)}`)
  }

  const f: (string | number | null | undefined)[] = new Array(343).fill('')

  f[0]  = input.ibId
  f[1]  = input.accountId
  f[2]  = input.accountName
  f[3]  = input.currency ?? 'USD'
  f[4]  = input.accountType ?? 'Customer Account (4)'
  f[5]  = input.customerOrFirm ?? 'Customer'
  f[6]  = input.status ?? 'Active'
  f[7]  = input.riskAlgorithm ?? 'Max Loss'
  f[8]  = input.rms ?? 'Enabled'
  f[9]  = ''

  if (input.liquidatingOnly) f[300] = 'Enabled'

  return { op: 'add_account', fields: f }
}

export interface AssignAccountInput {
  ibId: string
  userId: string
  accountId: string
  permission?: 'Read Only' | 'Read/Write'
}

export function assignAccountToUser(input: AssignAccountInput): RithmicOp {
  return {
    op: 'assign_account_to_user',
    fields: [
      input.ibId,
      input.userId,
      input.accountId,

      input.permission ?? 'Read/Write',
    ],
  }
}

export interface EquityRunInput {
  operation: 'credit' | 'debit' | 'set'
  ibId: string
  accountId: string
  amount: number
  fcmId?: string
  reservedCash?: number
}

export function equityRun(input: EquityRunInput): RithmicOp {
  return {
    op: 'equity_run',
    fields: [
      input.operation,
      input.fcmId ?? '',
      input.ibId,
      input.accountId,
      input.amount,
      input.reservedCash ?? '',
    ],
  }
}

export interface SetRmsAccountInput {
  ibId: string
  accountId: string
  buyLimit?: number
  sellLimit?: number
  lossLimit?: number
  maxOrderQuantity?: number
  minAccountBalance?: number
  useAccountLossLimit?: 'Enabled' | 'Disabled'
  useMinAccountBalance?: 'Enabled' | 'Disabled'
  useProductLossLimit?: 'Enabled' | 'Disabled'
  autoLiquidate?: 'Enabled' | 'Disabled'
  autoLiquidateCriteria?:
    | 'Minimum Account Balance'
    | 'Percentage of Cash on Hand Lost'
    | 'Loss Limit'
    | 'Trailing Minimum Account Balance'
    | 'Limited Trailing Minimum Account Balance'
    | 'Percentage of Margin Reserved Lost'
    | 'Multiple Simultaneous Criteria'
  autoLiquidateThreshold?: number
  autoLiquidateMaxMinAccountBalance?: number
  ignoreOpenPnLWhenTrailing?: 'Enabled' | 'Disabled'
  liquidateOnlyOnAutoLiquidate?: 'Enabled' | 'Disabled'
  fcmAutoLiquidateFlagLock?: 'Enabled' | 'Disabled'
  noTradingFromUtc?: string
  noTradingToUtc?: string
  autoLiquidateAtUtc?: string
  totalExposure?: number
}

export function setRmsAccount(input: SetRmsAccountInput): RithmicOp {
  const f: (string | number | null | undefined)[] = new Array(42).fill('')
  f[0]  = input.ibId
  f[1]  = input.accountId
  f[2]  = input.buyLimit ?? 0
  f[3]  = input.sellLimit ?? 0
  f[4]  = input.lossLimit ?? 0
  f[5]  = input.maxOrderQuantity ?? 0
  f[6]  = input.minAccountBalance ?? 0

  f[7]  = 0
  f[8]  = 0
  f[25] = input.noTradingFromUtc ?? ''
  f[26] = input.noTradingToUtc ?? ''
  f[27] = input.useMinAccountBalance ?? 'Disabled'

  f[28] = input.useAccountLossLimit ?? 'Disabled'
  f[29] = input.useProductLossLimit ?? 'Disabled'
  f[30] = input.autoLiquidate ?? 'Enabled'
  f[31] = input.autoLiquidateCriteria ?? 'Limited Trailing Minimum Account Balance'
  f[32] = input.autoLiquidateThreshold ?? 0

  f[33] = input.ignoreOpenPnLWhenTrailing ?? 'Disabled'
  f[35] = input.autoLiquidateMaxMinAccountBalance ?? ''
  f[36] = input.autoLiquidateAtUtc ?? ''
  f[37] = input.liquidateOnlyOnAutoLiquidate ?? 'Enabled'
  f[40] = input.fcmAutoLiquidateFlagLock ?? 'Enabled'
  if (input.totalExposure !== undefined) f[41] = input.totalExposure

  return { op: 'set_rms_account', fields: f }
}

export interface SetRmsProductInput {
  ibId: string
  accountId: string
  productCode: string
  exchange: string
  buyLimit?: number
  sellLimit?: number
  lossLimit?: number
  maxOrderQuantity?: number
  commissionFillRate?: number
  buyLongMarginRate?: number
  sellShortMarginRate?: number
  buyMarginPercentageRate?: number
  sellMarginPercentageRate?: number
  noTradingFromUtc?: string
  noTradingToUtc?: string
  autoLiquidateAtUtc?: string
}

export function setRmsProduct(input: SetRmsProductInput): RithmicOp {
  return {
    op: 'set_rms_product',
    fields: [
      input.ibId,
      input.accountId,
      input.productCode,
      input.exchange,
      input.buyLimit ?? '',
      input.sellLimit ?? '',
      input.lossLimit ?? '',
      input.maxOrderQuantity ?? '',
      input.commissionFillRate ?? '',
      input.buyLongMarginRate ?? '',
      input.sellShortMarginRate ?? '',
      input.buyMarginPercentageRate ?? '',
      input.sellMarginPercentageRate ?? '',
      input.noTradingFromUtc ?? '',
      input.noTradingToUtc ?? '',
      input.autoLiquidateAtUtc ?? '',
    ],
  }
}

export function setPeakAccountBalance(ibId: string, accountId: string, balance: number): RithmicOp {
  return { op: 'set_peak_account_balance', fields: [ibId, accountId, balance] }
}

export function resetAutoLiquidateThresholdValue(
  ibId: string,
  accountId: string,
  threshold: number,
  fcmId?: string,
): RithmicOp {
  return {
    op: 'reset_auto_liquidate_threshold_value',
    fields: [fcmId ?? process.env.RITHMIC_FCM_ID ?? '', ibId, accountId, threshold],
  }
}

export function resetAutoLiquidateEodThresholdValue(
  ibId: string,
  accountId: string,
  threshold: number,
  fcmId?: string,
): RithmicOp {
  return {
    op: 'reset_auto_liquidate_eod_threshold_value',
    fields: [fcmId ?? process.env.RITHMIC_FCM_ID ?? '', ibId, accountId, threshold],
  }
}

export interface SetIbAutoLiquidateInput {
  ibId: string
  accountId: string
  autoLiquidate?: 'Enabled' | 'Disabled'
  criteria:
    | 'Minimum Account Balance'
    | 'Percentage of Cash on Hand Lost'
    | 'Loss Limit'
    | 'Trailing Minimum Account Balance'
    | 'Limited Trailing Minimum Account Balance'
    | 'Percentage of Margin Reserved Lost'
    | 'Multiple Simultaneous Criteria'
  threshold: number
  ignoreOpenPnLWhenTrailing?: 'Enabled' | 'Disabled'
  maxMinAccountBalance?: number
  autoLiquidateAtUtc?: string
  liquidateOnlyOnAutoLiquidate?: 'Enabled' | 'Disabled'
  ibAutoLiquidateFlagLock?: 'Enabled' | 'Disabled'
}

export function setIbAutoLiquidate(input: SetIbAutoLiquidateInput): RithmicOp {
  return {
    op: 'set_ib_auto_liquidate',
    fields: [
      input.ibId,
      input.accountId,
      input.autoLiquidate ?? 'Enabled',
      input.criteria,
      input.threshold,
      input.ignoreOpenPnLWhenTrailing ?? '',
      input.maxMinAccountBalance ?? '',
      input.autoLiquidateAtUtc ?? '',
      input.liquidateOnlyOnAutoLiquidate ?? '',
      input.ibAutoLiquidateFlagLock ?? '',
    ],

    minCells: 11,
  }
}

export interface SetIbMultipleLiquidationCriteriaInput {
  ibId: string
  accountId: string
  enabled: boolean
  criteria:
    | 'Minimum Account Balance'
    | 'Percentage of Cash on Hand Lost'
    | 'Loss Limit'
    | 'Trailing Minimum Account Balance'
    | 'Limited Trailing Minimum Account Balance'
    | 'Percentage of Margin Reserved Lost'
    | 'Percentage of Overnight Margin Reserved Lost'
    | 'Profit Limit'
    | 'Always Liquidate'
    | 'Equity to Margin %'
    | 'End of Day Drawdown'
    | 'Target Account Balance'
    | 'Limited End of Day Drawdown'
  threshold: number

  maxMinAccountBalance?: number
}

export function setIbMultipleLiquidationCriteria(
  input: SetIbMultipleLiquidationCriteriaInput,
): RithmicOp {
  return {
    op: 'set_ib_multiple_liquidation_criteria',
    fields: [
      input.ibId,
      input.accountId,
      input.enabled ? 'Enabled' : 'Disabled',
      input.criteria,
      input.threshold,
      input.maxMinAccountBalance ?? '',
    ],
    minCells: 8,
  }
}

export interface ModifyUserInput {
  ibId: string
  userId: string
  firstName: string
  lastName: string
  email: string
  country: string
  state?: string

  loginExpirationUtc?: string
  userMaxCount?: number

  cmeUserId?: string
}

export function modifyUser(input: ModifyUserInput): RithmicOp {
  if (!isSafeUserId(input.userId)) {
    throw new Error(`modify_user: userId must be alphanumeric, got ${JSON.stringify(input.userId)}`)
  }

  const f: (string | number | null | undefined)[] = new Array(77).fill('')
  f[0] = input.ibId
  f[1] = input.userId
  f[2] = input.firstName
  f[3] = input.lastName
  f[4] = input.email
  f[5] = input.userMaxCount ?? 1
  f[6] = input.loginExpirationUtc ?? ''

  f[9] = input.cmeUserId ?? input.userId
  f[30] = input.country
  f[31] = input.state ?? ''

  f[75] = parseInt(process.env.RITHMIC_MAX_SESSION_COUNT_ORDERS || '30', 10)
  f[76] = Math.min(2, parseInt(process.env.RITHMIC_MAX_SESSION_COUNT_MARKET_DATA || '1', 10))
  return { op: 'modify_user', fields: f }
}

export function modifyAccountStatus(
  ibId: string,
  accountId: string,
  status: 'Active' | 'Inactive' | 'Admin Only' | 'Done for Day',
): RithmicOp {
  const f: (string | number | null | undefined)[] = new Array(343).fill('')
  f[0] = ibId
  f[1] = accountId
  f[6] = status
  return { op: 'modify_account', fields: f }
}

export function setLiqOnly(
  ibId: string,
  accountId: string,
  enabled: boolean,
): RithmicOp {
  return { op: 'set_liq_only', fields: [ibId, accountId, enabled ? 'Enabled' : 'Disabled'] }
}

export interface ResetPasswordInput {
  ibId: string
  userId: string
  password: string
}

export function resetPassword(input: ResetPasswordInput): RithmicOp {
  if (!isSafeUserId(input.userId)) {
    throw new Error(`reset_password: userId must be alphanumeric, got ${JSON.stringify(input.userId)}`)
  }
  return {
    op: 'reset_password',
    fields: [input.ibId, input.userId, input.password],
  }
}

export interface SetUserStatusInput {
  ibId: string
  userId: string
  status: 'Enabled' | 'Disabled'
}

export function setUserStatus(input: SetUserStatusInput): RithmicOp {
  if (!isSafeUserId(input.userId)) {
    throw new Error(`set_user_status: userId must be alphanumeric, got ${JSON.stringify(input.userId)}`)
  }
  return {
    op: 'set_user_status',
    fields: [input.ibId, input.userId, input.status],
  }
}

export interface SetUserExchangeEntitlementsInput {
  userId: string
  exchange: string
  status: 'Enabled' | 'Disabled'
  marketDepth: 'Enabled' | 'Disabled'
}

export function setUserExchangeEntitlements(
  input: SetUserExchangeEntitlementsInput,
): RithmicOp {
  if (!isSafeUserId(input.userId)) {
    throw new Error(`set_user_exchange_entitlements: userId must be alphanumeric, got ${JSON.stringify(input.userId)}`)
  }
  if (!/^[A-Z0-9\-]+$/.test(input.exchange)) {
    throw new Error(`set_user_exchange_entitlements: exchange must be uppercase alphanumeric, got ${JSON.stringify(input.exchange)}`)
  }
  return {
    op: 'set_user_exchange_entitlements',
    fields: [input.userId, input.exchange, input.status, input.marketDepth],
  }
}
