import crypto from 'crypto'

const GRAPH_VERSION = process.env.META_CAPI_API_VERSION || 'v21.0'

const sha256 = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

const hashEmail = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase()) : undefined

const hashPhone = (v?: string | null): string | undefined => {
  if (!v) return undefined
  const d = String(v).replace(/[^0-9]/g, '').replace(/^0+/, '')
  return d ? sha256(d) : undefined
}

const hashName = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase()) : undefined

const hashCity = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase().replace(/[^a-z]/g, '')) : undefined

const hashState = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase().replace(/[^a-z]/g, '')) : undefined

const hashZip = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase().split('-')[0]) : undefined

const hashCountry = (v?: string | null): string | undefined =>
  v ? sha256(String(v).trim().toLowerCase()) : undefined

const hashExternalId = (v?: string | number | null): string | undefined =>
  v === undefined || v === null ? undefined : sha256(String(v).trim().toLowerCase())

const arr = <T,>(x: T | undefined): T[] | undefined => (x === undefined ? undefined : [x])

export interface CapiUserData {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
  country?: string | null
  userId?: string | number | null

  clientIp?: string | null
  clientUserAgent?: string | null
  fbp?: string | null
  fbc?: string | null
}

export function buildUserData(u: CapiUserData = {}): Record<string, unknown> {
  const ud: Record<string, unknown> = {
    em: arr(hashEmail(u.email)),
    ph: arr(hashPhone(u.phone)),
    fn: arr(hashName(u.firstName)),
    ln: arr(hashName(u.lastName)),
    ct: arr(hashCity(u.city)),
    st: arr(hashState(u.state)),
    zp: arr(hashZip(u.zip)),
    country: arr(hashCountry(u.country)),
    external_id: arr(hashExternalId(u.userId)),

    client_ip_address: u.clientIp || undefined,
    client_user_agent: u.clientUserAgent || undefined,
    fbp: u.fbp || undefined,
    fbc: u.fbc || undefined,
  }
  Object.keys(ud).forEach((k) => ud[k] === undefined && delete ud[k])
  return ud
}

export interface CapiPurchaseOrder {
  value: number
  currency: string
  eventId: string
  contentIds?: string[]
  contentType?: string
  orderId?: string
}

export interface CapiEvent {
  event_name: 'Purchase'
  event_time: number
  event_id: string
  action_source: 'website'
  event_source_url?: string
  user_data: Record<string, unknown>
  custom_data: Record<string, unknown>
}

export function buildPurchaseEvent({
  order,
  user,
  eventSourceUrl,
  eventTimeUnix,
}: {
  order: CapiPurchaseOrder
  user?: CapiUserData
  eventSourceUrl?: string
  eventTimeUnix?: number
}): CapiEvent {
  if (!order || order.value == null) throw new Error('order.value is required')
  if (!order.currency) throw new Error('order.currency is required')
  if (!order.eventId) throw new Error('order.eventId (dedup key) is required')

  const event: CapiEvent = {
    event_name: 'Purchase',
    event_time: eventTimeUnix || Math.floor(Date.now() / 1000),
    event_id: String(order.eventId),
    action_source: 'website',
    user_data: buildUserData(user),
    custom_data: {
      value: Number(order.value),
      currency: String(order.currency).toUpperCase(),
      content_ids: order.contentIds || undefined,
      content_type: order.contentType || 'product',
      order_id: order.orderId || undefined,
    },
  }
  if (eventSourceUrl) event.event_source_url = eventSourceUrl
  Object.keys(event.custom_data).forEach(
    (k) => event.custom_data[k] === undefined && delete event.custom_data[k],
  )
  return event
}

export async function sendEvents(
  events: CapiEvent[],
  opts: { pixelId?: string; accessToken?: string; testEventCode?: string } = {},
): Promise<{ status: number; body: any }> {
  const pixelId = opts.pixelId || process.env.META_PIXEL_ID
  const accessToken = opts.accessToken || process.env.META_CAPI_ACCESS_TOKEN
  if (!pixelId) throw new Error('pixelId / META_PIXEL_ID required')
  if (!accessToken) throw new Error('accessToken / META_CAPI_ACCESS_TOKEN required')

  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events?access_token=${encodeURIComponent(accessToken)}`
  const body: { data: CapiEvent[]; test_event_code?: string } = { data: events }
  const testEventCode = opts.testEventCode ?? process.env.META_TEST_EVENT_CODE
  if (testEventCode) body.test_event_code = testEventCode

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, body: json }
}

const EVENT_SOURCE_URL = `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/dashboard/checkout/complete`

export async function sendPurchaseEvent({
  order,
  user,
}: {
  order: CapiPurchaseOrder
  user?: CapiUserData
}): Promise<{ ok: boolean; status: number; skipped?: boolean }> {
  try {
    if (!process.env.META_CAPI_ACCESS_TOKEN || !process.env.META_PIXEL_ID) {

      return { ok: false, status: 0, skipped: true }
    }
    const event = buildPurchaseEvent({ order, user, eventSourceUrl: EVENT_SOURCE_URL })
    const { status, body } = await sendEvents([event])
    const ok = status >= 200 && status < 300 && (body?.events_received ?? 0) >= 1
    if (!ok) {
      console.error('[MetaCAPI] Purchase send returned non-OK', {
        orderId: order.orderId ?? order.eventId,
        status,
        body,
      })
    } else {
      console.log('[MetaCAPI] Purchase sent', {
        orderId: order.orderId ?? order.eventId,
        status,
        eventsReceived: body?.events_received,
      })
    }
    return { ok, status }
  } catch (err: any) {

    console.error('[MetaCAPI] Purchase send threw (swallowed):', err?.message ?? err)
    return { ok: false, status: 0 }
  }
}
