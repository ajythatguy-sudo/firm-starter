import {
  Message,
  EmbedBuilder,
  ChannelType,
  Collection,
  type GuildBasedChannel,
  type TextChannel,
  type Guild,
} from 'discord.js'
import { adminDiscordIds } from './config'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || 'http://127.0.0.1:3000'
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || ''
const TICKET_NAME_PREFIXES = ['ticket-', 'support-', 'help-']

const GENERAL_CHANNEL_IDS = (process.env.GENERAL_CHANNEL_IDS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)

export const GUILD_MEMBERS_INTENT_ENABLED = process.env.ENABLE_GUILD_MEMBERS_INTENT === 'true'

const MAX_TICKET_CHANNELS = Number(process.env.TEAM_MAX_TICKET_CHANNELS || 50)
const PAGES_PER_TICKET = Number(process.env.TEAM_PAGES_PER_TICKET || 3)
const PAGES_PER_GENERAL = Number(process.env.TEAM_PAGES_PER_GENERAL || 3)
const MAX_TEAM_SIZE = Number(process.env.TEAM_MAX_MEMBERS || 25)
const MAX_STAFF_MESSAGES = 250
const MIN_MSGS_TO_RATE = 3
const RATE_CONCURRENCY = 4

const STALE_REPLY_MS = 72 * 60 * 60 * 1000

interface StaffMetrics {
  userId: string
  label: string
  ticketMessages: number
  generalMessages: number
  ticketsTouched: number
  firstResponses: number
  frtSamplesMs: number[]
  replySamplesMs: number[]
  transcript: string[]
}

function newMetrics(userId: string, label: string): StaffMetrics {
  return {
    userId,
    label,
    ticketMessages: 0,
    generalMessages: 0,
    ticketsTouched: 0,
    firstResponses: 0,
    frtSamplesMs: [],
    replySamplesMs: [],
    transcript: [],
  }
}

function channelIsTicket(ch: GuildBasedChannel | null): ch is TextChannel {
  if (!ch || ch.type !== ChannelType.GuildText) return false
  const text = ch as TextChannel
  if (TICKET_CATEGORY_ID && text.parentId === TICKET_CATEGORY_ID) return true
  const name = (text.name || '').toLowerCase()
  return TICKET_NAME_PREFIXES.some(p => name.startsWith(p))
}

interface StreamMsg {
  authorId: string
  isBot: boolean
  ts: number
  content: string
}

async function fetchChannelStream(ch: TextChannel, pages: number): Promise<{ msgs: StreamMsg[]; complete: boolean }> {
  const out: StreamMsg[] = []
  let before: string | undefined
  let complete = false
  for (let p = 0; p < pages; p++) {
    let batch: Collection<string, Message<true>>
    try {
      batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) })
    } catch {
      break
    }
    if (batch.size === 0) { complete = true; break }
    for (const m of batch.values()) {
      out.push({
        authorId: m.author.id,
        isBot: m.author.bot,
        ts: m.createdTimestamp,
        content: (m.content || '').trim(),
      })
    }
    before = batch.last()?.id
    if (batch.size < 100) { complete = true; break }
  }

  out.sort((a, b) => a.ts - b.ts)
  return { msgs: out, complete }
}

