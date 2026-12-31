import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import {
  proveWealthchartsLedgerCompleteness,
  WC_LEDGER_MAX_ROUNDING_ALLOWANCE_USD,
} from '@/lib/wc-ledger-completeness'

const read = (rel: string) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const frame = (observedAt: string, balance: number | null) =>
  ({ observedAt, balance, providerPayloadPresent: true })
const exit = (fillTime: string, netPnl: number) =>
  ({ fillTime, movementType: 'ExitLong', netPnl })
const clean = { dismissedQuarantineCount: 0, unresolvedQuarantineCount: 0 }

describe('1. the circular dependency is broken', () => {
  it('the evaluator no longer gates the quarantine count on the prefix proof', () => {
    const src = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')

    expect(src).toContain('getWealthchartsUnresolvedQuarantineGapCountInWindow')
    const at = src.indexOf('if (isWealthcharts && wealthchartsQuarantineGapCount == null')
    expect(at).toBeGreaterThan(0)
    const guard = src.slice(at, at + 160)
    expect(guard).not.toContain('wealthchartsIngestPrefixVerified')
  })

  it('an unreadable quarantine state still refuses — the fix supplies a value, it does not skip the gate', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames: [frame('2026-07-01T00:00:00Z', 50_000), frame('2026-07-01T00:01:00Z', 50_100),
        frame('2026-07-01T00:02:00Z', 50_100)],
      movements: [exit('2026-07-01T00:00:30Z', 100)],
      dismissedQuarantineCount: null, unresolvedQuarantineCount: null,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('quarantine_state_unreadable')
  })

  it('a real quarantine gap still blocks', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames: [frame('2026-07-01T00:00:00Z', 50_000), frame('2026-07-01T00:01:00Z', 50_100),
        frame('2026-07-01T00:02:00Z', 50_100)],
      movements: [exit('2026-07-01T00:00:30Z', 100)],
      dismissedQuarantineCount: 0, unresolvedQuarantineCount: 1,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('quarantine_gap_in_window')
  })
})

describe('2. vendor-declared balance mutations', () => {

  const framesWithStep = [
    frame('2026-07-10T17:48:00Z', 49_765),
    frame('2026-07-14T03:51:35Z', 50_255),
    frame('2026-07-14T03:52:45Z', 50_595),
  ]
  const movementsAfterStep = [exit('2026-07-14T03:52:44Z', 340)]

  it('refuses the step when the vendor never declared it', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames: framesWithStep, movements: movementsAfterStep, ...clean,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('balance_ledger_divergence')
  })

  it('a declared mutation REFUSES with the vendor event named — it is never absorbed', () => {

    const r = proveWealthchartsLedgerCompleteness({
      frames: framesWithStep, movements: movementsAfterStep, ...clean,
      declaredMutations: [{ observedAt: '2026-07-13T21:08:02Z', event: 'rollback' }],
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('vendor_declared_balance_mutation')

    expect(r.vendorDeclaredDeltaUsd).toBe(490)
    expect(r.declaredMutationsApplied).toBe(1)
  })

  it('a dropped fill inside a rollback interval can NEVER be absorbed', () => {

    const r = proveWealthchartsLedgerCompleteness({
      frames: [frame('2026-07-10T17:48:00Z', 49_765),
        frame('2026-07-14T03:51:35Z', 59_765),
        frame('2026-07-14T03:52:45Z', 59_765)],
      movements: [],
      ...clean,
      declaredMutations: [{ observedAt: '2026-07-13T21:08:02Z', event: 'rollback' }],
    })
    expect(r.proven).toBe(false)
  })
})

describe('3. same-instant application order', () => {

  const frames = [
    frame('2026-07-02T02:31:43Z', 150_000),
    frame('2026-07-02T02:31:48Z', 150_006.25),
    frame('2026-07-02T02:31:49Z', 150_015),
  ]
  const movements = [exit('2026-07-02T02:31:47Z', 8.75), exit('2026-07-02T02:31:47Z', 6.25)]

  it('solves for the order the frames imply', () => {
    const r = proveWealthchartsLedgerCompleteness({ frames, movements, ...clean })
    expect(r.proven).toBe(true)
    expect(r.tieGroupsResolved).toBeGreaterThan(0)
  })

  it('the group TOTAL still constrains — a missing member of the group diverges', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames, movements: [exit('2026-07-02T02:31:47Z', 6.25)], ...clean,
    })
    expect(r.proven).toBe(false)
  })

  it('reordering never invents value: fills at DIFFERENT instants keep their order', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames,
      movements: [exit('2026-07-02T02:31:46Z', 8.75), exit('2026-07-02T02:31:47Z', 6.25)],
      ...clean,
    })

    expect(r.proven).toBe(false)
  })
})

