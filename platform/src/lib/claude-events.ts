import { sql } from '@vercel/postgres'
import { redactPiiDeep } from './pii-redactor'

export type ClaudeEventType =
  | 'classifier_run'
  | 'safety_filter_run'
  | 'faq_replier_run'
  | 'faq_reply_sent'
  | 'email_autoreply_sent'
  | 'canned_reply_sent'
  | 'bug_intake'
  | 'fix_proposal_drafted'
  | 'fix_proposal_rejected'
  | 'admin_dm_posted'
  | 'admin_approved'
  | 'admin_rejected'
  | 'pr_merged'
  | 'deploy_succeeded'
  | 'verify_loop_sent'
  | 'verify_loop_replied'
  | 'cap_blocked'
  | 'cooldown_blocked'
  | 'bot_canary'
  | 'dxfeed_reset_succeeded'
  | 'dxfeed_reset_failed'
  | 'admin_email_sent'
  | 'escalation_alert_dispatched'
  | 'admin_chat_parsed'
  | 'admin_action_proposed'
  | 'admin_action_executed'
  | 'admin_action_failed'
  | 'admin_action_canceled'
  | 'payout_eval_message_edited'

export interface ClaudeEventInput {
  type: ClaudeEventType

  surface?: string | null

  userId?: string | null

  discordUserId?: string | null

  bugReportId?: number | null

  errorReportId?: number | null

  proposalId?: number | null

  model?: string | null

  costCents?: number | null

  data?: unknown
}

let _ensured = false
async function ensureClaudeEventColumns(): Promise<void> {
  if (_ensured) return
  try {

    await sql.query(`ALTER TABLE claude_events ADD COLUMN IF NOT EXISTS model VARCHAR(100)`)
    await sql.query(`ALTER TABLE claude_events ADD COLUMN IF NOT EXISTS cost_cents INTEGER`)
    _ensured = true
  } catch (err: any) {

    console.error('[claude-events] ensure column ALTER failed:', err?.message)
  }
}

export async function logClaudeEvent(input: ClaudeEventInput): Promise<void> {
  try {
    await ensureClaudeEventColumns()
    const cleanData = input.data != null ? redactPiiDeep(input.data) : {}
    await sql.query(
      `INSERT INTO claude_events
         (event_type, surface, user_id, discord_user_id,
          bug_report_id, error_report_id, proposal_id,
          model, cost_cents, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        input.type,
        input.surface ?? null,
        input.userId ?? null,
        input.discordUserId ?? null,
        input.bugReportId ?? null,
        input.errorReportId ?? null,
        input.proposalId ?? null,
        input.model ?? null,
        input.costCents ?? null,
        JSON.stringify(cleanData),
      ],
    )
  } catch (err: any) {

    console.error('[claude-events] write failed:', err?.message)
  }
}

export async function countRecentEvents(
  type: ClaudeEventType,
  hours: number,
  filter?: { userId?: string; discordUserId?: string; surface?: string },
): Promise<number> {
  try {
    await ensureClaudeEventColumns()
    const conds: string[] = ['event_type = $1', `created_at > NOW() - ($2::int || ' hours')::interval`]
    const params: unknown[] = [type, hours]
    if (filter?.userId) {
      conds.push(`user_id = $${params.length + 1}`)
      params.push(filter.userId)
    }
    if (filter?.discordUserId) {
      conds.push(`discord_user_id = $${params.length + 1}`)
      params.push(filter.discordUserId)
    }
    if (filter?.surface) {
      conds.push(`surface = $${params.length + 1}`)
      params.push(filter.surface)
    }
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events WHERE ${conds.join(' AND ')}`,
      params,
    )
    return Number(rows[0]?.n) || 0
  } catch (err: any) {
    console.error('[claude-events] countRecentEvents failed:', err?.message)
    return 0
  }
}

export async function listRecentEvents(opts?: {
  limit?: number
  offset?: number
  type?: ClaudeEventType
  surface?: string
  bugReportId?: number
  errorReportId?: number
}): Promise<Array<{
  id: number
  type: string
  surface: string | null
  userId: string | null
  discordUserId: string | null
  bugReportId: number | null
  errorReportId: number | null
  proposalId: number | null
  model: string | null
  costCents: number | null
  data: unknown
  createdAt: string
}>> {
  try {
    await ensureClaudeEventColumns()
    const limit = Math.min(500, Math.max(1, opts?.limit ?? 200))
    const offset = Math.max(0, opts?.offset ?? 0)
    const conds: string[] = []
    const params: unknown[] = []
    if (opts?.type) {
      conds.push(`event_type = $${params.length + 1}`)
      params.push(opts.type)
    }
    if (opts?.surface) {
      conds.push(`surface = $${params.length + 1}`)
      params.push(opts.surface)
    }
    if (opts?.bugReportId != null) {
      conds.push(`bug_report_id = $${params.length + 1}`)
      params.push(opts.bugReportId)
    }
    if (opts?.errorReportId != null) {
      conds.push(`error_report_id = $${params.length + 1}`)
      params.push(opts.errorReportId)
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    params.push(limit, offset)
    const { rows } = await sql.query(
      `SELECT id, event_type, surface, user_id, discord_user_id,
              bug_report_id, error_report_id, proposal_id,
              model, cost_cents, data, created_at
       FROM claude_events
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    )
    return rows.map((r: any) => ({
      id: Number(r.id),
      type: r.event_type,
      surface: r.surface,
      userId: r.user_id,
      discordUserId: r.discord_user_id,
      bugReportId: r.bug_report_id,
      errorReportId: r.error_report_id,
      proposalId: r.proposal_id,
      model: r.model,
      costCents: r.cost_cents,
      data: r.data,
      createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
    }))
  } catch (err: any) {
    console.error('[claude-events] listRecentEvents failed:', err?.message)
    return []
  }
}
