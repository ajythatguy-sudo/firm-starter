import type { Message, Client } from 'discord.js'
import { logBotEvent, countRecentBotEvents } from './db'
import { looksLikeResendCredentials } from './resend-credentials-dm'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

const MAX_PASSWORD_RESETS_PER_USER_24H = 5

const PASSWORD_RESET_PATTERNS: RegExp[] = [
  /\bforgot.*(my\s+)?password\b/i,
  /\breset.*(my\s+)?password\b/i,
  /\b(can'?t|cannot|unable to)\s+log\s*in\b/i,
  /\b(can'?t|cannot|won'?t)\s+sign\s*in\b/i,
  /\bmagic\s*link\b/i,
  /\bsign-?in\s+link\b/i,
  /\blogin\s+link\b/i,
  /\bnever\s+got\s+(the\s+)?welcome\s+email\b/i,
  /\bdidn'?t\s+get\s+(the\s+)?welcome\s+email\b/i,
  /\blost\s+(access|my\s+account)\b/i,
]

export function looksLikePasswordReset(content: string): boolean {
  return PASSWORD_RESET_PATTERNS.some(re => re.test(content))
}

export async function handlePasswordResetDm(message: Message): Promise<void> {

  if (message.author.bot) return
  if (message.guild !== null) return
  if (!message.content) return
  if (!looksLikePasswordReset(message.content)) return

  if (looksLikeResendCredentials(message.content)) return
  if (!MAIN_APP_BASE_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    await message.reply('Password reset is temporarily unavailable. A human teammate will help shortly.').catch(() => {})
    return
  }

  const recent = await countRecentBotEvents({
    type: 'canned_reply_sent',
    discordUserId: message.author.id,
    hours: 24,
    dataAction: 'password_reset_issued',
  })
  if (recent >= MAX_PASSWORD_RESETS_PER_USER_24H) {
    await message.reply(
      `You've already requested ${recent} password resets in the last 24 hours — that's the per-user cap. ` +
      `Check your inbox (including spam) for the link, or ping a human in a support ticket if you didn't get any of them.`,
    ).catch(() => {})
    await logBotEvent({
      type: 'cap_blocked',
      discordUserId: message.author.id,
      data: { action: 'password_reset', reason: 'per_user_24h_cap', recent },
    })
    return
  }

  try {
    const res = await fetch(`${MAIN_APP_BASE_URL}/api/bot/password-reset`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ discordUserId: message.author.id }),
      signal: AbortSignal.timeout(10_000),
    })
    const data: any = await res.json().catch(() => ({}))
    const reply: string = typeof data?.reply === 'string'
      ? data.reply
      : "Couldn't issue a reset link right now. A human will follow up."
    await message.reply(reply).catch(() => {})
    await logBotEvent({
      type: 'canned_reply_sent',
      discordUserId: message.author.id,
      data: { action: 'password_reset_issued', surface: 'discord', issued: !!data?.issued, reason: data?.reason ?? null },
    })
  } catch (err: any) {
    console.error('[password-reset-dm] failed:', err?.message)
    try {
      await message.reply("Hit an error reaching the main app — a human will follow up shortly.")
    } catch {}
  }
}
