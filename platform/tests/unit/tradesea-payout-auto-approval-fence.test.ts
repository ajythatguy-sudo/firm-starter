import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAYOUT_EVALUATOR_REVISION, PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  setPayoutAiEvalResult: vi.fn(),
  setPayoutAiEvalPending: vi.fn(),
  setPayoutAiEvalFailure: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getComplianceStrikeStats: vi.fn(),
  getUserPayoutEligibility: vi.fn(),
  evaluateFundedCap: vi.fn(),
  computeIdentityOverlapForPayout: vi.fn(),
  screenCopyTradePeers: vi.fn(),
  recordComplianceWarning: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  updateUserDxCertification: vi.fn(),
  sendAdminPayoutAutoActionEmail: vi.fn(),
  sendPayoutApprovedEmail: vi.fn(),
  sendPayoutFraudDeniedEmail: vi.fn(),
  sendPayoutRejectedEmail: vi.fn(),
  postEscalationAlert: vi.fn(),
  postPayoutAutoApproveAlert: vi.fn(),
  postPayoutAutoDenyAlert: vi.fn(),
  logClaudeEvent: vi.fn(),
  claimStageEmail: vi.fn(),
  recordPayoutTransition: vi.fn(),
  releaseDecision: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: Object.assign(vi.fn(), { query: mocks.query }),
}))

vi.mock('@/lib/db', () => ({
  setPayoutAiEvalResult: mocks.setPayoutAiEvalResult,
  setPayoutAiEvalPending: mocks.setPayoutAiEvalPending,
  setPayoutAiEvalFailure: mocks.setPayoutAiEvalFailure,
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getComplianceStrikeStats: mocks.getComplianceStrikeStats,
  recordComplianceWarning: mocks.recordComplianceWarning,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
  updateUserDxCertification: mocks.updateUserDxCertification,
}))

vi.mock('@/lib/email', () => ({
  sendAdminPayoutAutoActionEmail: mocks.sendAdminPayoutAutoActionEmail,
  sendPayoutApprovedEmail: mocks.sendPayoutApprovedEmail,
  sendPayoutFraudDeniedEmail: mocks.sendPayoutFraudDeniedEmail,
  sendPayoutRejectedEmail: mocks.sendPayoutRejectedEmail,
}))

vi.mock('@/lib/discord-bot-client', () => ({
  postEscalationAlert: mocks.postEscalationAlert,
  postPayoutAutoApproveAlert: mocks.postPayoutAutoApproveAlert,
  postPayoutAutoDenyAlert: mocks.postPayoutAutoDenyAlert,
}))

vi.mock('@/lib/claude-events', () => ({
  logClaudeEvent: mocks.logClaudeEvent,
}))

vi.mock('@/lib/payoutEvents', () => ({
  claimStageEmail: mocks.claimStageEmail,
  recordPayoutTransition: mocks.recordPayoutTransition,
}))

vi.mock('@/lib/claude-config', () => ({
  loadBotConfig: () => ({
    botPolicy: {
      payout_auto_eval_enabled: true,
      payout_model_flag_policy: {
        bot_rule_key: 'bot_like_execution',
        require_server_rule_for_hard_flags: true,
      },
    },
  }),
}))

vi.mock('@/lib/payout-eligibility', () => ({
  getUserPayoutEligibility: mocks.getUserPayoutEligibility,
}))

vi.mock('@/lib/funded-cap', () => ({
  evaluateFundedCap: mocks.evaluateFundedCap,
  fundedCapRejectionReason: vi.fn(() => 'over cap'),
}))

vi.mock('@/lib/payout-identity-overlap', () => ({
  computeIdentityOverlapForPayout: mocks.computeIdentityOverlapForPayout,
}))

vi.mock('@/lib/copy-trade-similarity', () => ({
  screenCopyTradePeers: mocks.screenCopyTradePeers,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.releaseDecision,
}))

import {
  applyStoredVerdict,
  canApplyStoredPayoutVerdict,
  enforceTradeseaPayoutAutoApprovalCapability,
  runPayoutEvalAndPropose,
  TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL,
} from '@/lib/payout-ai-pipeline'

const payout = {
  id: 'payout-tradesea-1',
  userId: 'user-1',
  accountId: 'account-1',
  provider: 'tradesea',
  amount: 1_000,
  status: 'pending',
  paymentMethod: 'ach',
  paymentDetails: '{}',
  tradingDays: 8,
  winningDays: 6,
  createdAt: '2026-07-30T00:00:00.000Z',
  aiEvalStatus: 'running',
  aiEvalGeneration: 4,
  tradeDataSnapshot: {
    provider: 'tradesea',
    accountId: 'RED1001',
  },
} as any

const approvalChecks = {
  min_trading_days: { passed: true },
  min_winning_days: { passed: true },
  min_profit_per_win: { passed: true },
  payout_cap: { passed: true },
  profit_share_limit: { passed: true },
  drawdown: { passed: true },
  open_positions: { passed: true },
  contracted_holds: { passed: true },
}

