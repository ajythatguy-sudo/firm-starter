import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('payout reviewed_by schema compatibility', () => {
  it('installs reviewed_by for legacy payout_requests tables before cron queries use it', () => {
    const source = readFileSync(
      new URL('../../src/lib/db.ts', import.meta.url),
      'utf8',
    )
    expect(source).toContain("await safeAddCol('payout_requests', 'reviewed_by', 'VARCHAR(50)')")
    expect(source.indexOf("safeAddCol('payout_requests', 'reviewed_by'"))
      .toBeLessThan(source.indexOf('PAYOUT_DECISION_CORRECTION_CANDIDATE_SQL'))
  })
})
