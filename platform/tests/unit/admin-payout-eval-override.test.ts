import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('admin payout eval-override deny', () => {
  it('route honors evalOverride only on rejection and audits it durably', () => {
    const route = source('src/app/api/admin/payouts/route.ts')
    expect(route).toContain("status === 'rejected'")
    expect(route).toContain("evalOverride?.evaluatorDecision === 'APPROVE' || evalOverride?.evaluatorDecision === 'REVIEW'")
    expect(route).toContain("source: 'admin-payout-eval-override'")
    expect(route).toContain('overriddenEvaluatorDecision: evalOverrideDecision')

    const writeAt = route.indexOf('payout = await updatePayoutRequest(')
    const auditAt = route.indexOf("source: 'admin-payout-eval-override'")
    expect(writeAt).toBeGreaterThan(-1)
    expect(auditAt).toBeGreaterThan(writeAt)

    expect(route).toContain('adminNotes: adminNotes ?? null')
    expect(route).not.toMatch(/adminNotes:\s*[`'"].*override.*[`'"]\s*\+/i)
  })

  it('modal renders the override only for APPROVE/REVIEW and sends the evaluator decision', () => {
    const modal = source('src/components/admin/LegacyAdminPage.tsx')
    expect(modal).toContain("(r.decision === 'APPROVE' || r.decision === 'REVIEW') && (")
    expect(modal).toContain('Hard Pass — DENY (override)')
    expect(modal).toContain('evalOverride: { evaluatorDecision: r.decision }')

    expect(modal).toContain('adminNotes: savedMessage')
    expect(modal).not.toContain('adminNotes: r.violations_summary')
    expect(modal).toContain("const savedMessage = (r.recommended_message_to_trader ?? '').trim()")
    expect(modal).toMatch(/if \(!savedMessage\) \{[\s\S]{0,240}?return\n/)
  })
})
