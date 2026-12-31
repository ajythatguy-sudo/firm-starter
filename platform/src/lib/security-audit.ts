import { sql } from '@vercel/postgres'

export type Severity = 'info' | 'warn' | 'critical'

export interface SecurityFinding {
  category: 'customer' | 'api' | 'data_integrity' | 'ai_pipeline' | 'leaks'
  severity: Severity
  id: string
  title: string
  detail: string
  count?: number
  samples?: Array<Record<string, unknown>>
}

export interface SecurityAuditReport {
  generatedAt: string
  rangeStart: string
  rangeEnd: string
  summary: { info: number; warn: number; critical: number; total: number }
  findings: SecurityFinding[]
  meta: { failed_checks: Array<{ check: string; error: string }> }
}

export async function runSecurityAudit(): Promise<SecurityAuditReport> {
  const rangeEnd = new Date()
  const rangeStart = new Date(rangeEnd.getTime() - 24 * 60 * 60 * 1000)
  const findings: SecurityFinding[] = []
  const failed: Array<{ check: string; error: string }> = []

  const checks: Array<[string, () => Promise<SecurityFinding[]>]> = [
    ['unverifiedAccounts',          () => checkUnverifiedAccounts()],
    ['awarenessFlagged',            () => checkAwarenessFlaggedActive()],
    ['stalePendingReviews',         () => checkStalePendingReviews()],
    ['kycRejectionsToday',          () => checkKycRejectionsLast24h(rangeStart)],
    ['webhookSignatureFailures',    () => checkWebhookSignatureFailures(rangeStart)],
    ['orphanFundedAccounts',        () => checkOrphanFundedAccounts()],
    ['duplicateFundedAccounts',     () => checkDuplicateFundedAccounts()],
    ['stuckProvisioningQueue',      () => checkStuckProvisioningQueue()],
    ['stuckAiEvals',                () => checkStuckAiEvals()],
    ['failedAiEvalsLast24h',        () => checkFailedAiEvalsLast24h(rangeStart)],
    ['staleRailExecutions',         () => checkStaleRailExecutionsWithoutVendorId()],
    ['stuckMercuryProposals',       () => checkStuckMercuryProposals()],
    ['costCapUtilization',          () => checkCostCapUtilization()],
    ['multiAccountFingerprints',    () => checkMultiAccountFingerprints()],
    ['volResetMissed',              () => checkVolResetMissedOnPaid()],
    ['wcEquityResetStuck',          () => checkWcEquityResetStuck()],
    ['denialNoticesUndelivered',    () => checkPayoutDenialNoticesUndelivered()],
    ['wcRiskResetNeedsReview',      () => checkWcRiskResetNeedsReview()],
    ['wcRiskResetV2Rollout',        () => checkWcRiskResetV2RolloutInventory()],
  ]

  for (const [name, fn] of checks) {
    try {
      findings.push(...await fn())
    } catch (err: any) {
      failed.push({ check: name, error: err?.message ?? 'unknown' })
    }
  }

  const sevRank: Record<Severity, number> = { critical: 0, warn: 1, info: 2 }
  findings.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || a.category.localeCompare(b.category))

  const summary = {
    info:     findings.filter(f => f.severity === 'info').length,
    warn:     findings.filter(f => f.severity === 'warn').length,
    critical: findings.filter(f => f.severity === 'critical').length,
    total:    findings.length,
  }

  return {
    generatedAt: rangeEnd.toISOString(),
    rangeStart:  rangeStart.toISOString(),
    rangeEnd:    rangeEnd.toISOString(),
    summary,
    findings,
    meta: { failed_checks: failed },
  }
}

