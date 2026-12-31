import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')
const compact = (relative: string) => read(relative).replace(/\s+/g, ' ')

describe('TradeSea paid-reset dormant schema and wiring', () => {
  it('installs the required collision, transport, and evidence constraints', () => {
    const db = compact('src/lib/db.ts')

    expect(db).toContain(
      'CREATE TABLE IF NOT EXISTS tradesea_reset_purchase_intents',
    )
    for (const token of [
      'case_vendor_generation INTEGER NOT NULL',
      'reset_plan_csv_sha256 CHAR(64) NOT NULL',
      'rithmic_outgoing_file_id VARCHAR(50)',
      'refund_required_at TIMESTAMPTZ',
      "dispute_state VARCHAR(20) NOT NULL DEFAULT 'none'",
      'ck_tradesea_reset_intent_state',
      'ck_tradesea_reset_intent_batch_pair',
      'ck_tradesea_reset_intent_charge_evidence',
      'ck_tradesea_reset_intent_capture_evidence',
      'ck_tradesea_reset_intent_vendor_batch_evidence',
      'ck_tradesea_reset_intent_submitted_evidence',
      'ck_tradesea_reset_intent_ack_evidence',
      'ck_tradesea_reset_intent_completed_evidence',
      'ck_tradesea_reset_intent_refunded_evidence',
      'ck_tradesea_reset_intent_refund_attempt',
      'ck_tradesea_reset_intent_dispute',
      'ck_tradesea_reset_intent_terminal_live',
      'uq_tradesea_reset_intent_live',
      'uq_tradesea_reset_intent_ref',
      'uq_tradesea_reset_intent_trans',
      'uq_tradesea_reset_intent_batch',
      'uq_tradesea_reset_intent_outgoing',
      'uq_tradesea_reset_intent_payment',
      'uq_tradesea_reset_intent_refund_attempt',
      'uq_tradesea_reset_intent_refund_trans',
    ]) {
      expect(db).toContain(token)
    }
  })

  it('installs one live reversal attempt and append-only processor evidence', () => {
    const db = [
      compact('src/lib/db.ts'),
      compact('src/lib/tradesea-reset-void-no-effect-schema.ts'),
    ].join(' ')

    for (const token of [
      'CREATE TABLE IF NOT EXISTS tradesea_reset_refund_attempts',
      "id ~ '^tsrr[0-9a-f]{16}$'",
      'ck_tradesea_reset_refund_attempt_request',
      'ck_tradesea_reset_refund_attempt_response',
      'ck_tradesea_reset_refund_attempt_terminal',
      'enforce_tradesea_reset_refund_attempt_history',
      'ck_tradesea_reset_refund_attempt_history',
      'trg_tradesea_reset_refund_attempt_history',
      'trg_tradesea_reset_refund_attempts_reject_truncate',
      'uq_tradesea_reset_refund_attempt_live',
      'uq_tradesea_reset_refund_attempt_response',
      'fk_tradesea_reset_intent_refund_attempt',
      'CREATE TABLE IF NOT EXISTS tradesea_reset_processor_observations',
      'uq_tradesea_reset_processor_observation_source',
      'uq_tradesea_reset_processor_observation_identity',
      'uq_tradesea_reset_processor_observation_transaction',
      'fk_tradesea_reset_refund_terminal_observation',
      'enforce_tradesea_reset_refund_chain',
      'trg_tradesea_reset_intent_refund_chain',
      'trg_tradesea_reset_attempt_refund_chain',
      'ck_tradesea_reset_refund_chain',
      'merchant_reference_id = attempt_id',
      'enforce_tradesea_reset_processor_observation_admission',
      'ck_tradesea_reset_processor_observation_admission',
      'trg_tradesea_reset_processor_observation_admission',
      "source IN ('authnet_webhook', 'authnet_reporting')",
      "evidence_json = '{}'::jsonb",
      'ck_tradesea_reset_processor_observation_json',
      'trg_tradesea_reset_processor_observations_append_only',
      'trg_tradesea_reset_processor_observations_reject_truncate',
      'idx_payments_authnet_ref_id',
      'idx_payments_authnet_trans_id',
    ]) {
      expect(db).toContain(token)
    }
    expect(db).toContain('ENABLE ALWAYS TRIGGER')
    expect(db).not.toContain(
      "source IN ('sync_response', 'authnet_webhook'",
    )
  })

  it('persists normalized candidates and one immutable accept-or-quarantine decision', () => {
    const schema = compact(
      'src/lib/tradesea-reset-processor-evidence-schema.ts',
    )
    const reducer = compact('src/lib/tradesea-reset-refund.ts')

    for (const token of [
      'CREATE TABLE IF NOT EXISTS tradesea_reset_processor_candidates',
      'tradesea_reset_processor_identity_claims',
      'tradesea_reset_processor_transaction_claims',
      'CREATE TABLE IF NOT EXISTS tradesea_reset_processor_candidate_outcomes',
      "id = 'ancand_' || BTRIM(candidate_sha256)",
      "processor_environment IN ('sandbox', 'production')",
      "evidence_json = '{}'::jsonb",
      'classify_tradesea_reset_processor_candidate',
      'reduce_tradesea_reset_processor_candidate',
      'LANGUAGE plpgsql VOLATILE',
      'FOR UPDATE OF attempt, intent, payment',
      'GET DIAGNOSTICS materialized_rows = ROW_COUNT',
      'ck_tradesea_reset_processor_atomic_materialization',
      'owner.received_at < owner.request_started_at',
      "DATE_TRUNC('second', owner.request_started_at)",
      'IS DISTINCT FROM',
      'INSERT INTO tradesea_reset_processor_observations',
      "'observation_id_collision'",
      "'source_event_collision'",
      "'transaction_collision'",
      "'attempt_not_found'",
      "'request_not_issued'",
      "'processor_environment_mismatch'",
      "'exact_attempt_match'",
      'trg_tradesea_reset_processor_candidates_admission',
      'trg_tradesea_reset_processor_candidates_append_only',
      'trg_tradesea_reset_processor_candidates_reject_truncate',
      'trg_tradesea_reset_processor_identity_claims_admission',
      'trg_tradesea_reset_processor_identity_claims_append_only',
      'trg_tradesea_reset_processor_identity_claims_reject_truncate',
      'trg_tradesea_reset_processor_tx_claims_admission',
      'trg_tradesea_reset_processor_tx_claims_append_only',
      'trg_tradesea_reset_processor_tx_claims_reject_truncate',
      'fk_tradesea_reset_processor_tx_claim_candidate',
      'ck_tradesea_reset_processor_tx_claim_ownership',
      'trg_tradesea_reset_processor_outcomes_admission',
      'trg_tradesea_reset_processor_outcomes_append_only',
      'trg_tradesea_reset_processor_outcomes_reject_truncate',
      'ENABLE ALWAYS TRIGGER',
    ]) {
      expect(schema).toContain(token)
    }
    expect(reducer).toContain(
      'INSERT INTO tradesea_reset_processor_candidates',
    )
    expect(reducer).toContain(
      'reduce_tradesea_reset_processor_candidate',
    )
    expect(reducer).toContain(
      'containQuarantinedProcessorCandidate',
    )
    expect(reducer).toContain(
      'AUTHNET_SANDBOX must be exactly "true" or "false"',
    )
    expect(reducer).not.toContain('sourceObservedAt.toISOString()')
  })

  it('installs the three-ledger void no-effect proof chain with reverse ownership', () => {
    const schema = compact(
      'src/lib/tradesea-reset-void-no-effect-schema.ts',
    )
    const db = compact('src/lib/db.ts')

    for (const token of [
      'CREATE TABLE IF NOT EXISTS tradesea_reset_void_refusal_observations',
      'CREATE TABLE IF NOT EXISTS tradesea_reset_void_no_effect_probes',
      'CREATE TABLE IF NOT EXISTS tradesea_reset_settled_parent_observations',
      'uq_trs_void_refusal_attempt',
      'uq_trs_void_probe_refusal',
      'uq_trs_void_probe_attempt',
      'uq_trs_settled_parent_probe',
      'issued_txid <> refusal_recorded_txid',
      'recorded_txid <> probe_issued_txid',
      "event_type = 'authnet.sync.void.not_approved'",
      "response_code IN ('2', '3')",
      "source = 'authnet_reporting'",
      "transaction_type = 'authCaptureTransaction'",
      "transaction_status = 'settledSuccessfully'",
      'response_code = 1',
      'transaction_id = parent_transaction_id',
      'fk_trs_attempt_void_refusal',
      'fk_trs_attempt_settled_parent',
      'REFERENCES tradesea_reset_void_refusal_observations',
      'REFERENCES tradesea_reset_settled_parent_observations',
    ]) {
      expect(schema).toContain(token)
    }

    expect(db).toContain(
      "from '@/lib/tradesea-reset-void-no-effect-schema'",
    )
    expect(db).toContain('runSchemaMigrationOnce(')
    expect(db).toContain(
      "'2026-07-30-tradesea-reset-void-no-effect-b3a-v1'",
    )
    expect(db).toContain('TRADESEA_RESET_VOID_NO_EFFECT_SCHEMA_SQL')
    expect(db).toContain(
      'TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL',
    )
    expect(db).toContain(
      "'app-schema-migration:' || $1::text",
    )
    expect(db).toContain(
      'SELECT 1 FROM public.app_schema_migrations WHERE migration_key = $1',
    )
    expect(db).toContain(
      'INSERT INTO public.app_schema_migrations (migration_key)',
    )
    expect(
      db.indexOf(
        "await safeExec('app_schema_migrations'",
      ),
    ).toBeLessThan(
      db.indexOf(
        "'tradesea_reset_void_no_effect_stage4b_b3a_v1'",
      ),
    )
  })

  it('guards void proof admission, materialization, and append-only history', () => {
    const schema = compact(
      'src/lib/tradesea-reset-void-no-effect-schema.ts',
    )

    for (const token of [
      'stamp_trs_void_refusal_observation',
      'stamp_trs_void_no_effect_probe',
      'stamp_trs_settled_parent_observation',
      'ck_trs_void_refusal_exact_chain',
      'ck_trs_void_probe_exact_chain',
      'ck_trs_settled_parent_exact_chain',
      'enforce_trs_void_refusal_materialization',
      'enforce_trs_settled_parent_materialization',
      'ck_trs_void_refusal_materialized',
      'ck_trs_settled_parent_materialized',
      'trg_trs_void_refusals_admit',
      'trg_trs_void_probes_admit',
      'trg_trs_settled_parents_admit',
      'trg_trs_void_refusals_materialized',
      'trg_trs_settled_parents_materialized',
      'DEFERRABLE INITIALLY DEFERRED',
      'reject_trs_void_no_effect_mutation',
      'trg_trs_void_refusals_append_only',
      'trg_trs_void_refusals_reject_truncate',
      'trg_trs_void_probes_append_only',
      'trg_trs_void_probes_reject_truncate',
      'trg_trs_settled_parents_append_only',
      'trg_trs_settled_parents_reject_truncate',
      'ENABLE ALWAYS TRIGGER',
      "installed.tgenabled <> 'A'",
      'installed.tgfoid IS DISTINCT FROM',
      'installed.tgtype <> expected.trigger_type',
      'installed.tgdeferrable IS DISTINCT FROM',
      'installed.tginitdeferred IS DISTINCT FROM',
      'installed.conkey',
      'installed.confkey',
      'installed.confrelid',
      'installed.confdeltype',
      'installed.conindid',
      'installed.indisvalid',
      'installed.indisready',
      'installed_key.columns IS DISTINCT FROM',
      'PG_GET_CONSTRAINTDEF',
      'FORMAT_TYPE',
      "SHA256(CONVERT_TO(installed.prosrc, 'UTF8'))",
      'rendered.definition_sha256 IS DISTINCT FROM',
      'rendered.predicate_sha256 IS DISTINCT FROM',
      'enforce_tradesea_reset_refund_attempt_admission()',
      'enforce_tradesea_reset_refund_attempt_history()',
      'enforce_tradesea_reset_refund_chain()',
    ]) {
      expect(schema).toContain(token)
    }
    expect(schema.match(/DEFERRABLE INITIALLY DEFERRED/g)).toHaveLength(2)
  })

  it('installs B3A attempt and chain authority only inside the versioned migration', () => {
    const db = compact('src/lib/db.ts')

    for (const token of [
      'tradeseaResetRefundAttemptB3aColumnsSql',
      'tradeseaResetRefundAttemptB3aConstraintsSql',
      'tradeseaResetRefundAttemptB3aAdmissionFunctionSql',
      'tradeseaResetRefundAttemptB3aAdmissionTriggerSql',
      'tradeseaResetRefundAttemptB3aHistoryFunctionSql',
      'tradeseaResetRefundAttemptB3aHistoryRowTriggerSql',
      'tradeseaResetRefundAttemptB3aHistoryTruncateTriggerSql',
      'tradeseaResetRefundB3aChainFunctionSql',
      'tradeseaResetRefundB3aChainTriggersSql',
      "].join('\\n')",
    ]) {
      expect(db).toContain(token)
    }

    for (const coldStartMutation of [
      "await safeExec('tradesea_reset_refund_attempt_stage4b_constraints'",
      "await safeExec('tradesea_reset_refund_attempt_admission_function'",
      "await safeExec('tradesea_reset_refund_attempt_admission_guard'",
      "await safeExec('tradesea_reset_refund_attempt_history_guard_function'",
      "await safeExec('tradesea_reset_refund_attempt_history_row_guard'",
      "await safeExec('tradesea_reset_refund_attempt_history_truncate_guard'",
      "await safeExec('tradesea_reset_refund_chain_guard_function'",
      "await safeExec('tradesea_reset_refund_chain_guards'",
      "await safeExec('uq_tradesea_reset_refund_attempt_live'",
      "await safeExec('uq_tradesea_reset_refund_attempt_issued_kind'",
      "await safeExec('uq_tradesea_reset_refund_attempt_local_resolution'",
      "await safeExec('uq_tradesea_reset_refund_attempt_negative_response'",
      "await safeExec('uq_tradesea_reset_refund_attempt_no_effect'",
    ]) {
      expect(db).not.toContain(coldStartMutation)
    }
  })

  it('admits terminal processor evidence after refusal without issuing a second void', () => {
    const db = compact('src/lib/db.ts')
    const voidSchema = compact(
      'src/lib/tradesea-reset-void-no-effect-schema.ts',
    )
    const processorSchema = compact(
      'src/lib/tradesea-reset-processor-evidence-schema.ts',
    )

    expect(`${db} ${voidSchema}`).toMatch(
      /CREATE UNIQUE INDEX(?: IF NOT EXISTS)? uq_tradesea_reset_refund_attempt_issued_kind ON tradesea_reset_refund_attempts\( processor_environment, parent_authnet_trans_id, kind \) WHERE request_started_at IS NOT NULL/,
    )
    for (const token of [
      "'not_approved'",
      "'confirmed_no_effect'",
      'negative_response_observation_id',
      'no_effect_observation_id',
      'uq_tradesea_reset_refund_attempt_negative_response',
      'uq_tradesea_reset_refund_attempt_no_effect',
    ]) {
      expect(`${db} ${voidSchema}`).toContain(token)
    }

    expect(
      processorSchema.match(/'not_approved'/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(4)
    expect(processorSchema).toMatch(
      /owner\.attempt_state IN \( 'in_flight', 'submitted', 'unknown', 'not_approved', 'needs_review' \)/,
    )
    expect(processorSchema).toMatch(
      /attempt\.state IN \( 'in_flight', 'submitted', 'unknown', 'not_approved', 'needs_review' \)/,
    )
  })

  it('keeps a durable late-void contradiction sticky across refund settlement orderings', () => {
    const processorSchema = compact(
      'src/lib/tradesea-reset-processor-evidence-schema.ts',
    )
    const reducer = compact('src/lib/tradesea-reset-refund.ts')
    const dbSource = read('src/lib/db.ts')
    const chainFunction = dbSource.slice(
      dbSource.indexOf(
        'CREATE OR REPLACE FUNCTION enforce_tradesea_reset_refund_chain()',
      ),
      dbSource.indexOf(
        'const tradeseaResetRefundB3aChainTriggersSql',
      ),
    ).replace(/\s+/g, ' ')
    const voidSchema = compact(
      'src/lib/tradesea-reset-void-no-effect-schema.ts',
    )

    for (const token of [
      'late_void_conflict AS MATERIALIZED',
      "prior_void.state = 'confirmed_no_effect'",
      'prior_void.processor_environment = exact.processor_environment',
      "late_candidate.transaction_type = 'voidTransaction'",
      "late_candidate.transaction_status = 'voided'",
      'late_candidate.received_at >= prior_void.reconciled_at',
      'terminal_attempt_ready AS MATERIALIZED',
      'desired_settlement AS MATERIALIZED',
      "THEN 'refunded' ELSE 'voided' END::VARCHAR AS terminal_state",
      "THEN 'refund_review' WHEN terminal_attempt_ready.kind = 'refund' THEN 'refunded'",
      'money_review_reason = desired_settlement.review_reason',
      'last_error = desired_settlement.review_reason',
      'intent_transition.terminal_state AS state',
      "WHEN desired_settlement.aggregate_state = 'refund_review' THEN intent.live_key ELSE NULL",
    ]) {
      expect(processorSchema).toContain(token)
    }
    expect(processorSchema).toContain(
      "'late terminal void contradicts settled-parent proof; '",
    )
    expect(processorSchema).toContain(
      "attempt.kind = 'refund' AND intent.state IN ('refunded', 'refund_review')",
    )
    expect(processorSchema).toContain(
      "'tradesea-reset-attempt:' || prior.id",
    )
    expect(processorSchema).toContain(
      'JOIN tradesea_reset_processor_candidates AS late_candidate',
    )
    expect(chainFunction).toContain(
      'FROM tradesea_reset_processor_candidates AS candidate JOIN tradesea_reset_refund_attempts AS prior_void ON prior_void.id = candidate.merchant_reference_id',
    )
    expect(chainFunction).not.toContain(
      'tradesea_reset_processor_candidate_outcomes',
    )
    expect(voidSchema).toContain(
      '25d32e42edcd16f95aef7cf626e0d8aa0d1496356defaba4087fcc70bbdaee9f',
    )

    expect(reducer).toContain(
      "current_attempt.state = 'succeeded'",
    )
    expect(reducer).toContain(
      "exact.current_attempt_state IN ( 'needs_review', 'succeeded' )",
    )
    expect(reducer).toContain(
      "SET state = 'refund_review'",
    )
    expect(reducer).toContain(
      "payment.status IN ( 'refund_pending', 'refunding', 'refund_unknown', 'refund_review', 'refunded' )",
    )
    for (const token of [
      '`tradesea-reset-v1|${accountId}|${resetGeneration}`',
      'live_key_collision AS MATERIALIZED',
      'conflicting.live_key = $4',
      'THEN $4 ELSE intent.live_key END',
      'money_review_reason = $3',
      'THEN $5 ELSE $3 END',
      'SAVEPOINT restore_tradesea_reset_live_key',
      'ROLLBACK TO SAVEPOINT restore_tradesea_reset_live_key',
      "postgresError.code === '23505'",
      "postgresError.constraint === 'uq_tradesea_reset_intent_live'",
      'late terminal void live-key collision; candidate',
    ]) {
      expect(reducer).toContain(token)
    }
  })

  it('does not expose a function that authorizes processor charging', () => {
    const purchase = read('src/lib/tradesea-reset-purchase.ts')
    expect(purchase).not.toContain(
      'export async function claimTradeseaResetCharge',
    )
    expect(purchase).toContain('export async function reserveTradeseaResetPurchase')
  })

  it('keeps the customer reset route disconnected from the dormant ledger', () => {
    const start = read(
      'src/app/api/accounts/[accountId]/reset/start/route.ts',
    )
    expect(start).not.toContain('reserveTradeseaResetPurchase')
    expect(start).not.toContain('dispatchTradeseaResetPurchase')
    expect(start).toContain(
      'TradeSea reset release invariant violated; vendor dispatch suppressed',
    )
  })
})
