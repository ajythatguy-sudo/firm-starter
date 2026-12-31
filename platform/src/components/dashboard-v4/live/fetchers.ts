import { fetchAccountStatsShared, invalidateAccountStats } from '@/lib/account-stats-cache'

interface CacheEntry {
  body: any
  fetchedAt: number
}
const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<any>>()

export const V4_TTL = {
  trades: 10_000,
  snapshot: 10_000,
  eligibility: 30_000,
  payouts: 15_000,
  kyc: 60_000,
  affiliate: 60_000,
  catalog: 5 * 60_000,
  inventory: 30_000,
  certs: 60_000,
  billing: 60_000,
  me: 5 * 60_000,
  calendar: 30_000,
  note: 30_000,

  ruleCheck: 10_000,
} as const

async function sharedGet<T = any>(key: string, url: string, ttlMs: number, opts?: { force?: boolean }): Promise<T> {
  if (!opts?.force) {
    const cached = cache.get(key)
    if (cached && Date.now() - cached.fetchedAt < ttlMs) return cached.body as T
    const flight = inFlight.get(key)
    if (flight) return flight as Promise<T>
  }
  const p = (async () => {
    try {
      const res = await fetch(url)
      if (!res.ok) {
        const err: any = new Error(`fetch ${url} failed: ${res.status}`)
        err.status = res.status
        throw err
      }
      const body = await res.json()
      cache.set(key, { body, fetchedAt: Date.now() })
      return body
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, p)
  return p as Promise<T>
}

export function invalidateV4(prefix?: string): void {
  if (!prefix) {
    cache.clear()
    return
  }
  for (const k of Array.from(cache.keys())) {
    if (k.startsWith(prefix)) cache.delete(k)
  }
}

export function getStats(accountId: string, opts?: { force?: boolean }): Promise<any> {
  return fetchAccountStatsShared(accountId, opts)
}

export function getTrades(accountId: string, limit = 100, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `trades:${accountId}:${limit}:cycle`,
    `/api/accounts/trades?accountId=${encodeURIComponent(accountId)}&limit=${limit}&scope=cycle`,
    V4_TTL.trades,
    opts,
  )
}

export function getSnapshot(accountId: string, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `snapshot:${accountId}`,
    `/api/accounts/snapshot?accountId=${encodeURIComponent(accountId)}`,
    V4_TTL.snapshot,
    opts,
  )
}

export function pingSnapshot(): void {
  try {
    fetch('/api/accounts/snapshot', { method: 'POST' }).catch(() => {})
  } catch {

  }
}

export function getRuleCheck(accountId: string, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `rulecheck:${accountId}`,
    `/api/accounts/rule-check?accountId=${encodeURIComponent(accountId)}`,
    V4_TTL.ruleCheck,
    opts,
  )
}

export function getEligibility(accountId: string, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `eligibility:${accountId}`,
    `/api/payouts/eligibility?accountId=${encodeURIComponent(accountId)}`,
    V4_TTL.eligibility,
    opts,
  )
}

export function getCalendarMonth(accountId: string, month: string, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `cal:${accountId}:${month}`,
    `/api/calendar/month?accountId=${encodeURIComponent(accountId)}&month=${encodeURIComponent(month)}`,
    V4_TTL.calendar,
    opts,
  )
}

export function getCalendarNote(accountId: string, date: string, opts?: { force?: boolean }): Promise<any> {
  return sharedGet(
    `note:${accountId}:${date}`,
    `/api/calendar/note?accountId=${encodeURIComponent(accountId)}&date=${encodeURIComponent(date)}`,
    V4_TTL.note,
    opts,
  )
}

export function getMe(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('auth:me', '/api/auth/me', V4_TTL.me, opts)
}

export function getHiddenAccounts(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('accounts:hidden', '/api/accounts?includeHidden=true', 30_000, opts)
}

export function getPayouts(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('payouts:list', '/api/payouts', V4_TTL.payouts, opts)
}

