import crypto from 'crypto'

const IDENFY_API_KEY = process.env.IDENFY_API_KEY || ''
const IDENFY_API_SECRET = process.env.IDENFY_API_SECRET || ''
const IDENFY_WEBHOOK_SIGNING_KEY = process.env.IDENFY_WEBHOOK_SIGNING_KEY || ''
const IDENFY_API_BASE = process.env.IDENFY_API_BASE || 'https://ivs.idenfy.com/api/v2'

const IDENFY_REDIRECT_BASE = process.env.IDENFY_REDIRECT_BASE || 'https://ivs.idenfy.com/api/v2/redirect'

export function isIdenfyConfigured(): boolean {
  return !!(IDENFY_API_KEY && IDENFY_API_SECRET)
}

function basicAuthHeader(): string {
  return 'Basic ' + Buffer.from(`${IDENFY_API_KEY}:${IDENFY_API_SECRET}`).toString('base64')
}

const COUNTRY_NAME_TO_ISO: Record<string, string> = {
  'united states': 'US', 'united states of america': 'US', 'usa': 'US', 'us': 'US',
  'united kingdom': 'GB', 'great britain': 'GB', 'uk': 'GB', 'england': 'GB',
  'canada': 'CA', 'australia': 'AU', 'india': 'IN', 'philippines': 'PH',
  'germany': 'DE', 'france': 'FR', 'spain': 'ES', 'italy': 'IT',
  'netherlands': 'NL', 'sweden': 'SE', 'norway': 'NO', 'denmark': 'DK',
  'ireland': 'IE', 'new zealand': 'NZ', 'south africa': 'ZA', 'mexico': 'MX',
  'brazil': 'BR', 'argentina': 'AR', 'nigeria': 'NG', 'singapore': 'SG',
  'united arab emirates': 'AE', 'uae': 'AE', 'poland': 'PL', 'portugal': 'PT',
  'switzerland': 'CH', 'austria': 'AT', 'belgium': 'BE', 'japan': 'JP',
}

export function normalizeCountryToIso(raw: string | undefined | null): string | null {
  if (!raw) return null
  const v = raw.trim()
  if (!v) return null

  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase()

  return COUNTRY_NAME_TO_ISO[v.toLowerCase()] || null
}

export interface IdenfySession {
  authToken: string
  scanRef: string
  clientId: string
  redirectUrl: string
  expiryTime: number
}

export function isValidIdenfyClientId(value: string | null | undefined): value is string {
  const id = String(value ?? '').trim()
  return id.length > 0 && id.length <= 100 && /^[\x21-\x7E]+$/.test(id)
}

export function stableIdenfyClientIdForUser(externalUserId: string): string {
  const userId = String(externalUserId ?? '').trim()
  if (!userId) throw new Error('iDenfy client identity requires a user id')
  if (isValidIdenfyClientId(userId)) return userId
  return `rlu_${crypto.createHash('sha256').update(userId).digest('hex')}`
}

export function isIdenfyClientIdForUser(clientId: string, externalUserId: string): boolean {
  const vendorId = String(clientId ?? '').trim()
  const userId = String(externalUserId ?? '').trim()
  if (!isValidIdenfyClientId(vendorId) || !userId) return false
  if (vendorId === stableIdenfyClientIdForUser(userId)) return true
  if (!isValidIdenfyClientId(userId) || !vendorId.startsWith(`${userId}_`)) return false

  return /^[a-z0-9]{8}$/i.test(vendorId.slice(userId.length + 1))
}

export function idenfyExternalRefForUser(externalUserId: string): string | null {
  const value = String(externalUserId ?? '').trim()
  return value.length > 0 && value.length <= 40 && /^[\x21-\x7E]+$/.test(value)
    ? value
    : null
}

export async function createIdenfySession(data: {
  externalUserId: string
  clientId: string
  firstName: string
  lastName: string
  email?: string
  country?: string
  successUrl: string
  errorUrl: string
  unverifiedUrl: string
  callbackUrl: string
  locale?: string
}): Promise<IdenfySession> {
  const clientId = String(data.clientId ?? '').trim()
  if (!isValidIdenfyClientId(clientId)) {
    throw new Error('iDenfy clientId must be 1-100 printable ASCII characters')
  }
  const body: Record<string, any> = {
    clientId,
    firstName: data.firstName,
    lastName: data.lastName,
    successUrl: data.successUrl,
    errorUrl: data.errorUrl,
    unverifiedUrl: data.unverifiedUrl,
    callbackUrl: data.callbackUrl,
    locale: data.locale || 'en',
    expiryTime: 3600,
    sessionLength: 600,
    showInstructions: true,
  }
  const externalRef = idenfyExternalRefForUser(data.externalUserId)

  if (externalRef) body.externalRef = externalRef
  if (data.email) body.email = data.email
  const iso = normalizeCountryToIso(data.country)
  if (iso) body.country = iso

  const res = await fetch(`${IDENFY_API_BASE}/token`, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`iDenfy /token ${res.status}: ${text}`)
  }
  const data2 = await res.json()
  const authToken = data2.authToken
  const scanRef = data2.scanRef
  if (!authToken || !scanRef) {
    throw new Error(`iDenfy /token returned unexpected shape: ${JSON.stringify(data2)}`)
  }
  const returnedClientId = typeof data2.clientId === 'string' && data2.clientId.trim()
    ? data2.clientId.trim()
    : clientId
  if (returnedClientId !== clientId) {
    throw new Error('iDenfy /token returned a different clientId than requested')
  }
  return {
    authToken,
    scanRef,
    clientId: returnedClientId,
    redirectUrl: `${IDENFY_REDIRECT_BASE}?authToken=${encodeURIComponent(authToken)}`,
    expiryTime: data2.expiryTime || 3600,
  }
}

