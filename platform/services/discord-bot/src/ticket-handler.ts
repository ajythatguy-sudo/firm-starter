import type { Message, TextChannel } from 'discord.js'
import { ChannelType, EmbedBuilder } from 'discord.js'
import {
  getOrCreateTicketState,
  recordTicketTurn,
  lockTicket,
  logBotEvent,
} from './db'
import { adminDiscordIds, proposalsChannelId } from './config'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL || ''
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || ''

const TICKET_NAME_PREFIXES = ['ticket-', 'support-', 'help-']

const MAX_BOT_TURNS = 4

const RE_SATISFIED = /\b(thanks|thank you|thx|ty|appreciate|resolved|fixed|all set|got it|that worked|works now|nevermind|never mind|nvm)\b/i
const RE_ESCALATE = /\b(lawyer|lawsuit|sue|sued|suing|attorney|chargeback|charge ?back|refund|cftc|regulator|nfa|fbi|ftc|police|fraud|scam)\b/i

const RE_TECHNICAL_ERROR = new RegExp([
  '(?:^|[^0-9])(500|501|502|503|504|401|403|408|429)(?:[^0-9]|$)',
  'internal\\s+server\\s+error',
  'bad\\s+gateway',
  'gateway\\s+timeout',
  'api\\s+(?:error|failed|failing|down|crash|unreachable|broken)',
  'something\\s+went\\s+wrong',
  'failed\\s+to\\s+fetch',
  'unhandled\\s+(?:promise|exception|rejection)',
  'white\\s+screen',
  'blank\\s+page',
  'page\\s+crashed?',
  'infinite\\s+(?:loading|spinner)',
  '\\b(?:volumetrica|deepcharts|deepdom|dxfeed)\\b.*\\b(?:down|outage|broken|not\\s+(?:working|loading))\\b',
].join('|'), 'i')

function isTicketChannel(message: Message): boolean {
  const ch = message.channel
  if (!('type' in ch) || ch.type !== ChannelType.GuildText) return false
  const text = ch as TextChannel

  if (TICKET_CATEGORY_ID && text.parentId === TICKET_CATEGORY_ID) return true

  const name = text.name?.toLowerCase() ?? ''
  for (const prefix of TICKET_NAME_PREFIXES) {
    if (name.startsWith(prefix)) return true
  }

  return false
}

export async function handleTicketMessage(message: Message): Promise<void> {

  if (message.author.bot) return

  if (!isTicketChannel(message)) return

  const admins = adminDiscordIds()
  if (admins.includes(message.author.id)) return

  const content = (message.content ?? '').trim()
  if (!content) return

  const channelId = message.channel.id
  const userId = message.author.id

  let state
  try {
    state = await getOrCreateTicketState(channelId, userId)
  } catch (err: any) {
    console.error('[ticket-handler] getOrCreateTicketState failed:', err?.message)
    return
  }

  if (state.claudeLocked) return

  if (state.discordUserId && state.discordUserId !== userId) return

  if (RE_SATISFIED.test(content) && state.turnCount > 0) {
    await sendSafe(message, "Glad I could help. I'll close out here — feel free to open another ticket anytime.")
    await lockTicket(channelId)
    await logBotEvent({
      type: 'admin_dm_posted',
      discordUserId: userId,
      data: { surface: 'ticket_satisfied', channelId, turnCount: state.turnCount },
    })
    return
  }

  if (RE_ESCALATE.test(content)) {
    await escalateTicket(message, state.turnCount, 'escalation_keyword')
    return
  }

  if (RE_TECHNICAL_ERROR.test(content)) {
    await escalateTicket(message, state.turnCount, 'technical_error')
    return
  }

  if (state.turnCount >= MAX_BOT_TURNS) {
    await escalateTicket(message, state.turnCount, 'max_turns')
    return
  }

  if (!MAIN_APP_BASE_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    console.warn('[ticket-handler] MAIN_APP_BASE_URL / SECRET not set — cannot classify, escalating')
    await escalateTicket(message, state.turnCount, 'config_missing')
    return
  }

  let resp: Response
  try {
    resp = await fetch(`${MAIN_APP_BASE_URL}/api/admin/internal/classify-ticket`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: content.slice(0, 2000),
        channelId,
        discordUserId: userId,
        pendingAction: state.pendingAction,

        attachments: message.attachments
          .filter(a => (a.contentType || '').startsWith('image/'))
          .map(a => ({ url: a.url, contentType: a.contentType })),
      }),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (err: any) {
    console.error('[ticket-handler] classify-ticket fetch failed:', err?.message)
    await escalateTicket(message, state.turnCount, 'classify_unreachable')
    return
  }

  if (!resp.ok) {
    console.error('[ticket-handler] classify-ticket returned', resp.status)
    await escalateTicket(message, state.turnCount, `classify_${resp.status}`)
    return
  }

  const data = (await resp.json().catch(() => ({}))) as {
    action?: 'reply' | 'escalate' | 'ignore'
    replyText?: string
    category?: string
    reason?: string
    closeTicket?: boolean
  }

  if (data.action === 'ignore') return

  if (data.action === 'escalate') {
    await escalateTicket(message, state.turnCount, data.reason || data.category || 'classifier_escalate')
    return
  }

  if (data.action === 'reply' && data.replyText) {
    await sendSafe(message, data.replyText)
    await recordTicketTurn({ channelId, category: data.category ?? null })
    if (data.closeTicket) {
      await lockTicket(channelId)
    }
    await logBotEvent({
      type: 'canned_reply_sent',
      discordUserId: userId,
      data: {
        surface: 'ticket_reply',
        channelId,
        category: data.category,
        turnCountBefore: state.turnCount,
        closedTicket: !!data.closeTicket,
      },
    })
    return
  }

  await escalateTicket(message, state.turnCount, 'unknown_action')
}

