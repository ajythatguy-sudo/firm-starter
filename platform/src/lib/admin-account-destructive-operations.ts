import 'server-only'

import crypto from 'node:crypto'
import { sql, type VercelPoolClient } from '@vercel/postgres'

import type { FrozenAdminAccountIdentity } from '@/lib/admin-legacy-account-admission'
import { ensureSchemaStrict, type Account } from '@/lib/db'

export type AdminAccountDestructiveOperation = 'cancel' | 'delete'
export type AdminAccountVendorOutcome =
  | 'pending'
  | 'not_requested'
  | 'succeeded'
  | 'already_absent'
  | 'failed'
  | 'ambiguous'
export type AdminAccountLocalOutcome =
  | 'pending'
  | 'applied'
  | 'rejected'
  | 'needs_review'
  | 'conflict_after_vendor'

export interface AdminAccountDestructiveOperationRecord {
  id: string
  accountId: string
  operation: AdminAccountDestructiveOperation
  vendorTarget: string
  vendorAction: 'disable' | 'delete' | null
  vendorOutcome: AdminAccountVendorOutcome
  vendorStatusCode: number | null
  vendorMessage: string | null
  localOutcome: AdminAccountLocalOutcome
  forceRequested: boolean
  vendorOutcomeOverrideConfirmed: boolean
}

interface ExactAccountState {
  id: string
  userId: string
  provider: string | null
  volumetricaAccountId: string | null
  externalAccountId: string | null
  externalUserId: string | null
  status: string
  accountType: string
  accountSize: number
  billingStyle: string | null
  accountStyle: string | null
  fundedEvalAccountId: string | null
  provisioningError: string | null
  cycleStartedAt: string | null
  splitBasisAt: string | null
  createdAt: string
  updatedAt: string
}

export interface PrepareExactAdminAccountOperationInput {
  operation: AdminAccountDestructiveOperation
  account: Account
  identity: FrozenAdminAccountIdentity
  resolvedProvider: 'volumetrica'
  vendorAccountId: string
  adminId: string
  adminEmail: string
  reason: string
  force: boolean
  vendorAction: 'disable' | 'delete' | null
  localDispositionNote: string
}

export type PrepareExactAdminAccountOperationResult =
  | {
      kind: 'prepared' | 'resume'
      operation: AdminAccountDestructiveOperationRecord
    }
  | {
      kind: 'identity_conflict'
      code:
        | 'account_identity_changed'
        | 'vendor_target_ambiguous'
        | 'operation_state_invalid'
    }
  | {
      kind: 'requires_force'
      tradeCount: number
    }
  | {
      kind: 'operation_in_progress'
      operationId: string
    }
  | {
      kind: 'needs_review'
      operationId: string
      code: string
    }

export interface ClassifiedAdminAccountVendorResult {
  outcome: Exclude<AdminAccountVendorOutcome, 'pending' | 'not_requested'>
  statusCode: number | null
  message: string | null
}

export type FinalizeExactAdminAccountOperationResult =
  | {
      kind: 'applied'
      operationId: string
      replay: boolean
      account: {
        id: string
        userId: string
        status: string
        provider: string | null
        volumetricaAccountId: string | null
        externalAccountId: string | null
        externalUserId: string | null
        provisioningError: string | null
      }
    }
  | {
      kind: 'requires_force'
      operationId: string
      reason: 'trade_guard' | 'vendor_ambiguous'
      tradeCount: number | null
      vendorOutcome: AdminAccountVendorOutcome
    }
  | {
      kind: 'vendor_rejected'
      operationId: string
      vendorOutcome: 'failed'
    }
  | {
      kind: 'needs_review'
      operationId: string
      code: string
      vendorOutcome: AdminAccountVendorOutcome
    }
  | {
      kind: 'identity_conflict'
      operationId: string
      afterVendor: boolean
    }
  | {
      kind: 'vendor_pending'
      operationId: string
    }

type QueryClient = Pick<VercelPoolClient, 'query' | 'release'>

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function isoOrNull(value: unknown): string | null {
  if (value == null || value === '') return null
  const parsed = new Date(String(value))
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error('invalid_exact_admin_account_timestamp')
  }
  return parsed.toISOString()
}

