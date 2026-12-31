import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const date = request.nextUrl.searchParams.get('date') || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: 'date=YYYY-MM-DD required' }, { status: 400 })
  }

  const base = (process.env.WEALTHCHARTS_API_BASE || '').replace(/\/+$/, '')
  const key = process.env.WEALTHCHARTS_API_KEY || ''
  if (!base || !key) {
    return NextResponse.json({ error: 'WealthCharts env not configured' }, { status: 503 })
  }

  try {
    const res = await fetch(`${base}/v2/vendors/eod-reports/${date}`, {
      headers: { key },
      cache: 'no-store',
    })
    const text = await res.text()
    let body: any = text
    try { body = JSON.parse(text) } catch {   }
    return NextResponse.json({ wcStatus: res.status, body })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'WC fetch failed' }, { status: 502 })
  }
}
