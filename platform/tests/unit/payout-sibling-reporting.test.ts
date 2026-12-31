import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('payout sibling scan reporting', () => {
  it('keeps every blocking failure visible and reports benign exclusions separately', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts'),
      'utf8',
    )

    expect(route).toContain('blocking_failures: siblingFetch?.blockingFailures')
    expect(route).toContain('excluded: siblingFetch?.excluded')
    expect(route).toContain('skipped: siblingFetch?.blockingFailures')
    expect(route).not.toContain('(siblingFetch?.skipped ?? []).slice(0, 10)')
  })
})