function exactStateFromAccount(account: Account): ExactAccountState {
  const createdAt = isoOrNull(account.createdAt)
  const updatedAt = isoOrNull(account.updatedAt)
  if (!createdAt) throw new Error('invalid_exact_admin_account_created_at')
  if (!updatedAt) throw new Error('invalid_exact_admin_account_updated_at')
  return {
    id: account.id,
    userId: account.userId,
    provider: nullableString(account.provider),
    volumetricaAccountId:
      nullableString(account.volumetricaAccountId),
    externalAccountId: nullableString(account.externalAccountId),
    externalUserId: nullableString(account.externalUserId),
    status: account.status,
    accountType: account.accountType,
    accountSize: Number(account.accountSize),
    billingStyle: nullableString(account.billingStyle),
    accountStyle: nullableString(account.accountStyle),
    fundedEvalAccountId: nullableString(account.fundedEvalAccountId),
    provisioningError: nullableString(account.provisioningError),
    cycleStartedAt: isoOrNull(account.cycleStartedAt),
    splitBasisAt: isoOrNull(account.splitBasisAt),
    createdAt,
    updatedAt,
  }
}

function exactStateFromJson(raw: unknown): ExactAccountState {
  let value = raw
  if (typeof value === 'string') value = JSON.parse(value)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_admin_account_operation_state')
  }
  const candidate = value as Partial<ExactAccountState>
  const account = {
    id: candidate.id,
    userId: candidate.userId,
    provider: candidate.provider,
    volumetricaAccountId: candidate.volumetricaAccountId,
    externalAccountId: candidate.externalAccountId,
    externalUserId: candidate.externalUserId,
    status: candidate.status,
    accountType: candidate.accountType,
    accountSize: candidate.accountSize,
    billingStyle: candidate.billingStyle,
    accountStyle: candidate.accountStyle,
    fundedEvalAccountId: candidate.fundedEvalAccountId,
    provisioningError: candidate.provisioningError,
    cycleStartedAt: candidate.cycleStartedAt,
    splitBasisAt: candidate.splitBasisAt,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  }
  if (
    typeof account.id !== 'string'
    || typeof account.userId !== 'string'
    || typeof account.status !== 'string'
    || typeof account.accountType !== 'string'
    || !Number.isFinite(Number(account.accountSize))
    || typeof account.createdAt !== 'string'
    || typeof account.updatedAt !== 'string'
  ) {
    throw new Error('invalid_admin_account_operation_state')
  }
  return {
    id: account.id,
    userId: account.userId,
    provider: nullableString(account.provider),
    volumetricaAccountId:
      nullableString(account.volumetricaAccountId),
    externalAccountId: nullableString(account.externalAccountId),
    externalUserId: nullableString(account.externalUserId),
    status: account.status,
    accountType: account.accountType,
    accountSize: Number(account.accountSize),
    billingStyle: nullableString(account.billingStyle),
    accountStyle: nullableString(account.accountStyle),
    fundedEvalAccountId: nullableString(account.fundedEvalAccountId),
    provisioningError: nullableString(account.provisioningError),
    cycleStartedAt: isoOrNull(account.cycleStartedAt),
    splitBasisAt: isoOrNull(account.splitBasisAt),
    createdAt: isoOrNull(account.createdAt)!,
    updatedAt: isoOrNull(account.updatedAt)!,
  }
}

function boundedVendorMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, 2_000) : null
}

function statusCodeFrom(value: unknown): number | null {
  const numeric = Number(value)
  return Number.isInteger(numeric) && numeric >= 100 && numeric <= 599
    ? numeric
    : null
}

export function classifyAdminAccountVendorResult(
  operation: AdminAccountDestructiveOperation,
  result: unknown,
): ClassifiedAdminAccountVendorResult {
  const response = (
    result && typeof result === 'object'
      ? result
      : {}
  ) as {
    success?: unknown
    statusCode?: unknown
    message?: unknown
  }
  const statusCode = statusCodeFrom(response.statusCode)
  const message = boundedVendorMessage(response.message)

  if (response.success === true) {
    return { outcome: 'succeeded', statusCode, message }
  }
  if (operation === 'delete' && statusCode === 404) {
    return { outcome: 'already_absent', statusCode, message }
  }
  if (statusCode === 408) {
    return { outcome: 'ambiguous', statusCode, message }
  }
  if (statusCode != null && statusCode >= 400 && statusCode < 500) {
    return { outcome: 'failed', statusCode, message }
  }
  return { outcome: 'ambiguous', statusCode, message }
}

export function classifyAdminAccountVendorError(
  error: unknown,
): ClassifiedAdminAccountVendorResult {
  const message = boundedVendorMessage(
    error instanceof Error ? error.message : error,
  )
  return {
    outcome: 'ambiguous',
    statusCode: null,
    message: message ?? 'Vendor call threw before a conclusive response',
  }
}

