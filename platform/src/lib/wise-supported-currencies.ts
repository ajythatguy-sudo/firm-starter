export interface WiseCurrencyOption {
  value: string
  label: string
}

export const WISE_SUPPORTED_CURRENCY_OPTIONS: readonly WiseCurrencyOption[] = [
  { value: 'USD', label: 'USD — US Dollar' },
  { value: 'EUR', label: 'EUR — Euro' },
  { value: 'GBP', label: 'GBP — British Pound' },
  { value: 'CAD', label: 'CAD — Canadian Dollar' },
  { value: 'AUD', label: 'AUD — Australian Dollar' },
  { value: 'NZD', label: 'NZD — NZ Dollar' },
  { value: 'CHF', label: 'CHF — Swiss Franc' },
  { value: 'SGD', label: 'SGD — Singapore Dollar' },
  { value: 'HKD', label: 'HKD — Hong Kong Dollar' },
  { value: 'JPY', label: 'JPY — Japanese Yen' },
  { value: 'SEK', label: 'SEK — Swedish Krona' },
  { value: 'NOK', label: 'NOK — Norwegian Krone' },
  { value: 'DKK', label: 'DKK — Danish Krone' },
  { value: 'PLN', label: 'PLN — Polish Złoty' },
  { value: 'AED', label: 'AED — UAE Dirham' },
  { value: 'ZAR', label: 'ZAR — South African Rand' },
  { value: 'BRL', label: 'BRL — Brazilian Real' },
  { value: 'MXN', label: 'MXN — Mexican Peso' },
  { value: 'INR', label: 'INR — Indian Rupee' },
] as const

export const WISE_SUPPORTED_CURRENCY_CODES: readonly string[] =
  WISE_SUPPORTED_CURRENCY_OPTIONS.map(o => o.value)

export const WISE_SUPPORTED_CURRENCIES: ReadonlySet<string> = new Set(
  WISE_SUPPORTED_CURRENCY_CODES,
)

