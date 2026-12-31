import { sql } from '@vercel/postgres'
import { randomUUID } from 'node:crypto'
import {
  ensureSchemaStrict,
  getAccountByIdStrict,
  getUserById,
  getAccountsByUserIdStrict,
  logWebhook,
  recordCaseFreezeAction,
  reserveCaseFreezePauseAction,
  finishCaseFreezePauseAction,
  listUnrevertedCaseFreezeActions,
  claimCaseFreezeActionsForRelease,
  releaseCaseFreezeActionClaims,
  completeCaseFreezeActionsForRelease,
  recordStaleCaseFreezeReleaseCompletion,
  type Account,
} from '@/lib/db'
import { changeAccountStatus, enableAccount, getAccount, AccountStatus } from '@/lib/volumetrica'
import {
  modifyWcAccountWithLeaseHeld,
  getWcAccount,
  applyWcAccountChangesWithLeaseHeld,
} from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { ACCOUNT_STATUS } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import {
  finalizeCaseVendorRelease,
  getCaseVendorAuthoritySnapshot,
  refreshHeldCaseVendorTargets,
  reserveCaseVendorAuthority,
  type CaseVendorAuthoritySnapshot,
  type ReserveCaseVendorAuthorityResult,
} from '@/lib/case-vendor-hold-ledger'
import { canFinalizeTradeseaCaseRelease } from '@/lib/tradesea-release-policy'

const TERMINAL_STATUSES: string[] = [
  ACCOUNT_STATUS.CANCELLED,
  ACCOUNT_STATUS.FAILED,
  ACCOUNT_STATUS.DISABLED,
  ACCOUNT_STATUS.UPGRADED,
  ACCOUNT_STATUS.PROVISIONING_FAILED,
]

const REENABLE_LOCAL_STATUSES: string[] = [
  ACCOUNT_STATUS.ACTIVE,
  ACCOUNT_STATUS.AWAITING_AGREEMENT,
]

const WC_HELD_STATUSES = ['disabled', 'admin only', 'done for the day']

type PauseKind = 'vol_paused' | 'wc_disabled' | 'rithmic_inactive'
const PAUSE_ACTIONS: string[] = ['vol_paused', 'wc_disabled', 'rithmic_inactive']
const SYNCHRONOUS_PAUSE_ACTIONS: string[] = ['vol_paused', 'wc_disabled']

const ACTION_CLAIM_LEASE_MS = 30 * 60 * 1000
const AUTHORITY_RETRY_LIMIT = 5

export interface VendorAction {
  accountId: string
  provider: string
  vendorAccountId: string
  vendorAction: PauseKind
}

export interface VendorFailure {
  accountId: string
  provider: string
  vendorAccountId: string | null
  vendorError: string
}

export interface FreezeResult {

  frozen: boolean

  alreadyFrozen: boolean
  actions: VendorAction[]
  failures: VendorFailure[]
  notes: Array<{ accountId: string; provider: string; note: string }>
  skipped: Array<{ accountId: string; status: string }>
  caseFrozenAt: string
  caseGeneration: number
  tradeseaHoldCount: number
  tradeseaOperationCount: number
  tradeseaReviewCount: number
}

export interface UnfreezeResult {
  ok: boolean
  frozen: boolean
  reverted: VendorAction[]
  revertFailures: VendorFailure[]
  revertNotes: Array<{ accountId: string; provider: string; note: string }>

  auditTrailMissing?: boolean

  alreadyUnfrozen?: boolean

  nonTerminalAccounts?: Array<{ id: string; provider: string; status: string }>

  releasePending?: boolean

  releaseFinalizationBlocked?: boolean

  retryRequired?: boolean
  releaseGeneration?: number
  unfreezeToken?: string

  legacyTradeseaActions?: Array<{
    id: number | null
    accountId: string
    vendorAccountId: string | null
  }>

  malformedActions?: Array<{
    id: number
    accountId: string | null
    vendor: string | null
    vendorAccountId: string | null
    action: string | null
  }>
}

export interface VendorPauseResult {
  actions: VendorAction[]
  failures: VendorFailure[]
  notes: Array<{ accountId: string; provider: string; note: string }>
  skipped: Array<{ accountId: string; status: string }>
}

interface HeldCaseAuthority {
  snapshot: CaseVendorAuthoritySnapshot
  reservation: ReserveCaseVendorAuthorityResult
  newlyFrozen: boolean
}

interface ReleasedCaseAuthority {
  snapshot: CaseVendorAuthoritySnapshot
  reservation: ReserveCaseVendorAuthorityResult
}

