import { Pool, type PoolClient } from 'pg'

const DATABASE_URL = process.env.BOT_DATABASE_URL

let _pool: Pool | null = null

function pool(): Pool {
  if (_pool) return _pool
  if (!DATABASE_URL) throw new Error('[bot/db] BOT_DATABASE_URL not set')
  _pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30_000,

    connectionTimeoutMillis: 10_000,

    statement_timeout: 20_000,

    query_timeout: 20_000,
  })
  return _pool
}

export async function dbQuery(text: string, params?: any[]) {
  return pool().query(text, params)
}

export class ProviderAuditPersistenceError extends Error {
  constructor(
    public readonly phase: 'before_provider' | 'after_provider',
    public readonly rail: 'mercury' | 'wise',
    cause?: unknown,
  ) {
    super(`${rail} provider audit persistence failed ${phase}`)
    this.name = 'ProviderAuditPersistenceError'
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause
  }
}

export interface FixProposalRow {
  id: number
  error_report_id: number
  iteration: number
  pr_number: number | null
  pr_url: string | null
  branch_name: string | null
  diff: string | null
  target_file: string | null
  risk_level: string
  cost_usd: number
  status: string
  approvals_received: number
  expires_at: Date | null
  discord_dm_channel_id: string | null
  discord_dm_message_id: string | null

  error_class: string | null
  message: string | null
  file_path: string | null
}

export async function getProposalById(id: number): Promise<FixProposalRow | null> {
  const { rows } = await pool().query(
    `SELECT
       p.id, p.error_report_id, p.iteration, p.pr_number, p.pr_url,
       p.branch_name, p.diff, p.target_file, p.risk_level, p.cost_usd,
       p.status, p.expires_at,
       p.discord_dm_channel_id, p.discord_dm_message_id,
       COALESCE(p.approvals_received, 0) AS approvals_received,
       e.error_class, e.message, e.file_path
     FROM error_fix_proposals p
     JOIN error_reports e ON e.id = p.error_report_id
     WHERE p.id = $1`,
    [id],
  )
  return rows[0] ? (rows[0] as FixProposalRow) : null
}

export async function setProposalDiscordMessage(id: number, channelId: string, messageId: string): Promise<void> {
  await pool().query(
    `UPDATE error_fix_proposals
       SET discord_dm_channel_id = $1, discord_dm_message_id = $2, dm_sent_at = NOW()
     WHERE id = $3`,
    [channelId, messageId, id],
  )
}

export async function recordApproval(input: {
  proposalId: number
  adminDiscordId: string
}): Promise<{ approvals: number; firstTime: boolean }> {

  const { rows } = await pool().query(
    `UPDATE error_fix_proposals
       SET approvers = COALESCE(approvers, '[]'::jsonb) || to_jsonb($1::text),
           approvals_received = COALESCE(approvals_received, 0) + 1
     WHERE id = $2
       AND NOT (COALESCE(approvers, '[]'::jsonb) @> to_jsonb($1::text))
     RETURNING approvals_received`,
    [input.adminDiscordId, input.proposalId],
  )
  if (rows.length === 0) {

    const { rows: cur } = await pool().query(
      `SELECT COALESCE(approvals_received, 0) AS approvals_received FROM error_fix_proposals WHERE id = $1`,
      [input.proposalId],
    )
    return { approvals: Number(cur[0]?.approvals_received) || 0, firstTime: false }
  }
  return { approvals: Number(rows[0].approvals_received), firstTime: true }
}

export async function setProposalStatus(id: number, status: string, extra?: { approvedAt?: boolean; deployedAt?: boolean }): Promise<void> {
  const sets: string[] = ['status = $1']
  const params: unknown[] = [status]
  if (extra?.approvedAt) {
    sets.push('approved_at = NOW()')
  }
  if (extra?.deployedAt) {
    sets.push('deployed_at = NOW()')
  }
  params.push(id)
  await pool().query(
    `UPDATE error_fix_proposals SET ${sets.join(', ')} WHERE id = $${params.length}`,
    params,
  )
}

export async function logBotEvent(input: {
  type: string
  proposalId?: number | null
  errorReportId?: number | null
  discordUserId?: string | null
  data?: Record<string, unknown>
}): Promise<void> {
  try {
    await pool().query(
      `INSERT INTO claude_events
         (event_type, surface, discord_user_id, proposal_id, error_report_id, data)
       VALUES ($1, 'discord', $2, $3, $4, $5::jsonb)`,
      [
        input.type,
        input.discordUserId ?? null,
        input.proposalId ?? null,
        input.errorReportId ?? null,
        JSON.stringify(input.data ?? {}),
      ],
    )
  } catch (err: any) {
    console.error('[bot/db] logBotEvent failed:', err?.message)
  }
}

export async function countRecentBotEvents(opts: {
  type: string
  discordUserId: string
  hours: number

  dataAction?: string
}): Promise<number> {
  if (!opts.discordUserId) return 0
  try {
    let query = `
      SELECT COUNT(*)::int AS n FROM claude_events
       WHERE event_type = $1
         AND surface = 'discord'
         AND discord_user_id = $2
         AND created_at > NOW() - ($3::int || ' hours')::interval
    `
    const params: any[] = [opts.type, opts.discordUserId, opts.hours]
    if (opts.dataAction) {
      query += ` AND data->>'action' = $4`
      params.push(opts.dataAction)
    }
    const { rows } = await pool().query(query, params)
    return Number(rows[0]?.n) || 0
  } catch (err: any) {
    console.error('[bot/db] countRecentBotEvents failed:', err?.message)
    return 0
  }
}

export interface ChatModerationRule {
  id: number
  keyword: string
  matchMode: 'word' | 'substring' | 'regex'
  noticeText: string | null
}

export async function getChatModerationRules(): Promise<ChatModerationRule[]> {
  try {
    const { rows } = await pool().query(
      `SELECT id, keyword, match_mode, notice_text
         FROM chat_moderation_rules
        WHERE enabled = TRUE
        ORDER BY id ASC`,
    )
    return rows.map(r => ({
      id: Number(r.id),
      keyword: String(r.keyword ?? ''),
      matchMode: (['word', 'substring', 'regex'].includes(r.match_mode) ? r.match_mode : 'word') as ChatModerationRule['matchMode'],
      noticeText: r.notice_text ?? null,
    }))
  } catch (err: any) {

    if (err?.code === '42P01') return []
    console.error('[bot/db] getChatModerationRules failed:', err?.message)
    throw err
  }
}

export async function bumpChatModerationRuleHit(id: number): Promise<void> {
  try {
    await pool().query(
      `UPDATE chat_moderation_rules
          SET hit_count = hit_count + 1, last_hit_at = NOW()
        WHERE id = $1`,
      [id],
    )
  } catch (err: any) {
    console.error('[bot/db] bumpChatModerationRuleHit failed:', err?.message)
  }
}

export interface ChatModerationHit {
  ruleId: number
  keyword: string
  matchMode: string

  matchedText?: string | null

  messageText: string
  discordUserId?: string | null
  discordUsername?: string | null
  channelId?: string | null
  channelName?: string | null
  messageId?: string | null
  action: string
  deleted: boolean
}

const MOD_HIT_MESSAGE_MAX = 4000

