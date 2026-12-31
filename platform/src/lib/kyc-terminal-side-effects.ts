import { sql } from '@vercel/postgres'

import {
  ensureSchemaStrict,
  findUsersByKycDocHash,
  setAwarenessFlagForUsers,
  withKycSessionSideEffectLease,
} from '@/lib/db'
import {
  sendCustomAdminEmail,
  sendKycApprovedEmail,
  sendKycRejectedEmail,
} from '@/lib/email'
import { lockUsersForReview } from '@/lib/fraud-lock'
import { kycDuplicateDocumentSubjectKey } from '@/lib/kyc-duplicate-document-subject-key'
import { MANUAL_REJECTION_SAFE_RAIL_SQL } from '@/lib/payout-rail-safety'

type KycTerminalVerdict = 'approved' | 'rejected'
type KycTerminalEffectStatus =
  | 'pending'
  | 'sending'
  | 'failed'
  | 'completed'
  | 'superseded'

export interface KycTerminalSideEffectRow {
  id: number
  userId: string
  scanRef: string
  verdict: KycTerminalVerdict
  rejectionReason: string | null
  documentHash: string | null
  documentLast4: string | null
  demographics: Record<string, string>
  auditPayload: Record<string, unknown>
  status: KycTerminalEffectStatus
  providerIdempotencyKey: string
  attempts: number
  claimedAt: string | null
  nextAttemptAt: string
  securityProcessedAt: string | null
  demographicsAppliedAt: string | null
  auditLoggedAt: string | null
  payoutsDrainedAt: string | null
  emailSentAt: string | null
  completedAt: string | null
  supersededAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface KycTerminalSideEffectStats {
  claimed: number
  completed: number
  failed: number
  superseded: number
}

type CurrentSession = {
  id: string
  email: string
  name: string
  status: string
  provider: string
  scanRef: string
  rejectionReason: string | null
}

type DeliveryOutcome = 'completed' | 'failed' | 'superseded'

function iso(value: unknown): string | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function objectValue(value: unknown): Record<string, any> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, any>
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : {}
    } catch {
      return {}
    }
  }
  return {}
}

function mapOutboxRow(row: any): KycTerminalSideEffectRow {
  return {
    id: Number(row.id),
    userId: String(row.user_id),
    scanRef: String(row.scan_ref),
    verdict: row.verdict as KycTerminalVerdict,
    rejectionReason: row.rejection_reason ?? null,
    documentHash: row.document_hash ?? null,
    documentLast4: row.document_last4 ?? null,
    demographics: objectValue(row.demographics) as Record<string, string>,
    auditPayload: objectValue(row.audit_payload),
    status: row.status as KycTerminalEffectStatus,
    providerIdempotencyKey: String(row.provider_idempotency_key),
    attempts: Number(row.attempts ?? 0),
    claimedAt: iso(row.claimed_at),
    nextAttemptAt: iso(row.next_attempt_at) ?? new Date(0).toISOString(),
    securityProcessedAt: iso(row.security_processed_at),
    demographicsAppliedAt: iso(row.demographics_applied_at),
    auditLoggedAt: iso(row.audit_logged_at),
    payoutsDrainedAt: iso(row.payouts_drained_at),
    emailSentAt: iso(row.email_sent_at),
    completedAt: iso(row.completed_at),
    supersededAt: iso(row.superseded_at),
    lastError: row.last_error ?? null,
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
  }
}

export async function claimPendingKycTerminalSideEffects(
  limit = 20,
  exact?: { userId: string; scanRef: string },
): Promise<KycTerminalSideEffectRow[]> {
  await ensureSchemaStrict()
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const exactUserId = exact?.userId?.trim() || null
  const exactScanRef = exact?.scanRef?.trim() || null
  const { rows } = await sql.query(
    `WITH candidates AS MATERIALIZED (
       SELECT effect.id
         FROM kyc_terminal_side_effect_outbox AS effect
        WHERE (
          effect.status IN ('pending', 'failed')
          OR (
            effect.status = 'sending'
            AND effect.claimed_at < NOW() - INTERVAL '10 minutes'
          )
        )
          AND effect.next_attempt_at <= NOW()
          AND ($2::text IS NULL OR effect.user_id = $2)
          AND ($3::text IS NULL OR effect.scan_ref = $3)
        ORDER BY effect.created_at ASC, effect.id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT $1
     ), claimed AS (
       UPDATE kyc_terminal_side_effect_outbox AS effect
          SET status = 'sending',
              attempts = effect.attempts + 1,
              claimed_at = NOW(),
              last_error = NULL,
              updated_at = NOW()
         FROM candidates
        WHERE effect.id = candidates.id
       RETURNING effect.*
     )
     SELECT * FROM claimed ORDER BY created_at ASC, id ASC`,
    [boundedLimit, exactUserId, exactScanRef],
  )
  return rows.map(mapOutboxRow)
}

