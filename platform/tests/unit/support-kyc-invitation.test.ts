import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY } from '@/lib/account-link-generation-schema'

const mocks = vi.hoisted(() => ({
  requireSupportAccess: vi.fn(),
  rateLimit: vi.fn(),
  logSupportAudit: vi.fn(),
  verifyGrantPin: vi.fn(),
  isIdenfyVerified: vi.fn(),
  recoverIdenfyClientIdForUser: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  countRailLockedPayoutsByUserIdStrict: vi.fn(),
  clearUserKycForReverification: vi.fn(),
  createKycLog: vi.fn(),
  sendKycReverificationEmail: vi.fn(),
  withKycSessionSideEffectLease: vi.fn(),
  bindUserIdenfyClientIdForCurrentSession: vi.fn(),
}))

vi.mock('@/lib/support-auth', () => ({
  requireSupportAccess: mocks.requireSupportAccess,
  supportJson: (body: unknown, init?: ResponseInit) => new Response(
    JSON.stringify(body),
    { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } },
  ),
}))
vi.mock('@/lib/support-audit', () => ({ logSupportAudit: mocks.logSupportAudit }))
vi.mock('@/lib/support-dto', () => ({
  redactSupportFreeText: (value: unknown) => typeof value === 'string' ? value : '',
}))
vi.mock('@/lib/grant-pin', () => ({ verifyGrantPin: mocks.verifyGrantPin }))
vi.mock('@/lib/kyc', () => ({
  isIdenfyVerified: mocks.isIdenfyVerified,
  recoverIdenfyClientIdForUser: mocks.recoverIdenfyClientIdForUser,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),
}))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  getUserById: mocks.getUserById,
  getUserByEmail: mocks.getUserByEmail,
  countRailLockedPayoutsByUserIdStrict: mocks.countRailLockedPayoutsByUserIdStrict,
  clearUserKycForReverification: mocks.clearUserKycForReverification,
  createKycLog: mocks.createKycLog,
  withKycSessionSideEffectLease: mocks.withKycSessionSideEffectLease,
  bindUserIdenfyClientIdForCurrentSession: mocks.bindUserIdenfyClientIdForCurrentSession,
}))
vi.mock('@/lib/email', () => ({
  sendKycReverificationEmail: mocks.sendKycReverificationEmail,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: { maxRequests: 1, windowMs: 1 } },
}))

import { POST } from '@/app/api/support/kyc/retrigger/route'

const target = {
  id: 'trader-1',
  email: 'trader@example.test',
  name: 'Trader',
  kycStatus: 'approved',
  kycProvider: 'manual',
}

function request(body: Record<string, unknown>) {
  return new NextRequest('https://pilot.test/api/support/kyc/retrigger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireSupportAccess.mockResolvedValue({
    actor: { user: { id: 'support-1', email: 'support@example.test' }, role: 'support' },
  })
  mocks.rateLimit.mockResolvedValue(null)
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.getUserById.mockResolvedValue(target)
  mocks.countRailLockedPayoutsByUserIdStrict.mockResolvedValue(0)
  mocks.clearUserKycForReverification.mockResolvedValue(true)
  mocks.createKycLog.mockResolvedValue(undefined)
  mocks.sendKycReverificationEmail.mockResolvedValue({ success: true })
  mocks.withKycSessionSideEffectLease.mockImplementation(
    async (_userId: string, work: () => Promise<unknown>) => work(),
  )
  mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
    clientId: 'trader-1_legacy',
    status: { clientId: 'trader-1_legacy', overall: 'DENIED' },
  })
  mocks.bindUserIdenfyClientIdForCurrentSession.mockResolvedValue(true)
  mocks.verifyGrantPin.mockResolvedValue('Support Agent')
  mocks.logSupportAudit.mockResolvedValue(undefined)
})

