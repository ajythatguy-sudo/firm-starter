export interface FuturesContractSpec {
  root: string

  pointValueUsd: number

  quoteConvention: 'index_points' | 'usd_per_unit' | 'cents_per_unit' | 'decimal_points_of_100_face'
  exchange: 'CME' | 'CBOT' | 'COMEX' | 'NYMEX'

  tickSize: number
}

const SPEC_LIST: FuturesContractSpec[] = [

  { root: 'ES', pointValueUsd: 50, tickSize: 0.25, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'MES', pointValueUsd: 5, tickSize: 0.25, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'NQ', pointValueUsd: 20, tickSize: 0.25, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'MNQ', pointValueUsd: 2, tickSize: 0.25, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'YM', pointValueUsd: 5, tickSize: 1, quoteConvention: 'index_points', exchange: 'CBOT' },
  { root: 'MYM', pointValueUsd: 0.5, tickSize: 1, quoteConvention: 'index_points', exchange: 'CBOT' },
  { root: 'RTY', pointValueUsd: 50, tickSize: 0.1, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'M2K', pointValueUsd: 5, tickSize: 0.1, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'EMD', pointValueUsd: 100, tickSize: 0.1, quoteConvention: 'index_points', exchange: 'CME' },
  { root: 'NKD', pointValueUsd: 5, tickSize: 5, quoteConvention: 'index_points', exchange: 'CME' },

  { root: 'GC', pointValueUsd: 100, tickSize: 0.1, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'MGC', pointValueUsd: 10, tickSize: 0.1, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'QO', pointValueUsd: 50, tickSize: 0.25, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'SI', pointValueUsd: 5000, tickSize: 0.005, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'QI', pointValueUsd: 2500, tickSize: 0.0125, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'HG', pointValueUsd: 25000, tickSize: 0.0005, quoteConvention: 'usd_per_unit', exchange: 'COMEX' },
  { root: 'PA', pointValueUsd: 100, tickSize: 0.1, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'PL', pointValueUsd: 50, tickSize: 0.1, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },

  { root: 'CL', pointValueUsd: 1000, tickSize: 0.01, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'MCL', pointValueUsd: 100, tickSize: 0.01, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'QM', pointValueUsd: 500, tickSize: 0.025, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'NG', pointValueUsd: 10000, tickSize: 0.001, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'QG', pointValueUsd: 2500, tickSize: 0.005, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'RB', pointValueUsd: 42000, tickSize: 0.0001, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },
  { root: 'HO', pointValueUsd: 42000, tickSize: 0.0001, quoteConvention: 'usd_per_unit', exchange: 'NYMEX' },

  { root: 'ZB', pointValueUsd: 1000, tickSize: 0.03125, quoteConvention: 'decimal_points_of_100_face', exchange: 'CBOT' },
  { root: 'UB', pointValueUsd: 1000, tickSize: 0.03125, quoteConvention: 'decimal_points_of_100_face', exchange: 'CBOT' },
  { root: 'ZN', pointValueUsd: 1000, tickSize: 0.015625, quoteConvention: 'decimal_points_of_100_face', exchange: 'CBOT' },
  { root: 'ZF', pointValueUsd: 1000, tickSize: 0.0078125, quoteConvention: 'decimal_points_of_100_face', exchange: 'CBOT' },
  { root: 'ZT', pointValueUsd: 2000, tickSize: 0.00390625, quoteConvention: 'decimal_points_of_100_face', exchange: 'CBOT' },

  { root: '10Y', pointValueUsd: 1000, tickSize: 0.001, quoteConvention: 'index_points', exchange: 'CBOT' },

  { root: '6E', pointValueUsd: 125000, tickSize: 5e-05, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6B', pointValueUsd: 62500, tickSize: 0.0001, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6A', pointValueUsd: 100000, tickSize: 5e-05, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6C', pointValueUsd: 100000, tickSize: 5e-05, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6S', pointValueUsd: 125000, tickSize: 5e-05, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6N', pointValueUsd: 100000, tickSize: 5e-05, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: '6J', pointValueUsd: 12500000, tickSize: 5e-07, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: 'M6E', pointValueUsd: 12500, tickSize: 0.0001, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: 'M6A', pointValueUsd: 10000, tickSize: 0.0001, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: 'M6J', pointValueUsd: 1250000, tickSize: 1e-06, quoteConvention: 'usd_per_unit', exchange: 'CME' },

  { root: 'MBT', pointValueUsd: 0.1, tickSize: 5, quoteConvention: 'usd_per_unit', exchange: 'CME' },
  { root: 'MET', pointValueUsd: 0.1, tickSize: 0.5, quoteConvention: 'usd_per_unit', exchange: 'CME' },

  { root: 'ZC', pointValueUsd: 50, tickSize: 0.25, quoteConvention: 'cents_per_unit', exchange: 'CBOT' },
  { root: 'ZW', pointValueUsd: 50, tickSize: 0.25, quoteConvention: 'cents_per_unit', exchange: 'CBOT' },
  { root: 'ZS', pointValueUsd: 50, tickSize: 0.25, quoteConvention: 'cents_per_unit', exchange: 'CBOT' },
  { root: 'ZL', pointValueUsd: 600, tickSize: 0.01, quoteConvention: 'cents_per_unit', exchange: 'CBOT' },

  { root: 'ZM', pointValueUsd: 100, tickSize: 0.1, quoteConvention: 'usd_per_unit', exchange: 'CBOT' },

  { root: 'LE', pointValueUsd: 400, tickSize: 0.025, quoteConvention: 'cents_per_unit', exchange: 'CME' },
  { root: 'HE', pointValueUsd: 400, tickSize: 0.025, quoteConvention: 'cents_per_unit', exchange: 'CME' },
  { root: 'GF', pointValueUsd: 500, tickSize: 0.025, quoteConvention: 'cents_per_unit', exchange: 'CME' },
]

const SPECS_BY_ROOT = new Map(SPEC_LIST.map(spec => [spec.root, spec]))

const MONTH_CODES = 'FGHJKMNQUVXZ'

export interface ParsedContractSymbol {

  root: string

  monthCode: string | null

  yearDigits: string | null
  spec: FuturesContractSpec | null
}

export function parseContractSymbol(symbol: string | null | undefined): ParsedContractSymbol | null {
  let s = (symbol ?? '').trim().toUpperCase()
  if (!s) return null
  const prefixMatch = s.match(/^[A-Z]{1,4}\.(.+)$/)
  if (prefixMatch) s = prefixMatch[1]

  s = s.split(/[\s-]/, 1)[0]
  if (!s) return null
  let monthCode: string | null = null
  let yearDigits: string | null = null
  const dated = s.match(/^(.+?)([FGHJKMNQUVXZ])(\d{1,2})$/)
  if (dated && dated[1].length >= 1 && SPECS_BY_ROOT.has(dated[1])) {
    s = dated[1]
    monthCode = dated[2]
    yearDigits = dated[3]
  }
  if (!s) return null
  return {
    root: s,
    monthCode,
    yearDigits,
    spec: SPECS_BY_ROOT.get(s) ?? null,
  }
}

export function contractSpecFor(symbol: string | null | undefined): FuturesContractSpec | null {
  return parseContractSymbol(symbol)?.spec ?? null
}

export { MONTH_CODES as FUTURES_MONTH_CODES }
export const FUTURES_CONTRACT_SPECS: readonly FuturesContractSpec[] = SPEC_LIST
