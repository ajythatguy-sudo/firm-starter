import {
  getUserByEmail, getUserById,
  createAuthToken, countAuthTokensForUser,
} from './db'
import { sendMagicLinkLoginEmail } from './email'
import { logClaudeEvent } from './claude-events'
import { sql } from '@vercel/postgres'

export const AI_PIPELINE_TOKEN_TTL_SEC = 15 * 60
export const MAX_TOKENS_PER_USER_24H = 5

export interface PasswordResetResult {
  ok: boolean

  reply: string

  issued: boolean

  reason?: 'user_not_found' | 'rate_limited' | 'email_send_failed' | 'no_email_on_file'
}

interface IssueInput {
  surface: 'chat' | 'email' | 'discord'
  userId?: string | null
  email?: string | null
  discordUserId?: string | null
}

export async function issuePasswordResetForContact(input: IssueInput): Promise<PasswordResetResult> {

  let user: { id: string; email: string; name: string } | null = null
  if (input.userId) {
    const u = await getUserById(input.userId)
    if (u) user = { id: u.id, email: u.email, name: u.name }
  }
  if (!user && input.email) {
    const u = await getUserByEmail(input.email)
    if (u) user = { id: u.id, email: u.email, name: u.name }
  }
  if (!user && input.discordUserId) {
    user = await getUserByDiscordId(input.discordUserId)
  }

  if (!user) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'password_reset_issued', issued: false, reason: 'user_not_found' },
    })
    return {
      ok: true,
      issued: false,
      reason: 'user_not_found',
      reply:
        "I couldn't find an account matching that email or username. " +
        "If you bought recently, double-check the inbox you paid with. " +
        "I've also flagged this to a human teammate who'll take a look. " +
        "FAQ: https://example.com/#faq",
    }
  }

  if (!user.email) {
    return {
      ok: true,
      issued: false,
      reason: 'no_email_on_file',
      reply:
        "I found your account but there's no email on file to send a sign-in link to. " +
        "A human teammate will reach out — please hold tight.",
    }
  }

  const recent = await countAuthTokensForUser(user.id, 24)
  if (recent >= MAX_TOKENS_PER_USER_24H) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'password_reset_issued', issued: false, reason: 'rate_limited', recent },
    })
    return {
      ok: true,
      issued: false,
      reason: 'rate_limited',
      reply:
        "You've requested several sign-in links recently. Check your inbox (and spam folder) " +
        "for the most recent one — links last 15 minutes. If you still need help, a human " +
        "teammate will follow up.",
    }
  }

  try {
    const token = await createAuthToken({
      userId: user.id,
      source: 'ai_pipeline',
      expiresInSeconds: AI_PIPELINE_TOKEN_TTL_SEC,
      requestedBy: `ai_pipeline:${input.surface}`,
    })
    await sendMagicLinkLoginEmail({
      to: user.email,
      name: user.name,
      token,
      source: 'ai_pipeline',
    })
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'password_reset_issued', issued: true, source: 'ai_pipeline' },
    })

    const maskedEmail = maskEmail(user.email)
    return {
      ok: true,
      issued: true,
      reply:
        `Done — I just emailed a one-time sign-in link to ${maskedEmail}. ` +
        `It expires in 15 minutes and can only be used once. ` +
        `Once you're in, you can set a permanent password from your dashboard. ` +
        `If you can't find the email, check spam.`,
    }
  } catch (err: any) {
    console.error('[password-reset-from-pipeline] send failed:', err?.message)
    return {
      ok: false,
      issued: false,
      reason: 'email_send_failed',
      reply:
        "Something went wrong sending your sign-in link. A human teammate will " +
        "follow up — sorry for the hassle.",
    }
  }
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!local || !domain) return email
  if (local.length <= 1) return `${local}***@${domain}`
  return `${local[0]}***@${domain}`
}

async function getUserByDiscordId(discordUserId: string): Promise<{
  id: string
  email: string
  name: string
} | null> {
  try {
    const { rows } = await sql.query(
      `SELECT id, email, name FROM users WHERE discord_id = $1 LIMIT 1`,
      [discordUserId],
    )
    if (rows.length === 0) return null
    return { id: rows[0].id, email: rows[0].email, name: rows[0].name }
  } catch (err: any) {
    console.error('[password-reset-from-pipeline] getUserByDiscordId failed:', err?.message)
    return null
  }
}
