const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const PHONE_RE = /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\w)/g
const PAYMENT_ID_RE = /\b(?:txn|ord|order|ch|pi|sub|cus|ws|in|inv|seti|src|tok|cs|prod|price|coupon|prom)_[A-Za-z0-9]{8,}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const IPV4_RE = /\b(?:25[0-5]|2[0-4]\d|[01]?\d{1,2})(?:\.(?:25[0-5]|2[0-4]\d|[01]?\d{1,2})){3}\b/g
const IPV6_RE = /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b/g
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g
const BEARER_RE = /(Authorization:\s*Bearer\s+)([A-Za-z0-9._~+/=-]+)/gi
const HEX_TOKEN_RE = /\b[a-f0-9]{32,}\b/gi
const BASE64ISH_RE = /\b[A-Za-z0-9+/=_-]{40,}\b/g

const NEVER_REDACT: RegExp[] = [

  /^dpl_/,
]

function looksLikeCardNumber(match: string): boolean {
  const digits = match.replace(/\D/g, '')
  if (digits.length < 13 || digits.length > 19) return false

  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

function isWhitelisted(s: string): boolean {
  return NEVER_REDACT.some(re => re.test(s))
}

export function redactPii(input: string): string {
  if (!input) return input
  let out = input

  out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]')
  out = out.replace(PAYMENT_ID_RE, '[REDACTED_PAYMENT_ID]')
  out = out.replace(JWT_RE, '[REDACTED_JWT]')
  out = out.replace(BEARER_RE, '$1[REDACTED_TOKEN]')
  out = out.replace(IPV4_RE, '[REDACTED_IP]')
  out = out.replace(IPV6_RE, '[REDACTED_IP]')
  out = out.replace(CARD_RE, m => (looksLikeCardNumber(m) ? '[REDACTED_CARD]' : m))
  out = out.replace(PHONE_RE, '[REDACTED_PHONE]')
  out = out.replace(HEX_TOKEN_RE, m => (isWhitelisted(m) ? m : '[REDACTED_TOKEN]'))
  out = out.replace(BASE64ISH_RE, m => (isWhitelisted(m) ? m : '[REDACTED_TOKEN]'))

  return out
}

export function redactPiiDeep<T>(value: T): T {
  if (value == null) return value
  if (typeof value === 'string') return redactPii(value) as unknown as T
  if (Array.isArray(value)) {
    return value.map(redactPiiDeep) as unknown as T
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactPiiDeep(v)
    }
    return out as unknown as T
  }
  return value
}
