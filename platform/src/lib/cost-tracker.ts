import { sql } from '@vercel/postgres'
import { loadBotConfig } from './claude-config'
import { isPipelineEnabled } from './pipeline-switch'

export interface CostReservation {
  id: string
  cents: number
  day: string
}

let _ensured = false
export async function ensureCostLedger(): Promise<void> {
  if (_ensured) return
  await sql.query(`
    CREATE TABLE IF NOT EXISTS claude_cost_ledger (
      day DATE PRIMARY KEY,
      reserved_cents BIGINT NOT NULL DEFAULT 0,
      committed_cents BIGINT NOT NULL DEFAULT 0,
      cap_cents BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await sql.query(`
    CREATE TABLE IF NOT EXISTS claude_cost_reservations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      day DATE NOT NULL,
      cents BIGINT NOT NULL,
      committed BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      committed_at TIMESTAMPTZ
    )
  `)
  await sql.query(`
    CREATE INDEX IF NOT EXISTS idx_claude_cost_reservations_day_uncommitted
    ON claude_cost_reservations(day) WHERE committed = false
  `)
  _ensured = true
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10)
}

export function dailyCapCents(): number {
  const cfg = loadBotConfig()
  return Math.round(cfg.costLimits.daily_usd_cap * 100)
}

export async function reserveBudget(estimateCents: number): Promise<CostReservation | null> {
  if (estimateCents <= 0) {
    throw new Error('reserveBudget requires positive estimateCents')
  }

  if (!(await isPipelineEnabled())) return null
  await ensureCostLedger()
  const day = utcToday()
  const cap = dailyCapCents()
  if (cap === 0) {

    return { id: 'unbounded', cents: estimateCents, day }
  }

  const { rows } = await sql.query(
    `WITH upserted AS (
       INSERT INTO claude_cost_ledger (day, reserved_cents, committed_cents, cap_cents)
       VALUES ($1, $2, 0, $3)
       ON CONFLICT (day) DO UPDATE SET
         reserved_cents = claude_cost_ledger.reserved_cents + EXCLUDED.reserved_cents,
         updated_at = NOW()
       WHERE claude_cost_ledger.reserved_cents + claude_cost_ledger.committed_cents + $2 <= claude_cost_ledger.cap_cents
       RETURNING day
     )
     SELECT day FROM upserted`,
    [day, estimateCents, cap],
  )

  if (rows.length === 0) {
    return null
  }

  const reservation = await sql.query(
    `INSERT INTO claude_cost_reservations (day, cents) VALUES ($1, $2) RETURNING id`,
    [day, estimateCents],
  )

  return { id: reservation.rows[0].id, cents: estimateCents, day }
}

const MAX_ACTUAL_TO_RESERVATION_RATIO = 3

export async function commitSpend(reservationId: string, actualCents: number): Promise<void> {
  if (reservationId === 'unbounded') return
  await ensureCostLedger()
  const { rows } = await sql.query(
    `SELECT day, cents, committed FROM claude_cost_reservations WHERE id = $1`,
    [reservationId],
  )
  if (rows.length === 0) {
    console.warn(`[cost-tracker] commitSpend: reservation ${reservationId} not found`)
    return
  }
  if (rows[0].committed) {

    return
  }
  const day: string = rows[0].day instanceof Date
    ? rows[0].day.toISOString().slice(0, 10)
    : String(rows[0].day).slice(0, 10)
  const reserved: number = Number(rows[0].cents)

  const cap = dailyCapCents()
  const hardCeiling = Math.max(
    reserved * MAX_ACTUAL_TO_RESERVATION_RATIO,
    reserved + Math.ceil(cap * 0.05),
  )
  let clampedActual = actualCents
  if (actualCents > hardCeiling) {
    console.warn(
      `[cost-tracker] commitSpend: actual ${actualCents}c exceeds hard ceiling ${hardCeiling}c ` +
      `(reservation ${reserved}c). Clamping to ceiling. Reservation=${reservationId}. ` +
      `Update the estimate for this caller — bad estimates degrade cap accuracy.`
    )
    clampedActual = hardCeiling
  }

  await sql.query(
    `UPDATE claude_cost_ledger
       SET reserved_cents = GREATEST(reserved_cents - $1, 0),
           committed_cents = committed_cents + $2,
           updated_at = NOW()
     WHERE day = $3`,
    [reserved, clampedActual, day],
  )
  await sql.query(
    `UPDATE claude_cost_reservations
       SET committed = true, cents = $1, committed_at = NOW()
     WHERE id = $2`,
    [clampedActual, reservationId],
  )
}

export async function releaseBudget(reservationId: string): Promise<void> {
  if (reservationId === 'unbounded') return
  await ensureCostLedger()
  const { rows } = await sql.query(
    `SELECT day, cents, committed FROM claude_cost_reservations WHERE id = $1`,
    [reservationId],
  )
  if (rows.length === 0 || rows[0].committed) return
  const day: string = rows[0].day instanceof Date
    ? rows[0].day.toISOString().slice(0, 10)
    : String(rows[0].day).slice(0, 10)
  const reserved: number = Number(rows[0].cents)
  await sql.query(
    `UPDATE claude_cost_ledger
       SET reserved_cents = GREATEST(reserved_cents - $1, 0),
           updated_at = NOW()
     WHERE day = $2`,
    [reserved, day],
  )
  await sql.query(
    `DELETE FROM claude_cost_reservations WHERE id = $1`,
    [reservationId],
  )
}

export async function releaseStaleReservations(staleMinutes = 30): Promise<number> {
  await ensureCostLedger()
  const { rows } = await sql.query(
    `SELECT id FROM claude_cost_reservations
     WHERE committed = false
       AND created_at < NOW() - ($1::int || ' minutes')::interval`,
    [staleMinutes],
  )
  let count = 0
  for (const row of rows) {
    await releaseBudget(row.id)
    count++
  }
  return count
}

export function centsForUsage(model: string, inputTokens: number, outputTokens: number): number {
  const cfg = loadBotConfig()
  const pricing = cfg.costLimits.pricing_per_mtok[model]
  if (!pricing) {

    const opus = cfg.costLimits.pricing_per_mtok['claude-opus-4-5-20250929']
    if (!opus) return 1000
    return Math.round((inputTokens * opus.input + outputTokens * opus.output) / 10000)
  }

  return Math.round((inputTokens * pricing.input + outputTokens * pricing.output) / 10000)
}

export async function getDailySpend(): Promise<{ reservedCents: number; committedCents: number; capCents: number }> {
  await ensureCostLedger()
  const day = utcToday()
  const cap = dailyCapCents()
  const { rows } = await sql.query(
    `SELECT reserved_cents, committed_cents FROM claude_cost_ledger WHERE day = $1`,
    [day],
  )
  if (rows.length === 0) {
    return { reservedCents: 0, committedCents: 0, capCents: cap }
  }
  return {
    reservedCents: Number(rows[0].reserved_cents),
    committedCents: Number(rows[0].committed_cents),
    capCents: cap,
  }
}