export async function recordChatModerationHit(hit: ChatModerationHit): Promise<void> {
  try {
    await pool().query(
      `INSERT INTO chat_moderation_hits
         (rule_id, keyword, match_mode, matched_text, message_text,
          discord_user_id, discord_username, channel_id, channel_name,
          message_id, action, deleted)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        hit.ruleId,
        hit.keyword.slice(0, 200),
        hit.matchMode.slice(0, 16),

        hit.matchedText != null ? hit.matchedText.slice(0, 200) : null,
        hit.messageText.slice(0, MOD_HIT_MESSAGE_MAX),
        hit.discordUserId ?? null,
        hit.discordUsername ? hit.discordUsername.slice(0, 120) : null,
        hit.channelId ?? null,
        hit.channelName ? hit.channelName.slice(0, 120) : null,
        hit.messageId ?? null,
        hit.action.slice(0, 32),
        hit.deleted,
      ],
    )
  } catch (err: any) {
    if (err?.code === '42P01') return
    console.error('[bot/db] recordChatModerationHit failed:', err?.message)
  }
}

export async function getDiscordReportersForProposal(
  proposalId: number,
): Promise<Array<{ bugReportId: number; discordUserId: string }>> {
  const { rows } = await pool().query(
    `SELECT br.id AS bug_report_id, br.discord_user_id
       FROM bug_reports br
       JOIN error_fix_proposals p ON p.error_report_id = (
         SELECT er.id FROM error_reports er
          WHERE er.signature = br.linked_error_signature
          LIMIT 1
       )
      WHERE p.id = $1
        AND br.discord_user_id IS NOT NULL
        AND br.status IN ('open', 'open_iterating')`,
    [proposalId],
  )
  return rows.map(r => ({
    bugReportId: Number(r.bug_report_id),
    discordUserId: String(r.discord_user_id),
  }))
}

export async function markBugPendingVerify(bugReportId: number, deploymentUrl: string): Promise<void> {
  try {
    await pool().query(
      `UPDATE bug_reports
         SET pending_verify_at = NOW(),
             last_deployment_url = $1,
             last_dm_sent_at = NOW()
       WHERE id = $2`,
      [deploymentUrl, bugReportId],
    )
  } catch (err: any) {
    console.error('[bot/db] markBugPendingVerify failed:', err?.message)
  }
}

export async function ensureBotColumns(): Promise<void> {

  try {
    await pool().query(`ALTER TABLE error_fix_proposals ADD COLUMN IF NOT EXISTS approvers JSONB DEFAULT '[]'::jsonb`)
    await pool().query(`ALTER TABLE error_fix_proposals ADD COLUMN IF NOT EXISTS approvals_received INTEGER DEFAULT 0`)
  } catch (err: any) {
    console.error('[bot/db] ensureBotColumns failed:', err?.message)
  }
}

export async function ensurePayoutExecutionColumns(): Promise<void> {
  await pool().query(
    `ALTER TABLE payout_requests
       ADD COLUMN IF NOT EXISTS ai_eval_reason_code VARCHAR(64),
       ADD COLUMN IF NOT EXISTS mercury_execution_attempt_id VARCHAR(64),
       ADD COLUMN IF NOT EXISTS wise_execution_attempt_id VARCHAR(64),
       ADD COLUMN IF NOT EXISTS mercury_last_polled_at TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS wise_last_polled_at TIMESTAMPTZ`,
  )
  await pool().query(
    `ALTER TABLE affiliate_payouts
       ADD COLUMN IF NOT EXISTS wise_last_polled_at TIMESTAMPTZ`,
  )
  await pool().query(
    `ALTER TABLE payout_action_commands
       ADD COLUMN IF NOT EXISTS payment_rail VARCHAR(20),
       ADD COLUMN IF NOT EXISTS execution_attempt_id VARCHAR(80),
       ADD COLUMN IF NOT EXISTS gross_amount_cents BIGINT,
       ADD COLUMN IF NOT EXISTS net_amount_cents BIGINT,
       ADD COLUMN IF NOT EXISTS trader_share_bps INTEGER,
       ADD COLUMN IF NOT EXISTS payment_method VARCHAR(32),
       ADD COLUMN IF NOT EXISTS destination_fingerprint_sha256 VARCHAR(64),
       ADD COLUMN IF NOT EXISTS approval_evidence_sha256 VARCHAR(64),
       ADD COLUMN IF NOT EXISTS payment_terms_sha256 VARCHAR(64),
       ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  )
}

export async function assertPayoutMoneyAuthoritySchemaReady(): Promise<void> {
  const { rows: [ready] } = await pool().query(
    `WITH expected(trigger_name, relation_name, function_name, trigger_type) AS (
       VALUES
         ('trg_payout_money_status_insert_authority', 'public.payout_requests', 'public.reject_inserted_payout_money_status()', 7),
         ('trg_payout_money_status_authority', 'public.payout_requests', 'public.enforce_payout_money_status_authority()', 17),
         ('trg_payout_requests_reserve_provider_references', 'public.payout_requests', 'public.reserve_payout_request_provider_references()', 23),
         ('trg_payout_payment_receipts_append_only', 'public.payout_payment_receipts', 'public.refuse_payout_payment_receipt_mutation()', 27),
         ('trg_payout_payment_receipts_reject_truncate', 'public.payout_payment_receipts', 'public.refuse_payout_payment_receipt_mutation()', 34),
         ('trg_payout_provider_reference_registry_append_only', 'public.payout_provider_reference_registry', 'public.refuse_payout_provider_reference_registry_mutation()', 27),
         ('trg_payout_provider_reference_registry_reject_truncate', 'public.payout_provider_reference_registry', 'public.refuse_payout_provider_reference_registry_mutation()', 34),
         ('trg_affiliate_payouts_reserve_provider_references', 'public.affiliate_payouts', 'public.reserve_affiliate_payout_provider_references()', 23),
         ('trg_commissions_affiliate_money_lock', 'public.commissions', 'public.lock_commission_affiliate_money_ledger()', 31),
         ('trg_affiliate_payouts_money_lock', 'public.affiliate_payouts', 'public.lock_affiliate_payout_money_ledger()', 31),
         ('trg_affiliate_payment_receipts_append_only', 'public.affiliate_payout_payment_receipts', 'public.refuse_affiliate_payment_receipt_mutation()', 27),
         ('trg_affiliate_payment_receipts_reject_truncate', 'public.affiliate_payout_payment_receipts', 'public.refuse_affiliate_payment_receipt_mutation()', 34),
         ('trg_affiliate_cash_reservation_release', 'public.affiliate_payouts', 'public.enforce_affiliate_cash_reservation_release()', 19),
         ('trg_affiliate_provider_bound_terms', 'public.affiliate_payouts', 'public.enforce_affiliate_provider_bound_terms()', 19),
         ('trg_affiliate_paid_authority', 'public.affiliate_payouts', 'public.enforce_affiliate_paid_authority()', 21)
     )
     SELECT
       NOT EXISTS (
         SELECT 1
           FROM expected
          WHERE NOT EXISTS (
            SELECT 1
              FROM pg_catalog.pg_trigger AS installed
             WHERE installed.tgname = expected.trigger_name
               AND installed.tgrelid = pg_catalog.to_regclass(expected.relation_name)
               AND installed.tgfoid = pg_catalog.to_regprocedure(expected.function_name)
               AND installed.tgenabled = 'A'
               AND installed.tgisinternal IS FALSE
               AND installed.tgtype = expected.trigger_type
          )
       ) AS triggers_ok,
       pg_catalog.to_regclass('public.payout_provider_reference_registry') IS NOT NULL
         AND pg_catalog.to_regclass('public.payout_payment_receipts') IS NOT NULL
         AND pg_catalog.to_regclass('public.payout_external_approval_authorities') IS NOT NULL
         AND pg_catalog.to_regclass('public.affiliate_payout_payment_receipts') IS NOT NULL
         AND pg_catalog.to_regclass('public.affiliate_mercury_send_audit') IS NOT NULL
         AND pg_catalog.to_regclass('public.affiliate_wise_send_audit') IS NOT NULL
         AS relations_ok,
       NOT EXISTS (
         SELECT 1
           FROM (VALUES
             ('uq_affiliate_cash_inflight', '%status%pending%approved%processing%'),
             ('uq_affiliate_cash_reservation_v2', '%commissions_settled_cents is not null%commissions_settled_cents < amount%'),
             ('uq_affiliate_money_reservation_v2', '%commissions_settled_cents is not null%commissions_settled_cents < amount%')
           ) AS required(index_name, predicate_pattern)
          WHERE NOT EXISTS (
            SELECT 1
              FROM pg_catalog.pg_index AS installed
             WHERE installed.indexrelid = pg_catalog.to_regclass(
                     'public.' || required.index_name
                   )
               AND installed.indisunique IS TRUE
               AND installed.indisvalid IS TRUE
               AND installed.indisready IS TRUE
               AND LOWER(pg_catalog.pg_get_expr(
                     installed.indpred,
                     installed.indrelid
                   )) LIKE required.predicate_pattern
               AND LOWER(pg_catalog.pg_get_expr(
                     installed.indpred,
                     installed.indrelid
                   )) NOT LIKE '%coalesce(commissions_settled_cents%'
          )
       ) AS indexes_ok`,
  )
  const { rows: [providerTerms] } = await pool().query(
    `SELECT EXISTS (
       SELECT 1
         FROM pg_catalog.pg_trigger AS trigger
         JOIN pg_catalog.pg_proc AS procedure ON procedure.oid = trigger.tgfoid
        WHERE trigger.tgrelid = pg_catalog.to_regclass('public.affiliate_payouts')
          AND trigger.tgname = 'trg_affiliate_provider_bound_terms'
          AND trigger.tgenabled = 'A'
          AND trigger.tgtype = 19
          AND COALESCE((
            SELECT pg_catalog.string_agg(attribute.attname, ',' ORDER BY selected.ordinality)
              FROM pg_catalog.unnest(trigger.tgattr::smallint[])
                WITH ORDINALITY AS selected(attribute_number, ordinality)
              JOIN pg_catalog.pg_attribute AS attribute
                ON attribute.attrelid = trigger.tgrelid
               AND attribute.attnum = selected.attribute_number
          ), '') = 'amount,payout_method'
          AND LOWER(pg_catalog.pg_get_functiondef(procedure.oid))
                LIKE '%ck_affiliate_provider_bound_terms%'
          AND LOWER(pg_catalog.pg_get_functiondef(procedure.oid))
                LIKE '%mercury_request_id%'
          AND LOWER(pg_catalog.pg_get_functiondef(procedure.oid))
                LIKE '%wise_transfer_id%'
     ) AS ok`,
  )
  if (!ready
      || ready.triggers_ok !== true
      || ready.relations_ok !== true
      || ready.indexes_ok !== true
      || providerTerms?.ok !== true) {
    throw new Error('[bot/db] payout money authority catalog certification failed')
  }
}

export const PAYOUT_EXECUTION_STALE_AFTER_SECONDS = 180

export type PayoutExecutionRail = 'mercury' | 'wise'

export async function withPayoutExecutionLease(
  input: {
    rail: PayoutExecutionRail
    payoutRequestId: string
    executionAttemptId: string
  },
  work: () => Promise<void>,
): Promise<boolean> {
  const client: PoolClient = await pool().connect()
  const leaseKey = `payout-execution:${input.rail}:${input.payoutRequestId}`
  let acquired = false
  try {
    const { rows } = await client.query(
      `SELECT pg_catalog.pg_try_advisory_lock(
                pg_catalog.hashtextextended($1::text, 0::bigint)
              ) AS acquired`,
      [leaseKey],
    )
    acquired = rows[0]?.acquired === true || rows[0]?.acquired === 't'
    if (!acquired) return false
    await work()
    return true
  } finally {
    if (acquired) {
      await client.query(
        `SELECT pg_catalog.pg_advisory_unlock(
                  pg_catalog.hashtextextended($1::text, 0::bigint)
                )`,
        [leaseKey],
      ).catch(err => {
        console.error(
          `[bot/db] failed to release ${input.rail} payout lease ` +
          `${input.payoutRequestId}/${input.executionAttemptId}:`,
          err?.message,
        )
      })
    }
    client.release()
  }
}

export interface PayoutProposalRow {
  id: number
  payout_request_id: string
  discord_message_id: string | null
  discord_channel_id: string | null
  approvers: string[]
  rejectors: string[]
  required_approvals: number
  status: string
  expires_at: Date | null
  failure_reason: string | null

  amount: number
  user_id: string
  payment_method: string | null
  payment_details: any
  user_email: string | null
  user_name: string | null

  kyc_status: string | null
  kyc_provider: string | null
  mercury_request_id: string | null
  mercury_execution_attempt_id: string | null
  command_id: number
  command_status: string
  command_gross_amount_cents: number
  command_net_amount_cents: number
  command_trader_share_bps: number
  command_payment_method: string
  command_destination_fingerprint_sha256: string
  command_approval_evidence_sha256: string
  command_payment_terms_sha256: string
  snapshot_payment_terms: unknown
  evidence_payment_terms: unknown
  ai_eval_evidence: unknown

  account_created_at: Date | string | null

  account_size: number | null

  account_style: string | null

  account_raw_created_at: Date | string | null

  legacy_migration_bonus: boolean | null
}

export async function getPayoutProposalById(
  id: number,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
): Promise<PayoutProposalRow | null> {
  const { rows } = await pool().query(
    `SELECT
       p.id, p.payout_request_id, p.discord_message_id, p.discord_channel_id,
       COALESCE(p.approvers, '[]'::jsonb) AS approvers,
       COALESCE(p.rejectors, '[]'::jsonb) AS rejectors,
       p.required_approvals, p.status, p.expires_at, p.failure_reason,
       pr.amount, pr.user_id, pr.payment_method, pr.payment_details,
       pr.mercury_request_id, pr.mercury_execution_attempt_id,
       command.id AS command_id,
       command.status AS command_status,
       command.gross_amount_cents AS command_gross_amount_cents,
       command.net_amount_cents AS command_net_amount_cents,
       command.trader_share_bps AS command_trader_share_bps,
       command.payment_method AS command_payment_method,
       command.destination_fingerprint_sha256 AS command_destination_fingerprint_sha256,
       command.approval_evidence_sha256 AS command_approval_evidence_sha256,
       command.payment_terms_sha256 AS command_payment_terms_sha256,
       pr.trade_data_snapshot -> 'payoutPaymentTerms' AS snapshot_payment_terms,
       pr.ai_eval_evidence -> 'payment_terms' AS evidence_payment_terms,
       pr.ai_eval_evidence,
       u.email AS user_email, u.name AS user_name,
       u.kyc_status AS kyc_status, u.kyc_provider AS kyc_provider,
       COALESCE(a.split_basis_at, a.created_at) AS account_created_at,
       a.account_size AS account_size,
       a.account_style AS account_style,
       a.created_at AS account_raw_created_at,
       (a.powerups -> 'profit_bonus' ->> 'orderRef' = 'legacy-migration-bonus') AS legacy_migration_bonus
     FROM discord_payout_proposals p
     JOIN payout_requests pr ON pr.id = p.payout_request_id
     JOIN payout_action_commands command
       ON command.payout_request_id = pr.id
      AND command.execution_attempt_id = $2
      AND command.action = 'dispatch_payment'
      AND command.status = 'pending'
      AND command.payment_rail = 'mercury'
      AND command.payment_terms_sha256 = $3
      AND command.approval_evidence_sha256 = $4
     JOIN users u ON u.id = pr.user_id
     LEFT JOIN accounts a ON a.id = pr.account_id
     WHERE p.id = $1
       AND pr.mercury_execution_attempt_id = $2
       AND pr.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256' = $3
       AND pr.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256' = $3`,
    [id, executionAttemptId, paymentTermsSha256, approvalEvidenceSha256],
  )
  return rows[0] ? (rows[0] as PayoutProposalRow) : null
}

export async function claimApprovedMercuryPayoutExecution(
  payoutRequestId: string,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests AS payout
        SET mercury_send_status = 'executing',
            mercury_send_failure_reason = NULL,
            updated_at = NOW()
      WHERE payout.id = $1
        AND payout.status = 'approved'
        AND payout.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
        AND payout.mercury_execution_attempt_id = $2
        AND payout.mercury_request_id IS NULL
        AND payout.mercury_transaction_id IS NULL
        AND payout.wise_recipient_id IS NULL
        AND payout.wise_quote_id IS NULL
        AND payout.wise_transfer_id IS NULL
        AND payout.wise_execution_attempt_id IS NULL
        AND payout.wise_send_status IS NULL
        AND payout.wise_send_proposed_at IS NULL
        AND payout.wise_last_polled_at IS NULL
        AND payout.wise_send_terminal_at IS NULL
        AND payout.wise_send_failure_reason IS NULL
        AND payout.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256' = $3
        AND payout.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256' = $3
        AND EXISTS (
          SELECT 1
            FROM payout_action_commands command
           WHERE command.payout_request_id = payout.id
             AND command.execution_attempt_id = $2
             AND command.action = 'dispatch_payment'
             AND command.status = 'pending'
             AND command.payment_rail = 'mercury'
             AND command.payment_terms_sha256 = $3
             AND command.approval_evidence_sha256 = $4
        )
        AND (
          payout.mercury_send_status = 'proposing_v2'
          OR (
            payout.mercury_send_status = 'executing'
            AND COALESCE(payout.updated_at, payout.mercury_send_proposed_at, payout.created_at)
                <= NOW() - ($5::int * INTERVAL '1 second')
          )
        )
      RETURNING payout.id`,
    [
      payoutRequestId,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
      PAYOUT_EXECUTION_STALE_AFTER_SECONDS,
    ],
  )
  return rows.length > 0
}

export interface RecoverableMercuryPayoutExecution {
  payout_request_id: string
  proposal_id: number
  execution_attempt_id: string
  payment_terms_sha256: string
  approval_evidence_sha256: string
}

export async function getRecoverableMercuryPayoutExecutions(
  limit = 20,
): Promise<RecoverableMercuryPayoutExecution[]> {
  const { rows } = await pool().query(
    `SELECT pr.id AS payout_request_id,
            proposal.id AS proposal_id,
            pr.mercury_execution_attempt_id AS execution_attempt_id,
            command.payment_terms_sha256,
            command.approval_evidence_sha256
       FROM payout_requests pr
       JOIN discord_payout_proposals proposal
         ON proposal.payout_request_id = pr.id
       JOIN payout_action_commands command
         ON command.payout_request_id = pr.id
        AND command.execution_attempt_id = pr.mercury_execution_attempt_id
        AND command.action = 'dispatch_payment'
        AND command.status = 'pending'
        AND command.payment_rail = 'mercury'
        AND command.payment_terms_sha256 =
            pr.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256'
        AND command.payment_terms_sha256 =
            pr.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256'
      WHERE pr.status = 'approved'
        AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
        AND pr.mercury_send_status = 'executing'
        AND pr.mercury_execution_attempt_id IS NOT NULL
        AND pr.mercury_request_id IS NULL
        AND pr.mercury_transaction_id IS NULL
        AND pr.wise_recipient_id IS NULL
        AND pr.wise_quote_id IS NULL
        AND pr.wise_transfer_id IS NULL
        AND pr.wise_execution_attempt_id IS NULL
        AND pr.wise_send_status IS NULL
        AND pr.wise_send_proposed_at IS NULL
        AND pr.wise_last_polled_at IS NULL
        AND pr.wise_send_terminal_at IS NULL
        AND pr.wise_send_failure_reason IS NULL
        AND COALESCE(pr.updated_at, pr.mercury_send_proposed_at, pr.created_at)
            <= NOW() - ($2::int * INTERVAL '1 second')
      ORDER BY COALESCE(pr.updated_at, pr.mercury_send_proposed_at, pr.created_at) ASC,
               pr.id ASC
      LIMIT $1`,
    [limit, PAYOUT_EXECUTION_STALE_AFTER_SECONDS],
  )
  return rows.map(row => ({
    payout_request_id: String(row.payout_request_id),
    proposal_id: Number(row.proposal_id),
    execution_attempt_id: String(row.execution_attempt_id),
    payment_terms_sha256: String(row.payment_terms_sha256),
    approval_evidence_sha256: String(row.approval_evidence_sha256),
  }))
}

export async function markMercuryPreExecutionFailed(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET mercury_send_status = 'failed',
            mercury_send_terminal_at = NOW(),
            mercury_send_failure_reason = $3,
            updated_at = NOW()
      WHERE id = $1
        AND mercury_execution_attempt_id = $2
        AND mercury_send_status = 'proposing_v2'
        AND mercury_request_id IS NULL
        AND mercury_transaction_id IS NULL
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.reason.slice(0, 2000)],
  )
  return rows.length > 0
}

export async function persistMercuryPayoutAcceptance(input: {
  payoutRequestId: string
  executionAttemptId: string
  mercuryRequestId: string
  mercuryRecipientId: string
  mercurySendStatus: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET mercury_request_id = $3,
            mercury_recipient_id = $4,
            mercury_send_status = $5,
            mercury_send_terminal_at = CASE
              WHEN $5 IN ('rejected', 'cancelled')
                THEN COALESCE(mercury_send_terminal_at, NOW())
              ELSE mercury_send_terminal_at
            END,
            mercury_send_failure_reason = CASE
              WHEN $5 IN ('rejected', 'cancelled') THEN $6
              ELSE NULL
            END,
            updated_at = NOW()
      WHERE id = $1
        AND mercury_execution_attempt_id = $2
        AND mercury_send_status = 'executing'
        AND mercury_transaction_id IS NULL
        AND (mercury_request_id IS NULL OR mercury_request_id = $3)
      RETURNING id`,
    [
      input.payoutRequestId,
      input.executionAttemptId,
      input.mercuryRequestId,
      input.mercuryRecipientId,
      input.mercurySendStatus,
      `Mercury status: ${input.mercurySendStatus}`,
    ],
  )
  return rows.length > 0
}

