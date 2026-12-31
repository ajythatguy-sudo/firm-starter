import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  classifyIrretrievablePayoutSnapshot,
  reconstructLegacyPayoutPaymentTerms,
  PAYOUT_INVALID_SNAPSHOT_CORRECTION_CANDIDATE_SQL,
  PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL,
  PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL,
  PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL,
  PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON,
  PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS,
  PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION,
  PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS,
  PAYOUT_SYSTEM_REMEDIATION_REASON,
} from '@/lib/payout-restitution'
import {
  PAYOUT_TOS_VERSION,
  payoutTosSha256,
  renderPayoutTosText,
  type PayoutTosFacts,
} from '@/lib/payoutTos'

const root = process.cwd()
const restitutionSource = fs.readFileSync(
  path.join(root, 'src/lib/payout-restitution.ts'),
  'utf8',
)
const pipelineSource = fs.readFileSync(
  path.join(root, 'src/lib/payout-ai-pipeline.ts'),
  'utf8',
)
const cronSource = fs.readFileSync(
  path.join(root, 'src/app/api/cron/run-payout-evals/route.ts'),
  'utf8',
)

function sourceBetween(source: string, startText: string, endText: string) {
  const start = source.indexOf(startText)
  if (start < 0) throw new Error(`missing source marker: ${startText}`)
  const end = source.indexOf(endText, start + startText.length)
  if (end < 0) throw new Error(`missing source end marker: ${endText}`)
  return source.slice(start, end)
}

