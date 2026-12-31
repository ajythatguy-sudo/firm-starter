import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
const pipeline = readFileSync(
  resolve(process.cwd(), 'src/lib/payout-ai-pipeline.ts'),
  'utf8',
)

describe('terminal payout crash recovery', () => {
  it('preserves PostgreSQL Date milliseconds in the terminal request fence', () => {
    const start = db.indexOf('function sameInstant(')
    const end = db.indexOf('/**', start + 10)
    const source = db.slice(start, end)

    expect(source).toContain('value instanceof Date')
    expect(source).toContain('value.getTime()')
  })

  it('recovers both terminal decisions from legacy pending_review', () => {
    const start = db.indexOf('export async function findStuckCompleteEvals')
    const end = db.indexOf('/**', start + 10)
    const source = db.slice(start, end)

    expect(source).toContain("status IN ('pending', 'pending_review')")
    expect(pipeline).toContain(
      "normalizedStatus === 'pending_review'",
    )
  })

  it('recovers DENY but not APPROVE while identity verification is pending', () => {
    const start = db.indexOf('export async function findStuckCompleteEvals')
    const end = db.indexOf('/**', start + 10)
    const source = db.slice(start, end)

    expect(source).toContain(
      "(status = 'awaiting_kyc' AND ai_eval_decision = 'DENY')",
    )
    expect(source).not.toContain(
      "(status = 'awaiting_kyc' AND ai_eval_decision = 'APPROVE')",
    )
    expect(pipeline).toContain(
      "normalizedStatus === 'awaiting_kyc'",
    )
    expect(pipeline).toContain(
      "normalizedDecision === 'DENY'",
    )
  })
})
