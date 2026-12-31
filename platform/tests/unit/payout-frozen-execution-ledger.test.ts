import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import { resolveExecutionLedgerSource } from '@/lib/mae-reconstruction-adapter'

const FILLS = [{ fillId: 'f1' }, { fillId: 'f2' }]

describe('source precedence', () => {
  it('a complete frozen ledger wins — including after the Reset fired', () => {
    expect(resolveExecutionLedgerSource({
      frozenFills: FILLS, frozenComplete: true, volResetFired: true,
    })).toEqual({ source: 'frozen' })
  })

  it('THE REGRESSION: post-Reset with no frozen ledger must NOT fall back to live', () => {

    const r = resolveExecutionLedgerSource({
      frozenFills: undefined, frozenComplete: false, volResetFired: true,
    })
    expect(r.source).toBe('none')
    expect(r.reason).toBe('no_frozen_ledger_post_reset')
  })

  it('live is permitted only while the Reset has NOT fired (legacy rows, failed resets)', () => {
    expect(resolveExecutionLedgerSource({
      frozenFills: undefined, frozenComplete: false, volResetFired: false,
    })).toEqual({ source: 'live' })
  })

  it('an INCOMPLETE frozen ledger never masquerades as evidence', () => {

    const postReset = resolveExecutionLedgerSource({
      frozenFills: FILLS, frozenComplete: false, frozenReason: 'window_exceeds_chunk_cap', volResetFired: true,
    })
    expect(postReset.source).toBe('none')
    expect(postReset.reason).toContain('window_exceeds_chunk_cap')

    expect(resolveExecutionLedgerSource({
      frozenFills: FILLS, frozenComplete: false, volResetFired: false,
    }).source).toBe('live')
  })

  it('an EMPTY frozen array is not a ledger', () => {
    const r = resolveExecutionLedgerSource({
      frozenFills: [], frozenComplete: true, volResetFired: true,
    })
    expect(r.source).toBe('none')
    expect(r.reason).toContain('empty')
  })
})

describe('the wiring is real at both ends', () => {
  it('the submit route freezes executions BEFORE the Reset fires', () => {
    const src = readFileSync(new URL('../../src/app/api/payouts/route.ts', import.meta.url), 'utf8')
    const capture = src.indexOf('getAccountExecutionsInWindow')
    const persist = src.indexOf('createPayoutRequest(')
    const reset = src.indexOf('fireFencedVolReset')
    expect(capture).toBeGreaterThan(0)

    expect(capture).toBeLessThan(persist)
    expect(persist).toBeLessThan(reset)
    expect(src).toContain('executionsComplete:')
  })

  it('the evaluator routes fill acquisition through the chooser', () => {
    const src = readFileSync(
      new URL('../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts', import.meta.url), 'utf8')
    expect(src).toContain('resolveExecutionLedgerSource({')
    expect(src).toContain('volResetFired: deepchartsDurableResetConfirmed')

    expect(src.indexOf('resolveExecutionLedgerSource({'))
      .toBeLessThan(src.indexOf('await volumetrica.getAccountExecutionsInWindow'))
  })
})