async function reserveHeldCaseAuthority(input: {
  userId: string
  reason: string | null
  markVendorPending: boolean
}): Promise<HeldCaseAuthority> {
  for (let attempt = 0; attempt < AUTHORITY_RETRY_LIMIT; attempt++) {
    const before = await getCaseVendorAuthoritySnapshot(input.userId)
    if (!before) throw new Error('Case-freeze user not found')
    const reservation = await reserveCaseVendorAuthority({
      userId: input.userId,
      desiredState: 'held',
      expectedGeneration: before.generation,
      unfreezeToken: null,
      reason: input.reason,
      markVendorPending: input.markVendorPending,
    })
    if (reservation.disposition === 'missing') {
      throw new Error('Case-freeze user not found')
    }
    if (reservation.disposition === 'conflict') continue
    if (
      reservation.disposition !== 'transitioned'
      && reservation.disposition !== 'idempotent'
    ) {
      throw new Error(
        `Unexpected held authority disposition: ${reservation.disposition}`,
      )
    }
    const after = await getCaseVendorAuthoritySnapshot(input.userId)
    if (
      !after
      || after.caseFrozenAt == null
      || after.unfreezeToken != null
      || after.generation !== reservation.generation
    ) {
      continue
    }

    const refreshed = await refreshHeldCaseVendorTargets(input.userId)
    if (!refreshed || refreshed.generation !== after.generation) continue
    return {
      snapshot: after,
      reservation: {
        ...refreshed,
        holdCount: Math.max(reservation.holdCount, refreshed.holdCount),
        operationCount:
          reservation.operationCount + refreshed.operationCount,
        reviewCount: Math.max(
          reservation.reviewCount,
          refreshed.reviewCount,
        ),
      },

      newlyFrozen:
        reservation.disposition === 'transitioned'
        && before.caseFrozenAt == null,
    }
  }
  throw new Error('Case-freeze authority changed repeatedly; re-run to retry')
}

async function reserveReleasedCaseAuthority(
  userId: string,
): Promise<ReleasedCaseAuthority | null> {
  const initial = await getCaseVendorAuthoritySnapshot(userId)
  if (!initial) throw new Error('Case-freeze user not found')
  if (initial.caseFrozenAt == null) return null

  const initialGeneration = initial.generation
  let token =
    initial.unfreezeToken
    ?? `case_release_${randomUUID()}`

  for (let attempt = 0; attempt < AUTHORITY_RETRY_LIMIT; attempt++) {
    const before =
      attempt === 0
        ? initial
        : await getCaseVendorAuthoritySnapshot(userId)
    if (!before) throw new Error('Case-freeze user not found')
    if (before.caseFrozenAt == null) return null

    if (before.unfreezeToken) {
      token = before.unfreezeToken
    } else if (before.generation !== initialGeneration) {

      throw new Error(
        'Case authority advanced to a newer hold while release was starting',
      )
    }

    const reservation = await reserveCaseVendorAuthority({
      userId,
      desiredState: 'released',
      expectedGeneration: before.generation,
      unfreezeToken: token,
      markVendorPending: false,
    })
    if (reservation.disposition === 'missing') {
      throw new Error('Case-freeze user not found')
    }
    if (reservation.disposition === 'already_released') return null
    if (reservation.disposition === 'conflict') continue
    if (
      reservation.disposition !== 'transitioned'
      && reservation.disposition !== 'idempotent'
    ) {
      throw new Error(
        `Unexpected release authority disposition: ${reservation.disposition}`,
      )
    }

    const after = await getCaseVendorAuthoritySnapshot(userId)
    if (
      !after
      || after.caseFrozenAt == null
      || after.generation !== reservation.generation
      || after.unfreezeToken !== token
    ) {
      continue
    }
    return { snapshot: after, reservation }
  }
  throw new Error('Case release authority changed repeatedly; re-run to retry')
}

export async function freezeUserForCase(
  userId: string,
  opts: { reason?: string; actor: string; retryVendorPauses?: boolean; deferVendorPauses?: boolean },
): Promise<FreezeResult> {
  await ensureSchemaStrict()
  const actor = opts.actor
  const reasonClamped = typeof opts.reason === 'string' && opts.reason.trim()
    ? opts.reason.trim().slice(0, 1000)
    : null

  const authority = await reserveHeldCaseAuthority({
    userId,
    reason: reasonClamped,
    markVendorPending: opts.deferVendorPauses === true,
  })
  const alreadyFrozen = !authority.newlyFrozen
  const frozenAt =
    authority.snapshot.caseFrozenAt
    ?? new Date().toISOString()
  const common = {
    caseFrozenAt: frozenAt,
    caseGeneration: authority.snapshot.generation,
    tradeseaHoldCount: authority.reservation.holdCount,
    tradeseaOperationCount: authority.reservation.operationCount,
    tradeseaReviewCount: authority.reservation.reviewCount,
  }

  if (opts.deferVendorPauses) {
    return {
      frozen: true,
      alreadyFrozen,
      actions: [],
      failures: [],
      notes: [],
      skipped: [],
      ...common,
    }
  }

  if (alreadyFrozen && !opts.retryVendorPauses) {
    return {
      frozen: true,
      alreadyFrozen: true,
      actions: [],
      failures: [],
      notes: [],
      skipped: [],
      ...common,
    }
  }

  const result = await applyVendorPausesForCase(userId, {
    actor,
    reason: reasonClamped,
    caseGeneration: authority.snapshot.generation,
  })
  return { frozen: true, alreadyFrozen, ...result, ...common }
}

