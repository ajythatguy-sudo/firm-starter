export const PAYOUT_EVALUATOR_REVISION = '2026-08-24-unproven-not-a-violation-r1'

export const PAYOUT_EVIDENCE_SCHEMA_VERSION = 6

export function isStaleEvaluatorRevision(evidence: unknown): boolean {
  const rev = (evidence as any)?.run?.evaluator_rev
  return typeof rev !== 'string' || rev !== PAYOUT_EVALUATOR_REVISION
}