function operationFromRow(
  row: Record<string, unknown>,
): AdminAccountDestructiveOperationRecord {
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    operation: row.operation as AdminAccountDestructiveOperation,
    vendorTarget: String(row.vendor_target),
    vendorAction: (
      row.vendor_action === 'disable' || row.vendor_action === 'delete'
        ? row.vendor_action
        : null
    ),
    vendorOutcome: row.vendor_outcome as AdminAccountVendorOutcome,
    vendorStatusCode: statusCodeFrom(row.vendor_status_code),
    vendorMessage: nullableString(row.vendor_message),
    localOutcome: row.local_outcome as AdminAccountLocalOutcome,
    forceRequested: row.force_requested === true,
    vendorOutcomeOverrideConfirmed:
      row.vendor_override_confirmed_at != null,
  }
}

function inputIsSafe(
  input: PrepareExactAdminAccountOperationInput,
  state: ExactAccountState,
): boolean {
  const target = input.vendorAccountId
  const identity = input.identity
  return (
    input.resolvedProvider === 'volumetrica'
    && (input.operation === 'cancel' || input.operation === 'delete')
    && (
      (input.operation === 'cancel'
        && (input.vendorAction === null || input.vendorAction === 'disable'))
      || (input.operation === 'delete' && input.vendorAction === 'delete')
    )
    && state.id.trim().length > 0
    && state.userId.trim().length > 0
    && state.status.trim().length > 0
    && state.accountType.trim().length > 0
    && Number.isFinite(state.accountSize)
    && state.accountSize > 0
    && identity.accountId === state.id
    && identity.expectedUserId === state.userId
    && identity.expectedProvider === state.provider
    && identity.expectedVolumetricaAccountId
      === state.volumetricaAccountId
    && identity.expectedExternalAccountId === state.externalAccountId
    && identity.expectedExternalUserId === state.externalUserId
    && target.length > 0
    && target === target.trim()
    && target === state.volumetricaAccountId
    && !/^pending(?:$|[:_-])/i.test(target)
    && !/^(tradesea|wealthcharts)\s*:/i.test(target)
    && input.adminId.trim().length > 0
    && input.adminEmail.trim().length > 0
    && input.reason.trim().length > 0
    && input.localDispositionNote.trim().length > 0
  )
}

async function acquireExactOperationLocks(
  client: QueryClient,
  accountId: string,
  vendorTarget?: string,
): Promise<void> {
  await client.query(
    `SELECT pg_catalog.pg_advisory_xact_lock(
       pg_catalog.hashtextextended(
         'admin-account-destructive:' || $1::text,
         0
       )
     )`,
    [accountId],
  )
  if (vendorTarget) {
    await client.query(
      `SELECT pg_catalog.pg_advisory_xact_lock(
         pg_catalog.hashtextextended(
           'admin-account-destructive-vendor:'
             || LOWER(BTRIM($1::text) COLLATE "C"),
           0
         )
       )`,
      [vendorTarget],
    )
  }
}

async function rollbackQuietly(
  client: QueryClient,
): Promise<boolean> {
  try {
    await client.query('ROLLBACK')
    return false
  } catch {
    return true
  }
}

const EXACT_ACCOUNT_SELECT = `
  SELECT candidate.*
    FROM accounts AS candidate
   WHERE candidate.id = $1
     AND candidate.user_id = $2
     AND candidate.provider IS NOT DISTINCT FROM $3::text
     AND candidate.volumetrica_account_id IS NOT DISTINCT FROM $4::text
     AND candidate.external_account_id IS NOT DISTINCT FROM $5::text
     AND candidate.external_user_id IS NOT DISTINCT FROM $6::text
     AND candidate.status = $7
     AND candidate.account_type = $8
     AND candidate.account_size = $9
     AND candidate.billing_style IS NOT DISTINCT FROM $10::text
     AND candidate.account_style IS NOT DISTINCT FROM $11::text
     AND candidate.funded_eval_account_id IS NOT DISTINCT FROM $12::text
     AND candidate.provisioning_error IS NOT DISTINCT FROM $13::text
     AND date_trunc('milliseconds', candidate.cycle_started_at)
           IS NOT DISTINCT FROM $14::timestamptz
     AND date_trunc('milliseconds', candidate.split_basis_at)
           IS NOT DISTINCT FROM $15::timestamptz
     AND date_trunc(
           'milliseconds',
           candidate.created_at AT TIME ZONE 'UTC'
         ) IS NOT DISTINCT FROM $16::timestamptz
     AND date_trunc(
           'milliseconds',
           candidate.updated_at AT TIME ZONE 'UTC'
         ) IS NOT DISTINCT FROM $17::timestamptz
     AND (
       candidate.provider IS NULL
       OR (
         candidate.provider = BTRIM(candidate.provider)
         AND LOWER(candidate.provider) = 'volumetrica'
       )
     )
     AND NULLIF(BTRIM(candidate.external_account_id), '') IS NULL
     AND NULLIF(BTRIM(candidate.external_user_id), '') IS NULL
     AND NULLIF(BTRIM(candidate.volumetrica_account_id), '') IS NOT NULL
     AND candidate.volumetrica_account_id =
           BTRIM(candidate.volumetrica_account_id)
     AND LOWER(candidate.volumetrica_account_id)
           NOT LIKE 'pending%'
     AND LOWER(candidate.volumetrica_account_id)
           !~ '^(tradesea|wealthcharts)[[:space:]]*:'
   FOR UPDATE
`

