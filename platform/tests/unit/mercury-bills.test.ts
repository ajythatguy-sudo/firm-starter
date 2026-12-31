import { describe, expect, it } from 'vitest'
import { aggregateMercuryBills } from '@/lib/mercury-bills'

describe('aggregateMercuryBills', () => {
  it('builds recurring spend from sent debits and discloses pending separately', () => {
    const snapshot = aggregateMercuryBills([
      { id: 'v-may', amount: -100, status: 'sent', counterpartyName: 'Vercel', postedAt: '2026-05-10T12:00:00Z', createdAt: '2026-05-09T12:00:00Z' },
      { id: 'v-jun', amount: -120, status: 'sent', counterpartyName: 'Vercel', postedAt: '2026-06-10T12:00:00Z', createdAt: '2026-06-09T12:00:00Z' },
      { id: 'v-jul', amount: -130, status: 'sent', counterpartyName: 'Vercel', postedAt: '2026-07-10T12:00:00Z', createdAt: '2026-07-09T12:00:00Z' },
      { id: 'v-pending', amount: -140, status: 'pending', counterpartyName: 'Vercel', createdAt: '2026-07-18T12:00:00Z' },
      { id: 'one-off', amount: -50, status: 'sent', kind: 'creditCardTransaction', counterpartyName: 'Office Depot', postedAt: '2026-07-11T12:00:00Z', createdAt: '2026-07-10T12:00:00Z' },
    ], new Date('2026-07-19T20:00:00Z'))

    expect(snapshot.monthlyRunRateUsd).toBe(110)
    expect(snapshot.vendors).toHaveLength(1)
    expect(snapshot.vendors[0]).toMatchObject({
      vendor: 'Vercel',
      monthsSeen: 2,
      avgMonthlyUsd: 110,
      mtdUsd: 130,
      pendingUsd: 140,
      pending: true,
      status: 'paid_and_pending',
    })
    expect(snapshot.oneOffsThisCycle).toEqual([
      expect.objectContaining({ vendor: 'Office Depot', amountUsd: 50 }),
    ])
  })

  it('excludes transfers, ads, internal legs and chargebacks but keeps card purchases out of payouts', () => {
    const snapshot = aggregateMercuryBills([
      { id: 'payout', amount: -500, status: 'sent', kind: 'externalTransfer', counterpartyName: 'John Smith', postedAt: '2026-07-10T12:00:00Z' },
      { id: 'card', amount: -40, status: 'sent', kind: 'debitCardTransaction', counterpartyName: 'John Smith', pilotCategory: 'payouts', postedAt: '2026-07-11T12:00:00Z' },
      { id: 'ads', amount: -200, status: 'sent', counterpartyName: 'Google', mercuryCategory: 'advertising', postedAt: '2026-07-12T12:00:00Z' },
      { id: 'internal', amount: -1_000, status: 'sent', kind: 'internalTransfer', counterpartyName: 'Operating', postedAt: '2026-07-13T12:00:00Z' },
      { id: 'chbk', amount: -75, status: 'sent', counterpartyName: 'Mentom', bankDescription: 'CR CD CHBK', postedAt: '2026-07-14T12:00:00Z' },
      { id: 'wire-fee', amount: -15, status: 'sent', kind: 'wireFee', counterpartyName: 'Wise US Inc', postedAt: '2026-07-15T12:00:00Z' },
    ], new Date('2026-07-19T20:00:00Z'))

    expect(snapshot.wireFeesMtdUsd).toBe(15)
    expect(snapshot.vendors).toHaveLength(0)
    expect(snapshot.oneOffsThisCycle).toEqual([
      expect.objectContaining({ vendor: 'John Smith', amountUsd: 40 }),
    ])
  })

  it('normalizes irregular cadence and excludes stopped vendors from run rate', () => {
    const snapshot = aggregateMercuryBills([
      { id: 'q-apr', amount: -300, status: 'sent', counterpartyName: 'Vercel Quarterly', postedAt: '2026-04-10T12:00:00Z' },
      { id: 'q-jun', amount: -300, status: 'sent', counterpartyName: 'Vercel Quarterly', postedAt: '2026-06-10T12:00:00Z' },
      { id: 'old-apr', amount: -90, status: 'sent', counterpartyName: 'Anthropic Old', postedAt: '2026-04-01T12:00:00Z' },
      { id: 'old-may', amount: -90, status: 'sent', counterpartyName: 'Anthropic Old', postedAt: '2026-05-01T12:00:00Z' },
    ], new Date('2026-07-19T20:00:00Z'))

    const quarterly = snapshot.vendors.find(v => v.vendor === 'Vercel Quarterly')
    const stopped = snapshot.vendors.find(v => v.vendor === 'Anthropic Old')
    expect(quarterly?.avgMonthlyUsd).toBe(200)
    expect(stopped?.status).toBe('stopped')
    expect(snapshot.monthlyRunRateUsd).toBe(200)
  })
})
