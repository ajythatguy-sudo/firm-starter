import { Message, EmbedBuilder, ChannelType, type GuildBasedChannel, type TextChannel } from 'discord.js'
import { adminDiscordIds, proposalsChannelId } from './config'
import { handleTeamRater } from './team-rating'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || ''
const TICKET_NAME_PREFIXES = ['ticket-', 'support-', 'help-']
const BYPASS_PREFIX = '//'

const MAX_TICKET_CHANNELS = 30
const PER_CHANNEL_FETCH = 80
const MAX_STAFF_MESSAGES = 250

const RATER_CUE = /\b(rate|grade|perform(?:s|ance|ing)?|how\s+(?:well|is|are|does|did|has)|review)\b/i

function channelIsTicket(ch: GuildBasedChannel | null): ch is TextChannel {
  if (!ch || ch.type !== ChannelType.GuildText) return false
  const text = ch as TextChannel
  if (TICKET_CATEGORY_ID && text.parentId === TICKET_CATEGORY_ID) return true
  const name = (text.name || '').toLowerCase()
  return TICKET_NAME_PREFIXES.some(p => name.startsWith(p))
}

function extractJob(content: string): string {
  const cleaned = content.replace(/<@!?\d+>/g, '').trim()
  const m = cleaned.match(/perform(?:s|ing)?\s+(?:at\s+|as\s+(?:an?\s+)?)?([a-z0-9][a-z0-9 _/\-]{1,40})/i)
  if (m) return m[1].replace(/[?.!,]+$/, '').trim().slice(0, 40) || 'support'
  return 'support'
}

async function gatherStaffTranscript(
  guild: NonNullable<Message['guild']>,
  targetUserId: string,
): Promise<{ transcript: string; count: number }> {
  const all = await guild.channels.fetch()
  const ticketChannels = [...all.values()].filter(channelIsTicket)
  const lines: string[] = []
  let count = 0
  for (const ch of ticketChannels.slice(0, MAX_TICKET_CHANNELS)) {
    if (count >= MAX_STAFF_MESSAGES) break
    let msgs
    try {
      msgs = await ch.messages.fetch({ limit: PER_CHANNEL_FETCH })
    } catch {
      continue
    }
    const mine = [...msgs.values()].filter(m => m.author.id === targetUserId && (m.content || '').trim())

    for (const m of mine.reverse()) {
      lines.push(`[#${ch.name}] ${m.content.trim()}`)
      count++
      if (count >= MAX_STAFF_MESSAGES) break
    }
  }
  return { transcript: lines.join('\n'), count }
}

function gradeColor(grade: string): number {
  const g = (grade || '').trim().toUpperCase().charAt(0)
  if (g === 'A') return 0x10b981
  if (g === 'B') return 0x22d3ee
  if (g === 'C') return 0xf59e0b
  if (g === 'D' || g === 'F') return 0xef4444
  return 0x64748b
}

function buildRatingEmbed(label: string, job: string, r: any): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(gradeColor(r.overallGrade))
    .setTitle(`🧾 Staff review — ${label} · ${job}`)
    .setDescription(String(r.summary || '').slice(0, 4000))
    .addFields({
      name: 'Overall',
      value: `**${r.overallGrade || 'n/a'}** · ${Number(r.score) || 0}/100`,
      inline: true,
    })

  if (Array.isArray(r.dimensions) && r.dimensions.length) {
    const dims = r.dimensions
      .slice(0, 6)
      .map((d: any) => `**${d.name}** — ${d.grade}: ${String(d.note || '').slice(0, 160)}`)
      .join('\n')
    embed.addFields({ name: 'Dimensions', value: dims.slice(0, 1024), inline: false })
  }
  if (Array.isArray(r.examples) && r.examples.length) {
    const ex = r.examples.slice(0, 3).map((e: string) => `• ${String(e).slice(0, 240)}`).join('\n')
    embed.addFields({ name: 'Examples', value: ex.slice(0, 1024), inline: false })
  }
  if (Array.isArray(r.concerns) && r.concerns.length) {
    const cn = r.concerns.slice(0, 4).map((c: string) => `• ${String(c).slice(0, 200)}`).join('\n')
    embed.addFields({ name: '⚠️ Concerns', value: cn.slice(0, 1024), inline: false })
  }

  const conf = String(r.dataSufficiency || 'low')
  const caveat = conf === 'high'
    ? ''
    : ` · ⚠️ ${conf} data — treat as provisional`
  embed.setFooter({
    text: `Assistive summary for a human manager · ${r.messagesAnalyzed ?? 0} msgs scanned${caveat} · $${((Number(r.costCents) || 0) / 100).toFixed(3)}`,
  })
  embed.setTimestamp(new Date())
  return embed
}