function exactAccountParams(state: ExactAccountState): unknown[] {
  return [
    state.id,
    state.userId,
    state.provider,
    state.volumetricaAccountId,
    state.externalAccountId,
    state.externalUserId,
    state.status,
    state.accountType,
    state.accountSize,
    state.billingStyle,
    state.accountStyle,
    state.fundedEvalAccountId,
    state.provisioningError,
    state.cycleStartedAt,
    state.splitBasisAt,
    state.createdAt,
    state.updatedAt,
  ]
}

async function uniqueVendorOwner(
  client: QueryClient,
  accountId: string,
  vendorTarget: string,
): Promise<boolean> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS owner_count,
            COUNT(*) FILTER (WHERE id = $1)::int AS expected_count
       FROM accounts
      WHERE (
              LOWER(
                BTRIM(volumetrica_account_id::text)
                COLLATE "C"
              )
            ) = (
              LOWER(BTRIM($2::text) COLLATE "C")
            )
        AND NULLIF(
              BTRIM(volumetrica_account_id::text),
              ''
            ) IS NOT NULL`,
    [accountId, vendorTarget],
  )
  return (
    Number(result.rows[0]?.owner_count) === 1
    && Number(result.rows[0]?.expected_count) === 1
  )
}

async function tradeCountFor(
  client: QueryClient,
  accountId: string,
): Promise<number> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS trade_count
       FROM trades
      WHERE account_id = $1`,
    [accountId],
  )
  return Number(result.rows[0]?.trade_count ?? 0)
}

function protectedFundedWithTrades(
  state: ExactAccountState,
  tradeCount: number,
  operation: AdminAccountDestructiveOperation,
): boolean {
  return (
    state.accountType === 'funded'
    && tradeCount > 0
    && (operation === 'delete' || state.status === 'active')
  )
}