const evidenceContract = {
  version: 1,
  generatedAt: '2026-08-01T00:00:00.000Z',
  evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
  claims: [],
}

function validStoredApprovalEvidence(evalGeneration = 4) {
  return {
    v: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    run: {
      evaluator_rev: PAYOUT_EVALUATOR_REVISION,
      eval_generation: evalGeneration,
    },
    adjudication: {
      decision: 'APPROVE',
      failed_rules: [],
      authority: 'server_deterministic',
    },
    approval_checks: Object.fromEntries(
      Object.keys(approvalChecks).map(key => [key, true]),
    ),
    coverage_missing: [],
    evidence_contract: evidenceContract,
  }
}

describe('TradeSea payout auto-approval capability fence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const account = {
      id: 'account-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'RED1001',
      volumetricaAccountId: 'tradesea:RED1001',
      accountType: 'funded',
      accountSize: 50_000,
      status: 'active',
      createdAt: '2026-06-01T00:00:00.000Z',
      isMarketing: false,
      capExempt: false,
    }
    mocks.releaseDecision.mockReturnValue({
      allowed: false,
      capability: 'payout_auto_approve',
      ceiling: 'coming_soon',
      reason: 'release_ceiling',
    })
    mocks.setPayoutAiEvalResult.mockResolvedValue(true)
    mocks.setPayoutAiEvalPending.mockResolvedValue(true)
    mocks.setPayoutAiEvalFailure.mockResolvedValue(true)
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      name: 'TradeSea Trader',
      email: 'trader@example.test',
      kycStatus: 'approved',
      kycProvider: 'idenfy',
    })
    mocks.getAccountById.mockResolvedValue(account)
    mocks.getAccountsByUserId.mockResolvedValue([account])
    mocks.getUserPayoutEligibility.mockResolvedValue({
      eligible: true,
      reason: 'eligible',
      minTradingDays: 8,
      minWinningDays: 6,
      bestTradingDays: 8,
      bestWinningDays: 6,
    })
    mocks.evaluateFundedCap.mockReturnValue({
      overCap: false,
      cap: 5,
      cappedCount: 1,
      rank: 1,
      exempt: false,
      allowedAccountIds: ['account-1'],
    })
    mocks.userHasChargebackOrFraudFlag.mockResolvedValue({
      flagged: false,
      signals: [],
      reason: '',
    })
    mocks.computeIdentityOverlapForPayout.mockResolvedValue(null)
    mocks.screenCopyTradePeers.mockResolvedValue({
      matches: [],
      coverage: {
        candidates: 0,
        viable: 0,
        resolved: 0,
        unresolved: [],
        truncated: false,
      },
    })
    mocks.sendAdminPayoutAutoActionEmail.mockResolvedValue({ success: true })
    mocks.logClaudeEvent.mockResolvedValue(undefined)
    mocks.recordPayoutTransition.mockResolvedValue(undefined)
    mocks.claimStageEmail.mockResolvedValue(false)
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('recovers both queued statuses and only DENY while KYC is pending', () => {
    expect(canApplyStoredPayoutVerdict('pending', 'APPROVE')).toBe(true)
    expect(canApplyStoredPayoutVerdict('pending_review', 'APPROVE')).toBe(true)
    expect(canApplyStoredPayoutVerdict('pending_review', 'DENY')).toBe(true)
    expect(canApplyStoredPayoutVerdict('awaiting_kyc', 'DENY')).toBe(true)
    expect(canApplyStoredPayoutVerdict('awaiting_kyc', 'APPROVE')).toBe(false)
    expect(canApplyStoredPayoutVerdict('approved', 'DENY')).toBe(false)
  })

  it('rechecks every current TradeSea attribution signal in approval SQL', () => {
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain('$4::boolean')
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain("COALESCE(provider, '')")
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain(
      "trade_data_snapshot->>'provider'",
    )
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain(
      'auto_approval_account.provider',
    )
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain(
      'auto_approval_account.volumetrica_account_id',
    )
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain(
      "trade_data_snapshot->>'databaseAccountId'",
    )
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain('SPLIT_PART')
    expect(TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL).toContain('POSITION')
  })

  it('admits a TradeSea status transition only when the exact capability is open', async () => {
    mocks.releaseDecision.mockReturnValue({
      allowed: true,
      capability: 'payout_auto_approve',
      ceiling: 'customer',
      reason: 'allowed_customer_release',
    })

    await expect(
      enforceTradeseaPayoutAutoApprovalCapability(payout),
    ).resolves.toBeNull()

    expect(mocks.releaseDecision).toHaveBeenCalledWith('payout_auto_approve')
    expect(mocks.setPayoutAiEvalPending).not.toHaveBeenCalled()
  })

  it('reports a closed status/dispatch projection without clearing the evaluator verdict', async () => {
    await expect(
      enforceTradeseaPayoutAutoApprovalCapability(payout),
    ).resolves.toMatchObject({
      outcome: 'skipped',
      reason: expect.stringContaining('Compliance decision APPROVE is preserved'),
    })

    expect(mocks.releaseDecision).toHaveBeenCalledWith('payout_auto_approve')
    expect(mocks.setPayoutAiEvalPending).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('cannot mint a live terminal TradeSea APPROVE without the active proof contract', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      success: true,
      report: {
        decision: 'APPROVE',
        deterministic_verdict: 'APPROVE',
        llm_verdict: 'APPROVE',
        checks: approvalChecks,
        provider_data_coverage: {
          complete: true,
          conductComplete: true,
          missing: [],
        },
        evidence_contract: evidenceContract,
        conduct_flags: {
          worst_severity: 'none',
          warn_flag_names: [],
          severe_flag_names: [],
        },
        gambling_flags: [],
        violations_summary: 'All automated checks passed.',
        recommended_message_to_trader: 'Approved.',
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    await expect(
      runPayoutEvalAndPropose(payout, 'https://pilot.example.test'),
    ).resolves.toMatchObject({
      outcome: 'evidence_pending',
      reason: expect.stringContaining('account-size payout-cap basis'),
    })

    expect(mocks.setPayoutAiEvalResult).not.toHaveBeenCalled()
    expect(mocks.releaseDecision).not.toHaveBeenCalled()
    expect(mocks.setPayoutAiEvalPending).toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(mocks.sendPayoutApprovedEmail).not.toHaveBeenCalled()
    expect(mocks.postPayoutAutoApproveAlert).not.toHaveBeenCalled()
  })

  it(
    'rejects a stored TradeSea APPROVE as unsupported before status or rail writes',
    async () => {
      const stored = {
        ...payout,
        aiEvalStatus: 'complete',
        aiEvalDecision: 'APPROVE',
        aiEvalReasoning: 'Stored clean verdict.',
        aiEvalMessage: 'Approved.',
        aiEvalEvidence: validStoredApprovalEvidence(),
      }

      await expect(
        applyStoredVerdict(stored, 'https://pilot.example.test'),
      ).resolves.toMatchObject({
        outcome: 'skipped',
        reason: expect.stringContaining('provider is unsupported'),
      })

      expect(mocks.releaseDecision).not.toHaveBeenCalled()
      expect(mocks.setPayoutAiEvalPending).not.toHaveBeenCalled()
      expect(mocks.query).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      expect(mocks.sendPayoutApprovedEmail).not.toHaveBeenCalled()
      expect(mocks.postPayoutAutoApproveAlert).not.toHaveBeenCalled()
    },
  )

  it('refuses the retired stored APPROVE_WITH_WARNING alias', async () => {
    await expect(
      applyStoredVerdict({
        ...payout,
        aiEvalStatus: 'complete',
        aiEvalDecision: 'APPROVE_WITH_WARNING',
        aiEvalEvidence: validStoredApprovalEvidence(),
      }, 'https://pilot.example.test'),
    ).resolves.toMatchObject({
      outcome: 'skipped',
      reason: expect.stringContaining('noncanonical'),
    })
    expect(mocks.query).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not replay a stored TradeSea APPROVE through the pre-pay gate', async () => {
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      name: 'TradeSea Trader',
      email: 'trader@example.test',
      kycStatus: 'approved',
      kycProvider: 'manual',
    })

    await expect(
      applyStoredVerdict({
        ...payout,
        aiEvalStatus: 'complete',
        aiEvalDecision: 'APPROVE',
        aiEvalEvidence: validStoredApprovalEvidence(),
      }, 'https://pilot.example.test'),
    ).resolves.toMatchObject({
      outcome: 'skipped',
      reason: expect.stringContaining('provider is unsupported'),
    })

    expect(mocks.releaseDecision).not.toHaveBeenCalled()
    expect(mocks.setPayoutAiEvalPending).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not turn a stale stored TradeSea APPROVE into any terminal verdict', async () => {
    mocks.getAccountById.mockResolvedValue({
      id: 'account-1',
      userId: 'user-1',
      provider: 'tradesea',
      externalAccountId: 'RED1001',
      volumetricaAccountId: 'tradesea:RED1001',
      accountType: 'funded',
      accountSize: 50_000,
      status: 'failed',
      failedAt: '2026-07-01T00:00:00.000Z',
    })
    mocks.query.mockResolvedValue({ rowCount: 1, rows: [] })

    await expect(
      applyStoredVerdict({
        ...payout,
        aiEvalStatus: 'complete',
        aiEvalDecision: 'APPROVE',
        aiEvalEvidence: validStoredApprovalEvidence(),
      }, 'https://pilot.example.test'),
    ).resolves.toMatchObject({
      outcome: 'skipped',
      reason: expect.stringContaining('provider is unsupported'),
    })

    expect(mocks.releaseDecision).not.toHaveBeenCalled()
    const writes = mocks.query.mock.calls.map(([statement]) => String(statement))
    expect(writes.some(statement => statement.includes("SET status = 'rejected'"))).toBe(false)
    expect(writes.some(statement => statement.includes("SET status = 'approved'"))).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})