async function checkUnverifiedAccounts(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT id, email, created_at
    FROM users
    WHERE COALESCE(email_verified, false) = false
      AND created_at < NOW() - INTERVAL '14 days'
    ORDER BY created_at ASC
    LIMIT 10
  `)
  const { rows: countRows } = await sql.query(`
    SELECT COUNT(*)::int AS n FROM users
    WHERE COALESCE(email_verified, false) = false
      AND created_at < NOW() - INTERVAL '14 days'
  `)
  const count = countRows[0]?.n ?? 0
  if (count === 0) return []
  return [{
    category: 'customer',
    severity: count > 50 ? 'warn' : 'info',
    id: 'unverified_accounts_14d',
    title: `${count} unverified account(s) older than 14 days`,
    detail: 'Email never confirmed. Consider sweeping these — typical bot/squat pattern.',
    count,
    samples: rows.map(r => ({ id: r.id, email: r.email, createdAt: r.created_at })),
  }]
}

async function checkAwarenessFlaggedActive(): Promise<SecurityFinding[]> {

  let rows: any[] = []
  try {
    const r = await sql.query(`
      SELECT id, email, name FROM users
      WHERE COALESCE(awareness_flag, false) = true
      LIMIT 20
    `)
    rows = r.rows
  } catch (err: any) {
    if (err?.code === '42703') return []
    throw err
  }
  if (rows.length === 0) return []
  return [{
    category: 'customer',
    severity: 'info',
    id: 'awareness_flagged_users',
    title: `${rows.length} user(s) currently carry awareness_flag = true`,
    detail: 'These accounts have first-offense leniency stripped per compliance section 3.3 / 7.4. Confirm the flag is still appropriate.',
    count: rows.length,
    samples: rows.slice(0, 10).map(r => ({ id: r.id, email: r.email, name: r.name })),
  }]
}

async function checkStalePendingReviews(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT id, user_id, amount, created_at, reviewed_at, admin_notes
    FROM payout_requests
    WHERE status = 'pending_review'
      AND COALESCE(reviewed_at, created_at) < NOW() - INTERVAL '48 hours'
    ORDER BY created_at ASC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'customer',
    severity: rows.length >= 5 ? 'warn' : 'info',
    id: 'stale_pending_review_payouts',
    title: `${rows.length} payout(s) parked in pending_review > 48h`,
    detail: 'Section 7.1: admin must complete the verification step within 7 days. Re-prioritize before they expire.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      amount: Number(r.amount),
      createdAt: r.created_at,
      reviewedAt: r.reviewed_at,
    })),
  }]
}

async function checkKycRejectionsLast24h(rangeStart: Date): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT COUNT(*)::int AS n
    FROM users
    WHERE kyc_status = 'rejected'
      AND COALESCE(kyc_updated_at, updated_at) >= $1
  `, [rangeStart.toISOString()])
  const n = rows[0]?.n ?? 0
  if (n === 0) return []
  return [{
    category: 'customer',
    severity: n >= 10 ? 'warn' : 'info',
    id: 'kyc_rejections_24h',
    title: `${n} KYC rejection(s) in the last 24h`,
    detail: 'Spike in KYC rejections can indicate fraud-ring testing or a doc-quality issue worth investigating.',
    count: n,
  }]
}

