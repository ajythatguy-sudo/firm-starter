import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { getChargebacks } from '@/lib/chargebacks'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const url = new URL(request.url)
    const period = url.searchParams.get('period') || undefined
    const status = url.searchParams.get('status') || undefined
    const { rows } = await getChargebacks({ period, status })
    return NextResponse.json({ chargebacks: rows, count: rows.length })
  } catch (err: any) {
    console.error('[chargebacks] list failed:', err?.message)
    return NextResponse.json({ error: 'Failed to list chargebacks' }, { status: 500 })
  }
}
