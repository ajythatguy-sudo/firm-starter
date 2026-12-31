import {
  parseTradeseaLaunchEvent,
  TRADESEA_LAUNCH_SESSION_ID_PATTERN,
  type TradeseaLaunchEventInput,
  type TradeseaLaunchEvent,
  type TradeseaLaunchMetadata,
  type TradeseaLaunchSurface,
} from '@/lib/tradesea-launch-funnel'

export const TRADESEA_LAUNCH_EVENT_ENDPOINT = '/api/tradesea-launch-event'

const SESSION_STORAGE_KEY = 'pilot:tradesea-launch-session'
const IMPRESSION_STORAGE_PREFIX = 'pilot:tradesea-impression:'

type BrowserStorage = Pick<Storage, 'getItem' | 'setItem'>
type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Pick<Response, 'ok'>>

export interface TradeseaLaunchClientDependencies {
  fetch?: Fetcher
  storage?: BrowserStorage | null
  randomUUID?: () => string
}

let memorySessionId: string | null = null
const memoryImpressionMarkers = new Set<string>()
const inFlightImpressionMarkers = new Set<string>()

function analyticsConsentDenied(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window as typeof window & {
      __pilotConsent?: { analytics?: 'granted' | 'denied' }
    }
  ).__pilotConsent?.analytics === 'denied'
}

function browserStorage(): BrowserStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function browserFetch(): Fetcher | null {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return null
  return window.fetch.bind(window) as Fetcher
}

function makeSessionId(randomUUID?: () => string): string | null {
  const uuid =
    randomUUID
    ?? (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? () => crypto.randomUUID()
      : null)

  if (uuid) {
    try {
      const value = uuid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
      if (TRADESEA_LAUNCH_SESSION_ID_PATTERN.test(value)) return value
    } catch {

    }
  }

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(
      bytes,
      (byte) => byte.toString(16).padStart(2, '0'),
    )
    return [
      hex.slice(0, 4).join(''),
      hex.slice(4, 6).join(''),
      hex.slice(6, 8).join(''),
      hex.slice(8, 10).join(''),
      hex.slice(10, 16).join(''),
    ].join('-')
  }

  return null
}

export function getTradeseaLaunchSessionId(
  dependencies: TradeseaLaunchClientDependencies = {},
): string | null {
  const storage = dependencies.storage === undefined ? browserStorage() : dependencies.storage

  try {
    const existing = storage?.getItem(SESSION_STORAGE_KEY)
    if (existing && parseTradeseaLaunchEvent({
      eventType: 'impression',
      surface: 'tradesea_landing',
      sessionId: existing,
    })) {
      memorySessionId = existing
      return existing
    }
  } catch {

  }

  if (!memorySessionId) memorySessionId = makeSessionId(dependencies.randomUUID)
  if (!memorySessionId) return null

  try {
    storage?.setItem(SESSION_STORAGE_KEY, memorySessionId)
  } catch {

  }

  return memorySessionId
}

function sendTradeseaLaunchEvent(
  event: TradeseaLaunchEventInput,
  dependencies: TradeseaLaunchClientDependencies = {},
): Promise<boolean> | null {

  if (analyticsConsentDenied()) return null

  const fetcher = dependencies.fetch ?? browserFetch()
  if (!fetcher) return null

  const sessionId = getTradeseaLaunchSessionId(dependencies)
  if (!sessionId) return null

  const payload: TradeseaLaunchEvent | null = parseTradeseaLaunchEvent({
    ...event,
    sessionId,
  })
  if (!payload) return null

  try {
    return Promise.resolve(fetcher(TRADESEA_LAUNCH_EVENT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,

      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    }))
      .then((response) => response.ok)
      .catch(() => false)
  } catch {

    return Promise.resolve(false)
  }
}

export function trackTradeseaLaunchEvent(
  event: TradeseaLaunchEventInput,
  dependencies: TradeseaLaunchClientDependencies = {},
): void {
  void sendTradeseaLaunchEvent(event, dependencies)
}

export function trackTradeseaComingSoonClick(
  surface: TradeseaLaunchSurface,
  metadata: TradeseaLaunchMetadata = {},
  dependencies: TradeseaLaunchClientDependencies = {},
): void {
  trackTradeseaLaunchEvent(
    { eventType: 'coming_soon_click', surface, metadata },
    dependencies,
  )
}

export function trackTradeseaLaunchImpression(
  surface: TradeseaLaunchSurface,
  metadata: TradeseaLaunchMetadata = {},
  dependencies: TradeseaLaunchClientDependencies = {},
): void {

  if (analyticsConsentDenied()) return

  const storage = dependencies.storage === undefined ? browserStorage() : dependencies.storage
  const marker = `${IMPRESSION_STORAGE_PREFIX}${surface}:${metadata.placement ?? 'surface'}`

  if (
    memoryImpressionMarkers.has(marker)
    || inFlightImpressionMarkers.has(marker)
  ) {
    return
  }
  try {
    if (storage?.getItem(marker) === '1') return
  } catch {

  }

  const request = sendTradeseaLaunchEvent(
    { eventType: 'impression', surface, metadata },
    dependencies,
  )
  if (!request) return

  inFlightImpressionMarkers.add(marker)
  void request
    .then((acknowledged) => {
      if (!acknowledged) return
      memoryImpressionMarkers.add(marker)
      try {
        storage?.setItem(marker, '1')
      } catch {

      }
    })
    .finally(() => {
      inFlightImpressionMarkers.delete(marker)
    })
}

export function resetTradeseaLaunchClientForTests(): void {
  memorySessionId = null
  memoryImpressionMarkers.clear()
  inFlightImpressionMarkers.clear()
}
