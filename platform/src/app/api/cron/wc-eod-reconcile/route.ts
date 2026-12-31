import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema } from '@/lib/db'
import { contractSpecFor } from '@/lib/futures-contract-specs'
import {
  createEodReconcileDeps,
  defaultEodReportDate,
  reconcileEodDay,
} from '@/lib/wc-eod-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const BLACKOUT_ALERT_THRESHOLD = 20

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const requested = request.nextUrl.searchParams.get('date')
  const date = requested ?? defaultEodReportDate()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ ok: false, error: 'date must be YYYY-MM-DD' }, { status: 400 })
  }
  const dryRun = request.nextUrl.searchParams.get('dryRun') === '1'

  try {
    await ensureSchema()
    const result = await reconcileEodDay(date, {
      deps: createEodReconcileDeps(),
      contractSpecFor,
      dryRun,
    })

    console.log("Application diagnostic [wc-eod-reconcile/route.ts:36]"
    )

    if (!result.dryRun) {
      const { recordWcEodReconcileRun, persistWcEodAccountCoverage } = await import('@/lib/db')

      let coverageOk = true
      if (!result.truncated && result.accountCoverage.length > 0) {
        coverageOk = await persistWcEodAccountCoverage(result.date, result.accountCoverage)
          .catch(e => { console.warn('[cron/wc-eod-reconcile] coverage write failed:', e?.message); return false })
      }
      await recordWcEodReconcileRun({
        reportDate: result.date,
        outcome: result.truncated
          ? 'truncated'
          : (result.errors.length > 0 || !coverageOk ? 'error' : 'ok'),
        reportRows: result.reportRows,
        accountsOwned: result.accountsOwned,
        accountsInReport: result.accountsInReport,
        inserted: result.inserted,
        insertAttempted: result.insertAttempted,
        quarantineResolved: result.quarantineResolved,
        skippedByReason: result.skippedByReason,
        truncated: result.truncated,
        errors: result.errors,
      }).catch(e => console.warn('[cron/wc-eod-reconcile] run-ledger write failed:', e?.message))
    }

    if (result.inserted > BLACKOUT_ALERT_THRESHOLD || result.truncated) {
      try {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({
          key: `wc-eod-blackout:${result.date}`,
          title: 'WealthCharts stream blackout detected (EOD reconciliation)',
          body: `The ${result.date} EOD report held ${result.inserted} fills the live stream `
            + 'never delivered. Those accounts\' ledgers were incomplete until this run; '
            + 'check consumer health and re-evaluate any payout whose cycle covers this date.',
          context: {
            date: result.date,
            inserted: result.inserted,
            insert_attempted: result.insertAttempted,
            truncated: result.truncated ? 'yes' : 'no',
            ambiguous_open_pairing: result.skippedByReason.ambiguous_open_pairing ?? 0,
            quarantine_resolved: result.quarantineResolved,
          },
        })
      } catch (alertErr: any) {
        console.warn('[cron/wc-eod-reconcile] ops alert failed:', alertErr?.message)
      }
    }

    return NextResponse.json({
      ok: true,
      date: result.date,
      inserted: result.inserted,
      skippedByReason: result.skippedByReason,
      quarantineResolved: result.quarantineResolved,
      details: result,
    })
  } catch (err: any) {

    console.error(`[cron/wc-eod-reconcile] date=${date} failed:`, err?.message)

    let recoveryOutcome: 'retention_expired' | 'vendor_error' | null = null
    if (!dryRun) {
      try {
        const { recordWcEodReconcileRun } = await import('@/lib/db')
        const reportDateMs = Date.parse(`${date}T00:00:00.000Z`)
        const olderThanRetentionGuard =
          Number.isFinite(reportDateMs)
          && Date.now() - reportDateMs >= 30 * 24 * 60 * 60_000
        const vendorExplicitlyHasNoReport =
          /\bHTTP (404|410)\b/.test(String(err?.message ?? ''))
        const outcome =
          olderThanRetentionGuard && vendorExplicitlyHasNoReport
            ? 'retention_expired' as const
            : 'vendor_error' as const
        recoveryOutcome = outcome
        await recordWcEodReconcileRun({
          reportDate: date,
          outcome,
          errors: [String(err?.message ?? 'unknown')],
        })
      } catch (ledgerErr: any) {
        console.warn('[cron/wc-eod-reconcile] failure-ledger write failed:', ledgerErr?.message)
      }
    }
    return NextResponse.json({
      ok: false,
      date,
      error: err?.message ?? 'unknown',

      recoveryOutcome,
      inserted: 0,
      skippedByReason: {},
      quarantineResolved: 0,
    })
  }
}
