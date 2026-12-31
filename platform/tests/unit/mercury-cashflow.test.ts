import { describe, expect, it } from 'vitest'
import { aggregateMercuryCashFlow } from '@/lib/mercury-cashflow'

describe('aggregateMercuryCashFlow', () => {
  it('uses posted cash only and keeps non-sales credits separate', () => {
    const snapshot = aggregateMercuryCashFlow([
      {
        id: 'settlement',
        amount: 100,
        status: 'sent',
        counterpartyName: 'Mentom',
        bankDescription: 'CR CD DEP daily settlement',
        postedAt: '2026-07-18T12:05:00.000Z',
        createdAt: '2026-07-18T12:00:00.000Z',
      },
      {
        id: 'capital',
        amount: 25,
        status: 'sent',
        counterpartyName: 'External account',
        postedAt: '2026-07-18T13:05:00.000Z',
        createdAt: '2026-07-18T13:00:00.000Z',
      },
      {
        id: 'cashback',
        amount: 5,
        status: 'sent',
        counterpartyName: 'Mercury IO Cashback',
        postedAt: '2026-07-18T14:05:00.000Z',
        createdAt: '2026-07-18T14:00:00.000Z',
      },
      {
        id: 'pending-credit',
        amount: 50,
        status: 'pending',
        createdAt: '2026-07-18T15:00:00.000Z',
      },
      {
        id: 'pending-debit',
        amount: -20,
        status: 'pending',
        createdAt: '2026-07-18T16:00:00.000Z',
      },
      {
        id: 'cancelled',
        amount: -30,
        status: 'cancelled',
        createdAt: '2026-07-18T17:00:00.000Z',
      },
    ], { source: 'live', verifiedAt: '2026-07-19T00:00:00.000Z' })

    expect(snapshot).toMatchObject({
      ok: true,
      source: 'live',
      creditsUsd: 130,
      debitsUsd: 0,
      pendingCreditsUsd: 50,
      pendingDebitsUsd: 20,
      processorSettlementsUsd: 100,
      cashbackUsd: 5,
      otherCreditsUsd: 25,
      netUsd: 130,
    })
  })

  it('never counts card purchases or internal transfers as payouts', () => {
    const snapshot = aggregateMercuryCashFlow([
      {
        id: 'card',
        amount: -200,
        status: 'sent',
        kind: 'debitCardTransaction',
        counterpartyName: 'John Smith',
        pilotCategory: 'payouts',
        postedAt: '2026-07-18T12:00:00.000Z',
      },
      {
        id: 'wire',
        amount: -80,
        status: 'sent',
        kind: 'externalTransfer',
        counterpartyName: 'John Smith',
        postedAt: '2026-07-18T13:00:00.000Z',
      },
      {
        id: 'internal-kind',
        amount: -1_000,
        status: 'sent',
        kind: 'internalTransfer',
        counterpartyName: 'Operating',
        postedAt: '2026-07-18T14:00:00.000Z',
      },
      {
        id: 'internal-name',
        amount: -500,
        status: 'sent',
        kind: 'externalTransfer',
        counterpartyName: 'Mercury Checking',
        postedAt: '2026-07-18T15:00:00.000Z',
      },
    ])

    expect(snapshot.debitsUsd).toBe(280)
    expect(snapshot.payoutsUsd).toBe(80)
    expect(snapshot.otherUsd).toBe(200)
    expect(snapshot.netUsd).toBe(-280)
  })

  it('buckets terminal cash by postedAt and pending cash by createdAt', () => {
    const start = new Date('2026-07-01T00:00:00.000Z')
    const end = new Date('2026-08-01T00:00:00.000Z')
    const snapshot = aggregateMercuryCashFlow([
      {
        id: 'late-post',
        amount: 100,
        status: 'sent',
        createdAt: '2026-06-30T22:00:00.000Z',
        postedAt: '2026-07-01T08:00:00.000Z',
      },
      {
        id: 'posts-next-cycle',
        amount: 200,
        status: 'sent',
        createdAt: '2026-07-31T20:00:00.000Z',
        postedAt: '2026-08-01T08:00:00.000Z',
      },
      {
        id: 'pending-this-cycle',
        amount: -30,
        status: 'pending',
        createdAt: '2026-07-31T23:00:00.000Z',
      },
      {
        id: 'missing-posted-at',
        amount: -40,
        status: 'sent',
        createdAt: '2026-07-15T00:00:00.000Z',
      },
    ], { start, end })

    expect(snapshot.creditsUsd).toBe(100)
    expect(snapshot.pendingDebitsUsd).toBe(30)
    expect(snapshot.unbucketedSentCount).toBe(1)
  })
})
