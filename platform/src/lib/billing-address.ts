import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'

const MAX_LEN = {
  address: 60,
  city: 40,
  state: 40,
  zip: 20,
} as const

const ALLOWED_ALPHA2 = new Set(ALLOWED_COUNTRY_OPTIONS.map(c => c.code.toUpperCase()))

const JUNK_ONLY = /^[\s._,#\/'"()\[\]|\\+*&^%$@!?:;<>~`-]*$/

function normalizeFreeText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw

    .replace(/[\x00-\x1F\x7F-\x9F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim()

  if (JUNK_ONLY.test(cleaned)) return undefined
  return cleaned
}

export function normalizeBillingZip(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.trim().replace(/[^A-Za-z0-9 -]/g, '').trim().slice(0, MAX_LEN.zip).trim()

  if (!/[A-Za-z0-9]/.test(cleaned)) return undefined
  return cleaned
}

export function normalizeBillingStreet(raw: unknown): string | undefined {
  return normalizeFreeText(raw, MAX_LEN.address)
}

export function normalizeBillingCity(raw: unknown): string | undefined {
  return normalizeFreeText(raw, MAX_LEN.city)
}

export function normalizeBillingState(raw: unknown): string | undefined {
  return normalizeFreeText(raw, MAX_LEN.state)
}

export function normalizeBillingCountry(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const code = raw.trim().toUpperCase()
  if (code.length !== 2 || !ALLOWED_ALPHA2.has(code)) return undefined
  return code
}

export function buildBillTo(input: {
  billingStreet?: unknown
  billingCity?: unknown
  billingState?: unknown
  billingZip?: unknown
  billingCountry?: unknown
}): {
  address?: string
  city?: string
  state?: string
  zip?: string
  country?: string
} | undefined {

  const killRaw = String(process.env.AUTHNET_AVS_BILLTO_ENABLED ?? '').trim().toLowerCase()
  if (killRaw === 'false' || killRaw === '0' || killRaw === 'off' || killRaw === 'no') {
    return undefined
  }

  const address = normalizeBillingStreet(input?.billingStreet)
  const city = normalizeBillingCity(input?.billingCity)
  const state = normalizeBillingState(input?.billingState)
  const zip = normalizeBillingZip(input?.billingZip)
  const country = normalizeBillingCountry(input?.billingCountry)

  if (!zip) return undefined

  return {
    ...(address ? { address } : {}),
    ...(city ? { city } : {}),
    ...(state ? { state } : {}),
    zip,
    ...(country ? { country } : {}),
  }
}
