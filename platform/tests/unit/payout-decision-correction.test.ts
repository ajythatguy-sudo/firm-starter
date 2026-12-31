import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertPayoutCorrectionTargetRevision,
  hashPayoutCorrectionEvidence,
  PAYOUT_STRICT_DATA_GAP_CORRECTION_ACTION,
  PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS,
  PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS,
} from '@/lib/payout-restitution'

const root = process.cwd()
const dbSource = fs.readFileSync(path.join(root, 'src/lib/db.ts'), 'utf8')
const correctionSource = fs.readFileSync(
  path.join(root, 'src/lib/payout-restitution.ts'),
  'utf8',
)

function sourceBetween(startText: string, endText: string): string {
  const start = dbSource.indexOf(startText)
  if (start < 0) throw new Error(`missing source marker: ${startText}`)
  const end = dbSource.indexOf(endText, start + startText.length)
  if (end < 0) throw new Error(`missing source end marker: ${endText}`)
  return dbSource.slice(start, end)
}

const candidateSql = sourceBetween(
  'export const PAYOUT_DECISION_CORRECTION_CANDIDATE_SQL',
  'export const PAYOUT_DECISION_CORRECTION_REQUEUE_SQL',
)
const requeueSql = sourceBetween(
  'export const PAYOUT_DECISION_CORRECTION_REQUEUE_SQL',
  'export async function claimAndRequeueStrictDataGapDecisionCorrection',
)
const correctionFunction = sourceBetween(
  'export async function claimAndRequeueStrictDataGapDecisionCorrection',
  '/**\n * Reset eval state on a row',
)

