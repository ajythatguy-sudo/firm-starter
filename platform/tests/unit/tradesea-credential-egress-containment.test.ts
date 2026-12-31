import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  redactAdminUserSecrets,
  toAdminTradeseaDispatchDto,
} from '@/lib/admin-secret-egress'
import {
  safeRithmicErrorSummary,
  summarizeRithmicErrorEvidence,
  summarizeRithmicFileEvidence,
} from '@/lib/rithmic/evidence-safety'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getUsersPaginated: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getAccountStatistics: vi.fn(),
  getTradesByVolAccountId: vi.fn(),
  getWealthchartsFillsByExternalAccountId: vi.fn(),
  getLatestWealthchartsSnapshot: vi.fn(),
  getPayoutRequestsByUserId: vi.fn(),
  getPaymentsByUserId: vi.fn(),
  getCommissionsByAffiliateId: vi.fn(),
  getReferralsByAffiliateId: vi.fn(),
  listRithmicBatches: vi.fn(),
  sqlQuery: vi.fn(),
  rateLimit: vi.fn(),
  isRithmicConfigured: vi.fn(),
  withSftpSession: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getUsersPaginated: mocks.getUsersPaginated,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getAccountStatistics: mocks.getAccountStatistics,
  getTradesByVolAccountId: mocks.getTradesByVolAccountId,
  getWealthchartsFillsByExternalAccountId: mocks.getWealthchartsFillsByExternalAccountId,
  getLatestWealthchartsSnapshot: mocks.getLatestWealthchartsSnapshot,
  getPayoutRequestsByUserId: mocks.getPayoutRequestsByUserId,
  getPaymentsByUserId: mocks.getPaymentsByUserId,
  getCommissionsByAffiliateId: mocks.getCommissionsByAffiliateId,
  getReferralsByAffiliateId: mocks.getReferralsByAffiliateId,
  listRithmicBatches: mocks.listRithmicBatches,
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: {} },
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/rithmic/sftp', () => ({
  isRithmicConfigured: mocks.isRithmicConfigured,
  withSftpSession: mocks.withSftpSession,
  listDir: mocks.listDir,
  getFile: mocks.getFile,
  SFTP_FOLDERS: {
    IN_FLIGHT: 'RithmicTest/in_flight',
    COPERATIONS: 'RithmicTest/coperations',
    ARCHIVE: 'RithmicTest/archive',
    ERRORS: 'RithmicTest/errors',
    UNPROCESSED: 'RithmicTest/unprocessed_files',
    AUDIT_TRAIL: 'audit_trail_RithmicTest',
    REPORT_ACCOUNTS: 'report_accounts_RithmicTest',
    REPORT_USERS: 'report_users_RithmicTest',
    REPORT_RELATIONSHIPS: 'report_relationships_RithmicTest',
    REPORT_ACCOUNT_CODE_RISK: 'report_account_code_risk_RithmicTest',
    REPORT_PRODUCT_CODE_RISK: 'report_product_code_risk_RithmicTest',
    REPORT_ENTITLEMENTS: 'report_entitlements_RithmicTest',
    FILLS: 'fills_RithmicTest',
    PERFORMANCE_REPORTS: 'performance_reports_RithmicTest',
  },
}))

vi.mock('@/lib/rithmic/reports', () => ({
  readLatestDump: vi.fn(),
  parseAccountsCsv: vi.fn(),
  parseAccountRiskCsv: vi.fn(),
  findAccountById: vi.fn(),
  findRiskById: vi.fn(),
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
}))

import { GET as getAdminUsers } from '@/app/api/admin/users/route'
import { GET as getAdminUserDetail } from '@/app/api/admin/users/[userId]/route'
import { GET as getTradeseaDispatches } from '@/app/api/admin/tradesea/dispatches/route'
import { GET as getTradeseaSftpPreview } from '@/app/api/admin/tradesea/sftp/preview/route'
import { GET as getTradeseaCredentials } from '@/app/api/tradesea/credentials/route'
import { GET as getTradeseaMyAccount } from '@/app/api/tradesea/my-account/route'

const USER_PASSWORD = 'rithmic-user-plaintext'
const BATCH_PASSWORD = 'rithmic-batch-plaintext'
const ENCRYPTED_BATCH_PASSWORD = 'enc:v1:must-not-cross-the-response-boundary'
const VOL_PASSWORD = 'volumetrica-plaintext'
const SITE_HASH = 'bcrypt-site-hash'
const RAW_LAST_ERROR = `Rithmic archived with row errors: rejected password=${BATCH_PASSWORD}`
const RAW_ERR_EVIDENCE = [
  `add_user,Trader,PFMIB,PFMTrader,Test,Trader,${BATCH_PASSWORD},trader@example.com`,
  `error code 6: rejected row at 1 Private Lane with token=${ENCRYPTED_BATCH_PASSWORD}`,
].join('\n')