export function verifyIdenfyWebhook(body: string, signature: string): boolean {
  if (!IDENFY_WEBHOOK_SIGNING_KEY) return false
  if (!signature) return false
  try {
    const expected = crypto
      .createHmac('sha256', IDENFY_WEBHOOK_SIGNING_KEY)
      .update(body)
      .digest('hex')
    if (signature.length !== expected.length) return false
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  } catch {
    return false
  }
}

export interface IdenfyWebhookPayload {
  final: boolean
  platform?: string
  status: {
    overall?: string
    autoDocument?: string
    autoFace?: string
    manualDocument?: string
    manualFace?: string
    suspicionReasons?: string[]
    mismatchTags?: string[]
    fraudTags?: string[]
    additionalSteps?: any
  }
  data?: Record<string, any>
  clientId: string
  scanRef: string
  externalRef?: string
}

export function mapIdenfyStatus(overall: string | undefined, final: boolean): string {
  switch ((overall || '').toUpperCase()) {
    case 'APPROVED': return 'approved'
    case 'DENIED': return 'rejected'

    case 'SUSPECTED': return 'in_review'
    case 'REVIEWING': return 'in_review'
    case 'ACTIVE': return 'pending'
    case 'EXPIRED-DELETED': return 'pending'
    case 'DELETED':
    case 'ARCHIVED':
      return 'pending'
    default: return 'in_review'
  }
}

export interface IdenfyDocNumber {
  docNumber: string
  docType: string | null
  issuingCountry: string | null
}

export function extractIdenfyDocNumber(
  data: Record<string, any> | null | undefined,
): IdenfyDocNumber | null {
  if (!data || typeof data !== 'object') return null
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = data[k]
      if (typeof v === 'string' && v.trim().length > 0) return v.trim()
    }
    return null
  }
  const docNumber = pick('docNumber', 'doc_number')
  if (!docNumber) return null
  return {
    docNumber,
    docType: pick('docType', 'doc_type'),
    issuingCountry: pick('docIssuingCountry', 'doc_issuing_country', 'docCountry'),
  }
}

export function summarizeIdenfyRejection(status: IdenfyWebhookPayload['status']): string | null {
  const parts = new Set<string>()
  for (const arr of [status.mismatchTags, status.suspicionReasons, status.fraudTags]) {
    if (Array.isArray(arr)) {
      for (const tag of arr) {
        if (typeof tag === 'string' && tag.trim()) parts.add(tag.trim())
      }
    }
  }
  if (parts.size === 0) return null
  const joined = Array.from(parts).join(', ')
  return joined.length > 500 ? joined.slice(0, 497) + '…' : joined
}

export function canonicalCallbackOrigin(origin: string): string {
  try {
    const u = new URL(origin)
    if (u.hostname === 'example.com') {
      u.hostname = 'www.example.com'

      return u.origin
    }
    return origin
  } catch {

    return origin
  }
}

export interface IdenfySessionStatus {
  scanRef: string
  clientId: string | null
  overall: string | null
  autoDocument: string | null
  autoFace: string | null
  manualDocument: string | null
  manualFace: string | null
  suspicionReasons: string[]
  mismatchTags: string[]
  fraudTags: string[]
}

export async function fetchIdenfySessionStatus(
  scanRef: string,
): Promise<IdenfySessionStatus | null> {
  const ref = String(scanRef ?? '').trim()
  if (!ref || !isIdenfyConfigured()) return null
  const res = await fetch(`${IDENFY_API_BASE}/status`, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ scanRef: ref }),
  })
  if (!res.ok) {

    console.warn(`[iDenfy] /status ${res.status} for scanRef ${ref}`)
    return null
  }
  const body: any = await res.json().catch(() => null)
  if (!body || typeof body !== 'object') return null
  const arr = (v: any): string[] =>
    Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x.trim()) : []
  return {
    scanRef: String(body.scanRef ?? ref),
    clientId: typeof body.clientId === 'string' ? body.clientId : null,
    overall: typeof body.status === 'string' ? body.status : null,
    autoDocument: typeof body.autoDocument === 'string' ? body.autoDocument : null,
    autoFace: typeof body.autoFace === 'string' ? body.autoFace : null,
    manualDocument: typeof body.manualDocument === 'string' ? body.manualDocument : null,
    manualFace: typeof body.manualFace === 'string' ? body.manualFace : null,
    suspicionReasons: arr(body.suspicionReasons),
    mismatchTags: arr(body.mismatchTags),
    fraudTags: arr(body.fraudTags),
  }
}

export async function recoverIdenfyClientIdForUser(
  externalUserId: string,
  scanRef: string,
): Promise<{ clientId: string | null; status: IdenfySessionStatus } | null> {
  const status = await fetchIdenfySessionStatus(scanRef)
  if (!status) return null
  const clientId = String(status?.clientId ?? '').trim()
  return {
    clientId: isIdenfyClientIdForUser(clientId, externalUserId) ? clientId : null,
    status,
  }
}