describe('4. cent-rounding drift', () => {
  it('a long run of cent-rounded fills does not accumulate into a false divergence', () => {

    const t0 = Date.parse('2026-07-01T00:00:00Z')
    const at = (ms: number) => new Date(t0 + ms).toISOString()
    const frames = [frame(at(0), 150_000)]
    const movements = []
    let truth = 150_000
    for (let i = 0; i < 200; i++) {
      truth += 3.125
      movements.push(exit(at((i + 1) * 60_000), 3.13))
      frames.push(frame(at((i + 1) * 60_000 + 1_000), Math.round(truth * 100) / 100))
    }
    const r = proveWealthchartsLedgerCompleteness({ frames, movements, ...clean })
    expect(r.proven).toBe(true)

    expect(r.roundingDriftAbsorbedUsd).toBeGreaterThan(0)
  })

  it('the allowance can never reach one tick of real P&L', () => {

    expect(WC_LEDGER_MAX_ROUNDING_ALLOWANCE_USD).toBeLessThan(0.5)
  })

  it('a genuinely missing fill still diverges despite the allowance', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames: [frame('2026-07-01T00:00:00Z', 50_000), frame('2026-07-01T00:01:00Z', 50_500),
        frame('2026-07-01T00:02:00Z', 50_500)],
      movements: [],
      ...clean,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('balance_ledger_divergence')
  })
})

describe('5. anchor-equality rescue (mrkuofx0 class)', () => {

  const preFills = [exit('2026-07-02T02:31:47Z', 8.75), exit('2026-07-02T02:35:00Z', -14.96)]

  const frames = [
    frame('2026-07-02T06:19:03Z', 149_993.79),
    frame('2026-07-02T07:00:00Z', 150_003.79),
    frame('2026-07-02T07:30:00Z', 150_003.79),
  ]
  const postFill = exit('2026-07-02T06:59:00Z', 10)

  it('an EXPLAINED non-pristine anchor is accepted and pre-anchor movements consumed', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames, movements: [...preFills, postFill], ...clean,
      knownStartingBalance: 150_000,
    })
    expect(r.proven).toBe(true)
    expect(r.preAnchorMovements).toBe(2)

    expect(r.movementsConsumed).toBe(1)
  })

  it('an UNEXPLAINED non-pristine anchor still refuses', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames, movements: [...preFills, postFill], ...clean,
      knownStartingBalance: 150_100,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('realized_pnl_before_anchor')
  })

  it('the rescue cannot hide a dropped pre-anchor fill', () => {

    const r = proveWealthchartsLedgerCompleteness({
      frames, movements: [preFills[0], postFill], ...clean,
      knownStartingBalance: 150_000,
    })
    expect(r.proven).toBe(false)
  })

  it('the pre-anchor ceiling is 5x tighter than the walk cap — a $0.13 net drop cannot hide', () => {

    const manyPre: Array<ReturnType<typeof exit>> = []
    let sum = 0
    for (let i = 0; i < 146; i++) {
      const v = i % 2 === 0 ? 3.13 : -3.13
      sum += v
      manyPre.push(exit(new Date(Date.parse('2026-07-02T02:00:00Z') + i * 1000).toISOString(), v))
    }

    const anchorBal = Math.round((150_000 + sum + 0.13) * 100) / 100
    const r = proveWealthchartsLedgerCompleteness({
      frames: [frame('2026-07-02T06:19:03Z', anchorBal),
        frame('2026-07-02T07:00:00Z', anchorBal),
        frame('2026-07-02T07:30:00Z', anchorBal)],
      movements: manyPre, ...clean,
      knownStartingBalance: 150_000,
    })
    expect(r.proven).toBe(false)
  })

  it('a pre-anchor EXIT with null P&L refuses before the rescue can book it as $0', () => {
    const r = proveWealthchartsLedgerCompleteness({
      frames,
      movements: [{ fillTime: '2026-07-02T02:31:47Z', movementType: 'ExitLong', netPnl: null },
        preFills[1], postFill],
      ...clean,
      knownStartingBalance: 150_000,
    })
    expect(r.proven).toBe(false)
    expect(r.reason).toBe('movement_pnl_unavailable')
  })
})

describe('the asymmetry that keeps open positions honest', () => {
  it('open-position intervals do NOT accept the ledger route', () => {
    const src = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    const at = src.indexOf('const wealthchartsFillLedgerVerified = isWealthcharts')
    expect(at).toBeGreaterThan(0)
    const expr = src.slice(at, at + 420)

    expect(expr).not.toContain('wcRealizedLedgerProven')
    expect(expr).toContain('wealthchartsIngestPrefixVerified')
  })

  it('realized profit DOES accept it', () => {
    const src = read('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    const at = src.indexOf('const fillCycleProfitVerifiable = isFillProvider')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 420)).toContain('wcRealizedLedgerProven')
  })
})