function accrueTicketChannel(
  stream: StreamMsg[],
  ratedIds: Set<string>,
  nonCustomerHumans: Set<string>,
  metricsById: Map<string, StaffMetrics>,
  channelLabel: string,

  allowFrt: boolean,
): void {
  const touchedThisChannel = new Set<string>()
  let pendingCustomerTs: number | null = null
  let firstStaffResponseDone = false

  for (const m of stream) {
    if (m.isBot) continue
    const isHumanStaff = nonCustomerHumans.has(m.authorId)

    if (isHumanStaff) {

      const mine = metricsById.get(m.authorId)
      if (mine) {
        if (!touchedThisChannel.has(m.authorId)) {
          touchedThisChannel.add(m.authorId)
          mine.ticketsTouched++
        }
        mine.ticketMessages++
        if (m.content && mine.transcript.length < MAX_STAFF_MESSAGES) {
          mine.transcript.push(`[${channelLabel}] ${m.content}`)
        }
      }

      if (pendingCustomerTs != null) {
        const gap = m.ts - pendingCustomerTs
        if (ratedIds.has(m.authorId) && mine) {
          mine.replySamplesMs.push(gap)
          if (!firstStaffResponseDone && allowFrt) {
            mine.firstResponses++
            mine.frtSamplesMs.push(gap)
          }
        }
        firstStaffResponseDone = true
        pendingCustomerTs = null
      }
    } else {

      if (pendingCustomerTs == null) pendingCustomerTs = m.ts
    }
  }
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function fmtDuration(ms: number): string {
  if (!ms || ms < 0) return 'n/a'
  const min = ms / 60000
  if (min < 1) return `${Math.round(ms / 1000)}s`
  if (min < 60) return `${Math.round(min)}m`
  const hrs = min / 60
  if (hrs < 24) return `${Math.floor(hrs)}h ${Math.round(min % 60)}m`
  const days = hrs / 24
  return `${days.toFixed(1)}d`
}

interface DerivedMetrics {
  ticketMessages: number
  generalMessages: number
  totalMessages: number
  ticketsTouched: number
  firstResponses: number
  medianFrtMs: number
  medianReplyMs: number
  avgReplyMs: number
  replyCount: number
  staleReplies: number
}

function deriveMetrics(m: StaffMetrics): DerivedMetrics {
  const fresh = m.replySamplesMs.filter(g => g <= STALE_REPLY_MS)
  const stale = m.replySamplesMs.length - fresh.length
  const freshFrt = m.frtSamplesMs.filter(g => g <= STALE_REPLY_MS)
  return {
    ticketMessages: m.ticketMessages,
    generalMessages: m.generalMessages,
    totalMessages: m.ticketMessages + m.generalMessages,
    ticketsTouched: m.ticketsTouched,
    firstResponses: m.firstResponses,
    medianFrtMs: median(freshFrt),
    medianReplyMs: median(fresh),
    avgReplyMs: fresh.length ? fresh.reduce((a, b) => a + b, 0) / fresh.length : 0,
    replyCount: fresh.length,
    staleReplies: stale,
  }
}

function formatMetricsForRater(d: DerivedMetrics): string {
  const frtClause = d.firstResponses && d.medianFrtMs ? ` (median first-response time ${fmtDuration(d.medianFrtMs)})` : ''
  return [
    'Objective metrics (computed from real message timestamps, not estimated):',
    `- Total messages: ${d.totalMessages} (${d.ticketMessages} in tickets, ${d.generalMessages} in general chat)`,
    `- Ticket threads participated in: ${d.ticketsTouched}`,
    `- First responses owned: ${d.firstResponses}${frtClause}`,
    `- In-conversation reply latency: median ${d.replyCount ? fmtDuration(d.medianReplyMs) : 'n/a'}, average ${d.replyCount ? fmtDuration(d.avgReplyMs) : 'n/a'} over ${d.replyCount} replies${d.staleReplies ? ` (+${d.staleReplies} replies after a >72h gap, excluded as ticket re-opens)` : ''}`,
  ].join('\n')
}

interface TeamMember {
  id: string
  label: string
}

async function resolveTeamMembers(
  guild: Guild,
  roleIds: string[],
  extraUserIds: string[],
): Promise<{ members: TeamMember[]; roleNames: string[]; truncated: number }> {
  const byId = new Map<string, TeamMember>()
  const roleNames: string[] = []

  if (roleIds.length > 0) {
    if (!GUILD_MEMBERS_INTENT_ENABLED) {
      throw new Error(
        'role expansion needs the Server Members privileged intent — enable it in the Discord Developer Portal (Bot → Privileged Gateway Intents → Server Members Intent), set ENABLE_GUILD_MEMBERS_INTENT=true, and redeploy the bot.',
      )
    }
    let all: Collection<string, import('discord.js').GuildMember>
    try {
      all = await guild.members.fetch()
    } catch (err: any) {
      throw new Error(`couldn't fetch server members (${err?.message || 'unknown'}) — is the Server Members intent enabled?`)
    }
    for (const roleId of roleIds) {
      const role = guild.roles.cache.get(roleId) || (await guild.roles.fetch(roleId).catch(() => null))
      if (role?.name) roleNames.push(role.name)
      for (const gm of all.values()) {
        if (gm.user.bot) continue
        if (gm.roles.cache.has(roleId)) {
          byId.set(gm.id, { id: gm.id, label: `@${gm.user.username}` })
        }
      }
    }
  }

  for (const uid of extraUserIds) {
    if (byId.has(uid)) continue
    let label = `<@${uid}>`
    const gm = await guild.members.fetch(uid).catch(() => null)
    if (gm) label = `@${gm.user.username}`
    byId.set(uid, { id: uid, label })
  }

  const members = [...byId.values()]
  const truncated = Math.max(0, members.length - MAX_TEAM_SIZE)
  return { members: members.slice(0, MAX_TEAM_SIZE), roleNames, truncated }
}

interface StaffGrade {
  overallGrade: string
  score: number
  dataSufficiency: string
  summary: string
  dimensions: Array<{ name: string; grade: string; note: string }>
  examples: string[]
  concerns: string[]
  messagesAnalyzed: number
  costCents: number
}

async function gradeOne(
  member: TeamMember,
  transcript: string,
  messagesAnalyzed: number,
  metricsBlock: string,
): Promise<StaffGrade | null> {
  try {
    const res = await fetch(`${MAIN_APP_BASE_URL}/api/admin/internal/rate-staff`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({
        staffLabel: member.label,
        jobQuery: 'support',
        transcript,
        messagesAnalyzed,
        metrics: metricsBlock,
        discordUserId: member.id,
      }),
      signal: AbortSignal.timeout(120_000),
    })
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok || !data?.ok || !data.rating) return null
    return data.rating as StaffGrade
  } catch {
    return null
  }
}

