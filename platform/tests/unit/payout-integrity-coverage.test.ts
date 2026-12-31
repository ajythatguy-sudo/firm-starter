import { beforeEach, describe, expect, it, vi } from 'vitest'

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }))

vi.mock('@vercel/postgres', () => ({
  sql: { query: queryMock },
}))

vi.mock('@/lib/payout-fraud-gate', () => ({
  checkFraudBlocklist: vi.fn(async () => null),
  checkMultiAccountByAddress: vi.fn(async () => null),
}))

import { runIntegrityChecks } from '@/lib/payout-integrity-checks'

describe('payout integrity evidence coverage', () => {
  beforeEach(() => {
    queryMock.mockReset()
    queryMock.mockResolvedValue({ rows: [] })
  })

  it('fails closed when a Wise payout owner record is unavailable', async () => {
    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: null,
      userEmail: null,
      userEmailVerified: false,
      userRecordVerified: false,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'trader@example.com',
      }),
    })

    expect(result).toMatchObject({
      integrityHold: true,
      reviewReason: 'data_unverifiable',
      dataUnverifiable: true,
    })
  })

  it('treats malformed legacy payment details as rail-readiness, not a violation', async () => {
    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'trader@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'ach',
      paymentDetailsJson: '{not-json',
    })

    expect(result).toMatchObject({
      integrityHold: false,
      dataUnverifiable: false,
    })
  })

  it('keeps a valid clean integrity screen clean', async () => {
    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'trader@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'trader@example.com',
      }),
    })

    expect(result).toMatchObject({
      integrityHold: false,
      dataUnverifiable: false,
    })
  })

  it('holds an exact Wise email match when mailbox control is unverified', async () => {
    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'trader@example.com',
      userEmailVerified: false,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'trader@example.com',
      }),
    })

    expect(result).toMatchObject({
      integrityHold: true,
      reviewReason: 'integrity',
      dataUnverifiable: false,
    })
    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'wise_owner_email_unverified',
      hold: true,
    }))
  })

  it('does not turn an awareness lookup outage into a clean result', async () => {
    queryMock.mockRejectedValueOnce(
      Object.assign(new Error('database connection interrupted'), {
        code: '08006',
      }),
    )

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'trader@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'ach',
      paymentDetailsJson: null,
    })

    expect(result).toMatchObject({
      integrityHold: true,
      reviewReason: 'data_unverifiable',
      dataUnverifiable: true,
    })
  })

  it('blocks a Wise owner-email mismatch as integrity, not unverifiable data', async () => {
    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'different@example.com',
      }),
    })

    expect(result).toMatchObject({
      integrityHold: true,
      reviewReason: 'integrity',
      dataUnverifiable: false,
    })
    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'wise_email_mismatch',
      hold: true,
    }))
  })

  it('treats another registered user email as an exact shared destination', async () => {
    queryMock.mockResolvedValueOnce({
      rows: [{ user_id: 'user-2', source: 'user', payment_details: null, user_email: 'user-two@example.com' }],
    })

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'user-two@example.com',
      }),
    })

    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'multi_account_payment_method',
      hold: true,
      evidence: expect.objectContaining({
        match: 'wise_email',
        otherUserIds: ['user-2'],
      }),
    }))
    expect(String(queryMock.mock.calls[0]?.[0])).toContain('FROM users')
    const unionQuery = String(queryMock.mock.calls[0]?.[0])
    expect(unionQuery).toContain('payout_requests.payment_details::text AS payment_details')
    expect(unionQuery).toContain('NULL::text AS payment_details')
    expect(unionQuery).not.toContain('NULL::jsonb AS payment_details')
  })

  it('uses the payout rail for legacy Wise details with no type', async () => {
    queryMock.mockResolvedValueOnce({
      rows: [{ user_id: 'user-2', source: 'user', payment_details: null, user_email: '\tuser-two@example.com\u00a0' }],
    })

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        accountHolderName: 'Trader One',
        email: 'user-two@example.com',
      }),
    })

    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'multi_account_payment_method',
      evidence: expect.objectContaining({ match: 'wise_email' }),
    }))
  })

  it('detects an exact Wise email in a historical string wrapper', async () => {
    queryMock.mockResolvedValueOnce({
      rows: [{
        user_id: 'user-2',
        source: 'payout',
        payment_details: {
          value: JSON.stringify({
            type: 'wise',
            email: 'shared@example.com',
          }),
        },
      }],
    })

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'shared@example.com',
      }),
    })

    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'multi_account_payment_method',
      evidence: expect.objectContaining({
        match: 'wise_email',
        otherUserIds: ['user-2'],
      }),
    }))
    const query = String(queryMock.mock.calls[0]?.[0])
    expect(query).toContain('payment_details::text')
    expect(query).toContain('pg_catalog.strpos')
  })

  it('detects a top-level JSON string and non-space edge whitespace', async () => {
    queryMock.mockResolvedValueOnce({
      rows: [{
        user_id: 'user-2',
        source: 'payout',
        payment_details: JSON.stringify(JSON.stringify({
          type: 'wise',
          email: '\tshared@example.com\u00a0',
        })),
      }],
    })

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'shared@example.com',
      }),
    })

    expect(result.signals).toContainEqual(expect.objectContaining({
      type: 'multi_account_payment_method',
      evidence: expect.objectContaining({ otherUserIds: ['user-2'] }),
    }))
  })

  it('fails closed for a malformed historical wrapper candidate', async () => {
    queryMock.mockResolvedValueOnce({
      rows: [{
        user_id: 'user-2',
        source: 'payout',
        payment_details: {
          value: '{"email":"shared@example.com"',
        },
      }],
    })

    const result = await runIntegrityChecks({
      userId: 'user-1',
      userName: 'Trader One',
      userEmail: 'owner@example.com',
      userEmailVerified: true,
      userRecordVerified: true,
      paymentMethod: 'wise',
      paymentDetailsJson: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader One',
        email: 'shared@example.com',
      }),
    })

    expect(result).toMatchObject({
      integrityHold: true,
      reviewReason: 'data_unverifiable',
      dataUnverifiable: true,
    })
  })
})
