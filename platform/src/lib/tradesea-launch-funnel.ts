export const TRADESEA_LAUNCH_EVENT_TYPES = [
  'impression',
  'coming_soon_click',
  'waitlist_conversion',
] as const

export type TradeseaLaunchEventType = (typeof TRADESEA_LAUNCH_EVENT_TYPES)[number]

export const TRADESEA_LAUNCH_SURFACES = [
  'home_platforms',
  'home_pricing',
  'home_v2_pricing',
  'home_v3_pricing',
  'accounts_catalog',
  'tradesea_landing',
  'rules',
  'checkout_v4',
  'dashboard_checkout',
] as const

export type TradeseaLaunchSurface = (typeof TRADESEA_LAUNCH_SURFACES)[number]

export const TRADESEA_LAUNCH_PLACEMENTS = [
  'platform_card',
  'platform_option',
  'pricing_card',
  'hero_cta',
  'info_link',
  'pricing_cta',
  'waitlist_form',
] as const

export type TradeseaLaunchPlacement = (typeof TRADESEA_LAUNCH_PLACEMENTS)[number]

export const TRADESEA_LAUNCH_ACCOUNT_SIZES = ['25k', '50k', '100k', '150k'] as const

export type TradeseaLaunchAccountSize = (typeof TRADESEA_LAUNCH_ACCOUNT_SIZES)[number]

export interface TradeseaLaunchMetadata {
  placement?: TradeseaLaunchPlacement
  accountSize?: TradeseaLaunchAccountSize
}

export interface TradeseaLaunchEvent {
  eventType: TradeseaLaunchEventType
  surface: TradeseaLaunchSurface
  sessionId: string
  metadata?: TradeseaLaunchMetadata
}

export type TradeseaLaunchEventInput = Omit<TradeseaLaunchEvent, 'sessionId'>

const EVENT_TYPES = new Set<string>(TRADESEA_LAUNCH_EVENT_TYPES)
const SURFACES = new Set<string>(TRADESEA_LAUNCH_SURFACES)
const PLACEMENTS = new Set<string>(TRADESEA_LAUNCH_PLACEMENTS)
const ACCOUNT_SIZES = new Set<string>(TRADESEA_LAUNCH_ACCOUNT_SIZES)

export const TRADESEA_LAUNCH_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseTradeseaLaunchEvent(value: unknown): TradeseaLaunchEvent | null {
  if (!isRecord(value)) return null

  const eventType = typeof value.eventType === 'string' ? value.eventType : ''
  const surface = typeof value.surface === 'string' ? value.surface : ''
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId : ''

  if (!EVENT_TYPES.has(eventType)) return null
  if (!SURFACES.has(surface)) return null
  if (!TRADESEA_LAUNCH_SESSION_ID_PATTERN.test(sessionId)) return null

  const metadataInput = isRecord(value.metadata) ? value.metadata : null
  const placement =
    metadataInput && typeof metadataInput.placement === 'string'
      && PLACEMENTS.has(metadataInput.placement)
      ? (metadataInput.placement as TradeseaLaunchPlacement)
      : undefined
  const accountSize =
    metadataInput && typeof metadataInput.accountSize === 'string'
      && ACCOUNT_SIZES.has(metadataInput.accountSize)
      ? (metadataInput.accountSize as TradeseaLaunchAccountSize)
      : undefined

  const metadata =
    placement || accountSize
      ? {
          ...(placement ? { placement } : {}),
          ...(accountSize ? { accountSize } : {}),
        }
      : undefined

  return {
    eventType: eventType as TradeseaLaunchEventType,
    surface: surface as TradeseaLaunchSurface,
    sessionId,
    ...(metadata ? { metadata } : {}),
  }
}
