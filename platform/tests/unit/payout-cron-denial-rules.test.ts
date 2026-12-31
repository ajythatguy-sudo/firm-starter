import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

describe('automatic payout denial handoff', () => {
  it('returns the deterministic failed-rule IDs to the pipeline', () => {
    const source = readFileSync(
      new URL(
        '../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
        import.meta.url,
      ),
      'utf8',
    )
    const failedRules = source.indexOf(
      'const failedRuleIds: PayoutRuleId[]',
    )
    const responseBinding = source.indexOf(
      'parsed.adjudication = {',
      failedRules,
    )
    const response = source.indexOf(
      'return NextResponse.json({',
      responseBinding,
    )

    expect(failedRules).toBeGreaterThan(-1)
    expect(responseBinding).toBeGreaterThan(failedRules)
    expect(response).toBeGreaterThan(responseBinding)
    expect(source.slice(responseBinding, response)).toContain(
      'failed_rules: failedRuleIds',
    )
    expect(source.slice(responseBinding, response)).toContain(
      "authority: 'server_deterministic'",
    )
    expect(source.slice(responseBinding, response)).toContain(
      'parsed.failed_rule_ids = failedRuleIds',
    )
  })

  it('preserves the bound failed-rule list when applying the denial', () => {
    const source = readFileSync(
      new URL('../../src/lib/payout-ai-pipeline.ts', import.meta.url),
      'utf8',
    )
    const start = source.indexOf('async function applyDeny(')
    const end = source.indexOf('export async function', start)
    const applyDeny = source.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(applyDeny).toContain(
      "COALESCE(ai_eval_evidence->'adjudication', '{}'::jsonb)",
    )
    expect(applyDeny).toContain('|| jsonb_build_object(')
    expect(applyDeny).toContain(
      "'reason_code', CASE WHEN $4::boolean THEN 'fraud_confirmed' ELSE $7 END",
    )
    expect(applyDeny).not.toContain(
      "'{adjudication}',\n               jsonb_build_object(",
    )
  })
})
