import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getAccountById: vi.fn(),
  getLatestAccountAgreement: vi.fn(),
  insertAccountAgreement: vi.fn(),
  activateAccountFromAgreement: vi.fn(),
  updateUser: vi.fn(),
  ensureSchema: vi.fn(),
  rateLimit: vi.fn(),
  shipAdminOp: vi.fn(),
  resetPassword: vi.fn(),
  newPassword: vi.fn(),
  withSftpSession: vi.fn(),
  requestReport: vi.fn(),
  isRithmicConfigured: vi.fn(),
  listDir: vi.fn(),
  readLatestDump: vi.fn(),
  sqlQuery: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
  buildAgreementRules: vi.fn(),
  renderAgreementText: vi.fn(),
  signatureMatchesHolder: vi.fn(),
  cacheInvalidate: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getAccountById: mocks.getAccountById,
  getLatestAccountAgreement: mocks.getLatestAccountAgreement,
  insertAccountAgreement: mocks.insertAccountAgreement,
  activateAccountFromAgreement: mocks.activateAccountFromAgreement,
  updateUser: mocks.updateUser,
  ensureSchema: mocks.ensureSchema,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: { maxRequests: 5, windowMs: 60_000 } },
}))
vi.mock('@/lib/rithmic/admin-ops', () => ({ shipAdminOp: mocks.shipAdminOp }))
vi.mock('@/lib/rithmic/composer', () => ({ resetPassword: mocks.resetPassword }))
vi.mock('@/lib/rithmic/grant', () => ({ newPassword: mocks.newPassword }))
vi.mock('@/lib/rithmic/sftp', () => ({
  withSftpSession: mocks.withSftpSession,
  requestReport: mocks.requestReport,
  isRithmicConfigured: mocks.isRithmicConfigured,
  listDir: mocks.listDir,
  SFTP_FOLDERS: {
    COPERATIONS: '/coperations',
    ARCHIVE: '/archive',
    ERRORS: '/errors',
    UNPROCESSED: '/unprocessed',
    REPORT_ACCOUNTS: '/report_accounts',
    REPORT_ACCOUNT_CODE_RISK: '/report_account_code_risk',
  },
}))
vi.mock('@/lib/rithmic/reports', () => ({
  readLatestDump: mocks.readLatestDump,
  parseAccountsCsv: vi.fn(),
  parseAccountRiskCsv: vi.fn(),
  findAccountById: vi.fn(),
  findRiskById: vi.fn(),
}))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
}))
vi.mock('@/lib/accountAgreement', () => ({
  buildAgreementRules: mocks.buildAgreementRules,
  renderAgreementText: mocks.renderAgreementText,
  signatureMatchesHolder: mocks.signatureMatchesHolder,
  AGREEMENT_VERSION: 'test-v1',
}))
vi.mock('@/lib/cache', () => ({ cache: { invalidate: mocks.cacheInvalidate } }))

import { POST as resetPassword } from '@/app/api/dashboard/tradesea/reset-password/route'
import { POST as requestRefresh } from '@/app/api/tradesea/request-refresh/route'
import { GET as getMyAccount } from '@/app/api/tradesea/my-account/route'
import { GET as getCredentials } from '@/app/api/tradesea/credentials/route'
import {
  GET as getAgreement,
  POST as acceptAgreement,
} from '@/app/api/accounts/[accountId]/accept-agreement/route'

const USER = {
  id: 'user-1',
  email: 'trader@example.com',
  name: 'Test',
  surname: 'Trader',
  rithmicUserId: 'red-user-1',
  rithmicPassword: 'never-return-this',
}

const TRADESEA_ACCOUNT = {
  id: 'tradesea-account-1',
  userId: USER.id,
  provider: 'tradesea',
  volumetricaAccountId: 'tradesea:red0001',
  externalAccountId: 'red0001',
  status: 'awaiting_agreement',
  accountType: 'funded',
  accountSize: 50_000,
}

