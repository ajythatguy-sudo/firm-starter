import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('payout evaluator rolling-deploy fence', () => {
  it('binds the self-call response to revision and claim generation', () => {
    const source = readFileSync(
      new URL('../../src/lib/payout-ai-pipeline.ts', import.meta.url),
      'utf8',
    )

    expect(source).toContain("evaluatorUrl.searchParams.set('caller', 'pipeline')")
    expect(source).toContain("evaluatorUrl.searchParams.set(\n      'eval_generation'")
    expect(source).toContain("cache: 'no-store'")
    expect(source).toContain('responseRevision !== PAYOUT_EVALUATOR_REVISION')
    expect(source).toContain(
      'responseGeneration !== Number(payout.aiEvalGeneration)',
    )
  })
})
