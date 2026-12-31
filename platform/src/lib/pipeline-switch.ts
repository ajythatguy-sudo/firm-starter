import { sql } from '@vercel/postgres'

let _ensured = false
async function ensureTable(): Promise<void> {
  if (_ensured) return
  await sql.query(`
    CREATE TABLE IF NOT EXISTS ai_pipeline_switch (
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      enabled BOOLEAN NOT NULL DEFAULT false,
      last_toggled_at TIMESTAMPTZ,
      last_toggled_by VARCHAR(50),
      last_reason TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await sql.query(`
    INSERT INTO ai_pipeline_switch (id, enabled)
    VALUES (1, false)
    ON CONFLICT (id) DO NOTHING
  `)
  _ensured = true
}

export async function ensurePipelineSwitch(): Promise<void> {
  await ensureTable()
}

let _cachedEnabled: boolean | null = null
let _cachedAt = 0
const CACHE_TTL_MS = 5_000

export async function isPipelineEnabled(): Promise<boolean> {
  const now = Date.now()
  if (_cachedEnabled === false && now - _cachedAt < CACHE_TTL_MS) {
    return _cachedEnabled
  }
  try {
    await ensureTable()
    const { rows } = await sql.query(
      `SELECT enabled FROM ai_pipeline_switch WHERE id = 1`,
    )
    const enabled = rows[0]?.enabled === true
    _cachedEnabled = enabled
    _cachedAt = now
    return enabled
  } catch (err: any) {

    console.error('[pipeline-switch] isPipelineEnabled failed:', err?.message)
    return false
  }
}

export async function setPipelineEnabled(
  enabled: boolean,
  toggledBy: string,
  reason?: string,
): Promise<void> {
  await ensureTable()
  await sql.query(
    `UPDATE ai_pipeline_switch
       SET enabled = $1,
           last_toggled_at = NOW(),
           last_toggled_by = $2,
           last_reason = $3,
           updated_at = NOW()
     WHERE id = 1`,
    [enabled, toggledBy, reason ?? null],
  )
  _cachedEnabled = enabled
  _cachedAt = Date.now()
}

export interface PipelineSwitchState {
  enabled: boolean
  lastToggledAt: string | null
  lastToggledBy: string | null
  lastReason: string | null
}

export async function getPipelineSwitchState(): Promise<PipelineSwitchState> {
  await ensureTable()
  const { rows } = await sql.query(
    `SELECT enabled, last_toggled_at, last_toggled_by, last_reason
       FROM ai_pipeline_switch
      WHERE id = 1`,
  )
  if (rows.length === 0) {
    return { enabled: false, lastToggledAt: null, lastToggledBy: null, lastReason: null }
  }
  const r = rows[0]
  return {
    enabled: r.enabled === true,
    lastToggledAt: r.last_toggled_at instanceof Date
      ? r.last_toggled_at.toISOString()
      : (r.last_toggled_at ? String(r.last_toggled_at) : null),
    lastToggledBy: r.last_toggled_by ?? null,
    lastReason: r.last_reason ?? null,
  }
}
