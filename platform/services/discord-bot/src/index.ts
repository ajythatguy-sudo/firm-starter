import { Client, GatewayIntentBits, Events, AttachmentBuilder } from 'discord.js'
import http from 'http'
import crypto from 'crypto'
import { handleInteraction, postProposal } from './proposal'
import { handleIncomingPayoutProposal } from './payout-proposal'
import { handleIncomingWisePayoutProposal, pollWiseTransfers } from './wise-payout-proposal'
import { pollPendingMercurySends } from './mercury-poll'
import { handleIncomingAffiliatePayout, pollAffiliateMercurySends, type AffiliatePollItem } from './affiliate-payout'
import { handleIncomingAffiliateWisePayout, pollAffiliateWiseTransfers, type AffiliateWisePollItem } from './affiliate-wise-payout'
import { sendVerifyDmsForProposal, handleVerifyInteraction } from './verify-deploy'
import { handlePasswordResetDm } from './password-reset-dm'
import { handleResendCredentialsDm } from './resend-credentials-dm'
import { handleTicketMessage } from './ticket-handler'
import { handleAdminInsightsMessage } from './admin-insights'
import { handleGeneralChatModeration, sweepStaleModerationNotices } from './general-chat-moderation'
import { postEscalationAlert } from './escalation'
import {
  ensureBotColumns,
  ensurePayoutExecutionColumns,
  assertPayoutMoneyAuthoritySchemaReady,
  ping as dbPing,
  shutdown as dbShutdown,
  logBotEvent,
} from './db'
import { loadPolicy } from './config'
import {
  startWealthchartsConsumer,
  stopWealthchartsConsumer,
  getConsumerLiveness,
} from './wc-stream-consumer'
import {
  startPayoutExecutionRecoveryLoop,
  stopPayoutExecutionRecoveryLoop,
} from './payout-execution-recovery'
import {
  notifyStuckAccounts,
  notifyIncident,
  telegramConfigSummary,
  isTelegramConfigured,
} from './telegram'

const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET
const MAIN_APP_BASE_URL = process.env.MAIN_APP_BASE_URL
const PORT = Number(process.env.PORT || 8080)

if (!DISCORD_BOT_TOKEN) throw new Error('DISCORD_BOT_TOKEN not set')
if (!DISCORD_BOT_INTERNAL_SECRET) throw new Error('DISCORD_BOT_INTERNAL_SECRET not set')
if (!MAIN_APP_BASE_URL) console.warn('[bot] MAIN_APP_BASE_URL not set — canary disabled')

const wantGuildMembers = process.env.ENABLE_GUILD_MEMBERS_INTENT === 'true'

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    ...(wantGuildMembers ? [GatewayIntentBits.GuildMembers] : []),
  ],
})
if (wantGuildMembers) console.log('[bot] GuildMembers intent requested (team staff-rater enabled)')

client.once(Events.ClientReady, async () => {
  console.log(`[bot] logged in as ${client.user?.tag}`)
  await ensureBotColumns()
  await logBotEvent({ type: 'bot_canary', data: { stage: 'ready' } })
  const tg = telegramConfigSummary()
  console.log(`[bot] telegram: ${JSON.stringify(tg)}`)
  startCanaryLoop()

  sweepStaleModerationNotices(client)
    .catch((err) => console.error('[bot] moderation-notice sweep failed:', err?.message || err))
})

client.on(Events.InteractionCreate, async (interaction) => {
  try {

    await handleInteraction(client, interaction)
    await handleVerifyInteraction(interaction)
  } catch (err: any) {
    console.error('[bot] interaction error:', err?.message)
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      try { await interaction.reply({ content: 'Internal error — try again.', ephemeral: true }) } catch {}
    }
  }
})

client.on(Events.MessageCreate, async (message) => {
  try {
    await Promise.all([
      handlePasswordResetDm(message),
      handleResendCredentialsDm(message),
      handleTicketMessage(message),
      handleAdminInsightsMessage(message),
      handleGeneralChatModeration(message),
    ])
  } catch (err: any) {
    console.error('[bot] MessageCreate error:', err?.message)
  }
})

client.on(Events.Error, (err) => {
  console.error('[bot] client error:', err)
})

const CONSUMER_STALE_UNHEALTHY_MS = 120_000

const CONSUMER_STALE_RESTART_MS = 300_000

const CONSUMER_WATCHDOG_INTERVAL_MS = 30_000

