import fs from 'node:fs'
import path from 'node:path'

import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

const originalEnv = { ...process.env }

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key]
  }
  Object.assign(process.env, originalEnv)
})

describe('TradeSea automatic lifecycle release controls', () => {
  it('gates the low-level pass transition and funded mint independently', () => {
    const source = read('src/lib/auto-activate.ts')
    const helperStart = source.indexOf('async function handleTradeseaEvaluationPassed(')
    const helper = source.slice(helperStart, source.indexOf(
      '/**\n * WealthCharts eval pass',
      helperStart,
    ))

    const transitionGate = helper.indexOf(
      'getTradeseaReleaseDecision(transitionCapability)',
    )
    const lock = helper.indexOf('acquireProvisioningLock(localAccountId)')
    const accountRead = helper.indexOf(
      'await listAccountsByFundedEvalAccountIdStrict(evalAccount.id)',
    )
    const lifecycleEvent = helper.indexOf('recordLifecycleEvent({')
    const statusWrite = helper.indexOf(
      'updateAccount(evalAccount.id',
      lifecycleEvent,
    )
    const passedEmail = helper.indexOf('sendEvaluationPassedEmail(')
    const fundedGate = helper.indexOf(
      'getTradeseaReleaseDecision(fundedGrantCapability)',
    )
    const fundedGrant = helper.indexOf('grantTradeseaAccount({')

    expect(helperStart).toBeGreaterThan(-1)
    expect(transitionGate).toBeGreaterThan(-1)
    expect(transitionGate).toBeLessThan(lock)
    expect(transitionGate).toBeLessThan(lifecycleEvent)
    expect(transitionGate).toBeLessThan(statusWrite)
    expect(transitionGate).toBeLessThan(passedEmail)
    expect(fundedGate).toBeGreaterThan(accountRead)
    expect(fundedGate).toBeLessThan(lifecycleEvent)
    expect(fundedGate).toBeLessThan(statusWrite)
    expect(fundedGate).toBeLessThan(passedEmail)
    expect(fundedGate).toBeLessThan(fundedGrant)
    expect(helper).toContain(
      "options.tradeseaTransitionCapability ?? 'eval_auto_transition'",
    )
    expect(helper).toContain(
      "options.tradeseaFundedGrantCapability ?? 'funded_auto_grant'",
    )
    expect(helper).toContain('releaseCapability: fundedGrantCapability')
    expect(helper).toContain(
      'await listAccountsByFundedEvalAccountIdStrict(evalAccount.id)',
    )
    expect(helper).not.toContain(
      'getAccountsByUserId(evalAccount.userId).catch(() => [])',
    )
  })

  it('keeps Rithmic cache ingest live while status and lifecycle writes are dark', () => {
    const source = read('src/lib/rithmic/sync.ts')
    const releaseGate = source.indexOf(
      "getTradeseaReleaseDecision('eval_auto_transition')",
    )
    const targetGate = source.indexOf(
      "assertTradeseaVendorWriteCapability('background_vendor_read')",
    )
    const accountRead = source.indexOf("listAccountsByProvider('tradesea')")
    const blockedStatus = source.indexOf('&& !lifecycleDecision.allowed')
    const statusWrite = source.indexOf('await markAccountFailed(account.id)')
    const snapshotWrite = source.indexOf('await upsertTradeseaSnapshot({')
    const lifecycleGuard = source.indexOf('if (lifecycleDecision.allowed) {', snapshotWrite)
    const lifecycleCall = source.indexOf('await detectAndFireLifecycle({', snapshotWrite)

    expect(releaseGate).toBeGreaterThan(-1)
    expect(releaseGate).toBeLessThan(accountRead)
    expect(targetGate).toBeGreaterThan(releaseGate)
    expect(targetGate).toBeLessThan(accountRead)
    expect(blockedStatus).toBeGreaterThan(-1)
    expect(blockedStatus).toBeLessThan(statusWrite)
    expect(snapshotWrite).toBeGreaterThan(statusWrite)
    expect(lifecycleGuard).toBeGreaterThan(snapshotWrite)
    expect(lifecycleGuard).toBeLessThan(lifecycleCall)
  })

  it('blocks the expiry cron before schema, evidence, status, event, or email work', async () => {
    process.env.CRON_SECRET = 'tradesea-lifecycle-test'
    process.env.TRADESEA_RELEASE_CEILING = 'customer'
    process.env.TRADESEA_CUSTOMER_PURCHASE_ENABLED = 'true'
    process.env.TRADESEA_PASS_MODE = 'enabled'

    const { GET } = await import(
      '@/app/api/cron/tradesea-eval-expiry/route'
    )
    const response = await GET(new NextRequest(
      'http://localhost/api/cron/tradesea-eval-expiry',
      { headers: { authorization: 'Bearer tradesea-lifecycle-test' } },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      blocked: true,
      scanned: 0,
      expired: [],
    })

    const source = read('src/app/api/cron/tradesea-eval-expiry/route.ts')
    const releaseGate = source.indexOf(
      "getTradeseaReleaseDecision('eval_auto_transition')",
    )
    expect(releaseGate).toBeLessThan(source.indexOf('await ensureSchema()'))
    expect(source).toContain(
      "releaseCapability: 'risk_containment_write'",
    )
    expect(source).not.toContain(
      'getLatestTradeseaSnapshot(r.external_account_id).catch(() => null)',
    )
    expect(source.indexOf('const ownerRows = r.user_id'))
      .toBeLessThan(source.indexOf("await setAccountStatus(r.id, 'disabled')"))
  })

  it('classifies manual force-pass as an expansive admin operation', () => {
    const source = read(
      'src/app/api/admin/tradesea/accounts/[id]/force-pass/route.ts',
    )
    const releaseGate = source.indexOf(
      "getTradeseaReleaseDecision('admin_expansive_write')",
    )
    const accountLookup = source.indexOf('resolveTradeseaAccount(params.id)')
    const handlerCall = source.indexOf('handleEvaluationPassed(account.id')

    expect(releaseGate).toBeGreaterThan(-1)
    expect(releaseGate).toBeLessThan(accountLookup)
    expect(releaseGate).toBeLessThan(handlerCall)
    expect(source).toContain(
      "tradeseaTransitionCapability: 'admin_expansive_write'",
    )
    expect(source).toContain(
      "tradeseaFundedGrantCapability: 'admin_expansive_write'",
    )
    expect(source).toContain(
      'status: result.success ? 200 : result.retryable ? 409 : 500',
    )
  })
})