describe('irretrievable legacy payout snapshot remediation', () => {
  it('classifies only absent, non-object, and literally empty snapshots', () => {
    expect(classifyIrretrievablePayoutSnapshot(null)).toBe('missing')
    expect(classifyIrretrievablePayoutSnapshot(undefined)).toBe('missing')
    expect(classifyIrretrievablePayoutSnapshot('null')).toBe('non_object')
    expect(classifyIrretrievablePayoutSnapshot(7)).toBe('non_object')
    expect(classifyIrretrievablePayoutSnapshot(false)).toBe('non_object')
    expect(classifyIrretrievablePayoutSnapshot([])).toBe('non_object')
    expect(classifyIrretrievablePayoutSnapshot({})).toBe('empty_object')

    expect(classifyIrretrievablePayoutSnapshot({ provider: null })).toBeNull()
    expect(classifyIrretrievablePayoutSnapshot({
      provider: 'wealthcharts',
      trades: [],
    })).toBeNull()
  })

  it('has an SQL twin with no JSON-null or scalar three-valued-logic hole', () => {
    expect(PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL).toContain(
      "jsonb_typeof(pr.trade_data_snapshot) IS DISTINCT FROM 'object'",
    )
    expect(PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL).toContain(
      "pr.trade_data_snapshot = '{}'::jsonb",
    )
  })

  it('moves every nonterminal invalid shape to a non-verdict correction state', () => {
    const fn = sourceBetween(
      restitutionSource,
      'export async function markIrretrievablePayoutSnapshotsForSystemRemediation',
      '\nfunction canonicalJsonValue',
    )

    expect(fn).toContain('PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL')
    expect(fn).toContain(
      "pr.status IN ('pending', 'pending_review', 'awaiting_kyc')",
    )
    expect(fn).toContain("ai_eval_status = 'remediation'")
    expect(fn).toContain('ai_eval_decision = NULL')
    expect(fn).toContain("'authority', 'system_remediation'")
    expect(fn).toContain("'owner', 'PILOT'")
    expect(fn).toContain("'compensation_authority', 'not_configured'")
    expect(fn).toContain("'nonEnforceableFirmGap', FALSE")
    expect(fn).toContain("'system_correction'")
    expect(fn).not.toContain("ai_eval_decision = 'APPROVE'")
    expect(fn).not.toContain("ai_eval_decision = 'DENY'")
  })

  it('limits rejected-row correction to the exact known strict-data bug', () => {
    expect(PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS).toEqual([
      '2026-07-31-r1',
    ])
    expect(PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS).toEqual([
      'strict_deny_data_unverifiable',
      'strict_deny_integrity',
    ])
    expect(PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION)
      .toBe('strict_data_gap_invalid_snapshot_v1')

    const sql = PAYOUT_INVALID_SNAPSHOT_CORRECTION_CANDIDATE_SQL
    expect(sql).toContain("pr.status = 'rejected'")
    expect(sql).toContain("pr.ai_eval_status = 'complete'")
    expect(sql).toContain(
      "UPPER(COALESCE(pr.ai_eval_decision, '')) = 'DENY'",
    )
    expect(sql).toContain('pr.ai_eval_reason_code = ANY($2::text[])')
    expect(sql).toContain(
      "pr.ai_eval_evidence->'run'->>'evaluator_rev'",
    )
    expect(sql).toContain(
      "jsonb_typeof(pr.ai_eval_evidence->'coverage_missing')",
    )
    expect(sql).toContain("jsonb_typeof(pr.ai_eval_flags) = 'array'")
    expect(sql).toContain('jsonb_array_length(pr.ai_eval_flags)')
    expect(sql).toContain(
      "jsonb_typeof(pr.trade_data_snapshot) IS DISTINCT FROM 'object'",
    )
    expect(sql).toContain("pr.trade_data_snapshot = '{}'::jsonb")
    expect(sql).toContain("'[auto-rejected by AI eval at '")
    expect(sql).toContain('pr.reviewed_by IS NULL')
    expect(sql).toContain("event.actor_kind = 'admin'")
    expect(sql).toContain(
      "audit.source = 'admin-payout-eval-pin-override'",
    )
    expect(sql).toContain('payout_action_commands AS command')
    expect(sql).toContain(
      'payout_coverage_exceptions AS coverage_exception',
    )
    expect(sql).toContain(
      'payout_coverage_adjudications AS coverage_adjudication',
    )
    expect(sql).toContain('pr.fraud_denial_email_status IS NULL')
    expect(sql).toContain('pr.paid_at IS NULL')
    expect(sql).toContain('active.status = ANY($4::text[])')
    expect(sql).toContain('ROW_NUMBER() OVER')
    expect(sql).toContain('PARTITION BY pr.account_id')
    expect(sql).toContain('eligible.account_rank = 1')
    expect(sql).toContain('FOR UPDATE OF pr SKIP LOCKED')
  })

  it('archives before correction in one transaction and never fabricates financial restitution', () => {
    const fn = sourceBetween(
      restitutionSource,
      'export async function claimInvalidSnapshotStrictDataGapCorrection',
      '\n}',
    )
    const begin = fn.indexOf(
      "client.query('BEGIN ISOLATION LEVEL READ COMMITTED')",
    )
    const archive = fn.indexOf('INSERT INTO payout_restitution_actions')
    const correct = fn.indexOf('PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL')
    const commit = fn.indexOf("client.query('COMMIT')", correct)

    expect(begin).toBeGreaterThan(-1)
    expect(archive).toBeGreaterThan(begin)
    expect(correct).toBeGreaterThan(archive)
    expect(commit).toBeGreaterThan(correct)
    expect(fn).toContain("client.query('ROLLBACK')")
    expect(fn).toContain("String(error?.code ?? '') === '23505'")
    expect(fn).toContain('client.release(discardClient)')

    const setClause = PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL.slice(
      PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL.indexOf("SET status = 'pending'"),
      PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL.indexOf('WHERE pr.id = $1'),
    )
    expect(setClause).toContain("ai_eval_status = 'remediation'")
    expect(setClause).toContain('ai_eval_decision = NULL')
    expect(setClause).toContain(`ai_eval_reason_code = $16`)
    expect(PAYOUT_SYSTEM_REMEDIATION_REASON)
      .toBe('system_remediation_missing_snapshot')
    for (const forbiddenMutation of [
      'cycle_started_at',
      'vol_reset',
      'vol_withdraw',
      'wc_risk_reset',
      'wc_equity_reset',
      'tradesea_cycle_reset',
      'paid_at =',
      'mercury_transaction_id =',
      'wise_transfer_id =',
      'account_balance',
    ]) {
      expect(setClause).not.toContain(forbiddenMutation)
    }
  })

  it('runs before provider evaluation and sweeps independently of the model switch', () => {
    const runnerStart = pipelineSource.indexOf(
      'export async function runPayoutEvalAndPropose',
    )
    const classify = pipelineSource.indexOf(
      'classifyIrretrievablePayoutSnapshot(payout.tradeDataSnapshot)',
      runnerStart,
    )
    const cap = pipelineSource.indexOf(
      'evaluateRequestBoundPayoutCap({',
      runnerStart,
    )
    expect(classify).toBeGreaterThan(runnerStart)
    expect(cap).toBeGreaterThan(classify)

    const sweep = cronSource.indexOf(
      'markIrretrievablePayoutSnapshotsForSystemRemediation(20)',
    )
    const rejectedCorrection = cronSource.indexOf(
      'claimInvalidSnapshotStrictDataGapCorrection(',
    )
    const switchCheck = cronSource.indexOf(
      'if (!isPayoutAutoEvalEnabled())',
    )
    expect(sweep).toBeGreaterThan(-1)
    expect(rejectedCorrection).toBeGreaterThan(sweep)
    expect(switchCheck).toBeGreaterThan(rejectedCorrection)
  })
})