async function gradeAll(
  jobs: Array<{ member: TeamMember; transcript: string; count: number; metricsBlock: string }>,
): Promise<Map<string, StaffGrade | null>> {
  const results = new Map<string, StaffGrade | null>()
  let idx = 0
  async function worker() {
    while (idx < jobs.length) {
      const job = jobs[idx++]
      results.set(job.member.id, await gradeOne(job.member, job.transcript, job.count, job.metricsBlock))
    }
  }
  await Promise.all(Array.from({ length: Math.min(RATE_CONCURRENCY, jobs.length) }, worker))
  return results
}

function gradeColor(grade: string): number {
  const g = (grade || '').trim().toUpperCase().charAt(0)
  if (g === 'A') return 0x10b981
  if (g === 'B') return 0x22d3ee
  if (g === 'C') return 0xf59e0b
  if (g === 'D' || g === 'F') return 0xef4444
  return 0x64748b
}

function embedCharLen(e: EmbedBuilder): number {
  const d = e.data
  let n = (d.title?.length || 0) + (d.description?.length || 0) + (d.footer?.text?.length || 0)
  for (const f of d.fields || []) n += (f.name?.length || 0) + (f.value?.length || 0)
  return n
}

interface Row {
  member: TeamMember
  d: DerivedMetrics
  grade: StaffGrade | null
  rated: boolean
}

function leaderboardEmbed(title: string, rows: Row[], totalCostCents: number, caveats: string[]): EmbedBuilder {
  const ranked = [...rows].sort((a, b) => {
    const sa = a.grade?.score ?? -1
    const sb = b.grade?.score ?? -1
    if (sb !== sa) return sb - sa
    return b.d.totalMessages - a.d.totalMessages
  })
  const lines = ranked.map((r, i) => {
    const rank = `**${i + 1}.** ${r.member.label}`
    if (!r.rated) {
      return `${rank} — _insufficient data_ · ${r.d.totalMessages} msgs`
    }
    const g = r.grade!
    const frt = r.d.firstResponses ? ` · FRT ${fmtDuration(r.d.medianFrtMs)}` : ''
    const reply = r.d.replyCount ? ` · reply ${fmtDuration(r.d.medianReplyMs)}` : ''
    return `${rank} — **${g.overallGrade}** · ${g.score}/100 · ${r.d.totalMessages} msgs${frt}${reply}`
  })
  const embed = new EmbedBuilder()
    .setColor(0x6366f1)
    .setTitle(title)
    .setDescription(lines.join('\n').slice(0, 4000) || '_no members to rate_')
  if (caveats.length) {
    embed.addFields({ name: 'Notes', value: caveats.map(c => `• ${c}`).join('\n').slice(0, 1024) })
  }
  embed.setFooter({
    text: `Assistive summary for a human manager · scan-only live Discord (deleted/older msgs invisible) · $${(totalCostCents / 100).toFixed(3)}`,
  })
  embed.setTimestamp(new Date())
  return embed
}

