import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireSupportAccess: vi.fn(),
  rateLimit: vi.fn(),
  verifyGrantPin: vi.fn(),
  logSupportAudit: vi.fn(),
  claimSupportAccountActionAttestationStrict: vi.fn(),
  completeSupportAccountActionAttestationStrict: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  getUserById: vi.fn(),
  listAccountsByFundedEvalAccountIdStrict: vi.fn(),
  retireWealthchartsEvaluation: vi.fn(),
  refreshUserBillingState: vi.fn(),
}))

vi.mock('@/lib/support-auth', () => ({
  requireSupportAccess: mocks.requireSupportAccess,
  supportJson: (body: unknown, init?: ResponseInit) => new Response(
    JSON.stringify(body),
    { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } },
  ),
}))
vi.mock('@/lib/support-audit', () => ({
  logSupportAudit: mocks.logSupportAudit,
  claimSupportAccountActionAttestationStrict:
    mocks.claimSupportAccountActionAttestationStrict,
  completeSupportAccountActionAttestationStrict:
    mocks.completeSupportAccountActionAttestationStrict,
}))
vi.mock('@/lib/support-dto', () => ({
  redactSupportFreeText: (value: unknown) => typeof value === 'string' ? value : '',
}))
vi.mock('@/lib/grant-pin', () => ({ verifyGrantPin: mocks.verifyGrantPin }))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: { maxRequests: 1, windowMs: 1 } },
}))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  getUserById: mocks.getUserById,
  listAccountsByFundedEvalAccountIdStrict: mocks.listAccountsByFundedEvalAccountIdStrict,
  refreshUserBillingState: mocks.refreshUserBillingState,
}))
vi.mock('@/lib/wealthcharts-eval-retirement', () => ({
  retireWealthchartsEvaluationWithLeaseHeld: mocks.retireWealthchartsEvaluation,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: async (
    _externalAccountId: string,
    work: () => Promise<unknown>,
  ) => work(),
}))

import { POST } from '@/app/api/support/accounts/retire-passed-eval/route'

const evaluation = {
  id: 'eval-1',
  userId: 'trader-1',
  provider: 'wealthcharts',
  externalAccountId: 'WC-EVAL-1',
  externalUserId: 'pf-trader-1',
  volumetricaAccountId: 'wealthcharts:WC-EVAL-1',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  status: 'upgraded',
  provisioningStatus: 'completed',
}

const funded = {
  id: 'funded-1',
  userId: 'trader-1',
  provider: 'wealthcharts',
  externalAccountId: 'WC-FUNDED-1',
  externalUserId: 'pf-trader-1',
  volumetricaAccountId: 'wealthcharts:WC-FUNDED-1',
  accountType: 'funded',
  accountSize: 50_000,
  accountStyle: 'track',
  status: 'active',
  provisioningStatus: 'completed',
  fundedEvalAccountId: 'eval-1',
}

function request(body: Record<string, unknown>) {
  return new NextRequest('https://pilot.test/api/support/accounts/retire-passed-eval', {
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
  mocks.verifyGrantPin.mockResolvedValue('Support Agent')
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.getAccountByIdStrict.mockResolvedValue(evaluation)
  mocks.getUserById.mockResolvedValue({ id: 'trader-1', email: 'trader@example.test' })
  mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([funded])
  mocks.retireWealthchartsEvaluation.mockResolvedValue({
    ok: true,
    alreadyRetired: false,
    status: 200,
    message: 'disabled',
  })
  mocks.refreshUserBillingState.mockResolvedValue(undefined)
  mocks.logSupportAudit.mockResolvedValue(undefined)
  mocks.claimSupportAccountActionAttestationStrict.mockResolvedValue('saa-1')
  mocks.completeSupportAccountActionAttestationStrict.mockResolvedValue(undefined)
})

describe('support passed-WealthCharts-evaluation retirement', () => {
  it('requires the personal PIN before looking up the account', async () => {
    mocks.verifyGrantPin.mockResolvedValue(null)

    const response = await POST(request({ accountId: 'eval-1', reason: 'stale eval' }))

    expect(response.status).toBe(403)
    expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
    expect(mocks.retireWealthchartsEvaluation).not.toHaveBeenCalled()
  })

  it('refuses malformed or ambiguous funded lineage', async () => {
    mocks.listAccountsByFundedEvalAccountIdStrict.mockResolvedValue([])

    const response = await POST(request({
      accountId: 'eval-1',
      reason: 'stale eval',
      grantPin: '1234',
    }))

    expect(response.status).toBe(409)
    expect(mocks.retireWealthchartsEvaluation).not.toHaveBeenCalled()
  })

  it('requires an exact account-bound live-portfolio attestation', async () => {
    const response = await POST(request({
      accountId: 'eval-1',
      reason: 'stale eval',
      grantPin: '1234',
      exposureAttestation: 'I checked it',
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'exposure_attestation_required',
    })
    expect(mocks.claimSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
    expect(mocks.retireWealthchartsEvaluation).not.toHaveBeenCalled()
  })

  it('disables at WealthCharts while preserving local upgraded history', async () => {
    const response = await POST(request({
      accountId: 'eval-1',
      reason: 'funded successor exists but eval is still visible',
      grantPin: '1234',
      exposureAttestation:
        'I VERIFIED WC-EVAL-1 HAS NO OPEN POSITIONS OR PENDING ORDERS',
    }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, localStatus: 'upgraded' })
    expect(mocks.retireWealthchartsEvaluation).toHaveBeenCalledWith('WC-EVAL-1')
    expect(mocks.claimSupportAccountActionAttestationStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        targetAccountId: 'eval-1',
        externalAccountId: 'WC-EVAL-1',
      }),
    )
    expect(mocks.completeSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      id: 'saa-1',
      state: 'applied',
      outcome: 'vendor_disable_confirmed',
    })
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'support.wc_eval_retire',
      targetAccountId: 'eval-1',
      result: 'success',
    }))
  })
})
