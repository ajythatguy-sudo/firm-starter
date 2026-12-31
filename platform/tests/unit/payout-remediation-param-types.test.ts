import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('payout remediation SQL parameter types', () => {
  it('pins the shared reason-code parameter to one PostgreSQL type', () => {
    const source = readFileSync(
      new URL('../../src/lib/payout-restitution.ts', import.meta.url),
      'utf8',
    )
    const start = source.indexOf(
      'export async function markIrretrievablePayoutSnapshotsForSystemRemediation',
    )
    const end = source.indexOf(
      'export const PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL',
    )
    const remediation = source.slice(start, end)
    expect(remediation).not.toMatch(/\$8(?!::text)/)
    expect(remediation.match(/\$8::text/g)).toHaveLength(4)
  })
})