function consumerStalenessMs(): number | null {
  const liveness = getConsumerLiveness()
  if (!liveness.enabled) return null
  return liveness.lastRefreshAgeMs
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    const dbOk = await dbPing()
    const discordOk = client.isReady()
    const consumer = getConsumerLiveness()
    const staleMs = consumerStalenessMs()
    const consumerOk = staleMs === null || staleMs <= CONSUMER_STALE_UNHEALTHY_MS

    const ok = dbOk && discordOk
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      ok,
      db: dbOk,
      discord: discordOk,
      consumer: { ...consumer, ok: consumerOk, staleMs },
    }))
    return
  }

  const authHeader = req.headers.authorization || ''
  if (!authHeader.startsWith('Bearer ')) {
    res.writeHead(401); res.end('unauthorized'); return
  }
  const provided = authHeader.slice('Bearer '.length)
  const a = Buffer.from(provided)
  const b = Buffer.from(DISCORD_BOT_INTERNAL_SECRET!)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.writeHead(401); res.end('unauthorized'); return
  }

  if (req.method === 'POST' && req.url === '/dm-proposal') {
    let body: { proposalId?: number }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (!body.proposalId) {
      res.writeHead(400); res.end('proposalId required'); return
    }
    const result = await postProposal(client, body.proposalId)
    res.writeHead(result.ok ? 200 : 500, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
    return
  }

  if (req.method === 'POST' && req.url === '/verify-deploy') {
    let body: { proposalId?: number; vercelDeploymentUrl?: string }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (!body.proposalId || !body.vercelDeploymentUrl) {
      res.writeHead(400); res.end('proposalId + vercelDeploymentUrl required'); return
    }
    try {
      const result = await sendVerifyDmsForProposal(client, {
        proposalId: body.proposalId,
        vercelDeploymentUrl: body.vercelDeploymentUrl,
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...result }))
    } catch (err: any) {
      console.error('[bot] /verify-deploy failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/payout-proposal') {
    res.writeHead(426, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, reason: 'use /payout-proposal-v2' }))
    return
  }

  if (req.method === 'POST' && req.url === '/payout-proposal-v2') {
    let body: {
      payoutRequestId?: string
      executionClaimProtocol?: number
      executionAttemptId?: string
      paymentTermsSha256?: string
      approvalEvidenceSha256?: string
    }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (
      !body.payoutRequestId
      || !body.executionAttemptId
      || !body.paymentTermsSha256
      || !body.approvalEvidenceSha256
    ) {
      res.writeHead(400)
      res.end(
        'payoutRequestId + executionAttemptId + paymentTermsSha256 + ' +
        'approvalEvidenceSha256 required',
      )
      return
    }
    const result = await handleIncomingPayoutProposal(client, {
      payoutRequestId: body.payoutRequestId,
      executionClaimProtocol: body.executionClaimProtocol,
      executionAttemptId: body.executionAttemptId,
      paymentTermsSha256: body.paymentTermsSha256,
      approvalEvidenceSha256: body.approvalEvidenceSha256,
    })
    res.writeHead(result.ok ? 200 : 409, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
    return
  }

  if (req.method === 'POST' && req.url === '/affiliate-payout') {
    let body: any
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    const result = await handleIncomingAffiliatePayout(body)

    res.writeHead(result.ok ? 200 : 400, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
    return
  }

  if (req.method === 'POST' && req.url === '/poll-affiliate-mercury') {
    let body: { items?: AffiliatePollItem[] }
    try {
      body = JSON.parse(await readBody(req) || '{}')
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    try {
      const result = await pollAffiliateMercurySends(body.items ?? [])
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err: any) {
      console.error('[bot] /poll-affiliate-mercury failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/affiliate-wise-payout') {
    let body: any
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    const result = await handleIncomingAffiliateWisePayout(body)

    res.writeHead(result.ok ? 200 : 400, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
    return
  }

  if (req.method === 'POST' && req.url === '/poll-affiliate-wise') {
    let body: { items?: AffiliateWisePollItem[] }
    try {
      body = JSON.parse(await readBody(req) || '{}')
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    try {
      const result = await pollAffiliateWiseTransfers(body.items ?? [])
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err: any) {
      console.error('[bot] /poll-affiliate-wise failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message ?? 'unknown' }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/wise-payout-proposal') {
    res.writeHead(426, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, reason: 'use /wise-payout-proposal-v2' }))
    return
  }

  if (req.method === 'POST' && req.url === '/wise-payout-proposal-v2') {
    let body: {
      payoutRequestId?: string
      executionClaimProtocol?: number
      executionAttemptId?: string
      paymentTermsSha256?: string
      approvalEvidenceSha256?: string
    }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (
      !body.payoutRequestId
      || !body.executionAttemptId
      || !body.paymentTermsSha256
      || !body.approvalEvidenceSha256
    ) {
      res.writeHead(400)
      res.end(
        'payoutRequestId + executionAttemptId + paymentTermsSha256 + ' +
        'approvalEvidenceSha256 required',
      )
      return
    }
    const result = await handleIncomingWisePayoutProposal({
      payoutRequestId: body.payoutRequestId,
      executionClaimProtocol: body.executionClaimProtocol,
      executionAttemptId: body.executionAttemptId,
      paymentTermsSha256: body.paymentTermsSha256,
      approvalEvidenceSha256: body.approvalEvidenceSha256,
    })
    res.writeHead(result.ok ? 200 : 409, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
    return
  }

  if (req.method === 'POST' && req.url === '/poll-wise') {
    let body: { limit?: number } = {}
    try {
      body = JSON.parse(await readBody(req) || '{}')
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    try {
      const result = await pollWiseTransfers(body.limit ?? 25)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err: any) {
      console.error('[bot] /poll-wise failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message ?? 'unknown' }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/escalation-alert') {
    let body: {
      category?: string
      surface?: string
      summary?: string
      sender?: string | null
      threadUrl?: string | null
      confidence?: number
    }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (!body.category || !body.surface) {
      res.writeHead(400); res.end('category + surface required'); return
    }
    try {
      const result = await postEscalationAlert(client, {
        category: body.category,
        surface: body.surface,
        summary: body.summary ?? '',
        sender: body.sender ?? null,
        threadUrl: body.threadUrl ?? null,
        confidence: body.confidence,
      })
      res.writeHead(result.ok ? 200 : 500, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err: any) {
      console.error('[bot] /escalation-alert failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/post-message') {
    let body: { channelId?: string; content?: string; embed?: any; allowedMentions?: any; files?: Array<{ name?: string; contentBase64?: string }> }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    const hasFiles = Array.isArray(body.files) && body.files.length > 0
    if (!body.channelId || (!body.content && !body.embed && !hasFiles)) {
      res.writeHead(400); res.end('channelId + (content, embed, or files) required'); return
    }
    try {
      const channel = await client.channels.fetch(body.channelId)
      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        res.writeHead(404); res.end('channel not text-based or not found'); return
      }
      const sendOpts: any = {}
      if (body.content) sendOpts.content = String(body.content).slice(0, 2000)
      if (body.embed) sendOpts.embeds = [body.embed]

      if (body.allowedMentions) sendOpts.allowedMentions = body.allowedMentions

      if (hasFiles) {
        sendOpts.files = body.files!
          .filter(f => f && f.contentBase64)
          .slice(0, 10)
          .map(f => new AttachmentBuilder(Buffer.from(f.contentBase64 as string, 'base64'), { name: f.name || 'attachment.pdf' }))
      }
      await (channel as any).send(sendOpts)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    } catch (err: any) {
      console.error('[bot] /post-message failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message ?? 'unknown' }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/fetch-channel-payouts') {
    let body: { channelId?: string; limit?: number; after?: string }
    try {
      body = JSON.parse(await readBody(req) || '{}')
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (!body.channelId) {
      res.writeHead(400); res.end('channelId required'); return
    }
    const limit = Math.max(1, Math.min(100, body.limit ?? 50))
    try {
      const channel = await client.channels.fetch(body.channelId)
      if (!channel || !channel.isTextBased() || !('messages' in channel)) {
        res.writeHead(404); res.end('channel not text-based or not found'); return
      }
      const fetchOpts: any = { limit }
      if (body.after) fetchOpts.after = body.after
      const messages = await (channel as any).messages.fetch(fetchOpts)
      const out: any[] = []

      for (const msg of messages.values()) {
        const imageAttachments = [...msg.attachments.values()].filter((a: any) => {
          const ct = String(a.contentType || '').toLowerCase()
          return ct.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(String(a.name || a.filename || ''))
        })
        if (imageAttachments.length === 0) continue

        const attachments: any[] = []
        for (const att of imageAttachments.slice(0, 4)) {
          if (att.size && att.size > 8 * 1024 * 1024) continue
          try {
            const r = await fetch(att.url)
            if (!r.ok) continue
            const buf = Buffer.from(await r.arrayBuffer())
            if (buf.length > 8 * 1024 * 1024) continue
            attachments.push({
              filename: att.name || 'image',
              contentType: att.contentType || 'image/png',
              sizeBytes: buf.length,
              dataBase64: buf.toString('base64'),
              discordUrl: att.url,
            })
          } catch (err: any) {
            console.warn('[bot] /fetch-channel-payouts attachment download failed:', err?.message)
          }
        }
        if (attachments.length === 0) continue
        out.push({
          id: msg.id,
          channelId: msg.channelId,
          authorId: msg.author.id,
          authorUsername: msg.author.username,
          authorAvatarUrl: msg.author.displayAvatarURL({ size: 128 }),
          content: msg.content || null,
          postedAt: new Date(msg.createdTimestamp).toISOString(),
          attachments,
        })
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ messages: out }))
    } catch (err: any) {
      console.error('[bot] /fetch-channel-payouts failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: err?.message ?? 'unknown' }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/telegram/notify-stuck-accounts') {
    let body: {
      count?: number
      accounts?: Array<{ tradeAccountId: string; userEmail: string; minutesStuck: number }>
    }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (typeof body.count !== 'number' || !Array.isArray(body.accounts)) {
      res.writeHead(400); res.end('count + accounts required'); return
    }
    try {
      await notifyStuckAccounts({ count: body.count, accounts: body.accounts })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, configured: isTelegramConfigured() }))
    } catch (err: any) {
      console.error('[bot] /telegram/notify-stuck-accounts unexpected throw:', err?.message)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/telegram/notify-incident') {
    let body: {
      source?: string
      severity?: 'warn' | 'error' | 'critical'
      summary?: string
      detail?: string
    }
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    if (!body.source || !body.severity || !body.summary) {
      res.writeHead(400); res.end('source + severity + summary required'); return
    }
    try {
      await notifyIncident({
        source: body.source,
        severity: body.severity,
        summary: body.summary,
        detail: body.detail,
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, configured: isTelegramConfigured() }))
    } catch (err: any) {
      console.error('[bot] /telegram/notify-incident unexpected throw:', err?.message)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err?.message }))
    }
    return
  }

  if (req.method === 'POST' && req.url === '/poll-mercury') {
    let body: { limit?: number } = {}
    try {
      body = JSON.parse(await readBody(req) || '{}')
    } catch {
      res.writeHead(400); res.end('bad json'); return
    }
    try {
      const result = await pollPendingMercurySends(body.limit ?? 25)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err: any) {
      console.error('[bot] /poll-mercury failed:', err?.message)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: err?.message ?? 'unknown' }))
    }
    return
  }

  res.writeHead(404); res.end('not found')
})

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function startCanaryLoop(): void {
  if (!MAIN_APP_BASE_URL) return
  const policy = loadPolicy()
  const intervalMs = policy.canary_interval_minutes * 60 * 1000

  const ping = async () => {
    try {
      const dbOk = await dbPing()
      const res = await fetch(`${MAIN_APP_BASE_URL}/api/admin/bot-canary`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
        },
        body: JSON.stringify({
          discord: client.isReady(),
          db: dbOk,
          uptimeSeconds: Math.floor(process.uptime()),
        }),
      })
      if (!res.ok) console.warn(`[bot] canary returned ${res.status}`)
    } catch (err: any) {
      console.error('[bot] canary error:', err?.message)
    }
  }

  ping().catch(() => {})
  setInterval(ping, intervalMs)
}

let consumerWatchdog: NodeJS.Timeout | null = null

function startConsumerWatchdog(): void {
  if (consumerWatchdog) return
  consumerWatchdog = setInterval(() => {
    const staleMs = consumerStalenessMs()
    if (staleMs === null || staleMs <= CONSUMER_STALE_RESTART_MS) return
    const liveness = getConsumerLiveness()
    console.error(
      `[bot] WATCHDOG: wealthcharts consumer has not completed a refresh in ` +
      `${Math.round(staleMs / 1000)}s (running=${liveness.running} ` +
      `tunnelAlive=${liveness.tunnelAlive} consecutiveFailures=${liveness.consecutiveFailures}) ` +
      `— exiting non-zero so Fly recycles the machine`,
    )

    clearInterval(consumerWatchdog!)
    consumerWatchdog = null
    setTimeout(() => process.exit(1), 250)
  }, CONSUMER_WATCHDOG_INTERVAL_MS)
}

async function boot(): Promise<void> {

  await ensurePayoutExecutionColumns()
  await assertPayoutMoneyAuthoritySchemaReady()
  startPayoutExecutionRecoveryLoop()

  startWealthchartsConsumer({ enabled: loadPolicy().redis_consumer_enabled === true })
    .catch((err) => console.error('[bot] wealthcharts consumer start failed:', err?.message || err))
  startConsumerWatchdog()
  server.listen(PORT, () => {
    console.log(`[bot] http listening on ${PORT}`)
  })
  await client.login(DISCORD_BOT_TOKEN)
}

void boot().catch((err) => {
  console.error('[bot] startup failed:', err)
  process.exit(1)
})

const shutdown = async () => {
  console.log('[bot] shutdown requested')

  if (consumerWatchdog) { clearInterval(consumerWatchdog); consumerWatchdog = null }
  stopPayoutExecutionRecoveryLoop()
  server.close()
  client.destroy()
  await stopWealthchartsConsumer().catch(() => {})
  await dbShutdown()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
