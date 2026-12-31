import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { requireAdmin } from '@/lib/admin-auth'
import {
  WC_EQUITY_RESET_ADMIN_COMMIT_ACK,
  previewWealthchartsEquityResetReconciliation,
  publicWcEquityResetReconcilePreview,
  reconcileWealthchartsEquityResetMarkers,
} from '@/lib/wealthcharts-equity-reset-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyPayout = request.nextUrl.searchParams.get('payout')?.trim() || null

  if (!commit) {
    const preview = publicWcEquityResetReconcilePreview(
      await previewWealthchartsEquityResetReconciliation({ payoutId: onlyPayout }),
    )
    return NextResponse.json({ ok: true, mode: 'dry_run', ...preview })
  }
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response
  const reviewAcknowledgement = request.nextUrl.searchParams.get('ack')
  if (!onlyPayout || reviewAcknowledgement !== WC_EQUITY_RESET_ADMIN_COMMIT_ACK) {
    return NextResponse.json({
      ok: false,
      error: 'Commit requires one exact payout id and explicit provider/quarantine evidence-review acknowledgement',
      requiredAck: WC_EQUITY_RESET_ADMIN_COMMIT_ACK,
    }, { status: 400 })
  }
  const reconciliation = await reconcileWealthchartsEquityResetMarkers({
    payoutId: onlyPayout,
    actor: { id: gate.user.id, email: gate.user.email },
  })
  return NextResponse.json({
    ok: true,
    mode: 'commit',
    preview: publicWcEquityResetReconcilePreview(reconciliation.preview),
    results: reconciliation.results.map((result) => ({
      payoutId: result.payoutId,
      outcome: result.outcome,
    })),
  })
}
