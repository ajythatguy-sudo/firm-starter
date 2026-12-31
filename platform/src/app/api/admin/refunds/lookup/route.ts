import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { findOrdersByEmailForRefund } from '@/lib/db'
import { getTransactionDetails } from '@/lib/authnet'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const email = typeof body?.email === 'string' ? body.email.trim() : ''
  if (!email || !email.includes('@')) {
    return NextResponse.json({ error: 'email required' }, { status: 400 })
  }
  const enrich = body?.enrich !== false

  const orders = await findOrdersByEmailForRefund(email)

  const enriched = await Promise.all(
    orders.map(async (o, idx) => {
      if (!enrich || idx >= 10) {
        return { ...o, authnetStatus: null as string | null, cardLast4: null as string | null, authnetAmount: null as number | null, authnetLookupError: null as string | null }
      }
      try {
        const details = await getTransactionDetails(o.authnetTransId)
        return {
          ...o,
          authnetStatus: details.status || null,
          cardLast4: details.cardLast4 || null,
          authnetAmount: typeof details.amount === 'number' ? details.amount : null,
          authnetLookupError: null,
        }
      } catch (err: any) {
        return {
          ...o,
          authnetStatus: null,
          cardLast4: null,
          authnetAmount: null,
          authnetLookupError: err?.message || 'Authnet lookup failed',
        }
      }
    }),
  )

  return NextResponse.json({
    success: true,
    email,
    count: enriched.length,
    orders: enriched,
  })
}
