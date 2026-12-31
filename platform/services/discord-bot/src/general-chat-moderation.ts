import type { Message, TextChannel, Client } from 'discord.js'
import {
  getChatModerationRules,
  bumpChatModerationRuleHit,
  recordChatModerationHit,
  logBotEvent,
  countRecentBotEvents,
  type ChatModerationRule,
} from './db'
import { adminDiscordIds } from './config'

const SUPPORT_EMAIL = 'support@example.com'

const DEFAULT_NOTICE =
  'Your message in the chat was removed because it matched our community guidelines.'

const NOTICE_TTL_MS = 15_000

const CACHE_TTL_MS = 30_000

const NOTICE_CAP_PER_HOUR = 3

const REGEX_INPUT_CAP = 1000

const FALLBACK_MARKER = '⁣'

const MODERATED_CHANNEL_IDS = new Set(
  (process.env.MODERATED_CHANNEL_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
)

interface CompiledRule {
  rule: ChatModerationRule

  find: (text: string) => string | null
}

let cache: { at: number; matchers: CompiledRule[] } | null = null

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function wordPattern(kw: string): RegExp {
  const left = /\w/.test(kw[0]) ? '(?<!\\w)' : ''
  const right = /\w/.test(kw[kw.length - 1]) ? '(?!\\w)' : ''
  return new RegExp(`${left}${escapeRegex(kw)}${right}`, 'i')
}

function looksCatastrophic(pattern: string): boolean {

  if (/[(\[][^)\]]*[+*][^)\]]*[)\]]\s*[+*{]/.test(pattern)) return true

  if (/[+*]\s*[+*]/.test(pattern)) return true
  return false
}

function compile(rule: ChatModerationRule): CompiledRule | null {
  const kw = (rule.keyword || '').trim()
  if (!kw) return null

  if (rule.matchMode === 'substring') {

    const re = new RegExp(escapeRegex(kw), 'i')
    return { rule, find: (t) => t.match(re)?.[0] ?? null }
  }

  if (rule.matchMode === 'regex') {
    if (looksCatastrophic(kw)) {
      console.error('[chat-moderation] skipping rule', rule.id, '- pattern looks ReDoS-prone:', kw.slice(0, 80))
      return null
    }
    let re: RegExp
    try {
      re = new RegExp(kw, 'i')
    } catch (err: any) {

      console.error('[chat-moderation] skipping rule', rule.id, '- bad regex:', err?.message)
      return null
    }
    return {
      rule,
      find: (t) => {
        const probe = t.length > REGEX_INPUT_CAP ? t.slice(0, REGEX_INPUT_CAP) : t
        try { return probe.match(re)?.[0] ?? null } catch { return null }
      },
    }
  }

  try {
    const re = wordPattern(kw)
    return { rule, find: (t) => t.match(re)?.[0] ?? null }
  } catch {
    const re = new RegExp(escapeRegex(kw), 'i')
    return { rule, find: (t) => t.match(re)?.[0] ?? null }
  }
}

async function getMatchers(): Promise<CompiledRule[]> {
  const now = Date.now()
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.matchers
  let rules: ChatModerationRule[]
  try {
    rules = await getChatModerationRules()
  } catch (err: any) {
    console.error('[chat-moderation] rule read failed, serving last cache:', err?.message)
    return cache?.matchers ?? []
  }
  const matchers = rules.map(compile).filter((m): m is CompiledRule => m !== null)
  cache = { at: now, matchers }
  return matchers
}

function buildNotice(rule: ChatModerationRule): string {
  const base = (rule.noticeText && rule.noticeText.trim()) ? rule.noticeText.trim() : DEFAULT_NOTICE
  if (base.toLowerCase().includes(SUPPORT_EMAIL.toLowerCase())) return base
  return `${base}\n\nNeed help? Email ${SUPPORT_EMAIL} and our team will assist you.`
}

