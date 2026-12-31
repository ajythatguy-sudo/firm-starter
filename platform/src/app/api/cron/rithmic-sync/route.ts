import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { runRithmicSync } from '@/lib/rithmic/sync'

export const dynamic = 'force-dynamic'

export const maxDuration = 90

export async function GET(request: NextRequest) {
  const t0 = Date.now()
  if (!verifyCronAuth(request)) {
    console.warn('[api/cron/rithmic-sync] unauthorized')
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  console.log('[api/cron/rithmic-sync] tick start')
  try {
    const result = await runRithmicSync()
    console.log(`[api/cron/rithmic-sync] tick done accounts=${result.accounts} snapshots=${result.snapshotsUpserted} fillsIns=${result.fillsInserted} fillsUpd=${result.fillsUpdated} statusFlips=${result.statusFlips} lifecycle=${result.lifecycleEvents.length} errors=${result.errors.length} totalMs=${Date.now() - t0}`)
    return NextResponse.json({ ok: true, ...result })
  } catch (err: any) {
    console.error(`[api/cron/rithmic-sync] FAILED totalMs=${Date.now() - t0}: ${err?.message || err}`, err?.stack || '')
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' })
  }
}
