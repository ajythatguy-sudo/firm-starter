import { PAYOUT_RULES, payoutSlaDueAt } from './accountRules'

export const PAYOUT_PAYMENT_DIGEST_TIME_ZONE = 'America/Los_Angeles'
export const PAYOUT_PAYMENT_DIGEST_RECIPIENTS = (process.env.PAYOUT_PAYMENT_DIGEST_RECIPIENTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)

export interface PayoutPaymentDigestPreviousDayRevenue {
  pacificDate: string
  amountCents: number
  charges: number
  buyers: number
}

export type PayoutPaymentDigestDestination =
  | {
      type: 'ach' | 'wire'
      accountHolderName: string
      routingNumber: string
      accountNumber: string
      accountType?: string
      address: {
        address1: string
        address2?: string
        city: string
        state: string
        postalCode: string
        country?: string
      }
    }
  | {
      type: 'wise'
      accountHolderName: string
      email: string
      country: string
      currency: string
      reference?: string
    }

export interface PayoutPaymentDigestEntry {
  payoutId: string
  accountId: string
  provider: string
  traderName: string
  traderEmail: string
  requestedAt: string
  grossAmountCents: number
  netAmountCents: number
  traderShareBps: number
  destination: PayoutPaymentDigestDestination

  approvedAt?: string | null
  ageBusinessDays?: number | null
  slaDueAt?: string | null
}

export interface PayoutPaymentDigestBlockedEntry {
  payoutId: string
  traderName: string
  traderEmail: string
  reason: string
}

export function pacificDateAndHour(now = new Date()): {
  date: string
  hour: number
} {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: PAYOUT_PAYMENT_DIGEST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now).map(part => [part.type, part.value])) as Record<string, string>
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  let parsed = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return null
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.value === 'string' && !record.accountHolderName) {
    try {
      const unwrapped = JSON.parse(record.value)
      return unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
        ? unwrapped as Record<string, unknown>
        : null
    } catch {
      return null
    }
  }
  return record
}

function required(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : ''
  return normalized ? normalized : null
}

export function parsePayoutPaymentDigestDestination(input: {
  paymentMethod: unknown
  paymentDetails: unknown
}): { ok: true; destination: PayoutPaymentDigestDestination }
  | { ok: false; reason: string } {
  const method = String(input.paymentMethod ?? '').trim().toLowerCase()
  const details = recordOf(input.paymentDetails)
  if (!details || details.type !== method) {
    return { ok: false, reason: 'payment destination is missing or its type does not match' }
  }

  const accountHolderName = required(details.accountHolderName)
  if (!accountHolderName) {
    return { ok: false, reason: 'payment destination is missing the account-holder name' }
  }

  if (method === 'wise') {
    const email = required(details.email)
    const country = required(details.country)
    const currency = required(details.currency)
    if (!email || !country || !currency || details.emailConfirmed !== true) {
      return { ok: false, reason: 'Wise destination is incomplete or unconfirmed' }
    }
    return {
      ok: true,
      destination: {
        type: 'wise',
        accountHolderName,
        email: email.toLowerCase(),
        country,
        currency: currency.toUpperCase(),
        ...(required(details.reference) ? { reference: required(details.reference)! } : {}),
      },
    }
  }

  if (method !== 'ach' && method !== 'wire') {
    return { ok: false, reason: `unsupported payment method '${method || '(missing)'}'` }
  }
  const routingNumber = required(details.routingNumber)
  const accountNumber = required(details.accountNumber)
  const address = recordOf(details.address)
  const address1 = required(address?.address1)
  const city = required(address?.city)
  const state = required(address?.state)
  const postalCode = required(address?.postalCode)
  if (!routingNumber || !accountNumber || !address1 || !city || !state || !postalCode) {
    return { ok: false, reason: `${method.toUpperCase()} destination is incomplete` }
  }
  return {
    ok: true,
    destination: {
      type: method,
      accountHolderName,
      routingNumber,
      accountNumber,
      ...(required(details.accountType) ? { accountType: required(details.accountType)! } : {}),
      address: {
        address1,
        ...(required(address?.address2) ? { address2: required(address?.address2)! } : {}),
        city,
        state,
        postalCode,
        ...(required(address?.country) ? { country: required(address?.country)! } : {}),
      },
    },
  }
}

export function businessDaysBetween(
  from: string | Date | null | undefined,
  to: string | Date | null | undefined,
): number | null {
  if (from == null || to == null) return null
  const start = from instanceof Date ? new Date(from.getTime()) : new Date(from)
  const end = to instanceof Date ? new Date(to.getTime()) : new Date(to)
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null
  if (end.getTime() <= start.getTime()) return 0
  let count = 0
  const cursor = new Date(start.getTime())

  for (let steps = 0; steps < 3_650; steps++) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    if (cursor.getTime() > end.getTime()) break
    const dow = cursor.getUTCDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

export function payoutPaymentDigestSla(
  reviewedAt: string | Date | null | undefined,
  now: Date = new Date(),
): { approvedAt: string | null; ageBusinessDays: number | null; slaDueAt: string | null } {
  const slaDueAt = payoutSlaDueAt(reviewedAt ?? null)
  if (!slaDueAt) return { approvedAt: null, ageBusinessDays: null, slaDueAt: null }
  const approved = reviewedAt instanceof Date ? new Date(reviewedAt.getTime()) : new Date(String(reviewedAt))
  return {
    approvedAt: approved.toISOString(),
    ageBusinessDays: businessDaysBetween(approved, now),
    slaDueAt,
  }
}

export function isPayoutPaymentDigestEntryOverdue(
  entry: Pick<PayoutPaymentDigestEntry, 'slaDueAt'>,
  now: Date = new Date(),
): boolean {
  if (!entry.slaDueAt) return false
  const due = Date.parse(entry.slaDueAt)
  return Number.isFinite(due) && now.getTime() > due
}

export const PAYOUT_PAYMENT_DIGEST_SLA_BUSINESS_DAYS =
  PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS

export function payoutPaymentDigestTotals(entries: PayoutPaymentDigestEntry[]): {
  grossAmountCents: number
  netAmountCents: number
} {
  return entries.reduce((totals, entry) => ({
    grossAmountCents: totals.grossAmountCents + entry.grossAmountCents,
    netAmountCents: totals.netAmountCents + entry.netAmountCents,
  }), { grossAmountCents: 0, netAmountCents: 0 })
}
