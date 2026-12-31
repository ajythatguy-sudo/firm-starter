const DISCORD_BOT_INTERNAL_URL = process.env.DISCORD_BOT_INTERNAL_URL
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

export async function postProposalToBot(proposalId: number): Promise<{ ok: boolean; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, error: 'bot URL or secret not configured' }
  }
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/dm-proposal`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ proposalId }),

      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      return { ok: false, error: `bot returned ${res.status}` }
    }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

export async function notifyBotOfDeploy(input: {
  proposalId: number
  vercelDeploymentUrl: string
}): Promise<{ ok: boolean; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, error: 'bot URL or secret not configured' }
  }
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/verify-deploy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      return { ok: false, error: `bot returned ${res.status}` }
    }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

export function isBotConfigured(): boolean {
  return !!(DISCORD_BOT_INTERNAL_URL && DISCORD_BOT_INTERNAL_SECRET)
}

export async function postToProposals(input: { content?: string; embed?: any }): Promise<{ ok: boolean; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, error: 'bot URL or secret not configured' }
  }
  const channelId = process.env.DISCORD_PROPOSALS_CHANNEL_ID
  if (!channelId) return { ok: false, error: 'DISCORD_PROPOSALS_CHANNEL_ID not set on Vercel' }
  if (!input.content && !input.embed) return { ok: false, error: 'content or embed required' }
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/post-message`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ channelId, content: input.content, embed: input.embed }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return { ok: false, error: `bot returned ${res.status}` }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

export async function postPayoutAnnouncement(input: {
  amountUsd: number

  fileBase64: string
  filename: string
  firstName?: string
}): Promise<{ ok: boolean; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, error: 'bot URL or secret not configured' }
  }
  const channelId = process.env.DISCORD_PAYOUTS_CHANNEL_ID
  if (!channelId) return { ok: false, error: 'DISCORD_PAYOUTS_CHANNEL_ID not set on Vercel' }
  if (!input.fileBase64) return { ok: false, error: 'fileBase64 required' }
  const amount = `$${(Number(input.amountUsd) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const content = `🎉 **New Payout!** (${amount})`
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/post-message`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify({
        channelId,
        content,
        files: [{ name: input.filename || 'payout.png', contentBase64: input.fileBase64 }],
      }),
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return { ok: false, error: `bot returned ${res.status}` }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

export interface EscalationAlertInput {

  category: string

  surface: string

  summary: string

  sender?: string | null

  threadUrl?: string | null

  confidence?: number
}

export async function postEscalationAlert(input: EscalationAlertInput): Promise<{ ok: boolean; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, error: 'bot URL or secret not configured' }
  }
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/escalation-alert`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      return { ok: false, error: `bot returned ${res.status}` }
    }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message }
  }
}

export async function postPayoutAutoDenyAlert(input: {
  payoutId: string
  amount: number
  traderName: string
  traderEmail: string
  kycStatus: string | null
  accountId: string
  violationsSummary: string
  conductRationale: string[] | null | undefined
}): Promise<{ ok: boolean; error?: string }> {
  const dashboardUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/admin/payouts`
  const csvUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/api/admin/payouts/trades/${input.payoutId}`
  const rationale = (input.conductRationale || []).slice(0, 6).map(r => `• ${r}`).join('\n')
  const summaryBlock = [
    `AI eval **auto-DENIED** a $${input.amount.toLocaleString()} payout. Trader has been emailed the reason.`,
    '',
    `**Reason:** ${input.violationsSummary?.slice(0, 600) || '(no summary)'}`,
    rationale ? `\n**Conduct flags:**\n${rationale}` : '',
    `\nDownload trade CSV (admin login required):\n${csvUrl}`,
    `\nIf you disagree, reopen from:\n${dashboardUrl}`,
  ].join('\n')
  return postEscalationAlert({
    category: 'payout_auto_denied',
    surface: 'ai_eval',
    summary: summaryBlock,
    sender: `${input.traderName} <${input.traderEmail}> · KYC: ${input.kycStatus ?? 'unknown'} · Account ${input.accountId}`,
    threadUrl: dashboardUrl,
  })
}

export async function postPayoutAutoApproveAlert(input: {
  payoutId: string
  amount: number
  traderName: string
  traderEmail: string
  kycStatus: string | null
  accountId: string
  withWarning: boolean
  warningDetail: string | null
  paymentMethod: string | null
}): Promise<{ ok: boolean; error?: string }> {
  const dashboardUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/admin/payouts`
  const verdictLabel = input.withWarning ? '**auto-APPROVED · WARNING**' : '**auto-APPROVED**'
  const rail = (input.paymentMethod || 'unknown').toLowerCase()
  const summaryBlock = [
    `AI eval ${verdictLabel} a $${input.amount.toLocaleString()} payout. ${input.withWarning ? 'First-offense warning recorded on the account.' : 'No conduct flags.'}`,
    '',
    `**Rail:** ${rail} → ${rail === 'ach' || rail === 'wire' || rail === 'international_wire' ? 'Mercury propose' : rail === 'wise' ? 'Wise propose' : 'manual handling (no auto-dispatch)'}`,
    input.withWarning && input.warningDetail ? `\n**Warning:** ${input.warningDetail.slice(0, 400)}` : '',
    `\nAdmin dashboard:\n${dashboardUrl}`,
  ].join('\n')
  return postEscalationAlert({
    category: input.withWarning ? 'payout_auto_approved_with_warning' : 'payout_auto_approved',
    surface: 'ai_eval',
    summary: summaryBlock,
    sender: `${input.traderName} <${input.traderEmail}> · KYC: ${input.kycStatus ?? 'unknown'} · Account ${input.accountId}`,
    threadUrl: dashboardUrl,
  })
}

export interface FetchedPayoutMessage {
  id: string
  channelId: string
  authorId: string
  authorUsername: string
  authorAvatarUrl: string | null
  content: string | null
  postedAt: string
  attachments: Array<{
    filename: string
    contentType: string
    sizeBytes: number
    dataBase64: string
    discordUrl: string
  }>
}

export async function fetchChannelPayouts(input: {
  channelId: string
  limit?: number
  after?: string
}): Promise<{ ok: boolean; messages: FetchedPayoutMessage[]; error?: string }> {
  if (!DISCORD_BOT_INTERNAL_URL || !DISCORD_BOT_INTERNAL_SECRET) {
    return { ok: false, messages: [], error: 'bot URL or secret not configured' }
  }
  try {
    const res = await fetch(`${DISCORD_BOT_INTERNAL_URL}/fetch-channel-payouts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
      },
      body: JSON.stringify(input),

      signal: AbortSignal.timeout(45_000),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { ok: false, messages: [], error: `bot returned ${res.status}: ${text.slice(0, 200)}` }
    }
    const data = await res.json()
    return { ok: true, messages: Array.isArray(data.messages) ? data.messages : [] }
  } catch (err: any) {
    return { ok: false, messages: [], error: err?.message }
  }
}