function request(
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: Record<string, unknown>,
): NextRequest {
  return new NextRequest(`https://pilot.test${path}`, {
    method,
    headers: {
      cookie: 'token=valid-token',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  mocks.verifyToken.mockReturnValue({ userId: USER.id })
  mocks.getUserById.mockResolvedValue(USER)
  mocks.getAccountsByUserId.mockResolvedValue([TRADESEA_ACCOUNT])
  mocks.getAccountById.mockResolvedValue(TRADESEA_ACCOUNT)
  mocks.getLatestAccountAgreement.mockResolvedValue(null)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.rateLimit.mockResolvedValue(null)
  mocks.getTradeseaReleaseDecision.mockImplementation((capability: string) => ({
    allowed: false,
    capability,
    ceiling: 'coming_soon',
    reason: 'runtime_control_missing',
  }))
})

describe('TradeSea customer self-service release ceiling', () => {
  it('blocks password reset after ownership, before schema or password/vendor mutation', async () => {
    const response = await resetPassword(
      request('/api/dashboard/tradesea/reset-password', 'POST'),
    )

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_customer_self_service_disabled',
    })
    expect(mocks.getUserById).toHaveBeenCalledWith(USER.id)
    expect(mocks.getAccountsByUserId).toHaveBeenCalledWith(USER.id)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_self_service_write')
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(mocks.newPassword).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })

  it('blocks report refresh before schema, throttle state, marker, or SFTP work', async () => {
    const response = await requestRefresh(
      request('/api/tradesea/request-refresh', 'POST'),
    )

    expect(response.status).toBe(503)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_vendor_read')
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.withSftpSession).not.toHaveBeenCalled()
    expect(mocks.requestReport).not.toHaveBeenCalled()
  })

  it('labels both customer-triggered report markers with customer_vendor_read', async () => {
    mocks.getTradeseaReleaseDecision.mockImplementation((capability: string) => ({
      allowed: true,
      capability,
      ceiling: 'internal_canary',
      reason: 'allowed_safe_operation',
    }))
    mocks.isRithmicConfigured.mockReturnValue(true)
    const fakeClient = { kind: 'mock-sftp-client' }
    mocks.withSftpSession.mockImplementation(async (_capability, callback) => callback(fakeClient))
    mocks.requestReport
      .mockResolvedValueOnce({ markerPath: '/report_accounts/marker.txt' })
      .mockResolvedValueOnce({ markerPath: '/report_account_code_risk/marker.txt' })

    const response = await requestRefresh(
      request('/api/tradesea/request-refresh', 'POST'),
    )

    expect(response.status).toBe(200)
    expect(mocks.requestReport).toHaveBeenCalledTimes(2)
    expect(mocks.requestReport).toHaveBeenNthCalledWith(
      1,
      fakeClient,
      '/report_accounts',
      'customer_vendor_read',
      expect.stringMatching(/^marker\.\d+\.user-user1\.txt$/),
    )
    expect(mocks.requestReport).toHaveBeenNthCalledWith(
      2,
      fakeClient,
      '/report_account_code_risk',
      'customer_vendor_read',
      expect.stringMatching(/^marker\.\d+\.user-user1\.txt$/),
    )
  })

  it('blocks my-account before queue payload, credentials, or SFTP reads', async () => {
    const response = await getMyAccount(request('/api/tradesea/my-account'))
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toMatchObject({ code: 'tradesea_customer_vendor_read_disabled' })
    expect(JSON.stringify(body)).not.toContain(USER.rithmicPassword)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_vendor_read')
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.withSftpSession).not.toHaveBeenCalled()
  })

  it('blocks explicit credential reveal before rate-limit or response disclosure', async () => {
    const response = await getCredentials(
      request('/api/tradesea/credentials?reveal=1'),
    )
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toMatchObject({ code: 'tradesea_customer_vendor_read_disabled' })
    expect(JSON.stringify(body)).not.toContain(USER.rithmicPassword)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_vendor_read')
    expect(mocks.rateLimit).not.toHaveBeenCalled()
  })

  it('blocks TradeSea agreement reads and writes before agreement persistence', async () => {
    const postResponse = await acceptAgreement(
      request('/api/accounts/tradesea-account-1/accept-agreement', 'POST', {
        signatureName: 'Test Trader',
        agree: true,
      }),
      { params: { accountId: TRADESEA_ACCOUNT.id } },
    )

    expect(postResponse.status).toBe(503)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_self_service_write')
    expect(mocks.getLatestAccountAgreement).not.toHaveBeenCalled()
    expect(mocks.insertAccountAgreement).not.toHaveBeenCalled()
    expect(mocks.activateAccountFromAgreement).not.toHaveBeenCalled()

    mocks.getTradeseaReleaseDecision.mockClear()
    const getResponse = await getAgreement(
      request('/api/accounts/tradesea-account-1/accept-agreement'),
      { params: { accountId: TRADESEA_ACCOUNT.id } },
    )

    expect(getResponse.status).toBe(503)
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('customer_vendor_read')
    expect(mocks.getLatestAccountAgreement).not.toHaveBeenCalled()
  })

  it('fails closed when an owned TradeSea account cannot be resolved', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([])

    const response = await getCredentials(
      request('/api/tradesea/credentials?reveal=1'),
    )
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(JSON.stringify(body)).not.toContain(USER.rithmicPassword)
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.rateLimit).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'refunded', 'provisioning', 'failed'])(
    'does not expose shared credentials when only a %s TradeSea row remains',
    async (status) => {
      mocks.getAccountsByUserId.mockResolvedValue([{
        ...TRADESEA_ACCOUNT,
        status,
      }])

      const response = await getCredentials(
        request('/api/tradesea/credentials?reveal=1'),
      )
      const body = await response.json()

      expect(response.status).toBe(404)
      expect(JSON.stringify(body)).not.toContain(USER.rithmicPassword)
      expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
      expect(mocks.rateLimit).not.toHaveBeenCalled()
    },
  )

  it('does not apply the TradeSea ceiling to a non-TradeSea agreement', async () => {
    mocks.getAccountById.mockResolvedValue({
      ...TRADESEA_ACCOUNT,
      id: 'vol-account-1',
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-account-1',
      externalAccountId: null,
    })

    const postResponse = await acceptAgreement(
      request('/api/accounts/vol-account-1/accept-agreement', 'POST', {}),
      { params: { accountId: 'vol-account-1' } },
    )
    expect(postResponse.status).toBe(400)
    await expect(postResponse.json()).resolves.toMatchObject({
      error: 'Signature is required.',
    })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()

    const getResponse = await getAgreement(
      request('/api/accounts/vol-account-1/accept-agreement'),
      { params: { accountId: 'vol-account-1' } },
    )
    expect(getResponse.status).toBe(200)
    await expect(getResponse.json()).resolves.toEqual({ signed: false })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
  })

  it('rejects agreement access before release admission when ownership mismatches', async () => {
    mocks.getAccountById.mockResolvedValue({
      ...TRADESEA_ACCOUNT,
      userId: 'another-user',
    })

    const response = await getAgreement(
      request('/api/accounts/tradesea-account-1/accept-agreement'),
      { params: { accountId: TRADESEA_ACCOUNT.id } },
    )

    expect(response.status).toBe(403)
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.getLatestAccountAgreement).not.toHaveBeenCalled()
  })
})
