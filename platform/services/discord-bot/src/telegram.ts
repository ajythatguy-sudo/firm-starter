const TELEGRAM_API_BASE = 'https://api.telegram.org'

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || ''
const OWNER_USER_ID = process.env.TELEGRAM_OWNER_USER_ID || ''
const TEAM_GROUP_ID = process.env.TELEGRAM_TEAM_GROUP_ID || ''
const TOPIC_PAYOUT_REVIEW = process.env.TELEGRAM_TOPIC_PAYOUT_REVIEW || ''
const TOPIC_OPS_BRIEF = process.env.TELEGRAM_TOPIC_OPS_BRIEF || ''
const TOPIC_INCIDENTS = process.env.TELEGRAM_TOPIC_INCIDENTS || ''
const TOPIC_BUILD_LOG = process.env.TELEGRAM_TOPIC_BUILD_LOG || ''

export function isTelegramConfigured(): boolean {
  return !!TOKEN && !!OWNER_USER_ID
}

export function telegramConfigSummary(): {
  configured: boolean
  hasToken: boolean
  hasAjId: boolean
  hasTeamGroup: boolean
  topics: { payoutReview: boolean; opsBrief: boolean; incidents: boolean; buildLog: boolean }
} {
  return {
    configured: isTelegramConfigured(),
    hasToken: !!TOKEN,
    hasAjId: !!OWNER_USER_ID,
    hasTeamGroup: !!TEAM_GROUP_ID,
    topics: {
      payoutReview: !!TOPIC_PAYOUT_REVIEW,
      opsBrief: !!TOPIC_OPS_BRIEF,
      incidents: !!TOPIC_INCIDENTS,
      buildLog: !!TOPIC_BUILD_LOG,
    },
  }
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

interface SendMessageParams {
  chatId: string
  threadId?: string
  text: string
}

async function sendMessage(p: SendMessageParams): Promise<{ ok: boolean; error?: string }> {
  if (!TOKEN) return { ok: false, error: 'TELEGRAM_BOT_TOKEN not set' }
  if (!p.chatId) return { ok: false, error: 'chatId empty' }

  const url = `${TELEGRAM_API_BASE}/bot${TOKEN}/sendMessage`
  const body: Record<string, unknown> = {
    chat_id: p.chatId,
    text: p.text.slice(0, 4000),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  }
  if (p.threadId) body.message_thread_id = Number(p.threadId)

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      const errText = (await res.text()).slice(0, 500)
      console.warn(`[telegram] sendMessage HTTP ${res.status}: ${errText}`)
      return { ok: false, error: `${res.status}: ${errText}` }
    }
    return { ok: true }
  } catch (err: any) {
    console.warn(`[telegram] sendMessage failed: ${err?.message}`)
    return { ok: false, error: err?.message ?? 'unknown' }
  }
}

export async function notifyAj(text: string): Promise<void> {
  if (!isTelegramConfigured()) return
  await sendMessage({ chatId: OWNER_USER_ID, text })
}

export async function notifyTeamTopic(
  topic: 'payout_review' | 'ops_brief' | 'incidents' | 'build_log',
  text: string,
): Promise<void> {
  if (!isTelegramConfigured() || !TEAM_GROUP_ID) return
  const threadId =
      topic === 'payout_review' ? TOPIC_PAYOUT_REVIEW
    : topic === 'ops_brief'     ? TOPIC_OPS_BRIEF
    : topic === 'incidents'     ? TOPIC_INCIDENTS
    : topic === 'build_log'     ? TOPIC_BUILD_LOG
    : ''
  if (!threadId) {

    await sendMessage({ chatId: TEAM_GROUP_ID, text })
    return
  }
  await sendMessage({ chatId: TEAM_GROUP_ID, threadId, text })
}

export interface PayoutFiledInput {
  rail: 'mercury' | 'wise'
  payoutRequestId: string
  traderName: string
  grossAmountUsd: number
  netAmountUsd: number
  paymentMethod: string

  vendorTransferId: string

  vendorStatus: string

  targetCurrency?: string
}

export async function notifyPayoutFiled(p: PayoutFiledInput): Promise<void> {
  const railLabel = p.rail === 'mercury' ? 'Mercury' : 'Wise'
  const trailingNote =
    p.rail === 'mercury'
      ? `<i>Awaiting Mercury mobile-app 2FA approval (second admin, separate device).</i>`
      : `<i>Wise funded. Watching state via polling cron until <code>outgoing_payment_sent</code>.</i>`
  const currencyLine = p.targetCurrency && p.targetCurrency !== 'USD'
    ? `\nTarget currency: ${escapeHtml(p.targetCurrency)}`
    : ''
  const text =
    `<b>💰 Payout filed with ${escapeHtml(railLabel)}</b>\n` +
    `Trader: <b>${escapeHtml(p.traderName)}</b>\n` +
    `Gross: $${p.grossAmountUsd.toLocaleString()}  →  Net wire: $${p.netAmountUsd.toLocaleString()}` +
    currencyLine + `\n` +
    `Method: ${escapeHtml(p.paymentMethod)}\n` +
    `${escapeHtml(railLabel)} status: <b>${escapeHtml(p.vendorStatus)}</b>\n` +
    `${escapeHtml(railLabel)} txn: <code>${escapeHtml(p.vendorTransferId)}</code>\n` +
    `Payout: <code>${escapeHtml(p.payoutRequestId)}</code>\n` +
    `\n${trailingNote}`
  await notifyTeamTopic('payout_review', text)
}

export interface StuckAccountInput {
  count: number
  accounts: Array<{ tradeAccountId: string; userEmail: string; minutesStuck: number }>
}

export async function notifyStuckAccounts(p: StuckAccountInput): Promise<void> {
  if (p.count === 0) return
  const lines = p.accounts.slice(0, 10).map(a =>
    `• <code>${escapeHtml(a.tradeAccountId)}</code> · ${escapeHtml(a.userEmail)} · stuck ${a.minutesStuck}m`
  )
  const more = p.accounts.length > 10 ? `\n…and ${p.accounts.length - 10} more` : ''
  const text =
    `<b>🟡 Stuck initialized accounts</b>: ${p.count}\n` +
    lines.join('\n') + more
  await notifyTeamTopic('ops_brief', text)
  if (p.count >= 5) await notifyAj(text)
}

export interface IncidentInput {
  source: string
  severity: 'warn' | 'error' | 'critical'
  summary: string
  detail?: string
}

export async function notifyIncident(p: IncidentInput): Promise<void> {
  const sev =
      p.severity === 'critical' ? '🚨🚨🚨'
    : p.severity === 'error'    ? '🚨'
    :                              '⚠️'
  const text =
    `${sev} <b>${escapeHtml(p.severity.toUpperCase())}</b> · ${escapeHtml(p.source)}\n` +
    `${escapeHtml(p.summary)}` +
    (p.detail ? `\n\n${escapeHtml(p.detail.slice(0, 1200))}` : '')
  await notifyTeamTopic('incidents', text)
  if (p.severity !== 'warn') await notifyAj(text)
}
