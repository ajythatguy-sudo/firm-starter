import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import { ensureSchema, ensureSchemaStrict } from '@/lib/db'

export type SupportAuditResult = 'success' | 'failure' | 'denied'

export const SUPPORT_AUDIT_ACTIONS = [
  'support_access.grant',
  'support_access.revoke',
  'support.user_search',
  'support.account_diagnostics',
  'support.payouts_view',
  'support.fraud_rings_view',
  'support.chargebacks_view',
  'support.resend_credentials',
  'support.resend_activation_email',
  'support.payout_eval_run',
  'support.account_grant',
  'support.drawdown_check',
  'support.kyc_retrigger',
  'support.wc_account_reactivate',
  'support.wc_eval_retire',
  'support.account_failure',

  'support.identity_overlap',

  'support.rule_standing',

  'support.platform_health_view',

  'support.resend_verification_email',
  'support.affiliate_code_view',
  'support.affiliate_code_change',
  'support.affiliate_alias_add',
  'support.affiliate_alias_remove',
  'support.affiliate_directory_view',
  'support.affiliate_enroll',

  'admin.affiliate_bank_reveal',

  'admin.user_email_change',
] as const
export type SupportAuditAction = (typeof SUPPORT_AUDIT_ACTIONS)[number]

export interface SupportAuditEntry {
  actorUserId: string
  actorEmail?: string | null
  actorRole?: 'admin' | 'support' | null
  action: SupportAuditAction
  targetUserId?: string | null
  targetEmail?: string | null
  targetAccountId?: string | null
  result: SupportAuditResult
  failureReason?: string | null
  detail?: string | null
}

export function redactAuditText(value: string | null | undefined, maxLen = 500): string | null {
  if (value == null) return null
  let out = String(value)
  out = out.replace(/\b\d{12,19}\b/g, '[redacted-number]')
  out = out.replace(/\b\d{9}\b/g, '[redacted-number]')
  out = out.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '[redacted-token]')
  out = out.replace(/\beyJ[A-Za-z0-9._-]{10,}/g, '[redacted-token]')
  out = out.replace(
    /\b(password|passwd|pwd|secret|token|api[_-]?key|routing[_-]?number|account[_-]?number)\b\s*[:=]\s*\S+/gi,
    '$1=[redacted]',
  )
  return out.slice(0, maxLen)
}

export async function logSupportAudit(entry: SupportAuditEntry): Promise<void> {
  try {
    await ensureSchema()
    await sql.query(
      `INSERT INTO support_audit_log
         (id, actor_user_id, actor_email, actor_role, action,
          target_user_id, target_email, target_account_id,
          result, failure_reason, detail, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
      [
        `sa_${crypto.randomUUID()}`,
        entry.actorUserId,
        entry.actorEmail ?? null,
        entry.actorRole ?? null,
        entry.action,
        entry.targetUserId ?? null,
        entry.targetEmail ?? null,
        entry.targetAccountId ?? null,
        entry.result,
        redactAuditText(entry.failureReason, 300),
        redactAuditText(entry.detail, 500),
      ],
    )
  } catch (error: any) {
    console.error('[SupportAudit] write failed:', error?.message || error)
  }
}

export type SupportAccountAttestationState =
  | 'claimed'
  | 'applied'
  | 'denied'
  | 'failed'

export async function claimSupportAccountActionAttestationStrict(input: {
  action: Extract<SupportAuditAction,
    'support.wc_account_reactivate' | 'support.wc_eval_retire'>
  actorUserId: string
  actorEmail?: string | null
  targetUserId: string
  targetAccountId: string
  externalAccountId: string
  externalUserId: string
  evidenceCursor?: string | null
  attestationText: string
  reason: string
}): Promise<string> {
  await ensureSchemaStrict()
  const id = `saa_${crypto.randomUUID()}`

  const attestation = input.attestationText.slice(0, 500)
  const reason = redactAuditText(input.reason, 500)
  if (!attestation || !reason) {
    throw new Error('support account attestation and reason are required')
  }
  await sql.query(
    `INSERT INTO support_account_action_attestations
       (id, action, actor_user_id, actor_email, target_user_id,
        target_account_id, external_account_id, external_user_id,
        evidence_cursor, attestation_text, reason, state, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'claimed',NOW())`,
    [
      id,
      input.action,
      input.actorUserId,
      input.actorEmail ?? null,
      input.targetUserId,
      input.targetAccountId,
      input.externalAccountId,
      input.externalUserId,
      input.evidenceCursor ?? null,
      attestation,
      reason,
    ],
  )
  return id
}

export async function completeSupportAccountActionAttestationStrict(input: {
  id: string
  state: Exclude<SupportAccountAttestationState, 'claimed'>
  outcome: string
}): Promise<void> {
  await ensureSchemaStrict()
  const result = await sql.query(
    `UPDATE support_account_action_attestations
        SET state = $2,
            outcome = $3,
            completed_at = NOW()
      WHERE id = $1
        AND state = 'claimed'
      RETURNING id`,
    [input.id, input.state, redactAuditText(input.outcome, 500)],
  )
  if (result.rows.length !== 1) {
    throw new Error('support account attestation claim changed')
  }
}

export interface SupportAuditEvent {
  id: string
  actorUserId: string
  actorEmail: string | null
  actorRole: string | null
  action: string
  targetUserId: string | null
  targetEmail: string | null
  targetAccountId: string | null
  result: string
  failureReason: string | null
  detail: string | null
  createdAt: string | null
}

export async function listSupportAuditEvents(opts?: {
  limit?: number
  action?: string
  actorUserId?: string
}): Promise<SupportAuditEvent[]> {
  try {
    await ensureSchema()
    const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 500)
    const clauses: string[] = []
    const params: any[] = []
    if (opts?.action) {
      params.push(opts.action)
      clauses.push(`action = $${params.length}`)
    }
    if (opts?.actorUserId) {
      params.push(opts.actorUserId)
      clauses.push(`actor_user_id = $${params.length}`)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(limit)
    const result = await sql.query(
      `SELECT id, actor_user_id, actor_email, actor_role, action,
              target_user_id, target_email, target_account_id,
              result, failure_reason, detail, created_at
         FROM support_audit_log
         ${where}
        ORDER BY created_at DESC
        LIMIT $${params.length}`,
      params,
    )
    return result.rows.map((row: any) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      actorEmail: row.actor_email ?? null,
      actorRole: row.actor_role ?? null,
      action: row.action,
      targetUserId: row.target_user_id ?? null,
      targetEmail: row.target_email ?? null,
      targetAccountId: row.target_account_id ?? null,
      result: row.result,
      failureReason: row.failure_reason ?? null,
      detail: row.detail ?? null,
      createdAt: row.created_at
        ? (row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at))
        : null,
    }))
  } catch (error: any) {
    console.error('[SupportAudit] list failed:', error?.message || error)
    return []
  }
}