async function checkWebhookSignatureFailures(rangeStart: Date): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT id, source, status_after, created_at
    FROM webhook_logs
    WHERE created_at >= $1
      AND (status_after ILIKE '%signature%' OR status_after ILIKE '%sig_mismatch%' OR status_after ILIKE '%unauthorized%')
    ORDER BY created_at DESC
    LIMIT 10
  `, [rangeStart.toISOString()])
  if (rows.length === 0) return []
  return [{
    category: 'api',
    severity: 'critical',
    id: 'webhook_signature_failures_24h',
    title: `${rows.length} webhook signature failure(s) in the last 24h`,
    detail: 'Webhook arrived with bad/missing signature — could indicate spoofed payloads or a misconfigured vendor. Investigate immediately.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      source: r.source,
      status: r.status_after,
      at: r.created_at,
    })),
  }]
}

async function checkOrphanFundedAccounts(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT id, user_id, account_type, status, created_at
    FROM accounts
    WHERE account_type = 'funded'
      AND (volumetrica_account_id IS NULL OR volumetrica_account_id = '')
      AND status NOT IN ('cancelled', 'failed', 'provisioning_failed', 'disabled')
    ORDER BY created_at DESC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'data_integrity',
    severity: 'critical',
    id: 'orphan_funded_accounts',
    title: `${rows.length} live funded account(s) without a Volumetrica id`,
    detail: 'Local row exists but Vol-side account is missing. Either provisioning failed silently or row was orphaned. Run the dedupe-funded-accounts tool.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      status: r.status,
      createdAt: r.created_at,
    })),
  }]
}

async function checkDuplicateFundedAccounts(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT funded_eval_account_id AS eval_id,
           COUNT(*) FILTER (WHERE status <> 'cancelled')::int AS n
    FROM accounts
    WHERE account_type = 'funded'
      AND funded_eval_account_id IS NOT NULL
    GROUP BY funded_eval_account_id
    HAVING COUNT(*) FILTER (WHERE status <> 'cancelled') > 1
    ORDER BY n DESC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'data_integrity',
    severity: 'critical',
    id: 'duplicate_funded_accounts',
    title: `${rows.length} eval(s) have multiple funded children`,
    detail: 'Section 1.3 auto-grant guard caught these. Run /admin tools → dedupe-funded-accounts to cancel the extras.',
    count: rows.length,
    samples: rows.map(r => ({ evalId: r.eval_id, fundedCount: r.n })),
  }]
}

async function checkStuckProvisioningQueue(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT id, account_id, task_type, status, attempts, created_at, last_error
    FROM provisioning_queue
    WHERE status IN ('pending', 'running')
      AND created_at < NOW() - INTERVAL '1 hour'
    ORDER BY created_at ASC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'data_integrity',
    severity: 'warn',
    id: 'stuck_provisioning_queue',
    title: `${rows.length} provisioning task(s) older than 1h`,
    detail: 'Tasks that should clear in seconds. Check Vol API health and the cron logs.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      accountId: r.account_id,
      type: r.task_type,
      status: r.status,
      attempts: r.attempts,
      ageMinutes: Math.round((Date.now() - new Date(r.created_at).getTime()) / 60000),
      lastError: (r.last_error || '').slice(0, 200),
    })),
  }]
}

async function checkVolResetMissedOnPaid(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT pr.id, pr.user_id, pr.account_id, pr.amount, pr.paid_at
    FROM payout_requests pr
    JOIN accounts a ON a.id = pr.account_id
    WHERE pr.status = 'paid'
      AND pr.paid_at >= NOW() - INTERVAL '7 days'
      AND COALESCE(pr.vol_reset_fired, false) = false

      AND LOWER(COALESCE(a.provider, 'volumetrica')) = 'volumetrica'
    ORDER BY pr.paid_at DESC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'data_integrity',
    severity: 'critical',
    id: 'paid_payouts_without_vol_reset',
    title: `${rows.length} paid payout(s) without confirmed Vol reset`,
    detail: 'The retry-vol-resets cron should have caught these. Investigate why the reset never landed — trader could keep pre-payout day counters.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      accountId: r.account_id,
      amount: Number(r.amount),
      paidAt: r.paid_at,
    })),
  }]
}

async function checkWcEquityResetStuck(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    WITH matches AS (
      SELECT id, account_id, wc_equity_reset_status, wc_equity_reset_attempt_at,
             wc_equity_reset_last_error, created_at
        FROM payout_requests
       WHERE (wc_equity_reset_status IN ('sending', 'v2_sending')
              AND wc_equity_reset_attempt_at < NOW() - INTERVAL '30 minutes')
          OR (wc_equity_reset_status = 'reversing'
              AND updated_at < NOW() - INTERVAL '30 minutes')
          OR (wc_equity_reset_status IN ('failed', 'v2_failed')
              AND updated_at >= NOW() - INTERVAL '7 days')

          OR (wc_equity_reset_status = 'pending'
              AND wc_equity_reset_attempt_at IS NULL
              AND wc_risk_reset_status = 'submitted'
              AND created_at < NOW() - INTERVAL '24 hours')
    )
    SELECT matches.*, COUNT(*) OVER ()::int AS total_count
      FROM matches
     ORDER BY created_at DESC
     LIMIT 10
  `)
  if (rows.length === 0) return []
  const total = Number(rows[0].total_count ?? rows.length)
  const unknown = rows.filter(r => (
    r.wc_equity_reset_status === 'sending'
    || r.wc_equity_reset_status === 'v2_sending'
    || r.wc_equity_reset_status === 'reversing'
  )).length
  return [{
    category: 'data_integrity',
    severity: unknown > 0 ? 'critical' : 'warn',
    id: 'wc_equity_reset_stuck',
    title: `${total} WC payout balance reset(s) needing reconciliation (${unknown} unknown-outcome in samples)`,
    detail: "'sending'/'v2_sending' past 30min = the vendor debit outcome is UNKNOWN and is never auto-retried; the cron reports candidates but cannot write, so review provider and stream/quarantine evidence before an explicit admin marker commit. 'reversing' past 30min = the trailing-debit reversal CREDIT outcome is unknown; the trader's money may still be off the account. 'failed'/'v2_failed' = vendor refused; the promised balance removal did not happen for that payout. 'pending' with a NULL attempt marker and wc_risk_reset_status='submitted' = a legacy v1 row whose terminal marker write was lost (the 2026-07-30..08-13 42P08 window); NO vendor debit was ever issued, so this is bookkeeping only — close it via the admin equity-reset-reconcile marker repair, never with an account-op debit.",
    count: total,
    samples: rows.map(r => ({
      id: r.id,
      accountId: r.account_id,
      status: r.wc_equity_reset_status,
      attemptAt: r.wc_equity_reset_attempt_at,
      lastError: (r.wc_equity_reset_last_error || '').slice(0, 200),
    })),
  }]
}

