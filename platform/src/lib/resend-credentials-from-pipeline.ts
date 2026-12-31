import { getUserByEmail } from './db'
import { sendCredentialsEmail } from './email'
import { ensureLiveTradingPassword } from './deepcharts-login'
import { logClaudeEvent } from './claude-events'
import { sql } from '@vercel/postgres'

export const MAX_CREDENTIAL_RESENDS_PER_USER_24H = 3

export interface ResendCredentialsResult {
  ok: boolean

  reply: string

  issued: boolean

  reason?:
    | 'no_email_provided'
    | 'user_not_found'
    | 'no_vol_account'
    | 'no_stored_password'
    | 'rate_limited'
    | 'email_send_failed'
}

interface IssueInput {
  surface: 'chat' | 'email' | 'discord'

  email: string | null | undefined

  discordUserId?: string | null
}

export async function resendCredentialsForContact(
  input: IssueInput,
): Promise<ResendCredentialsResult> {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (!email) {
    return {
      ok: true,
      issued: false,
      reason: 'no_email_provided',
      reply:
        "I need your registered Pilot email to look up your account. " +
        "Reply with it like: `resend my credentials foo@example.com`",
    }
  }

  const user = await getUserByEmail(email)
  if (!user) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'credentials_resent', issued: false, reason: 'user_not_found' },
    })
    return {
      ok: true,
      issued: false,
      reason: 'user_not_found',
      reply:
        "I couldn't find a Pilot account for that email. " +
        "Double-check the email you paid with — that's the one. " +
        "A human teammate has been pinged too.",
    }
  }

  const hasVol = !!(user.volumetricaUserId && user.volumetricaPassword)
  const hasTradesea = !!(user.rithmicUserId && user.rithmicPassword)

  if (!user.volumetricaUserId && !hasTradesea) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'credentials_resent', issued: false, reason: 'no_vol_account' },
    })
    return {
      ok: true,
      issued: false,
      reason: 'no_vol_account',
      reply:
        "Your Pilot account exists but no trading-platform account is provisioned yet. " +
        "If you just purchased, give it a couple minutes and try again — " +
        "a human teammate has been pinged in case it's stuck.",
    }
  }

  if (!hasVol && hasTradesea) {
    const recentTs = await countRecentResends(user.id, 24)
    if (recentTs >= MAX_CREDENTIAL_RESENDS_PER_USER_24H) {
      await logClaudeEvent({
        type: 'canned_reply_sent',
        surface: input.surface,
        userId: user.id,
        discordUserId: input.discordUserId ?? undefined,
        data: { action: 'credentials_resent', issued: false, reason: 'rate_limited', recent: recentTs },
      })
      return {
        ok: true,
        issued: false,
        reason: 'rate_limited',
        reply:
          "You've already had your trading credentials resent a few times in the last 24h. " +
          "Check your inbox (and spam) for the most recent email. If you still can't find it, " +
          "a human teammate will follow up.",
      }
    }
    try {
      const { sendTradeseaCredentialsEmail } = await import('./email')
      await sendTradeseaCredentialsEmail(user.email, user.name, user.rithmicUserId!, user.rithmicPassword!)
      await logClaudeEvent({
        type: 'canned_reply_sent',
        surface: input.surface,
        userId: user.id,
        discordUserId: input.discordUserId ?? undefined,
        data: { action: 'credentials_resent', issued: true, source: 'ai_pipeline', provider: 'tradesea' },
      })
      return {
        ok: true,
        issued: true,
        reply:
          `Sent — your Tradesea (R|Trader Pro) login is on the way to ${maskEmail(user.email)}. ` +
          `Check your inbox (and spam); the message has your Rithmic user ID and password.`,
      }
    } catch (err: any) {
      console.error("[resend-credentials] tradesea send failed [lib/resend-credentials-from-pipeline.ts:127]")
      return { ok: false, issued: false, reason: 'email_send_failed', reply: 'Something went wrong sending your credentials — a human teammate has been pinged.' }
    }
  }

  if (!user.volumetricaPassword) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'credentials_resent', issued: false, reason: 'no_stored_password' },
    })
    return {
      ok: true,
      issued: false,
      reason: 'no_stored_password',
      reply:
        "Your original trading password isn't on file anymore (legacy account or it was wiped). " +
        "A human teammate needs to rotate it for you — they've been pinged.",
    }
  }

  const recent = await countRecentResends(user.id, 24)
  if (recent >= MAX_CREDENTIAL_RESENDS_PER_USER_24H) {
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'credentials_resent', issued: false, reason: 'rate_limited', recent },
    })
    return {
      ok: true,
      issued: false,
      reason: 'rate_limited',
      reply:
        "You've already had your trading credentials resent a few times in the last 24h. " +
        "Check your inbox (and spam) for the most recent email. If you still can't find it, " +
        "a human teammate will follow up.",
    }
  }

  try {

    const { password: livePw } = await ensureLiveTradingPassword(user)
    await sendCredentialsEmail(
      user.email,
      user.name,
      user.email,
      livePw ?? user.volumetricaPassword,
    )

    if (hasTradesea) {
      try {
        const { sendTradeseaCredentialsEmail } = await import('./email')
        await sendTradeseaCredentialsEmail(user.email, user.name, user.rithmicUserId!, user.rithmicPassword!)
      } catch (err: any) {
        console.error("[resend-credentials] tradesea companion send failed (vol sent ok) [lib/resend-credentials-from-pipeline.ts:185]")
      }
    }
    await logClaudeEvent({
      type: 'canned_reply_sent',
      surface: input.surface,
      userId: user.id,
      discordUserId: input.discordUserId ?? undefined,
      data: { action: 'credentials_resent', issued: true, source: 'ai_pipeline' },
    })
    return {
      ok: true,
      issued: true,
      reply:
        `Sent — your trading platform credentials are on the way to ${maskEmail(user.email)}. ` +
        `Check your inbox (and spam). The login is your email and the password from that message. ` +
        `If you'd rather have a fresh password, ask a human teammate to rotate it.`,
    }
  } catch (err: any) {
    console.error("[resend-credentials-from-pipeline] send failed [lib/resend-credentials-from-pipeline.ts:204]")
    return {
      ok: false,
      issued: false,
      reason: 'email_send_failed',
      reply:
        "Something went wrong emailing your credentials. A human teammate will follow up — " +
        "sorry for the hassle.",
    }
  }
}

async function countRecentResends(userId: string, hours: number): Promise<number> {
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS cnt
         FROM claude_events
        WHERE user_id = $1
          AND event_type = 'canned_reply_sent'
          AND data->>'action' = 'credentials_resent'
          AND (data->>'issued')::boolean = true
          AND created_at >= NOW() - ($2 || ' hours')::interval`,
      [userId, String(hours)],
    )
    return Number(rows[0]?.cnt) || 0
  } catch (err: any) {
    console.error("[resend-credentials-from-pipeline] countRecentResends failed [lib/resend-credentials-from-pipeline.ts:230]")
    return 0
  }
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!local || !domain) return email
  if (local.length <= 1) return `${local}***@${domain}`
  return `${local[0]}***@${domain}`
}