export async function markMercuryExecutionUncertain(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET mercury_send_failure_reason = $3,
            updated_at = NOW()
      WHERE id = $1
        AND mercury_execution_attempt_id = $2
        AND mercury_send_status IN ('executing', 'pendingApproval', 'approved')
        AND mercury_send_terminal_at IS NULL
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.reason.slice(0, 2000)],
  )
  return rows.length > 0
}

export async function insertPayoutProposal(input: {
  payoutRequestId: string
  requiredApprovals?: number
  expiresAt?: Date | null
}): Promise<{ id: number }> {

  const { rows } = await pool().query(
    `INSERT INTO discord_payout_proposals
       (payout_request_id, required_approvals, expires_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (payout_request_id) DO UPDATE
       SET required_approvals = EXCLUDED.required_approvals
     RETURNING id`,
    [input.payoutRequestId, input.requiredApprovals ?? 2, input.expiresAt ?? null],
  )
  return { id: Number(rows[0].id) }
}

export async function setPayoutProposalDiscordMessage(
  id: number,
  channelId: string,
  messageId: string,
): Promise<void> {
  await pool().query(
    `UPDATE discord_payout_proposals
       SET discord_channel_id = $1, discord_message_id = $2
     WHERE id = $3`,
    [channelId, messageId, id],
  )
}

