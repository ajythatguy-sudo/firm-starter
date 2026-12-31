import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('payout evaluator automatic retry lifecycle', () => {
  const source = (path: string) =>
    readFileSync(resolve(process.cwd(), path), 'utf8')

  it('has no retry cap that manufactures a completed REVIEW', () => {
    const cron = source('src/app/api/cron/run-payout-evals/route.ts')
    expect(cron).not.toContain('MAX_EVAL_ATTEMPTS')
    expect(cron).not.toContain('finalizeRetryCappedPayoutEval')
    expect(cron).toContain("case 'evidence_pending'")
  })

  it('uses bounded retry scheduling without creating a trader verdict', () => {
    const db = source('src/lib/db.ts')
    expect(db).toContain('ai_eval_next_retry_at')
    expect(db).toContain("ai_eval_status = 'failed'")
    expect(db).toContain("ELSE INTERVAL '30 minutes'")
    expect(db).toContain("ai_eval_decision = NULL")
    expect(db).toContain("status = CASE WHEN status = 'pending_review' THEN 'pending'")
  })
})
