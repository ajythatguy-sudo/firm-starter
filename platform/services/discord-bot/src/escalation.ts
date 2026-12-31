import {
  Client, EmbedBuilder, type TextChannel,
} from 'discord.js'
import { proposalsChannelId } from './config'
import { logBotEvent } from './db'

export interface EscalationAlertInput {
  category: string
  surface: string
  summary: string
  sender?: string | null
  threadUrl?: string | null
  confidence?: number
}

export async function postEscalationAlert(
  client: Client,
  input: EscalationAlertInput,
): Promise<{ ok: boolean; reason?: string }> {
  const channelId = proposalsChannelId()
  const ch = await client.channels.fetch(channelId)
  if (!ch || !ch.isTextBased() || !('send' in ch)) {
    return { ok: false, reason: 'proposals channel not text-based' }
  }
  const channel = ch as TextChannel

  const isLegal = input.category === 'legal_question'
  const title = isLegal
    ? '⚖️ Legal-threat-shaped message detected'
    : '🚩 Escalation flagged by classifier'
  const color = isLegal ? 0xb91c1c : 0xf59e0b

  const fields = [
    { name: 'Surface', value: input.surface, inline: true },
    { name: 'Category', value: input.category, inline: true },
    {
      name: 'Confidence',
      value: input.confidence != null ? `${Math.round(input.confidence * 100)}%` : '—',
      inline: true,
    },
  ]
  if (input.sender) {
    fields.push({ name: 'Sender', value: input.sender.slice(0, 200), inline: false })
  }
  if (input.threadUrl) {
    fields.push({ name: 'Thread', value: input.threadUrl, inline: false })
  }

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(input.summary?.slice(0, 1000) || '_(no summary)_')
    .addFields(fields)
    .setFooter({
      text: isLegal
        ? 'No autoreply was sent. Loop in legal counsel before responding.'
        : 'No autoreply was sent. A human should review this thread.',
    })
    .setTimestamp(new Date())

  try {
    const message = await channel.send({ embeds: [embed] })
    await logBotEvent({
      type: 'escalation_alert_posted',
      data: {
        category: input.category,
        surface: input.surface,
        confidence: input.confidence ?? null,
        messageId: message.id,
      },
    })
    return { ok: true }
  } catch (err: any) {
    console.error('[bot/escalation] post failed:', err?.message)
    return { ok: false, reason: err?.message }
  }
}
