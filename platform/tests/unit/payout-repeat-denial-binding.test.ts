import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('enforcing repeat-conduct denial binding', () => {
  it('adds the canonical repeat-conduct rule before building proof', () => {
    const source = readFileSync(
      new URL('../../src/lib/payout-ai-pipeline.ts', import.meta.url),
      'utf8',
    )
    const start = source.indexOf(
      "report.reason_code = 'repeat_conduct_violation'",
    )
    const end = source.indexOf('const repeatEvidence', start)
    const binding = source.slice(start, end)

    expect(binding).toContain("'repeat_conduct' as PayoutRuleId")
    expect(binding).toContain('report.failed_rule_ids = repeatFailedRules')
    expect(binding).toContain('failed_rules: repeatFailedRules')
  })
})
