import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getAffiliatePaymentMethod,
  upsertAffiliatePaymentMethod,
} from '@/lib/db'
import {
  encryptAffiliateField,
  maskTail4,
} from '@/lib/affiliate-payment-crypto'
import { WISE_SUPPORTED_CURRENCIES } from '@/lib/wise-supported-currencies'

export const dynamic = 'force-dynamic'

const ROUTING_NUMBER_REGEX = /^\d{9}$/
const COUNTRY_REGEX = /^[A-Z]{2}$/
const US_POSTAL_REGEX = /^\d{5}(-\d{4})?$/
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const VALID_ACH_ACCOUNT_TYPES = new Set(['checking', 'savings'])

type SafePaymentMethod = {

  method: 'ach' | 'international_wire' | 'wise'
  accountHolderName: string | null
  bankName: string | null
  routingNumber: string | null
  accountNumberMask: string | null
  accountType: string | null
  swiftBic: string | null
  ibanMask: string | null
  bankCountry: string | null

  wiseEmail: string | null
  wiseCurrency: string | null
  wiseCountry: string | null
  addressLine1: string | null
  addressLine2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  country: string | null
  updatedAt: string | null
}

function toSafe(row: Awaited<ReturnType<typeof getAffiliatePaymentMethod>>): SafePaymentMethod | null {
  if (!row) return null
  return {
    method: row.method,
    accountHolderName: row.accountHolderName,
    bankName: row.bankName,
    routingNumber: row.routingNumber,
    accountNumberMask: maskTail4(row.accountNumberEnc),
    accountType: row.accountType,
    swiftBic: row.swiftBic,
    ibanMask: maskTail4(row.ibanEnc),
    bankCountry: row.bankCountry,
    wiseEmail: row.wiseEmail,
    wiseCurrency: row.wiseCurrency,
    wiseCountry: row.wiseCountry,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country,
    updatedAt: row.updatedAt,
  }
}

async function authedUserId(request: NextRequest): Promise<string | null> {
  const token = request.cookies.get('token')?.value
  if (!token) return null
  const payload = verifyToken(token)
  return payload?.userId || null
}

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const userId = await authedUserId(request)
    if (!userId) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const row = await getAffiliatePaymentMethod(userId)
    return NextResponse.json({ paymentMethod: toSafe(row) })
  } catch (err: any) {
    console.error('[affiliate/payment-method GET] error:', err?.message)
    return NextResponse.json({ error: 'Failed to load payment method' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    await ensureSchema()
    const userId = await authedUserId(request)
    if (!userId) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const body = await request.json().catch(() => ({}))
    const method = String(body?.method ?? '').toLowerCase()

    if (method === 'international_wire') {
      return NextResponse.json(
        { error: 'International wire is no longer available — use Wise instead.' },
        { status: 400 },
      )
    }
    if (method !== 'ach' && method !== 'wise') {
      return NextResponse.json({ error: 'method must be "ach" or "wise"' }, { status: 400 })
    }

    const accountHolderName = String(body?.accountHolderName ?? '').trim()
    if (!accountHolderName || accountHolderName.length > 255) {
      return NextResponse.json({ error: 'Account holder name is required' }, { status: 400 })
    }
    const bankName = body?.bankName != null ? String(body.bankName).trim().slice(0, 255) : null

    const addressLine1 = String(body?.addressLine1 ?? '').trim()
    if (!addressLine1 || addressLine1.length > 255) {
      return NextResponse.json({ error: 'Address line 1 is required' }, { status: 400 })
    }
    const addressLine2 = body?.addressLine2 != null ? String(body.addressLine2).trim().slice(0, 255) : null
    const city = String(body?.city ?? '').trim()
    if (!city) return NextResponse.json({ error: 'City is required' }, { status: 400 })
    const state = body?.state != null ? String(body.state).trim().slice(0, 128) : null
    const postalCode = String(body?.postalCode ?? '').trim()
    if (!postalCode) return NextResponse.json({ error: 'Postal code is required' }, { status: 400 })
    const country = String(body?.country ?? '').trim().toUpperCase()
    if (!COUNTRY_REGEX.test(country)) {
      return NextResponse.json({ error: 'Country must be a 2-letter ISO code' }, { status: 400 })
    }
    if (country === 'US' && !US_POSTAL_REGEX.test(postalCode)) {
      return NextResponse.json({ error: 'US postal code must be 5 digits (or 5+4)' }, { status: 400 })
    }

    let routingNumber: string | null = null
    let accountNumberPlain: string | null = null
    let accountType: string | null = null
    let swiftBic: string | null = null
    let ibanPlain: string | null = null
    let bankCountry: string | null = null
    let wiseEmail: string | null = null
    let wiseCurrency: string | null = null
    let wiseCountry: string | null = null

    if (method === 'wise') {

      wiseEmail = String(body?.wiseEmail ?? '').trim().toLowerCase()
      if (!wiseEmail || wiseEmail.length > 254 || !EMAIL_REGEX.test(wiseEmail)) {
        return NextResponse.json({ error: 'A valid Wise login email is required' }, { status: 400 })
      }
      wiseCurrency = String(body?.wiseCurrency ?? '').trim().toUpperCase()
      if (!WISE_SUPPORTED_CURRENCIES.has(wiseCurrency)) {
        return NextResponse.json({ error: 'Unsupported Wise receive currency — pick one from the dropdown' }, { status: 400 })
      }
      wiseCountry = String(body?.wiseCountry ?? '').trim()
      if (!wiseCountry || wiseCountry.length > 80) {
        return NextResponse.json({ error: 'Country is required for Wise transfers' }, { status: 400 })
      }
    } else if (method === 'ach') {
      routingNumber = String(body?.routingNumber ?? '').replace(/\D/g, '')
      if (!ROUTING_NUMBER_REGEX.test(routingNumber)) {
        return NextResponse.json({ error: 'Routing number must be exactly 9 digits' }, { status: 400 })
      }
      accountNumberPlain = String(body?.accountNumber ?? '').replace(/\s+/g, '')

      if (accountNumberPlain.length < 4 || accountNumberPlain.length > 17) {
        return NextResponse.json({ error: 'ACH account number must be 4–17 digits' }, { status: 400 })
      }
      if (!/^\d+$/.test(accountNumberPlain)) {
        return NextResponse.json({ error: 'ACH account number must be digits only' }, { status: 400 })
      }
      accountType = String(body?.accountType ?? '').toLowerCase()
      if (!VALID_ACH_ACCOUNT_TYPES.has(accountType)) {
        return NextResponse.json({ error: 'Account type must be checking or savings' }, { status: 400 })
      }
    }

    const accountNumberEnc = encryptAffiliateField(accountNumberPlain)
    const ibanEnc = encryptAffiliateField(ibanPlain)

    const saved = await upsertAffiliatePaymentMethod({
      userId,
      method,
      accountHolderName,
      bankName,
      routingNumber,
      accountNumberEnc,
      accountType,
      swiftBic,
      ibanEnc,
      bankCountry,
      wiseEmail,
      wiseCurrency,
      wiseCountry,
      addressLine1,
      addressLine2,
      city,
      state,
      postalCode,
      country,
    })
    if (!saved) {
      return NextResponse.json({ error: 'Failed to save payment method' }, { status: 500 })
    }
    return NextResponse.json({ paymentMethod: toSafe(saved) })
  } catch (err: any) {
    console.error('[affiliate/payment-method PUT] error:', err?.message)
    return NextResponse.json({ error: 'Failed to save payment method' }, { status: 500 })
  }
}