async function checkPayoutDenialNoticesUndelivered(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    WITH matches AS (
      SELECT pr.id,
             pr.user_id,
             pr.amount,
             pr.reviewed_at,
             pr.ai_eval_reason_code,
             (SELECT o.status
                FROM payout_customer_notice_outbox AS o
               WHERE o.payout_request_id = pr.id
                 AND o.notice_type = 'rejected_generic'
               ORDER BY o.created_at DESC
               LIMIT 1) AS notice_status
        FROM payout_requests AS pr
       WHERE pr.status = 'rejected'
         AND COALESCE(pr.ai_eval_reason_code, '') <> 'fraud_confirmed'

         AND pr.reviewed_at < NOW() - INTERVAL '2 hours'
         AND pr.reviewed_at >= NOW() - INTERVAL '90 days'

         AND pr.reviewed_at >= TIMESTAMPTZ '2026-07-21 00:00:00+00'
         AND NOT EXISTS (
               SELECT 1
                 FROM payout_customer_notice_outbox AS sent
                WHERE sent.payout_request_id = pr.id
                  AND sent.notice_type = 'rejected_generic'
                  AND sent.sent_at IS NOT NULL)

         AND NOT EXISTS (
               SELECT 1
                 FROM payout_events AS marker
                WHERE marker.payout_request_id = pr.id
                  AND marker.dedupe_key
                      LIKE '%:customer-notice:rejected_generic')
    )
    SELECT matches.*, COUNT(*) OVER ()::int AS total_count
      FROM matches
     ORDER BY reviewed_at DESC
     LIMIT 10
  `)
  if (rows.length === 0) return []
  const total = Number(rows[0].total_count ?? rows.length)
  return [{
    category: 'customer',
    severity: 'critical',
    id: 'payout_denial_notices_undelivered',
    title: `${total} denied payout(s) whose trader was never notified`,
    detail: "A rejected payout with no proof of delivery — no outbox row with a non-NULL sent_at and no pre-outbox payout_events customer-notice marker — means the trader was denied and never told. Floored at 2026-07-21: before that the admin route mailed unconditionally and recorded nothing, so older rows are unprovable, not undelivered. notice_status=NULL means nothing was ever enqueued (the manual-admin-denial gap); 'superseded' means the delivery-time verdict binding refused it and it will NEVER retry — check evidence.adjudication.failed_rules; 'failed'/'pending' past the drain window means the provider or worker is stuck. The trader-facing copy already exists in payout_requests.ai_eval_message.",
    count: total,
    samples: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      amount: Number(r.amount),
      reviewedAt: r.reviewed_at,
      reasonCode: r.ai_eval_reason_code,
      noticeStatus: r.notice_status ?? 'never_enqueued',
    })),
  }]
}

async function checkWcRiskResetNeedsReview(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    WITH matches AS (
      SELECT payout.id,
             payout.account_id,
             payout.wc_risk_reset_generation AS generation,
             attempt.state,
             attempt.confirmation_status,
             attempt.expected_floor,
             attempt.observed_floor,
             attempt.equity_reset_intent,
             attempt.equity_confirmation_status,
             attempt.call_started_at,
             attempt.response_at,
             attempt.last_error,
             payout.wc_risk_reset_status
        FROM payout_requests AS payout
        LEFT JOIN wc_payout_risk_reset_attempts AS attempt
          ON attempt.payout_request_id = payout.id
         AND attempt.generation = payout.wc_risk_reset_generation
         AND attempt.contract_version = 2
       WHERE payout.wc_risk_reset_contract_version = 2
         AND (
           attempt.state IN ('v2_ambiguous', 'v2_mismatch', 'v2_timed_out', 'v2_refused', 'v2_pre_call_failed')
           OR payout.wc_risk_reset_status IN ('v2_needs_review', 'v2_retryable')
           OR (
             attempt.state IN ('v2_confirmed', 'v2_not_applicable')
             AND (
               (
                 attempt.state = 'v2_confirmed'
                 AND attempt.confirmation_status = 'v2_confirmed'
                 AND attempt.confirmation_requirement = 'required'
                 AND attempt.expected_floor IS NOT NULL
                 AND attempt.confirmed_at IS NOT NULL
                 AND attempt.evidence_redis_message_id ~ '^[0-9]+-[0-9]+$'
                 AND attempt.evidence_observed_at IS NOT NULL
                 AND (
                   (
                     attempt.equity_reset_intent = 'debit_required'
                     AND attempt.equity_expected_debit > 0
                     AND attempt.equity_confirmation_status = 'provider_confirmed'
                     AND attempt.equity_response_status BETWEEN 200 AND 299
                     AND attempt.equity_response_at IS NOT NULL
                     AND attempt.equity_before_redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND attempt.equity_before_observed_at IS NOT NULL
                     AND attempt.equity_after_redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND attempt.equity_after_observed_at IS NOT NULL
                     AND attempt.equity_confirmed_at IS NOT NULL
                     AND payout.wc_equity_reset_status = 'v2_submitted'
                     AND payout.wc_equity_reset_attempt_at IS NOT NULL
                   )
                   OR (
                     attempt.equity_reset_intent = 'not_required_at_size'
                     AND attempt.equity_confirmation_status = 'not_required'
                     AND payout.wc_equity_reset_status = 'v2_submitted'
                     AND payout.wc_equity_reset_attempt_at IS NOT NULL
                   )
                 )
               )
               OR (
                 attempt.state = 'v2_not_applicable'
                 AND attempt.confirmation_status = 'v2_not_applicable'
                 AND attempt.confirmation_requirement = 'not_applicable'
                 AND attempt.expected_floor IS NULL
                 AND attempt.response_status BETWEEN 200 AND 299
                 AND attempt.response_at IS NOT NULL
                 AND attempt.confirmed_at IS NULL
                 AND attempt.evidence_redis_message_id IS NULL
                 AND attempt.evidence_observed_at IS NULL
                 AND attempt.equity_reset_intent = 'skipped_trailing'
                 AND attempt.equity_confirmation_status = 'not_required'
                 AND payout.wc_equity_reset_status = 'v2_skipped_trailing'
               )
             ) IS NOT TRUE
           )
         )
    )
    SELECT matches.*, COUNT(*) OVER ()::int AS total_count
      FROM matches
     ORDER BY COALESCE(response_at, call_started_at) DESC NULLS LAST, id DESC
     LIMIT 10
  `)
  if (rows.length === 0) return []
  const total = Number(rows[0].total_count ?? rows.length)
  const critical = rows.some(row => ['v2_ambiguous', 'v2_mismatch'].includes(String(row.state)))
  return [{
    category: 'data_integrity',
    severity: critical ? 'critical' : 'warn',
    id: 'wc_risk_reset_needs_review',
    title: `${total} WealthCharts payout risk reset(s) need evidence review`,
    detail: 'Ambiguous/mismatch/refused rows crossed or may have crossed the WealthCharts mutation boundary and are excluded from automatic retry. v2_pre_call_failed/v2_retryable rows provably did not cross call_started and remain safely retryable. A risk-confirmed row also remains here until its frozen equity intent is either provider-confirmed after the debit or explicitly not required by the at-size/trailing policy.',
    count: total,
    samples: rows.map(row => ({
      id: row.id,
      accountId: row.account_id,
      generation: Number(row.generation),
      state: row.state,
      confirmationStatus: row.confirmation_status,
      expectedFloor: row.expected_floor == null ? null : Number(row.expected_floor),
      observedFloor: row.observed_floor == null ? null : Number(row.observed_floor),
      equityResetIntent: row.equity_reset_intent,
      equityConfirmationStatus: row.equity_confirmation_status,
      lastError: (row.last_error || '').slice(0, 200),
    })),
  }]
}

