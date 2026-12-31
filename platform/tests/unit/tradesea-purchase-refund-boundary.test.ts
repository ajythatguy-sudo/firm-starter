import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Tradesea purchase refund boundary', () => {
  const orderCompletion = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/order-completion.ts'),
    'utf8',
  )
  const grant = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/rithmic/grant.ts'),
    'utf8',
  )

  it('refunds only a typed, proven pre-dispatch grant failure', () => {
    const functionStart = orderCompletion.indexOf(
      'export async function completeTradeseaPurchase',
    )
    expect(functionStart).toBeGreaterThan(-1)
    const body = orderCompletion.slice(functionStart)

    const unknownDefault = body.indexOf(": 'unknown_outcome'")
    const refundGuard = body.indexOf(
      "if (dispatchOutcome !== 'not_dispatched')",
    )
    const reconciliationThrow = body.indexOf(
      'Rithmic grant requires reconciliation',
    )
    const refundCall = body.indexOf('await refundTransaction({')

    for (const position of [
      unknownDefault,
      refundGuard,
      reconciliationThrow,
      refundCall,
    ]) {
      expect(position).toBeGreaterThan(-1)
    }
    expect(unknownDefault).toBeLessThan(refundGuard)
    expect(refundGuard).toBeLessThan(reconciliationThrow)
    expect(reconciliationThrow).toBeLessThan(refundCall)
  })

  it('carries the dispatch outcome on every grant error', () => {
    expect(grant).toContain(
      'public readonly dispatchOutcome: RithmicSftpDispatchFailureOutcome',
    )
    expect(grant).toContain(
      "throw new TradeseaGrantError(msg, 'sftp', outcome)",
    )
    expect(grant).toContain(
      "'db',\n      'unknown_outcome',",
    )
  })
})
