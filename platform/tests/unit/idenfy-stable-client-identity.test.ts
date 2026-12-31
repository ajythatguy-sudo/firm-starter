import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createIdenfySession,
  idenfyExternalRefForUser,
  isIdenfyClientIdForUser,
  stableIdenfyClientIdForUser,
} from '@/lib/idenfy'

const baseSession = {
  externalUserId: 'user_test_123',
  clientId: 'user_test_123_mtbrsw68',
  firstName: 'Test',
  lastName: 'Trader',
  email: 'trader@example.test',
  country: 'US',
  successUrl: 'https://pilot.test/kyc/success',
  errorUrl: 'https://pilot.test/kyc/error',
  unverifiedUrl: 'https://pilot.test/kyc/unverified',
  callbackUrl: 'https://pilot.test/api/webhooks/idenfy',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('stable iDenfy client identity', () => {
  it('sends the supplied clientId and bounded externalRef unchanged on every session', async () => {
    let scan = 0
    const fetchMock = vi.fn(async () => {
      scan += 1
      return new Response(JSON.stringify({
        authToken: `token-${scan}`,
        scanRef: `scan-${scan}`,
        clientId: baseSession.clientId,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const now = vi.spyOn(Date, 'now')
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(9_999_999)

    const first = await createIdenfySession(baseSession)
    const second = await createIdenfySession(baseSession)

    expect(first.clientId).toBe(baseSession.clientId)
    expect(second.clientId).toBe(baseSession.clientId)
    expect(now).not.toHaveBeenCalled()
    const bodies = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse(String((init as RequestInit).body)),
    )
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toMatchObject({
      clientId: baseSession.clientId,
      externalRef: baseSession.externalUserId,
    })
    expect(bodies[1]).toMatchObject({
      clientId: baseSession.clientId,
      externalRef: baseSession.externalUserId,
    })
  })

  it('persists one clientId and can recover scan history after support clears the attempt', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const historyStart = db.indexOf('export async function getLatestIdenfyScanRefForUser')
    const assignStart = db.indexOf('export async function assignUserIdenfyClientIdForInitiation')
    const bindStart = db.indexOf('export async function bindUserIdenfyClientIdForCurrentSession')
    const resetStart = db.indexOf('export async function clearUserKycForReverification')
    const resetEnd = db.indexOf('/**\n * KYC-event dedup', resetStart)

    expect(db).toContain("safeAddCol('users', 'kyc_idenfy_client_id', 'VARCHAR(100)')")
    expect(db).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_kyc_idenfy_client_id')
    expect(db.slice(historyStart, assignStart)).toContain('kyc_terminal_side_effect_outbox')
    expect(db.slice(historyStart, assignStart)).toContain("payload->>'providerId'")
    expect(db.slice(assignStart, bindStart)).toContain('kyc_initiation_claim_token = $2')
    expect(db.slice(assignStart, bindStart)).toContain('COALESCE(')
    const reset = db.slice(resetStart, resetEnd)
    expect(reset).toContain('kyc_provider_id = NULL')
    expect(reset.slice(reset.indexOf('UPDATE users'))).not.toContain('kyc_idenfy_client_id = NULL')
  })

  it('omits rather than truncates an externalRef beyond the vendor limit', async () => {
    const longUserId = 'u'.repeat(41)
    const clientId = stableIdenfyClientIdForUser(longUserId)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      authToken: 'token-long',
      scanRef: 'scan-long',
      clientId,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await createIdenfySession({
      ...baseSession,
      externalUserId: longUserId,
      clientId,
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body).not.toHaveProperty('externalRef')
    expect(idenfyExternalRefForUser(longUserId)).toBeNull()
  })

  it('uses a deterministic ASCII hash for unusual ids and recognises legacy ids', () => {
    const unusualUserId = `trader_${'é'.repeat(60)}`
    const first = stableIdenfyClientIdForUser(unusualUserId)
    const second = stableIdenfyClientIdForUser(unusualUserId)

    expect(first).toBe(second)
    expect(first).toMatch(/^rlu_[0-9a-f]{64}$/)
    expect(isIdenfyClientIdForUser(first, unusualUserId)).toBe(true)
    expect(isIdenfyClientIdForUser('user_test_123_mtbrsw68', 'user_test_123')).toBe(true)
    expect(isIdenfyClientIdForUser('someone_else_mtbrsw68', 'user_test_123')).toBe(false)
    expect(isIdenfyClientIdForUser('user_test_123_other-user', 'user_test_123')).toBe(false)
  })

  it('rejects a token response that changes the requested customer identity', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      authToken: 'token-mismatch',
      scanRef: 'scan-mismatch',
      clientId: 'different-customer',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))

    await expect(createIdenfySession(baseSession)).rejects.toThrow(
      'different clientId than requested',
    )
  })
})