async function loadCurrentSession(
  effect: KycTerminalSideEffectRow,
): Promise<CurrentSession | null> {
  const { rows } = await sql.query(
    `SELECT id, email, name,
            LOWER(COALESCE(kyc_status, '')) AS kyc_status,
            LOWER(COALESCE(kyc_provider, '')) AS kyc_provider,
            COALESCE(kyc_provider_id, '') AS kyc_provider_id,
            kyc_rejected_reason
       FROM users
      WHERE id = $1
      LIMIT 1`,
    [effect.userId],
  )
  const row = rows[0]
  if (!row) return null
  return {
    id: String(row.id),
    email: String(row.email ?? ''),
    name: String(row.name ?? ''),
    status: String(row.kyc_status ?? ''),
    provider: String(row.kyc_provider ?? ''),
    scanRef: String(row.kyc_provider_id ?? ''),
    rejectionReason: row.kyc_rejected_reason ?? null,
  }
}

function validateCurrentSession(
  effect: KycTerminalSideEffectRow,
  session: CurrentSession | null,
): { ok: true } | { ok: false; reason: string } {
  if (!session) return { ok: false, reason: 'user row no longer exists' }
  if (
    session.id !== effect.userId
    || session.provider !== 'idenfy'
    || session.scanRef !== effect.scanRef
    || session.status !== effect.verdict
  ) {
    return { ok: false, reason: 'iDenfy session generation or verdict changed' }
  }
  if (
    effect.verdict === 'rejected'
    && String(session.rejectionReason ?? '')
      !== String(effect.rejectionReason ?? '')
  ) {
    return { ok: false, reason: 'iDenfy rejection reason changed' }
  }
  return { ok: true }
}

