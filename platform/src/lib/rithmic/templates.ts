import {
  getAccountRules,
  streetAccountUsesEodDrawdown,
  type AccountStyle,
} from '@/lib/accountRules'
import type { SetRmsAccountInput, SetIbAutoLiquidateInput } from './composer'

export type SizeKey = '25k' | '50k' | '100k' | '150k'

export interface SizeConfig {
  size: number
  profitTarget: number
  maxDrawdown: number
  fundedMaxDrawdown: number
}

export const SIZE_CONFIGS: Record<SizeKey, SizeConfig> = {
  '25k':  { size: 25_000,  profitTarget: 1_375, maxDrawdown: 1_000, fundedMaxDrawdown: 1_000 },
  '50k':  { size: 50_000,  profitTarget: 2_750, maxDrawdown: 2_000, fundedMaxDrawdown: 2_000 },
  '100k': { size: 100_000, profitTarget: 5_500, maxDrawdown: 3_500, fundedMaxDrawdown: 3_500 },
  '150k': { size: 150_000, profitTarget: 8_250, maxDrawdown: 5_000, fundedMaxDrawdown: 5_000 },
}

export function getSizeConfig(sizeKey: SizeKey): SizeConfig {
  const config = SIZE_CONFIGS[sizeKey]
  if (!config) throw new Error(`Unknown Tradesea size key: ${sizeKey}`)
  return config
}

export function numericToSizeKey(size: number): SizeKey {
  if (size >= 150_000) return '150k'
  if (size >= 100_000) return '100k'
  if (size >= 50_000) return '50k'
  return '25k'
}

export interface RithmicProductCap {
  code: string
  exchange: 'CME' | 'CBOT' | 'NYMEX' | 'COMEX'
  micro: boolean
}

export const RITHMIC_PRODUCT_CAPS: readonly RithmicProductCap[] = [

  { code: 'ES',  exchange: 'CME',   micro: false },
  { code: 'NQ',  exchange: 'CME',   micro: false },
  { code: 'RTY', exchange: 'CME',   micro: false },
  { code: 'EMD', exchange: 'CME',   micro: false },
  { code: 'NKD', exchange: 'CME',   micro: false },
  { code: 'MES', exchange: 'CME',   micro: true },
  { code: 'MNQ', exchange: 'CME',   micro: true },
  { code: 'M2K', exchange: 'CME',   micro: true },
  { code: '6A',  exchange: 'CME',   micro: false },
  { code: '6B',  exchange: 'CME',   micro: false },
  { code: '6C',  exchange: 'CME',   micro: false },
  { code: '6E',  exchange: 'CME',   micro: false },
  { code: '6J',  exchange: 'CME',   micro: false },
  { code: '6N',  exchange: 'CME',   micro: false },
  { code: '6S',  exchange: 'CME',   micro: false },
  { code: 'M6A', exchange: 'CME',   micro: true },
  { code: 'M6E', exchange: 'CME',   micro: true },
  { code: 'M6J', exchange: 'CME',   micro: true },
  { code: 'LE',  exchange: 'CME',   micro: false },
  { code: 'HE',  exchange: 'CME',   micro: false },
  { code: 'GF',  exchange: 'CME',   micro: false },
  { code: 'MBT', exchange: 'CME',   micro: true },
  { code: 'MET', exchange: 'CME',   micro: true },

  { code: 'ZB',  exchange: 'CBOT',  micro: false },
  { code: 'ZN',  exchange: 'CBOT',  micro: false },
  { code: 'ZF',  exchange: 'CBOT',  micro: false },
  { code: 'ZT',  exchange: 'CBOT',  micro: false },
  { code: 'UB',  exchange: 'CBOT',  micro: false },
  { code: 'YM',  exchange: 'CBOT',  micro: false },
  { code: 'MYM', exchange: 'CBOT',  micro: true },
  { code: '10Y', exchange: 'CBOT',  micro: true },
  { code: 'ZC',  exchange: 'CBOT',  micro: false },
  { code: 'ZL',  exchange: 'CBOT',  micro: false },
  { code: 'ZM',  exchange: 'CBOT',  micro: false },
  { code: 'ZS',  exchange: 'CBOT',  micro: false },
  { code: 'ZW',  exchange: 'CBOT',  micro: false },

  { code: 'CL',  exchange: 'NYMEX', micro: false },
  { code: 'RB',  exchange: 'NYMEX', micro: false },
  { code: 'HO',  exchange: 'NYMEX', micro: false },
  { code: 'NG',  exchange: 'NYMEX', micro: false },
  { code: 'QM',  exchange: 'NYMEX', micro: false },
  { code: 'QG',  exchange: 'NYMEX', micro: false },
  { code: 'MCL', exchange: 'NYMEX', micro: true },

  { code: 'GC',  exchange: 'COMEX', micro: false },
  { code: 'SI',  exchange: 'COMEX', micro: false },
  { code: 'HG',  exchange: 'COMEX', micro: false },
  { code: 'PA',  exchange: 'COMEX', micro: false },
  { code: 'PL',  exchange: 'COMEX', micro: false },
  { code: 'MGC', exchange: 'COMEX', micro: true },
  { code: 'QI',  exchange: 'COMEX', micro: false },
  { code: 'QO',  exchange: 'COMEX', micro: false },
] as const