export async function recordPayoutProposalApproval(input: {
  proposalId: number
  adminDiscordId: string
}): Promise<{ approvals: number; firstTime: boolean }> {

  const { rows } = await pool().query(
    `UPDATE discord_payout_proposals
       SET approvers = COALESCE(approvers, '[]'::jsonb) || to_jsonb($1::text)
     WHERE id = $2
       AND status = 'pending'
       AND NOT (COALESCE(approvers, '[]'::jsonb) @> to_jsonb($1::text))
     RETURNING jsonb_array_length(COALESCE(approvers, '[]'::jsonb)) AS approvals`,
    [input.adminDiscordId, input.proposalId],
  )
  if (rows.length === 0) {
    const { rows: cur } = await pool().query(
      `SELECT jsonb_array_length(COALESCE(approvers, '[]'::jsonb)) AS approvals
       FROM discord_payout_proposals WHERE id = $1`,
      [input.proposalId],
    )
    return { approvals: Number(cur[0]?.approvals) || 0, firstTime: false }
  }
  return { approvals: Number(rows[0].approvals), firstTime: true }
}

export async function recordPayoutProposalRejection(input: {
  proposalId: number
  adminDiscordId: string
}): Promise<{ firstTime: boolean }> {
  const { rows } = await pool().query(
    `UPDATE discord_payout_proposals
       SET rejectors = COALESCE(rejectors, '[]'::jsonb) || to_jsonb($1::text)
     WHERE id = $2
       AND status = 'pending'
       AND NOT (COALESCE(rejectors, '[]'::jsonb) @> to_jsonb($1::text))
     RETURNING id`,
    [input.adminDiscordId, input.proposalId],
  )
  return { firstTime: rows.length > 0 }
}

export async function setPayoutProposalStatus(
  id: number,
  status: string,
  extra?: { decidedAt?: boolean; sentAt?: boolean; failureReason?: string | null },
): Promise<void> {
  const sets: string[] = ['status = $1']
  const params: unknown[] = [status]
  if (extra?.decidedAt) sets.push('decided_at = NOW()')
  if (extra?.sentAt) sets.push('sent_at = NOW()')
  if (extra?.failureReason !== undefined) {
    sets.push(`failure_reason = $${params.length + 1}`)
    params.push(extra.failureReason)
  }
  params.push(id)
  await pool().query(
    `UPDATE discord_payout_proposals SET ${sets.join(', ')} WHERE id = $${params.length}`,
    params,
  )
}

