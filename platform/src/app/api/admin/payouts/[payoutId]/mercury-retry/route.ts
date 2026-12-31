import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function POST() {
  return NextResponse.json({
    error:
      'Manual Mercury payout retries are permanently retired. Automatic callback/reconciliation and the original durable dispatch command own recovery.',
    code: 'manual_payout_retry_retired',
  }, { status: 410 })
}
