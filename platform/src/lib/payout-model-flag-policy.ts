export type PayoutModelVerdict = 'APPROVE' | 'REVIEW' | 'DENY'

export interface PayoutModelGamblingFlag {
  severity: 'severe' | 'moderate'

  type: string
  detail: string

  rule_key?: string
}

export interface PayoutModelFlagPolicy {
  botRuleKey: 'bot_like_execution'
  requireServerRuleForHardFlags: true
}

export interface ServerConductRuleSummary {
  severity?: 'none' | 'warn' | 'deny' | 'terminate'
}

export interface PayoutModelFlagGuardResult {
  effectiveModelVerdict: PayoutModelVerdict
  enforceableFlags: PayoutModelGamblingFlag[]
  reviewOnlyFlags: PayoutModelGamblingFlag[]
  modelDenyDowngraded: boolean
}

function isStructuredFlag(flag: PayoutModelGamblingFlag): boolean {
  return (flag.severity === 'severe' || flag.severity === 'moderate')
    && typeof flag.type === 'string'
    && flag.type.trim().length > 0
    && typeof flag.detail === 'string'
    && flag.detail.trim().length > 0
    && typeof flag.rule_key === 'string'
    && flag.rule_key.trim().length > 0
}

export function guardPayoutModelJudgment(input: {
  modelVerdict: PayoutModelVerdict
  deterministicVerdict: PayoutModelVerdict
  gamblingFlags: PayoutModelGamblingFlag[]
  serverConductFlags: Record<string, unknown> | null | undefined
  policy: PayoutModelFlagPolicy

  serverConfirmedExternalRuleKeys?: readonly string[]
}): PayoutModelFlagGuardResult {
  const reviewOnlyFlags: PayoutModelGamblingFlag[] = []
  const enforceableFlags: PayoutModelGamblingFlag[] = []
  const externalRuleKeys = new Set(input.serverConfirmedExternalRuleKeys ?? [])

  for (const flag of input.gamblingFlags) {

    if (!isStructuredFlag(flag)) {
      reviewOnlyFlags.push(flag)
      continue
    }

    const ruleKey = flag.rule_key as string
    const hasOwnServerRule = input.serverConductFlags != null
      && Object.prototype.hasOwnProperty.call(input.serverConductFlags, ruleKey)
    const serverRule = hasOwnServerRule
      ? input.serverConductFlags?.[ruleKey] as ServerConductRuleSummary | undefined
      : undefined
    const serverRuleIsDeny = serverRule?.severity === 'deny'
      || serverRule?.severity === 'terminate'
    const hasServerBackedEvidence = serverRuleIsDeny || externalRuleKeys.has(ruleKey)

    if (input.policy.requireServerRuleForHardFlags && !hasServerBackedEvidence) {
      reviewOnlyFlags.push(flag)
      continue
    }
    enforceableFlags.push(flag)
  }

  const modelDenyDowngraded = input.modelVerdict === 'DENY'
    && input.deterministicVerdict !== 'DENY'
    && enforceableFlags.length === 0

  return {
    effectiveModelVerdict: modelDenyDowngraded ? 'REVIEW' : input.modelVerdict,
    enforceableFlags,
    reviewOnlyFlags,
    modelDenyDowngraded,
  }
}