export function getCredentials(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('accounts:credentials', '/api/accounts/credentials', 8_000, opts)
}

export async function revealPassword(): Promise<{ password: string | null }> {
  const res = await fetch('/api/accounts/credentials?reveal=1')
  if (!res.ok) {
    const err: any = new Error(`reveal credentials failed: ${res.status}`)
    err.status = res.status
    throw err
  }
  const body = await res.json()
  return { password: body?.password ?? null }
}

export async function resetTradingPassword(): Promise<{ password: string | null; loginEmail: string | null }> {
  const res = await fetch('/api/accounts/reset-trading-password', { method: 'POST' })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(body?.error || `reset failed: ${res.status}`)
    err.status = res.status
    err.payload = body
    throw err
  }
  return { password: body?.password ?? null, loginEmail: body?.loginEmail ?? null }
}

export function getKycEligibility(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('kyc:eligibility', '/api/kyc/eligibility', V4_TTL.kyc, opts)
}

export function getKycStatus(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('kyc:status', '/api/kyc/status', V4_TTL.kyc, opts)
}

export function getAffiliate(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('affiliate', '/api/affiliate', V4_TTL.affiliate, opts)
}

export function getPowerupCatalog(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('powerups:catalog', '/api/powerups', V4_TTL.catalog, opts)
}

export function getInventory(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('powerups:inventory', '/api/powerups/inventory', V4_TTL.inventory, opts)
}

export function getPayoutCertificates(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('payout-certs:list', '/api/payout-certificates', V4_TTL.certs, opts)
}

export function getBillingPayments(opts?: { force?: boolean }): Promise<any> {
  return sharedGet('billing:payments', '/api/billing/payments', V4_TTL.billing, opts)
}

export async function saveCalendarNote(accountId: string, date: string, noteText: string): Promise<any> {
  const res = await fetch('/api/calendar/note', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId, date, noteText }),
  })
  if (!res.ok) {
    const err: any = new Error(`save note failed: ${res.status}`)
    err.status = res.status
    throw err
  }
  invalidateV4(`note:${accountId}:${date}`)
  invalidateV4(`cal:${accountId}:`)
  return res.json()
}

export async function submitPayout(body: {
  accountId: string
  amount: number
  paymentMethod: 'ach' | 'wire' | 'wise'
  paymentDetails: any

  tosAckSignature: string
}): Promise<any> {
  const res = await fetch('/api/payouts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data?.error || `payout submit failed: ${res.status}`)
    err.status = res.status
    err.payload = data
    throw err
  }
  invalidateV4('payouts:list')
  invalidateV4(`eligibility:${body.accountId}`)
  invalidateAccountStats()
  return data
}

export async function activatePowerup(itemId: string, accountId: string): Promise<any> {
  const res = await fetch('/api/powerups/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ itemId, accountId }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data?.error || `activate failed: ${res.status}`)
    err.status = res.status
    err.payload = data
    throw err
  }
  invalidateV4('powerups:inventory')
  return data
}

export async function saveProfile(body: Record<string, string | undefined>): Promise<any> {
  const res = await fetch('/api/settings/profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data?.error || `save profile failed: ${res.status}`)
    err.status = res.status
    throw err
  }
  invalidateV4('auth:me')
  return data
}

export async function savePassword(currentPassword: string, newPassword: string): Promise<any> {
  const res = await fetch('/api/settings/password', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data?.error || `change password failed: ${res.status}`)
    err.status = res.status
    throw err
  }
  return data
}

export async function initiateKyc(professionalTraderHistory?: string): Promise<any> {
  const res = await fetch('/api/kyc/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(professionalTraderHistory ? { professionalTraderHistory } : {}),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err: any = new Error(data?.error || `kyc initiate failed: ${res.status}`)
    err.status = res.status
    err.payload = data
    throw err
  }
  invalidateV4('kyc:')
  return data
}
