import { NextRequest, NextResponse } from 'next/server'
import { recordCheckoutEvent } from '@/lib/db'
import { verifyToken } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const VALID_EVENTS = new Set([
  'page_loaded',
  'size_selected',
  'billing_style_changed',
  'payment_method_selected',
  'promo_applied',
  'card_form_focused',
  'card_submitted',
  'card_failed',
  'card_succeeded',
  'crypto_initiated',
  'crypto_completed',
  'abandon',

  'powerup_viewed',
  'powerup_selected',
  'powerup_purchased',
  'powerup_failed',
])

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({} as any))
    const eventType = typeof body.eventType === 'string' ? body.eventType : ''
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (!eventType || !sessionId) return NextResponse.json({ ok: false })
    if (!VALID_EVENTS.has(eventType)) return NextResponse.json({ ok: false })

    let userId: string | null = null
    const token = request.cookies.get('token')?.value
    if (token) {
      const payload = verifyToken(token)
      if (payload?.userId) userId = payload.userId
    }

    await recordCheckoutEvent({
      sessionId: sessionId.slice(0, 64),
      userId,
      eventType,
      accountSize: typeof body.accountSize === 'string' ? body.accountSize : null,
      billingStyle: typeof body.billingStyle === 'string' ? body.billingStyle : null,
      paymentMethod: typeof body.paymentMethod === 'string' ? body.paymentMethod : null,
      metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : null,
    })

    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[track-checkout-event] error:', err?.message)
    return NextResponse.json({ ok: false }, { status: 200 })
  }
}