describe('support KYC invitation', () => {
  it('preserves a legacy manual approval until the trader initiates', async () => {
    mocks.isIdenfyVerified.mockReturnValue(false)

    const response = await POST(request({ userId: target.id, reason: 'legacy reverification' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      emailSent: true,
      verdictPreservedUntilInitiation: true,
    })
    expect(mocks.sendKycReverificationEmail).toHaveBeenCalledWith(
      target.email,
      target.name,
      null,
      { verdictPreservedUntilInitiation: true },
    )
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
    expect(mocks.verifyGrantPin).not.toHaveBeenCalled()
  })

  it('still PIN-gates and clears an existing iDenfy approval', async () => {
    mocks.isIdenfyVerified.mockReturnValue(true)

    const response = await POST(request({
      userId: target.id,
      reason: 'document expired',
      grantPin: '1234',
    }))

    expect(response.status).toBe(200)
    expect(mocks.verifyGrantPin).toHaveBeenCalledWith('1234')
    expect(mocks.clearUserKycForReverification).toHaveBeenCalledWith(target.id, {
      grantEligibilityBypass: true,
      expected: {
        status: target.kycStatus,
        provider: target.kycProvider,
        providerId: null,
        reverificationRequestedAt: null,
      },
    })
    expect(mocks.sendKycReverificationEmail).toHaveBeenCalledOnce()
  })

  it('refuses every reset while a payout is approved or processing', async () => {
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.countRailLockedPayoutsByUserIdStrict.mockResolvedValue(1)

    const response = await POST(request({ userId: target.id, reason: 'resend requested' }))

    expect(response.status).toBe(409)
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
    expect(mocks.sendKycReverificationEmail).not.toHaveBeenCalled()
  })

  it('fails closed before KYC writes or email when the payout rail read fails', async () => {
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.countRailLockedPayoutsByUserIdStrict.mockRejectedValue(
      new Error('payout rail read failed'),
    )

    const response = await POST(request({ userId: target.id, reason: 'resend requested' }))

    expect(response.status).toBe(500)
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
    expect(mocks.createKycLog).not.toHaveBeenCalled()
    expect(mocks.sendKycReverificationEmail).not.toHaveBeenCalled()
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'support.kyc_retrigger',
      result: 'failure',
    }))
  })

  it('reports the database race guard as a rail conflict without sending email', async () => {
    mocks.getUserById.mockResolvedValue({
      ...target,
      kycStatus: 'in_review',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-rail-race',
    })
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.clearUserKycForReverification.mockRejectedValue(
      Object.assign(new Error('rail changed'), {
        constraint: 'ck_kyc_reset_payout_rail_guard',
      }),
    )

    const response = await POST(request({ userId: target.id, reason: 'retry stuck session' }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'payout_on_rail' })
    expect(mocks.sendKycReverificationEmail).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'legacy manual approval invitation',
      user: target,
      idenfyApproved: false,
      grantPin: undefined,
    },
    {
      label: 'iDenfy-approved reset',
      user: target,
      idenfyApproved: true,
      grantPin: '1234',
    },
    {
      label: 'pending-verdict reset',
      user: {
        ...target,
        kycStatus: 'in_review',
        kycProvider: 'idenfy',
        kycProviderId: 'scan-pending-email',
      },
      idenfyApproved: false,
      grantPin: undefined,
    },
  ])('treats a resolved {success:false} as unsent for $label', async ({
    user,
    idenfyApproved,
    grantPin,
  }) => {
    mocks.getUserById.mockResolvedValue(user)
    mocks.isIdenfyVerified.mockReturnValue(idenfyApproved)
    mocks.sendKycReverificationEmail.mockResolvedValue({
      success: false,
      error: 'mail unavailable',
    })

    const response = await POST(request({
      userId: user.id,
      reason: 'resend requested',
      ...(grantPin ? { grantPin } : {}),
    }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, emailSent: false })
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'support.kyc_retrigger',
      result: 'failure',
    }))
  })

  it('reports a manual-approval invitation email failure without clearing the verdict', async () => {
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.sendKycReverificationEmail.mockRejectedValue(new Error('mail unavailable'))

    const response = await POST(request({ userId: target.id, reason: 'resend requested' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      emailSent: false,
      verdictPreservedUntilInitiation: true,
    })
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'support.kyc_retrigger',
      result: 'failure',
    }))
  })

  it('reissues the one-attempt eligibility permit when a replacement session sticks', async () => {
    const pending = {
      ...target,
      kycStatus: 'in_review',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-expired',
    }
    mocks.getUserById.mockResolvedValue(pending)
    mocks.isIdenfyVerified.mockReturnValue(false)

    const response = await POST(request({ userId: pending.id, reason: 'replacement session expired' }))

    expect(response.status).toBe(200)
    expect(mocks.clearUserKycForReverification).toHaveBeenCalledWith(pending.id, {
      grantEligibilityBypass: true,
      expected: {
        status: pending.kycStatus,
        provider: pending.kycProvider,
        providerId: 'scan-expired',
        reverificationRequestedAt: null,
      },
    })
  })

  it('binds a legacy clientId before clearing the scanRef on reset', async () => {
    const rejected = {
      ...target,
      kycStatus: 'rejected',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-old',
      kycRejectedReason: 'DOC_EXPIRED',
    }
    mocks.getUserById.mockResolvedValue(rejected)
    mocks.isIdenfyVerified.mockReturnValue(false)

    const response = await POST(request({ userId: rejected.id, reason: 'document expired' }))

    expect(response.status).toBe(200)
    expect(mocks.recoverIdenfyClientIdForUser).toHaveBeenCalledWith(rejected.id, 'scan-old')
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).toHaveBeenCalledWith({
      userId: rejected.id,
      scanRef: 'scan-old',
      clientId: 'trader-1_legacy',
    })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.clearUserKycForReverification.mock.invocationCallOrder[0])
    expect(mocks.createKycLog).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'scan-old',
      details: expect.objectContaining({ previousRejectedReason: 'DOC_EXPIRED' }),
    }))
  })

  it('refuses to reset a SUSPECTED scan into another duplicate-person attempt', async () => {
    const suspected = {
      ...target,
      kycStatus: 'in_review',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-suspected',
    }
    mocks.getUserById.mockResolvedValue(suspected)
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy',
      status: { clientId: 'trader-1_legacy', overall: 'SUSPECTED' },
    })

    const response = await POST(request({ userId: suspected.id, reason: 'retry requested' }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_suspected_escalation_required',
    })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
  })

  it('also refuses a DENIED scan that retains the duplicate-person fraud tag', async () => {
    const deniedDuplicate = {
      ...target,
      kycStatus: 'rejected',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-denied-duplicate',
    }
    mocks.getUserById.mockResolvedValue(deniedDuplicate)
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy',
      status: {
        clientId: 'trader-1_legacy',
        overall: 'DENIED',
        fraudTags: ['DUPLICATE_PERSONAL_DATA'],
      },
    })

    const response = await POST(request({
      userId: deniedDuplicate.id,
      reason: 'retry requested',
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_suspected_escalation_required',
    })
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
  })

  it('preserves a live vendor approval for exact provider sync instead of resetting it', async () => {
    const rejectedLocally = {
      ...target,
      kycStatus: 'rejected',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-now-approved',
    }
    mocks.getUserById.mockResolvedValue(rejectedLocally)
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy',
      status: {
        scanRef: 'scan-now-approved',
        clientId: 'trader-1_legacy',
        overall: 'APPROVED',
      },
    })

    const response = await POST(request({
      userId: rejectedLocally.id,
      reason: 'retry requested',
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_status_sync_required',
      scanRef: 'scan-now-approved',
    })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
  })

  it('fails closed when iDenfy does not return a resettable terminal status', async () => {
    const current = {
      ...target,
      kycStatus: 'rejected',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-unknown',
      kycIdenfyClientId: 'trader-1_legacy',
    }
    mocks.getUserById.mockResolvedValue(current)
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy',
      status: { clientId: 'trader-1_legacy', overall: 'UNRECOGNIZED' },
    })

    const response = await POST(request({ userId: current.id, reason: 'retry requested' }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_status_not_resettable',
    })
    expect(mocks.clearUserKycForReverification).not.toHaveBeenCalled()
  })

  it('returns a conflict instead of clearing when the observed KYC attempt changed', async () => {
    const pending = {
      ...target,
      kycStatus: 'in_review',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-old',
    }
    mocks.getUserById.mockResolvedValue(pending)
    mocks.isIdenfyVerified.mockReturnValue(false)
    mocks.clearUserKycForReverification.mockResolvedValue(false)

    const response = await POST(request({ userId: pending.id, reason: 'stuck session' }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'kyc_attempt_changed' })
    expect(mocks.clearUserKycForReverification).toHaveBeenCalledWith(pending.id, {
      grantEligibilityBypass: true,
      expected: {
        status: 'in_review',
        provider: 'idenfy',
        providerId: 'scan-old',
        reverificationRequestedAt: null,
      },
    })
    expect(mocks.sendKycReverificationEmail).not.toHaveBeenCalled()
  })

  it('implements the payout rail reader as a throwing strict query', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const start = db.indexOf('export async function countRailLockedPayoutsByUserIdStrict')
    const end = db.indexOf('export async function getLastPaidPayoutDate', start)
    const helper = db.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(helper).toContain("status IN ('approved', 'processing')")
    expect(helper).toContain('await sql.query(')
    expect(helper).not.toContain('catch')
  })

  it('installs an always-on database guard that serializes KYC resets with payout rail entry', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const start = db.indexOf('const KYC_PAYOUT_RAIL_GUARD_SQL')
    const end = db.indexOf('const PAYOUT_PROVIDER_PROOF_CONTRACT_FUNCTION_SQL', start)
    const guard = db.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(guard).toContain('${KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY}')
    expect(KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY).toContain('pg_advisory_xact_lock')
    expect(KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY).toContain("'kyc-payout-rail:' || target_user_id")
    expect(KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY).toContain("IN ('approved', 'processing')")
    expect(KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY).toContain(
      "LOWER(COALESCE(identity.kyc_provider, '')) = 'idenfy'",
    )
    expect(guard).toContain('BEFORE UPDATE OF kyc_status, kyc_provider, kyc_provider_id')
    expect(guard).toContain('BEFORE INSERT OR UPDATE OF status, user_id')
    expect(guard.match(/ENABLE ALWAYS TRIGGER/g)).toHaveLength(2)

    const install = db.indexOf("'kyc_payout_rail_guard_v1'")
    expect(install).toBeGreaterThan(end)
    expect(db.slice(install, install + 300)).toContain('KYC_PAYOUT_RAIL_GUARD_MIGRATION_KEY')
  })
})
