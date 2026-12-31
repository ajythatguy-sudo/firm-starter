import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('terminal payout approval notice SQL', () => {
  it('pins parameters reused by the insert and command proof subquery', () => {
    const source = readFileSync(
      new URL('../../src/lib/db.ts', import.meta.url),
      'utf8',
    )
    const start = source.indexOf(
      'INSERT INTO payout_customer_notice_outbox',
      source.indexOf('export async function applyTerminalPayoutApproval'),
    )
    const end = source.indexOf('RETURNING *`', start)
    const statement = source.slice(start, end)

    expect(statement).not.toMatch(/\$1(?!::varchar)/)
    expect(statement).not.toMatch(/\$2(?!::int)/)
    expect(statement).toContain('$3::varchar')
    expect(statement).toContain('$4::text')
    expect(statement).toContain('$5::varchar')
    expect(statement).toContain('$6::int')
  })
})
