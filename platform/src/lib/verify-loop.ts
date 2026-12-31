import { sql } from '@vercel/postgres'
import { loadBotConfig, cannedReplyFor } from './claude-config'
import { logClaudeEvent } from './claude-events'
import { sendThreadReply } from './gmail'
import { notifyBotOfDeploy, isBotConfigured } from './discord-bot-client'

export interface FanOutInput {
  proposalId: number
  errorReportId: number
  deploymentUrl: string
}

let _toastsTableEnsured = false
async function ensureToastsTable(): Promise<void> {
  if (_toastsTableEnsured) return
  try {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS ai_pipeline_toasts (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR(50) NOT NULL,
        bug_report_id INTEGER,
        proposal_id INTEGER,
        body TEXT NOT NULL,
        delivered BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        delivered_at TIMESTAMPTZ
      )
    `)
    await sql.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_pipeline_toasts_user_undelivered
      ON ai_pipeline_toasts(user_id) WHERE delivered = FALSE
    `)
    _toastsTableEnsured = true
  } catch (err: any) {
    console.error('[verify-loop] ensureToastsTable failed:', err?.message)
  }
}

export async function fanOutVerifyLoop(input: FanOutInput): Promise<{
  attempted: number
  succeeded: string[]
  failed: Array<{ surface: string; reason: string }>
}> {
  const cfg = loadBotConfig()
  const surfaces = cfg.botPolicy.verify_loop_surfaces

  const { rows: bugs } = await sql.query(
    `SELECT id, surface, discord_user_id, discord_channel_id, sender_email, email_thread_id,
            user_id, chat_conversation_id, symptom_description
     FROM bug_reports
     WHERE linked_error_signature = (
       SELECT signature FROM error_reports WHERE id = $1
     )
     AND status IN ('open', 'open_iterating')`,
    [input.errorReportId],
  )

  const succeeded: string[] = []
  const failed: Array<{ surface: string; reason: string }> = []

  for (const bug of bugs) {
    if (surfaces.includes('discord_dm') && bug.discord_user_id) {
      const result = await sendDiscordVerifyDm(input.proposalId, bug.id, input.deploymentUrl)
      if (result.ok) succeeded.push(`discord:${bug.id}`)
      else failed.push({ surface: `discord:${bug.id}`, reason: result.error ?? 'unknown' })
    }
    if (surfaces.includes('gmail_thread_reply') && bug.email_thread_id && bug.sender_email) {
      const result = await sendGmailVerifyReply(bug, input.deploymentUrl, cfg)
      if (result.ok) succeeded.push(`gmail:${bug.id}`)
      else failed.push({ surface: `gmail:${bug.id}`, reason: result.error ?? 'unknown' })
    }
    if (surfaces.includes('dashboard_toast_on_next_visit') && bug.user_id) {
      const result = await writeDashboardToast({
        userId: bug.user_id,
        bugReportId: bug.id,
        proposalId: input.proposalId,
        body: cannedReplyFor('bug_fix_deployed', cfg),
      })
      if (result.ok) succeeded.push(`toast:${bug.id}`)
      else failed.push({ surface: `toast:${bug.id}`, reason: result.error ?? 'unknown' })
    }

    if (
      surfaces.includes('chat_widget_inline') &&
      (bug.surface === 'chat' || bug.surface === 'chat_widget') &&
      (bug.chat_conversation_id || bug.user_id)
    ) {
      const result = await markChatPendingVerify(bug.id, input.proposalId, input.deploymentUrl)
      if (result.ok) succeeded.push(`chat:${bug.id}`)
      else failed.push({ surface: `chat:${bug.id}`, reason: result.error ?? 'unknown' })
    }

    await sql.query(
      `UPDATE bug_reports
         SET last_dm_sent_at = NOW(),
             last_proposal_id = $1,
             last_deployment_url = $2
       WHERE id = $3`,
      [input.proposalId, input.deploymentUrl, bug.id],
    )
  }

  await logClaudeEvent({
    type: 'verify_loop_sent',
    proposalId: input.proposalId,
    errorReportId: input.errorReportId,
    data: { attempted: bugs.length, succeeded, failed },
  })

  return { attempted: bugs.length, succeeded, failed }
}

async function sendDiscordVerifyDm(proposalId: number, _bugId: number, deploymentUrl: string): Promise<{ ok: boolean; error?: string }> {
  if (!isBotConfigured()) return { ok: false, error: 'bot not configured' }
  return notifyBotOfDeploy({ proposalId, vercelDeploymentUrl: deploymentUrl })
}

async function sendGmailVerifyReply(
  bug: { id: number; sender_email: string; email_thread_id: string; symptom_description: string },
  deploymentUrl: string,
  cfg: ReturnType<typeof loadBotConfig>,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const body = cannedReplyFor('bug_fix_deployed', cfg)

    const finalBody = `${body}\n\nDeployment: ${deploymentUrl}\n\nReply "fixed" or "still broken".`
    const result = await sendThreadReply({
      threadId: bug.email_thread_id,
      to: bug.sender_email,
      subject: 'Re: Update on your support request',
      body: finalBody,
      inReplyTo: null,
      references: null,
    })
    if (result) return { ok: true }
    return { ok: false, error: 'sendThreadReply returned null' }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

async function markChatPendingVerify(
  bugReportId: number,
  proposalId: number,
  deploymentUrl: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await sql.query(
      `UPDATE bug_reports
         SET pending_verify_at = NOW(),
             last_proposal_id = $1,
             last_deployment_url = $2
       WHERE id = $3`,
      [proposalId, deploymentUrl, bugReportId],
    )
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

async function writeDashboardToast(input: {
  userId: string
  bugReportId: number
  proposalId: number
  body: string
}): Promise<{ ok: boolean; error?: string }> {
  try {
    await ensureToastsTable()
    await sql.query(
      `INSERT INTO ai_pipeline_toasts (user_id, bug_report_id, proposal_id, body)
       VALUES ($1, $2, $3, $4)`,
      [input.userId, input.bugReportId, input.proposalId, input.body],
    )
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}
