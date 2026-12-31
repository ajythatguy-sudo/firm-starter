import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { loadBotConfig } from '@/lib/claude-config'
import { logClaudeEvent } from '@/lib/claude-events'
import { postProposalToBot } from '@/lib/discord-bot-client'
import { sendThreadReply } from '@/lib/gmail'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

let _ensured = false
async function ensureSweepColumns(): Promise<void> {
  if (_ensured) return
  await sql.query(`ALTER TABLE error_fix_proposals ADD COLUMN IF NOT EXISTS re_dm_at TIMESTAMPTZ`)
  await sql.query(`ALTER TABLE error_fix_proposals ADD COLUMN IF NOT EXISTS alert_emailed_at TIMESTAMPTZ`)
  _ensured = true
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await ensureSweepColumns()
  const cfg = loadBotConfig()

  const reDmHours = cfg.botPolicy.proposal_re_dm_hours
  const alertHours = cfg.botPolicy.proposal_alert_hours
  const expireHours = cfg.botPolicy.proposal_expiry_hours

  let reDmCount = 0
  let alertCount = 0
  let expiredCount = 0

  try {
    const { rows } = await sql.query(
      `SELECT id, error_report_id FROM error_fix_proposals
       WHERE status = 'pending'
         AND created_at < NOW() - ($1::int || ' hours')::interval
         AND re_dm_at IS NULL`,
      [reDmHours],
    )
    for (const row of rows) {
      const r = await postProposalToBot(row.id)
      if (r.ok) {
        await sql.query(
          `UPDATE error_fix_proposals SET re_dm_at = NOW() WHERE id = $1`,
          [row.id],
        )
        await logClaudeEvent({
          type: 'admin_dm_posted',
          surface: 'discord',
          proposalId: row.id,
          errorReportId: row.error_report_id,
          data: { stage: 're_dm_after_stale', hours: reDmHours },
        })
        reDmCount++
      }
    }
  } catch (err: any) {
    console.error('[error-fix-sweep] re-DM phase failed:', err?.message)
  }

  try {
    const { rows } = await sql.query(
      `SELECT id, error_report_id, target_file, pr_url, risk_level
       FROM error_fix_proposals
       WHERE status = 'pending'
         AND created_at < NOW() - ($1::int || ' hours')::interval
         AND alert_emailed_at IS NULL`,
      [alertHours],
    )
    if (rows.length > 0) {
      const supportAddress = process.env.GMAIL_SUPPORT_ADDRESS
      if (supportAddress) {
        const subject = `[claude-fix] ${rows.length} pending proposal${rows.length === 1 ? '' : 's'} aging out`
        const body = [
          `${rows.length} fix proposal${rows.length === 1 ? '' : 's'} ${rows.length === 1 ? 'has' : 'have'} been pending > ${alertHours}h with no admin decision:`,
          '',
          ...rows.map((r: any) => `  • Proposal #${r.id} — ${r.risk_level} — ${r.target_file} — ${r.pr_url ?? '(no PR)'}`),
          '',
          'Please review in #claude-proposals or via the AI Center.',
        ].join('\n')
        const sent = await sendThreadReply({
          threadId: '',
          to: supportAddress,
          subject,
          body,
          inReplyTo: null,
          references: null,
        }).catch(() => null)
        if (sent) {
          await sql.query(
            `UPDATE error_fix_proposals SET alert_emailed_at = NOW()
             WHERE id = ANY($1::int[])`,
            [rows.map((r: any) => r.id)],
          )
          alertCount = rows.length
        }
      }
    }
  } catch (err: any) {
    console.error('[error-fix-sweep] alert phase failed:', err?.message)
  }

  try {
    const result = await sql.query(
      `UPDATE error_fix_proposals
         SET status = 'expired'
       WHERE status = 'pending'
         AND created_at < NOW() - ($1::int || ' hours')::interval
       RETURNING id, error_report_id`,
      [expireHours],
    )
    expiredCount = result.rows.length
    for (const row of result.rows) {
      await logClaudeEvent({
        type: 'fix_proposal_rejected',
        surface: 'logdrain',
        proposalId: row.id,
        errorReportId: row.error_report_id,
        data: { stage: 'expired', hours: expireHours },
      })
    }
  } catch (err: any) {
    console.error('[error-fix-sweep] expire phase failed:', err?.message)
  }

  return NextResponse.json({ ok: true, reDmCount, alertCount, expiredCount })
}
