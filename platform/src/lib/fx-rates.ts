interface RateCacheEntry {
  rate: number
  fetchedAt: number
}

const TTL_MS = 12 * 60 * 60 * 1000
const _cache = new Map<string, RateCacheEntry>()

const FRANKFURTER_BASE = 'https://api.frankfurter.app'

const KNOWN_CURRENCIES = new Set([
  'AUD', 'BGN', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP',
  'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR',
  'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD',
  'ZAR',
])

export async function getUsdToCurrencyRate(targetCurrency: string): Promise<number | null> {
  const cur = (targetCurrency || '').trim().toUpperCase()
  if (!cur || cur === 'USD') return null
  if (!KNOWN_CURRENCIES.has(cur)) return null

  const cached = _cache.get(cur)
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) return cached.rate

  try {
    const res = await fetch(`${FRANKFURTER_BASE}/latest?from=USD&to=${cur}`, {
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = await res.json()
    const rate = data?.rates?.[cur]
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null
    _cache.set(cur, { rate, fetchedAt: Date.now() })
    return rate
  } catch (err: any) {
    console.error('[fx-rates] frankfurter fetch failed:', err?.message)
    return null
  }
}

export async function convertUsdToCurrency(
  usdAmount: number,
  targetCurrency: string,
): Promise<{ amount: number; currency: string; rate: number } | null> {
  const rate = await getUsdToCurrencyRate(targetCurrency)
  if (rate == null) return null
  return {
    amount: usdAmount * rate,
    currency: targetCurrency.toUpperCase(),
    rate,
  }
}