export type RithmicBillingStyle = 'standard' | 'activation' | 'instant'
export type RithmicAccountType = 'evaluation' | 'funded'

export interface GetRmsRulesInput {
  sizeKey: SizeKey
  accountType: RithmicAccountType
  billingStyle: RithmicBillingStyle

  accountStyle?: AccountStyle

  createdAt?: string | Date
}

export interface RuleCriteriaRow {
  enabled: boolean
  criteria: 'End of Day Drawdown' | 'Limited End of Day Drawdown'
    | 'Trailing Minimum Account Balance' | 'Limited Trailing Minimum Account Balance'
  threshold: number
  maxMinAccountBalance?: number
}

export interface RithmicRuleSet {

  drawdownMode: 'trailing' | 'eod'

  rms: Omit<SetRmsAccountInput, 'ibId' | 'accountId'>

  ibAutoLiquidate?: Omit<SetIbAutoLiquidateInput, 'ibId' | 'accountId'>

  criteriaRows?: RuleCriteriaRow[]

  eodFloorSeed?: number

  contractCapMini: number
}

export function getRmsRules(input: GetRmsRulesInput): RithmicRuleSet {
  const { sizeKey, accountType, billingStyle } = input
  if (billingStyle !== 'standard' && billingStyle !== 'activation' && billingStyle !== 'instant') {
    throw new Error(`getRmsRules: unknown billingStyle ${JSON.stringify(billingStyle)}`)
  }
  if (accountType !== 'evaluation' && accountType !== 'funded') {
    throw new Error(`getRmsRules: unknown accountType ${JSON.stringify(accountType)}`)
  }
  const style: AccountStyle = input.accountStyle === 'street' ? 'street' : 'track'
  const c = getSizeConfig(sizeKey)
  const rule = getAccountRules(c.size, style)
  const contractCapMini = accountType === 'funded' ? rule.fundedContracts : rule.evalContracts
  const dd = accountType === 'funded' ? c.fundedMaxDrawdown : c.maxDrawdown
  const isEod = streetAccountUsesEodDrawdown(style, {
    billingStyle,
    createdAt: input.createdAt ?? new Date(),
  })

  const ACCT_NET_LIMIT_NONBINDING = 5000
  const ACCT_MAX_ORDER_QTY_NONBINDING = 10000
  const shell: Omit<SetRmsAccountInput, 'ibId' | 'accountId'> = {
    autoLiquidate: 'Enabled',
    ignoreOpenPnLWhenTrailing: 'Disabled',
    liquidateOnlyOnAutoLiquidate: 'Enabled',
    fcmAutoLiquidateFlagLock: 'Enabled',
    useAccountLossLimit: 'Disabled',
    lossLimit: 0,
    buyLimit: ACCT_NET_LIMIT_NONBINDING,
    sellLimit: ACCT_NET_LIMIT_NONBINDING,
    maxOrderQuantity: ACCT_MAX_ORDER_QTY_NONBINDING,
    totalExposure: contractCapMini * 10,
  }

  if (!isEod) {

    return {
      drawdownMode: 'trailing',
      contractCapMini,
      rms: {
        ...shell,
        autoLiquidateCriteria: accountType === 'evaluation'
          ? 'Limited Trailing Minimum Account Balance'
          : 'Trailing Minimum Account Balance',
        autoLiquidateThreshold: dd,
        ...(accountType === 'evaluation'
          ? { autoLiquidateMaxMinAccountBalance: c.size + c.profitTarget }
          : {}),
      },
    }
  }

  const criteriaRow: RuleCriteriaRow = accountType === 'evaluation'
    ? { enabled: true, criteria: 'Limited End of Day Drawdown', threshold: dd, maxMinAccountBalance: c.size + c.profitTarget }
    : { enabled: true, criteria: 'End of Day Drawdown', threshold: dd }

  return {
    drawdownMode: 'eod',
    contractCapMini,
    rms: {
      ...shell,
      autoLiquidateCriteria: 'Multiple Simultaneous Criteria',
      autoLiquidateThreshold: dd,
    },
    ibAutoLiquidate: {
      autoLiquidate: 'Enabled',
      criteria: 'Multiple Simultaneous Criteria',
      threshold: dd,
      liquidateOnlyOnAutoLiquidate: 'Enabled',
      ibAutoLiquidateFlagLock: 'Enabled',
    },
    criteriaRows: [criteriaRow],
    eodFloorSeed: c.size - dd,
  }
}

export function getAccountName(input: Pick<GetRmsRulesInput, 'sizeKey' | 'accountType' | 'billingStyle'>): string {
  const sizeLabel = `$${getSizeConfig(input.sizeKey).size / 1000}K`
  if (input.accountType === 'funded') return `Funded ${sizeLabel}`
  const billingLabel =
    input.billingStyle === 'instant' ? 'Instant'
    : input.billingStyle === 'activation' ? 'Activation'
    : 'Regular'
  return `Eval ${sizeLabel} (${billingLabel})`
}