async function handleRater(message: Message, targetId: string, targetUsername: string): Promise<void> {
  const channel = message.channel as TextChannel
  await channel.sendTyping().catch(() => {})
  const guild = message.guild
  if (!guild) {
    await message.reply('I can only rate staff inside a server channel.').catch(() => {})
    return
  }
  const job = extractJob(message.content || '')

  let gathered: { transcript: string; count: number }
  try {
    gathered = await gatherStaffTranscript(guild, targetId)
  } catch (err: any) {
    await message.reply(`⚠️ Couldn't scan ticket history: ${err?.message || 'unknown'}`).catch(() => {})
    return
  }

  if (gathered.count === 0) {
    await message
      .reply(`I couldn't find any recent messages from <@${targetId}> in the ticket channels, so there's nothing to rate. (Scan-only — I read live Discord history; older or deleted messages aren't visible.)`)
      .catch(() => {})
    return
  }

  let res: Response
  try {
    res = await fetch(`${MAIN_APP_BASE_URL}/api/admin/internal/rate-staff`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({
        staffLabel: `@${targetUsername}`,
        jobQuery: job,
        transcript: gathered.transcript,
        messagesAnalyzed: gathered.count,
        discordUserId: targetId,
      }),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (err: any) {
    await message.reply(`⚠️ Rater unavailable: ${err?.message || 'timeout'}`).catch(() => {})
    return
  }

  const data: any = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok || !data.rating) {
    await message.reply(`⚠️ Rating failed: ${data?.error || `HTTP ${res.status}`}`).catch(() => {})
    return
  }

  const embed = buildRatingEmbed(`@${targetUsername}`, job, data.rating)
  await channel.send({ embeds: [embed] }).catch(async () => {
    await message.reply('Rated, but I could not post the embed (check my channel permissions).').catch(() => {})
  })
}

async function replyChunked(message: Message, text: string): Promise<void> {
  const MAX = 1900
  const trimmed = (text || '').trim()
  if (!trimmed) {
    await message.reply('No answer.').catch(() => {})
    return
  }
  const chunks: string[] = []
  let rest = trimmed
  while (rest.length > MAX) {
    let cut = rest.lastIndexOf('\n', MAX)
    if (cut < MAX * 0.5) cut = MAX
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) chunks.push(rest)

  const capped = chunks.slice(0, 6)
  for (let i = 0; i < capped.length; i++) {
    try {
      if (i === 0) await message.reply(capped[i])
      else await (message.channel as TextChannel).send(capped[i])
    } catch {

    }
  }
}

async function handleQA(message: Message): Promise<void> {
  await (message.channel as TextChannel).sendTyping().catch(() => {})
  let parsed: any
  try {
    const res = await fetch(`${MAIN_APP_BASE_URL}/api/admin/internal/parse-admin-chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ message: (message.content || '').trim(), discordUserId: message.author.id }),
      signal: AbortSignal.timeout(290_000),
    })
    parsed = await res.json()
  } catch (err: any) {
    await message.reply(`⚠️ ${err?.message || 'Assistant error.'}`).catch(() => {})
    return
  }

  if (!parsed || parsed.kind === 'error') {
    await message.reply(`⚠️ ${parsed?.message || 'Assistant error.'}`).catch(() => {})
    return
  }
  if (parsed.kind === 'answer') {
    await replyChunked(message, String(parsed.text || ''))
    return
  }
  if (parsed.kind === 'clarify') {
    await message.reply(String(parsed.question || 'Can you clarify?').slice(0, 1800)).catch(() => {})
    return
  }
  if (parsed.kind === 'tool_call') {

    await message
      .reply(`That's an action (\`${parsed.tool}\`) — I don't execute those from this channel anymore (use the Telegram approval flow). I can answer questions and rate staff (e.g. "how does @user perform support?").`)
      .catch(() => {})
    return
  }
  await message.reply('⚠️ Unexpected assistant response.').catch(() => {})
}

export async function handleAdminInsightsMessage(message: Message): Promise<void> {
  if (message.author.bot) return
  const content = (message.content ?? '').trim()
  if (!content || content.startsWith(BYPASS_PREFIX)) return

  let channelId: string
  try {
    channelId = proposalsChannelId()
  } catch {
    return
  }
  if (!channelId || message.channel.id !== channelId) return

  const admins = adminDiscordIds()
  if (admins.length === 0 || !admins.includes(message.author.id)) return

  if (RATER_CUE.test(content)) {

    const repliedId = message.mentions.repliedUser?.id
    const mentionedUsers = [...message.mentions.users.values()].filter(
      u => !u.bot && u.id !== message.author.id && u.id !== message.client.user?.id && u.id !== repliedId,
    )
    const roleIds = [...message.mentions.roles.keys()]

    if (roleIds.length > 0 || mentionedUsers.length >= 2) {
      await handleTeamRater(message, roleIds, mentionedUsers.map(u => u.id))
      return
    }

    if (mentionedUsers.length === 1) {
      await handleRater(message, mentionedUsers[0].id, mentionedUsers[0].username)
      return
    }
  }

  await handleQA(message)
}
