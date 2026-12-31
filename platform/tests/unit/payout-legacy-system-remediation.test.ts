import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

describe('legacy payout snapshot remediation', () => {
  it('uses a firm-owned non-verdict state instead of retrying or denying forever', () => {
    const db = read('src/lib/db.ts')

    expect(db).toContain(
      'export async function markSnapshotlessPayoutsForSystemRemediation',
    )
    expect(db).toContain("ai_eval_status = 'remediation'")
    expect(db).toContain('ai_eval_decision = NULL')
    expect(db).toContain(
      "ai_eval_reason_code = 'system_remediation_missing_snapshot'",
    )
    expect(db).toContain("'owner', 'PILOT'")
    expect(db).toContain("'state', 'PERMANENTLY_UNAVAILABLE'")
    expect(db).toContain("'cause', 'PERMANENT_LEGACY'")
    expect(db).toContain("'nonEnforceableFirmGap', FALSE")
    expect(db).toContain("'compensation_authority', 'not_configured'")
    expect(db).toContain("'system_correction'")
    expect(db).toContain("'payout-system-correction-' || remediated.id")
    expect(db).toContain(
      "'A legacy Pilot data record requires corrective resolution.",
    )
  })

  it('routes the evaluator 422 into remediation without minting REVIEW or DENY', () => {
    const pipeline = read('src/lib/payout-ai-pipeline.ts')
    const branchStart = pipeline.indexOf(
      "errorCode === 'payout_snapshot_unavailable'",
    )
    const failureStart = pipeline.indexOf(
      'await setPayoutAiEvalFailure(payout.id, `evaluator ${evalRes.status}',
      branchStart,
    )
    const branch = pipeline.slice(branchStart, failureStart)

    expect(branchStart).toBeGreaterThan(-1)
    expect(branch).toContain(
      'markIrretrievablePayoutSnapshotsForSystemRemediation',
    )
    expect(branch).toContain("outcome: 'system_remediation'")
    expect(branch).not.toContain("decision: 'DENY'")
    expect(branch).not.toContain("decision: 'REVIEW'")
    expect(branch).not.toContain('reviewPayout(')
  })

  it('sweeps irretrievable snapshots but adjudicates before payment-term remediation', () => {
    const cron = read('src/app/api/cron/run-payout-evals/route.ts')
    const db = read('src/lib/db.ts')
    const pipeline = read('src/lib/payout-ai-pipeline.ts')
    const restitution = read('src/lib/payout-restitution.ts')

    expect(cron).toContain(
      'markIrretrievablePayoutSnapshotsForSystemRemediation(20)',
    )
    expect(cron).not.toContain('sweepLegacyPayoutPaymentTerms')
    expect(pipeline).toContain('convergeLegacyPayoutPaymentTerms(')
    expect(pipeline.indexOf('evaluateRequestBoundPayoutCap({'))
      .toBeLessThan(pipeline.indexOf('convergeLegacyPayoutPaymentTerms('))
    expect(cron).toContain('snapshot_remediations: snapshotRemediations')
    expect(restitution).toContain(
      "jsonb_typeof(pr.trade_data_snapshot) IS DISTINCT FROM 'object'",
    )
    expect(restitution).toContain(
      "pr.trade_data_snapshot = '{}'::jsonb",
    )
    expect(db).toContain('AND trade_data_snapshot IS NOT NULL')
    expect(db).toContain("pr.status IN ('pending', 'pending_review', 'awaiting_kyc')")
    expect(db).toContain('review_reason = NULL')
  })
})
