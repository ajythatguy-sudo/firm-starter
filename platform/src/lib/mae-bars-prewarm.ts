import { sql } from '@vercel/postgres'
import { ensureSchema, getWealthchartsFillsInWindow } from './db'
import { getAccountRules, maeDenyPct as resolveMaeDenyPct, classifyGeneration } from './accountRules'
import {
  positionsFromWealthcharts,
  positionsFromVolumetricaFills,
  positionsFromVolumetricaSingleLotTrades,
  resolveExecutionLedgerSource,
} from './mae-reconstruction-adapter'
import { runMaeReconstruction } from './mae-reconstruction-run'
import { BarsBudget } from './mae-bars-adapter'

const REWARM_AFTER_MS = 6 * 60 * 60 * 1000

export interface PrewarmResult {
  payoutId: string
  provider: string
  positions: number
  resolved: number
  unresolved: number
  barsSource: Record<string, number>
  failures: Record<string, number>
  error?: string
}

export async function ensurePrewarmSchema(): Promise<void> {
  await ensureSchema()
  await sql.query(`
    CREATE TABLE IF NOT EXISTS mae_prewarm_state (
      payout_id       TEXT PRIMARY KEY,
      last_warmed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      positions       INT,
      resolved        INT,
      unresolved      INT,
      last_note       TEXT
    )`)
}

export async function pickPrewarmCandidates(limit: number): Promise<Array<{
  id: string; userId: string; accountId: string; provider: string
  createdAt: string; cycleStartIso: string | null
  snapshot: any; volResetFired: boolean
  accountSize: number; accountStyle: string; externalAccountId: string | null
  volAccountId: string | null; accountCreatedAt: string | null
}>> {
  const bounded = Math.min(Math.max(Math.trunc(limit) || 1, 1), 20)
  const { rows } = await sql.query(
    `SELECT pr.id, pr.user_id, pr.account_id, pr.created_at::text AS created_at,
            pr.trade_data_snapshot AS snapshot, pr.vol_reset_fired,
            a.provider, a.account_size, a.account_style,
            a.external_account_id, a.volumetrica_account_id,
            a.created_at::text AS account_created_at
       FROM payout_requests pr
       JOIN accounts a ON a.id = pr.account_id
       LEFT JOIN mae_prewarm_state w ON w.payout_id = pr.id
      WHERE pr.status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
        AND (w.last_warmed_at IS NULL OR w.last_warmed_at < NOW() - INTERVAL '6 hours')

        AND COALESCE((pr.ai_eval_evidence->'mae'->>'unresolved')::int, 1) > 0
      ORDER BY w.last_warmed_at ASC NULLS FIRST, pr.created_at DESC
      LIMIT $1`,
    [bounded],
  )
  return rows.map(r => ({
    id: String(r.id),
    userId: String(r.user_id),
    accountId: String(r.account_id),
    provider: String(r.provider ?? ''),
    createdAt: String(r.created_at),
    cycleStartIso: r.snapshot?.cycleStartIso ?? null,
    snapshot: r.snapshot,
    volResetFired: r.vol_reset_fired === true,
    accountSize: Number(r.account_size ?? 0),
    accountStyle: String(r.account_style ?? 'street'),
    externalAccountId: r.external_account_id ? String(r.external_account_id) : null,
    volAccountId: r.volumetrica_account_id ? String(r.volumetrica_account_id) : null,
    accountCreatedAt: r.account_created_at ? String(r.account_created_at) : null,
  }))
}

export async function prewarmPayoutBars(
  c: Awaited<ReturnType<typeof pickPrewarmCandidates>>[number],
  budgetMs: number,
): Promise<PrewarmResult> {
  const base: PrewarmResult = {
    payoutId: c.id, provider: c.provider, positions: 0,
    resolved: 0, unresolved: 0, barsSource: {}, failures: {},
  }
  try {

    let denyLineUsd = 1000
    try {
      const rules = getAccountRules(c.accountSize, c.accountStyle as any)
      let pct: number
      try {
        pct = resolveMaeDenyPct(
          c.accountStyle as any,
          classifyGeneration({ createdAt: c.accountCreatedAt } as any),
          c.accountCreatedAt as any)
      } catch { pct = 50 }
      denyLineUsd = rules.maxDrawdown * (pct / 100)
    } catch {   }

    const windowEndIso = new Date(c.createdAt).toISOString()
    const windowStartIso = c.cycleStartIso
      ?? new Date(Date.parse(c.createdAt) - 45 * 24 * 60 * 60 * 1000).toISOString()

    let positions: any[] = []
    if (c.provider === 'wealthcharts') {
      const ext = c.externalAccountId
        ?? String(c.volAccountId ?? '').replace(/^wealthcharts:/, '')
      if (!ext) return { ...base, error: 'no_external_account_id' }
      const fills = await getWealthchartsFillsInWindow(ext, windowStartIso, windowEndIso)
      positions = positionsFromWealthcharts(
        fills.map(f => ({ ...f, side: (f as any).movementType, quantity: (f as any).movementQuantity })) as any,
      ).positions
    } else if (c.provider === 'volumetrica') {
      const rows = Array.isArray(c.snapshot?.trades) ? c.snapshot.trades : []
      if (!rows.length) return { ...base, error: 'no_snapshot_trades' }
      const ledger = resolveExecutionLedgerSource({
        frozenFills: c.snapshot?.executions,
        frozenComplete: c.snapshot?.executionsComplete === true,
        frozenReason: c.snapshot?.executionsReason ?? null,
        volResetFired: c.volResetFired,
      })
      if (ledger.source === 'frozen') {
        positions = positionsFromVolumetricaFills(rows, c.snapshot.executions).positions
      } else {

        positions = positionsFromVolumetricaSingleLotTrades(rows).positions
      }
    } else {
      return { ...base, error: `unsupported_provider:${c.provider}` }
    }

    base.positions = positions.length
    if (positions.length === 0) return { ...base, error: 'no_reconstructable_positions' }

    const out = await runMaeReconstruction({
      positions,
      denyLineUsd,
      budget: new BarsBudget(budgetMs),
    })
    base.resolved = out.cleanCount + out.breachedPositionIds.length
    base.unresolved = out.unresolvedCount
    base.barsSource = out.barsSource ?? {}
    base.failures = (out as any).barsFailureReasons ?? {}
    return base
  } catch (err: any) {
    return { ...base, error: String(err?.message ?? 'unknown').slice(0, 200) }
  }
}

export async function recordPrewarm(r: PrewarmResult): Promise<void> {
  await sql.query(
    `INSERT INTO mae_prewarm_state (payout_id, last_warmed_at, positions, resolved, unresolved, last_note)
     VALUES ($1, NOW(), $2, $3, $4, $5)
     ON CONFLICT (payout_id) DO UPDATE
       SET last_warmed_at = NOW(), positions = EXCLUDED.positions,
           resolved = EXCLUDED.resolved, unresolved = EXCLUDED.unresolved,
           last_note = EXCLUDED.last_note`,
    [r.payoutId, r.positions, r.resolved, r.unresolved,
     (r.error ?? JSON.stringify(r.failures)).slice(0, 500)],
  ).catch(() => {})
}
