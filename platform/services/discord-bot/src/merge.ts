import { Client, EmbedBuilder, type TextChannel } from 'discord.js'
import { getProposalById, setProposalStatus, logBotEvent } from './db'
import { getCheckStatus, getPullRequestHeadSha, markReadyForReview, squashMerge } from './github'
import { loadPolicy, proposalsChannelId } from './config'

const POLL_INTERVAL_MS = 30_000
const POLL_TIMEOUT_MS = 10 * 60 * 1000

export async function startMergeFlow(client: Client, proposalId: number): Promise<void> {
  const policy = loadPolicy()
  if (!policy.auto_merge_after_approval) {
    await logBotEvent({
      type: 'admin_approved',
      proposalId,
      data: { stage: 'auto_merge_disabled', note: 'bot-policy.yaml: auto_merge_after_approval=false' },
    })
    return
  }

  doMergeFlow(client, proposalId).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[bot/merge] flow failed for proposal ${proposalId}:`, msg)
  })
}

async function doMergeFlow(client: Client, proposalId: number): Promise<void> {
  const proposal = await getProposalById(proposalId)
  if (!proposal || !proposal.pr_number) {
    await logBotEvent({ type: 'admin_approved', proposalId, data: { stage: 'merge_aborted', reason: 'no_pr_number' } })
    return
  }

  const headSha = await getPullRequestHeadSha(proposal.pr_number)
  if (!headSha) {
    await setProposalStatus(proposalId, 'merge_failed')
    await editProposalMessage(client, proposalId, '❌ Could not fetch PR head SHA — merge aborted.')
    return
  }

  const requiredChecks = loadPolicy().ci_required_checks
  const start = Date.now()
  while (Date.now() - start < POLL_TIMEOUT_MS) {
    const status = await getCheckStatus(headSha, requiredChecks)
    if (status.state === 'success') break
    if (status.state === 'failure') {
      await setProposalStatus(proposalId, 'ci_failed')
      await logBotEvent({
        type: 'admin_approved',
        proposalId,
        data: { stage: 'ci_failed', details: status.details },
      })
      await editProposalMessage(
        client,
        proposalId,
        `❌ CI failed — required checks didn't pass:\n${formatCheckDetails(status.details)}`,
      )
      return
    }

    await sleep(POLL_INTERVAL_MS)
  }

  const finalStatus = await getCheckStatus(headSha, requiredChecks)
  if (finalStatus.state !== 'success') {
    await setProposalStatus(proposalId, 'ci_timeout')
    await logBotEvent({
      type: 'admin_approved',
      proposalId,
      data: { stage: 'ci_timeout', details: finalStatus.details },
    })
    await editProposalMessage(
      client,
      proposalId,
      `⏱️ CI didn't complete within 10 minutes — proposal parked. Re-run the flow from the AI Center.`,
    )
    return
  }

  const undrafted = await markReadyForReview(proposal.pr_number)
  if (!undrafted) {
    await setProposalStatus(proposalId, 'merge_failed')
    await editProposalMessage(client, proposalId, '❌ Could not un-draft the PR — try merging manually.')
    return
  }

  const mergeResult = await squashMerge(
    proposal.pr_number,
    `claude: fix ${proposal.error_class ?? 'error'} (proposal #${proposalId}, iter ${proposal.iteration})`,
  )
  if (!mergeResult.merged) {
    await setProposalStatus(proposalId, 'merge_failed')
    await logBotEvent({
      type: 'pr_merged',
      proposalId,
      data: { stage: 'merge_failed', error: mergeResult.error },
    })
    await editProposalMessage(client, proposalId, `❌ Merge failed: ${mergeResult.error ?? 'unknown'}`)
    return
  }

  await setProposalStatus(proposalId, 'merged', { approvedAt: false })
  await logBotEvent({
    type: 'pr_merged',
    proposalId,
    errorReportId: proposal.error_report_id,
    data: { mergeSha: mergeResult.sha, prNumber: proposal.pr_number },
  })
  await editProposalMessage(
    client,
    proposalId,
    `✅ Merged. Vercel will deploy in 2–5 minutes; reporter gets a "try again?" message after.`,
  )
}

function formatCheckDetails(details: Array<{ name: string; conclusion: string | null; status: string }>): string {
  return details.map(d => `• ${d.name}: ${d.conclusion ?? d.status}`).join('\n')
}

async function editProposalMessage(client: Client, proposalId: number, footerText: string): Promise<void> {
  const proposal = await getProposalById(proposalId)
  if (!proposal?.discord_dm_channel_id || !proposal.discord_dm_message_id) return
  try {
    const ch = await client.channels.fetch(proposal.discord_dm_channel_id)
    if (!ch || !('messages' in ch)) return
    const channel = ch as TextChannel
    const msg = await channel.messages.fetch(proposal.discord_dm_message_id)
    const existing = msg.embeds[0]
    const updated = EmbedBuilder.from(existing).setFooter({ text: footerText })
    await msg.edit({ embeds: [updated], components: [] })
  } catch (err: any) {
    console.error('[bot/merge] editProposalMessage failed:', err?.message)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export { proposalsChannelId } from './config'