export interface PayoutRecipientRow {
  id: number
  user_id: string
  payment_method: string
  routing_number: string
  account_number_last4: string
  mercury_recipient_id: string
  mercury_recipient_status: string | null
  recipient_name: string | null
  recipient_email: string | null
}

export async function getCachedPayoutRecipient(input: {
  userId: string
  paymentMethod: string
  routingNumber: string
  accountNumberLast4: string
}): Promise<PayoutRecipientRow | null> {
  const { rows } = await pool().query(
    `SELECT id, user_id, payment_method, routing_number, account_number_last4,
            mercury_recipient_id, mercury_recipient_status, recipient_name, recipient_email
     FROM payout_recipients
     WHERE user_id = $1 AND payment_method = $2
       AND routing_number = $3 AND account_number_last4 = $4`,
    [input.userId, input.paymentMethod, input.routingNumber, input.accountNumberLast4],
  )
  return rows[0] ? (rows[0] as PayoutRecipientRow) : null
}

export async function cachePayoutRecipient(input: {
  userId: string
  paymentMethod: string
  routingNumber: string
  accountNumberLast4: string
  mercuryRecipientId: string
  mercuryRecipientStatus: string | null
  recipientName: string | null
  recipientEmail: string | null
}): Promise<void> {
  await pool().query(
    `INSERT INTO payout_recipients
       (user_id, payment_method, routing_number, account_number_last4,
        mercury_recipient_id, mercury_recipient_status, recipient_name, recipient_email,
        last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (user_id, payment_method, routing_number, account_number_last4)
     DO UPDATE SET
       mercury_recipient_id = EXCLUDED.mercury_recipient_id,
       mercury_recipient_status = EXCLUDED.mercury_recipient_status,
       last_used_at = NOW()`,
    [
      input.userId,
      input.paymentMethod,
      input.routingNumber,
      input.accountNumberLast4,
      input.mercuryRecipientId,
      input.mercuryRecipientStatus,
      input.recipientName,
      input.recipientEmail,
    ],
  )
}

export async function insertMercuryAudit(input: {
  payoutRequestId: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
  endpoint: string
  requestBody: any
  responseStatus: number | null
  responseBody: any
  mercuryRequestId?: string | null
  mercuryRecipientId?: string | null
  initiatedVia: string
}): Promise<void> {
  try {
    const affiliate = input.moneyRecordKind === 'affiliate_payout'
    await pool().query(
      affiliate
        ? `INSERT INTO affiliate_mercury_send_audit
             (affiliate_payout_id, endpoint, request_body, response_status,
              response_body, mercury_request_id, mercury_recipient_id,
              initiated_by, initiated_via)
           VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7, 'bot', $8)`
        : `INSERT INTO mercury_send_audit
             (payout_request_id, endpoint, request_body, response_status,
              response_body, mercury_request_id, mercury_recipient_id,
              initiated_by, initiated_via)
           VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7, 'bot', $8)`,
      [
        input.payoutRequestId,
        input.endpoint,
        JSON.stringify(redactProviderAuditPayload(input.requestBody)),
        input.responseStatus,
        JSON.stringify(redactProviderAuditPayload(input.responseBody)),
        input.mercuryRequestId ?? null,
        input.mercuryRecipientId ?? null,
        input.initiatedVia,
      ],
    )
  } catch (err: any) {
    console.error('[bot/db] insertMercuryAudit failed', {
      errorType: err?.name ?? 'Error',
      code: typeof err?.code === 'string' ? err.code : null,
    })
    throw err
  }
}

export async function insertWiseAudit(input: {
  payoutRequestId: string
  moneyRecordKind?: 'payout_request' | 'affiliate_payout'
  endpoint: string
  requestBody: any
  responseStatus: number | null
  responseBody: any
  wiseTransferId?: string | null
  wiseRecipientId?: string | null
  wiseQuoteId?: string | null
  scaChallenged?: boolean
  initiatedVia: string
}): Promise<void> {
  try {
    const affiliate = input.moneyRecordKind === 'affiliate_payout'
    await pool().query(
      affiliate
        ? `INSERT INTO affiliate_wise_send_audit
             (affiliate_payout_id, endpoint, request_body, response_status,
              response_body, wise_transfer_id, wise_recipient_id, wise_quote_id,
              sca_challenged, initiated_by, initiated_via)
           VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7, $8, $9, 'bot', $10)`
        : `INSERT INTO wise_send_audit
             (payout_request_id, endpoint, request_body, response_status,
              response_body, wise_transfer_id, wise_recipient_id, wise_quote_id,
              sca_challenged, initiated_by, initiated_via)
           VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7, $8, $9, 'bot', $10)`,
      [
        input.payoutRequestId,
        input.endpoint,
        JSON.stringify(redactProviderAuditPayload(input.requestBody ?? null)),
        input.responseStatus,
        JSON.stringify(redactProviderAuditPayload(input.responseBody)),
        input.wiseTransferId ?? null,
        input.wiseRecipientId ?? null,
        input.wiseQuoteId ?? null,
        input.scaChallenged ?? false,
        input.initiatedVia,
      ],
    )
  } catch (err: any) {
    console.error('[bot/db] insertWiseAudit failed', {
      errorType: err?.name ?? 'Error',
      code: typeof err?.code === 'string' ? err.code : null,
    })
    throw err
  }
}

export interface WiseRecipientCacheRow {
  id: number
  user_id: string
  wise_recipient_id: string
  wise_currency: string | null
  recipient_email: string | null
  recipient_name: string | null
}

function wiseCacheKeys(email: string, currency: string): { routingKey: string; emailKey: string } {
  return {
    routingKey: `wise:${currency.toUpperCase()}`.slice(0, 16),
    emailKey: String(email).toLowerCase().slice(0, 8),
  }
}

export async function getCachedWiseRecipient(input: {
  userId: string
  email: string
  currency: string
}): Promise<WiseRecipientCacheRow | null> {
  const { routingKey, emailKey } = wiseCacheKeys(input.email, input.currency)
  const { rows } = await pool().query(
    `SELECT id, user_id, wise_recipient_id, wise_currency,
            recipient_name, recipient_email
     FROM payout_recipients
     WHERE user_id = $1 AND payment_method = 'wise'
       AND routing_number = $2
       AND account_number_last4 = $3
       AND wise_recipient_id IS NOT NULL`,
    [input.userId, routingKey, emailKey],
  )
  return rows[0] ? (rows[0] as WiseRecipientCacheRow) : null
}

export async function cacheWiseRecipient(input: {
  userId: string
  email: string
  currency: string
  wiseRecipientId: string
  recipientName: string | null
  wiseProfileId: string | null
}): Promise<void> {
  const { routingKey, emailKey } = wiseCacheKeys(input.email, input.currency)
  await pool().query(
    `INSERT INTO payout_recipients
       (user_id, payment_method, routing_number, account_number_last4,
        mercury_recipient_id, mercury_recipient_status,
        wise_recipient_id, wise_currency, wise_profile_id,
        recipient_name, recipient_email, last_used_at)
     VALUES ($1, 'wise', $2, $3, NULL, NULL, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (user_id, payment_method, routing_number, account_number_last4)
     DO UPDATE SET
       wise_recipient_id = EXCLUDED.wise_recipient_id,
       wise_currency = EXCLUDED.wise_currency,
       wise_profile_id = EXCLUDED.wise_profile_id,
       last_used_at = NOW()`,
    [
      input.userId,
      routingKey,
      emailKey,
      input.wiseRecipientId,
      input.currency.toUpperCase(),
      input.wiseProfileId,
      input.recipientName,
      input.email.toLowerCase(),
    ],
  )
}

export interface PollableWisePayout {
  payout_request_id: string
  wise_transfer_id: string
  wise_execution_attempt_id: string | null
  wise_recipient_id: string | null
  amount: number
}