export async function prepareExactAdminAccountOperationStrict(
  input: PrepareExactAdminAccountOperationInput,
): Promise<PrepareExactAdminAccountOperationResult> {
  const state = exactStateFromAccount(input.account)
  if (!inputIsSafe(input, state)) {
    return {
      kind: 'identity_conflict',
      code: 'operation_state_invalid',
    }
  }
  if (
    input.operation === 'delete'
    && state.status !== 'disabled'
    && state.status !== 'failed'
  ) {
    return {
      kind: 'identity_conflict',
      code: 'operation_state_invalid',
    }
  }

  await ensureSchemaStrict()
  const client: QueryClient = await sql.connect()
  let transactionOpen = false
  let discardClient = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    await client.query("SET LOCAL lock_timeout = '10s'")
    await acquireExactOperationLocks(
      client,
      state.id,
      input.vendorAccountId,
    )

    const locked = await client.query(
      EXACT_ACCOUNT_SELECT,
      exactAccountParams(state),
    )
    if (locked.rows.length !== 1) {
      await client.query('ROLLBACK')
      transactionOpen = false
      return {
        kind: 'identity_conflict',
        code: 'account_identity_changed',
      }
    }
    if (!await uniqueVendorOwner(client, state.id, input.vendorAccountId)) {
      await client.query('ROLLBACK')
      transactionOpen = false
      return {
        kind: 'identity_conflict',
        code: 'vendor_target_ambiguous',
      }
    }

    const open = await client.query(
      `SELECT *
         FROM admin_account_destructive_operations
        WHERE (
          account_id = $1
          OR (
            provider = 'volumetrica'
            AND LOWER(BTRIM(vendor_target) COLLATE "C")
                  = LOWER(BTRIM($2::text) COLLATE "C")
          )
        )
          AND local_outcome IN (
            'pending',
            'needs_review',
            'conflict_after_vendor'
          )
        ORDER BY created_at
        FOR UPDATE`,
      [state.id, input.vendorAccountId],
    )
    if (open.rows.length > 0) {
      if (open.rows.length !== 1) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return {
          kind: 'identity_conflict',
          code: 'vendor_target_ambiguous',
        }
      }
      let existing = operationFromRow(open.rows[0])
      if (
        existing.accountId !== state.id
        || existing.operation !== input.operation
        || existing.vendorTarget.toLowerCase()
          !== input.vendorAccountId.toLowerCase()
      ) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return existing.localOutcome === 'pending'
          ? {
              kind: 'operation_in_progress',
              operationId: existing.id,
            }
          : {
              kind: 'needs_review',
              operationId: existing.id,
              code: existing.localOutcome,
            }
      }
      if (existing.localOutcome !== 'pending') {
        await client.query('ROLLBACK')
        transactionOpen = false
        return {
          kind: 'needs_review',
          operationId: existing.id,
          code: existing.localOutcome,
        }
      }
      if (existing.vendorOutcome === 'pending') {
        await client.query('ROLLBACK')
        transactionOpen = false
        return {
          kind: 'operation_in_progress',
          operationId: existing.id,
        }
      }
      if (
        input.force
        && (
          !existing.forceRequested
          || (
            existing.vendorOutcome === 'ambiguous'
            && !existing.vendorOutcomeOverrideConfirmed
          )
        )
      ) {
        const forceConfirmed = await client.query(
          `UPDATE admin_account_destructive_operations
              SET force_requested = TRUE,
                  force_confirmed_by = CASE
                    WHEN NOT force_requested THEN $2
                    ELSE force_confirmed_by
                  END,
                  force_confirmed_email = CASE
                    WHEN NOT force_requested THEN $3
                    ELSE force_confirmed_email
                  END,
                  force_confirmed_at = CASE
                    WHEN NOT force_requested THEN NOW()
                    ELSE force_confirmed_at
                  END,
                  vendor_override_confirmed_by = CASE
                    WHEN vendor_outcome = 'ambiguous' THEN $2
                    ELSE vendor_override_confirmed_by
                  END,
                  vendor_override_confirmed_email = CASE
                    WHEN vendor_outcome = 'ambiguous' THEN $3
                    ELSE vendor_override_confirmed_email
                  END,
                  vendor_override_confirmed_at = CASE
                    WHEN vendor_outcome = 'ambiguous' THEN NOW()
                    ELSE vendor_override_confirmed_at
                  END
            WHERE id = $1
              AND local_outcome = 'pending'
          RETURNING *`,
          [existing.id, input.adminId, input.adminEmail],
        )
        if (forceConfirmed.rows.length !== 1) {
          throw new Error('admin_account_force_confirmation_conflict')
        }
        existing = operationFromRow(forceConfirmed.rows[0])
      }
      await client.query('COMMIT')
      transactionOpen = false
      return { kind: 'resume', operation: existing }
    }

    const tradeCount = await tradeCountFor(client, state.id)
    if (
      !input.force
      && protectedFundedWithTrades(state, tradeCount, input.operation)
    ) {
      await client.query('ROLLBACK')
      transactionOpen = false
      return { kind: 'requires_force', tradeCount }
    }

    const operationId = `aado_${crypto.randomUUID()}`
    const vendorOutcome: AdminAccountVendorOutcome =
      input.vendorAction == null ? 'not_requested' : 'pending'
    const inserted = await client.query(
      `INSERT INTO admin_account_destructive_operations (
         id, account_id, user_id, provider, operation,
         admin_user_id, admin_email, reason,
         force_requested, force_confirmed_by, force_confirmed_email,
         force_confirmed_at, vendor_target, vendor_action, vendor_outcome,
         local_outcome, trade_count, account_state_before,
         local_disposition_note, prepared_at, created_at
       )
       VALUES (
         $1, $2, $3, 'volumetrica', $4,
         $5, $6, $7,
         $8, $9, $10, CASE WHEN $8 THEN NOW() ELSE NULL END,
         $11, $12, $13,
         'pending', $14, $15::jsonb, $16, NOW(), NOW()
       )
       RETURNING *`,
      [
        operationId,
        state.id,
        state.userId,
        input.operation,
        input.adminId,
        input.adminEmail,
        input.reason,
        input.force,
        input.force ? input.adminId : null,
        input.force ? input.adminEmail : null,
        input.vendorAccountId,
        input.vendorAction,
        vendorOutcome,
        tradeCount,
        JSON.stringify(state),
        input.localDispositionNote,
      ],
    )
    await client.query('COMMIT')
    transactionOpen = false
    return {
      kind: 'prepared',
      operation: operationFromRow(inserted.rows[0]),
    }
  } catch (error) {
    if (transactionOpen) {
      discardClient = await rollbackQuietly(client)
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}

export async function recordAdminAccountVendorOutcomeStrict(input: {
  operationId: string
  result: ClassifiedAdminAccountVendorResult
}): Promise<AdminAccountDestructiveOperationRecord> {
  if (!input.operationId.trim()) {
    throw new Error('admin_account_operation_id_required')
  }
  await ensureSchemaStrict()
  const client: QueryClient = await sql.connect()
  let transactionOpen = false
  let discardClient = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    await client.query("SET LOCAL lock_timeout = '10s'")
    const locked = await client.query(
      `SELECT *
         FROM admin_account_destructive_operations
        WHERE id = $1
        FOR UPDATE`,
      [input.operationId],
    )
    if (locked.rows.length !== 1) {
      throw new Error('admin_account_operation_not_found')
    }
    const current = operationFromRow(locked.rows[0])
    if (current.localOutcome !== 'pending') {
      throw new Error('admin_account_operation_already_finalized')
    }
    if (current.vendorOutcome !== 'pending') {
      if (
        current.vendorOutcome === input.result.outcome
        && current.vendorStatusCode === input.result.statusCode
        && current.vendorMessage === input.result.message
      ) {
        await client.query('COMMIT')
        transactionOpen = false
        return current
      }
      throw new Error('admin_account_vendor_outcome_already_recorded')
    }
    const updated = await client.query(
      `UPDATE admin_account_destructive_operations
          SET vendor_outcome = $2,
              vendor_status_code = $3,
              vendor_message = $4,
              vendor_recorded_at = NOW()
        WHERE id = $1
          AND vendor_outcome = 'pending'
          AND local_outcome = 'pending'
      RETURNING *`,
      [
        input.operationId,
        input.result.outcome,
        input.result.statusCode,
        input.result.message,
      ],
    )
    if (updated.rows.length !== 1) {
      throw new Error('admin_account_vendor_outcome_conflict')
    }
    await client.query('COMMIT')
    transactionOpen = false
    return operationFromRow(updated.rows[0])
  } catch (error) {
    if (transactionOpen) {
      discardClient = await rollbackQuietly(client)
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}

async function terminalizeWithoutLocalMutation(
  client: QueryClient,
  operationId: string,
  outcome: 'rejected' | 'needs_review' | 'conflict_after_vendor',
  failureCode: string,
  tradeCount: number | null = null,
): Promise<void> {
  const updated = await client.query(
    `UPDATE admin_account_destructive_operations
        SET local_outcome = $2,
            failure_code = $3,
            trade_count = COALESCE($4, trade_count),
            finalized_at = NOW()
      WHERE id = $1
        AND local_outcome = 'pending'
    RETURNING id`,
    [operationId, outcome, failureCode, tradeCount],
  )
  if (updated.rows.length !== 1) {
    throw new Error('admin_account_operation_finalize_conflict')
  }
}

export async function finalizeExactAdminAccountOperationStrict(
  operationId: string,
): Promise<FinalizeExactAdminAccountOperationResult> {
  if (!operationId.trim()) {
    throw new Error('admin_account_operation_id_required')
  }
  await ensureSchemaStrict()
  const client: QueryClient = await sql.connect()
  let transactionOpen = false
  let discardClient = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    await client.query("SET LOCAL lock_timeout = '10s'")
    const operationKey = await client.query(
      `SELECT account_id, vendor_target
         FROM admin_account_destructive_operations
        WHERE id = $1`,
      [operationId],
    )
    if (operationKey.rows.length !== 1) {
      throw new Error('admin_account_operation_not_found')
    }
    await acquireExactOperationLocks(
      client,
      String(operationKey.rows[0].account_id),
      String(operationKey.rows[0].vendor_target),
    )
    const lockedOperation = await client.query(
      `SELECT *
         FROM admin_account_destructive_operations
        WHERE id = $1
        FOR UPDATE`,
      [operationId],
    )
    if (lockedOperation.rows.length !== 1) {
      throw new Error('admin_account_operation_not_found')
    }
    const operation = operationFromRow(lockedOperation.rows[0])
    if (operation.localOutcome === 'applied') {
      const after = exactStateFromJson(
        lockedOperation.rows[0].account_state_after,
      )
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'applied',
        operationId,
        replay: true,
        account: {
          id: after.id,
          userId: after.userId,
          status: after.status,
          provider: after.provider,
          volumetricaAccountId: after.volumetricaAccountId,
          externalAccountId: after.externalAccountId,
          externalUserId: after.externalUserId,
          provisioningError: after.provisioningError,
        },
      }
    }
    if (
      operation.localOutcome === 'needs_review'
      || operation.localOutcome === 'conflict_after_vendor'
    ) {
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'needs_review',
        operationId,
        code: operation.localOutcome,
        vendorOutcome: operation.vendorOutcome,
      }
    }
    if (operation.localOutcome === 'rejected') {
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'vendor_rejected',
        operationId,
        vendorOutcome: 'failed',
      }
    }
    if (operation.vendorOutcome === 'pending') {
      await client.query('COMMIT')
      transactionOpen = false
      return { kind: 'vendor_pending', operationId }
    }

    if (operation.operation === 'delete') {
      if (operation.vendorOutcome === 'ambiguous') {
        await terminalizeWithoutLocalMutation(
          client,
          operationId,
          'needs_review',
          'vendor_delete_ambiguous',
        )
        await client.query('COMMIT')
        transactionOpen = false
        return {
          kind: 'needs_review',
          operationId,
          code: 'vendor_delete_ambiguous',
          vendorOutcome: operation.vendorOutcome,
        }
      }
      if (
        operation.vendorOutcome !== 'succeeded'
        && operation.vendorOutcome !== 'already_absent'
      ) {
        await terminalizeWithoutLocalMutation(
          client,
          operationId,
          'rejected',
          'vendor_delete_rejected',
        )
        await client.query('COMMIT')
        transactionOpen = false
        return {
          kind: 'vendor_rejected',
          operationId,
          vendorOutcome: 'failed',
        }
      }
    } else if (operation.vendorOutcome === 'failed') {
      await terminalizeWithoutLocalMutation(
        client,
        operationId,
        'rejected',
        'vendor_disable_rejected',
      )
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'vendor_rejected',
        operationId,
        vendorOutcome: 'failed',
      }
    } else if (
      operation.vendorOutcome === 'ambiguous'
      && !operation.vendorOutcomeOverrideConfirmed
    ) {
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'requires_force',
        operationId,
        reason: 'vendor_ambiguous',
        tradeCount: lockedOperation.rows[0].trade_count == null
          ? null
          : Number(lockedOperation.rows[0].trade_count),
        vendorOutcome: operation.vendorOutcome,
      }
    }

    const state = exactStateFromJson(
      lockedOperation.rows[0].account_state_before,
    )
    const lockedAccount = await client.query(
      EXACT_ACCOUNT_SELECT,
      exactAccountParams(state),
    )
    const targetStillUnique = lockedAccount.rows.length === 1
      && await uniqueVendorOwner(client, state.id, operation.vendorTarget)
    if (!targetStillUnique) {
      const afterVendor = (
        operation.vendorOutcome === 'succeeded'
        || operation.vendorOutcome === 'already_absent'
        || operation.vendorOutcome === 'ambiguous'
      )
      await terminalizeWithoutLocalMutation(
        client,
        operationId,
        afterVendor ? 'conflict_after_vendor' : 'rejected',
        'account_identity_changed_before_local_tombstone',
      )
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'identity_conflict',
        operationId,
        afterVendor,
      }
    }

    const tradeCount = await tradeCountFor(client, state.id)
    if (
      !operation.forceRequested
      && protectedFundedWithTrades(
        state,
        tradeCount,
        operation.operation,
      )
    ) {
      await client.query(
        `UPDATE admin_account_destructive_operations
            SET trade_count = $2
          WHERE id = $1`,
        [operationId, tradeCount],
      )
      await client.query('COMMIT')
      transactionOpen = false
      return {
        kind: 'requires_force',
        operationId,
        reason: 'trade_guard',
        tradeCount,
        vendorOutcome: operation.vendorOutcome,
      }
    }

    const disposition = String(
      lockedOperation.rows[0].local_disposition_note,
    )
    const updated = await client.query(
      `UPDATE accounts AS candidate
          SET status = 'cancelled',
              provisioning_error = $18,
              updated_at = NOW()
        WHERE candidate.id = $1
          AND candidate.user_id = $2
          AND candidate.provider IS NOT DISTINCT FROM $3::text
          AND candidate.volumetrica_account_id
                IS NOT DISTINCT FROM $4::text
          AND candidate.external_account_id
                IS NOT DISTINCT FROM $5::text
          AND candidate.external_user_id
                IS NOT DISTINCT FROM $6::text
          AND candidate.status = $7
          AND candidate.account_type = $8
          AND candidate.account_size = $9
          AND candidate.billing_style IS NOT DISTINCT FROM $10::text
          AND candidate.account_style IS NOT DISTINCT FROM $11::text
          AND candidate.funded_eval_account_id
                IS NOT DISTINCT FROM $12::text
          AND candidate.provisioning_error
                IS NOT DISTINCT FROM $13::text
          AND date_trunc('milliseconds', candidate.cycle_started_at)
                IS NOT DISTINCT FROM $14::timestamptz
          AND date_trunc('milliseconds', candidate.split_basis_at)
                IS NOT DISTINCT FROM $15::timestamptz
          AND date_trunc(
                'milliseconds',
                candidate.created_at AT TIME ZONE 'UTC'
              ) IS NOT DISTINCT FROM $16::timestamptz
          AND date_trunc(
                'milliseconds',
                candidate.updated_at AT TIME ZONE 'UTC'
              ) IS NOT DISTINCT FROM $17::timestamptz
      RETURNING candidate.*`,
      [...exactAccountParams(state), disposition],
    )
    if (updated.rows.length !== 1) {
      throw new Error('admin_account_exact_tombstone_conflict')
    }
    const after: ExactAccountState = {
      ...state,
      status: 'cancelled',
      provisioningError: disposition,
      updatedAt: isoOrNull(updated.rows[0].updated_at)!,
    }
    const lifetimeUpdated = await client.query(
      `UPDATE admin_account_destructive_operations
          SET local_outcome = 'applied',
              failure_code = NULL,
              trade_count = $2,
              account_state_after = $3::jsonb,
              finalized_at = NOW()
        WHERE id = $1
          AND local_outcome = 'pending'
      RETURNING id`,
      [operationId, tradeCount, JSON.stringify(after)],
    )
    if (lifetimeUpdated.rows.length !== 1) {
      throw new Error('admin_account_lifetime_audit_conflict')
    }
    const webhookPayload = {
      operationId,
      operation: operation.operation,
      provider: 'volumetrica',
      vendorTarget: operation.vendorTarget,
      vendorAction: operation.vendorAction,
      vendorOutcome: operation.vendorOutcome,
      vendorStatusCode: operation.vendorStatusCode,
      vendorMessage: operation.vendorMessage,
      forced: operation.forceRequested,
      forceConfirmedBy: lockedOperation.rows[0].force_confirmed_by,
      forceConfirmedEmail:
        lockedOperation.rows[0].force_confirmed_email,
      vendorOutcomeOverrideConfirmed:
        operation.vendorOutcomeOverrideConfirmed,
      admin: lockedOperation.rows[0].admin_email,
      adminId: lockedOperation.rows[0].admin_user_id,
      vendorOverrideConfirmedBy:
        lockedOperation.rows[0].vendor_override_confirmed_by,
      vendorOverrideConfirmedEmail:
        lockedOperation.rows[0].vendor_override_confirmed_email,
      reason: lockedOperation.rows[0].reason,
      accountType: state.accountType,
      accountSize: state.accountSize,
      billingStyle: state.billingStyle,
      accountStyle: state.accountStyle,
      fundedEvalAccountId: state.fundedEvalAccountId,
      tradeCount,
      disposition,
    }
    await client.query(
      `INSERT INTO webhook_logs (
         id, source, entity_id, entity_type, status_before, status_after,
         payload, processed, created_at
       )
       VALUES (
         $1, $2, $3, 'account', $4, 'cancelled',
         $5::jsonb, TRUE, NOW()
       )`,
      [
        operationId,
        operation.operation === 'cancel'
          ? 'admin-cancel-account'
          : 'admin-delete-tombstone',
        state.id,
        state.status,
        JSON.stringify(webhookPayload),
      ],
    )
    await client.query('COMMIT')
    transactionOpen = false
    return {
      kind: 'applied',
      operationId,
      replay: false,
      account: {
        id: String(updated.rows[0].id),
        userId: String(updated.rows[0].user_id),
        status: String(updated.rows[0].status),
        provider: nullableString(updated.rows[0].provider),
        volumetricaAccountId:
          nullableString(updated.rows[0].volumetrica_account_id),
        externalAccountId:
          nullableString(updated.rows[0].external_account_id),
        externalUserId:
          nullableString(updated.rows[0].external_user_id),
        provisioningError:
          nullableString(updated.rows[0].provisioning_error),
      },
    }
  } catch (error) {
    if (transactionOpen) {
      discardClient = await rollbackQuietly(client)
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}
