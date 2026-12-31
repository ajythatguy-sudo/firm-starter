import type { Message } from 'discord.js'
import { logBotEvent } from './db'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

const RESEND_CREDENTIALS_PATTERNS: RegExp[] = [
  /\bresend.*(my\s+)?credentials\b/i,
  /\bresend.*(my\s+)?(trading|vol(umetrica)?)\s*(login|password|creds?)\b/i,
  /\bsend.*(my\s+)?(trading|vol(umetrica)?)\s*(login|password|creds?)\b/i,
  /\b(forgot|lost|need).*(my\s+)?(trading|vol(umetrica)?)\s*(login|password|creds?)\b/i,
  /\bwhat'?s\s+my\s+(trading|vol(umetrica)?)\s*(password|login|creds?)\b/i,
  /\bmy\s+(trading|vol(umetrica)?)\s*(password|login|creds?)\b/i,
  /\b(trading|vol(umetrica)?)\s+credentials\b/i,
  /\bvol\s*(login|password|creds?)\b/i,
  /\bplatform\s+(login|password|credentials)\b/i,
  /\bdxfeed\s+(login|password|credentials)\b/i,
  /\bdeepcharts?\s+(login|password|credentials)\b/i,
]

export function looksLikeResendCredentials(content: string): boolean {
  return RESEND_CREDENTIALS_PATTERNS.some(re => re.test(content))
}

const EMAIL_PATTERN = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/

export function extractEmail(content: string): string | null {
  const m = content.match(EMAIL_PATTERN)
  return m ? m[1].toLowerCase() : null
}

export async function handleResendCredentialsDm(message: Message): Promise<void> {
  if (message.author.bot) return
  if (message.guild !== null) return
  if (!message.content) return
  if (!looksLikeResendCredentials(message.content)) return
  if (!MAIN_APP_BASE_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    await message.reply('Credential resend is temporarily unavailable. A human teammate will help shortly.').catch(() => {})
    return
  }

  const email = extractEmail(message.content)
  if (!email) {
    await message.reply(
      "I can resend your trading-platform credentials — just include your registered " +
      "Pilot email in your message, like:\n\n`resend my credentials foo@example.com`",
    ).catch(() => {})
    await logBotEvent({
      type: 'canned_reply_sent',
      discordUserId: message.author.id,
      data: { action: 'credentials_resent', surface: 'discord', issued: false, reason: 'no_email_in_dm' },
    })
    return
  }

  try {
    const res = await fetch(`${MAIN_APP_BASE_URL}/api/bot/resend-credentials`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({
        email,
        discordUserId: message.author.id,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const data: any = await res.json().catch(() => ({}))
    const reply: string = typeof data?.reply === 'string'
      ? data.reply
      : "Couldn't resend your credentials right now. A human will follow up."
    await message.reply(reply).catch(() => {})
    await logBotEvent({
      type: 'canned_reply_sent',
      discordUserId: message.author.id,
      data: { action: 'credentials_resent', surface: 'discord', issued: !!data?.issued, reason: data?.reason ?? null },
    })
  } catch (err: any) {
    console.error('[resend-credentials-dm] failed:', err?.message)
    try {
      await message.reply("Hit an error reaching the main app — a human will follow up shortly.")
    } catch {}
  }
}