async function checkWcRiskResetV2RolloutInventory(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    WITH boundary AS (
      SELECT admission_armed_at, execution_armed_at
        FROM wc_payout_risk_reset_v2_control
       WHERE singleton = TRUE
    ), certification AS (
      SELECT EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_trigger AS trigger_row
                 JOIN pg_catalog.pg_proc AS function_row
                   ON function_row.oid = trigger_row.tgfoid
                WHERE trigger_row.tgrelid = 'public.payout_requests'::pg_catalog.regclass
                  AND trigger_row.tgname = 'trg_payout_requests_wc_risk_reset_v2'
                  AND trigger_row.tgenabled = 'A'
                  AND NOT trigger_row.tgisinternal
                  AND function_row.proname = 'enforce_wc_payout_risk_reset_v2'
             ) AS admission_trigger_ready
    ), inventory AS (
      SELECT boundary.admission_armed_at,
             boundary.execution_armed_at,
             certification.admission_trigger_ready,
             COUNT(*) FILTER (
               WHERE payout.created_at >= boundary.admission_armed_at
                 AND (
                   payout.wc_risk_reset_contract_version IS DISTINCT FROM 2
                   OR LEFT(COALESCE(payout.wc_risk_reset_status, ''), 3) <> 'v2_'
                 )
             )::int AS post_arm_legacy,
             COUNT(*) FILTER (
               WHERE payout.created_at >= boundary.admission_armed_at - INTERVAL '5 minutes'
                 AND payout.created_at < boundary.admission_armed_at
                 AND COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
             )::int AS pre_arm_race_window,
             COUNT(*) FILTER (
               WHERE payout.wc_risk_reset_contract_version = 2
                 AND payout.wc_risk_reset_status = 'v2_pending'
                 AND (
                   boundary.execution_armed_at IS NULL
                   OR payout.created_at < boundary.execution_armed_at
                 )
             )::int AS pre_execution_v2_pending,
             COUNT(*) FILTER (
               WHERE payout.wc_risk_reset_contract_version = 2
                 AND payout.wc_risk_reset_status = 'v2_pending'
                 AND boundary.execution_armed_at IS NOT NULL
                 AND payout.created_at >= boundary.execution_armed_at
             )::int AS executable_v2_pending,
             COUNT(*) FILTER (
               WHERE payout.wc_risk_reset_contract_version = 2
                 AND payout.wc_risk_reset_status = 'v2_needs_review'
             )::int AS v2_needs_review,
             COUNT(*) FILTER (
               WHERE COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
                 AND payout.wc_risk_reset_status = 'submitted'
                 AND NOT EXISTS (
                   SELECT 1
                     FROM wc_payout_risk_reset_attempts AS attempt
                    WHERE attempt.payout_request_id = payout.id
                      AND attempt.generation = payout.wc_risk_reset_generation
                      AND attempt.contract_version = 1
                      AND attempt.state = 'confirmed'
                      AND attempt.confirmation_status = 'confirmed'
                      AND attempt.confirmed_at IS NOT NULL
                 )
             )::int AS legacy_transport_only,
             COUNT(*) FILTER (
               WHERE COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
                 AND EXISTS (
                   SELECT 1
                     FROM wc_payout_risk_reset_attempts AS attempt
                    WHERE attempt.payout_request_id = payout.id
                      AND attempt.generation = payout.wc_risk_reset_generation
                      AND attempt.contract_version = 1
                      AND attempt.state IN ('awaiting', 'timed_out')
                 )
             )::int AS legacy_confirmation_pending
        FROM boundary
        CROSS JOIN certification
        JOIN payout_requests AS payout ON TRUE
        JOIN accounts AS account ON account.id = payout.account_id
       WHERE LOWER(COALESCE(account.provider, '')) = 'wealthcharts'
       GROUP BY boundary.admission_armed_at,
                boundary.execution_armed_at,
                certification.admission_trigger_ready
    )
    SELECT * FROM inventory
  `)
  const row = rows[0]
  if (!row) return []
  const postArmLegacy = Number(row.post_arm_legacy ?? 0)
  const admissionTriggerReady = row.admission_trigger_ready === true
  const raceWindow = Number(row.pre_arm_race_window ?? 0)
  const preExecutionV2Pending = Number(row.pre_execution_v2_pending ?? 0)
  const executableV2Pending = Number(row.executable_v2_pending ?? 0)
  const v2NeedsReview = Number(row.v2_needs_review ?? 0)
  const legacyTransportOnly = Number(row.legacy_transport_only ?? 0)
  const legacyConfirmationPending = Number(row.legacy_confirmation_pending ?? 0)
  const severity: Severity = !admissionTriggerReady || postArmLegacy > 0
    ? 'critical'
    : legacyConfirmationPending > 0
      || raceWindow > 0
      || preExecutionV2Pending > 0
      || v2NeedsReview > 0
      ? 'warn'
      : 'info'
  return [{
    category: 'data_integrity',
    severity,
    id: 'wc_risk_reset_v2_rollout_inventory',
    title: `WC risk-reset v2 rollout: ${executableV2Pending} executable, ${preExecutionV2Pending} pre-epoch review, ${postArmLegacy} admission-fence violations`,
    detail: `Admission trigger ENABLE ALWAYS indicator: ${admissionTriggerReady ? 'ready' : 'MISSING OR DISABLED'}. Durable execution epoch: ${row.execution_armed_at ?? 'not armed (Phase A)'}. ${preExecutionV2Pending} v2 pending row(s) predate execution and must be reviewed without vendor replay; ${v2NeedsReview} v2 row(s) are already quarantined for review. ${legacyTransportOnly} legacy submitted rows have transport-only aggregate markers and no provider-confirmed ledger. They remain typed legacy_transport_accepted policy, never provider proof and never a source for synthetic backfill. ${legacyConfirmationPending} legacy ledger confirmations still need the mixed-version drain path. ${raceWindow} legacy rows landed in the five-minute pre-admission race-review window.`,
    count: (admissionTriggerReady ? 0 : 1)
      + postArmLegacy
      + raceWindow
      + legacyConfirmationPending
      + preExecutionV2Pending
      + v2NeedsReview,
    samples: [{
      admissionArmedAt: row.admission_armed_at,
      executionArmedAt: row.execution_armed_at,
      admissionTriggerReady,
      postArmLegacy,
      preArmRaceWindow: raceWindow,
      preExecutionV2Pending,
      executableV2Pending,
      v2NeedsReview,
      legacyTransportOnly,
      legacyConfirmationPending,
    }],
  }]
}

async function checkMultiAccountFingerprints(): Promise<SecurityFinding[]> {

  const { rows } = await sql.query(`
    SELECT
      payment_details::jsonb ->> 'routingNumber' AS r,
      payment_details::jsonb ->> 'accountNumber' AS a,
      COUNT(DISTINCT user_id)::int AS n_users,
      array_agg(DISTINCT user_id) AS user_ids
    FROM payout_requests
    WHERE payment_details::jsonb ->> 'type' IN ('ach', 'wire')
      AND payment_details::jsonb ->> 'routingNumber' IS NOT NULL
      AND payment_details::jsonb ->> 'accountNumber' IS NOT NULL
    GROUP BY r, a
    HAVING COUNT(DISTINCT user_id) > 1
    ORDER BY n_users DESC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'data_integrity',
    severity: 'critical',
    id: 'multi_account_banking_overlap',
    title: `${rows.length} banking destination(s) shared across multiple users`,
    detail: 'Section 3.2 — same ACH routing+account on payout requests from distinct users. Multi-accounting signal. Verify before processing any pending payout.',
    count: rows.length,
    samples: rows.map(r => ({
      sharedBy: r.n_users,
      userIds: r.user_ids,
      routingLast4: String(r.r ?? '').slice(-4),
      accountLast4: String(r.a ?? '').slice(-4),
    })),
  }]
}

