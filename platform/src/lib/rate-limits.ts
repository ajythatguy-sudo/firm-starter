import { sql } from '@vercel/postgres'

export const RATE_LIMITS = {

  BUG_REPORTS_PER_DISCORD_USER_24H: 3,

  BUG_REPORTS_PER_EMAIL_SENDER_24H: 3,

  ESCALATIONS_PER_EMAIL_SENDER_24H: 3,

  PASSWORD_RESETS_PER_DISCORD_USER_24H: 5,

  L2_RENEWAL_FAILURES_BEFORE_CUTOFF: 4,
} as const

export type RateLimitKey = keyof typeof RATE_LIMITS

export async function countBugReportsByDiscordUser(discordUserId: string, hours = 24): Promise<number> {
  if (!discordUserId) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM bug_reports
         WHERE discord_user_id = $1
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [discordUserId, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

export async function countBugReportsByEmailSender(senderEmail: string, hours = 24): Promise<number> {
  if (!senderEmail) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM bug_reports
         WHERE sender_email = $1
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [senderEmail, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

export async function countEscalationAlertsByEmailSender(senderEmail: string, hours = 24): Promise<number> {
  if (!senderEmail) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events
         WHERE event_type = 'escalation_alert_dispatched'
           AND surface = 'email'
           AND data->>'senderEmail' = $1
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [senderEmail, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

export async function countPasswordResetDmsForDiscordUser(discordUserId: string, hours = 24): Promise<number> {
  if (!discordUserId) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events
         WHERE event_type = 'canned_reply_sent'
           AND surface = 'discord'
           AND discord_user_id = $1
           AND data->>'action' = 'password_reset_issued'
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [discordUserId, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

export function gateAgainstLimit(count: number, limit: number): { allowed: boolean; count: number; limit: number } {
  return { allowed: count < limit, count, limit }
}
