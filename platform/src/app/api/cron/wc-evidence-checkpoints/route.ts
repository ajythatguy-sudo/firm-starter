import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  advanceWealthchartsAccountEvidenceCheckpoints,
  ensureSchema,
} from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  try {
    await ensureSchema()
    const result = await advanceWealthchartsAccountEvidenceCheckpoints()
    console.log(`[cron/wc-evidence-checkpoints] inserted=${result.inserted} `
      + `advanced=${result.advanced}${result.skipped ? ` skipped=${result.skipped}` : ''}`)

    try {
      const { sql } = await import('@vercel/postgres')
      const { rows } = await sql.query(
        `SELECT chain_breaks, continuously_verified_since
           FROM wc_stream_verified_watermark WHERE state_key = 'primary' LIMIT 1`,
      )
      const breaks = Number(rows[0]?.chain_breaks ?? 0)
      if (breaks > 0) {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({
          key: `wc-watermark-chain-breaks:${breaks}`,
          title: 'WealthCharts stream watermark CHAIN BREAK',
          body: 'The verified-completeness chain broke and re-established. '
            + 'Accounts added in the orphaned interval are permanently unprovable '
            + 'by the live rail; only pre-break checkpoints cover them. '
            + 'Check consumer health and the orphan window size.',
          context: {
            chain_breaks: breaks,
            continuously_verified_since: String(rows[0]?.continuously_verified_since ?? ''),
            checkpoints_inserted_this_run: result.inserted,
            checkpoints_advanced_this_run: result.advanced,
          },
        })
      }
    } catch (alertErr: any) {
      console.warn('[cron/wc-evidence-checkpoints] chain-break check failed:', alertErr?.message)
    }

    return NextResponse.json({ ok: true, ...result })
  } catch (err: any) {
    console.error('[cron/wc-evidence-checkpoints] failed:', err?.message)
    return NextResponse.json({ ok: false, error: err?.message ?? 'unknown' })
  }
}
