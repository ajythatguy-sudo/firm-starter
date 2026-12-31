import { sql } from '@vercel/postgres'
import { ensureSchema } from './db'
import * as volumetrica from './volumetrica'

const SYNC_OVERLAP_MS = 6 * 60 * 60 * 1000

const FIRST_SYNC_LOOKBACK_MS = 45 * 24 * 60 * 60 * 1000

export interface VolArchiveSyncResult {
  accountId: string
  ok: boolean
  trades: number
  executions: number
  snapshots: number
  executionsComplete: boolean
  error?: string
}

export async function ensureVolArchiveSchema(): Promise<void> {
  await ensureSchema()
  await sql.query(`
    CREATE TABLE IF NOT EXISTS vol_trade_archive (
      vol_account_id TEXT NOT NULL,
      trade_id       TEXT NOT NULL,
      closed_at      TIMESTAMPTZ,
      row            JSONB NOT NULL,
      captured_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (vol_account_id, trade_id)
    )`)
  await sql.query(`
    CREATE TABLE IF NOT EXISTS vol_execution_archive (
      vol_account_id TEXT NOT NULL,
      order_id       TEXT NOT NULL,
      executed_at    TIMESTAMPTZ,
      fill           JSONB NOT NULL,
      captured_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (vol_account_id, order_id)
    )`)
  await sql.query(`
    CREATE TABLE IF NOT EXISTS vol_snapshot_archive (
      vol_account_id TEXT NOT NULL,
      snapshot_date  TEXT NOT NULL,
      row            JSONB NOT NULL,
      captured_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (vol_account_id, snapshot_date)
    )`)
  await sql.query(`
    CREATE TABLE IF NOT EXISTS vol_archive_cursors (
      vol_account_id       TEXT PRIMARY KEY,
      synced_through       TIMESTAMPTZ,
      last_synced_at       TIMESTAMPTZ,
      last_error           TEXT,
      consecutive_failures INT NOT NULL DEFAULT 0
    )`)
  await sql.query(`
    CREATE INDEX IF NOT EXISTS idx_vol_trade_archive_closed
      ON vol_trade_archive (vol_account_id, closed_at)`)
}

export async function pickVolArchiveCandidates(limit: number): Promise<string[]> {
  const bounded = Math.min(Math.max(Math.trunc(limit) || 1, 1), 50)
  const { rows } = await sql.query(
    `SELECT a.volumetrica_account_id AS vol_id
       FROM accounts a
       LEFT JOIN vol_archive_cursors c ON c.vol_account_id = a.volumetrica_account_id
      WHERE a.volumetrica_account_id IS NOT NULL
        AND a.volumetrica_account_id <> ''
        AND a.volumetrica_account_id <> 'pending'
        AND a.volumetrica_account_id NOT LIKE 'wealthcharts:%'
        AND a.volumetrica_account_id NOT LIKE 'tradesea:%'
        AND COALESCE(a.status, '') NOT IN ('failed', 'closed', 'terminated')
        AND COALESCE(c.consecutive_failures, 0) < 10
      ORDER BY c.last_synced_at ASC NULLS FIRST
      LIMIT $1`,
    [bounded],
  )
  return rows.map(r => String(r.vol_id))
}

