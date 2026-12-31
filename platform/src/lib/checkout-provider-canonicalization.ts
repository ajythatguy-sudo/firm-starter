export type CanonicalCheckoutProvider =
  | 'volumetrica'
  | 'wealthcharts'
  | 'tradesea'

export function canonicalCheckoutProvider(raw: unknown): CanonicalCheckoutProvider | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const token = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')

  if (token === 'volumetrica' || token === 'deepcharts' || token === 'deepchart') {
    return 'volumetrica'
  }
  if (token === 'wealthcharts' || token === 'wealthchart') {
    return 'wealthcharts'
  }
  if (
    token === 'tradesea'
    || token === 'tradeseaai'
    || token === 'apptradeseaai'
    || token === 'httpstradeseaai'
    || token === 'httpsapptradeseaai'
    || token === 'rithmic'
    || token === 'rithmicpapertrading'
    || token === 'tradeseapoweredbyrithmic'
    || token === 'rithmictradesea'
    || token === 'tradesearithmic'
  ) {
    return 'tradesea'
  }
  return null
}
