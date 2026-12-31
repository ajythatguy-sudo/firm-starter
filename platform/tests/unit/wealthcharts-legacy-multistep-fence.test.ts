import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('legacy WealthCharts multi-step mutation fences', () => {
  it('keeps paid reset proof, provider reset, equity, and exact local commit in one lease', () => {
    const route = source('src/app/api/accounts/[accountId]/reset/start/route.ts')
    const wcReset = route.slice(
      route.indexOf('if (isWcReset) {'),
      route.indexOf('} else if (isTradeseaReset)'),
    )

    const lease = wcReset.indexOf('withWealthchartsAccountMutationLease(')
    const finalRead = wcReset.indexOf('getAccountByIdStrict(account.id)')
    const accountPut = wcReset.indexOf('modifyWcAccountWithLeaseHeld(')
    const equity = wcReset.indexOf('wcEquityRunSetWithLeaseHeld(')
    const exactProviderRead = wcReset.indexOf(
      'const postReset = await readExactVendorState()',
    )
    const localCas = wcReset.indexOf(
      'consumeWealthchartsResetEligibilityAndReactivateExact({',
    )

    expect(lease).toBeGreaterThanOrEqual(0)
    expect(finalRead).toBeGreaterThan(lease)
    expect(accountPut).toBeGreaterThan(finalRead)
    expect(equity).toBeGreaterThan(accountPut)
    expect(exactProviderRead).toBeGreaterThan(equity)
    expect(localCas).toBeGreaterThan(exactProviderRead)

    expect(wcReset).not.toContain("postReset?.status === 'enabled'")
    expect(wcReset).toContain('postReset.balance === Number(current.accountSize)')
    expect(wcReset).toContain('await containPartialReset(')
    expect(wcReset).toContain("local.status === 'failed'")
    expect(wcReset).toContain("{ accountStatus: 'disabled' }")
    expect(wcReset).not.toContain('wc.modifyWcAccount(')
    expect(wcReset).not.toContain('wc.wcEquityRunSet(')

    const db = source('src/lib/db.ts')
    const exact = db.slice(
      db.indexOf('export async function consumeWealthchartsResetEligibilityAndReactivateExact'),
      db.indexOf('/** Exact recurring-liquidation commit'),
    )
    expect(exact).toContain("a.provider = 'wealthcharts'")
    expect(exact).toContain("a.external_account_id = $3")
    expect(exact).toContain("a.external_user_id = $4")
    expect(exact).toContain("a.status = 'failed'")
    expect(exact).toContain('u.case_frozen_at IS NULL')
    expect(exact).toContain('COALESCE(u.purchase_blocked, FALSE) IS FALSE')
    expect(exact).toContain('RETURNING a.*')
  })

  it('fails lifecycle status reconciliation closed on generic 400 and local drift', () => {
    const lifecycle = source('src/app/api/cron/wc-lifecycle/route.ts')
    expect(lifecycle).not.toContain('modifyWcAccount(')
    expect(lifecycle).not.toContain('res.status === 400')

    expect(lifecycle).toContain('applyWcAccountChangesWithLeaseHeld(')
    expect(lifecycle).not.toMatch(/status \?\? ''\)[\s\S]{0,40}=== desired/)
    expect(lifecycle).toContain('readExactWcLifecycleCandidate(')
    expect(lifecycle).toContain('getCaseVendorAuthoritySnapshot(c.userId)')

    const recurrence = lifecycle.slice(
      lifecycle.indexOf('if (stillBlown || recurrence) {'),
      lifecycle.indexOf('if (\n                snap', lifecycle.indexOf('if (stillBlown || recurrence) {')),
    )
    expect(recurrence.indexOf("'disabled',"))
      .toBeLessThan(recurrence.indexOf('setWealthchartsAccountFailedWithResetWindowExact({'))

    const disableSweep = lifecycle.slice(
      lifecycle.indexOf('const wcAcctsDisabled: string[] = []'),
      lifecycle.indexOf('// Self-heal: WC-side SEAT DISABLE'),
    )
    expect(disableSweep).toContain('withWealthchartsAccountMutationLease(')
    expect(disableSweep).toContain("current.status !== 'failed'")
    expect(disableSweep.indexOf('ensureWcAccountStatusWithLeaseHeld('))
      .toBeLessThan(disableSweep.indexOf('clearWealthchartsEnableReconcileMarker('))

    const mainBlowup = lifecycle.slice(
      lifecycle.indexOf('if (blownReason) {'),
      lifecycle.indexOf('// ── EVAL PASS', lifecycle.indexOf('if (blownReason) {')),
    )
    const blowupLease = mainBlowup.indexOf('withWealthchartsAccountMutationLease(')
    const exactLocal = mainBlowup.indexOf('readExactWcLifecycleCandidate(')
    const freshEvidence = mainBlowup.indexOf('const [freshSnapshot, freshLatched]')
    const exactDisable = mainBlowup.indexOf('ensureWcAccountStatusWithLeaseHeld(')
    const exactFail = mainBlowup.indexOf('setWealthchartsAccountFailedWithResetWindowExact({')
    expect(blowupLease).toBeGreaterThanOrEqual(0)
    expect(exactLocal).toBeGreaterThan(blowupLease)
    expect(freshEvidence).toBeGreaterThan(exactLocal)
    expect(exactDisable).toBeGreaterThan(freshEvidence)
    expect(exactFail).toBeGreaterThan(exactDisable)
    expect(mainBlowup).not.toContain('handleEvaluationFailed(')
    expect(mainBlowup).not.toContain('setAccountFailedWithResetWindow(')
  })

  it('persists paid-reset recovery authority before provider work and never infers pending dispatch', () => {
    const route = source('src/app/api/accounts/[accountId]/reset/start/route.ts')
    const reset = route.slice(
      route.indexOf('if (isWcReset) {'),
      route.indexOf('} else if (isTradeseaReset)'),
    )
    expect(reset.indexOf('createWealthchartsPaidResetIntentExact({'))
      .toBeLessThan(reset.indexOf('modifyWcAccountWithLeaseHeld('))

    const recovery = source('src/lib/wealthcharts-paid-reset-reconcile.ts')
    const pending = recovery.slice(
      recovery.indexOf("if (intent.state === 'pending_provider')"),
      recovery.indexOf('const vendor = exactVendorState(', recovery.indexOf("if (intent.state === 'pending_provider')")),
    )
    expect(pending).toContain('wcAccountRiskFields(')
    expect(pending).toContain('modifyWcAccountWithLeaseHeld(')
    expect(pending).toContain('riskPut?.success !== true')
    expect(pending).toContain('wcEquityRunSetWithLeaseHeld(')
    expect(recovery).not.toContain('return reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent)')

    const db = source('src/lib/db.ts')
    expect(db).toContain('CREATE TABLE IF NOT EXISTS wealthcharts_paid_reset_intents')
    expect(db).toContain("state IN ('pending_provider', 'provider_confirmed')")
    expect(db).toContain('idx_wc_paid_reset_intent_pending')

    const cron = source('src/app/api/cron/wc-paid-reset-reconcile/route.ts')
    expect(cron).toContain('withWealthchartsAccountMutationLease(')
    expect(cron).toContain('reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent)')
  })
})
