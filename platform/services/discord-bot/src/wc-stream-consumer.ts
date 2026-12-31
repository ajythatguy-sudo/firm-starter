import { spawn, type ChildProcess } from 'child_process'
import { createClient, type RedisClientType } from 'redis'
import { dbQuery } from './db'
import {
  classifyWealthchartsOrder,
  WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON,
} from './wc-order-quarantine'
import { assessWealthchartsStreamPrefix } from './wc-stream-prefix'

const STREAM = process.env.WC_REDIS_STREAM || 'pilot:streams:all-actions'
const GROUP = process.env.WC_REDIS_GROUP || 'all-actions-group'

const CONSUMER = process.env.WC_REDIS_CONSUMER
  || `pilot-bot-${process.env.FLY_MACHINE_ID || process.env.HOSTNAME || 'local'}`

const TUNNEL_PORT = parseInt(process.env.WC_REDIS_TUNNEL_PORT || '16379', 10)
const REMOTE_HOST = process.env.WC_REDIS_HOST || ''
const REMOTE_PORT = parseInt(process.env.WC_REDIS_REMOTE_PORT || '6379', 10)
const BASTION_HOST = process.env.WC_REDIS_BASTION_HOST || ''
const BASTION_USER = process.env.WC_REDIS_BASTION_USER || 'ec2-user'
const REDIS_USER = process.env.WC_REDIS_USERNAME || 'pilot'
const REDIS_PASS = process.env.WC_REDIS_PASSWORD || ''
const PEM = process.env.WC_REDIS_BASTION_KEY || ''
const INGEST_STATE_KEY = 'primary'
const WC_NUMERIC_14_4_MAX = 9_999_999_999.9999

const RECONNECT_BACKOFF_MIN_MS = 1_000
const RECONNECT_BACKOFF_MAX_MS = 30_000

const DRAIN_WATCHDOG_MS = 60_000

const POISON_MAX_DELIVERIES = 3

const WC_STREAM_UNDELIVERABLE_FRAME_REASON = 'stream_frame_undeliverable'

function boundedText(value: unknown, maxLength: number): string | null {
  const normalized = String(value ?? '').trim()
  return normalized.length > 0 && normalized.length <= maxLength
    ? normalized
    : null
}

function boundedMovementQuantity(value: unknown): number | null {
  if (value == null) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  const magnitude = Math.abs(parsed)
  return magnitude <= WC_NUMERIC_14_4_MAX ? magnitude : null
}

function observedAtFromMessageId(id: string): string {
  const msPart = parseInt(String(id).split('-')[0], 10)
  return (Number.isFinite(msPart) ? new Date(msPart) : new Date()).toISOString()
}

let tunnel: ChildProcess | null = null
let client: RedisClientType | null = null
let running = false
let pemPath = '/tmp/wc-notifications-key.pem'

let needsReconnect = false

let consumerEnabled = false
let lastRefreshAt: number | null = null
let consecutiveFailures = 0

function ready(): boolean {
  return !!(REMOTE_HOST && BASTION_HOST && REDIS_PASS && PEM)
}

export function getConsumerLiveness(): {
  enabled: boolean
  running: boolean
  tunnelAlive: boolean
  lastRefreshAt: number | null
  lastRefreshAgeMs: number | null
  consecutiveFailures: number
} {
  return {
    enabled: consumerEnabled,
    running,
    tunnelAlive: tunnel !== null,
    lastRefreshAt,
    lastRefreshAgeMs: lastRefreshAt == null ? null : Date.now() - lastRefreshAt,
    consecutiveFailures,
  }
}

