import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getLinkedAccountsForVolReconcile } from '@/lib/db'
import {
  reconcileLinkedAccount,
  type ReconcileOutcome,
} from '@/lib/vol-account-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const BATCH = 150

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const accounts = await getLinkedAccountsForVolReconcile(BATCH)
    if (accounts.length === 0) {
      return NextResponse.json({
        ok: true,
        scanned: 0,
        corrected: 0,
        driftReported: 0,
        failedSynced: 0,
      })
    }

    const tally: Record<ReconcileOutcome, number> = {
      failed_synced: 0,
      in_sync: 0,
      drift_reported: 0,
      skipped_error: 0,
      skipped_provider: 0,
      skipped_identity: 0,
      skipped_unknown: 0,
      skipped_nonlive: 0,
      skipped_race: 0,
    }
    const driftReports: Array<{
      accountId: string
      volumetricaAccountId: string
      from: string
      to: string
      volType?: string
    }> = []
    const failureSyncs: Array<{
      accountId: string
      volumetricaAccountId: string
      inFlightPayoutCount?: number
      billingStatus?: 'active' | 'expired' | 'error'
      message?: string
    }> = []

    for (const account of accounts) {
      try {
        const item = await reconcileLinkedAccount(account)
        tally[item.outcome]++

        if (item.outcome === 'drift_reported') {
          driftReports.push({
            accountId: item.accountId,
            volumetricaAccountId: item.volumetricaAccountId,
            from: item.localType,
            to: item.newType ?? '',
            volType: item.volType,
          })
          console.warn(
            `[VolReconcile] TYPE-DRIFT account=${item.accountId} `
            + `vol=${item.volumetricaAccountId}: ${item.message}`,
          )
        } else if (item.outcome === 'failed_synced') {
          failureSyncs.push({
            accountId: item.accountId,
            volumetricaAccountId: item.volumetricaAccountId,
            inFlightPayoutCount: item.inFlightPayoutCount,
            billingStatus: item.billingStatus,
            message: item.message,
          })
          console.warn(
            `[VolReconcile] FAILED-SYNC account=${item.accountId} `
            + `vol=${item.volumetricaAccountId}: ${item.message}`,
          )
        } else if (item.outcome === 'skipped_error') {
          console.log(
            `[VolReconcile] · account=${item.accountId} skipped: `
            + item.message,
          )
        }
      } catch (error: any) {

        tally.skipped_error++
        console.error(
          `[VolReconcile] per-account error ${account.id}:`,
          error?.message,
        )
      }
    }

    console.log(
      `[VolReconcile] tick: scanned=${accounts.length} `
      + `drift_reported=${tally.drift_reported} `
      + `failed_synced=${tally.failed_synced} `
      + `in_sync=${tally.in_sync} skip_err=${tally.skipped_error} `
      + `skip_provider=${tally.skipped_provider} `
      + `skip_identity=${tally.skipped_identity} `
      + `skip_unknown=${tally.skipped_unknown} `
      + `skip_nonlive=${tally.skipped_nonlive} `
      + `skip_race=${tally.skipped_race}`,
    )

    return NextResponse.json({
      ok: true,
      scanned: accounts.length,

      corrected: 0,
      driftReported: tally.drift_reported,
      failedSynced: tally.failed_synced,
      tally: {
        corrected: 0,
        ...tally,
      },
      corrections: [],
      driftReports,
      failureSyncs,
    })
  } catch (error: any) {
    console.error('[VolReconcile] sweep error:', error?.message)
    return NextResponse.json({
      ok: false,
      error: error?.message || 'sweep failed',
    })
  }
}
