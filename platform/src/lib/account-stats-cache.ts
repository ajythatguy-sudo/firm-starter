const TTL_MS = 10_000

interface CacheEntry {
  body: any
  fetchedAt: number
}

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<any>>()

export async function fetchAccountStatsShared(
  accountId: string,
  opts?: { force?: boolean },
): Promise<any> {
  if (!accountId) throw new Error('accountId required')

  if (!opts?.force) {
    const cached = cache.get(accountId)
    if (cached && Date.now() - cached.fetchedAt < TTL_MS) return cached.body
    const flight = inFlight.get(accountId)
    if (flight) return flight
  }

  const p = (async () => {
    try {
      const res = await fetch(`/api/accounts/stats?accountId=${encodeURIComponent(accountId)}`)
      if (!res.ok) {
        const err: any = new Error(`stats fetch failed: ${res.status}`)
        err.status = res.status
        throw err
      }
      const body = await res.json()
      cache.set(accountId, { body, fetchedAt: Date.now() })
      return body
    } finally {
      inFlight.delete(accountId)
    }
  })()
  inFlight.set(accountId, p)
  return p
}

export function invalidateAccountStats(accountId?: string): void {
  if (accountId) cache.delete(accountId)
  else cache.clear()
}