async function markSecurityProcessed(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET security_processed_at = COALESCE(security_processed_at, NOW()),
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

async function markDemographicsApplied(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET demographics_applied_at = COALESCE(demographics_applied_at, NOW()),
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

async function markAuditLogged(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET audit_logged_at = COALESCE(audit_logged_at, NOW()),
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

export { kycDuplicateDocumentSubjectKey }

async function processDuplicateDocumentSecurity(
  effect: KycTerminalSideEffectRow,
  session: CurrentSession | null,
): Promise<void> {
  if (!effect.documentHash && !effect.documentLast4) return
  if (
    effect.verdict !== 'approved'
    || !/^[a-f0-9]{64}$/i.test(effect.documentHash ?? '')
    || !/^.{1,4}$/.test(effect.documentLast4 ?? '')
  ) {
    throw new Error('terminal document fingerprint is malformed')
  }

  await sql.query(
    `UPDATE users
        SET kyc_doc_hash = $5,
            kyc_doc_last4 = $6
      WHERE id = $1
        AND LOWER(COALESCE(kyc_provider, '')) = 'idenfy'
        AND kyc_provider_id = $2
        AND LOWER(COALESCE(kyc_status, '')) = $3
        AND ($3 <> 'rejected' OR kyc_rejected_reason IS NOT DISTINCT FROM $4)
        AND NOT EXISTS (
          SELECT 1
            FROM kyc_terminal_side_effect_outbox AS newer_effect
           WHERE newer_effect.user_id = $1
             AND newer_effect.id > $7
             AND newer_effect.verdict = 'approved'
             AND newer_effect.document_hash IS NOT NULL
        )
      RETURNING id`,
    [
      effect.userId,
      effect.scanRef,
      effect.verdict,
      effect.rejectionReason,
      effect.documentHash,
      effect.documentLast4,
      effect.id,
    ],
  )

  const adjudicationSubjectKey = kycDuplicateDocumentSubjectKey(
    effect.documentHash as string,
  )
  const currentFingerprintDupes = await findUsersByKycDocHash(
    effect.documentHash as string,
    effect.userId,
  )

  const durableResult = await sql.query(
    `WITH cluster_label AS (
       SELECT label, actor_id, created_at
         FROM fraud_case_labels
        WHERE subject_type = 'ring'
          AND subject_key = $4
        ORDER BY created_at DESC
        LIMIT 1
     ), durable_dupes AS (
       SELECT DISTINCT matched.user_id AS id, users.email
         FROM kyc_terminal_side_effect_outbox AS matched
         JOIN users ON users.id = matched.user_id
        WHERE matched.verdict = 'approved'
          AND matched.document_hash = $1
          AND matched.user_id <> $2
          AND matched.id <> $3
     )
     SELECT durable_dupes.id,
            durable_dupes.email,
            cluster_label.label AS cluster_label,
            cluster_label.actor_id AS cluster_label_actor,
            cluster_label.created_at AS cluster_label_at
       FROM durable_dupes
       FULL OUTER JOIN cluster_label ON TRUE`,
    [
      effect.documentHash,
      effect.userId,
      effect.id,
      adjudicationSubjectKey,
    ],
  )
  const durableRows = durableResult.rows as any[]
  const duplicateById = new Map<string, { id: string; email: string }>()
  for (const dupe of [...currentFingerprintDupes, ...durableRows]) {
    const id = String(dupe.id ?? '')
    if (!id || id === effect.userId) continue
    duplicateById.set(id, {
      id,
      email: String(dupe.email ?? ''),
    })
  }
  const dupes = Array.from(duplicateById.values())
  if (dupes.length === 0) return

  const labelRow = durableRows.find(row => row?.cluster_label != null) ?? null
  const clearedBy = String(labelRow?.cluster_label ?? '') === 'cleared'
    ? {
        label: 'cleared',
        subjectKey: adjudicationSubjectKey,
        actorId: labelRow?.cluster_label_actor
          ? String(labelRow.cluster_label_actor)
          : null,
        at: iso(labelRow?.cluster_label_at),
      }
    : null

  const flaggedIds = [effect.userId, ...dupes.map(dupe => dupe.id)]
  let newlyFlagged = 0
  let lockResult: Awaited<ReturnType<typeof lockUsersForReview>> | null = null
  if (!clearedBy) {
    newlyFlagged = await setAwarenessFlagForUsers(
      flaggedIds,
      'kyc_duplicate_document',
    )
    lockResult = await lockUsersForReview(flaggedIds, {
      reason: 'kyc_duplicate_document',
      actor: 'system:idenfy',
    })
    if (lockResult.failed.length > 0) {
      throw new Error(
        `fraud lock failed for ${lockResult.failed.length} duplicate-document account(s)`,
      )
    }
  }

  const duplicatePayload = JSON.stringify({
    providerId: effect.scanRef,
    docLast4: effect.documentLast4,
    adjudicationSubjectKey,
    collidingUserIds: dupes.map(dupe => dupe.id),
    flaggedUserIds: flaggedIds,
    newlyFlagged,
    lockResult,
    clearedBy,
    freezeSuppressed: clearedBy != null,
  })
  const duplicateLogId = `kyc-dupe-effect-${effect.id}`
  await sql.query(
    `INSERT INTO kyc_logs (
       id, user_id, action, event_type, provider_id, payload,
       performed_by, created_at
     ) VALUES (
       $3, $1, 'duplicate_document_detected',
       'duplicate_document_detected', $2, $4::jsonb, 'system', NOW()
     )
     ON CONFLICT (id) DO NOTHING`,
    [
      effect.userId,
      effect.scanRef,
      duplicateLogId,
      duplicatePayload,
    ],
  )

  const accountLines = [
    `${session?.email || 'email unavailable'} (${effect.userId}) — this verification`,
    ...dupes.map(dupe => `${dupe.email} (${dupe.id})`),
  ].join('\n')

  const dispositionLine = clearedBy
    ? [
        'NO ACCOUNT WAS FROZEN AND NO AWARENESS FLAG WAS RAISED.',
        `This document cluster carries an explicit human "cleared" disposition (${clearedBy.subjectKey})`
        + ` set by ${clearedBy.actorId || 'an unrecorded admin'}`
        + `${clearedBy.at ? ` on ${clearedBy.at}` : ''}.`,
        'To restore automatic freezing, open Admin -> Fraud Console -> KYC duplicate documents, find this document hash and set its Disposition dropdown to anything other than "Cleared"; the next detection will then freeze normally.',
      ].join(' ')

    : 'awareness_flag was set on the cluster and the accounts were submitted to the fraud-lock rail. Review the cluster in Admin -> Fraud Console -> KYC duplicate documents before releasing anything, and record your finding with that row\'s Disposition dropdown — a "Cleared" disposition is what suppresses the automatic freeze on the next detection.'
  const alert = await sendCustomAdminEmail({
    to: process.env.ADMIN_EMAIL || 'admin@example.com',
    name: 'Admin',
    subject: `[KYC]${clearedBy ? ' (cleared cluster — no freeze)' : ''} Duplicate ID document — ${flaggedIds.length} accounts share one document (••${effect.documentLast4})`,
    message: [
      `An iDenfy APPROVED verification matched a document number already used by another account. ${flaggedIds.length} accounts share the same ID document (last 4: ${effect.documentLast4}).`,
      accountLines,
      dispositionLine,
    ].join('\n\n'),
    idempotencyKey: `${effect.providerIdempotencyKey}-dupe-alert`,
  })
  if (!alert.success) {
    throw new Error(
      alert.error ?? 'email provider did not accept duplicate-document alert',
    )
  }
}

async function applyTerminalDemographics(
  effect: KycTerminalSideEffectRow,
): Promise<{ currentSession: boolean }> {
  const demographics = JSON.stringify(effect.demographics ?? {})
  const { rows } = await sql.query(
    `WITH current_identity AS MATERIALIZED (
       SELECT id
         FROM users
        WHERE id = $1
          AND LOWER(COALESCE(kyc_provider, '')) = 'idenfy'
          AND kyc_provider_id = $2
          AND LOWER(COALESCE(kyc_status, '')) = $3
          AND ($3 <> 'rejected' OR kyc_rejected_reason IS NOT DISTINCT FROM $4)
     ), updated AS (
       UPDATE users
          SET name = CASE
                WHEN BTRIM(COALESCE(users.name, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'name'), ''), 100), users.name)
                ELSE users.name
              END,
              surname = CASE
                WHEN BTRIM(COALESCE(users.surname, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'surname'), ''), 100), users.surname)
                ELSE users.surname
              END,
              date_of_birth = CASE
                WHEN BTRIM(COALESCE(users.date_of_birth, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'dateOfBirth'), ''), 20), users.date_of_birth)
                ELSE users.date_of_birth
              END,
              country = CASE
                WHEN BTRIM(COALESCE(users.country, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'country'), ''), 100), users.country)
                ELSE users.country
              END,
              address = CASE
                WHEN BTRIM(COALESCE(users.address, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'address'), ''), 2000), users.address)
                ELSE users.address
              END,
              city = CASE
                WHEN BTRIM(COALESCE(users.city, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'city'), ''), 100), users.city)
                ELSE users.city
              END,
              state = CASE
                WHEN BTRIM(COALESCE(users.state, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'state'), ''), 100), users.state)
                ELSE users.state
              END,
              postal_code = CASE
                WHEN BTRIM(COALESCE(users.postal_code, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'postalCode'), ''), 20), users.postal_code)
                ELSE users.postal_code
              END,
              phone = CASE
                WHEN BTRIM(COALESCE(users.phone, '')) = ''
                  THEN COALESCE(LEFT(NULLIF(BTRIM($5::jsonb->>'phone'), ''), 50), users.phone)
                ELSE users.phone
              END,
              updated_at = NOW()
         FROM current_identity
        WHERE users.id = current_identity.id
       RETURNING users.id
     )
     SELECT EXISTS (SELECT 1 FROM current_identity) AS current_session`,
    [
      effect.userId,
      effect.scanRef,
      effect.verdict,
      effect.rejectionReason,
      demographics,
    ],
  )
  return { currentSession: rows[0]?.current_session === true }
}

async function writeTerminalAuditLog(
  effect: KycTerminalSideEffectRow,
): Promise<void> {
  const overall = typeof effect.auditPayload.overall === 'string'
    ? effect.auditPayload.overall
    : 'unknown'
  const eventType = `${overall}.${effect.auditPayload.final === false ? 'partial' : 'final'}`
  const payload = JSON.stringify({
    ...effect.auditPayload,
    status: effect.verdict,
    providerId: effect.scanRef,
    demographicsCaptured: Object.keys(effect.demographics ?? {}),
  })
  const logId = `kyc-terminal-effect-${effect.id}`
  await sql.query(
    `INSERT INTO kyc_logs (
       id, user_id, action, event_type, provider_id, payload,
       performed_by, created_at
     ) VALUES (
       $3, $1, $4, $4, $2, $5::jsonb, 'system', NOW()
     )
     ON CONFLICT (id) DO NOTHING`,
    [
      effect.userId,
      effect.scanRef,
      logId,
      eventType,
      payload,
    ],
  )
}

async function markPayoutsDrained(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET payouts_drained_at = COALESCE(payouts_drained_at, NOW()),
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

async function markEmailSent(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET email_sent_at = COALESCE(email_sent_at, NOW()),
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

async function markCompleted(
  effect: KycTerminalSideEffectRow,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET status = 'completed',
            completed_at = COALESCE(completed_at, NOW()),
            claimed_at = NULL,
            last_error = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2
        AND security_processed_at IS NOT NULL
        AND demographics_applied_at IS NOT NULL
        AND audit_logged_at IS NOT NULL
        AND payouts_drained_at IS NOT NULL
        AND email_sent_at IS NOT NULL`,
    [effect.id, effect.attempts],
  )
  return (result.rowCount ?? 0) === 1
}

async function markSuperseded(
  effect: KycTerminalSideEffectRow,
  reason: string,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET status = 'superseded',
            superseded_at = COALESCE(superseded_at, NOW()),
            claimed_at = NULL,
            last_error = $3,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts, reason.slice(0, 1000)],
  )
  return (result.rowCount ?? 0) === 1
}

async function markFailed(
  effect: KycTerminalSideEffectRow,
  error: string,
): Promise<boolean> {
  const delaySeconds = Math.min(
    6 * 60 * 60,
    30 * (2 ** Math.min(10, Math.max(0, effect.attempts - 1))),
  )
  const result = await sql.query(
    `UPDATE kyc_terminal_side_effect_outbox
        SET status = 'failed',
            claimed_at = NULL,
            next_attempt_at = NOW() + ($3::integer * INTERVAL '1 second'),
            last_error = $4,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [effect.id, effect.attempts, delaySeconds, error.slice(0, 1000)],
  )
  return (result.rowCount ?? 0) === 1
}

async function drainAwaitingKycPayouts(
  effect: KycTerminalSideEffectRow,
): Promise<{
  currentSession: boolean
  candidates: number
  changed: number
  restitutionRequired: number
  restitutionPayoutIds: string[]
}> {
  const reason = String(effect.rejectionReason ?? 'Verification denied')
    .trim()
    .slice(0, 500) || 'Verification denied'
  if (effect.verdict === 'approved') {
    const { rows } = await sql.query(
      `WITH current_identity AS MATERIALIZED (
         SELECT id
           FROM users
          WHERE id = $1
            AND LOWER(COALESCE(kyc_status, '')) = 'approved'
            AND LOWER(COALESCE(kyc_provider, '')) = 'idenfy'
            AND kyc_provider_id = $2
          FOR UPDATE
       ), prior_rejection AS MATERIALIZED (
         SELECT rejection_reason, created_at
           FROM kyc_terminal_side_effect_outbox
          WHERE user_id = $1
            AND scan_ref = $2
            AND verdict = 'rejected'
          ORDER BY id DESC
          LIMIT 1
       ), restitution_required AS MATERIALIZED (
         SELECT payout_requests.id
           FROM payout_requests
           JOIN current_identity
             ON current_identity.id = payout_requests.user_id
           JOIN prior_rejection ON TRUE
          WHERE payout_requests.status = 'rejected'
            AND COALESCE(
                  payout_requests.reviewed_at,
                  payout_requests.updated_at,
                  payout_requests.created_at
                ) >= prior_rejection.created_at
            AND (
              POSITION(
                (
                  E'\n[identity rejected by signed iDenfy webhook: '
                    || COALESCE(
                      NULLIF(LEFT(BTRIM(prior_rejection.rejection_reason), 500), ''),
                      'Verification denied'
                    )
                    || ']'
                )
                IN COALESCE(payout_requests.admin_notes, '')
              ) > 0
              OR POSITION(
                (
                  E'\n[identity rejected by signed iDenfy webhook scan '
                    || $2
                    || ': '
                    || COALESCE(
                      NULLIF(LEFT(BTRIM(prior_rejection.rejection_reason), 500), ''),
                      'Verification denied'
                    )
                    || ']'
                )
                IN COALESCE(payout_requests.admin_notes, '')
              ) > 0
            )
       ), candidates AS MATERIALIZED (
         SELECT payout_requests.id
           FROM payout_requests
           JOIN current_identity
             ON current_identity.id = payout_requests.user_id
          WHERE payout_requests.status = 'awaiting_kyc'
       ), promoted AS (
         UPDATE payout_requests
            SET status = 'pending',
                updated_at = NOW()
           FROM candidates, current_identity
          WHERE payout_requests.id = candidates.id
            AND payout_requests.user_id = current_identity.id
            AND payout_requests.status = 'awaiting_kyc'
         RETURNING payout_requests.id
       )
       SELECT
         EXISTS (SELECT 1 FROM current_identity) AS current_session,
         (SELECT COUNT(*)::int FROM candidates) AS candidates,
         (SELECT COUNT(*)::int FROM promoted) AS changed,
         (SELECT COUNT(*)::int FROM restitution_required) AS restitution_required,
         ARRAY(SELECT id::text FROM restitution_required ORDER BY id) AS restitution_payout_ids`,
      [effect.userId, effect.scanRef],
    )
    return {
      currentSession: rows[0]?.current_session === true,
      candidates: Number(rows[0]?.candidates ?? 0),
      changed: Number(rows[0]?.changed ?? 0),
      restitutionRequired: Number(rows[0]?.restitution_required ?? 0),
      restitutionPayoutIds: Array.isArray(rows[0]?.restitution_payout_ids)
        ? rows[0].restitution_payout_ids.map((id: unknown) => String(id))
        : [],
    }
  }

  const { rows } = await sql.query(
    `WITH current_identity AS MATERIALIZED (
       SELECT id
         FROM users
        WHERE id = $1
          AND LOWER(COALESCE(kyc_status, '')) = 'rejected'
          AND LOWER(COALESCE(kyc_provider, '')) = 'idenfy'
          AND kyc_provider_id = $2
          AND kyc_rejected_reason IS NOT DISTINCT FROM $3
        FOR UPDATE
     ), candidates AS MATERIALIZED (
       SELECT payout_requests.id
         FROM payout_requests
         JOIN current_identity
           ON current_identity.id = payout_requests.user_id
        WHERE payout_requests.status = 'awaiting_kyc'
     ), rejected AS (
       UPDATE payout_requests
          SET status = 'rejected',
              admin_notes = COALESCE(payout_requests.admin_notes, '') || $4,
              reviewed_at = NOW(),
              updated_at = NOW()
         FROM candidates, current_identity
        WHERE payout_requests.id = candidates.id
          AND payout_requests.user_id = current_identity.id
          AND payout_requests.status = 'awaiting_kyc'
          AND payout_requests.ai_eval_status IS DISTINCT FROM 'running'
          AND ${MANUAL_REJECTION_SAFE_RAIL_SQL}
       RETURNING payout_requests.id
     ), revoked_certificates AS (
       UPDATE payout_certificates
          SET revoked_at = COALESCE(payout_certificates.revoked_at, NOW())
         FROM rejected
        WHERE payout_certificates.payout_request_id = rejected.id
       RETURNING payout_certificates.id
     )
     SELECT
       EXISTS (SELECT 1 FROM current_identity) AS current_session,
       (SELECT COUNT(*)::int FROM candidates) AS candidates,
       (SELECT COUNT(*)::int FROM rejected) AS changed`,
    [
      effect.userId,
      effect.scanRef,
      effect.rejectionReason,
      `\n[identity rejected by signed iDenfy webhook scan ${effect.scanRef}: ${reason}]`,
    ],
  )
  return {
    currentSession: rows[0]?.current_session === true,
    candidates: Number(rows[0]?.candidates ?? 0),
    changed: Number(rows[0]?.changed ?? 0),
    restitutionRequired: 0,
    restitutionPayoutIds: [],
  }
}

async function deliverClaimedUnderLease(
  effect: KycTerminalSideEffectRow,
): Promise<DeliveryOutcome> {
  let session = await loadCurrentSession(effect)

  if (!effect.securityProcessedAt) {
    try {
      await processDuplicateDocumentSecurity(effect, session)
      if (!await markSecurityProcessed(effect)) return 'failed'
      effect.securityProcessedAt = new Date().toISOString()
    } catch (error: any) {
      await markFailed(
        effect,
        `duplicate-document security processing failed: ${error?.message ?? 'unknown error'}`,
      )
      return 'failed'
    }
  }

  if (!effect.auditLoggedAt) {
    try {
      await writeTerminalAuditLog(effect)
      if (!await markAuditLogged(effect)) return 'failed'
      effect.auditLoggedAt = new Date().toISOString()
    } catch (error: any) {
      await markFailed(
        effect,
        `terminal audit log failed: ${error?.message ?? 'unknown error'}`,
      )
      return 'failed'
    }
  }

  let current = validateCurrentSession(effect, session)
  if (!current.ok) {
    await markSuperseded(effect, current.reason)
    return 'superseded'
  }

  if (!effect.demographicsAppliedAt) {
    try {
      const profile = await applyTerminalDemographics(effect)
      if (!profile.currentSession) {
        await markSuperseded(
          effect,
          'iDenfy session changed before demographic update',
        )
        return 'superseded'
      }
      if (!await markDemographicsApplied(effect)) return 'failed'
      effect.demographicsAppliedAt = new Date().toISOString()
    } catch (error: any) {
      await markFailed(
        effect,
        `terminal demographic update failed: ${error?.message ?? 'unknown error'}`,
      )
      return 'failed'
    }
  }

  if (!effect.payoutsDrainedAt) {
    try {
      const drain = await drainAwaitingKycPayouts(effect)
      if (!drain.currentSession) {
        await markSuperseded(
          effect,
          'iDenfy session changed before payout transition',
        )
        return 'superseded'
      }
      if (drain.changed !== drain.candidates) {
        await markFailed(
          effect,
          `only ${drain.changed}/${drain.candidates} awaiting-KYC payouts could be safely transitioned`,
        )
        return 'failed'
      }
      if (drain.restitutionRequired > 0) {

        const payoutIds = drain.restitutionPayoutIds.slice(0, 50)
        await sql.query(
          `INSERT INTO kyc_logs (
             id, user_id, action, event_type, provider_id, payload,
             performed_by, created_at
           ) VALUES (
             $3, $1, 'payout_restitution_required',
             'payout_restitution_required', $2, $4::jsonb, 'system', NOW()
           )
           ON CONFLICT (id) DO NOTHING`,
          [
            effect.userId,
            effect.scanRef,
            `kyc-payout-restitution-effect-${effect.id}`,
            JSON.stringify({
              outboxEffectId: effect.id,
              priorRejectedPayoutCount: drain.restitutionRequired,
              payoutIds,
            }),
          ],
        )
        const alert = await sendCustomAdminEmail({
          to: process.env.ADMIN_EMAIL || 'admin@example.com',
          name: 'Admin',
          subject: `[KYC] Payout restitution required after iDenfy re-adjudication (${drain.restitutionRequired})`,
          message: [
            `iDenfy changed exact scan ${effect.scanRef} from rejected to approved for user ${effect.userId}.`,
            `${drain.restitutionRequired} payout(s) were already rejected by the earlier KYC verdict and were not reopened automatically. Review and restore them through the normal payout restitution controls before closing this case.`,
            `Payout IDs: ${payoutIds.join(', ') || 'see audit log'}`,
          ].join('\n\n'),
          idempotencyKey: `${effect.providerIdempotencyKey}-payout-restitution-alert`,
        })
        if (!alert.success) {
          await markFailed(
            effect,
            alert.error ?? 'payout restitution alert was not accepted',
          )
          return 'failed'
        }
        await markFailed(
          effect,
          `${drain.restitutionRequired} prior KYC-rejected payout(s) require manual restitution`,
        )
        return 'failed'
      }
      if (!await markPayoutsDrained(effect)) return 'failed'
      effect.payoutsDrainedAt = new Date().toISOString()
    } catch (error: any) {
      await markFailed(
        effect,
        `awaiting-KYC payout transition failed: ${error?.message ?? 'unknown error'}`,
      )
      return 'failed'
    }
  }

  if (!effect.emailSentAt) {

    session = await loadCurrentSession(effect)
    current = validateCurrentSession(effect, session)
    if (!current.ok) {
      await markSuperseded(effect, current.reason)
      return 'superseded'
    }
    if (!session?.email) {
      await markFailed(effect, 'trader email address is missing')
      return 'failed'
    }

    let delivery: { success: boolean; error?: string }
    try {
      delivery = effect.verdict === 'approved'
        ? await sendKycApprovedEmail(
            session.email,
            session.name || 'trader',
            effect.providerIdempotencyKey,
          )
        : await sendKycRejectedEmail(
            session.email,
            session.name || 'trader',
            effect.rejectionReason || 'Verification denied',
            effect.providerIdempotencyKey,
          )
    } catch (error: any) {
      delivery = {
        success: false,
        error: error?.message ?? 'KYC verdict email threw',
      }
    }
    if (!delivery.success) {
      await markFailed(
        effect,
        delivery.error ?? 'email provider did not accept the KYC verdict email',
      )
      return 'failed'
    }
    if (!await markEmailSent(effect)) return 'failed'
    effect.emailSentAt = new Date().toISOString()
  }

  return await markCompleted(effect) ? 'completed' : 'failed'
}

function emptyStats(): KycTerminalSideEffectStats {
  return { claimed: 0, completed: 0, failed: 0, superseded: 0 }
}

async function deliverClaimedBatch(
  effects: KycTerminalSideEffectRow[],
  leaseAlreadyHeld: boolean,
): Promise<KycTerminalSideEffectStats> {
  const stats = emptyStats()
  stats.claimed = effects.length
  for (const effect of effects) {
    let outcome: DeliveryOutcome
    try {
      outcome = leaseAlreadyHeld
        ? await deliverClaimedUnderLease(effect)
        : await withKycSessionSideEffectLease(
            effect.userId,
            () => deliverClaimedUnderLease(effect),
          )
    } catch (error: any) {
      await markFailed(
        effect,
        `KYC side-effect worker failed: ${error?.message ?? 'unknown error'}`,
      ).catch(() => false)
      outcome = 'failed'
    }
    stats[outcome]++
  }
  return stats
}

export async function deliverKycTerminalSideEffectsForSessionUnderLease(
  userId: string,
  scanRef: string,
): Promise<KycTerminalSideEffectStats> {
  const effects = await claimPendingKycTerminalSideEffects(

    2,
    { userId, scanRef },
  )
  return deliverClaimedBatch(effects, true)
}

export async function deliverKycTerminalSideEffectsForSession(
  userId: string,
  scanRef: string,
): Promise<KycTerminalSideEffectStats> {
  const effects = await claimPendingKycTerminalSideEffects(
    2,
    { userId, scanRef },
  )
  return deliverClaimedBatch(effects, false)
}

export async function deliverPendingKycTerminalSideEffects(
  limit = 20,
): Promise<KycTerminalSideEffectStats> {
  const effects = await claimPendingKycTerminalSideEffects(limit)
  return deliverClaimedBatch(effects, false)
}
