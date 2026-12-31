import { sql } from '@vercel/postgres'
import { ensureSchema, getAccountById } from '@/lib/db'
import { equityRun, setPeakAccountBalance } from '@/lib/rithmic/composer'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'

const CLAIM_STALE_AFTER = "INTERVAL '15 minutes'"

interface ResetClaim {
  payout_id: string
  account_id: string
  external_account_id: string
  reset_generation: number | string | null
  reset_balance: number | string | null
}

export type TradeseaPaidCycleResetResult = {
  payoutId: string
  outcome: 'submitted' | 'failed' | 'needs_review' | 'skipped' | 'superseded'
  generation?: number
  balance?: number
  batchId?: string
  error?: string
}

export interface TradeseaPaidCycleResetRecoveryResult {
  attempted: number
  submitted: number
  failed: number
  needs_review: number
  skipped: number
  superseded: number
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || 'Unknown cycle-reset error')
  return raw.slice(0, 1000)
}

async function markClaimFailed(
  payoutId: string,
  generation: number,
  error: string,
  batchId?: string,
): Promise<boolean> {
  const failed = await sql.query(
    `UPDATE payout_requests
        SET tradesea_cycle_reset_status = 'failed',
            tradesea_cycle_reset_claimed_at = NULL,
            tradesea_cycle_reset_batch_id = COALESCE($4, tradesea_cycle_reset_batch_id),
            tradesea_cycle_reset_last_error = $3,
            updated_at = NOW()
      WHERE id = $1
        AND tradesea_cycle_reset_generation = $2
        AND tradesea_cycle_reset_status = 'sending'`,
    [payoutId, generation, error, batchId ?? null],
  )
  return (failed.rowCount ?? failed.rows.length) > 0
}

async function markClaimNeedsReview(
  payoutId: string,
  generation: number,
  error: string,
  batchId?: string,
): Promise<boolean> {
  const escalated = await sql.query(
    `UPDATE payout_requests
        SET tradesea_cycle_reset_status = 'needs_review',
            tradesea_cycle_reset_claimed_at = NULL,
            tradesea_cycle_reset_batch_id = COALESCE($4, tradesea_cycle_reset_batch_id),
            tradesea_cycle_reset_last_error = $3,
            updated_at = NOW()
      WHERE id = $1
        AND tradesea_cycle_reset_generation = $2
        AND tradesea_cycle_reset_status = 'sending'
      RETURNING id`,
    [payoutId, generation, error, batchId ?? null],
  )
  return (escalated.rowCount ?? escalated.rows.length) > 0
}

