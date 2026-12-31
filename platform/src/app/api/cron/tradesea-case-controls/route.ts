import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { runTradeseaCaseControlWorker } from '@/lib/tradesea-case-control-worker'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  try {
    const result = await runTradeseaCaseControlWorker()
    return NextResponse.json({
      ok: result.ready,
      ...result,
      durationMs: Date.now() - startedAt,
    })
  } catch (error: any) {
    console.error(
      '[tradesea-case-controls] worker failed:',
      error?.message || error,
    )
    return NextResponse.json({
      ok: false,
      ready: false,
      error: error?.message || 'unknown worker error',
      durationMs: Date.now() - startedAt,
    })
  }
}