export async function getWisePayoutsToPoll(limit = 25): Promise<PollableWisePayout[]> {
  const { rows } = await pool().query(
    `WITH candidates AS (
       SELECT pr.id
         FROM payout_requests pr
        WHERE pr.wise_transfer_id IS NOT NULL

          AND COALESCE(pr.wise_send_status, '') NOT IN
            ('outgoing_payment_sent', 'cancelled', 'funds_refunded',
             'charged_back')

          AND (
            pr.wise_send_terminal_at IS NULL
            OR pr.wise_send_status IN ('bounced_back', 'failed')
          )
        ORDER BY pr.wise_last_polled_at ASC NULLS FIRST,
                 pr.wise_send_proposed_at ASC NULLS FIRST,
                 pr.id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE payout_requests pr
          SET wise_last_polled_at = NOW(),
              wise_send_terminal_at = CASE
                WHEN pr.wise_send_status IN ('bounced_back', 'failed') THEN NULL
                ELSE pr.wise_send_terminal_at
              END
         FROM candidates c
        WHERE pr.id = c.id
        RETURNING pr.*
     )
     SELECT
       pr.id AS payout_request_id,
       pr.wise_transfer_id,
       pr.wise_execution_attempt_id,
       pr.wise_recipient_id,
       pr.amount
     FROM claimed pr
     ORDER BY pr.wise_last_polled_at ASC, pr.id ASC`,
    [limit],
  )
  return rows.map(r => ({
    payout_request_id: String(r.payout_request_id),
    wise_transfer_id: String(r.wise_transfer_id),
    wise_execution_attempt_id: r.wise_execution_attempt_id ? String(r.wise_execution_attempt_id) : null,
    wise_recipient_id: r.wise_recipient_id ? String(r.wise_recipient_id) : null,
    amount: Number(r.amount) || 0,
  }))
}

export interface WisePayoutRow {
  id: string
  user_id: string
  amount: number
  payment_method: string | null
  payment_details: any
  status: string
  wise_transfer_id: string | null
  wise_quote_id: string | null
  wise_recipient_id: string | null
  wise_execution_attempt_id: string | null
  wise_send_status: string | null
  command_id: number
  command_status: string
  command_gross_amount_cents: number
  command_net_amount_cents: number
  command_trader_share_bps: number
  command_payment_method: string
  command_destination_fingerprint_sha256: string
  command_approval_evidence_sha256: string
  command_payment_terms_sha256: string
  snapshot_payment_terms: unknown
  evidence_payment_terms: unknown
  ai_eval_evidence: unknown
  user_email: string | null
  user_email_verified: boolean
  user_name: string | null

  kyc_status: string | null
  kyc_provider: string | null

  account_created_at: Date | string | null

  account_size: number | null

  account_style: string | null
  account_raw_created_at: Date | string | null
  legacy_migration_bonus: boolean | null
}

export async function getWisePayoutById(
  payoutRequestId: string,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
): Promise<WisePayoutRow | null> {
  const { rows } = await pool().query(
    `SELECT pr.id, pr.user_id, pr.amount, pr.payment_method, pr.payment_details, pr.status,
            pr.wise_transfer_id, pr.wise_quote_id, pr.wise_recipient_id,
            pr.wise_execution_attempt_id, pr.wise_send_status,
            command.id AS command_id,
            command.status AS command_status,
            command.gross_amount_cents AS command_gross_amount_cents,
            command.net_amount_cents AS command_net_amount_cents,
            command.trader_share_bps AS command_trader_share_bps,
            command.payment_method AS command_payment_method,
            command.destination_fingerprint_sha256 AS command_destination_fingerprint_sha256,
            command.approval_evidence_sha256 AS command_approval_evidence_sha256,
            command.payment_terms_sha256 AS command_payment_terms_sha256,
            pr.trade_data_snapshot -> 'payoutPaymentTerms' AS snapshot_payment_terms,
            pr.ai_eval_evidence -> 'payment_terms' AS evidence_payment_terms,
            pr.ai_eval_evidence,
            u.email AS user_email,
            u.email_verified AS user_email_verified,
            u.name AS user_name,
            u.kyc_status AS kyc_status, u.kyc_provider AS kyc_provider,
            COALESCE(a.split_basis_at, a.created_at) AS account_created_at,
            a.account_size AS account_size,
            a.account_style AS account_style,
            a.created_at AS account_raw_created_at,
            (a.powerups -> 'profit_bonus' ->> 'orderRef' = 'legacy-migration-bonus') AS legacy_migration_bonus
     FROM payout_requests pr
     JOIN payout_action_commands command
       ON command.payout_request_id = pr.id
      AND command.execution_attempt_id = $2
      AND command.action = 'dispatch_payment'
      AND command.payment_rail = 'wise'
      AND (
        command.status = 'pending'
        OR (pr.wise_transfer_id IS NOT NULL AND command.status = 'applied')
      )
      AND command.payment_terms_sha256 = $3
      AND command.approval_evidence_sha256 = $4
     JOIN users u ON u.id = pr.user_id
     LEFT JOIN accounts a ON a.id = pr.account_id
     WHERE pr.id = $1
       AND pr.wise_execution_attempt_id = $2
       AND pr.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256' = $3
       AND pr.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256' = $3`,
    [
      payoutRequestId,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
    ],
  )
  return rows[0] ? (rows[0] as WisePayoutRow) : null
}

