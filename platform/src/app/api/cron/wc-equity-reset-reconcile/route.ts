import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  previewWealthchartsEquityResetReconciliation,
  publicWcEquityResetReconcilePreview,
} from '@/lib/wealthcharts-equity-reset-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const preview = publicWcEquityResetReconcilePreview(
      await previewWealthchartsEquityResetReconciliation({ limit: 200 }),
    )
    if (preview.unproven.length > 0) {
      console.error('[wc-equity-reset-reconcile] ambiguous markers require review:',
        preview.unproven.map(row => ({ payoutId: row.payoutId, reason: row.reason })))
    }
    if (preview.proven.length > 0 || preview.localMarkerRepairs.length > 0) {
      console.error('[wc-equity-reset-reconcile] report-only candidates require explicit admin review:', {
        equityCandidates: preview.proven.map(row => row.payoutId),
        localMarkerCandidates: preview.localMarkerRepairs.map(row => row.payoutId),
      })
    }
    return NextResponse.json({
      ok: true,
      mode: 'report_only',
      writeEnabled: false,
      preview,
      results: [],
    })
  } catch (error: any) {
    console.error('[wc-equity-reset-reconcile] cron failed:', error?.message || error)
    return NextResponse.json({ ok: false, error: error?.message || 'unknown' }, { status: 500 })
  }
}