export async function applyVendorPausesForCase(
  userId: string,
  opts: {
    actor: string
    reason: string | null
    caseGeneration: number
  },
): Promise<VendorPauseResult> {
  await ensureSchemaStrict()
  const actor = opts.actor
  const reasonClamped = opts.reason
  const caseGeneration = opts.caseGeneration

  const authority = await getCaseVendorAuthoritySnapshot(userId)
  if (
    !authority
    || authority.caseFrozenAt == null
    || authority.unfreezeToken != null
    || authority.generation !== caseGeneration
  ) {
    throw new Error(
      'Case-freeze generation is no longer the current held authority',
    )
  }

  const accounts = await getAccountsByUserIdStrict(userId)
  const actions: VendorAction[] = []
  const failures: VendorFailure[] = []
  const notes: Array<{ accountId: string; provider: string; note: string }> = []
  const skipped: Array<{ accountId: string; status: string }> = []

  const logFreezeAction = (a: VendorAction) => logWebhook({
    source: 'case-freeze',
    entityId: userId,
    entityType: 'user',
    payload: { action: 'freeze', actor, reason: reasonClamped, incremental: true, actions: [a] },
    processed: true,
  })

  for (const account of accounts) {
    if (TERMINAL_STATUSES.includes(account.status)) {
      skipped.push({ accountId: account.id, status: account.status })
      continue
    }
    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      failures.push({
        accountId: account.id,
        provider: 'invalid',
        vendorAccountId: null,
        vendorError: `account provider attribution invalid (${providerResolution.reason}) — refusing vendor mutation`,
      })
      continue
    }
    const provider = providerResolution.provider

    if (provider === 'wealthcharts') {
      const vendorAccountId = account.externalAccountId ?? null
      if (!vendorAccountId) {
        notes.push({ accountId: account.id, provider, note: 'no vendor account id — nothing to pause' })
        continue
      }
      try {
        await withWealthchartsAccountMutationLease(vendorAccountId, async () => {

      let observed: string | null = null
      try {
        const cur = await getWcAccount(vendorAccountId)
        if (!cur.success) {
          failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: `WC status read failed (${cur.status}) — cannot verify pre-freeze state; re-run to retry` })
          return
        }
        observed = String((cur.data as any)?.status ?? '').toLowerCase() || null
      } catch (err: any) {
        failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: err?.message ?? 'WC status read threw' })
        return
      }

      const applyClaimToken = `case_apply_${randomUUID()}`
      const actionReservation = await reserveCaseFreezePauseAction({
        userId,
        caseGeneration,
        accountId: account.id,
        vendorAccountId,
        vendor: 'wealthcharts',
        action: 'wc_disabled',
        priorState: observed ?? 'unknown',
        applyClaimToken,
        leaseMs: ACTION_CLAIM_LEASE_MS,
      })
      if (actionReservation.disposition === 'applied') {
        notes.push({
          accountId: account.id,
          provider,
          note: 'pause already applied for this case generation',
        })
        return
      }
      if (actionReservation.disposition === 'in_progress') {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'pause apply is already in progress; the deferred marker remains until that bounded lease settles',
        })
        return
      }
      if (actionReservation.disposition === 'identity_conflict') {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'pause ledger target is bound to a different local account; manual review required',
        })
        return
      }
      if (
        actionReservation.disposition !== 'reserved'
        || actionReservation.rowId == null
      ) {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'case authority advanced before pause reservation; re-run only if the user is still frozen',
        })
        return
      }
      const rowId = actionReservation.rowId
      if (
        observed
        && WC_HELD_STATUSES.includes(observed)
        && !actionReservation.wasExisting
      ) {
        const closed = await finishCaseFreezePauseAction({
          rowId,
          applyClaimToken,
          outcome: 'not_needed',
        })
        if (!closed) {
          failures.push({
            accountId: account.id,
            provider,
            vendorAccountId,
            vendorError:
              'pre-held vendor state could not close its exact pause claim',
          })
          return
        }
        const note =
          `already disabled pre-freeze — no pause recorded (wc status=${observed})`
        notes.push({ accountId: account.id, provider, note })
        await recordCaseFreezeAction({
          userId,
          caseGeneration,
          accountId: account.id,
          vendorAccountId,
          vendor: provider,
          action: 'note',
          priorState: observed,
          note,
        })
        return
      }
      try {
        const res = await modifyWcAccountWithLeaseHeld(
          vendorAccountId,
          { accountStatus: 'disabled' },
        )
        if (res.success) {
          const recorded = await finishCaseFreezePauseAction({
            rowId,
            applyClaimToken,
            outcome: 'applied',
          })
          const a: VendorAction = { accountId: account.id, provider, vendorAccountId, vendorAction: 'wc_disabled' }
          actions.push(a)
          await logFreezeAction(a)
          if (!recorded) {
            failures.push({
              accountId: account.id,
              provider,
              vendorAccountId,
              vendorError:
                'pause landed after its apply claim was lost; release convergence must compensate before clearing the app gate',
            })
          }
        } else {
          await finishCaseFreezePauseAction({
            rowId,
            applyClaimToken,
            outcome: 'pause_failed',
          })
          failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: res.message || `WC disable failed (${res.status})` })
        }
      } catch (err: any) {

        failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: err?.message ?? 'WC disable threw' })
      }
        })
      } catch (err: any) {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            err?.message
            ?? 'WC account mutation lease failed before pause could be decided',
        })
      }
    } else if (provider === 'tradesea') {

      const vendorAccountId = account.externalAccountId ?? null
      if (!vendorAccountId) {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'TradeSea account has no stable external id, so signed containment cannot target it',
        })
      } else {
        notes.push({
          accountId: account.id,
          provider,
          note:
            `signed TradeSea hold reserved for generation ${caseGeneration}; ` +
            'the evidence worker owns dispatch and post-ACK settlement',
        })
      }
    } else {

      const vendorAccountId = account.volumetricaAccountId ?? null
      if (!vendorAccountId || vendorAccountId === 'pending') {
        notes.push({ accountId: account.id, provider, note: 'no vendor account id — nothing to pause' })
        continue
      }

      let volStatus: number
      try {
        const cur = await getAccount(vendorAccountId)
        if (!cur.success || !cur.data) {
          failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: `Vol status read failed (${cur.message || 'unknown'}) — cannot verify pre-freeze state; re-run to retry` })
          continue
        }
        volStatus = Number(cur.data.status)
      } catch (err: any) {
        failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: err?.message ?? 'Vol status read threw' })
        continue
      }
      const applyClaimToken = `case_apply_${randomUUID()}`
      const actionReservation = await reserveCaseFreezePauseAction({
        userId,
        caseGeneration,
        accountId: account.id,
        vendorAccountId,
        vendor: 'volumetrica',
        action: 'vol_paused',
        priorState: `enabled(${volStatus})`,
        applyClaimToken,
        leaseMs: ACTION_CLAIM_LEASE_MS,
      })
      if (actionReservation.disposition === 'applied') {
        notes.push({
          accountId: account.id,
          provider,
          note: 'pause already applied for this case generation',
        })
        continue
      }
      if (actionReservation.disposition === 'in_progress') {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'pause apply is already in progress; the deferred marker remains until that bounded lease settles',
        })
        continue
      }
      if (actionReservation.disposition === 'identity_conflict') {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'pause ledger target is bound to a different local account; manual review required',
        })
        continue
      }
      if (
        actionReservation.disposition !== 'reserved'
        || actionReservation.rowId == null
      ) {
        failures.push({
          accountId: account.id,
          provider,
          vendorAccountId,
          vendorError:
            'case authority advanced before pause reservation; re-run only if the user is still frozen',
        })
        continue
      }
      const rowId = actionReservation.rowId
      if (
        volStatus !== AccountStatus.ENABLED
        && !actionReservation.wasExisting
      ) {
        const closed = await finishCaseFreezePauseAction({
          rowId,
          applyClaimToken,
          outcome: 'not_needed',
        })
        if (!closed) {
          failures.push({
            accountId: account.id,
            provider,
            vendorAccountId,
            vendorError:
              'pre-held vendor state could not close its exact pause claim',
          })
          continue
        }
        const note =
          `already disabled pre-freeze — no pause recorded (vol status=${volStatus})`
        notes.push({ accountId: account.id, provider, note })
        await recordCaseFreezeAction({
          userId,
          caseGeneration,
          accountId: account.id,
          vendorAccountId,
          vendor: provider,
          action: 'note',
          priorState: `vol:${volStatus}`,
          note,
        })
        continue
      }
      try {
        const res = await changeAccountStatus(vendorAccountId, AccountStatus.DISABLED, 'Case freeze', false)
        if (res?.success === true) {
          const recorded = await finishCaseFreezePauseAction({
            rowId,
            applyClaimToken,
            outcome: 'applied',
          })
          const a: VendorAction = { accountId: account.id, provider, vendorAccountId, vendorAction: 'vol_paused' }
          actions.push(a)
          await logFreezeAction(a)
          if (!recorded) {
            failures.push({
              accountId: account.id,
              provider,
              vendorAccountId,
              vendorError:
                'pause landed after its apply claim was lost; release convergence must compensate before clearing the app gate',
            })
          }
        } else {
          await finishCaseFreezePauseAction({
            rowId,
            applyClaimToken,
            outcome: 'pause_failed',
          })
          failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: (res as any)?.message || 'Vol pause returned success=false' })
        }
      } catch (err: any) {

        failures.push({ accountId: account.id, provider, vendorAccountId, vendorError: err?.message ?? 'Vol pause threw' })
      }
    }
  }

  await logWebhook({
    source: 'case-freeze',
    entityId: userId,
    entityType: 'user',
    payload: { action: 'freeze', actor, reason: reasonClamped, actions, failures, notes, skipped },
    processed: failures.length === 0,
    errorMessage: failures.length > 0 ? `${failures.length} vendor pause(s) failed — re-run to retry` : undefined,
  })

  const existing = await getUserById(userId)
  console.warn("Application diagnostic [lib/case-freeze.ts:714]"
  )

  return { actions, failures, notes, skipped }
}

