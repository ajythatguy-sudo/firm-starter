import {
  trackTradeseaLaunchEvent,
  type TradeseaLaunchClientDependencies,
} from '@/lib/tradesea-launch-funnel-client'
import type {
  TradeseaLaunchMetadata,
  TradeseaLaunchSurface,
} from '@/lib/tradesea-launch-funnel'

export const TRADESEA_WAITLIST_ENDPOINT = '/api/notify-me'

export interface TradeseaWaitlistInput {
  email: string
  surface: TradeseaLaunchSurface
  metadata?: TradeseaLaunchMetadata
}

export type TradeseaWaitlistResult =
  | { ok: true }
  | { ok: false; error: string }

type WaitlistFetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Pick<Response, 'ok' | 'json'>>

export interface TradeseaWaitlistDependencies extends TradeseaLaunchClientDependencies {
  waitlistFetch?: WaitlistFetcher
  trackEvent?: typeof trackTradeseaLaunchEvent
}

function defaultWaitlistFetch(): WaitlistFetcher | null {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return null
  return window.fetch.bind(window) as WaitlistFetcher
}

export async function joinTradeseaWaitlist(
  input: TradeseaWaitlistInput,
  dependencies: TradeseaWaitlistDependencies = {},
): Promise<TradeseaWaitlistResult> {
  const fetcher = dependencies.waitlistFetch ?? defaultWaitlistFetch()
  if (!fetcher) return { ok: false, error: 'Waitlist is unavailable. Please try again.' }

  try {
    const response = await fetcher(TRADESEA_WAITLIST_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: input.email.trim(),
        category: 'tradesea',
      }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    const body = await response.json().catch(() => ({})) as {
      ok?: boolean
      error?: string
    }

    if (!response.ok || body.ok !== true) {
      return {
        ok: false,
        error: typeof body.error === 'string' && body.error
          ? body.error
          : 'Could not join the waitlist. Please try again.',
      }
    }

    try {
      const tracker = dependencies.trackEvent ?? trackTradeseaLaunchEvent
      tracker(
        {
          eventType: 'waitlist_conversion',
          surface: input.surface,
          metadata: input.metadata,
        },
        dependencies,
      )
    } catch {

    }

    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not join the waitlist. Please try again.' }
  }
}