async function checkStuckAiEvals(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT id, account_id, created_at, ai_eval_status, ai_eval_attempts
    FROM payout_requests
    WHERE ai_eval_status = 'running'
      AND updated_at < NOW() - INTERVAL '1 hour'
    ORDER BY updated_at ASC
    LIMIT 10
  `)
  if (rows.length === 0) return []
  return [{
    category: 'ai_pipeline',
    severity: 'warn',
    id: 'stuck_ai_evals',
    title: `${rows.length} payout AI eval(s) stuck in 'running' > 1h`,
    detail: 'Likely a function timeout mid-eval. Use requeuePayoutAiEval(id) or the admin re-run button to release.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      accountId: r.account_id,
      attempts: r.ai_eval_attempts,
      createdAt: r.created_at,
    })),
  }]
}

async function checkFailedAiEvalsLast24h(rangeStart: Date): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT id, ai_eval_error, ai_eval_attempts, created_at
    FROM payout_requests
    WHERE ai_eval_status = 'failed'
      AND ai_eval_evaluated_at >= $1
    ORDER BY ai_eval_evaluated_at DESC
    LIMIT 10
  `, [rangeStart.toISOString()])
  if (rows.length === 0) return []
  return [{
    category: 'ai_pipeline',
    severity: rows.length >= 5 ? 'warn' : 'info',
    id: 'failed_ai_evals_24h',
    title: `${rows.length} AI eval(s) failed in the last 24h`,
    detail: 'LLM parse errors, network failures, or persistent cap-blocks. Sample errors below.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      attempts: r.ai_eval_attempts,
      error: (r.ai_eval_error || '').slice(0, 250),
      createdAt: r.created_at,
    })),
  }]
}

