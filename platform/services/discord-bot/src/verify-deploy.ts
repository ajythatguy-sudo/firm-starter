import {
  Client, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  type ButtonInteraction, type Interaction,
} from 'discord.js'
import { getDiscordReportersForProposal, markBugPendingVerify, logBotEvent } from './db'

const FAQ_URL = 'https://example.com/#faq'
const DISCORD_SUPPORT_URL = 'https://example.com/support'

const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

export async function sendVerifyDmsForProposal(
  client: Client,
  input: { proposalId: number; vercelDeploymentUrl: string },
): Promise<{ attempted: number; sent: number; failed: Array<{ discordUserId: string; error: string }> }> {
  const reporters = await getDiscordReportersForProposal(input.proposalId)
  const failed: Array<{ discordUserId: string; error: string }> = []
  let sent = 0

  for (const r of reporters) {
    try {
      const user = await client.users.fetch(r.discordUserId)
      const embed = new EmbedBuilder()
        .setColor(0x10b981)
        .setTitle('Update: a fix for your issue just shipped')
        .setDescription(
          [
            "Could you give it another try and let me know if it's working?",
            '',
            `**Deployment:** ${input.vercelDeploymentUrl}`,
            '',
            'Two-button reply only — anything else gets escalated to a human.',
            `If you have an unrelated question, check the [FAQ](${FAQ_URL}) first or hop into [Discord support](${DISCORD_SUPPORT_URL}).`,
          ].join('\n'),
        )
        .setFooter({ text: "Reply via the buttons below — typed messages don't get processed here." })

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`verify:fixed:${r.bugReportId}`)
          .setLabel("Fixed ✅")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`verify:broken:${r.bugReportId}`)
          .setLabel('Still broken')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setLabel('FAQ')
          .setStyle(ButtonStyle.Link)
          .setURL(FAQ_URL),
      )

      await user.send({ embeds: [embed], components: [row] })
      await markBugPendingVerify(r.bugReportId, input.vercelDeploymentUrl)
      await logBotEvent({
        type: 'verify_loop_sent',
        proposalId: input.proposalId,
        discordUserId: r.discordUserId,
        data: { bugReportId: r.bugReportId, deployment: input.vercelDeploymentUrl, surface: 'discord_dm' },
      })
      sent++
    } catch (err: any) {

      failed.push({ discordUserId: r.discordUserId, error: err?.message ?? 'unknown' })
      await logBotEvent({
        type: 'verify_loop_sent',
        proposalId: input.proposalId,
        discordUserId: r.discordUserId,
        data: { bugReportId: r.bugReportId, surface: 'discord_dm', failed: true, reason: err?.message },
      }).catch(() => {})
    }
  }

  return { attempted: reporters.length, sent, failed }
}

export async function handleVerifyInteraction(interaction: Interaction): Promise<void> {
  if (!interaction.isButton()) return
  const customId = interaction.customId
  if (!customId.startsWith('verify:')) return
  const parts = customId.split(':')
  if (parts.length !== 3) return
  const action = parts[1]
  const bugReportId = parseInt(parts[2], 10)
  if (!Number.isFinite(bugReportId) || (action !== 'fixed' && action !== 'broken')) {
    await safeReply(interaction, "I couldn't parse that — try opening a ticket in #support.")
    return
  }

  if (!MAIN_APP_BASE_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    await safeReply(interaction, 'Main app not configured. A human teammate has been notified.')
    return
  }

  try {
    await interaction.deferReply({ ephemeral: true })
  } catch {

  }

  try {
    const res = await fetch(`${MAIN_APP_BASE_URL}/api/bot/verify-outcome`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({
        bugReportId,
        outcome: action === 'fixed' ? 'fixed' : 'still_broken',
        surface: 'discord',
        discordUserId: interaction.user.id,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      await interaction.editReply(`Couldn't record that — main app returned ${res.status}. Try again or open a ticket.`)
      return
    }
    const data: any = await res.json().catch(() => ({}))
    const replyText: string = typeof data?.replyText === 'string'
      ? data.replyText
      : 'Recorded — thanks. A human teammate will follow up if needed.'
    await interaction.editReply(replyText)
  } catch (err: any) {
    console.error('[verify-deploy] interaction handler failed:', err?.message)
    try {
      await interaction.editReply(`Couldn't reach the main app (${err?.message ?? 'network'}). A human will follow up.`)
    } catch {}
  }
}

async function safeReply(interaction: ButtonInteraction, content: string): Promise<void> {
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content, ephemeral: true })
    } else {
      await interaction.reply({ content, ephemeral: true })
    }
  } catch {}
}