export async function ensureTradeseaPaidCycleAnchorReset(
  payoutId: string,
): Promise<TradeseaPaidCycleResetResult> {
  if (!payoutId) return { payoutId, outcome: 'skipped' }

  await ensureSchema()

  const claimed = await sql.query<ResetClaim>(
    `WITH candidate AS (
       SELECT pr.id AS payout_id,
              pr.account_id,
              a.external_account_id,
              COALESCE(pr.tradesea_cycle_reset_generation, 0) + 1 AS reset_generation,
              COALESCE(
                pr.tradesea_cycle_reset_balance,
                (
                  SELECT s.balance
                    FROM tradesea_account_snapshots AS s
                   WHERE s.external_account_id = a.external_account_id
                     AND s.balance IS NOT NULL
                     AND s.dump_observed_at <= COALESCE(pr.paid_at, NOW())
                   ORDER BY s.dump_observed_at DESC
                   LIMIT 1
                ),
                a.account_size
              ) AS reset_balance
         FROM payout_requests AS pr
         JOIN accounts AS a ON a.id = pr.account_id
        WHERE pr.id = $1
          AND pr.status = 'paid'
          AND LOWER(COALESCE(a.provider, '')) = 'tradesea'
          AND a.external_account_id IS NOT NULL
          AND pr.tradesea_cycle_reset_status IN ('pending', 'failed')
        FOR UPDATE OF pr SKIP LOCKED
     )
     UPDATE payout_requests AS pr
        SET tradesea_cycle_reset_status = 'sending',
            tradesea_cycle_reset_generation = candidate.reset_generation,
            tradesea_cycle_reset_attempts = COALESCE(pr.tradesea_cycle_reset_attempts, 0) + 1,
            tradesea_cycle_reset_claimed_at = NOW(),
            tradesea_cycle_reset_submitted_at = NULL,
            tradesea_cycle_reset_batch_id = NULL,
            tradesea_cycle_reset_balance = candidate.reset_balance,
            tradesea_cycle_reset_last_error = NULL,
            updated_at = NOW()
       FROM candidate
      WHERE pr.id = candidate.payout_id
      RETURNING pr.id AS payout_id,
                candidate.account_id,
                candidate.external_account_id,
                candidate.reset_generation,
                candidate.reset_balance`,
    [payoutId],
  )

  const claim = claimed.rows[0]
  if (!claim) return { payoutId, outcome: 'skipped' }

  const generation = claim.reset_generation == null ? Number.NaN : Number(claim.reset_generation)
  const balance = claim.reset_balance == null ? Number.NaN : Number(claim.reset_balance)
  let batchId: string | undefined
  let dispatchAttemptStarted = false

  try {
    if (!Number.isFinite(generation) || generation <= 0) {
      throw new Error('Invalid Tradesea cycle-reset generation')
    }
    if (!Number.isFinite(balance)) {
      throw new Error('No finite Tradesea balance was available at payout time')
    }

    const account = await getAccountById(claim.account_id)
    if (!account
      || String(account.provider ?? '').toLowerCase() !== 'tradesea'
      || !account.externalAccountId
      || account.externalAccountId !== claim.external_account_id) {
      throw new Error('Tradesea account mapping changed or is unavailable')
    }

    const ibId = process.env.RITHMIC_IB_ID || ''
    if (!ibId) throw new Error('RITHMIC_IB_ID is not configured')

    dispatchAttemptStarted = true
    const shipped = await shipAdminOp({
      releaseCapability: 'vendor_reconciliation',
      account,
      opType: 'reset_cycle_anchor',
      ops: [
        setPeakAccountBalance(ibId, claim.external_account_id, balance),
        equityRun({
          operation: 'set',
          ibId,
          accountId: claim.external_account_id,
          amount: balance,
        }),
      ],
      payload: {
        payoutId,
        postPayoutBalance: balance,
        resetGeneration: generation,
        reason: 'cycle anchor reset on payout paid',
      },
    })
    batchId = shipped.batchId
    if (!shipped.ok) {
      const shipError = shipped.error || 'Rithmic cycle-reset SFTP submission failed'
      if (shipped.outcome === 'unknown_outcome') {
        const persisted = await markClaimNeedsReview(
          payoutId,
          generation,
          shipError,
          shipped.batchId,
        )
        if (!persisted) {
          return {
            payoutId,
            outcome: 'superseded',
            generation,
            balance,
            batchId: shipped.batchId,
            error: shipError,
          }
        }
        return {
          payoutId,
          outcome: 'needs_review',
          generation,
          balance,
          batchId: shipped.batchId,
          error: shipError,
        }
      }
      dispatchAttemptStarted = false
      throw new Error(shipError)
    }

    const submitted = await sql.query(
      `UPDATE payout_requests
          SET tradesea_cycle_reset_status = 'submitted',
              tradesea_cycle_reset_claimed_at = NULL,
              tradesea_cycle_reset_submitted_at = NOW(),
              tradesea_cycle_reset_batch_id = $3,
              tradesea_cycle_reset_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND tradesea_cycle_reset_generation = $2
          AND tradesea_cycle_reset_status = 'sending'
        RETURNING id`,
      [payoutId, generation, shipped.batchId],
    )

    if ((submitted.rowCount ?? submitted.rows.length) === 0) {
      console.warn(`[tradesea-cycle-reset] submitted batch lost generation fence payout=${payoutId} batch=${shipped.batchId}`)
      return { payoutId, outcome: 'superseded', generation, balance, batchId: shipped.batchId }
    }

    console.log(`[tradesea-cycle-reset] submitted payout=${payoutId} batch=${shipped.batchId} balance=${balance}`)
    return { payoutId, outcome: 'submitted', generation, balance, batchId: shipped.batchId }
  } catch (error) {
    const message = errorMessage(error)
    if (dispatchAttemptStarted) {
      let reviewPersisted = false
      try {
        reviewPersisted = await markClaimNeedsReview(
          payoutId,
          generation,
          message,
          batchId,
        )
      } catch (persistError) {
        console.error(
          `[tradesea-cycle-reset] could not persist post-dispatch review payout=${payoutId}:`,
          errorMessage(persistError),
        )
      }
      if (!reviewPersisted) {
        console.error(
          `[tradesea-cycle-reset] unresolved post-dispatch action payout=${payoutId}; stale sending recovery remains quarantined`,
        )
      }
      return {
        payoutId,
        outcome: 'needs_review',
        generation,
        balance,
        batchId,
        error: message,
      }
    }

    let failurePersisted = false
    try {
      failurePersisted = await markClaimFailed(payoutId, generation, message, batchId)
    } catch (persistError) {
      console.error(`[tradesea-cycle-reset] could not persist failure payout=${payoutId}:`, errorMessage(persistError))
    }
    if (!failurePersisted) {
      console.warn(`[tradesea-cycle-reset] failed worker lost generation fence payout=${payoutId}`)
      return { payoutId, outcome: 'superseded', generation, balance, batchId, error: message }
    }
    console.error(`[tradesea-cycle-reset] failed payout=${payoutId}: ${message}`)
    return { payoutId, outcome: 'failed', generation, balance, batchId, error: message }
  }
}