function request(url: string): NextRequest {
  return new NextRequest(url, {
    headers: { cookie: 'token=valid-session' },
  })
}

describe('credential-egress DTOs', () => {
  it('drops every server-side user password without mutating the input', () => {
    const raw = {
      id: 'user-1',
      email: 'trader@example.com',
      passwordHash: SITE_HASH,
      volumetricaPassword: VOL_PASSWORD,
      rithmicPassword: USER_PASSWORD,
      rithmicUserId: 'PFMTrader',
    }

    const safe = redactAdminUserSecrets(raw)

    expect(safe).toEqual({
      id: 'user-1',
      email: 'trader@example.com',
      rithmicUserId: 'PFMTrader',
    })
    expect(raw.rithmicPassword).toBe(USER_PASSWORD)
  })

  it('allowlists dispatch fields and never carries the raw recovery payload', () => {
    const safe = toAdminTradeseaDispatchDto({
      id: 'batch-1',
      opType: 'grant_account',
      accountId: null,
      userId: 'user-1',
      payloadJson: {
        externalUserId: 'PFMTrader',
        externalAccountId: 'red00000100',
        password: BATCH_PASSWORD,
        encryptedPassword: ENCRYPTED_BATCH_PASSWORD,
        email: 'trader@example.com',
        name: 'Trader',
        nested: { token: 'secret-token' },
      },
      status: 'submitted',
      createdAt: '2026-07-29T00:00:00.000Z',
      submittedAt: '2026-07-29T00:00:01.000Z',
      submittedFilename: 'PFM.batch.csv',
      completedAt: null,
      failedAt: null,
      lastError: RAW_LAST_ERROR,
      attempts: 1,
    })
    const serialized = JSON.stringify(safe)

    expect(safe.externalUserId).toBe('PFMTrader')
    expect(safe.externalAccountId).toBe('red00000100')
    expect(safe).not.toHaveProperty('payloadJson')
    expect(safe.lastError).toMatch(/^vendor_row_error; evidence=[a-f0-9]{16}$/)
    expect(serialized).not.toContain(BATCH_PASSWORD)
    expect(serialized).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(serialized).not.toContain('secret-token')
    expect(serialized).not.toContain('trader@example.com')
  })
})

describe('Rithmic evidence sanitizers', () => {
  it('turns raw .err evidence into non-reversible metadata', () => {
    const summary = summarizeRithmicErrorEvidence(RAW_ERR_EVIDENCE)

    expect(summary).toContain('rithmic_row_error')
    expect(summary).toContain('ops=add_user')
    expect(summary).toContain('codes=6')
    expect(summary).toMatch(/sha256=[a-f0-9]{16}$/)
    expect(summary).not.toContain(BATCH_PASSWORD)
    expect(summary).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(summary).not.toContain('trader@example.com')
    expect(summary).not.toContain('1 Private Lane')
  })

  it('never carries raw file fields or legacy last_error text', () => {
    const fileEvidence = summarizeRithmicFileEvidence('PFM.batch.csv', RAW_ERR_EVIDENCE)
    const errorSummary = safeRithmicErrorSummary(RAW_LAST_ERROR)
    const serialized = JSON.stringify({ fileEvidence, errorSummary })

    expect(fileEvidence).toMatchObject({
      filename: 'PFM.batch.csv',
      operations: ['add_user'],
    })
    expect(errorSummary).toMatch(/^vendor_row_error; evidence=[a-f0-9]{16}$/)
    expect(serialized).not.toContain(BATCH_PASSWORD)
    expect(serialized).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('1 Private Lane')
  })
})