async function escalateTicket(message: Message, turnCount: number, reason: string): Promise<void> {
  const channelId = message.channel.id

  await sendSafe(message, `I've flagged this for a human teammate — someone will follow up here shortly. Thanks for your patience.`)

  await postTicketEscalationToProposals(message, turnCount, reason).catch(err => {
    console.error('[ticket-handler] post to proposals channel failed:', err?.message)
  })

  await lockTicket(channelId, { escalate: true })
  await logBotEvent({
    type: 'admin_dm_posted',
    discordUserId: message.author.id,
    data: {
      surface: 'ticket_escalated_to_proposals',
      channelId,
      reason,
      turnCount,
    },
  })
}

async function postTicketEscalationToProposals(
  triggeringMessage: Message,
  turnCount: number,
  reason: string,
): Promise<void> {
  const channelId = proposalsChannelId()
  if (!channelId) return
  const client = triggeringMessage.client
  const ch = await client.channels.fetch(channelId)
  if (!ch || !ch.isTextBased() || !('send' in ch)) return
  const proposalsChannel = ch as TextChannel

  const ticketChannelLink = `<#${triggeringMessage.channel.id}>`
  const customerLine = `<@${triggeringMessage.author.id}>`
  const messageSnippet = (triggeringMessage.content ?? '').slice(0, 600)
  const admins = adminDiscordIds()
  const mentionLine = admins.length > 0 ? admins.map(id => `<@${id}>`).join(' ') : ''

  const embed = new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle('🚨 Ticket escalated — needs human follow-up')
    .setDescription(messageSnippet || '_(no message body)_')
    .addFields(
      { name: 'Ticket channel', value: ticketChannelLink, inline: true },
      { name: 'Customer', value: customerLine, inline: true },
      { name: 'Reason', value: `\`${reason}\``, inline: true },
      { name: 'Bot turns before escalation', value: String(turnCount), inline: true },
    )
    .setFooter({ text: 'Customer was told a teammate will follow up. Click the channel link above.' })
    .setTimestamp(new Date())

  await proposalsChannel.send({
    content: mentionLine || undefined,
    embeds: [embed],
    allowedMentions: { parse: ['users'] },
  })
}

async function sendSafe(message: Message, text: string): Promise<void> {
  try {
    if ('send' in message.channel) {
      await (message.channel as TextChannel).send(text.slice(0, 1900))
    }
  } catch (err: any) {
    console.error('[ticket-handler] send failed:', err?.message)
  }
}