export async function unfreezeUserForCase(
  userId: string,
  opts: { actor: string; acknowledgeNoActions?: boolean },
): Promise<UnfreezeResult> {
  await ensureSchemaStrict()
  const actor = opts.actor
  let authority = await getCaseVendorAuthoritySnapshot(userId)
  if (!authority) throw new Error('Case-freeze user not found')
  if (!authority.caseFrozenAt) {
    return {
      ok: true,
      frozen: false,
      alreadyUnfrozen: true,
      reverted: [],
      revertFailures: [],
      revertNotes: [],
    }
  }

  const accounts = await getAccountsByUserIdStrict(userId)
  const target = await getUserById(userId)
  let releaseAlreadyPending = authority.unfreezeToken != null

  if (authority.unfreezeToken == null) {

    await refreshHeldCaseVendorTargets(userId)
    const refreshedAuthority =
      await getCaseVendorAuthoritySnapshot(userId)
    if (!refreshedAuthority) throw new Error('Case-freeze user not found')
    if (refreshedAuthority.caseFrozenAt == null) {
      return {
        ok: true,
        frozen: false,
        alreadyUnfrozen: true,
        reverted: [],
        revertFailures: [],
        revertNotes: [],
      }
    }
    authority = refreshedAuthority
    releaseAlreadyPending = authority.unfreezeToken != null
  }

  let actionRows = await listUnrevertedCaseFreezeActions(userId)
  const legacyFallback: VendorAction[] = []

  const { rows: logRows } = await sql.query(
    `SELECT payload FROM webhook_logs
      WHERE source = 'case-freeze'
        AND entity_id = $1
        AND payload->>'action' = 'freeze'
        AND created_at >= $2::timestamptz - interval '5 minutes'
      ORDER BY created_at ASC`,
    [userId, authority.caseFrozenAt],
  )
  for (const row of logRows) {
    let payload: any = row.payload
    if (typeof payload === 'string') { try { payload = JSON.parse(payload) } catch { payload = {} } }
    for (const a of Array.isArray(payload?.actions) ? payload.actions : []) {
      if (PAUSE_ACTIONS.includes(a?.vendorAction) && a?.vendorAccountId) {
        legacyFallback.push(a as VendorAction)
      }
    }
  }

  const historicalTradesea = [
    ...actionRows
      .filter(
        (row) => row.action === 'rithmic_inactive',
      )
      .map((row) => ({
        id: row.id,
        accountId: row.accountId ?? '',
        vendorAccountId: row.vendorAccountId,
      })),
    ...legacyFallback
      .filter((action) => action.vendorAction === 'rithmic_inactive')
      .map((action) => ({
        id: null,
        accountId: action.accountId,
        vendorAccountId: action.vendorAccountId,
      })),
  ]
  if (historicalTradesea.length > 0) {
    await logWebhook({
      source: 'case-freeze',
      entityId: userId,
      entityType: 'user',
      payload: {
        action: 'unfreeze',
        actor,
        completed: false,
        manualReview: 'legacy_tradesea_inactive',
        legacyTradeseaActions: historicalTradesea,
      },
      processed: false,
      errorMessage:
        'Legacy TradeSea Inactive action requires vendor-confirmed remediation',
    })
    return {
      ok: false,
      frozen: true,
      reverted: [],
      revertFailures: [],
      revertNotes: [],
      legacyTradeseaActions: historicalTradesea,
    }
  }

  const malformedActions = actionRows
    .filter((row) => {
      if (row.action === 'note') return false
      if (row.action === 'vol_paused') {
        return (
          row.vendor !== 'volumetrica'
          || !row.accountId
          || !row.vendorAccountId
        )
      }
      if (row.action === 'wc_disabled') {
        return (
          row.vendor !== 'wealthcharts'
          || !row.accountId
          || !row.vendorAccountId
        )
      }

      return true
    })
    .map((row) => ({
      id: row.id,
      accountId: row.accountId,
      vendor: row.vendor,
      vendorAccountId: row.vendorAccountId,
      action: row.action,
    }))
  if (malformedActions.length > 0) {
    await logWebhook({
      source: 'case-freeze',
      entityId: userId,
      entityType: 'user',
      payload: {
        action: 'unfreeze',
        actor,
        completed: false,
        manualReview: 'malformed_case_freeze_action',
        malformedActions,
      },
      processed: false,
      errorMessage:
        'Malformed case-freeze action requires evidence-backed remediation',
    })
    return {
      ok: false,
      frozen: true,
      reverted: [],
      revertFailures: [],
      revertNotes: [],
      malformedActions,
    }
  }

  const durablePauseKeys = new Set(
    actionRows
      .filter(
        (row) =>
          SYNCHRONOUS_PAUSE_ACTIONS.includes(row.action ?? '')
          && Boolean(row.vendorAccountId),
      )
      .map((row) => `${row.action}:${row.vendorAccountId}`),
  )
  for (const action of releaseAlreadyPending ? [] : legacyFallback) {
    if (
      action.vendorAction !== 'vol_paused'
      && action.vendorAction !== 'wc_disabled'
    ) continue
    const durableKey = `${action.vendorAction}:${action.vendorAccountId}`
    if (durablePauseKeys.has(durableKey)) continue
    const vendor =
      action.vendorAction === 'wc_disabled'
        ? 'wealthcharts'
        : 'volumetrica'
    const applyClaimToken = `case_adopt_${randomUUID()}`
    const adopted = await reserveCaseFreezePauseAction({
      userId,
      caseGeneration: authority.generation,
      accountId: action.accountId,
      vendorAccountId: action.vendorAccountId,
      vendor,
      action: action.vendorAction,
      priorState: 'legacy_audit',
      applyClaimToken,
      leaseMs: ACTION_CLAIM_LEASE_MS,
    })
    if (adopted.disposition === 'authority_lost') {
      throw new Error(
        'Case authority advanced while legacy pause evidence was adopted',
      )
    }
    if (adopted.disposition === 'in_progress') {
      throw new Error(
        'Legacy pause evidence is already being adopted; re-run after its bounded lease',
      )
    }
    if (adopted.disposition === 'reserved' && adopted.rowId != null) {
      const recorded = await finishCaseFreezePauseAction({
        rowId: adopted.rowId,
        applyClaimToken,
        outcome: 'applied',
      })
      if (!recorded) {
        throw new Error(
          'Legacy pause evidence lost its exact-generation apply claim',
        )
      }
    }
    durablePauseKeys.add(durableKey)
  }
  if (!releaseAlreadyPending && legacyFallback.length > 0) {
    actionRows = await listUnrevertedCaseFreezeActions(userId)
  }

  if (actionRows.length === 0 && legacyFallback.length === 0) {
    const nonTerminal = accounts.flatMap((account) => {
      if (TERMINAL_STATUSES.includes(account.status)) return []
      const resolution = resolveStoredAccountProvider(account)
      if (
        resolution.kind === 'resolved'
        && resolution.provider === 'tradesea'
      ) {
        return []
      }
      return [{
        id: account.id,
        provider:
          resolution.kind === 'resolved'
            ? resolution.provider
            : 'invalid',
        status: account.status,
      }]
    })
    if (nonTerminal.length > 0) {
      if (opts.acknowledgeNoActions !== true) {
        return {
          ok: false,
          frozen: true,
          reverted: [],
          revertFailures: [],
          revertNotes: [],
          auditTrailMissing: true,
          nonTerminalAccounts: nonTerminal,
        }
      }

      await logWebhook({
        source: 'case-freeze',
        entityId: userId,
        entityType: 'user',
        payload: {
          action: 'unfreeze',
          actor,
          acknowledgedNoActions: true,
          nonTerminalAccounts: nonTerminal.map(a => a.id),
        },
        processed: true,
      })
      const ackRowId = await recordCaseFreezeAction({
        userId,
        caseGeneration: authority.generation,
        action: 'note',
        note:
          `unfreeze acknowledged by ${actor} with NO recorded Vol/WC actions ` +
          `— vendor pauses were manually verified (accounts: ${
            nonTerminal.map(a => a.id).join(', ')
          })`,
      })
      if (ackRowId == null) {
        throw new Error(
          'Case authority advanced before the audit acknowledgement was recorded',
        )
      }
      actionRows = await listUnrevertedCaseFreezeActions(userId)
    }
  }

  const releasedAuthority = await reserveReleasedCaseAuthority(userId)
  if (!releasedAuthority) {
    return {
      ok: true,
      frozen: false,
      alreadyUnfrozen: true,
      reverted: [],
      revertFailures: [],
      revertNotes: [],
    }
  }
  const releaseGeneration = releasedAuthority.snapshot.generation
  const unfreezeToken = releasedAuthority.snapshot.unfreezeToken
  if (!unfreezeToken) {
    throw new Error('Release authority returned without an unfreeze token')
  }

  actionRows = await listUnrevertedCaseFreezeActions(userId)
  const pauseRows = actionRows.filter(
    (row) =>
      SYNCHRONOUS_PAUSE_ACTIONS.includes(row.action ?? '')
      && Boolean(row.vendorAccountId),
  )
  const noteRows = actionRows.filter(
    (row) =>
      !SYNCHRONOUS_PAUSE_ACTIONS.includes(row.action ?? '')
      || !row.vendorAccountId,
  )
  const toRevert = new Map<
    string,
    { action: VendorAction; rowIds: number[] }
  >()
  for (const row of pauseRows) {
    const key = `${row.vendor}:${row.vendorAccountId}`
    const current = toRevert.get(key)
    if (current) {
      current.rowIds.push(row.id)
      continue
    }
    toRevert.set(key, {
      action: {
        accountId: row.accountId ?? '',
        provider: row.vendor ?? 'volumetrica',
        vendorAccountId: row.vendorAccountId as string,
        vendorAction: row.action as PauseKind,
      },
      rowIds: [row.id],
    })
  }

  const reverted: VendorAction[] = []
  const revertFailures: VendorFailure[] = []
  const revertNotes: Array<{ accountId: string; provider: string; note: string }> = []
  let retryRequired = false

  for (const { action, rowIds } of Array.from(toRevert.values())) {

    const claimToken = `case_release_claim_${randomUUID()}`
    const claimed = await claimCaseFreezeActionsForRelease({
      userId,
      releaseGeneration,
      unfreezeToken,
      rowIds,
      claimToken,
      leaseMs: ACTION_CLAIM_LEASE_MS,
    })
    if (claimed.length !== rowIds.length) {
      retryRequired = true
      revertNotes.push({
        accountId: action.accountId,
        provider: action.provider,
        note:
          'release pending — a pause apply/revert claim is still active; retry after its bounded lease',
      })
      continue
    }

    let local: Account | null = null
    let identityError: string | null = null
    const claimedAccountIds = Array.from(new Set(
      claimed.map((row) => row.accountId).filter(Boolean),
    ))
    if (claimedAccountIds.length !== 1) {
      identityError =
        'release rows do not bind exactly one local account'
    } else {
      try {
        local = await getAccountByIdStrict(claimedAccountIds[0] as string)
      } catch (error: any) {
        identityError =
          `strict local account read failed (${error?.message ?? 'unknown'})`
      }
    }
    if (!identityError && !local) {
      identityError = 'bound local account is missing'
    }
    if (
      !identityError
      && local
      && (
        local.userId !== userId
        || local.id !== action.accountId
      )
    ) {
      identityError = 'local account ownership no longer matches the pause row'
    }
    if (!identityError && local) {
      const resolution = resolveStoredAccountProvider(local)
      if (
        resolution.kind !== 'resolved'
        || resolution.provider !== action.provider
      ) {
        identityError =
          'local account provider no longer matches the pause row'
      } else {
        const currentVendorAccountId =
          action.vendorAction === 'wc_disabled'
            ? local.externalAccountId
            : local.volumetricaAccountId
        if (currentVendorAccountId !== action.vendorAccountId) {
          identityError =
            'local account vendor target no longer matches the pause row'
        }
      }
    }
    if (identityError) {
      retryRequired = true
      await releaseCaseFreezeActionClaims({
        rowIds,
        releaseGeneration,
        unfreezeToken,
        claimToken,
      })
      revertFailures.push({
        accountId: action.accountId,
        provider: action.provider,
        vendorAccountId: action.vendorAccountId,
        vendorError:
          `${identityError}; manual evidence is required before release`,
      })
      continue
    }

    if (
      action.vendorAction !== 'wc_disabled'
      && !REENABLE_LOCAL_STATUSES.includes(local!.status)
    ) {
      revertNotes.push({
        accountId: action.accountId,
        provider: action.provider,
        note: `re-enable skipped — exact local target status '${local!.status}' is not live; its owning flow re-enables on promotion/activation`,
      })
      const closed = await completeCaseFreezeActionsForRelease({
        userId,
        rowIds,
        releaseGeneration,
        unfreezeToken,
        claimToken,
        result: 'skipped',
      })
      if (!closed) {
        retryRequired = true
        await releaseCaseFreezeActionClaims({
          rowIds,
          releaseGeneration,
          unfreezeToken,
          claimToken,
        })
      }
      continue
    }

    try {
      if (action.vendorAction === 'wc_disabled') {
        await withWealthchartsAccountMutationLease(
          action.vendorAccountId,
          async () => {

        const current = await getAccountByIdStrict(action.accountId)
        const currentProvider = current
          ? resolveStoredAccountProvider(current)
          : null
        if (
          !current
          || current.id !== action.accountId
          || current.userId !== userId
          || currentProvider?.kind !== 'resolved'
          || currentProvider.provider !== 'wealthcharts'
          || current.externalAccountId !== action.vendorAccountId
        ) {
          retryRequired = true
          await releaseCaseFreezeActionClaims({
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
          })
          revertFailures.push({
            accountId: action.accountId,
            provider: action.provider,
            vendorAccountId: action.vendorAccountId,
            vendorError:
              'local account identity changed inside the WealthCharts release fence',
          })
          return
        }
        if (!REENABLE_LOCAL_STATUSES.includes(current.status)) {
          const closed = await completeCaseFreezeActionsForRelease({
            userId,
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
            result: 'skipped',
          })
          if (!closed) {
            retryRequired = true
            await releaseCaseFreezeActionClaims({
              rowIds,
              releaseGeneration,
              unfreezeToken,
              claimToken,
            })
          } else {
            revertNotes.push({
              accountId: action.accountId,
              provider: action.provider,
              note: `re-enable skipped — exact fenced local status '${current.status}' is not tradeable`,
            })
          }
          return
        }

        const res = await applyWcAccountChangesWithLeaseHeld(
          action.vendorAccountId,
          { accountStatus: 'enabled' },
          'case-freeze-release',
        ).catch(() => null)
        const enabled = res?.ok === true
        if (enabled) {
          const closed = await completeCaseFreezeActionsForRelease({
            userId,
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
            result: 'ok',
          })
          if (closed) {
            reverted.push(action)
          } else {
            const stale = await recordStaleCaseFreezeReleaseCompletion({
              userId,
              rowIds,
              releaseGeneration,
              unfreezeToken,
              claimToken,
            })
            revertNotes.push({
              accountId: action.accountId,
              provider: action.provider,
              note:
                stale.reassertedGeneration == null
                  ? 'vendor enable landed after release authority advanced'
                  : `vendor enable landed after relock; generation ${stale.reassertedGeneration} was queued for re-pause`,
            })
          }
        } else {
          retryRequired = true
          await releaseCaseFreezeActionClaims({
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
          })
          revertFailures.push({
            accountId: action.accountId,
            provider: action.provider,
            vendorAccountId: action.vendorAccountId,
            vendorError:
              (res && res.ok === false ? res.error : null)
              || 'WC enable did not return a positive vendor acknowledgement',
          })
        }
          },
        )
      } else {
        const res = await enableAccount(action.vendorAccountId)
        if (res?.success === true) {
          const closed = await completeCaseFreezeActionsForRelease({
            userId,
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
            result: 'ok',
          })
          if (closed) {
            reverted.push(action)
          } else {
            const stale = await recordStaleCaseFreezeReleaseCompletion({
              userId,
              rowIds,
              releaseGeneration,
              unfreezeToken,
              claimToken,
            })
            revertNotes.push({
              accountId: action.accountId,
              provider: action.provider,
              note:
                stale.reassertedGeneration == null
                  ? 'vendor enable landed after release authority advanced'
                  : `vendor enable landed after relock; generation ${stale.reassertedGeneration} was queued for re-pause`,
            })
          }
        } else {
          retryRequired = true
          await releaseCaseFreezeActionClaims({
            rowIds,
            releaseGeneration,
            unfreezeToken,
            claimToken,
          })
          revertFailures.push({ accountId: action.accountId, provider: action.provider, vendorAccountId: action.vendorAccountId, vendorError: (res as any)?.message || 'Vol enable returned success=false' })
        }
      }
    } catch (err: any) {

      retryRequired = true
      revertFailures.push({
        accountId: action.accountId,
        provider: action.provider,
        vendorAccountId: action.vendorAccountId,
        vendorError:
          `${err?.message ?? 'vendor enable threw'}; outcome unknown, retry after the bounded lease`,
      })
    }
  }

  if (noteRows.length > 0) {
    const rowIds = noteRows.map((row) => row.id)
    const claimToken = `case_release_claim_${randomUUID()}`
    const claimed = await claimCaseFreezeActionsForRelease({
      userId,
      releaseGeneration,
      unfreezeToken,
      rowIds,
      claimToken,
      leaseMs: ACTION_CLAIM_LEASE_MS,
    })
    if (claimed.length === rowIds.length) {
      const closed = await completeCaseFreezeActionsForRelease({
        userId,
        rowIds,
        releaseGeneration,
        unfreezeToken,
        claimToken,
        result: 'noop',
      })
      if (!closed) {
        retryRequired = true
        await releaseCaseFreezeActionClaims({
          rowIds,
          releaseGeneration,
          unfreezeToken,
          claimToken,
        })
      }
    } else {
      retryRequired = true
      revertNotes.push({
        accountId: '',
        provider: 'ledger',
        note:
          'release pending — audit-note rows are still claimed; retry after their bounded lease',
      })
    }
  }

  if (revertFailures.length > 0) {

    await logWebhook({
      source: 'case-freeze',
      entityId: userId,
      entityType: 'user',
      payload: {
        action: 'unfreeze',
        actor,
        completed: false,
        releaseGeneration,
        reverted,
        revertFailures,
        revertNotes,
      },
      processed: false,
      errorMessage: `${revertFailures.length} vendor revert(s) failed — flag kept, re-run to retry`,
    })
    console.warn("Application diagnostic [lib/case-freeze.ts:1405]"
    )
    return {
      ok: true,
      frozen: true,
      releasePending: true,
      retryRequired: true,
      releaseGeneration,
      unfreezeToken,
      reverted,
      revertFailures,
      revertNotes,
    }
  }

  const finalized = await finalizeCaseVendorRelease({
    userId,
    generation: releaseGeneration,
    unfreezeToken,
  })
  const releaseFinalizationBlocked =
    !finalized
    && releasedAuthority.reservation.holdCount > 0
    && !canFinalizeTradeseaCaseRelease()
  const current = await getCaseVendorAuthoritySnapshot(userId)
  const stillPending =
    !finalized
    && current?.caseFrozenAt != null
    && current.generation === releaseGeneration
    && current.unfreezeToken === unfreezeToken
  await logWebhook({
    source: 'case-freeze',
    entityId: userId,
    entityType: 'user',
    payload: {
      action: 'unfreeze',
      actor,
      completed: finalized,
      releasePending: stillPending,
      releaseFinalizationBlocked,
      authorityAdvanced: !finalized && !stillPending,
      releaseGeneration,
      reverted,
      revertNotes,
    },
    processed: finalized,
    errorMessage:
      finalized
        ? undefined
        : stillPending
          ? releaseFinalizationBlocked
            ? 'Case release finalization permit is closed'
            : 'Provider release evidence is still pending'
          : 'Release authority advanced before finalization',
  })
  if (finalized) {
    console.warn("Application diagnostic [lib/case-freeze.ts:1463]"
    )
    return {
      ok: true,
      frozen: false,
      reverted,
      revertFailures,
      revertNotes,
    }
  }

  console.warn("Application diagnostic [lib/case-freeze.ts:1476]"
  )
  return {
    ok: true,
    frozen: true,
    releasePending: stillPending,
    ...(
      stillPending && releaseFinalizationBlocked
        ? { releaseFinalizationBlocked: true }
        : {}
    ),
    ...(stillPending && retryRequired ? { retryRequired: true } : {}),
    releaseGeneration,
    ...(stillPending ? { unfreezeToken } : {}),
    reverted,
    revertFailures,
    revertNotes,
  }
}
