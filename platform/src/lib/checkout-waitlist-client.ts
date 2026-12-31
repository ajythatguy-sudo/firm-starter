export const CHECKOUT_WAITLIST_ENDPOINT = '/api/notify-me'
export const CHECKOUT_WAITLIST_RETRY_ERROR =
  'Waitlist temporarily unavailable. Please try again.'

export type CheckoutWaitlistResult =
  | { ok: true }
  | { ok: false; error: string }

type CheckoutWaitlistFetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Pick<Response, 'ok' | 'json'>>

function defaultFetcher(): CheckoutWaitlistFetcher | null {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return null
  return window.fetch.bind(window) as CheckoutWaitlistFetcher
}

export async function joinCheckoutAvailabilityWaitlist(
  email: string,
  fetcher: CheckoutWaitlistFetcher | null = defaultFetcher(),
): Promise<CheckoutWaitlistResult> {
  if (!fetcher) return { ok: false, error: CHECKOUT_WAITLIST_RETRY_ERROR }

  try {
    const response = await fetcher(CHECKOUT_WAITLIST_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: email.trim(),
        category: 'checkout',
      }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    const body = await response.json().catch(() => null) as { ok?: boolean } | null

    if (!response.ok || body?.ok !== true) {
      return { ok: false, error: CHECKOUT_WAITLIST_RETRY_ERROR }
    }

    return { ok: true }
  } catch {
    return { ok: false, error: CHECKOUT_WAITLIST_RETRY_ERROR }
  }
}
