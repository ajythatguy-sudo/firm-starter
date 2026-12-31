import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('Wise payout owner-email app guards', () => {
  it('makes the evaluator consume owner email and block mismatch as integrity', () => {
    const evaluator = source(
      'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
    )
    expect(evaluator).toContain('userEmail: traderUser?.email ?? null')
    expect(evaluator).toContain('userEmailVerified: traderUser?.emailVerified === true')
    expect(evaluator).toContain('paymentMethod: payout.paymentMethod ?? null')
    expect(evaluator).toContain("signal.type === 'wise_email_mismatch'")
    expect(evaluator).toContain('|| wiseEmailOwnershipHold')
    expect(evaluator).toContain("signal.type === 'wise_owner_email_unverified'")
    expect(evaluator).toContain("? 'integrity'")
  })

  it('rechecks owner email in the shared prepay/dispatch gate', () => {
    const pipeline = source('src/lib/payout-ai-pipeline.ts')
    const traderLoadAt = pipeline.indexOf(
      'const trader = await getUserById(payout.userId)',
    )
    const ownershipAt = pipeline.indexOf(
      'const wiseEmailOwnership = checkWisePayoutEmailOwnership({',
      traderLoadAt,
    )
    const eligibilityAt = pipeline.indexOf(
      'let eligibility: Awaited<ReturnType<typeof getUserPayoutEligibility>>',
      traderLoadAt,
    )
    expect(ownershipAt).toBeGreaterThan(traderLoadAt)
    expect(ownershipAt).toBeLessThan(eligibilityAt)
    expect(pipeline).toContain("reviewReason: 'integrity'")
    expect(pipeline).toContain('ownerEmailVerified: trader.emailVerified')
    expect(pipeline).toContain("wise_owner_email_unverified")
    expect(pipeline).toContain("reviewReason: 'data_unverifiable'")
    expect(pipeline).toContain(
      'const gate = await runPrePayGate(payout, { strictRingScreens: true })',
    )
  })

  it('blocks admin approve/paid before the idempotent early return', () => {
    const admin = source('src/app/api/admin/payouts/route.ts')
    const ownershipAt = admin.indexOf(
      'const wiseEmailOwnership = checkWisePayoutEmailOwnership({',
    )
    const idempotentAt = admin.indexOf("if (current.status === status)")
    expect(ownershipAt).toBeGreaterThan(0)
    expect(ownershipAt).toBeLessThan(idempotentAt)
    expect(admin).toContain('gate: WISE_EMAIL_MISMATCH_GATE')
    expect(admin).toContain('gate: WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE')
    expect(admin).toContain('ownerEmailVerified: payoutOwner?.emailVerified')
    expect(admin).toContain('gate: WISE_OWNER_EMAIL_UNVERIFIED_GATE')
  })

  it('exposes batch-computed admin flags without peer identity', () => {
    const admin = source('src/app/api/admin/payouts/route.ts')
    expect(admin).toContain('wiseEmailMatchesAccount:')
    expect(admin).toContain('wiseEmailMismatch:')
    expect(admin).toContain('wiseEmailOwnedByOtherUser:')
    expect(admin).toContain('parsePayoutPaymentDetailsRecord(row.payment_details)')
    expect(admin).toContain('FROM UNNEST($1::text[]) AS destination(email)')
    expect(admin).not.toContain('wiseEmailOtherUserEmail:')
  })

  it('serializes the final Wise insert against login-email changes', () => {
    const db = source('src/lib/db.ts')
    const createAt = db.indexOf('export async function createPayoutRequest(')
    const beginAt = db.indexOf("BEGIN ISOLATION LEVEL READ COMMITTED", createAt)
    const advisoryAt = db.indexOf('pg_advisory_xact_lock(', beginAt)
    const ownerLockAt = db.indexOf('SELECT id, email, email_verified', advisoryAt)
    const insertAt = db.indexOf('insertClient.query(insertStatement', ownerLockAt)
    const commitAt = db.indexOf("insertClient.query('COMMIT')", insertAt)
    expect(beginAt).toBeGreaterThan(createAt)
    expect(advisoryAt).toBeGreaterThan(beginAt)
    expect(ownerLockAt).toBeGreaterThan(advisoryAt)
    expect(insertAt).toBeGreaterThan(ownerLockAt)
    expect(commitAt).toBeGreaterThan(insertAt)
    expect(db).toContain('payout_owner.email_verified IS TRUE')
    expect(db).toContain("$8::jsonb ->> 'email'")
    expect(db).toContain('wisePayoutOwnerEmailLockKey(data.userId)')
  })

  it('retires the generic paid writer and keeps Wise ownership at the typed admin boundary', () => {
    const db = source('src/lib/db.ts')
    expect(db).not.toContain("} else if (newStatus === 'paid')")
    expect(db).toContain('export async function recordExternalPayoutPayment')

    const admin = source('src/app/api/admin/payouts/route.ts')
    expect(admin).toContain('recordExternalPayoutPayment({')
    expect(admin).toContain('ownerEmailVerified: payoutOwner?.emailVerified')
    expect(admin).toContain('gate: WISE_OWNER_EMAIL_UNVERIFIED_GATE')
  })

  it('hardens admin email changes at the Wise identity boundary', () => {
    const route = source('src/app/api/admin/users/change-email/route.ts')
    expect(route).toContain('rejectUnsafePublicJsonRequest(request)')
    expect(route).toContain('readBoundedUtf8RequestBody(')
    expect(route).toContain('RateLimitPresets.AUTH_STRICT')
    expect(route).toContain('wisePayoutOwnerEmailLockKey(normalizedUserId)')
    expect(route).toContain('email_verified = FALSE')
    expect(route).toContain("LOWER(BTRIM(COALESCE(payout.payment_method, ''))) = 'wise'")
    expect(route).toContain('parsePayoutPaymentDetailsRecord(')
    expect(route).toContain("gate: 'shared_payout_destination'")
    expect(route).toContain("'admin.user_email_change'")
  })
})