export async function retryPendingTradeseaPaidCycleAnchorResets(
  limit: number = 2,
): Promise<TradeseaPaidCycleResetRecoveryResult> {
  await ensureSchema()
  const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), 20)

  await sql.query(
    `UPDATE payout_requests
        SET tradesea_cycle_reset_status = 'needs_review',
            tradesea_cycle_reset_claimed_at = NULL,
            tradesea_cycle_reset_last_error =
              COALESCE(tradesea_cycle_reset_last_error || '; ', '') ||
              'needs review: stale sending claim may have crossed the Rithmic boundary',
            updated_at = NOW()
      WHERE tradesea_cycle_reset_status = 'sending'
        AND (
          tradesea_cycle_reset_claimed_at IS NULL
          OR tradesea_cycle_reset_claimed_at < NOW() - ${CLAIM_STALE_AFTER}
        )`,
  )

  const candidates = await sql.query<{ id: string }>(
    `SELECT pr.id
       FROM payout_requests AS pr
       JOIN accounts AS a ON a.id = pr.account_id
      WHERE pr.status = 'paid'
        AND LOWER(COALESCE(a.provider, '')) = 'tradesea'
        AND a.external_account_id IS NOT NULL
        AND pr.tradesea_cycle_reset_status IN ('pending', 'failed')
      ORDER BY COALESCE(pr.paid_at, pr.updated_at, pr.created_at) ASC, pr.id ASC
      LIMIT $1`,
    [boundedLimit],
  )

  const summary: TradeseaPaidCycleResetRecoveryResult = {
    attempted: 0,
    submitted: 0,
    failed: 0,
    needs_review: 0,
    skipped: 0,
    superseded: 0,
  }

  for (const candidate of candidates.rows) {
    summary.attempted++
    try {
      const result = await ensureTradeseaPaidCycleAnchorReset(candidate.id)
      summary[result.outcome]++
    } catch (error) {
      summary.failed++
      console.error(`[tradesea-cycle-reset] recovery threw payout=${candidate.id}:`, errorMessage(error))
    }
  }

  return summary
}
