import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  sqlTag: vi.fn(),
  sqlConnect: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
}))

vi.mock('@vercel/postgres', () => {
  const tag: any = (...args: any[]) => mocks.sqlTag(...args)
  tag.query = mocks.sqlQuery
  tag.connect = mocks.sqlConnect
  return { sql: tag }
})

import { verifyEmailCode } from '@/lib/db'

function queryText(call: unknown[]): string {
  return String(call[0] ?? '')
}

describe('email verification vs admin email-change serialization', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.sqlConnect.mockResolvedValue({
      query: mocks.clientQuery,
      release: mocks.release,
    })
  })

  it('verifies only a code bound to the current locked account email', async () => {
    mocks.clientQuery.mockImplementation(async (statement: string) => {
      const query = String(statement)
      if (query.includes('FROM users')) {
        return { rows: [{ id: 'user-1', email: ' New@Example.com ' }] }
      }
      if (query.includes('FROM email_verification_codes')) {
        return { rows: [{ id: 'code-1', email: '\tnew@example.com\u00a0' }] }
      }
      if (query.includes('DELETE FROM email_verification_codes')) {
        return { rows: [{ id: 'code-1' }] }
      }
      if (query.includes('UPDATE users')) {
        return { rows: [{ id: 'user-1' }] }
      }
      return { rows: [] }
    })

    await expect(verifyEmailCode('user-1', '123456')).resolves.toBe(true)

    const statements = mocks.clientQuery.mock.calls.map(queryText)
    const beginAt = statements.findIndex(query => query.includes('BEGIN ISOLATION'))
    const advisoryAt = statements.findIndex(query => query.includes('pg_advisory_xact_lock'))
    const ownerAt = statements.findIndex(query => query.includes('FROM users'))
    const codeAt = statements.findIndex(query => query.includes('FROM email_verification_codes'))
    const deleteAt = statements.findIndex(query => query.includes('DELETE FROM email_verification_codes'))
    const updateAt = statements.findIndex(query => query.includes('UPDATE users'))
    const commitAt = statements.findIndex(query => query === 'COMMIT')
    expect(beginAt).toBeGreaterThanOrEqual(0)
    expect(advisoryAt).toBeGreaterThan(beginAt)
    expect(ownerAt).toBeGreaterThan(advisoryAt)
    expect(codeAt).toBeGreaterThan(ownerAt)
    expect(deleteAt).toBeGreaterThan(codeAt)
    expect(updateAt).toBeGreaterThan(deleteAt)
    expect(commitAt).toBeGreaterThan(updateAt)
    expect(mocks.clientQuery.mock.calls[advisoryAt][1]).toEqual([
      'wise-payout-owner-email:v1:user-1',
    ])
    expect(mocks.clientQuery.mock.calls[updateAt][1]).toEqual([
      'user-1',
      ' New@Example.com ',
    ])
    expect(mocks.release).toHaveBeenCalledWith(false)
  })

  it('cannot apply an old-email code after the account has been renamed', async () => {
    mocks.clientQuery.mockImplementation(async (statement: string) => {
      const query = String(statement)
      if (query.includes('FROM users')) {
        return { rows: [{ id: 'user-1', email: 'new@example.com' }] }
      }
      if (query.includes('FROM email_verification_codes')) {
        return { rows: [{ id: 'old-code', email: 'old@example.com' }] }
      }
      return { rows: [] }
    })

    await expect(verifyEmailCode('user-1', '123456')).resolves.toBe(false)

    const statements = mocks.clientQuery.mock.calls.map(queryText)
    expect(statements).toContain('ROLLBACK')
    expect(statements.some(query => query.includes('DELETE FROM email_verification_codes')))
      .toBe(false)
    expect(statements.some(query => query.includes('UPDATE users'))).toBe(false)
    expect(statements).not.toContain('COMMIT')
    expect(mocks.release).toHaveBeenCalledWith(false)
  })
})
