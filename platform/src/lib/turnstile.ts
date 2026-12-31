const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export type TurnstileOutcome =
  | 'pass'
  | 'fail'
  | 'missing'
  | 'error'
  | 'disabled'

export interface TurnstileResult {
  outcome: TurnstileOutcome

  block: boolean
  errorCodes?: string[]
}

function enforcing(): boolean {

  return process.env.TURNSTILE_ENFORCE !== 'false'
}

export async function verifyTurnstile(token: unknown, remoteIp?: string | null): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY

  if (!secret) return { outcome: 'disabled', block: false }

  const t = typeof token === 'string' ? token.trim() : ''

  if (!t || t.length > 2048) {
    return { outcome: 'missing', block: enforcing() }
  }

  const form = new URLSearchParams()
  form.set('secret', secret)
  form.set('response', t)
  if (remoteIp) form.set('remoteip', remoteIp)

  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8_000)
    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout))

    if (!res.ok) {

      console.warn('[turnstile] siteverify HTTP', res.status, '— failing open')
      return { outcome: 'error', block: false }
    }

    const data: any = await res.json().catch(() => null)
    if (!data) return { outcome: 'error', block: false }

    if (data.success === true) return { outcome: 'pass', block: false }

    const codes: string[] = Array.isArray(data['error-codes']) ? data['error-codes'] : []

    const FAIL_OPEN_CODES = new Set([
      'internal-error',
      'missing-input-secret',
      'invalid-input-secret',
      'bad-request',
    ])
    if (codes.some((c) => FAIL_OPEN_CODES.has(c))) {
      console.warn('[turnstile] infra/misconfig soft failure — failing open', codes)
      return { outcome: 'error', block: false, errorCodes: codes }
    }

    console.warn('[turnstile] token verification FAILED', codes)
    return { outcome: 'fail', block: enforcing(), errorCodes: codes }
  } catch (err: any) {

    console.warn('[turnstile] siteverify threw', err?.message, '— failing open')
    return { outcome: 'error', block: false }
  }
}

export function clientIpFrom(request: Request): string | null {
  const h = request.headers
  return (
    h.get('cf-connecting-ip') ||
    h.get('x-real-ip') ||
    (h.get('x-forwarded-for') || '').split(',')[0].trim() ||
    null
  )
}
