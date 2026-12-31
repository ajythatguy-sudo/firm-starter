import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

const routeSrc = source('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
const dbSrc = source('src/lib/db.ts')
const pipelineSrc = source('src/lib/payout-ai-pipeline.ts')
const cleanupSrc = source('src/app/api/admin/internal/cleanup/route.ts')
const supportSrc = source('src/app/api/support/payouts/[payoutId]/evaluate/route.ts')
const yamlSrc = source('config/bot/bot-policy.yaml')

describe('evaluate route: persist path carries no apply authority', () => {
  it('uses the constant-time bearer helper, not a naive compare', () => {
    expect(routeSrc).toContain('verifyBearerSecret(request, process.env.CRON_SECRET)')
    expect(routeSrc).not.toContain('authHeader === `Bearer ${process.env.CRON_SECRET}`')
  })

  it('conduct ledger runs observe-only on the persist path', () => {
    expect(routeSrc).toContain("mode: (isCronCall && persistRequested) ? 'observe' : 'enforce'")
  })

  it('waiver consumption is fenced off the persist path', () => {
    expect(routeSrc).toContain('account?.id && !(isCronCall && persistRequested)')
  })

  it('only the admin path passes fraud apply authorization to the persist', () => {
    expect(routeSrc).toContain('fraudActionAuthorization: !isCronCall ?')
    expect(routeSrc).toContain("via: 'admin_eval'")
  })

  it('inline fraud finalize stays admin-only and flag-gated', () => {
    const finalizeGate = routeSrc.indexOf("if (!isCronCall && parsed.reason_code === 'fraud_confirmed'")
    const flagCheck = routeSrc.indexOf('if (!isConfirmedFraudAutoFinalizeEnabled())', finalizeGate)
    expect(finalizeGate).toBeGreaterThan(-1)
    expect(flagCheck).toBeGreaterThan(finalizeGate)
  })

  it('stamps run provenance (mode, caller, evaluator revision, deploy sha) into evidence', () => {
    expect(routeSrc).toContain("mode: isCronCall ? (persistRequested ? 'persist_only' : 'pipeline') : 'admin_apply'")
    expect(routeSrc).toContain('evaluator_rev: PAYOUT_EVALUATOR_REVISION')
    expect(routeSrc).toContain('VERCEL_GIT_COMMIT_SHA')
  })
})

describe('db: verdict persist mints commands atomically, only when authorized', () => {
  it('setPayoutAiEvalResult fuses persist + mint in one CTE statement', () => {
    expect(dbSrc).toContain('INSERT INTO payout_action_commands')

    expect(dbSrc).toContain("ON CONFLICT (payout_request_id, action) WHERE status = 'pending' DO UPDATE SET")
    expect(dbSrc).not.toContain("WHERE status = 'pending' DO NOTHING")

    expect(dbSrc).toContain('FROM persisted p')
  })

  it('command table enforces one pending command per (payout, action)', () => {
    expect(dbSrc).toContain('uq_payout_action_commands_pending')
  })

  it('the stuck-fraud scan selects ONLY already-rejected rows (notification repair)', () => {
    const sqlStart = dbSrc.indexOf('STUCK_CONFIRMED_FRAUD_EVALS_SQL')
    const sqlEnd = dbSrc.indexOf('LIMIT $1', sqlStart)
    const scan = dbSrc.slice(sqlStart, sqlEnd)
    expect(scan).toContain("status = 'rejected'")
    expect(scan).not.toContain("'awaiting_kyc'")
    expect(scan).not.toContain('proposing_v2')
  })
})

describe('pipeline: verdicts are evidence, commands are authority', () => {
  it('applyStoredVerdict refuses bare fraud verdicts', () => {
    expect(pipelineSrc).toContain('confirmed-fraud verdict requires an action command')
  })

  it('applyStoredVerdict refuses to auto-apply persist-only verdicts (waiver/strike containment)', () => {

    expect(pipelineSrc).toContain("persistedRunMode === 'persist_only' && runStampIsCurrent && verdict !== 'REVIEW'")
  })

  it('finalize enforces the auto-finalize switch at the choke point and has no admin verdict escape hatch', () => {
    const fn = pipelineSrc.indexOf('export async function finalizeConfirmedFraudDenial')
    const gate = pipelineSrc.indexOf('if (!isConfirmedFraudAutoFinalizeEnabled())', fn)
    const cas = pipelineSrc.indexOf('applyDeny(input.payout.id', fn)
    expect(gate).toBeGreaterThan(fn)
    expect(gate).toBeLessThan(cas)
    expect(pipelineSrc.slice(fn, cas)).not.toContain('invokedBy')

    const adminPayoutsSrc = source('src/app/api/admin/payouts/route.ts')

    expect(adminPayoutsSrc).toContain('finalizeConfirmedFraudDenial')
    expect(adminPayoutsSrc).not.toContain("invokedBy: 'admin'")
    expect(adminPayoutsSrc).not.toContain("invokedBy: 'admin'")
  })

  it('the command consumer has NO verdict-type supersede (pre-pay-gate commands sit on APPROVE rows)', () => {
    const fn = pipelineSrc.indexOf('export async function applyConfirmedFraudActionCommand')
    const end = pipelineSrc.indexOf('export ', fn + 10)
    const body = pipelineSrc.slice(fn, end)
    expect(body).not.toContain('no longer a confirmed-fraud DENY')
    expect(body).toContain('NO verdict-type check here')
  })

  it('applyDeny preserves the defused proposing_v2 attempt token in the failure reason', () => {
    expect(pipelineSrc).toContain("'Defused proposing_v2 claim (attempt ' || mercury_execution_attempt_id || ')")
    expect(pipelineSrc).toContain("'Defused proposing_v2 claim (attempt ' || wise_execution_attempt_id || ')")
  })

  it('applyDeny makes the terminal row, verdict, reason, and evidence adjudication agree', () => {
    const fn = pipelineSrc.indexOf('export async function applyDeny')
    const end = pipelineSrc.indexOf('export async function', fn + 20)
    const body = pipelineSrc.slice(fn, end)
    expect(body).toContain("SET status = 'rejected'")
    expect(body).toContain("ai_eval_status = 'complete'")
    expect(body).toContain("ai_eval_decision = 'DENY'")
    expect(body).toContain("'{adjudication}'")
    expect(body).toContain("'decision', 'DENY'")
    expect(body).toContain("'reason_code'")

    expect(body).toContain('buildServerOwnedPayoutDenialMessage(')
    expect(body).not.toMatch(/customer_message[^\n]*=\s*\$?\d*\s*opts\.customerMessage/)
  })
})

describe('adjacent hardening', () => {

  it('keeps payout cleanup admin-gated and explicitly targeted', () => {
    expect(cleanupSrc).toContain("if (body.target === 'payout')")
    expect(cleanupSrc).toMatch(/isAdmin|requireAdmin|Admin only|Unauthorized/)
  })

  it('support portal calls the evaluator persist-only with a caller tag', () => {
    expect(supportSrc).toContain('persist=1&caller=support-portal')
  })

  it('bot-policy carries the explicit fraud auto-finalize contract', () => {
    expect(yamlSrc).toContain('confirmed_fraud_auto_finalize_enabled: true')
  })
})
