import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const dbSource = fs.readFileSync(path.join(root, 'src/lib/db.ts'), 'utf8')
const reconcileSource = fs.readFileSync(
  path.join(root, 'src/lib/vol-account-reconcile.ts'),
  'utf8',
)
const expireSource = fs.readFileSync(
  path.join(root, 'src/app/api/cron/expire-subscriptions/route.ts'),
  'utf8',
)
const billingInventorySource = fs.readFileSync(
  path.join(root, 'src/lib/vol-billing-inventory.ts'),
  'utf8',
)
const grantSource = fs.readFileSync(
  path.join(root, 'src/lib/grant-account.ts'),
  'utf8',
)

function exportedFunction(name: string): string {
  const start = dbSource.indexOf(`export async function ${name}`)
  if (start === -1) throw new Error(`missing exported function ${name}`)
  const next = dbSource.indexOf('\nexport async function ', start + 1)
  return dbSource.slice(start, next === -1 ? dbSource.length : next)
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

describe('linked Vol reconcile SQL/provider contract', () => {
  const selector = exportedFunction('getLinkedAccountsForVolReconcile')
  const visit = exportedFunction('claimLinkedVolReconcileVisitStrict')
  const failure = exportedFunction(
    'claimExactLinkedVolFailureTransitionStrict',
  )
  const rearm = exportedFunction(
    'rearmExactLinkedVolReconcileVisitStrict',
  )
  const billing = exportedFunction(
    'refreshExactVolumetricaBillingStateStrict',
  )
  const selectorCompact = compact(selector)
  const visitCompact = compact(visit)
  const failureCompact = compact(failure)
  const rearmCompact = compact(rearm)

  it('strictly selects only canonical, unique, owner-bound Vol links', () => {
    expect(selector).toContain('await ensureSchemaStrict()')
    expect(selector).not.toContain('try {')
    expect(selector).not.toContain('return []')
    for (const predicate of [
      "LOWER(BTRIM(candidate.provider)) = 'volumetrica'",
      "NULLIF(BTRIM(candidate.external_account_id), '') IS NULL",
      "NULLIF(BTRIM(candidate.external_user_id), '') IS NULL",
      'candidate.volumetrica_account_id = BTRIM(candidate.volumetrica_account_id)',
      "LOWER(candidate.volumetrica_account_id) NOT LIKE 'pending%'",
      "LOWER(candidate.volumetrica_account_id) !~ '^(tradesea|wealthcharts)[[:space:]]*:'",
      'WITH unique_vendor_links AS MATERIALIZED',
      'GROUP BY BTRIM(volumetrica_account_id) HAVING COUNT(*) = 1',
      'unique_link.canonical_vendor_id = BTRIM(candidate.volumetrica_account_id)',
      'owner.id = candidate.user_id',
      "NULLIF(BTRIM(owner.volumetrica_user_id), '') IS NOT NULL",
    ]) {
      expect(selectorCompact).toContain(predicate)
    }
  })

  it('claims the complete raw identity and cursor before a vendor read', () => {
    expect(visit).toContain('await ensureSchemaStrict()')
    expect(visit).not.toContain('catch')
    for (const predicate of [
      'candidate.id = $1',
      'candidate.user_id = $2',
      'candidate.account_type = $3',
      'candidate.account_size = $4',
      'candidate.status = $5',
      'candidate.provider IS NOT DISTINCT FROM $6::text',
      'candidate.volumetrica_account_id IS NOT DISTINCT FROM $7::text',
      'candidate.external_account_id IS NOT DISTINCT FROM $8::text',
      'candidate.external_user_id IS NOT DISTINCT FROM $9::text',
      'candidate.funded_eval_account_id IS NOT DISTINCT FROM $10::text',
      'candidate.billing_style IS NOT DISTINCT FROM $11::text',
      'candidate.account_style IS NOT DISTINCT FROM $12::text',
      "date_trunc('milliseconds', candidate.split_basis_at) IS NOT DISTINCT FROM $13::timestamptz",
      "date_trunc('milliseconds', candidate.vol_account_reconcile_at) IS NOT DISTINCT FROM $14::timestamptz",
      "THEN date_trunc('milliseconds', clock_timestamp())",
      "candidate.vol_account_reconcile_at + INTERVAL '1 millisecond'",
      'SELECT COUNT(*) FROM accounts AS vendor_owner',
    ]) {
      expect(visitCompact).toContain(predicate)
    }
  })

  it('failure-sync is one exact identity claim with atomic payout evidence', () => {
    expect(failure).toContain('await ensureSchemaStrict()')
    expect(failure).not.toContain('catch')
    expect(failureCompact).toContain(
      'WITH billing_owner_lock AS MATERIALIZED ( SELECT pg_catalog.pg_try_advisory_xact_lock(',
    )
    expect(failureCompact).toContain(
      'eligible AS MATERIALIZED ( SELECT candidate.id, candidate.user_id',
    )
    expect(failureCompact).toContain(
      'billing_retry_armed AS ( UPDATE users AS owner',
    )
    expect(failureCompact).toContain(
      'claimed AS ( UPDATE accounts AS candidate',
    )
    expect(failureCompact).toContain(
      'FROM eligible, billing_retry_armed AS billing_retry',
    )
    for (const predicate of [
      'candidate.id = $1',
      'candidate.user_id = $2',
      'candidate.account_type = $3',
      'candidate.account_size = $4',
      'candidate.status = $5',
      'candidate.provider IS NOT DISTINCT FROM $6::text',
      'candidate.volumetrica_account_id IS NOT DISTINCT FROM $7::text',
      'candidate.external_account_id IS NOT DISTINCT FROM $8::text',
      'candidate.external_user_id IS NOT DISTINCT FROM $9::text',
      'candidate.funded_eval_account_id IS NOT DISTINCT FROM $10::text',
      'candidate.billing_style IS NOT DISTINCT FROM $11::text',
      'candidate.account_style IS NOT DISTINCT FROM $12::text',
      "date_trunc('milliseconds', candidate.split_basis_at) IS NOT DISTINCT FROM $13::timestamptz",
      "date_trunc('milliseconds', candidate.vol_account_reconcile_at) IS NOT DISTINCT FROM $14::timestamptz",
      'owner.volumetrica_user_id IS NOT DISTINCT FROM $15::text',
      "subscription_expires_at = LEAST( COALESCE( owner.subscription_expires_at, NOW() - INTERVAL '1 second' ), NOW() - INTERVAL '1 second' )",
      'payout.status = ANY($17::text[])',
    ]) {
      expect(failureCompact).toContain(predicate)
    }
    expect(failure).toContain('[...PAYOUT_IN_FLIGHT_STATUSES]')
    expect(dbSource).toContain(
      "'pending', 'awaiting_kyc', 'pending_review', 'approved', 'processing'",
    )
  })

  it('exactly rearms a lock-contended admitted visit without masking drift', () => {
    expect(rearm).toContain('await ensureSchemaStrict()')
    expect(rearm).not.toContain('catch')
    expect(rearmCompact).toContain(
      'SET vol_account_reconcile_at = NULL',
    )
    for (const predicate of [
      'candidate.id = $1',
      'candidate.user_id = $2',
      'candidate.account_type = $3',
      'candidate.account_size = $4',
      'candidate.status = $5',
      'candidate.provider IS NOT DISTINCT FROM $6::text',
      'candidate.volumetrica_account_id IS NOT DISTINCT FROM $7::text',
      'candidate.external_account_id IS NOT DISTINCT FROM $8::text',
      'candidate.external_user_id IS NOT DISTINCT FROM $9::text',
      'candidate.funded_eval_account_id IS NOT DISTINCT FROM $10::text',
      'candidate.billing_style IS NOT DISTINCT FROM $11::text',
      'candidate.account_style IS NOT DISTINCT FROM $12::text',
      "date_trunc('milliseconds', candidate.split_basis_at) IS NOT DISTINCT FROM $13::timestamptz",
      "date_trunc('milliseconds', candidate.vol_account_reconcile_at) IS NOT DISTINCT FROM $14::timestamptz",
      'owner.volumetrica_user_id IS NOT DISTINCT FROM $15::text',
      'SELECT COUNT(*) FROM accounts AS vendor_owner',
      'SELECT COUNT(*) FROM users AS owner_peer',
    ]) {
      expect(rearmCompact).toContain(predicate)
    }
  })

  it('strict billing rejects incomplete inventory and persists before vendor work', () => {
    expect(billing).toContain('await ensureSchemaStrict()')
    for (const predicate of [
      'loadExactVolBillingSnapshotStrict(',
      'persistExactVolBillingSnapshotStrict(',
      'sameStrictVolBillingEvidence(',
      'ensureExactVolumetricaSubscriptionActive(',
      'ensureExactVolumetricaSubscriptionInactive(',
      'Volumetrica billing inventory changed during strict revalidation',
      'withExactVolBillingOwnerLock<LockedOutcome>(',
      'persistExactVolVendorMarkerStrict(',
      'armExactVolBillingAlignmentRetryStrict(',
    ]) {
      expect(billing).toContain(predicate)
    }
    expect(compact(billing)).toContain(
      'withExactVolBillingOwnerLock<LockedOutcome>( expectedVolumetricaUserId,',
    )
    expect(dbSource).toContain("SET LOCAL lock_timeout = '30s'")
    expect(dbSource).toContain('pg_catalog.pg_advisory_xact_lock(')

    const loadStart = dbSource.indexOf(
      'async function loadExactVolBillingSnapshotStrict',
    )
    const persistStart = dbSource.indexOf(
      'async function persistExactVolBillingSnapshotStrict',
    )
    const helperPrefix = dbSource.slice(loadStart, persistStart)
    const strictRegionEnd = dbSource.indexOf(
      '\n/**\n * End the WealthCharts seat',
      loadStart,
    )
    const strictRegion = dbSource.slice(loadStart, strictRegionEnd)
    expect(strictRegion).not.toContain('sql.query(')
    expect(strictRegion).toContain('executor.query(')
    expect(strictRegion).toContain('operation(client)')
    expect(billing).toContain('async client =>')
    for (const predicate of [
      'SELECT account.*,',
      'WHERE account.user_id = $1',
      'selectStrictVolBillingRows(accountResult.rows)',
      'FROM instasettle_orders',
      "provider === 'foreign'",
    ]) {
      expect(helperPrefix).toContain(predicate)
    }
    for (const predicate of [
      'resolveStoredAccountProvider({',
      "resolution.kind === 'invalid'",
      "resolution.provider !== 'volumetrica'",
      "vendorId.toLowerCase().startsWith('pending')",
      'duplicateCount !== 1',
      "product.startsWith('tradesea:')",
    ]) {
      expect(billingInventorySource).toContain(predicate)
    }

    const persistIndex = billing.indexOf(
      'await persistExactVolBillingSnapshotStrict(',
    )
    const deactivateIndex = billing.indexOf(
      'await lifecycle.ensureExactVolumetricaSubscriptionInactive(',
    )
    expect(persistIndex).toBeGreaterThan(-1)
    expect(deactivateIndex).toBeGreaterThan(persistIndex)
    expect(dbSource).toContain('pg_try_advisory_xact_lock(')
    for (const retryPredicate of [
      'SET subscription_status = CASE',
      'WHEN $3::boolean THEN subscription_status',
      "ELSE 'active'",
      'subscription_expires_at = CASE',
    ]) {
      expect(dbSource).toContain(retryPredicate)
    }
    const generic = exportedFunction('refreshUserBillingState')
    expect(generic).toContain(
      'refreshExactVolumetricaBillingStateStrict(',
    )
    expect(generic.indexOf(
      'refreshExactVolumetricaBillingStateStrict(',
    )).toBeLessThan(generic.indexOf(
      'const accounts = await getAccountsByUserId(userId)',
    ))
  })

  it('serializes standard Vol grants only after local inventory exists', () => {
    expect(grantSource).not.toContain(
      'volumetrica.reactivateUserSubscription(',
    )
    const localCreate = grantSource.indexOf('account = await createAccount({')
    const strictRefresh = grantSource.indexOf(
      'await refreshExactVolumetricaBillingStateStrict(',
    )
    expect(localCreate).toBeGreaterThan(-1)
    expect(strictRefresh).toBeGreaterThan(localCreate)
    expect(grantSource.slice(strictRefresh)).toContain(
      "{ verifyVendorState: 'active' }",
    )
  })

  it('makes scheduled expiry a durable strict-provider retry path', () => {
    expect(expireSource).toContain(
      'refreshExactVolumetricaBillingStateStrict(',
    )
    expect(expireSource).toContain(
      'volumetrica_deactivated_at IS NULL',
    )
    expect(expireSource).toContain(
      'volumetrica_deactivated_at IS NOT NULL',
    )
    expect(expireSource).not.toContain('refreshUserBillingState(')
    expect(expireSource).not.toContain(
      "FROM accounts\n           WHERE user_id",
    )
    expect(expireSource).not.toContain(
      'volumetrica.deactivateSubscription(',
    )
  })

  it('removes provider-blind correction, cursor, and payout helpers', () => {
    expect(dbSource).not.toContain(
      'export async function applyVolReconcileCorrection',
    )
    expect(dbSource).not.toContain(
      'export async function markVolAccountReconciled',
    )
    expect(dbSource).not.toContain(
      'export async function countInFlightPayoutRequestsForAccount',
    )
  })

  it('orders runtime admission and identity proof before Vol and side effects', () => {
    const visitIndex = reconcileSource.indexOf(
      'await claimLinkedVolReconcileVisitStrict(',
    )
    const ownerIndex = reconcileSource.indexOf(
      'owner = await getUserByIdStrict(account.userId)',
    )
    const volIndex = reconcileSource.indexOf('volResponse = await volGetAccount(')
    const failureIndex = reconcileSource.indexOf(
      'await claimExactLinkedVolFailureTransitionStrict(',
    )
    const rearmIndex = reconcileSource.indexOf(
      'await rearmExactLinkedVolReconcileVisitStrict(',
    )
    const billingIndex = reconcileSource.indexOf(
      'await refreshExactVolumetricaBillingStateStrict(',
    )
    const emailIndex = reconcileSource.indexOf(
      'await sendExactVolFailureEmail(',
    )

    expect(visitIndex).toBeGreaterThan(-1)
    expect(ownerIndex).toBeGreaterThan(visitIndex)
    expect(volIndex).toBeGreaterThan(ownerIndex)
    expect(failureIndex).toBeGreaterThan(volIndex)
    expect(rearmIndex).toBeGreaterThan(failureIndex)
    expect(billingIndex).toBeGreaterThan(failureIndex)
    expect(emailIndex).toBeGreaterThan(failureIndex)
    expect(reconcileSource).not.toContain('refreshUserBillingState(')
    expect(reconcileSource).toContain(
      "outcome: 'drift_reported'",
    )
    expect(reconcileSource).toContain('no lifecycle mutation applied')
  })
})
