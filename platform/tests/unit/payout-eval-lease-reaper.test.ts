import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')

describe('stale payout evaluator lease reaper', () => {
  it('releases only the lease and preserves business/verdict authority', () => {
    const start = db.indexOf(
      'export async function releaseStalePayoutAiEvalLeases',
    )
    const end = db.indexOf(
      'export const MANUAL_PAYOUT_EVAL_CLAIM_AVAILABILITY_SQL',
      start,
    )
    const reaper = db.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(reaper).toContain("ai_eval_status = 'running'")
    expect(reaper).toContain("ai_eval_status = 'pending'")
    expect(reaper).toContain("updated_at < NOW() - INTERVAL '8 minutes'")
    expect(reaper).toContain('FOR UPDATE SKIP LOCKED')
    expect(reaper).not.toContain('ai_eval_attempts =')
    expect(reaper).not.toContain('ai_eval_generation =')
    expect(reaper).not.toContain('ai_eval_decision =')
    expect(reaper).not.toContain('review_reason =')
    expect(reaper).not.toContain("SET status =")
  })
})