function detailEmbed(row: Row): EmbedBuilder {
  const { member, d, grade } = row
  const embed = new EmbedBuilder()
    .setColor(grade ? gradeColor(grade.overallGrade) : 0x64748b)
    .setTitle(`🧾 ${member.label}${grade ? ` — ${grade.overallGrade} · ${grade.score}/100` : ' — insufficient data'}`)

  if (grade?.summary) embed.setDescription(grade.summary.slice(0, 1200))

  embed.addFields({
    name: 'Metrics',
    value: [
      `Messages: **${d.totalMessages}** (${d.ticketMessages} ticket / ${d.generalMessages} general)`,
      `Tickets touched: **${d.ticketsTouched}**`,
      `First responses: **${d.firstResponses}**${d.firstResponses && d.medianFrtMs ? ` · median FRT **${fmtDuration(d.medianFrtMs)}**` : ''}`,
      `Reply latency: ${d.replyCount ? `median **${fmtDuration(d.medianReplyMs)}**, avg **${fmtDuration(d.avgReplyMs)}** (${d.replyCount})` : '**n/a**'}${d.staleReplies ? ` · ${d.staleReplies} stale` : ''}`,
    ].join('\n').slice(0, 1024),
    inline: false,
  })

  if (grade && Array.isArray(grade.dimensions) && grade.dimensions.length) {
    const dims = grade.dimensions
      .slice(0, 6)
      .map(x => `**${x.name}** — ${x.grade}: ${String(x.note || '').slice(0, 140)}`)
      .join('\n')
    embed.addFields({ name: 'Dimensions', value: dims.slice(0, 1024), inline: false })
  }
  if (grade && Array.isArray(grade.concerns) && grade.concerns.length) {
    const cn = grade.concerns.slice(0, 3).map(c => `• ${String(c).slice(0, 180)}`).join('\n')
    embed.addFields({ name: '⚠️ Concerns', value: cn.slice(0, 1024), inline: false })
  }
  const conf = grade?.dataSufficiency || 'low'
  embed.setFooter({ text: `${grade?.messagesAnalyzed ?? d.totalMessages} msgs · ${conf} data${conf === 'high' ? '' : ' — provisional'}` })
  return embed
}