describe('strict data-gap payout decision correction', () => {
  it('uses a fixed, narrow source cohort and refuses an unchanged target revision', () => {
    expect(PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS).toEqual([
      'strict_deny_data_unverifiable',
      'strict_deny_integrity',
    ])
    expect(PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS).toEqual([
      '2026-07-31-r1',
    ])
    expect(PAYOUT_STRICT_DATA_GAP_CORRECTION_ACTION)
      .toBe('strict_data_gap_requeue_v1')
    expect(() => assertPayoutCorrectionTargetRevision('2026-07-31-r1'))
      .toThrow(/must differ/)
    expect(() => assertPayoutCorrectionTargetRevision('  '))
      .toThrow(/required/)
    expect(() => assertPayoutCorrectionTargetRevision('2026-08-01-r2'))
      .not.toThrow()
  })

  it('hashes JSONB evidence canonically while remaining content-sensitive', () => {
    const first = {
      run: { evaluator_rev: 'old', eval_generation: 4 },
      coverage_missing: ['open_positions_unverifiable'],
    }
    const reordered = {
      coverage_missing: ['open_positions_unverifiable'],
      run: { eval_generation: 4, evaluator_rev: 'old' },
    }
    expect(hashPayoutCorrectionEvidence(first))
      .toBe(hashPayoutCorrectionEvidence(reordered))
    expect(hashPayoutCorrectionEvidence(first))
      .not.toBe(hashPayoutCorrectionEvidence({
        ...first,
        run: { ...first.run, eval_generation: 5 },
      }))
    expect(hashPayoutCorrectionEvidence(first)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('requires positive bug evidence, exact generation/revision, and the oldest row per account', () => {
    expect(candidateSql).toContain("pr.status = 'rejected'")
    expect(candidateSql).toContain("pr.ai_eval_status = 'complete'")
    expect(candidateSql).toContain("UPPER(COALESCE(pr.ai_eval_decision, '')) = 'DENY'")
    expect(candidateSql).toContain('pr.ai_eval_reason_code = ANY($2::text[])')
    expect(candidateSql).toContain(
      "pr.ai_eval_evidence->'run'->>'evaluator_rev'",
    )
    expect(candidateSql).toContain(
      "pr.ai_eval_evidence->'run'->>'eval_generation'",
    )
    expect(candidateSql).toContain('pr.ai_eval_generation::text')
    expect(candidateSql).toContain(
      "jsonb_typeof(pr.ai_eval_evidence->'coverage_missing') = 'array'",
    )
    expect(candidateSql).toContain(
      "jsonb_array_length(pr.ai_eval_evidence->'coverage_missing')",
    )
    expect(candidateSql).toContain('pr.trade_data_snapshot IS NOT NULL')
    expect(candidateSql).toContain('ROW_NUMBER() OVER')
    expect(candidateSql).toContain('PARTITION BY pr.account_id')
    expect(candidateSql).toContain('eligible.account_rank = 1')
    expect(candidateSql).toContain('FOR UPDATE OF pr SKIP LOCKED')
    expect(candidateSql).not.toContain('ai_eval_attempts >')
  })

  it('admits only a system denial with no fraud, override, payment, or competing payout', () => {
    expect(candidateSql).toContain("'[auto-rejected by AI eval at '")
    expect(candidateSql).toContain('pr.reviewed_by IS NULL')
    expect(candidateSql).toContain("event.actor_kind = 'admin'")
    expect(candidateSql).toContain(
      "audit.source = 'admin-payout-eval-pin-override'",
    )
    expect(candidateSql).toContain('payout_action_commands AS command')
    expect(candidateSql).toContain('pr.fraud_denial_email_status IS NULL')
    expect(candidateSql).toContain('pr.paid_at IS NULL')
    for (const pristineField of [
      'pr.mercury_recipient_id IS NULL',
      'pr.mercury_transaction_id IS NULL',
      'pr.mercury_request_id IS NULL',
      'pr.mercury_execution_attempt_id IS NULL',
      'pr.mercury_send_status IS NULL',
      'pr.wise_recipient_id IS NULL',
      'pr.wise_quote_id IS NULL',
      'pr.wise_transfer_id IS NULL',
      'pr.wise_execution_attempt_id IS NULL',
      'pr.wise_send_status IS NULL',
    ]) {
      expect(candidateSql).toContain(pristineField)
    }
    expect(candidateSql).toContain('active.status = ANY($4::text[])')
  })

  it('archives first and commits the same-ID requeue exactly once', () => {
    expect(dbSource).toContain(
      'CREATE TABLE IF NOT EXISTS payout_restitution_actions',
    )
    expect(dbSource).toContain('UNIQUE (payout_request_id, action)')
    expect(dbSource).toContain('source_ai_eval_evidence JSONB NOT NULL')
    expect(dbSource).toContain('source_evidence_sha256 CHAR(64) NOT NULL')
    expect(correctionFunction).toContain(
      'ON CONFLICT (payout_request_id, action) DO NOTHING',
    )

    const begin = correctionFunction.indexOf(
      "client.query('BEGIN ISOLATION LEVEL READ COMMITTED')",
    )
    const archive = correctionFunction.indexOf(
      'INSERT INTO payout_restitution_actions',
    )
    const clear = correctionFunction.indexOf(
      'PAYOUT_DECISION_CORRECTION_REQUEUE_SQL',
    )
    const commit = correctionFunction.indexOf("client.query('COMMIT')", clear)
    expect(begin).toBeGreaterThan(-1)
    expect(archive).toBeGreaterThan(begin)
    expect(clear).toBeGreaterThan(archive)
    expect(commit).toBeGreaterThan(clear)
    expect(correctionFunction).toContain("client.query('ROLLBACK')")
    expect(correctionFunction).toContain('client.release(discardClient)')
  })

  it('only returns the rejected row to evaluation and never rewinds financial/provider state', () => {
    expect(requeueSql).toContain("SET status = 'pending'")
    expect(requeueSql).toContain("ai_eval_status = 'pending'")
    expect(requeueSql).toContain('ai_eval_decision = NULL')
    expect(requeueSql).toContain('ai_eval_reason_code = NULL')
    expect(requeueSql).toContain('source_evidence_sha256')
    expect(requeueSql).toContain('expected_eval_generation')
    expect(requeueSql).not.toMatch(/\bSET\s+ai_eval_generation\b/)
    expect(requeueSql).not.toContain("status = 'approved'")
    expect(requeueSql).not.toContain("ai_eval_decision = 'APPROVE'")

    const setClause = requeueSql.slice(
      requeueSql.indexOf("SET status = 'pending'"),
      requeueSql.indexOf('WHERE pr.id = $1'),
    )
    for (const forbiddenMutation of [
      'cycle_started_at',
      'vol_reset',
      'vol_withdraw',
      'wc_risk_reset',
      'wc_equity_reset',
      'tradesea_cycle_reset',
      'paid_at =',
      'mercury_',
      'wise_',
      'balance',
    ]) {
      expect(setClause).not.toContain(forbiddenMutation)
    }
    expect(correctionSource).not.toMatch(
      /resetTradingAccount|setAccountBalance|wealthchartsClient|volumetricaClient/,
    )
  })

  it('keeps the action generation/revision fence attached to the archived evidence', () => {
    expect(correctionFunction).toContain(
      'targetEvaluatorRevision !== PAYOUT_EVALUATOR_REVISION',
    )
    expect(requeueSql).toContain('pr.ai_eval_generation = $3')
    expect(requeueSql).toContain(
      "pr.ai_eval_evidence->'run'->>'evaluator_rev'",
    )
    expect(requeueSql).toContain('pr.ai_eval_evidence = $11::jsonb')
    expect(requeueSql).toContain('action.source_eval_generation = $3')
    expect(requeueSql).toContain('action.source_evaluator_revision = $4')
    expect(requeueSql).toContain('action.target_evaluator_revision = $7')
    expect(requeueSql).toContain('action.target_eval_generation = $8')
    expect(requeueSql).toContain('action.source_evidence_sha256 = $9')
  })
})
