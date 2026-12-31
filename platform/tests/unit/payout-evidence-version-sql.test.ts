import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('payout SQL evidence envelope version', () => {
  it('uses the current root v field at claim, recovery, and notice fences', () => {
    const source = readFileSync(
      new URL('../../src/lib/db.ts', import.meta.url),
      'utf8',
    )
    const rootVersionReads = source.match(/ai_eval_evidence->>'v'/g) ?? []
    expect(rootVersionReads.length).toBeGreaterThanOrEqual(3)
    expect(source).not.toContain("ai_eval_evidence->'evidence_contract'->>'version'")
  })
})