describe('credential-egress routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyToken.mockReturnValue({ userId: 'admin-1' })
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.rateLimit.mockResolvedValue(null)
    mocks.getUserById.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      isAdmin: true,
    })
    mocks.getAccountsByUserId.mockResolvedValue([])
    mocks.getPayoutRequestsByUserId.mockResolvedValue([])
    mocks.getPaymentsByUserId.mockResolvedValue([])
    mocks.isRithmicConfigured.mockReturnValue(false)
    mocks.getTradeseaReleaseDecision.mockImplementation((capability: string) => ({
      allowed: true,
      capability,
      ceiling: 'internal_canary',
      reason: 'allowed_safe_operation',
    }))
  })

  it('/api/admin/users strips the decrypted Rithmic password', async () => {
    mocks.getUsersPaginated.mockResolvedValue({
      users: [{
        id: 'user-1',
        email: 'trader@example.com',
        passwordHash: SITE_HASH,
        volumetricaPassword: VOL_PASSWORD,
        rithmicPassword: USER_PASSWORD,
        rithmicUserId: 'PFMTrader',
      }],
      total: 1,
    })

    const response = await getAdminUsers(request('https://example.com/api/admin/users'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.users[0]).toEqual({
      id: 'user-1',
      email: 'trader@example.com',
      rithmicUserId: 'PFMTrader',
    })
    expect(JSON.stringify(body)).not.toContain(USER_PASSWORD)
    expect(JSON.stringify(body)).not.toContain(VOL_PASSWORD)
    expect(JSON.stringify(body)).not.toContain(SITE_HASH)
  })

  it('/api/admin/users/[userId] strips every decrypted password', async () => {
    mocks.getUserById
      .mockResolvedValueOnce({
        id: 'admin-1',
        email: 'admin@example.com',
        isAdmin: true,
      })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'trader@example.com',
        passwordHash: SITE_HASH,
        volumetricaPassword: VOL_PASSWORD,
        rithmicPassword: USER_PASSWORD,
        rithmicUserId: 'PFMTrader',
      })

    const response = await getAdminUserDetail(
      request('https://example.com/api/admin/users/user-1'),
      { params: Promise.resolve({ userId: 'user-1' }) },
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.user).toEqual({
      id: 'user-1',
      email: 'trader@example.com',
      rithmicUserId: 'PFMTrader',
    })
    expect(JSON.stringify(body)).not.toContain(USER_PASSWORD)
    expect(JSON.stringify(body)).not.toContain(VOL_PASSWORD)
    expect(JSON.stringify(body)).not.toContain(SITE_HASH)
  })

  it('/api/admin/tradesea/dispatches returns identifiers without its secret payload', async () => {
    mocks.listRithmicBatches.mockResolvedValue([{
      id: 'batch-1',
      opType: 'grant_account',
      accountId: null,
      userId: 'user-1',
      payloadJson: {
        externalUserId: 'PFMTrader',
        externalAccountId: 'red00000100',
        password: BATCH_PASSWORD,
        encryptedPassword: ENCRYPTED_BATCH_PASSWORD,
        email: 'trader@example.com',
        address: '1 Private Lane',
      },
      status: 'submitted',
      createdAt: '2026-07-29T00:00:00.000Z',
      submittedAt: '2026-07-29T00:00:01.000Z',
      submittedFilename: 'PFM.batch.csv',
      completedAt: null,
      failedAt: null,
      lastError: RAW_LAST_ERROR,
      attempts: 1,
    }])

    const response = await getTradeseaDispatches(
      request('https://example.com/api/admin/tradesea/dispatches?limit=50'),
    )
    const body = await response.json()
    const serialized = JSON.stringify(body)

    expect(response.status).toBe(200)
    expect(body.batches[0]).toMatchObject({
      id: 'batch-1',
      externalUserId: 'PFMTrader',
      externalAccountId: 'red00000100',
    })
    expect(body.batches[0]).not.toHaveProperty('payloadJson')
    expect(serialized).not.toContain(BATCH_PASSWORD)
    expect(serialized).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('1 Private Lane')
    expect(serialized).not.toContain(RAW_LAST_ERROR)
  })

  it('/api/admin/tradesea/sftp/preview returns evidence metadata, never raw file content', async () => {
    mocks.isRithmicConfigured.mockReturnValue(true)
    mocks.withSftpSession.mockImplementation(
      async (_capability: string, run: (client: object) => unknown) => run({}),
    )
    mocks.getFile.mockResolvedValue(Buffer.from(RAW_ERR_EVIDENCE, 'utf8'))

    const response = await getTradeseaSftpPreview(
      request('https://example.com/api/admin/tradesea/sftp/preview?folder=COPERATIONS&file=PFM.batch.csv'),
    )
    const body = await response.json()
    const serialized = JSON.stringify(body)

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(body).not.toHaveProperty('content')
    expect(body.evidence).toMatchObject({
      filename: 'PFM.batch.csv',
      operations: ['add_user'],
    })
    expect(serialized).not.toContain(BATCH_PASSWORD)
    expect(serialized).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('1 Private Lane')
  })

  it('/api/tradesea/my-account never returns either password source', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'user-1' })
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      rithmicUserId: 'PFMTrader',
      rithmicPassword: USER_PASSWORD,
    })
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'tradesea-account-1',
      provider: 'tradesea',
      externalAccountId: 'red00000100',
      status: 'active',
    }])
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: 'batch-1',
        status: 'submitted',
        created_at: '2026-07-29T00:00:00.000Z',
        submitted_at: '2026-07-29T00:00:01.000Z',
        submitted_filename: 'PFM.batch.csv',
        completed_at: null,
        failed_at: null,
        last_error: RAW_LAST_ERROR,
        payload_json: {
          externalUserId: 'PFMTrader',
          externalAccountId: 'red00000100',
          password: BATCH_PASSWORD,
          encryptedPassword: ENCRYPTED_BATCH_PASSWORD,
          accountSize: 50_000,
          accountType: 'evaluation',
          billingStyle: 'standard',
        },
      }],
    })

    const response = await getTradeseaMyAccount(
      request('https://example.com/api/tradesea/my-account'),
    )
    const body = await response.json()
    const serialized = JSON.stringify(body)

    expect(response.status).toBe(200)
    expect(body).not.toHaveProperty('credentials')
    expect(body.batch).not.toHaveProperty('externalUserId')
    expect(body.batch.externalAccountId).toBe('red00000100')
    expect(serialized).not.toContain(USER_PASSWORD)
    expect(serialized).not.toContain(BATCH_PASSWORD)
    expect(serialized).not.toContain(ENCRYPTED_BATCH_PASSWORD)
    expect(serialized).not.toContain(RAW_LAST_ERROR)
  })

  it('keeps plaintext credentials behind the explicit reveal query', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'user-1' })
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      rithmicUserId: 'PFMTrader',
      rithmicPassword: USER_PASSWORD,
    })
    mocks.getAccountsByUserId.mockResolvedValue([{
      id: 'tradesea-account-1',
      provider: 'tradesea',
      externalAccountId: 'red00000100',
      status: 'active',
    }])

    const summaryResponse = await getTradeseaCredentials(
      request('https://example.com/api/tradesea/credentials'),
    )
    const summary = await summaryResponse.json()
    expect(summary).toEqual({
      rithmicUserId: 'PFMTrader',
      hasPassword: true,
    })

    const revealResponse = await getTradeseaCredentials(
      request('https://example.com/api/tradesea/credentials?reveal=1'),
    )
    const reveal = await revealResponse.json()
    expect(reveal).toEqual({
      rithmicUserId: 'PFMTrader',
      hasPassword: true,
      rithmicPassword: USER_PASSWORD,
    })
  })
})

