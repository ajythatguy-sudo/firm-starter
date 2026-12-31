function severityFails(severity: unknown): boolean {
  return severity === 'deny' || severity === 'terminate'
}

export interface ConductRuleFlagLike {
  severity?: unknown
  dataComplete?: unknown
  [k: string]: unknown
}

export interface ConductRuleOutcomeCore {
  passed: boolean
  verifiable: boolean
}

export const MEASURED_FAILURE_CONCLUSIVE_RULE_IDS: readonly string[] = [
  'mae_limit',
]

export function conductRuleOutcome(
  ruleId: string,
  flag: ConductRuleFlagLike | null | undefined,
): ConductRuleOutcomeCore {
  const failed = severityFails(flag?.severity)
  return {
    passed: !failed,

    verifiable:
      flag?.dataComplete !== false
      || (MEASURED_FAILURE_CONCLUSIVE_RULE_IDS.includes(ruleId) && failed),
  }
}