export async function syncVolAccountArchive(volAccountId: string): Promise<VolArchiveSyncResult> {
  const base: VolArchiveSyncResult = {
    accountId: volAccountId, ok: false, trades: 0, executions: 0, snapshots: 0,
    executionsComplete: false,
  }
  if (!volAccountId) return { ...base, error: 'missing_account_id' }

  try {
    const { rows: cur } = await sql.query(
      `SELECT synced_through FROM vol_archive_cursors WHERE vol_account_id = $1`,
      [volAccountId],
    )
    const syncedThrough = cur[0]?.synced_through ? Date.parse(String(cur[0].synced_through)) : null
    const now = Date.now()
    const startMs = syncedThrough != null
      ? syncedThrough - SYNC_OVERLAP_MS
      : now - FIRST_SYNC_LOOKBACK_MS
    const startIso = new Date(Math.min(startMs, now - 60_000)).toISOString()
    const endIso = new Date(now).toISOString()

    const [tradesRes, execRes, snapRes] = await Promise.all([
      volumetrica.getHistoricalTrades(volAccountId, startIso, endIso)
        .catch((e: any) => ({ success: false as const, data: [] as any[], _err: e?.message })),
      volumetrica.getAccountExecutionsInWindow(volAccountId, startIso, endIso)
        .catch((e: any) => ({ complete: false as const, fills: [] as any[], reason: `sync_error:${e?.message}` })),
      volumetrica.getAccountDailySnapshots(volAccountId, startIso)
        .catch((e: any) => ({ success: false as const, data: [] as any[], _err: e?.message })),
    ])

    const tradeRows: any[] = Array.isArray((tradesRes as any)?.data?.trades)
      ? (tradesRes as any).data.trades
      : Array.isArray((tradesRes as any)?.data) ? (tradesRes as any).data : []
    for (const r of tradeRows) {
      const id = String(r?.tradeId ?? '').trim()
      if (!id) continue
      const closedMs = Number(r?.exitDate)
      await sql.query(
        `INSERT INTO vol_trade_archive (vol_account_id, trade_id, closed_at, row)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (vol_account_id, trade_id) DO UPDATE
           SET row = EXCLUDED.row, captured_at = NOW()`,
        [volAccountId, id, Number.isFinite(closedMs) ? new Date(closedMs).toISOString() : null, JSON.stringify(r)],
      )
      base.trades++
    }

    const fills: any[] = Array.isArray((execRes as any)?.fills) ? (execRes as any).fills : []
    for (const f of fills) {
      const id = String(f?.orderId ?? '').trim()
      if (!id) continue
      const t = Date.parse(String(f?.executeDtUtc ?? ''))
      await sql.query(
        `INSERT INTO vol_execution_archive (vol_account_id, order_id, executed_at, fill)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (vol_account_id, order_id) DO UPDATE
           SET fill = EXCLUDED.fill, captured_at = NOW()`,
        [volAccountId, id, Number.isFinite(t) ? new Date(t).toISOString() : null, JSON.stringify(f)],
      )
      base.executions++
    }
    base.executionsComplete = (execRes as any)?.complete === true

    const snaps: any[] = Array.isArray((snapRes as any)?.data) ? (snapRes as any).data : []
    for (const s of snaps) {
      const day = String(s?.date ?? s?.day ?? s?.snapshotDate ?? '').trim()
      if (!day) continue
      await sql.query(
        `INSERT INTO vol_snapshot_archive (vol_account_id, snapshot_date, row)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (vol_account_id, snapshot_date) DO UPDATE
           SET row = EXCLUDED.row, captured_at = NOW()`,
        [volAccountId, day, JSON.stringify(s)],
      )
      base.snapshots++
    }

    const clean = (tradesRes as any)?.success === true
      && base.executionsComplete
      && (snapRes as any)?.success === true
    if (clean) {
      await sql.query(
        `INSERT INTO vol_archive_cursors (vol_account_id, synced_through, last_synced_at, last_error, consecutive_failures)
         VALUES ($1, $2, NOW(), NULL, 0)
         ON CONFLICT (vol_account_id) DO UPDATE
           SET synced_through = EXCLUDED.synced_through,
               last_synced_at = NOW(), last_error = NULL, consecutive_failures = 0`,
        [volAccountId, endIso],
      )
      return { ...base, ok: true }
    }
    const reason = (tradesRes as any)?.success !== true
      ? `trades_fetch_failed:${(tradesRes as any)?._err ?? 'non_success'}`
      : !base.executionsComplete
        ? `executions_incomplete:${(execRes as any)?.reason ?? 'unknown'}`
        : `snapshots_fetch_failed:${(snapRes as any)?._err ?? 'non_success'}`
    await sql.query(
      `INSERT INTO vol_archive_cursors (vol_account_id, last_synced_at, last_error, consecutive_failures)
       VALUES ($1, NOW(), $2, 1)
       ON CONFLICT (vol_account_id) DO UPDATE
         SET last_synced_at = NOW(), last_error = $2,
             consecutive_failures = vol_archive_cursors.consecutive_failures + 1`,
      [volAccountId, reason.slice(0, 500)],
    )
    return { ...base, ok: false, error: reason }
  } catch (err: any) {
    const msg = String(err?.message ?? 'unknown').slice(0, 500)
    await sql.query(
      `INSERT INTO vol_archive_cursors (vol_account_id, last_synced_at, last_error, consecutive_failures)
       VALUES ($1, NOW(), $2, 1)
       ON CONFLICT (vol_account_id) DO UPDATE
         SET last_synced_at = NOW(), last_error = $2,
             consecutive_failures = vol_archive_cursors.consecutive_failures + 1`,
      [volAccountId, msg],
    ).catch(() => {})
    return { ...base, ok: false, error: msg }
  }
}
