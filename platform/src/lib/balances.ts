import * as volumetrica from '@/lib/volumetrica'
import { cache } from '@/lib/cache'

interface AccountBalance {
  balance: number
  equity: number
  initialBalance: number
  realizedPnl: number
  unrealizedPnl: number
  updatedAt: string
  isStale: boolean
  isLive: boolean
  fetchError?: string
  header?: string
  description?: string
  volStatus?: number
}

const CACHE_TTL_MS = 30_000
const STALE_THRESHOLD_MS = 90_000

interface CacheEntry {
  data: AccountBalance
  fetchedAt: number
}

const CACHE_PREFIX = 'bal:'

async function getAccountBalance(
  volumetricaAccountId: string,
  fallbackBalance: number,
  forceRefresh = false
): Promise<AccountBalance> {
  const cacheKey = `${CACHE_PREFIX}${volumetricaAccountId}`
  const now = Date.now()

  if (!forceRefresh) {
    const cached = await cache.get<CacheEntry>(cacheKey)
    if (cached && (now - cached.fetchedAt < CACHE_TTL_MS)) {
      return {
        ...cached.data,
        isStale: (now - cached.fetchedAt) > STALE_THRESHOLD_MS,
      }
    }
  }

  try {
    const result = await volumetrica.getAccount(volumetricaAccountId)

    if (result.success && result.data) {
      const vol = result.data
      const balance = vol.balance ?? fallbackBalance
      const equity = vol.equity ?? vol.balance ?? fallbackBalance
      const initialBalance = vol.initialBalance ?? fallbackBalance

      const accountBalance: AccountBalance = {
        balance,
        equity,
        initialBalance,
        realizedPnl: balance - initialBalance,
        unrealizedPnl: equity - balance,
        updatedAt: new Date().toISOString(),
        isStale: false,
        isLive: true,
        header: vol.header || undefined,
        description: vol.description || undefined,
        volStatus: vol.status,
      }

      await cache.set<CacheEntry>(cacheKey, {
        data: accountBalance,
        fetchedAt: Date.now(),
      }, CACHE_TTL_MS * 3)

      return accountBalance
    } else {

      const staleCache = await cache.get<CacheEntry>(cacheKey)
      if (staleCache) {
        return {
          ...staleCache.data,
          isStale: true,
          fetchError: result.message || 'Volumetrica returned error',
        }
      }

      return makeFallback(fallbackBalance, result.message || 'Volumetrica returned error')
    }
  } catch (error: any) {

    const staleCache = await cache.get<CacheEntry>(cacheKey)
    if (staleCache) {
      return {
        ...staleCache.data,
        isStale: true,
        fetchError: error.message,
      }
    }

    return makeFallback(fallbackBalance, error.message)
  }
}

async function getAccountBalances(
  accounts: Array<{ volumetricaAccountId: string; accountSize: number }>,
  forceRefresh = false
): Promise<Map<string, AccountBalance>> {
  const results = new Map<string, AccountBalance>()

  const BATCH_SIZE = 5
  for (let i = 0; i < accounts.length; i += BATCH_SIZE) {
    const batch = accounts.slice(i, i + BATCH_SIZE)
    const promises = batch.map(acc =>
      getAccountBalance(acc.volumetricaAccountId, acc.accountSize, forceRefresh)
        .then(balance => ({ id: acc.volumetricaAccountId, balance }))
    )

    const batchResults = await Promise.allSettled(promises)
    for (const result of batchResults) {
      if (result.status === 'fulfilled') {
        results.set(result.value.id, result.value.balance)
      }
    }
  }

  return results
}

export async function invalidateBalance(volumetricaAccountId: string): Promise<void> {
  await cache.invalidate(`${CACHE_PREFIX}${volumetricaAccountId}`)
}

function makeFallback(fallbackBalance: number, error: string): AccountBalance {
  return {
    balance: fallbackBalance,
    equity: fallbackBalance,
    initialBalance: fallbackBalance,
    realizedPnl: 0,
    unrealizedPnl: 0,
    updatedAt: new Date().toISOString(),
    isStale: true,
    isLive: false,
    fetchError: error,
  }
}
