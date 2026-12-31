import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

async function handleCallback(_request: NextRequest) {
  console.log('[InstaSettle Webhook] Received after rail retirement — ignored.')
  return NextResponse.json({ ok: true, disabled: true })
}

export async function GET(request: NextRequest) {
  return handleCallback(request)
}

export async function POST(request: NextRequest) {
  return handleCallback(request)
}