async function ensureIngestStateTable(): Promise<void> {

  await dbQuery(`
    CREATE TABLE IF NOT EXISTS wc_stream_ingest_state (
      state_key                 VARCHAR(32) PRIMARY KEY,
      stream_name               VARCHAR(255) NOT NULL,
      consumer_group            VARCHAR(255) NOT NULL,
      verified_complete_cursor  VARCHAR(64),
      stream_tail_cursor        VARCHAR(64),
      stream_first_cursor       VARCHAR(64),
      group_delivered_cursor    VARCHAR(64),
      pending_count             INTEGER,
      healthy                   BOOLEAN NOT NULL DEFAULT FALSE,
      last_error                TEXT,
      checked_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await dbQuery(`
    ALTER TABLE IF EXISTS wc_stream_ingest_state
      ADD COLUMN IF NOT EXISTS stream_first_cursor VARCHAR(64)
  `)

  await dbQuery(`
    ALTER TABLE IF EXISTS wc_fills
      ADD COLUMN IF NOT EXISTS provider_trade_id VARCHAR(100),
      ADD COLUMN IF NOT EXISTS movement_type VARCHAR(30),
      ADD COLUMN IF NOT EXISTS movement_quantity NUMERIC(14,4)
  `)

  await dbQuery(`
    CREATE TABLE IF NOT EXISTS wc_stream_quarantine (
      redis_message_id    VARCHAR(64) PRIMARY KEY,
      stream_name         VARCHAR(255) NOT NULL,
      external_account_id VARCHAR(80),
      command             VARCHAR(40),
      reason_code         VARCHAR(80) NOT NULL,
      raw_fields          JSONB NOT NULL,
      observed_at         TIMESTAMPTZ NOT NULL,
      quarantined_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at         TIMESTAMPTZ
    )
  `)
  await dbQuery(`
    CREATE INDEX IF NOT EXISTS idx_wc_stream_quarantine_account_observed
      ON wc_stream_quarantine(external_account_id, observed_at)
      WHERE resolved_at IS NULL
  `)
}

async function quarantineStreamFrame(input: {
  externalAccountId: string | null
  redisMessageId: string
  observedAt: string
  command: string | null
  reasonCode: string
  rawFields: Record<string, string>
}): Promise<void> {
  await dbQuery(
    `INSERT INTO wc_stream_quarantine
       (redis_message_id, stream_name, external_account_id, command,
        reason_code, raw_fields, observed_at, quarantined_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::timestamptz,NOW())
     ON CONFLICT (redis_message_id) DO NOTHING`,
    [
      input.redisMessageId,
      STREAM,
      input.externalAccountId,
      input.command,
      input.reasonCode,
      JSON.stringify(input.rawFields),
      input.observedAt,
    ],
  )
}

async function writeIngestState(input: {
  verifiedCompleteCursor: string | null
  streamTailCursor: string | null
  streamFirstCursor: string | null
  groupDeliveredCursor: string | null
  pendingCount: number | null
  healthy: boolean
  lastError: string | null
}): Promise<void> {
  await dbQuery(
    `INSERT INTO wc_stream_ingest_state
       (state_key, stream_name, consumer_group, verified_complete_cursor,
        stream_tail_cursor, stream_first_cursor, group_delivered_cursor,
        pending_count, healthy, last_error, checked_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
     ON CONFLICT (state_key) DO UPDATE SET
       stream_name = EXCLUDED.stream_name,
       consumer_group = EXCLUDED.consumer_group,
       verified_complete_cursor = EXCLUDED.verified_complete_cursor,
       stream_tail_cursor = EXCLUDED.stream_tail_cursor,
       stream_first_cursor = EXCLUDED.stream_first_cursor,
       group_delivered_cursor = EXCLUDED.group_delivered_cursor,
       pending_count = EXCLUDED.pending_count,
       healthy = EXCLUDED.healthy,
       last_error = EXCLUDED.last_error,
       checked_at = EXCLUDED.checked_at`,
    [
      INGEST_STATE_KEY,
      STREAM,
      GROUP,
      input.verifiedCompleteCursor,
      input.streamTailCursor,
      input.streamFirstCursor,
      input.groupDeliveredCursor,
      input.pendingCount,
      input.healthy,
      input.lastError,
    ],
  )
}

async function markIngestUnhealthy(error: unknown): Promise<void> {
  const message = String((error as any)?.message ?? error ?? 'unknown ingest error').slice(0, 1_000)
  try {
    await writeIngestState({
      verifiedCompleteCursor: null,
      streamTailCursor: null,
      streamFirstCursor: null,
      groupDeliveredCursor: null,
      pendingCount: null,
      healthy: false,
      lastError: message,
    })
  } catch (stateError: any) {
    console.error('[wc-consumer] failed to mark ingest state unhealthy:', stateError?.message || stateError)
  }
}

async function refreshVerifiedIngestPrefix(): Promise<void> {
  if (!client) throw new Error('Redis client is unavailable')
  const streamInfo = await client.xInfoStream(STREAM)
  const streamTailCursor = String(streamInfo.lastGeneratedId)
  const streamFirstCursor = streamInfo.firstEntry?.id == null
    ? null
    : String(streamInfo.firstEntry.id)
  const groups = await client.xInfoGroups(STREAM)
  const group = groups.find((candidate) => String(candidate.name) === GROUP)
  if (!group) {
    await writeIngestState({
      verifiedCompleteCursor: null,
      streamTailCursor,
      streamFirstCursor,
      groupDeliveredCursor: null,
      pendingCount: null,
      healthy: false,
      lastError: `consumer_group_missing:${GROUP}`,
    })

    lastRefreshAt = Date.now()
    return
  }

  const groupDeliveredCursor = String(group.lastDeliveredId)

  const pending = await client.xPending(STREAM, GROUP)
  const assessment = assessWealthchartsStreamPrefix({
    streamTailCursor,
    groupDeliveredCursor,
    pendingCount: pending.pending,
  })
  await writeIngestState({
    verifiedCompleteCursor: assessment.verifiedCompleteCursor,
    streamTailCursor,
    streamFirstCursor,
    groupDeliveredCursor,
    pendingCount: pending.pending,
    healthy: assessment.healthy,
    lastError: assessment.reason,
  })

  lastRefreshAt = Date.now()
  if (!assessment.healthy) {
    console.warn(
      `[wc-consumer] ingest prefix is not complete: reason=${assessment.reason} `
      + `tail=${streamTailCursor} delivered=${groupDeliveredCursor} pending=${pending.pending}`,
    )
  }
}

async function openTunnel(): Promise<void> {

  const fs = await import('fs')
  fs.writeFileSync(pemPath, PEM.endsWith('\n') ? PEM : PEM + '\n', { mode: 0o600 })

  const child = spawn('ssh', [
    '-4', '-N', '-T',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-L', `localhost:${TUNNEL_PORT}:${REMOTE_HOST}:${REMOTE_PORT}`,
    `${BASTION_USER}@${BASTION_HOST}`,
    '-i', pemPath,
  ], { stdio: ['ignore', 'inherit', 'inherit'] })
  tunnel = child

  child.on('error', (err: any) => {
    console.error('[wc-consumer] ssh tunnel spawn error:', err?.message || err)
    if (tunnel === child) { tunnel = null; needsReconnect = true }
  })
  child.on('exit', (code) => {
    console.error(`[wc-consumer] ssh tunnel exited code=${code}`)

    if (tunnel === child) { tunnel = null; needsReconnect = true }
  })

  await new Promise((r) => setTimeout(r, 3000))

  if (tunnel !== child) throw new Error('ssh tunnel failed to establish (see prior log)')
}

async function connectRedis(): Promise<void> {
  client = createClient({
    socket: {
      host: '127.0.0.1', port: TUNNEL_PORT, tls: true, connectTimeout: 10_000,

      servername: REMOTE_HOST,
      rejectUnauthorized: false,

      reconnectStrategy: (retries) => retries > 20
        ? new Error('wc redis reconnect exhausted')
        : Math.min(retries * 200, 5000),
    },

    disableOfflineQueue: true,
    username: REDIS_USER,
    password: REDIS_PASS,
  })
  client.on('error', (err) => console.error('[wc-consumer] redis error:', err?.message || err))
  await client.connect()
}

async function closeTransport(): Promise<void> {

  const dyingClient = client
  const dyingTunnel = tunnel
  client = null
  tunnel = null
  if (dyingClient) {

    try { await dyingClient.disconnect() } catch {   }
  }
  if (dyingTunnel) { try { dyingTunnel.kill('SIGTERM') } catch {   } }
}

async function reestablishTransport(): Promise<void> {
  await closeTransport()
  await openTunnel()
  await connectRedis()

  needsReconnect = false
  console.log(`[wc-consumer] transport established — draining ${STREAM} as ${CONSUMER}/${GROUP}`)
}

class DrainWatchdogError extends Error {}

function rejectAfter(ms: number, label: string): { promise: Promise<never>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DrainWatchdogError(`${label} fired after ${ms}ms`)), ms)
  })
  return { promise, cancel: () => { if (timer) clearTimeout(timer) } }
}

async function parseMessage(id: string, fields: Record<string, string>): Promise<void> {

  let payload: any = fields
  for (const k of ['data', 'payload', 'body', 'message']) {
    if (typeof fields[k] === 'string') {
      try {
        payload = JSON.parse(fields[k])
        break
      } catch {

        throw new Error(`message ${id} has malformed JSON in field ${k}`)
      }
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`message ${id} payload is not a JSON object`)
  }
  const cmd = String(payload.cmd || fields.cmd || '').toLowerCase()

  const cmdBase = cmd.replace(/s$/, '')
  const num = (v: any): number | null => {
    if (v == null) return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const externalAccountIdRaw = payload.account_name || payload.accountName || fields.account_name || ''
  const externalAccountId = typeof externalAccountIdRaw === 'string'
    ? externalAccountIdRaw.trim()
    : ''
  if (!externalAccountId) {
    if (cmdBase === 'balance' || cmdBase === 'account' || cmdBase === 'order') {
      throw new Error(`message ${id} cmd=${cmd} has no valid account_name`)
    }
    console.warn(`[wc-consumer] message ${id} cmd=${cmd} has no account_name — skipping (acked)`)
    return
  }
  const observedAt = observedAtFromMessageId(id)

  if (cmdBase === 'balance' || cmdBase === 'account') {
    const prop = payload.prop || {}

    const current = num(payload.current)
      ?? (cmdBase === 'account' && String(payload.event ?? '') === 'balance-updated'
        ? num(payload.balance)
        : null)
    const previous = num(payload.previous)
    if (cmdBase === 'balance' && current == null) {
      throw new Error(`message ${id} balance frame has no finite current balance`)
    }
    await dbQuery(
      `INSERT INTO wc_account_snapshots
         (external_account_id, redis_message_id, observed_at, wc_status,
          balance, equity, peak_balance, daily_pnl, open_position_count,
          loss_limit, min_account_balance, max_min_account_balance, raw_payload)
       VALUES ($1,$2, $13::timestamptz, $3, $4,$5,$6,$7,$8,$9,$10,$11, $12::jsonb)
       ON CONFLICT (external_account_id, redis_message_id) DO UPDATE SET
         observed_at = EXCLUDED.observed_at, wc_status = EXCLUDED.wc_status,
         balance = EXCLUDED.balance, equity = EXCLUDED.equity,
         peak_balance = EXCLUDED.peak_balance, daily_pnl = EXCLUDED.daily_pnl,
         open_position_count = EXCLUDED.open_position_count,
         loss_limit = EXCLUDED.loss_limit,
         min_account_balance = EXCLUDED.min_account_balance,
         max_min_account_balance = EXCLUDED.max_min_account_balance,
         raw_payload = EXCLUDED.raw_payload`,
      [
        externalAccountId, id,

        cmdBase === 'account' && String(payload.event ?? '') !== 'balance-updated'
          ? (payload.event ?? payload.account_type ?? null)
          : null,
        current,
        num(payload.available) ?? current,

        num(prop.max_profit),

        (cmdBase === 'balance' && current != null && previous != null)
          ? Number((current - previous).toFixed(2)) : null,

        num(payload.invested) == null
          ? null
          : Number(payload.invested) !== 0 ? 1 : 0,
        num(prop.auto_liquidate_value),
        num(prop.initial_balance),
        num(prop.target_balance),
        JSON.stringify(payload),
        observedAt,
      ],
    )
  } else if (cmdBase === 'order') {

    const trade = payload.trade
    const orderDisposition = classifyWealthchartsOrder(payload)
    if (orderDisposition === 'ignore_non_completed') {
      return
    }
    if (orderDisposition === 'quarantine_missing_trade_block') {

      await quarantineStreamFrame({
        externalAccountId,
        redisMessageId: id,
        observedAt,
        command: boundedText(cmdBase, 40),
        reasonCode: WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON,
        rawFields: fields,
      })
      console.warn(
        `[wc-consumer] quarantined completed order ${id} for account ${externalAccountId}: `
        + WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON,
      )
      return
    }
    const orderQty = num(payload.qty_done)
    const movementQty = boundedMovementQuantity(trade.exec_qty)

    const qty = movementQty ?? orderQty

    const providerTradeId = boundedText(trade.trade, 100)
    const netPnl = num(trade.profit)
    const comm = num(trade.comm)

    const grossPnl = (netPnl != null && comm != null) ? Number((netPnl + comm).toFixed(2)) : netPnl

    const movType = boundedText(trade.mov_type, 30) ?? ''
    const isClosing = movType ? /^exit/i.test(movType) : null

    const mae = num(trade.mae ?? trade.max_adverse_excursion ?? payload.mae ?? payload.max_adverse_excursion)
    const mfe = num(trade.mfe ?? trade.max_favorable_excursion ?? payload.mfe ?? payload.max_favorable_excursion)
    const holdSeconds = num(trade.hold_seconds ?? trade.hold_duration_seconds ?? payload.hold_seconds ?? payload.hold_duration_seconds)

    const rawFillTime = trade.mov_time ?? payload.last_time ?? payload.order_date ?? null
    const fillTimeMs = rawFillTime == null ? NaN : Date.parse(String(rawFillTime))
    if (!Number.isFinite(fillTimeMs)) {
      throw new Error(`message ${id} completed order has no valid fill timestamp`)
    }
    const fillTimeIso = new Date(fillTimeMs).toISOString()
    await dbQuery(

      `INSERT INTO wc_fills
         (external_account_id, redis_message_id, fill_id, provider_trade_id,
          movement_type, movement_quantity, fill_time, symbol, side,
          quantity, price, gross_pnl, net_pnl, commission, is_closing,
          mae, mfe, hold_seconds, raw_row)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb)
       ON CONFLICT (external_account_id, redis_message_id) WHERE redis_message_id IS NOT NULL
       DO UPDATE SET provider_trade_id = EXCLUDED.provider_trade_id,
         movement_type = EXCLUDED.movement_type,
         movement_quantity = EXCLUDED.movement_quantity,
         fill_time = EXCLUDED.fill_time,
         gross_pnl = EXCLUDED.gross_pnl, net_pnl = EXCLUDED.net_pnl,
         commission = EXCLUDED.commission, is_closing = EXCLUDED.is_closing,
         mae = EXCLUDED.mae, mfe = EXCLUDED.mfe, hold_seconds = EXCLUDED.hold_seconds,
         raw_row = EXCLUDED.raw_row`,
      [
        externalAccountId, id,
        boundedText(payload.order_id ?? trade.trade, 80),
        providerTradeId,
        movType || null,
        movementQty != null ? Math.abs(movementQty) : null,
        fillTimeIso,
        boundedText(payload.symbol, 40),

        boundedText(trade.mov_type, 10) ?? (qty != null ? (qty < 0 ? 'SELL' : 'BUY') : null),
        qty != null && Math.abs(qty) <= WC_NUMERIC_14_4_MAX ? Math.abs(qty) : null,
        num(payload.price_done) ?? num(trade.price_done),
        grossPnl,
        netPnl,
        comm,
        isClosing,
        mae,
        mfe,
        holdSeconds != null ? Math.max(0, Math.round(holdSeconds)) : null,
        JSON.stringify(payload),
      ],
    )
  } else {
    console.warn(`[wc-consumer] unknown cmd=${cmd} (msg ${id}) — ignored (acked)`)
  }
}

async function pelDeliveryCount(id: string): Promise<number | null> {
  if (!client) return null
  try {
    const pending: any = await client.xPendingRange(STREAM, GROUP, id, id, 1)
    const deliveries = Number(pending?.[0]?.deliveriesCounter)
    return Number.isFinite(deliveries) && deliveries > 0 ? deliveries : null
  } catch (err: any) {
    console.error(`[wc-consumer] could not read PEL delivery count for ${id}:`, err?.message || err)
    return null
  }
}

function bestEffortFrameIdentity(fields: Record<string, string>): {
  externalAccountId: string | null
  command: string | null
} {

  let payload: any = fields
  for (const k of ['data', 'payload', 'body', 'message']) {
    if (typeof fields[k] === 'string') {
      try { payload = JSON.parse(fields[k]) } catch {   }
      break
    }
  }
  const source = (payload && typeof payload === 'object' && !Array.isArray(payload))
    ? payload
    : fields
  return {

    externalAccountId: boundedText(source.account_name ?? source.accountName ?? fields.account_name, 80),
    command: boundedText(String(source.cmd ?? fields.cmd ?? '').toLowerCase().replace(/s$/, ''), 40),
  }
}

async function deadLetterPoisonFrame(
  msg: { id: string; message: Record<string, string> },
  err: any,
  deliveries: number,
): Promise<boolean> {
  if (!client) return false
  const { externalAccountId, command } = bestEffortFrameIdentity(msg.message)
  try {
    await quarantineStreamFrame({
      externalAccountId,
      redisMessageId: msg.id,
      observedAt: observedAtFromMessageId(msg.id),
      command,
      reasonCode: WC_STREAM_UNDELIVERABLE_FRAME_REASON,
      rawFields: msg.message,
    })
    await client.xAck(STREAM, GROUP, msg.id)
    console.error(
      `[wc-consumer] QUARANTINED undeliverable frame ${msg.id} after ${deliveries} deliveries `
      + `(account=${externalAccountId ?? 'unknown'} cmd=${command ?? 'unknown'} `
      + `reason=${WC_STREAM_UNDELIVERABLE_FRAME_REASON}): ${err?.message || err} `
      + '— resolve or dismiss it at /api/admin/wc-quarantine',
    )
    return true
  } catch (quarantineError: any) {
    console.error(
      `[wc-consumer] dead-letter write FAILED for ${msg.id} (left pending, will redeliver):`,
      quarantineError?.message || quarantineError,
    )
    return false
  }
}

async function processOne(msg: { id: string; message: Record<string, string> }): Promise<void> {
  if (!client) return
  try {
    await parseMessage(msg.id, msg.message)
    await client.xAck(STREAM, GROUP, msg.id)
  } catch (err: any) {

    const deliveries = await pelDeliveryCount(msg.id)
    if (deliveries != null && deliveries >= POISON_MAX_DELIVERIES) {
      if (await deadLetterPoisonFrame(msg, err, deliveries)) return
    }
    console.error(
      `[wc-consumer] failed to process ${msg.id} (will redeliver, `
      + `delivery ${deliveries ?? '?'}/${POISON_MAX_DELIVERIES}):`,
      err?.message || err,
    )
  }
}

async function drainOnce(): Promise<void> {
  if (!client) return

  let cursor = '0'
  do {
    const claimed: any = await client.xAutoClaim(STREAM, GROUP, CONSUMER, 60_000, cursor, { COUNT: 100 })
    const msgs = claimed?.messages || []
    for (const m of msgs) {
      if (m && m.id) await processOne(m as { id: string; message: Record<string, string> })
    }
    cursor = claimed?.nextId ?? '0-0'
  } while (cursor !== '0-0')

  const res: any = await client.xReadGroup(
    GROUP, CONSUMER,
    [{ key: STREAM, id: '>' }],
    { COUNT: 100, BLOCK: 5000 },
  )
  if (res) {
    for (const stream of res) {
      for (const msg of stream.messages) {
        await processOne(msg as { id: string; message: Record<string, string> })
      }
    }
  }

  await refreshVerifiedIngestPrefix()
}

export async function startWealthchartsConsumer(opts: { enabled: boolean }): Promise<void> {
  if (!opts.enabled) {
    console.log('[wc-consumer] disabled via bot-policy (redis_consumer_enabled=false) — not starting')
    return
  }
  if (!ready()) {
    console.warn('[wc-consumer] missing WC_REDIS_* env (host/bastion/password/pem) — not starting')
    return
  }

  if (running) return
  running = true
  consumerEnabled = true
  consecutiveFailures = 0
  try {
    await ensureIngestStateTable()
  } catch (err: any) {

    console.error('[wc-consumer] startup failed (ingest state table):', err?.message || err)
    running = false
    consumerEnabled = false
    return
  }

  needsReconnect = true

  ;(async () => {
    let backoffMs = RECONNECT_BACKOFF_MIN_MS
    while (running) {
      try {

        if (needsReconnect || tunnel === null || !client?.isReady) {
          await reestablishTransport()
        }

        const watchdog = rejectAfter(DRAIN_WATCHDOG_MS, 'drain watchdog')
        try {
          await Promise.race([drainOnce(), watchdog.promise])
        } finally {
          watchdog.cancel()
        }
        consecutiveFailures = 0
        backoffMs = RECONNECT_BACKOFF_MIN_MS
      } catch (err: any) {
        consecutiveFailures++
        await markIngestUnhealthy(err)
        if (err instanceof DrainWatchdogError) {

          needsReconnect = true
          console.error(`[wc-consumer] drain wedged for ${DRAIN_WATCHDOG_MS}ms — rebuilding the transport`)
        }
        if (String(err?.message || '').includes('NOGROUP')) {
          console.error(`[wc-consumer] consumer group ${GROUP} missing on ${STREAM} — WealthCharts must create it (we lack +xgroup).`)
        }
        console.error(
          `[wc-consumer] drain error (failure #${consecutiveFailures}, retrying in ${backoffMs}ms):`,
          err?.message || err,
        )
        await new Promise((r) => setTimeout(r, backoffMs))
        backoffMs = Math.min(backoffMs * 2, RECONNECT_BACKOFF_MAX_MS)
      }
    }
  })()
}

export async function stopWealthchartsConsumer(): Promise<void> {
  running = false
  consumerEnabled = false

  needsReconnect = false
  await closeTransport()
}
