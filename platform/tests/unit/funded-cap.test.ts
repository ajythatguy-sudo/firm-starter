import { describe, it, expect } from 'vitest'
import type { Account } from '@/lib/db'
import { evaluateFundedCap } from '@/lib/funded-cap'
import { MAX_PAYABLE_FUNDED_ACCOUNTS } from '@/lib/accountRules'

const CAP = MAX_PAYABLE_FUNDED_ACCOUNTS

let seq = 0
function acc(over: Partial<Account> & { id?: string } = {}): Account {
  seq += 1
  const id = over.id ?? `a${String(seq).padStart(3, '0')}`
  return {
    id,
    userId: 'u1',
    volumetricaAccountId: `vol-${id}`,
    accountType: 'funded',
    accountSize: 50000,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

function fundedAccounts(n: number, base = 2026): Account[] {
  return Array.from({ length: n }, (_, i) =>
    acc({
      id: `f${String(i + 1).padStart(2, '0')}`,
      createdAt: `${base}-0${(i % 9) + 1}-01T00:00:0${i % 10}.000Z`,
    }),
  ).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
}

describe('evaluateFundedCap', () => {
  it('passes when the trader has fewer than the cap', () => {
    const accounts = fundedAccounts(3)
    for (const a of accounts) {
      expect(evaluateFundedCap(accounts, a.id).overCap).toBe(false)
    }
  })

  it('passes when the trader has exactly the cap', () => {
    const accounts = fundedAccounts(CAP)
    for (const a of accounts) {
      const v = evaluateFundedCap(accounts, a.id)
      expect(v.overCap).toBe(false)
      expect(v.cappedCount).toBe(CAP)
    }
    expect(evaluateFundedCap(accounts, accounts[0].id).allowedAccountIds).toHaveLength(CAP)
  })

  it('blocks the (cap+1)th-oldest funded account, allows the oldest cap', () => {
    const accounts = fundedAccounts(CAP + 1)
    const oldestFive = accounts.slice(0, CAP)
    const sixth = accounts[CAP]

    for (const a of oldestFive) {
      expect(evaluateFundedCap(accounts, a.id).overCap).toBe(false)
    }
    const v = evaluateFundedCap(accounts, sixth.id)
    expect(v.overCap).toBe(true)
    expect(v.rank).toBe(CAP + 1)
    expect(v.cap).toBe(CAP)
    expect(v.allowedAccountIds).toEqual(oldestFive.map(a => a.id))
  })

  it('FAIL ONE → UNLOCK ANOTHER: a dead account frees a slot for the 6th', () => {
    const accounts = fundedAccounts(CAP + 1)
    const sixth = accounts[CAP]

    expect(evaluateFundedCap(accounts, sixth.id).overCap).toBe(true)

    accounts[0].status = 'failed'

    const v = evaluateFundedCap(accounts, sixth.id)
    expect(v.overCap).toBe(false)
    expect(v.cappedCount).toBe(CAP)
    expect(v.allowedAccountIds).not.toContain(accounts[0].id)
    expect(v.allowedAccountIds).toContain(sixth.id)
  })

  it('excludes dead funded accounts (cancelled/failed/disabled/provisioning_failed) from the count', () => {
    const live = fundedAccounts(CAP)
    const dead = [
      acc({ id: 'dead-cancel', status: 'cancelled', createdAt: '2025-01-01T00:00:00.000Z' }),
      acc({ id: 'dead-fail', status: 'failed', createdAt: '2025-01-02T00:00:00.000Z' }),
      acc({ id: 'dead-disabled', status: 'disabled', createdAt: '2025-01-03T00:00:00.000Z' }),
      acc({ id: 'dead-provfail', status: 'provisioning_failed', createdAt: '2025-01-04T00:00:00.000Z' }),
    ]
    const accounts = [...dead, ...live]
    for (const a of live) {
      expect(evaluateFundedCap(accounts, a.id).overCap).toBe(false)
    }
    expect(evaluateFundedCap(accounts, live[0].id).cappedCount).toBe(CAP)
  })

  it('does not count evaluation accounts toward the funded cap', () => {
    const evals = Array.from({ length: 4 }, (_, i) =>
      acc({ id: `eval${i}`, accountType: 'evaluation', createdAt: `2025-12-0${i + 1}T00:00:00.000Z` }),
    )
    const funded = fundedAccounts(CAP)
    const accounts = [...evals, ...funded]
    for (const a of funded) {
      expect(evaluateFundedCap(accounts, a.id).overCap).toBe(false)
    }
  })

  it('counts a passed (newly-funded) account toward the cap', () => {
    const accounts = [
      ...fundedAccounts(CAP),
      acc({ id: 'passed-6', status: 'passed', createdAt: '2026-12-01T00:00:00.000Z' }),
    ]
    expect(evaluateFundedCap(accounts, 'passed-6').overCap).toBe(true)
  })

  it('cap_exempt target is always payable and is excluded from the count', () => {
    const accounts = fundedAccounts(CAP + 1)
    const sixth = accounts[CAP]
    sixth.capExempt = true

    const v = evaluateFundedCap(accounts, sixth.id)
    expect(v.overCap).toBe(false)
    expect(v.exempt).toBe(true)

    expect(v.cappedCount).toBe(CAP)
    for (const a of accounts.slice(0, CAP)) {
      expect(evaluateFundedCap(accounts, a.id).overCap).toBe(false)
    }
  })

  it('exempting one over-cap account does NOT unblock a different over-cap account', () => {
    const accounts = fundedAccounts(CAP + 2)
    const sixth = accounts[CAP]
    const seventh = accounts[CAP + 1]
    expect(evaluateFundedCap(accounts, seventh.id).overCap).toBe(true)

    sixth.capExempt = true

    expect(evaluateFundedCap(accounts, sixth.id).overCap).toBe(false)
    expect(evaluateFundedCap(accounts, seventh.id).overCap).toBe(true)
  })

  it('id tie-break gives a stable, total order when created_at collides', () => {

    const ts = '2026-03-01T00:00:00.000Z'
    const ids = ['f6', 'f3', 'f1', 'f5', 'f2', 'f4']
    const accounts = ids.map(id => acc({ id, createdAt: ts }))

    const allowed = evaluateFundedCap(accounts, 'f1').allowedAccountIds
    expect(allowed).toEqual(['f1', 'f2', 'f3', 'f4', 'f5'])
    expect(evaluateFundedCap(accounts, 'f6').overCap).toBe(true)

    const reshuffled = [...accounts].reverse()
    expect(evaluateFundedCap(reshuffled, 'f6').overCap).toBe(true)
    expect(evaluateFundedCap(reshuffled, 'f1').allowedAccountIds).toEqual(allowed)
  })

  it('a target that is not a live funded account is not flagged over-cap', () => {
    const accounts = [
      ...fundedAccounts(CAP + 1),
      acc({ id: 'an-eval', accountType: 'evaluation' }),
    ]
    const v = evaluateFundedCap(accounts, 'an-eval')
    expect(v.overCap).toBe(false)
    expect(v.rank).toBeNull()
  })
})
