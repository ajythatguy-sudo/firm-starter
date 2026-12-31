import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { runRithmicPoll } from '@/lib/rithmic/poll'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

export async function GET(request: NextRequest) {
  const t0 = Date.now()
  if (!verifyCronAuth(request)) {
    console.warn('[api/cron/rithmic-poll] unauthorized')
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  console.log('[api/cron/rithmic-poll] tick start')

  try {
    const result = await runRithmicPoll()
    console.log(`[api/cron/rithmic-poll] tick done scanned=${result.scanned} processed=${result.processed} rejected=${result.rejected} stillPending=${result.stillPending} errors=${result.errors.length} totalMs=${Date.now() - t0}`)
    return NextResponse.json({ ok: true, ...result })
  } catch (err: any) {
    console.error(`[api/cron/rithmic-poll] FAILED totalMs=${Date.now() - t0}: ${err?.message || err}`, err?.stack || '')

    return NextResponse.json({ ok: false, error: err?.message || 'unknown' })
  }
}