describe('legacy payout payment-terms convergence', () => {
  const payoutId = 'payout-legacy-terms'
  const accountId = 'account-legacy-terms'
  const requestCreatedAt = '2026-08-01T12:00:00.000Z'
  const paymentDetails = {
    type: 'ach',
    accountHolderName: 'Legacy Trader',
    routingNumber: '123456789',
    accountNumber: '9988776655',
    accountType: 'personalChecking',
    address: {
      address1: '100 Main Street',
      city: 'Austin',
      state: 'TX',
      postalCode: '78701',
    },
  }
  const tosFacts: PayoutTosFacts = {
    grossAmount: 1_500,
    sizeLabel: '$50,000',
    accountRef: 'track 50K',
    methodLabel: 'Bank transfer (ACH)',
    traderSharePct: 0.9,
    netEstimate: 1_350,
    processingMaxDays: 5,
  }
  const tosSnapshot = {
    version: PAYOUT_TOS_VERSION,
    facts: tosFacts,
    holder: 'Legacy Trader',
  }
  const tosSha = payoutTosSha256(renderPayoutTosText(tosFacts))
  const legacySnapshot = {
    provider: 'wealthcharts',
    databaseAccountId: accountId,
    capturedAt: '2026-08-01T11:59:59.000Z',
    clientReported: { amount: 1_500 },
    ruleContext: {
      accountSize: 50_000,
      accountStyle: 'track',
      splitBasisAt: '2026-07-15T00:00:00.000Z',
      powerups: {},
    },
  }

  function reconstruction(overrides: Record<string, unknown> = {}) {
    return reconstructLegacyPayoutPaymentTerms({
      payoutId,
      accountId,
      requestCreatedAt,
      grossAmountUsd: 1_500,
      paymentMethod: 'ach',
      paymentDetails,
      tradeDataSnapshot: legacySnapshot,
      payoutTosVersion: PAYOUT_TOS_VERSION,
      payoutTosSha256: tosSha,
      payoutTosSnapshot: tosSnapshot,
      ...overrides,
    })
  }

  it('reconstructs exact terms from the frozen legacy tuple without mutating the snapshot', () => {
    const before = structuredClone(legacySnapshot)
    const result = reconstruction()

    expect(result).toMatchObject({
      ok: true,
      terms: {
        payoutId,
        accountId,
        requestCreatedAt,
        grossAmountCents: 150_000,
        paymentMethod: 'ach',
        paymentRail: 'mercury',
        traderShareBps: 9_000,
        netAmountCents: 135_000,
        capBasis: {
          source: 'legacy_frozen_rule_context',
          accountSizeUsd: 50_000,
          effectiveCapGrossCents: 150_000,
        },
      },
    })
    expect(result.ok && result.terms.termsSha256)
      .toMatch(/^[a-f0-9]{64}$/)
    expect(legacySnapshot).toEqual(before)
    expect(legacySnapshot).not.toHaveProperty('payoutPaymentTerms')
  })

  it('refuses a current marker, an existing contract, or any inexact immutable input', () => {
    expect(reconstruction({
      tradeDataSnapshot: {
        ...legacySnapshot,
        evidenceContractVersion: 1,
      },
    })).toMatchObject({
      ok: false,
      reason: 'current-contract snapshot cannot be post-request reconstructed',
    })
    expect(reconstruction({
      tradeDataSnapshot: {
        ...legacySnapshot,
        payoutPaymentTerms: { termsSha256: 'a'.repeat(64) },
      },
    })).toMatchObject({
      ok: false,
      reason: 'payment terms already exist and cannot be overwritten',
    })
    for (const overrides of [
      {
        tradeDataSnapshot: {
          ...legacySnapshot,
          databaseAccountId: 'another-account',
        },
      },
      {
        tradeDataSnapshot: {
          ...legacySnapshot,
          clientReported: { amount: 1_499 },
        },
      },
      {
        paymentDetails: {
          ...paymentDetails,
          accountNumber: '',
        },
      },
      { payoutTosSha256: 'b'.repeat(64) },
      {
        payoutTosSnapshot: {
          ...tosSnapshot,
          facts: { ...tosFacts, netEstimate: 1_200 },
        },
      },
    ]) {
      expect(reconstruction(overrides), JSON.stringify(overrides))
        .toMatchObject({ ok: false })
    }
  })

  it('uses an exact row/snapshot CAS and appends no forward proof markers', () => {
    expect(PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL).toContain(
      "jsonb_typeof(pr.trade_data_snapshot) = 'object'",
    )
    expect(PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL).toContain(
      "IN ('wealthcharts', 'volumetrica')",
    )
    expect(PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL).toContain(
      "event.actor_kind = 'admin'",
    )
    expect(PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL).toContain(
      'payout_action_commands AS command',
    )

    const fn = sourceBetween(
      restitutionSource,
      'export async function convergeLegacyPayoutPaymentTerms',
      '\nfunction canonicalJsonValue',
    )
    expect(fn).toContain('BEGIN ISOLATION LEVEL SERIALIZABLE')
    expect(fn).toContain(
      "jsonb_set(\n                  pr.trade_data_snapshot,\n                  '{payoutPaymentTerms}'",
    )
    expect(fn).toContain(
      'pr.trade_data_snapshot = $2::jsonb',
    )
    expect(fn).toContain(
      'pr.ai_eval_generation IS NOT DISTINCT FROM $3::int',
    )
    expect(fn).toContain(
      "snapshot_mutation', 'append_payoutPaymentTerms_only'",
    )
    expect(fn).toContain(
      "'system', 'system', 'internal'",
    )
    expect(fn).not.toContain(
      "'system', 'system', 'admin'",
    )
    const migrationUpdate = sourceBetween(
      fn,
      '`UPDATE payout_requests AS pr',
      'const migratedRow',
    )
    const snapshotSet = sourceBetween(
      migrationUpdate,
      'SET trade_data_snapshot',
      'ai_eval_status = CASE',
    )
    expect(snapshotSet).not.toContain('evidenceContractVersion')
    expect(snapshotSet).not.toContain('siblingAccountUniverse')
    expect(snapshotSet).not.toContain('wealthchartsEvidenceWindow')
    for (const forbiddenMutation of [
      'cycle_started_at',
      'vol_reset',
      'wc_risk_reset',
      'tradesea_cycle_reset',
      'paid_at =',
      'mercury_transaction_id =',
      'wise_transfer_id =',
      'balance =',
    ]) {
      expect(migrationUpdate).not.toContain(forbiddenMutation)
    }
  })

  it('converts reconstruction failure into typed firm-owned remediation', () => {
    expect(PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON)
      .toBe('system_remediation_missing_payment_terms')
    const fn = sourceBetween(
      restitutionSource,
      'export async function convergeLegacyPayoutPaymentTerms',
      '\nfunction canonicalJsonValue',
    )
    expect(fn).toContain(
      "'kind', 'UNDECIDABLE_LEGACY_PAYMENT_CONTRACT'",
    )
    expect(fn).toContain("'authority', 'system_remediation'")
    expect(fn).toContain("'owner', 'PILOT'")
    expect(fn).toContain("'compensation_authority', 'not_configured'")
    expect(fn).toContain("ai_eval_status = 'remediation'")
    expect(fn).toContain('ai_eval_decision = NULL')
    expect(fn).not.toContain("ai_eval_decision = 'APPROVE'")
    expect(fn).not.toContain("ai_eval_decision = 'DENY'")
  })

  it('converges terms only after independent denial gates pass', () => {
    const runnerStart = pipelineSource.indexOf(
      'export async function runPayoutEvalAndPropose',
    )
    const convergence = pipelineSource.indexOf(
      'convergeLegacyPayoutPaymentTerms(',
      runnerStart,
    )
    const cap = pipelineSource.indexOf(
      'evaluateRequestBoundPayoutCap({',
      runnerStart,
    )
    const prePay = pipelineSource.indexOf(
      'approvalGate = await runPrePayGate',
      runnerStart,
    )
    expect(convergence).toBeGreaterThan(runnerStart)
    expect(cap).toBeLessThan(convergence)
    expect(prePay).toBeGreaterThan(cap)
    expect(prePay).toBeLessThan(convergence)
    expect(cronSource).not.toContain('sweepLegacyPayoutPaymentTerms')
  })
})
