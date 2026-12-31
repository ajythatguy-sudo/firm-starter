import { sql } from '@vercel/postgres'
import { loadBotConfig, cannedReplyFor } from './claude-config'
import { logClaudeEvent } from './claude-events'
import { proposeFixForError } from './error-fix-agent'
import { type BugReplyOutcome } from './bug-reply-classifier'

export interface HandleVerifyInput {
  bugReportId: number
  outcome: BugReplyOutcome

  rawReply: string

  extraDetails?: string
  surface: 'chat' | 'discord' | 'email'
}

export interface HandleVerifyResult {

  replyText: string

  iterationTriggered: boolean

  newStatus: 'closed' | 'open_iterating' | 'escalated'
}

export async function handleVerifyOutcome(input: HandleVerifyInput): Promise<HandleVerifyResult> {
  const cfg = loadBotConfig()

  await sql.query(
    `UPDATE bug_reports
       SET last_user_reply_at = NOW(),
           verify_outcome = $1,
           pending_verify_at = NULL
     WHERE id = $2`,
    [input.outcome, input.bugReportId],
  )

  if (input.outcome === 'fixed') {
    await sql.query(
      `UPDATE bug_reports
         SET status = 'closed',
             closed_at = NOW()
       WHERE id = $1`,
      [input.bugReportId],
    )
    await logClaudeEvent({
      type: 'verify_loop_replied',
      surface: input.surface,
      bugReportId: input.bugReportId,
      data: { outcome: 'fixed', action: 'closed' },
    })
    return {
      replyText: 'Awesome — glad that fixed it. If anything else comes up, our FAQ is at https://example.com/#faq. Have a great one.',
      iterationTriggered: false,
      newStatus: 'closed',
    }
  }

  if (input.outcome === 'unclear') {
    await sql.query(
      `UPDATE bug_reports
         SET status = 'escalated'
       WHERE id = $1`,
      [input.bugReportId],
    )
    await logClaudeEvent({
      type: 'verify_loop_replied',
      surface: input.surface,
      bugReportId: input.bugReportId,
      data: { outcome: 'unclear', action: 'escalated', extraDetails: input.extraDetails ?? '' },
    })
    return {
      replyText: cannedReplyFor('agent_handoff', cfg),
      iterationTriggered: false,
      newStatus: 'escalated',
    }
  }

  const { rows } = await sql.query(
    `SELECT br.iterations_attempted, br.linked_error_signature, er.id AS error_report_id
       FROM bug_reports br
       LEFT JOIN error_reports er
         ON er.signature = br.linked_error_signature
      WHERE br.id = $1
      ORDER BY er.last_seen DESC NULLS LAST
      LIMIT 1`,
    [input.bugReportId],
  )
  const linked = rows[0]

  const iterationsSoFar = Number(linked?.iterations_attempted ?? 0)
  const cap = cfg.costLimits.max_iterations_per_bug

  if (!linked?.error_report_id || iterationsSoFar >= cap || !cfg.botPolicy.auto_iterate_on_still_broken) {

    await sql.query(
      `UPDATE bug_reports
         SET status = 'escalated'
       WHERE id = $1`,
      [input.bugReportId],
    )
    await logClaudeEvent({
      type: 'verify_loop_replied',
      surface: input.surface,
      bugReportId: input.bugReportId,
      data: {
        outcome: 'still_broken',
        action: 'escalated',
        reason: !linked?.error_report_id ? 'no_linked_error' :
                !cfg.botPolicy.auto_iterate_on_still_broken ? 'auto_iterate_disabled' :
                'iteration_cap',
        iterationsSoFar,
      },
    })
    return {
      replyText: cannedReplyFor('bug_fix_failed', cfg),
      iterationTriggered: false,
      newStatus: 'escalated',
    }
  }

  await sql.query(
    `UPDATE bug_reports
       SET status = 'open',
           iterations_attempted = COALESCE(iterations_attempted, 0) + 1
     WHERE id = $1`,
    [input.bugReportId],
  )

  void (async () => {
    try {
      const result = await proposeFixForError(linked.error_report_id, { bypassCooldown: true })
      await logClaudeEvent({
        type: 'verify_loop_replied',
        surface: input.surface,
        bugReportId: input.bugReportId,
        errorReportId: linked.error_report_id,
        data: { outcome: 'still_broken', action: 'iteration_spawned', result },
      })
    } catch (err: any) {
      console.error('[verify-outcome] iteration spawn failed:', err?.message)
    }
  })()

  return {
    replyText: 'Got it — that didn\'t fix it. I\'m taking another swing at it now. You\'ll hear back from me here once the next attempt ships. In the meantime, our FAQ is at https://example.com/#faq if it helps.',
    iterationTriggered: true,
    newStatus: 'open_iterating',
  }
}