export async function claimApprovedWisePayoutExecution(
  payoutRequestId: string,
  executionAttemptId: string,
  paymentTermsSha256: string,
  approvalEvidenceSha256: string,
): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests AS payout
        SET wise_send_status = CASE
              WHEN payout.wise_transfer_id IS NULL THEN 'executing'
              ELSE payout.wise_send_status
            END,
            wise_send_failure_reason = NULL,
            updated_at = NOW()
      WHERE payout.id = $1
        AND payout.status = 'approved'
        AND payout.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
        AND payout.payment_method = 'wise'
        AND payout.mercury_recipient_id IS NULL
        AND payout.mercury_transaction_id IS NULL
        AND payout.mercury_status IS NULL
        AND payout.mercury_request_id IS NULL
        AND payout.mercury_execution_attempt_id IS NULL
        AND payout.mercury_send_status IS NULL
        AND payout.mercury_send_proposed_at IS NULL
        AND payout.mercury_last_polled_at IS NULL
        AND payout.mercury_send_terminal_at IS NULL
        AND payout.mercury_send_failure_reason IS NULL
        AND EXISTS (
          SELECT 1
            FROM users owner_user
           WHERE owner_user.id = payout.user_id
             AND owner_user.email_verified IS TRUE
             AND LOWER(BTRIM(COALESCE(owner_user.email, ''))) <> ''
             AND LOWER(BTRIM(COALESCE(owner_user.email, ''))) =
                 LOWER(BTRIM(COALESCE(payout.payment_details::jsonb ->> 'email', '')))
        )
        AND payout.wise_execution_attempt_id = $2
        AND payout.wise_send_terminal_at IS NULL
        AND payout.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256' = $3
        AND payout.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256' = $3
        AND EXISTS (
          SELECT 1
            FROM payout_action_commands command
           WHERE command.payout_request_id = payout.id
             AND command.execution_attempt_id = $2
             AND command.action = 'dispatch_payment'
             AND command.payment_rail = 'wise'
             AND (
               command.status = 'pending'
               OR (
                 payout.wise_transfer_id IS NOT NULL
                 AND command.status = 'applied'
               )
             )
             AND command.payment_terms_sha256 = $3
             AND command.approval_evidence_sha256 = $4
        )
        AND (
          (
            payout.wise_transfer_id IS NULL
            AND (
              payout.wise_send_status = 'proposing_v2'
              OR (
                payout.wise_send_status = 'executing'
                AND COALESCE(payout.updated_at, payout.wise_send_proposed_at, payout.created_at)
                    <= NOW() - ($5::int * INTERVAL '1 second')
              )
            )
          )
          OR (
            payout.wise_transfer_id IS NOT NULL
            AND payout.wise_send_status IN (
              'incoming_payment_waiting',
              'incoming_payment_initiated',
              'processing',
              'funds_converted',
              'bounced_back',
              'unknown'
            )
            AND COALESCE(payout.updated_at, payout.wise_send_proposed_at, payout.created_at)
                <= NOW() - ($5::int * INTERVAL '1 second')
          )
        )
      RETURNING payout.id`,
    [
      payoutRequestId,
      executionAttemptId,
      paymentTermsSha256,
      approvalEvidenceSha256,
      PAYOUT_EXECUTION_STALE_AFTER_SECONDS,
    ],
  )
  return rows.length > 0
}

export interface RecoverableWisePayoutExecution {
  payout_request_id: string
  execution_attempt_id: string
  payment_terms_sha256: string
  approval_evidence_sha256: string
}

export async function getRecoverableWisePayoutExecutions(
  limit = 20,
): Promise<RecoverableWisePayoutExecution[]> {
  const { rows } = await pool().query(
    `SELECT pr.id AS payout_request_id,
            pr.wise_execution_attempt_id AS execution_attempt_id,
            command.payment_terms_sha256,
            command.approval_evidence_sha256
       FROM payout_requests pr
       JOIN payout_action_commands command
         ON command.payout_request_id = pr.id
        AND command.execution_attempt_id = pr.wise_execution_attempt_id
        AND command.action = 'dispatch_payment'
        AND command.payment_rail = 'wise'
        AND (
          command.status = 'pending'
          OR (pr.wise_transfer_id IS NOT NULL AND command.status = 'applied')
        )
        AND command.payment_terms_sha256 =
            pr.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256'
        AND command.payment_terms_sha256 =
            pr.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256'
      WHERE pr.status = 'approved'
        AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
        AND pr.payment_method = 'wise'
        AND pr.mercury_recipient_id IS NULL
        AND pr.mercury_transaction_id IS NULL
        AND pr.mercury_status IS NULL
        AND pr.mercury_request_id IS NULL
        AND pr.mercury_execution_attempt_id IS NULL
        AND pr.mercury_send_status IS NULL
        AND pr.mercury_send_proposed_at IS NULL
        AND pr.mercury_last_polled_at IS NULL
        AND pr.mercury_send_terminal_at IS NULL
        AND pr.mercury_send_failure_reason IS NULL
        AND EXISTS (
          SELECT 1
            FROM users owner_user
           WHERE owner_user.id = pr.user_id
             AND owner_user.email_verified IS TRUE
             AND LOWER(BTRIM(COALESCE(owner_user.email, ''))) <> ''
             AND LOWER(BTRIM(COALESCE(owner_user.email, ''))) =
                 LOWER(BTRIM(COALESCE(pr.payment_details::jsonb ->> 'email', '')))
        )
        AND pr.wise_execution_attempt_id IS NOT NULL
        AND pr.wise_send_terminal_at IS NULL
        AND (
          (pr.wise_send_status = 'executing' AND pr.wise_transfer_id IS NULL)
          OR (
            pr.wise_transfer_id IS NOT NULL
            AND pr.wise_send_status IN (
              'incoming_payment_waiting',
              'incoming_payment_initiated',
              'processing',
              'funds_converted',
              'bounced_back',
              'unknown'
            )
          )
        )
        AND COALESCE(pr.updated_at, pr.wise_send_proposed_at, pr.created_at)
            <= NOW() - ($2::int * INTERVAL '1 second')
      ORDER BY COALESCE(pr.updated_at, pr.wise_send_proposed_at, pr.created_at) ASC,
               pr.id ASC
      LIMIT $1`,
    [limit, PAYOUT_EXECUTION_STALE_AFTER_SECONDS],
  )
  return rows.map(row => ({
    payout_request_id: String(row.payout_request_id),
    execution_attempt_id: String(row.execution_attempt_id),
    payment_terms_sha256: String(row.payment_terms_sha256),
    approval_evidence_sha256: String(row.approval_evidence_sha256),
  }))
}

export async function markWisePreExecutionFailed(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_send_status = 'failed',
            wise_send_terminal_at = NOW(),
            wise_send_failure_reason = $3,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_send_status = 'proposing_v2'
        AND wise_transfer_id IS NULL
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.reason.slice(0, 2000)],
  )
  return rows.length > 0
}

export async function persistWiseQuoteForExecution(input: {
  payoutRequestId: string
  executionAttemptId: string
  wiseQuoteId: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_quote_id = $3,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_send_status = 'executing'
        AND wise_transfer_id IS NULL
        AND (wise_quote_id IS NULL OR wise_quote_id = $3)
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.wiseQuoteId],
  )
  return rows.length > 0
}

export async function persistWiseRecipientForExecution(input: {
  payoutRequestId: string
  executionAttemptId: string
  wiseRecipientId: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_recipient_id = $3,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_send_status = 'executing'
        AND wise_transfer_id IS NULL
        AND (wise_recipient_id IS NULL OR wise_recipient_id = $3)
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.wiseRecipientId],
  )
  return rows.length > 0
}

export async function persistWiseTransferAcceptance(input: {
  payoutRequestId: string
  executionAttemptId: string
  wiseTransferId: string
  wiseQuoteId: string
  wiseRecipientId: string
  wiseSendStatus: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_transfer_id = $3,
            wise_quote_id = $4,
            wise_recipient_id = $5,
            wise_send_status = $6,
            wise_send_failure_reason = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_send_status = 'executing'
        AND (wise_transfer_id IS NULL OR wise_transfer_id = $3)
      RETURNING id`,
    [
      input.payoutRequestId,
      input.executionAttemptId,
      input.wiseTransferId,
      input.wiseQuoteId,
      input.wiseRecipientId,
      input.wiseSendStatus,
    ],
  )
  return rows.length > 0
}

export async function persistWiseFundedStatus(input: {
  payoutRequestId: string
  executionAttemptId: string
  wiseTransferId: string
  wiseSendStatus: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_send_status = $4,
            wise_send_failure_reason = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_transfer_id = $3
        AND wise_send_status IN ('incoming_payment_waiting', 'processing')
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.wiseTransferId, input.wiseSendStatus],
  )
  return rows.length > 0
}

export async function markWiseExecutionUncertain(input: {
  payoutRequestId: string
  executionAttemptId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await pool().query(
    `UPDATE payout_requests
        SET wise_send_failure_reason = $3,
            updated_at = NOW()
      WHERE id = $1
        AND wise_execution_attempt_id = $2
        AND wise_send_status IN ('executing', 'incoming_payment_waiting', 'processing', 'funds_converted')
        AND wise_send_terminal_at IS NULL
      RETURNING id`,
    [input.payoutRequestId, input.executionAttemptId, input.reason.slice(0, 2000)],
  )
  return rows.length > 0
}

function hasProviderAuditContent(value: any): boolean {
  if (value == null) return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

export function redactProviderAuditPayload(body: any): any {
  if (body == null) return null
  if (Array.isArray(body)) {
    return body
      .map(redactProviderAuditPayload)
      .filter(hasProviderAuditContent)
  }
  if (typeof body !== 'object') return null

  const allowedTokenFields = new Set([
    'status', 'state', 'phase', 'code', 'errorcode', 'type',
    'currency', 'sourcecurrency', 'targetcurrency', 'paymentmethod',
  ])
  const allowedNumericFields = new Set([
    'amount', 'sourceamount', 'targetamount', 'fee', 'rate',
  ])
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (allowedTokenFields.has(normalizedKey)) {
      if (typeof value === 'string' && /^[a-z0-9_.:-]{1,64}$/i.test(value)) {
        out[key] = value
      } else if (typeof value === 'boolean') {
        out[key] = value
      } else if (value && typeof value === 'object') {
        const nested = redactProviderAuditPayload(value)
        if (hasProviderAuditContent(nested)) out[key] = nested
      }
    } else if (allowedNumericFields.has(normalizedKey)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
      else if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) out[key] = value
    } else if (value && typeof value === 'object') {
      const nested = redactProviderAuditPayload(value)
      if (hasProviderAuditContent(nested)) out[key] = nested
    }
  }
  return out
}

export function providerDiagnosticCode(body: any): string | null {
  if (!body || typeof body !== 'object') return null
  for (const key of ['code', 'errorCode', 'error_code', 'status']) {
    const value = body[key]
    if (typeof value === 'string' && /^[a-z0-9_.:-]{1,64}$/i.test(value)) {
      return value
    }
  }
  return null
}

export interface TicketState {
  channelId: string
  discordUserId: string | null
  category: string | null
  turnCount: number
  claudeLocked: boolean
  escalatedAt: Date | null
  pendingAction: string | null
  pendingPayload: any
}