describe('credential-egress source guards', () => {
  const repoRoot = process.cwd()
  const read = (relative: string) => fs.readFileSync(path.join(repoRoot, relative), 'utf8')

  it('routes generic admin users through the shared secret redactor', () => {
    for (const file of [
      'src/app/api/admin/users/route.ts',
      'src/app/api/admin/users/[userId]/route.ts',
    ]) {
      expect(read(file), file).toContain('redactAdminUserSecrets')
    }
  })

  it('keeps raw Rithmic payloads and implicit credentials out of route responses', () => {
    const dispatches = read('src/app/api/admin/tradesea/dispatches/route.ts')
    expect(dispatches).toContain('batches.map(toAdminTradeseaDispatchDto)')
    expect(dispatches).not.toContain('batches })')

    const myAccount = read('src/app/api/tradesea/my-account/route.ts')
    expect(myAccount).not.toContain('payloadJson.password')
    expect(myAccount).not.toMatch(/credentials\s*:/)
    expect(myAccount).not.toMatch(/rithmicPassword\s*:/)
  })

  it('stores grant recovery credentials encrypted and keeps the retired implicit widget deleted', () => {
    const grant = read('src/lib/rithmic/grant.ts')
    const payloadBlock = grant.match(/payloadJson:\s*\{([\s\S]*?)filename,/)

    expect(payloadBlock, 'grant payload_json block').not.toBeNull()
    expect(payloadBlock?.[1]).toMatch(/^\s*encryptedPassword\s*,/m)
    expect(payloadBlock?.[1]).not.toMatch(/^\s*password\s*,/m)
    expect(grant).not.toContain('await updateUser(input.user.id')
    expect(read('src/lib/rithmic/poll.ts'))
      .toContain('promoted clean-ack Rithmic credentials')
    expect(
      fs.existsSync(path.join(repoRoot, 'src/components/dashboard/TradeseaConnectWidget.tsx')),
    ).toBe(false)
  })

  it('summarizes vendor evidence before ordinary routes or alerts can return it', () => {
    const poll = read('src/lib/rithmic/poll.ts')
    const liveState = read('src/app/api/admin/tradesea/live-state/route.ts')
    const preview = read('src/app/api/admin/tradesea/sftp/preview/route.ts')

    expect(poll).toContain('summarizeRithmicErrorEvidence')
    expect(liveState).toContain('summarizeRithmicErrorEvidence')
    expect(liveState).not.toContain('errPreview')
    expect(preview).toContain('summarizeRithmicFileEvidence')
    expect(preview).not.toMatch(/\bcontent\s*:/)
  })

  it('preserves the dedicated reveal-on-click endpoint', () => {
    const credentials = read('src/app/api/tradesea/credentials/route.ts')
    expect(credentials).toContain("searchParams.get('reveal') === '1'")
    expect(credentials).toContain("reveal ? { rithmicPassword: user.rithmicPassword || null } : {}")
  })
})
