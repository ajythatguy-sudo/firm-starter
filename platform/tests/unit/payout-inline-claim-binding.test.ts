import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(process.cwd(), 'src/lib/payout-ai-pipeline.ts'),
  'utf8',
)

describe('inline payout evaluator claim binding', () => {
  it('claims through primary write authority and maps every payment-contract input', () => {
    const claimStart = source.indexOf(
      'export async function claimOnePayoutForAiEval',
    )
    const claimEnd = source.indexOf(
      '/**\n * Run the AI compliance evaluator',
      claimStart,
    )
    const claim = source.slice(claimStart, claimEnd)
    expect(claim).toContain('payoutReadWriteQuery(')

    const mapperStart = source.indexOf('function mapRow(row: any): PayoutRequest')
    const mapper = source.slice(mapperStart)
    expect(mapper).toContain('paymentDetails,')
    expect(mapper).toContain('tosAckVersion: row.tos_ack_version ?? null')
    expect(mapper).toContain('tosAckSha256: row.tos_ack_sha256 ?? null')
    expect(mapper).toContain('tosAckSnapshot: row.tos_ack_snapshot ?? null')
    expect(mapper).toContain('row.created_at.toISOString()')
  })
})