export async function getOrCreateTicketState(
  channelId: string,
  discordUserId: string,
): Promise<TicketState> {
  const upsert = await pool().query(
    `INSERT INTO discord_ticket_responses (channel_id, discord_user_id)
     VALUES ($1, $2)
     ON CONFLICT (channel_id) DO UPDATE
       SET discord_user_id = COALESCE(discord_ticket_responses.discord_user_id, EXCLUDED.discord_user_id)
     RETURNING channel_id, discord_user_id, category,
               COALESCE(turn_count, 0) AS turn_count,
               COALESCE(claude_locked, FALSE) AS claude_locked,
               escalated_at, pending_action, pending_payload`,
    [channelId, discordUserId],
  )
  const r = upsert.rows[0]
  return {
    channelId: String(r.channel_id),
    discordUserId: r.discord_user_id ? String(r.discord_user_id) : null,
    category: r.category ? String(r.category) : null,
    turnCount: Number(r.turn_count) || 0,
    claudeLocked: Boolean(r.claude_locked),
    escalatedAt: r.escalated_at ?? null,
    pendingAction: r.pending_action ? String(r.pending_action) : null,
    pendingPayload: r.pending_payload ?? null,
  }
}

export async function recordTicketTurn(input: {
  channelId: string
  category: string | null
}): Promise<void> {
  await pool().query(
    `UPDATE discord_ticket_responses
       SET turn_count = COALESCE(turn_count, 0) + 1,
           claude_responded_at = NOW(),
           category = COALESCE($2, category)
     WHERE channel_id = $1`,
    [input.channelId, input.category],
  )
}

export async function lockTicket(channelId: string, opts?: { escalate?: boolean }): Promise<void> {
  const sets: string[] = ['claude_locked = TRUE']
  if (opts?.escalate) sets.push('escalated_at = NOW()')
  await pool().query(
    `UPDATE discord_ticket_responses
       SET ${sets.join(', ')}
     WHERE channel_id = $1`,
    [channelId],
  )
}

export interface PollablePayout {
  payout_request_id: string
  mercury_request_id: string
  mercury_execution_attempt_id: string | null
  mercury_recipient_id: string | null

  amount: number
  payment_method: string
  payment_details: unknown
  command_gross_amount_cents: number | null
  command_net_amount_cents: number | null
  command_trader_share_bps: number | null
  command_payment_method: string | null
  command_destination_fingerprint_sha256: string | null
  command_payment_terms_sha256: string | null
  command_approval_evidence_sha256: string | null
  snapshot_payment_terms: unknown
  evidence_payment_terms: unknown
  ai_eval_evidence: unknown

  account_created_at: Date | string | null

  account_size: number | null

  account_style: string | null
  account_raw_created_at: Date | string | null
  legacy_migration_bonus: boolean | null
}

export async function getPayoutsToPoll(limit = 25): Promise<PollablePayout[]> {
  const { rows } = await pool().query(
    `WITH candidates AS (
       SELECT pr.id
         FROM payout_requests pr
        WHERE pr.mercury_request_id IS NOT NULL

          AND LOWER(BTRIM(COALESCE(pr.payment_method, ''))) IN (
            'ach', 'wire', 'international_wire'
          )

          AND pr.mercury_send_status IN ('pendingApproval', 'approved', 'proposing', 'proposing_v2', 'executing')
          AND pr.mercury_send_terminal_at IS NULL
        ORDER BY pr.mercury_last_polled_at ASC NULLS FIRST,
                 pr.mercury_send_proposed_at ASC NULLS FIRST,
                 pr.id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE payout_requests pr
          SET mercury_last_polled_at = NOW()
         FROM candidates c
        WHERE pr.id = c.id
        RETURNING pr.*
     )
     SELECT
       pr.id AS payout_request_id,
       pr.mercury_request_id,
       pr.mercury_execution_attempt_id,
       pr.mercury_recipient_id,
       pr.amount,
       pr.payment_method,
       pr.payment_details,
       command.gross_amount_cents AS command_gross_amount_cents,
       command.net_amount_cents AS command_net_amount_cents,
       command.trader_share_bps AS command_trader_share_bps,
       command.payment_method AS command_payment_method,
       command.destination_fingerprint_sha256
         AS command_destination_fingerprint_sha256,
       command.payment_terms_sha256 AS command_payment_terms_sha256,
       command.approval_evidence_sha256 AS command_approval_evidence_sha256,
       pr.trade_data_snapshot -> 'payoutPaymentTerms'
         AS snapshot_payment_terms,
       pr.ai_eval_evidence -> 'payment_terms'
         AS evidence_payment_terms,
       pr.ai_eval_evidence,
       COALESCE(a.split_basis_at, a.created_at) AS account_created_at,
       a.account_size AS account_size,
       a.account_style AS account_style,
       a.created_at AS account_raw_created_at,
       (a.powerups -> 'profit_bonus' ->> 'orderRef' = 'legacy-migration-bonus') AS legacy_migration_bonus
     FROM claimed pr
     LEFT JOIN payout_action_commands command
       ON command.payout_request_id = pr.id
      AND command.execution_attempt_id = pr.mercury_execution_attempt_id
      AND command.action = 'dispatch_payment'
      AND command.payment_rail = 'mercury'
      AND command.status IN ('pending', 'applied')
      AND command.payment_terms_sha256 =
          pr.trade_data_snapshot -> 'payoutPaymentTerms' ->> 'termsSha256'
      AND command.payment_terms_sha256 =
          pr.ai_eval_evidence -> 'payment_terms' ->> 'termsSha256'
     LEFT JOIN accounts a ON a.id = pr.account_id
     ORDER BY pr.mercury_last_polled_at ASC, pr.id ASC`,
    [limit],
  )
  return rows.map(r => ({
    payout_request_id: String(r.payout_request_id),
    mercury_request_id: String(r.mercury_request_id),
    mercury_execution_attempt_id: r.mercury_execution_attempt_id ? String(r.mercury_execution_attempt_id) : null,
    mercury_recipient_id: r.mercury_recipient_id ? String(r.mercury_recipient_id) : null,
    amount: Number(r.amount) || 0,
    payment_method: String(r.payment_method || 'ach'),
    payment_details: r.payment_details,
    command_gross_amount_cents: r.command_gross_amount_cents == null
      ? null
      : Number(r.command_gross_amount_cents),
    command_net_amount_cents: r.command_net_amount_cents == null
      ? null
      : Number(r.command_net_amount_cents),
    command_trader_share_bps: r.command_trader_share_bps == null
      ? null
      : Number(r.command_trader_share_bps),
    command_payment_method: r.command_payment_method == null
      ? null
      : String(r.command_payment_method),
    command_destination_fingerprint_sha256:
      r.command_destination_fingerprint_sha256 == null
        ? null
        : String(r.command_destination_fingerprint_sha256),
    command_payment_terms_sha256: r.command_payment_terms_sha256 == null
      ? null
      : String(r.command_payment_terms_sha256),
    command_approval_evidence_sha256:
      r.command_approval_evidence_sha256 == null
        ? null
        : String(r.command_approval_evidence_sha256),
    snapshot_payment_terms: r.snapshot_payment_terms,
    evidence_payment_terms: r.evidence_payment_terms,
    ai_eval_evidence: r.ai_eval_evidence,
    account_created_at: r.account_created_at ?? null,
    account_size: r.account_size == null ? null : Number(r.account_size),
    account_style: r.account_style ?? null,
    account_raw_created_at: r.account_raw_created_at ?? null,
    legacy_migration_bonus: r.legacy_migration_bonus === true || r.legacy_migration_bonus === 't',
  }))
}

export async function getPayoutRequestById(payoutRequestId: string): Promise<{
  id: string
  user_id: string
  amount: number
  payment_method: string | null
  payment_details: any
  status: string
  mercury_request_id: string | null
  mercury_send_status: string | null
  user_email: string | null
  user_name: string | null
} | null> {
  const { rows } = await pool().query(
    `SELECT pr.id, pr.user_id, pr.amount, pr.payment_method, pr.payment_details, pr.status,
            pr.mercury_request_id, pr.mercury_send_status,
            u.email AS user_email, u.name AS user_name
     FROM payout_requests pr
     JOIN users u ON u.id = pr.user_id
     WHERE pr.id = $1`,
    [payoutRequestId],
  )
  return rows[0] ? (rows[0] as any) : null
}

export async function ping(): Promise<boolean> {
  try {
    await pool().query('SELECT 1')
    return true
  } catch {
    return false
  }
}

export async function shutdown(): Promise<void> {
  if (_pool) {
    await _pool.end()
    _pool = null
  }
}

export type { PoolClient }
