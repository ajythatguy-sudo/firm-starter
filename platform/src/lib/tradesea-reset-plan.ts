import crypto from 'node:crypto'

import type { AccountStyle } from '@/lib/accountRules'
import {
  composeBatch,
  equityRun,
  modifyAccountStatus,
  resetAutoLiquidateEodThresholdValue,
  resetAutoLiquidateThresholdValue,
  setPeakAccountBalance,
  type RithmicOp,
} from '@/lib/rithmic/composer'
import {
  getRmsRules,
  getSizeConfig,
  numericToSizeKey,
  type RithmicAccountType,
  type RithmicBillingStyle,
  type SizeKey,
} from '@/lib/rithmic/templates'

export const TRADESEA_RESET_PLAN_VERSION = 1 as const

export interface TradeseaResetPlanInput {
  ibId: string
  externalAccountId: string
  accountSize: number
  accountType: RithmicAccountType
  billingStyle: RithmicBillingStyle
  accountStyle: AccountStyle
  createdAt: string | Date
}

export interface TradeseaResetPlan {
  version: typeof TRADESEA_RESET_PLAN_VERSION
  sizeKey: SizeKey
  startingBalance: number
  maxDrawdown: number
  drawdownMode: 'trailing' | 'eod'

  drawdownResetValue: number
  ops: RithmicOp[]
  csvSha256: string
  sha256: string
}

function exactSizeKey(accountSize: number): SizeKey {
  if (!Number.isFinite(accountSize) || accountSize <= 0) {
    throw new Error('TradeSea reset plan requires a positive account size')
  }
  const sizeKey = numericToSizeKey(accountSize)
  if (getSizeConfig(sizeKey).size !== accountSize) {
    throw new Error(`Unsupported TradeSea reset account size: ${accountSize}`)
  }
  return sizeKey
}

function canonicalPlanJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalPlanJson(item ?? null)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, child]) =>
    `${JSON.stringify(key)}:${canonicalPlanJson(child)}`,
  ).join(',')}}`
}

export function buildTradeseaResetPlan(
  input: TradeseaResetPlanInput,
): TradeseaResetPlan {
  const ibId = input.ibId.trim()
  const externalAccountId = input.externalAccountId.trim()
  if (!ibId || !externalAccountId) {
    throw new Error('TradeSea reset plan requires an IB and external account id')
  }

  const createdAt = new Date(input.createdAt)
  if (!Number.isFinite(createdAt.getTime())) {
    throw new Error('TradeSea reset plan requires a valid account creation time')
  }

  const sizeKey = exactSizeKey(input.accountSize)
  const size = getSizeConfig(sizeKey)
  const rules = getRmsRules({
    sizeKey,
    accountType: input.accountType,
    billingStyle: input.billingStyle,
    accountStyle: input.accountStyle,
    createdAt,
  })
  const maxDrawdown = input.accountType === 'funded'
    ? size.fundedMaxDrawdown
    : size.maxDrawdown
  const drawdownResetValue = rules.drawdownMode === 'eod'
    ? size.size - maxDrawdown
    : maxDrawdown
  const drawdownOp = rules.drawdownMode === 'eod'
    ? resetAutoLiquidateEodThresholdValue(
        ibId,
        externalAccountId,
        drawdownResetValue,
      )
    : resetAutoLiquidateThresholdValue(
        ibId,
        externalAccountId,
        drawdownResetValue,
      )

  const ops: RithmicOp[] = [

    modifyAccountStatus(ibId, externalAccountId, 'Active'),
    setPeakAccountBalance(ibId, externalAccountId, size.size),
    drawdownOp,
    equityRun({
      operation: 'set',
      ibId,
      accountId: externalAccountId,
      amount: size.size,
    }),
  ]
  const digestInput = {
    version: TRADESEA_RESET_PLAN_VERSION,
    ibId,
    externalAccountId,
    sizeKey,
    startingBalance: size.size,
    maxDrawdown,
    drawdownMode: rules.drawdownMode,
    drawdownResetValue,
    accountType: input.accountType,
    billingStyle: input.billingStyle,
    accountStyle: input.accountStyle,
    createdAt: createdAt.toISOString(),

    ops: ops.map(op => ({
      op: op.op,
      fields: op.fields.map(field => field ?? null),
      ...(op.minCells == null ? {} : { minCells: op.minCells }),
    })),
  }
  const { csv } = composeBatch(ops)

  return {
    version: TRADESEA_RESET_PLAN_VERSION,
    sizeKey,
    startingBalance: size.size,
    maxDrawdown,
    drawdownMode: rules.drawdownMode,
    drawdownResetValue,
    ops,
    csvSha256: crypto
      .createHash('sha256')
      .update(csv, 'utf8')
      .digest('hex'),
    sha256: crypto
      .createHash('sha256')
      .update(canonicalPlanJson(digestInput), 'utf8')
      .digest('hex'),
  }
}