const IGNORED_STUCK_PROPOSAL_IDS = new Set<string>()

async function checkStaleRailExecutionsWithoutVendorId(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT id, user_id, amount,
           CASE
             WHEN mercury_send_status IN ('proposing_v2', 'executing') THEN 'mercury'
             ELSE 'wise'
           END AS rail,
           CASE
             WHEN mercury_send_status IN ('proposing_v2', 'executing') THEN mercury_send_status
             ELSE wise_send_status
           END AS rail_status,
           COALESCE(mercury_execution_attempt_id, wise_execution_attempt_id) AS execution_attempt_id,
           COALESCE(mercury_send_proposed_at, wise_send_proposed_at) AS proposed_at,
           COALESCE(mercury_send_failure_reason, wise_send_failure_reason) AS uncertainty
      FROM payout_requests
     WHERE (
       mercury_send_status IN ('proposing_v2', 'executing')
       AND mercury_request_id IS NULL
       AND mercury_transaction_id IS NULL
       AND mercury_send_proposed_at < NOW() - INTERVAL '10 minutes'
     ) OR (
       wise_send_status IN ('proposing_v2', 'executing')
       AND wise_transfer_id IS NULL
       AND wise_send_proposed_at < NOW() - INTERVAL '10 minutes'
     )
     ORDER BY COALESCE(mercury_send_proposed_at, wise_send_proposed_at) ASC
     LIMIT 20
  `)
  if (rows.length === 0) return []
  return [{
    category: 'ai_pipeline',
    severity: 'critical',
    id: 'stale_payout_executions_without_vendor_id',
    title: `${rows.length} payout handoff/execution attempt(s) need immediate reconciliation`,
    detail: 'A versioned bot handoff or final execution claim has no provider request/transfer ID after 10 minutes. Do not retry automatically; reconcile the attempt and provider idempotency key first.',
    count: rows.length,
    samples: rows.map(row => ({
      id: row.id,
      userId: row.user_id,
      amount: Number(row.amount),
      rail: row.rail,
      railStatus: row.rail_status,
      executionAttemptId: row.execution_attempt_id,
      proposedAt: row.proposed_at,
      uncertainty: row.uncertainty,
    })),
  }]
}

async function checkStuckMercuryProposals(): Promise<SecurityFinding[]> {
  const { rows: allRows } = await sql.query(`
    SELECT id, user_id, amount, mercury_send_proposed_at
    FROM payout_requests
    WHERE mercury_send_status IN ('proposing', 'proposing_v2', 'executing', 'pendingApproval')
      AND mercury_send_proposed_at < NOW() - INTERVAL '48 hours'
    ORDER BY mercury_send_proposed_at ASC
    LIMIT 20
  `)
  const rows = allRows.filter(r => !IGNORED_STUCK_PROPOSAL_IDS.has(r.id)).slice(0, 10)
  if (rows.length === 0) return []
  return [{
    category: 'ai_pipeline',
    severity: 'warn',
    id: 'stuck_mercury_proposals',
    title: `${rows.length} Mercury payout send(s) older than 48h still non-terminal`,
    detail: 'The web-to-bot handoff, bot execution, admin gate, or Mercury 2FA has not reached a terminal state. Check #claude-proposals, the bot logs, and Mercury.',
    count: rows.length,
    samples: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      amount: Number(r.amount),
      proposedAt: r.mercury_send_proposed_at,
    })),
  }]
}

async function checkCostCapUtilization(): Promise<SecurityFinding[]> {
  const { rows } = await sql.query(`
    SELECT day, reserved_cents, committed_cents
    FROM claude_cost_ledger
    WHERE day >= CURRENT_DATE - INTERVAL '1 day'
    ORDER BY day DESC
    LIMIT 1
  `)
  if (rows.length === 0) return []
  const dayRow = rows[0]
  const totalCents = Number(dayRow.reserved_cents ?? 0) + Number(dayRow.committed_cents ?? 0)
  const dollars = totalCents / 100

  if (totalCents === 0) return []
  return [{
    category: 'ai_pipeline',
    severity: dollars > 80 ? 'warn' : 'info',
    id: 'claude_spend_today',
    title: `Claude AI spend today: $${dollars.toFixed(2)}`,
    detail: 'Reserved + committed cents on the daily cost ledger. Cap is enforced atomically in cost-tracker.ts.',
    count: Math.round(dollars),
    samples: [{ day: dayRow.day, reservedCents: Number(dayRow.reserved_cents), committedCents: Number(dayRow.committed_cents) }],
  }]
}