async function deliverNotice(message: Message, text: string): Promise<'dm' | 'channel' | 'none'> {
  try {
    await message.author.send(text)
    return 'dm'
  } catch {

  }
  try {
    const ch = message.channel
    if ('send' in ch) {
      const sent = await (ch as TextChannel).send({

        content: `<@${message.author.id}> ${text}${FALLBACK_MARKER}`,
        allowedMentions: { users: [message.author.id] },
      })
      setTimeout(() => { sent.delete().catch(() => {}) }, NOTICE_TTL_MS)
      return 'channel'
    }
  } catch (err: any) {
    console.error('[chat-moderation] channel-notice fallback failed:', err?.message)
  }
  return 'none'
}

export async function handleGeneralChatModeration(message: Message): Promise<void> {

  if (message.author.bot) return
  if (MODERATED_CHANNEL_IDS.size === 0) return
  if (message.guild === null) return
  if (!MODERATED_CHANNEL_IDS.has(message.channelId)) return

  const content = (message.content ?? '').trim()
  if (!content) return

  if (adminDiscordIds().includes(message.author.id)) return

  const matchers = await getMatchers()
  if (matchers.length === 0) return

  let hit: CompiledRule | null = null
  let matchedText: string | null = null
  for (const m of matchers) {
    let found: string | null = null
    try { found = m.find(content) } catch { found = null }
    if (found !== null) { hit = m; matchedText = found; break }
  }
  if (!hit) return

  const userId = message.author.id
  const channelId = message.channelId
  const channelName = 'name' in message.channel ? (message.channel.name ?? null) : null

  const evidence = {
    ruleId: hit.rule.id,
    keyword: hit.rule.keyword,
    matchMode: hit.rule.matchMode,
    matchedText,
    messageText: content,
    discordUserId: userId,
    discordUsername: message.author.username ?? null,
    channelId,
    channelName,
    messageId: message.id,
  }

  let deleted = false
  try {
    await message.delete()
    deleted = true
  } catch (err: any) {
    console.error('[chat-moderation] delete failed (check Manage Messages perm):', err?.message)
  }

  if (!deleted) {

    await recordChatModerationHit({ ...evidence, action: 'delete_failed', deleted: false })
    await logBotEvent({
      type: 'chat_message_moderated',
      discordUserId: userId,
      data: { action: 'delete_failed', ruleId: hit.rule.id, keyword: hit.rule.keyword, matchMode: hit.rule.matchMode, channelId, deleted: false },
    })
    return
  }

  let deliveredVia: 'dm' | 'channel' | 'none' = 'none'
  let action: 'notice_delivered' | 'notice_capped' | 'notice_failed' = 'notice_failed'

  const recentNotices = await countRecentBotEvents({
    type: 'chat_message_moderated',
    discordUserId: userId,
    hours: 1,
    dataAction: 'notice_delivered',
  })

  if (recentNotices >= NOTICE_CAP_PER_HOUR) {
    action = 'notice_capped'
  } else {
    deliveredVia = await deliverNotice(message, buildNotice(hit.rule))
    action = deliveredVia === 'none' ? 'notice_failed' : 'notice_delivered'
  }

  await bumpChatModerationRuleHit(hit.rule.id)
  await recordChatModerationHit({ ...evidence, action, deleted })
  await logBotEvent({
    type: 'chat_message_moderated',
    discordUserId: userId,
    data: {
      action,
      ruleId: hit.rule.id,
      keyword: hit.rule.keyword,
      matchMode: hit.rule.matchMode,
      channelId,
      deleted,
      deliveredVia,
    },
  })
}

export async function sweepStaleModerationNotices(client: Client): Promise<void> {
  if (MODERATED_CHANNEL_IDS.size === 0) return
  const selfId = client.user?.id
  if (!selfId) return
  for (const channelId of MODERATED_CHANNEL_IDS) {
    try {
      const ch = await client.channels.fetch(channelId)
      if (!ch || !('messages' in ch)) continue
      const recent = await (ch as TextChannel).messages.fetch({ limit: 30 })
      for (const msg of recent.values()) {
        if (msg.author?.id === selfId && msg.content.includes(FALLBACK_MARKER)) {
          await msg.delete().catch(() => {})
        }
      }
    } catch (err: any) {
      console.error('[chat-moderation] stale-notice sweep failed for', channelId, ':', err?.message)
    }
  }
}
