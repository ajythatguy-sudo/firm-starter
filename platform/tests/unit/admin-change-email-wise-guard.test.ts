import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  rateLimit: vi.fn(),
  connect: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  getUserById: mocks.getUserById,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: { maxRequests: 20, windowMs: 1 } },
}))
vi.mock('@vercel/postgres', () => ({
  sql: { connect: mocks.connect },
}))

import { POST } from '@/app/api/admin/users/change-email/route'

function request(input: {
  body?: string
  origin?: string
  contentType?: string
  token?: string | null
} = {}) {
  const headers = new Headers({
    'content-type': input.contentType ?? 'application/json',
    origin: input.origin ?? 'https://pilot.test',
    'sec-fetch-site': 'same-origin',
  })
  if (input.token !== null) {
    headers.set('cookie', `token=${input.token ?? 'admin-token'}`)
  }
  return new NextRequest(
    'https://pilot.test/api/admin/users/change-email',
    {
      method: 'POST',
      headers,
      body: input.body ?? JSON.stringify({
        userId: 'target-user',
        newEmail: 'new@example.com',
      }),
    },
  )
}

function clientFor(input: {
  targetWisePayout?: boolean
  destinationCandidates?: any[]
  updateError?: any
} = {}) {
  const statements: string[] = []
  const client = {
    query: vi.fn(async (statement: string) => {
      const text = String(statement)
      statements.push(text)
      if (text.includes('WHERE id <> $2')) {
        return { rows: [], rowCount: 0 }
      }
      if (text.includes('SELECT id, email') && text.includes('FROM users')) {
        return {
          rows: [{ id: 'target-user', email: 'old@example.com' }],
          rowCount: 1,
        }
      }
      if (text.includes('AS blocked')) {
        return {
          rows: [{ blocked: input.targetWisePayout === true }],
          rowCount: 1,
        }
      }
      if (text.includes('SELECT payout.id, payout.user_id')) {
        return {
          rows: input.destinationCandidates ?? [],
          rowCount: input.destinationCandidates?.length ?? 0,
        }
      }
      if (text.includes('UPDATE users')) {
        if (input.updateError) throw input.updateError
        return { rows: [{ id: 'target-user' }], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    }),
    release: vi.fn(),
  }
  return { client, statements }
}

describe('admin email mutation Wise identity guard', () => {
  beforeEach(() => {
    mocks.verifyToken.mockReset().mockReturnValue({ userId: 'admin-user' })
    mocks.getUserById.mockReset().mockResolvedValue({
      id: 'admin-user',
      email: 'admin@example.com',
      isAdmin: true,
    })
    mocks.ensureSchemaStrict.mockReset().mockResolvedValue(undefined)
    mocks.rateLimit.mockReset().mockResolvedValue(null)
    mocks.connect.mockReset()
  })

  it('requires bounded same-origin JSON before opening a database transaction', async () => {
    expect((await POST(request({ origin: 'https://attacker.example' }))).status)
      .toBe(403)
    expect((await POST(request({ contentType: 'text/plain' }))).status)
      .toBe(415)
    expect((await POST(request({
      body: JSON.stringify({ padding: 'x'.repeat(5_000) }),
    }))).status).toBe(413)
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it('blocks any Wise payout history without changing or auditing the user', async () => {
    const { client, statements } = clientFor({ targetWisePayout: true })
    mocks.connect.mockResolvedValue(client)

    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'wise_payout_email_change_blocked',
    })
    expect(statements).toContain('ROLLBACK')
    expect(statements.some(text => text.includes('UPDATE users'))).toBe(false)
    expect(statements.some(text => text.includes('INSERT INTO support_audit_log')))
      .toBe(false)
  })

  it('blocks an exact destination in another owner\'s legacy wrapper', async () => {
    const { client, statements } = clientFor({
      destinationCandidates: [{
        id: 'old-payout',
        user_id: 'other-user',
        payment_details: {
          value: JSON.stringify({ type: 'wise', email: 'new@example.com' }),
        },
      }],
    })
    mocks.connect.mockResolvedValue(client)

    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'shared_payout_destination',
    })
    expect(statements).toContain('ROLLBACK')
    expect(statements.some(text => text.includes('UPDATE users'))).toBe(false)
  })

  it('blocks a top-level JSON string with non-space edge whitespace', async () => {
    const { client } = clientFor({
      destinationCandidates: [{
        id: 'old-payout',
        user_id: 'other-user',
        payment_details: JSON.stringify(JSON.stringify({
          type: 'wise',
          email: '\tnew@example.com\u00a0',
        })),
      }],
    })
    mocks.connect.mockResolvedValue(client)

    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'shared_payout_destination',
    })
    const candidateQuery = String(
      client.query.mock.calls.find(call =>
        String(call[0]).includes('SELECT payout.id, payout.user_id'),
      )?.[0] ?? '',
    )
    expect(candidateQuery).toContain('payment_details::text')
  })

  it('resets verification and commits the strict audit with the email update', async () => {
    const { client, statements } = clientFor()
    mocks.connect.mockResolvedValue(client)

    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true })
    const updateAt = statements.findIndex(text => text.includes('UPDATE users'))
    const verificationCodesAt = statements.findIndex(text =>
      text.includes('DELETE FROM email_verification_codes'),
    )
    const authTokensAt = statements.findIndex(text =>
      text.includes('DELETE FROM auth_tokens'),
    )
    const resetTokensAt = statements.findIndex(text =>
      text.includes('DELETE FROM password_reset_tokens'),
    )
    const auditAt = statements.findIndex(text => text.includes('INSERT INTO support_audit_log'))
    const commitAt = statements.findIndex(text => text === 'COMMIT')
    expect(statements[updateAt]).toContain('email_verified = FALSE')
    expect(verificationCodesAt).toBeGreaterThan(updateAt)
    expect(authTokensAt).toBeGreaterThan(verificationCodesAt)
    expect(resetTokensAt).toBeGreaterThan(authTokensAt)
    expect(auditAt).toBeGreaterThan(resetTokensAt)
    expect(commitAt).toBeGreaterThan(auditAt)
    expect(client.release).toHaveBeenCalledWith(false)
  })

  it('rolls back and maps a concurrent email uniqueness loss to 409', async () => {
    const unique = Object.assign(new Error('duplicate email'), {
      code: '23505',
      constraint: 'uniq_users_email',
    })
    const { client, statements } = clientFor({ updateError: unique })
    mocks.connect.mockResolvedValue(client)

    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(statements).toContain('ROLLBACK')
    expect(statements.some(text => text.includes('INSERT INTO support_audit_log')))
      .toBe(false)
  })
})