export async function handleTeamRater(
  message: Message,
  roleIds: string[],
  extraUserIds: string[],
): Promise<void> {
  const guild = message.guild
  const channel = message.channel as TextChannel
  if (!guild) {
    await message.reply('I can only rate a team inside a server channel.').catch(() => {})
    return
  }

  let resolved: Awaited<ReturnType<typeof resolveTeamMembers>>
  try {
    resolved = await resolveTeamMembers(guild, roleIds, extraUserIds)
  } catch (err: any) {
    await message.reply(`⚠️ ${err?.message || 'Could not resolve team members.'}`).catch(() => {})
    return
  }

  const { members, roleNames, truncated } = resolved
  if (members.length === 0) {
    await message.reply('No members found for that role / user list, so there is nothing to rate.').catch(() => {})
    return
  }

  const roleLabel = roleNames.length ? roleNames.join(', ') : 'support team'
  await channel
    .send(`🔎 Scanning live ticket history + general chat for **${members.length}** member(s) of **${roleLabel}**… this can take a moment.`)
    .catch(() => {})
  await channel.sendTyping().catch(() => {})

  const ratedIds = new Set(members.map(m => m.id))
  const adminIds = new Set(adminDiscordIds())
  const nonCustomerHumans = new Set<string>([...ratedIds, ...adminIds])
  const metricsById = new Map<string, StaffMetrics>()
  for (const m of members) metricsById.set(m.id, newMetrics(m.id, m.label))

  const caveats: string[] = []
  if (truncated > 0) caveats.push(`${truncated} additional member(s) over the ${MAX_TEAM_SIZE}-member cap were not rated.`)

  caveats.push('Only the rated members + configured admins are treated as staff; other helpers count as customers in the timing math.')

  let ticketChannelsScanned = 0
  let ticketChannelsTotal = 0
  try {
    const all = await guild.channels.fetch()
    const ticketChannels = [...all.values()].filter(channelIsTicket)

    ticketChannels.sort((a, b) => {
      const la = a.lastMessageId ? BigInt(a.lastMessageId) : 0n
      const lb = b.lastMessageId ? BigInt(b.lastMessageId) : 0n
      return lb > la ? 1 : lb < la ? -1 : 0
    })
    ticketChannelsTotal = ticketChannels.length
    for (const ch of ticketChannels.slice(0, MAX_TICKET_CHANNELS)) {
      const { msgs, complete } = await fetchChannelStream(ch, PAGES_PER_TICKET)
      if (msgs.length === 0) continue
      accrueTicketChannel(msgs, ratedIds, nonCustomerHumans, metricsById, `#${ch.name}`, complete)
      ticketChannelsScanned++
    }
    if (ticketChannelsTotal > MAX_TICKET_CHANNELS) {
      caveats.push(`Scanned the ${MAX_TICKET_CHANNELS} most recent ticket channels of ${ticketChannelsTotal}.`)
    }
  } catch (err: any) {
    caveats.push(`Ticket scan partial (${err?.message || 'error'}).`)
  }

  for (const gid of GENERAL_CHANNEL_IDS) {
    const ch = guild.channels.cache.get(gid) || (await guild.channels.fetch(gid).catch(() => null))
    if (!ch || ch.type !== ChannelType.GuildText) continue
    const text = ch as TextChannel
    const { msgs } = await fetchChannelStream(text, PAGES_PER_GENERAL)
    for (const m of msgs) {
      if (m.isBot) continue
      const mine = metricsById.get(m.authorId)
      if (!mine) continue
      mine.generalMessages++
      if (m.content && mine.transcript.length < MAX_STAFF_MESSAGES) {
        mine.transcript.push(`[#${text.name}] ${m.content}`)
      }
    }
  }
  if (GENERAL_CHANNEL_IDS.length === 0) {
    caveats.push('General-chat scan skipped (set GENERAL_CHANNEL_IDS to include it).')
  }

  const rows: Row[] = []
  const jobs: Array<{ member: TeamMember; transcript: string; count: number; metricsBlock: string }> = []
  for (const member of members) {
    const m = metricsById.get(member.id)!
    const d = deriveMetrics(m)
    const count = m.transcript.length
    if (d.totalMessages >= MIN_MSGS_TO_RATE && count > 0) {
      jobs.push({
        member,
        transcript: m.transcript.join('\n'),
        count,
        metricsBlock: formatMetricsForRater(d),
      })
    }
    rows.push({ member, d, grade: null, rated: false })
  }

  const grades = await gradeAll(jobs)
  let totalCostCents = 0
  for (const row of rows) {
    const g = grades.get(row.member.id)
    if (g) {
      row.grade = g
      row.rated = true
      totalCostCents += Number(g.costCents) || 0
    }
  }

  const notRated = rows.filter(r => !r.rated).length
  if (notRated > 0) caveats.push(`${notRated} member(s) had too few visible messages to grade (shown with counts only).`)

  const title = `🧾 Team support review — ${roleLabel} (${members.length})`
  await channel.send({ embeds: [leaderboardEmbed(title, rows, totalCostCents, caveats)] }).catch(() => {})

  const ordered = [...rows].sort((a, b) => (b.grade?.score ?? -1) - (a.grade?.score ?? -1))
  let batch: EmbedBuilder[] = []
  let batchChars = 0
  for (const row of ordered) {
    const e = detailEmbed(row)
    const len = embedCharLen(e)
    if (batch.length > 0 && (batch.length >= 10 || batchChars + len > 5500)) {
      await channel.send({ embeds: batch }).catch(() => {})
      batch = []
      batchChars = 0
    }
    batch.push(e)
    batchChars += len
  }
  if (batch.length) await channel.send({ embeds: batch }).catch(() => {})
}
