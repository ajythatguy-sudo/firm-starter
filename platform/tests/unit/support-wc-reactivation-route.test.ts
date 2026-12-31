import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireSupportAccess: vi.fn(),
  logSupportAudit: vi.fn(),
  claimSupportAccountActionAttestationStrict: vi.fn(),
  completeSupportAccountActionAttestationStrict: vi.fn(),
  verifyGrantPin: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  getUserById: vi.fn(),
  clearWealthchartsBlowupLatch: vi.fn(),
  markWealthchartsEnableReconciled: vi.fn(),
  reactivateWealthchartsSeatIfActive: vi.fn(),
  refreshUserBillingState: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  wealthchartsBlowupLatched: vi.fn(),
  getFreshVerifiedWealthchartsStreamCursor: vi.fn(),
  getWealthchartsAccountEvidenceCheckpoint: vi.fn(),
  getWealthchartsAccountIngestLowerBound: vi.fn(),
  getWealthchartsDismissedQuarantineCount: vi.fn(),
  getWealthchartsFillsInWindow: vi.fn(),
  getWealthchartsUnresolvedQuarantineGapCount: vi.fn(),
  resolveStoredAccountProvider: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccount: vi.fn(),
  rateLimit: vi.fn(),
  sqlQuery: vi.fn(),
  createClient: vi.fn(),
  clientConnect: vi.fn(),
  clientQuery: vi.fn(),
  clientEnd: vi.fn(),
}))

vi.mock('@/lib/support-auth', () => ({
  requireSupportAccess: mocks.requireSupportAccess,
  supportJson: (body: unknown, init?: { status?: number }) => new Response(
    JSON.stringify(body),
    {
      status: init?.status ?? 200,
      headers: { 'content-type': 'application/json' },
    },
  ),
}))

vi.mock('@/lib/support-audit', () => ({
  logSupportAudit: mocks.logSupportAudit,
  claimSupportAccountActionAttestationStrict:
    mocks.claimSupportAccountActionAttestationStrict,
  completeSupportAccountActionAttestationStrict:
    mocks.completeSupportAccountActionAttestationStrict,
}))
vi.mock('@/lib/support-dto', () => ({
  redactSupportFreeText: (value: unknown) => String(value ?? '').slice(0, 500),
}))
vi.mock('@/lib/grant-pin', () => ({ verifyGrantPin: mocks.verifyGrantPin }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  getUserById: mocks.getUserById,
  clearWealthchartsBlowupLatch: mocks.clearWealthchartsBlowupLatch,
  markWealthchartsEnableReconciled: mocks.markWealthchartsEnableReconciled,
  reactivateWealthchartsSeatIfActive: mocks.reactivateWealthchartsSeatIfActive,
  refreshUserBillingState: mocks.refreshUserBillingState,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
  wealthchartsBlowupLatched: mocks.wealthchartsBlowupLatched,
  getFreshVerifiedWealthchartsStreamCursor: mocks.getFreshVerifiedWealthchartsStreamCursor,
  getWealthchartsAccountEvidenceCheckpoint: mocks.getWealthchartsAccountEvidenceCheckpoint,
  getWealthchartsAccountIngestLowerBound: mocks.getWealthchartsAccountIngestLowerBound,
  getWealthchartsDismissedQuarantineCount: mocks.getWealthchartsDismissedQuarantineCount,
  getWealthchartsFillsInWindow: mocks.getWealthchartsFillsInWindow,
  getWealthchartsUnresolvedQuarantineGapCount: mocks.getWealthchartsUnresolvedQuarantineGapCount,
  WC_FILL_WINDOW_LIMIT: 100_000,
}))
vi.mock('@/lib/account-provider-attribution', () => ({
  resolveStoredAccountProvider: mocks.resolveStoredAccountProvider,
}))
vi.mock('@/lib/wealthcharts', () => ({
  getWcAccount: mocks.getWcAccount,
  modifyWcAccount: mocks.modifyWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
  wcUserIdForLocalUser: (userId: string) => `pf-${userId}`.slice(0, 64),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: {} },
}))
vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
  createClient: mocks.createClient,
}))

import { POST } from '@/app/api/support/accounts/reactivate/route'
import {
  getSupportWealthchartsReactivationGuards,
  getSupportWealthchartsReactivationEvidenceIntegrity,
  getSupportWealthchartsReactivationEvidenceDelta,
  getSupportWealthchartsReactivationLedgerFills,
  getSupportWealthchartsReactivationRiskFrame,
  getSupportWealthchartsReactivationRiskHistory,
  getSupportWealthchartsPendingReactivationIntentForAccount,
  listSupportWealthchartsPendingReactivationIntents,
  markSupportWealthchartsReactivationVendorIntentExact,
  parseSupportWealthchartsReactivationIntentToken,
  readSupportWealthchartsReactivationAttestationStateExact,
  readSupportWealthchartsReactivationStateExact,
  reactivateSupportWealthchartsAccountExact,
  supportWealthchartsReactivationIntentToken,
  withSupportWealthchartsReactivationLease,
} from '@/lib/support-wc-reactivation'

const BASE_NOW = Date.now()
const iso = (offsetMs: number) => new Date(BASE_NOW + offsetMs).toISOString()

const ACTOR = { id: 'support-1', email: 'support@pilot.test' }
const OWNER = {
  id: 'trader-1',
  email: 'trader@pilot.test',
  caseFrozenAt: null,
  purchaseBlocked: false,
}
const ACCOUNT = {
  id: 'account-wc-1',
  userId: OWNER.id,
  provider: 'wealthcharts',
  volumetricaAccountId: 'wealthcharts:WC-100',
  externalAccountId: 'WC-100',
  externalUserId: 'pf-trader-1',
  accountType: 'evaluation',
  accountSize: 50_000,
  status: 'disabled',

  updatedAt: new Date(1_786_000_000_500).toISOString(),
  createdAt: '2026-08-01T12:00:00.000Z',
}

type GuardRow = {
  refunded: boolean
  evaluation_expired: boolean
  terminal_failure: boolean
  payout_in_flight: boolean
  non_trading_lifecycle: boolean
  inactivity_closed: boolean
  agreement_covered: boolean
}
type RiskRow = {
  redis_message_id: string
  observed_at: string
  balance: string | number | null
  equity: string | number | null
  provider_payload_present: boolean
  liquidation_threshold: string | number | null
}

let guardRow: GuardRow
let riskRow: RiskRow | null
let casRows: Array<{ id: string }>
let casError: Error | null
let stateRows: Array<Record<string, unknown>>
let stateError: Error | null
let ledgerFills: Array<Record<string, unknown>>
let riskHistoryRow: {
  ambiguous_terminal_artifact_count: number
  hard_terminal_event_count: number
  breached_frame_count: number
  unassessable_balance_frame_count: number
  post_frame_snapshot_count: number
}
let integrityRow: Record<string, number>
let attestationStateRows: Array<{ state: string }>
let pendingIntentRows: Array<Record<string, unknown>>
let intentMarkRows: Array<{ id: string }>
let evidenceDeltaRow: Record<string, number>

const LEDGER_START = '1785999999000-0'
const LEDGER_END = '1786000001000-0'
const EXPOSURE_ATTESTATION =
  `I VERIFIED ${ACCOUNT.externalAccountId} HAS NO OPEN POSITIONS, NO PENDING ORDERS, AND NO DRAWDOWN BREACH`

function wcMovement(overrides: Record<string, unknown> = {}) {
  return {
    externalAccountId: ACCOUNT.externalAccountId,
    redisMessageId: '1786000000000-0',
    fillId: 'fill-1',
    providerTradeId: 'trade-1',
    movementType: 'EnterLong',
    movementQuantity: 1,
    orderQuantity: 1,
    executionTimeVerified: true,
    fillTime: iso(-45_000),
    symbol: 'MESU6',
    ...overrides,
  }
}

function request(overrides: Record<string, unknown> = {}): NextRequest {
  return new NextRequest('https://pilot.test/api/support/accounts/reactivate', {
    method: 'POST',
    headers: {
      cookie: 'token=valid-support-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      accountId: ACCOUNT.id,
      reason: 'Wrongly disabled; verified against provider evidence.',
      grantPin: '123456',
      exposureAttestation: EXPOSURE_ATTESTATION,
      ...overrides,
    }),
  })
}

function wcRead(status = 'disabled', balance: number | null = 50_100) {
  return {
    success: true,
    status: 200,
    data: {
      account_id: ACCOUNT.externalAccountId,
      current_balance: balance,
      status,
    },
  }
}

function matchingState(status = 'disabled') {
  return {
    user_id: ACCOUNT.userId,
    provider: 'wealthcharts',
    volumetrica_account_id: ACCOUNT.volumetricaAccountId,
    external_account_id: ACCOUNT.externalAccountId,
    external_user_id: ACCOUNT.externalUserId,
    status,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  guardRow = {
    refunded: false,
    evaluation_expired: false,
    terminal_failure: false,
    payout_in_flight: false,
    non_trading_lifecycle: false,
    inactivity_closed: false,
    agreement_covered: true,
  }
  riskRow = {
    redis_message_id: '1786000000000-0',
    observed_at: iso(-60_000),
    balance: '50100',
    equity: '50100',
    provider_payload_present: true,
    liquidation_threshold: '49000',
  }
  casRows = [{ id: ACCOUNT.id }]
  casError = null
  stateRows = [matchingState('disabled')]
  stateError = null
  ledgerFills = []
  riskHistoryRow = {
    ambiguous_terminal_artifact_count: 0,
    hard_terminal_event_count: 0,
    breached_frame_count: 0,
    unassessable_balance_frame_count: 0,
    post_frame_snapshot_count: 0,
  }
  integrityRow = {
    invalid_snapshot_count: 0,
    pre_added_snapshot_count: 0,
    post_prefix_snapshot_count: 0,
    invalid_fill_count: 0,
    pre_added_fill_count: 0,
    post_prefix_fill_count: 0,
    quarantine_gap_count: 0,
  }
  attestationStateRows = [{ state: 'claimed' }]
  pendingIntentRows = []
  intentMarkRows = [{ id: 'saa-reactivate-1' }]
  evidenceDeltaRow = {
    snapshot_count: 0,
    fill_count: 0,
    quarantine_gap_count: 0,
  }

  mocks.requireSupportAccess.mockResolvedValue({
    actor: { user: ACTOR, role: 'support' },
  })
  mocks.logSupportAudit.mockResolvedValue(undefined)
  mocks.claimSupportAccountActionAttestationStrict.mockResolvedValue('saa-reactivate-1')
  mocks.completeSupportAccountActionAttestationStrict.mockResolvedValue(undefined)
  mocks.verifyGrantPin.mockResolvedValue('Reviewer')
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.rateLimit.mockResolvedValue(null)
  mocks.getAccountByIdStrict.mockResolvedValue({ ...ACCOUNT })
  mocks.getUserById.mockResolvedValue({ ...OWNER })
  mocks.resolveStoredAccountProvider.mockReturnValue({
    kind: 'resolved',
    provider: 'wealthcharts',
  })
  mocks.userHasChargebackOrFraudFlag.mockResolvedValue({
    flagged: false,
    signals: [],
    reason: null,
  })
  mocks.getWcAccount.mockResolvedValue(wcRead())
  mocks.wealthchartsBlowupLatched.mockResolvedValue(false)
  mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
    cursor: LEDGER_END,
    verifiedAt: iso(-1_000),
    retainedFirstCursor: LEDGER_START,
    continuousSinceCursor: LEDGER_START,
  })
  mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue(null)
  mocks.getWealthchartsAccountIngestLowerBound.mockResolvedValue({
    cursor: LEDGER_START,
    observedAt: iso(-24 * 60 * 60_000),
    source: 'provider_account_added_event',
  })
  mocks.getWealthchartsDismissedQuarantineCount.mockResolvedValue(0)
  mocks.getWealthchartsUnresolvedQuarantineGapCount.mockResolvedValue(0)
  mocks.getWealthchartsFillsInWindow.mockImplementation(async () => ledgerFills)
  mocks.modifyWcAccount.mockResolvedValue({ success: true, status: 200 })
  mocks.reactivateWealthchartsSeatIfActive.mockResolvedValue(true)
  mocks.refreshUserBillingState.mockResolvedValue({
    status: 'active',
    expiresAt: null,
    reactivated: false,
  })
  mocks.clientQuery.mockImplementation(async (text: string) => ({
    rows: text.includes('pg_try_advisory_lock')
      ? [{ acquired: true }]
      : [{ pg_advisory_unlock: true }],
  }))
  mocks.clientConnect.mockResolvedValue(undefined)
  mocks.clientEnd.mockResolvedValue(undefined)
  mocks.createClient.mockReturnValue({
    connect: mocks.clientConnect,
    query: mocks.clientQuery,
    end: mocks.clientEnd,
  })

  mocks.sqlQuery.mockImplementation(async (text: string) => {
    if (text.includes('AS terminal_failure')) return { rows: [guardRow] }
    if (text.includes('AS ambiguous_terminal_artifact_count')) return { rows: [riskHistoryRow] }
    if (text.includes('AS invalid_snapshot_count')) return { rows: [integrityRow] }
    if (text.includes('AS snapshot_count') && text.includes('AS fill_count')) {
      return { rows: [evidenceDeltaRow] }
    }
    if (text.includes('SELECT f.external_account_id')) {
      return {
        rows: ledgerFills.map((fill) => ({
          external_account_id: fill.externalAccountId,
          redis_message_id: fill.redisMessageId,
          fill_id: fill.fillId,
          provider_trade_id: fill.providerTradeId,
          movement_type: fill.movementType,
          movement_quantity: fill.movementQuantity,
          order_quantity: fill.orderQuantity,
          execution_time_verified: fill.executionTimeVerified,
          fill_time: fill.fillTime,
          symbol: fill.symbol,
        })),
      }
    }
    if (text.includes('FROM wc_account_snapshots s')) {
      return { rows: riskRow ? [riskRow] : [] }
    }
    if (text.includes('SELECT state') && text.includes('support_account_action_attestations')) {
      return { rows: attestationStateRows }
    }
    if (text.includes('SET outcome = $10') && text.includes('support_account_action_attestations')) {
      return { rows: intentMarkRows }
    }
    if (
      text.includes('attestation_text, outcome, created_at')
      || text.includes('SET recovery_attempted_at = NOW()')
    ) {
      return { rows: pendingIntentRows }
    }
    if (text.includes('SELECT user_id, provider, volumetrica_account_id')) {
      if (stateError) throw stateError
      return { rows: stateRows }
    }
    if (text.includes('UPDATE accounts')) {
      if (casError) throw casError
      return { rows: casRows }
    }
    throw new Error(`Unexpected SQL in support WC reactivation test: ${text}`)
  })
})

describe('support WealthCharts reactivation route admission', () => {
  it('checks the personal PIN before resolving the supplied account id', async () => {
    mocks.verifyGrantPin.mockResolvedValue(null)
    const response = await POST(request())
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({ gate: 'grant_pin_required' })
    expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses durable terminal failure evidence before provider work', async () => {
    guardRow.terminal_failure = true
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'terminal_account' })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a recorded durable evaluation expiry', async () => {
    guardRow.evaluation_expired = true
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'evaluation_expired' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses pass or activation provenance instead of reviving a retired eval', async () => {
    guardRow.non_trading_lifecycle = true
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'lifecycle_state_conflict' })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
  })

  it('hard-vetoes a durable inactivity closure before provider work', async () => {
    guardRow.inactivity_closed = true
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'inactivity_closed' })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('requires the exact vendor-id-bound exposure attestation', async () => {
    const response = await POST(request({
      exposureAttestation: 'I VERIFIED NO OPEN POSITIONS',
    }))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'exposure_attestation_required',
      expectedAttestation: EXPOSURE_ATTESTATION,
    })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.claimSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
  })

  it('refuses a stored WealthCharts user id that is not deterministic for the owner', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      externalUserId: 'pf-someone-else',
    })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_not_supported' })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('accepts an old coherent frame when the fresh verified cursor proves no later event', async () => {
    riskRow!.observed_at = iso(-30 * 24 * 60 * 60_000)
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
  })

  it('refuses when no fresh complete stream cursor is available', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue(null)
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a disjoint checkpoint and live continuity interval', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: LEDGER_END,
      verifiedAt: iso(-1_000),
      retainedFirstCursor: '1786000000500-0',
      continuousSinceCursor: '1786000000500-0',
    })
    mocks.getWealthchartsAccountEvidenceCheckpoint.mockResolvedValue({
      verifiedFromCursor: LEDGER_START,
      verifiedThroughCursor: '1786000000000-0',
      stampedAt: iso(-60_000),
    })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('rejects a verified provider cursor more than five minutes in the future', async () => {
    const futureCursor = `${Date.now() + 5 * 60_000 + 1_000}-0`
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: futureCursor,
      verifiedAt: iso(-1_000),
      retainedFirstCursor: LEDGER_START,
      continuousSinceCursor: LEDGER_START,
    })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('does not require a new trade-driven frame after an historical disable', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,

      updatedAt: new Date(1_786_000_000_750).toISOString(),
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
  })

  it('accepts a coherent frame after disable when it remains the verified stream tail', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      updatedAt: new Date(1_785_999_999_500).toISOString(),
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
  })

  it('refuses when the verified stream prefix does not cover the local disable boundary', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      updatedAt: new Date(1_786_000_001_500).toISOString(),
    })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a stale verified prefix even if its cursor otherwise covers disable', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor.mockResolvedValue({
      cursor: LEDGER_END,
      verifiedAt: iso(-15 * 60_000 - 1),
      retainedFirstCursor: LEDGER_START,
      continuousSinceCursor: LEDGER_START,
    })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('rejects synthetic/non-provider rows instead of composing missing fields from history', async () => {
    riskRow!.provider_payload_present = false
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it.each([
    ['balance', null],
    ['equity', null],
    ['liquidation_threshold', null],
  ] as const)('requires %s on that exact event', async (field, value) => {
    riskRow = { ...riskRow!, [field]: value }
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('rejects an entry-only UUID ledger even when the risk frame looks flat', async () => {

    ledgerFills = [wcMovement()]
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'open_positions' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses an incomplete UUID lifecycle scan even with zero reported opens', async () => {
    ledgerFills = [wcMovement({ providerTradeId: null })]
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses unresolved quarantine evidence before enabling the vendor', async () => {
    integrityRow.quarantine_gap_count = 1
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a fill read at the explicit global truncation boundary', async () => {
    ledgerFills = Array.from({ length: 100_000 }, () => wcMovement())
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('allows ambiguous null-balance terminal lifecycle history only under the exact attestation', async () => {
    riskHistoryRow.ambiguous_terminal_artifact_count = 1
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
    expect(mocks.claimSupportAccountActionAttestationStrict).toHaveBeenCalledWith(
      expect.objectContaining({ attestationText: EXPOSURE_ATTESTATION }),
    )
  })

  it('does not let the attestation override a non-artifact terminal lifecycle event', async () => {
    riskHistoryRow.hard_terminal_event_count = 1
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'terminal_account' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.claimSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
  })

  it('hard-blocks any coherent historical balance/equity breach frame', async () => {
    riskHistoryRow.breached_frame_count = 1
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'terminal_account' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('fails closed when any historical balance frame lacks same-row risk fields', async () => {
    riskHistoryRow.unassessable_balance_frame_count = 1
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a provider snapshot after the selected coherent frame', async () => {
    riskHistoryRow.post_frame_snapshot_count = 1
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a fully closed round trip after the selected floor frame', async () => {
    ledgerFills = [
      wcMovement({ redisMessageId: '1786000000001-0', fillTime: iso(-45_000) }),
      wcMovement({
        redisMessageId: '1786000000002-0',
        fillId: 'fill-2',
        movementType: 'ExitLong',
        fillTime: iso(-30_000),
      }),
    ]
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('orders post-frame fills by the Redis sequence within the same millisecond', async () => {
    riskRow!.redis_message_id = '1786000000000-1'
    ledgerFills = [
      wcMovement({ redisMessageId: '1786000000000-0', fillTime: iso(-45_000) }),
      wcMovement({
        redisMessageId: '1786000000000-2',
        fillId: 'fill-2',
        movementType: 'ExitLong',
        fillTime: iso(-30_000),
      }),
    ]
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('does not treat a clean frame as authority to override a durable blowup latch', async () => {
    mocks.wealthchartsBlowupLatched.mockResolvedValue(true)
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'drawdown_latched' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('uses the lower same-event equity for the liquidation buffer', async () => {
    riskRow!.equity = '49049.99'
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'drawdown_buffer' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('refuses a live balance that disagrees with the coherent floor frame', async () => {
    mocks.getWcAccount.mockResolvedValue(wcRead('disabled', 50_099))
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_unusable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })
})

describe('support WealthCharts reactivation success and agreement state', () => {
  it('recovers a prior crash-after-PUT intent instead of rejecting vendor-enabled state', async () => {
    pendingIntentRows = [{
      id: 'saa-prior-crash',
      actor_user_id: ACTOR.id,
      actor_email: ACTOR.email,
      target_user_id: ACCOUNT.userId,
      target_account_id: ACCOUNT.id,
      external_account_id: ACCOUNT.externalAccountId,
      external_user_id: ACCOUNT.externalUserId,
      evidence_cursor: LEDGER_END,
      attestation_text: EXPOSURE_ATTESTATION,
      outcome: 'wc_reactivation_enable_intent:v1:evaluation:active:5010000:5010000:4900000',
      created_at: iso(-10_000),
    }]
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled'))

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      status: 'active',
      bufferUsd: 1_100,
    })
    expect(mocks.claimSupportAccountActionAttestationStrict).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    const cas = mocks.sqlQuery.mock.calls.find(([text]: [string]) =>
      text.includes('UPDATE accounts'))
    expect(cas?.[1]?.[8]).toBe('saa-prior-crash')
  })

  it('never sends the enable PUT unless its exact durable intent was recorded', async () => {
    intentMarkRows = []

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ gate: 'attestation_unavailable' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.completeSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      id: 'saa-reactivate-1',
      state: 'failed',
      outcome: 'durable_vendor_enable_intent_persist_failed',
    })
  })

  it('accepts a complete cursor-bounded UUID lifecycle that returns to flat', async () => {
    riskRow!.redis_message_id = '1786000000002-0'
    ledgerFills = [
      wcMovement({ redisMessageId: '1786000000000-0', fillTime: iso(-45_000) }),
      wcMovement({
        redisMessageId: '1786000000001-0',
        fillId: 'fill-2',
        movementType: 'ExitLong',
        fillTime: iso(-30_000),
      }),
    ]
    const response = await POST(request())
    expect(response.status).toBe(200)
    const fillRead = mocks.sqlQuery.mock.calls.find(([text]: [string]) =>
      text.includes('SELECT f.external_account_id'))
    expect(fillRead?.[1]).toEqual([
      ACCOUNT.externalAccountId,
      '1785999999000',
      '0',
      '1786000001000',
      '0',
      100_000,
    ])
  })

  it('enables the admitted account, atomically consumes authority, and reconciles seat/billing', async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      accountId: ACCOUNT.id,
      provider: 'wealthcharts',
      status: 'active',
      bufferUsd: 1_100,
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'enabled' },
    )
    expect(mocks.reactivateWealthchartsSeatIfActive).toHaveBeenCalledWith(ACCOUNT.userId)
    expect(mocks.clearWealthchartsBlowupLatch).not.toHaveBeenCalled()
    expect(mocks.markWealthchartsEnableReconciled).not.toHaveBeenCalled()
    expect(mocks.refreshUserBillingState).toHaveBeenCalledWith(ACCOUNT.userId)
    expect(mocks.claimSupportAccountActionAttestationStrict).toHaveBeenCalledWith({
      action: 'support.wc_account_reactivate',
      actorUserId: ACTOR.id,
      actorEmail: ACTOR.email,
      targetUserId: ACCOUNT.userId,
      targetAccountId: ACCOUNT.id,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
      evidenceCursor: LEDGER_END,
      attestationText: EXPOSURE_ATTESTATION,
      reason: 'Wrongly disabled; verified against provider evidence.',
    })
    const intentWrite = mocks.sqlQuery.mock.calls.find(([text]: [string]) =>
      text.includes('SET outcome = $10'))
    expect(intentWrite?.[1]?.[9]).toBe(
      'wc_reactivation_enable_intent:v1:evaluation:active:5010000:5010000:4900000',
    )
  })

  it('surfaces an ambiguous post-commit seat assertion as a reconciliation warning', async () => {
    mocks.reactivateWealthchartsSeatIfActive.mockResolvedValue(false)

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      status: 'active',
      warnings: [
        expect.stringContaining('seat could not be confirmed enabled'),
      ],
    })
    expect(mocks.reactivateWealthchartsSeatIfActive).toHaveBeenCalledWith(
      ACCOUNT.userId,
    )
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        result: 'failure',
        failureReason: 'post_commit_shared_seat_enable_unconfirmed',
      }),
    )
  })

  it('restores an ordinary unsigned evaluation directly to active', async () => {
    guardRow.agreement_covered = false
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ status: 'active' })
    const update = mocks.sqlQuery.mock.calls.find(([text]: [string]) =>
      text.includes('UPDATE accounts'))
    expect(update?.[1]?.[4]).toBe('evaluation')
    expect(update?.[1]?.[5]).toBe('active')
  })

  it('restores an unsigned post-cutoff funded account to the agreement gate', async () => {
    guardRow.agreement_covered = false
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      accountType: 'funded',
      fundedEvalAccountId: 'eval-wc-1',
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ status: 'awaiting_agreement' })
  })

  it('keeps a funded account active when its own or source-eval agreement covers it', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      accountType: 'funded',
      fundedEvalAccountId: 'eval-wc-1',
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ status: 'active' })
  })

  it('does not newly gate a legacy account without an agreement', async () => {
    guardRow.agreement_covered = false
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...ACCOUNT,
      accountType: 'funded',
      splitBasisAt: '2026-06-01T12:00:00.000Z',
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ status: 'active' })
  })

  it('accepts an advanced global prefix when the exact target-account delta is empty', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor
      .mockResolvedValueOnce({
        cursor: LEDGER_END,
        verifiedAt: iso(-1_000),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })
      .mockResolvedValueOnce({
        cursor: '1786000001001-0',
        verifiedAt: iso(-500),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })
      .mockResolvedValueOnce({
        cursor: '1786000001001-0',
        verifiedAt: iso(-250),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'enabled' },
    )
    expect(mocks.getWcAccount).toHaveBeenCalledTimes(3)
  })

  it('denies an advanced prefix that moves again during target-account revalidation', async () => {
    mocks.getFreshVerifiedWealthchartsStreamCursor
      .mockResolvedValueOnce({
        cursor: LEDGER_END,
        verifiedAt: iso(-1_000),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })
      .mockResolvedValueOnce({
        cursor: '1786000001001-0',
        verifiedAt: iso(-500),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })
      .mockResolvedValueOnce({
        cursor: '1786000001002-0',
        verifiedAt: iso(-250),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_changed' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('denies an advanced prefix when the target-account delta contains evidence', async () => {
    evidenceDeltaRow.snapshot_count = 1
    mocks.getFreshVerifiedWealthchartsStreamCursor
      .mockResolvedValueOnce({
        cursor: LEDGER_END,
        verifiedAt: iso(-1_000),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })
      .mockResolvedValueOnce({
        cursor: '1786000001001-0',
        verifiedAt: iso(-500),
        retainedFirstCursor: LEDGER_START,
        continuousSinceCursor: LEDGER_START,
      })

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_changed' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('rechecks exact disabled vendor identity and balance immediately before enable', async () => {
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled', 50_100))
      .mockResolvedValueOnce(wcRead('disabled', 50_099))

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_evidence_changed' })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })
})

describe('support WealthCharts ambiguous vendor enable containment', () => {
  it('does no provider work when another request owns the per-account lease', async () => {
    mocks.clientQuery.mockResolvedValueOnce({ rows: [{ acquired: false }] })

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'reactivation_in_progress' })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('returns a contained 502 after an ambiguous enable exception is read back disabled', async () => {
    mocks.modifyWcAccount
      .mockRejectedValueOnce(new Error('connection reset after send'))
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const response = await POST(request())

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_enable_failed' })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccount).not.toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
    expect(mocks.getWcAccount).toHaveBeenCalledTimes(3)
  })

  it('returns a contained 502 after an enable non-success is read back disabled', async () => {
    mocks.modifyWcAccount
      .mockResolvedValueOnce({ success: false, status: 500, message: 'unknown outcome' })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const response = await POST(request())

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ gate: 'provider_enable_failed' })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
  })

  it('adopts an exact ambiguous enable instead of disabling a possible concurrent winner', async () => {
    mocks.modifyWcAccount
      .mockResolvedValueOnce({ success: false, status: 500, message: 'unknown outcome' })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccount).not.toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it('converges on an active concurrent winner after an ambiguous enable response', async () => {
    mocks.modifyWcAccount.mockResolvedValueOnce({
      success: false,
      status: 400,
      message: 'already enabled',
    })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
    stateRows = [matchingState('active')]

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true, status: 'active' })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
    expect(mocks.sqlQuery.mock.calls.some(([text]: [string]) =>
      text.includes('UPDATE accounts'))).toBe(false)
  })

  it('refuses active convergence unless a post-local-read GET confirms exact enabled balance', async () => {
    mocks.modifyWcAccount.mockResolvedValueOnce({
      success: false,
      status: 400,
      message: 'already enabled',
    })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled', 50_099))
    stateRows = [matchingState('active')]

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
  })

  it('does not disable after ambiguous enable when the local identity drifted', async () => {
    mocks.modifyWcAccount.mockRejectedValueOnce(new Error('timeout after send'))
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
    stateRows = [{ ...matchingState('disabled'), external_account_id: 'WC-OTHER' }]

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })
})

describe('support WealthCharts post-enable CAS races', () => {
  it('converges on a concurrent active winner without disabling the vendor', async () => {
    casRows = []
    stateRows = [matchingState('active')]
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true, status: 'active' })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccount).not.toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it('converges when the CAS committed but its database response threw', async () => {
    casError = new Error('connection lost after commit')
    stateRows = [matchingState('awaiting_agreement')]
    attestationStateRows = [{ state: 'applied' }]
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      status: 'awaiting_agreement',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
  })

  it('refuses post-CAS convergence when fresh vendor confirmation is not exact', async () => {
    casRows = []
    stateRows = [matchingState('active')]
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled', 50_099))

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
  })

  it('contains the vendor enable when a case-freeze/refund guard makes the exact CAS lose', async () => {
    casRows = []
    stateRows = [matchingState('disabled')]
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'reactivation_conflict_contained' })
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it('does not blindly disable the admitted vendor id after identity drift', async () => {
    casRows = []
    stateRows = [{ ...matchingState('disabled'), external_account_id: 'WC-OTHER' }]

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalledWith(
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
  })

  it.each(['failed', 'breached', 'upgraded', 'waiting_slot'])(
    'contains a post-enable terminal guard loss for exact matching local %s',
    async (status) => {
      casRows = []
      stateRows = [matchingState(status)]
      mocks.getWcAccount
        .mockResolvedValueOnce(wcRead('disabled'))
        .mockResolvedValueOnce(wcRead('disabled'))
        .mockResolvedValueOnce(wcRead('disabled'))

      const response = await POST(request())

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({ gate: 'reactivation_conflict_contained' })
      expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
        ACCOUNT.externalAccountId,
        { accountStatus: 'disabled' },
      )
    },
  )

  it('does not blindly compensate when the exact local reread fails', async () => {
    casRows = []
    stateError = new Error('database unavailable')

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
  })

  it('requires an exact disabled GET after CAS-loss compensation', async () => {
    casRows = []
    stateRows = [matchingState('disabled')]
    mocks.modifyWcAccount
      .mockResolvedValueOnce({ success: true, status: 200 })
      .mockResolvedValueOnce({ success: false, status: 400, message: 'unknown' })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
      .mockResolvedValueOnce(wcRead('enabled'))

    const response = await POST(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'manual_reconciliation_required',
    })
  })
})

describe('support WealthCharts reactivation SQL helpers', () => {
  it('reads one latest complete provider risk frame at the verified cursor', async () => {
    const frame = await getSupportWealthchartsReactivationRiskFrame(
      ACCOUNT.externalAccountId,
      LEDGER_END,
    )
    expect(frame).toMatchObject({
      redisMessageId: riskRow!.redis_message_id,
      balance: 50_100,
      equity: 50_100,
      liquidationThreshold: 49_000,
      providerPayloadPresent: true,
    })
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain("THEN (s.raw_payload->>'current')::numeric")
    expect(query).toContain("THEN (s.raw_payload->>'available')::numeric")
    expect(query).toContain('s.raw_payload IS NOT NULL')
    expect(query).toContain("raw_payload->>'cmd'")
    expect(query).toContain("IN ('balance', 'balances')")
    expect(query).toContain("s.raw_payload->>'current' ~")
    expect(query).toContain("s.raw_payload->>'available' ~")
    expect(query).toContain("s.raw_payload->'prop'->>'daily_calculated_threshold'")
    expect(query).toContain('<= ROW($2::numeric, $3::numeric)')
    expect(query).toContain("ORDER BY split_part(s.redis_message_id, '-', 1)::numeric DESC")
    expect(query).toContain('LIMIT 1')
    expect(query).not.toContain('WITH latest')
    expect(query).not.toContain('latest_bal')
    expect(query).not.toContain('open_position_count')
    expect(query).not.toContain("raw_payload->>'invested'")
    expect(params).toEqual([ACCOUNT.externalAccountId, '1786000001000', '0'])
  })

  it('holds and releases a session lease around account work', async () => {
    const work = vi.fn().mockResolvedValue('done')
    await expect(withSupportWealthchartsReactivationLease(ACCOUNT.externalAccountId, work))
      .resolves.toEqual({ acquired: true, value: 'done' })
    expect(work).toHaveBeenCalledTimes(1)
    expect(String(mocks.clientQuery.mock.calls[0][0])).toContain('pg_try_advisory_lock')
    expect(String(mocks.clientQuery.mock.calls[1][0])).toContain('pg_advisory_unlock')
    expect(mocks.clientQuery.mock.calls[0][1]).toEqual([
      `wealthcharts-account-mutation:v1:${ACCOUNT.externalAccountId}`,
    ])
    expect(mocks.clientEnd).toHaveBeenCalledTimes(1)
  })

  it('encodes exact risk evidence in a closed durable pre-PUT intent', () => {
    const token = supportWealthchartsReactivationIntentToken({
      accountType: 'funded',
      reactivationStatus: 'awaiting_agreement',
      balance: 50_100,
      equity: 50_075.25,
      liquidationFloor: 49_000,
    })
    expect(token).toBe(
      'wc_reactivation_enable_intent:v1:funded:awaiting_agreement:5010000:5007525:4900000',
    )
    expect(parseSupportWealthchartsReactivationIntentToken(token)).toEqual({
      accountType: 'funded',
      reactivationStatus: 'awaiting_agreement',
      balanceCents: 5_010_000,
      equityCents: 5_007_525,
      liquidationFloorCents: 4_900_000,
    })
    expect(parseSupportWealthchartsReactivationIntentToken('free form')).toBeNull()
  })

  it('marks vendor intent only on the exact claimed authority and excludes another pending intent', async () => {
    const intentToken = supportWealthchartsReactivationIntentToken({
      accountType: 'evaluation',
      reactivationStatus: 'active',
      balance: 50_100,
      equity: 50_100,
      liquidationFloor: 49_000,
    })
    await expect(markSupportWealthchartsReactivationVendorIntentExact({
      id: 'saa-reactivate-1',
      actorUserId: ACTOR.id,
      actorEmail: ACTOR.email,
      userId: ACCOUNT.userId,
      accountId: ACCOUNT.id,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
      evidenceCursor: LEDGER_END,
      attestationText: EXPOSURE_ATTESTATION,
      intentToken,
    })).resolves.toBe(true)
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('SET outcome = $10')
    expect(query).toContain("att.state = 'claimed'")
    expect(query).toContain('att.outcome IS NULL')
    expect(query).toContain('other.target_account_id = att.target_account_id')
    expect(query).toContain('wc_reactivation_enable_intent:v1:')
    expect(params).toEqual([
      'saa-reactivate-1',
      ACTOR.id,
      ACTOR.email,
      ACCOUNT.userId,
      ACCOUNT.id,
      ACCOUNT.externalAccountId,
      ACCOUNT.externalUserId,
      LEDGER_END,
      EXPOSURE_ATTESTATION,
      intentToken,
    ])
  })

  it('lists only exact claimed durable intents for automatic recovery', async () => {
    pendingIntentRows = [{
      id: 'saa-recover-1',
      actor_user_id: ACTOR.id,
      actor_email: ACTOR.email,
      target_user_id: ACCOUNT.userId,
      target_account_id: ACCOUNT.id,
      external_account_id: ACCOUNT.externalAccountId,
      external_user_id: ACCOUNT.externalUserId,
      evidence_cursor: LEDGER_END,
      attestation_text: EXPOSURE_ATTESTATION,
      outcome: 'wc_reactivation_enable_intent:v1:evaluation:active:5010000:5010000:4900000',
      created_at: iso(-5_000),
    }]
    const [forAccount, queue] = await Promise.all([
      getSupportWealthchartsPendingReactivationIntentForAccount(ACCOUNT.id),
      listSupportWealthchartsPendingReactivationIntents(25),
    ])
    expect(forAccount).toMatchObject({
      id: 'saa-recover-1',
      accountId: ACCOUNT.id,
      intent: { accountType: 'evaluation', reactivationStatus: 'active' },
    })
    expect(queue).toHaveLength(1)
    for (const [query] of mocks.sqlQuery.mock.calls) {
      expect(query).toContain("action = 'support.wc_account_reactivate'")
      expect(query).toContain("state = 'claimed'")
      expect(query).toContain('wc_reactivation_enable_intent:v1:')
    }
    const queueQuery = mocks.sqlQuery.mock.calls.find(([, params]: [string, unknown[]]) =>
      params?.[0] === 25)?.[0]
    expect(queueQuery).toContain('recovery_attempted_at ASC NULLS FIRST')
    expect(queueQuery).toContain('FOR UPDATE SKIP LOCKED')
    expect(queueQuery).toContain('SET recovery_attempted_at = NOW()')
    expect(queueQuery).not.toContain('MOD(')
  })

  it('bounds terminal history and post-frame snapshot vetoes by numeric cursors', async () => {
    const history = await getSupportWealthchartsReactivationRiskHistory({
      externalAccountId: ACCOUNT.externalAccountId,
      startExclusiveCursor: LEDGER_START,
      frameCursor: riskRow!.redis_message_id,
      endInclusiveCursor: LEDGER_END,
    })
    expect(history).toEqual({
      ambiguousTerminalArtifactCount: 0,
      hardTerminalEventCount: 0,
      breachedFrameCount: 0,
      unassessableBalanceFrameCount: 0,
      postFrameSnapshotCount: 0,
    })
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('AS ambiguous_terminal_artifact_count')
    expect(query).toContain('AS hard_terminal_event_count')
    expect(query).toContain('s.balance IS NULL')
    expect(query).toContain('AS post_frame_snapshot_count')
    expect(query).toContain("'blownup'")
    expect(query).toContain('> ROW($4::numeric, $5::numeric)')
    expect(query).toContain('> ROW($2::numeric, $3::numeric)')
    expect(query).toContain('<= ROW($6::numeric, $7::numeric)')
    expect(query).toContain('s.raw_payload IS NOT NULL')
    expect(params).toEqual([
      ACCOUNT.externalAccountId,
      '1785999999000',
      '0',
      '1786000000000',
      '0',
      '1786000001000',
      '0',
    ])
  })

  it('reads the fill ledger by Redis cursor only and preserves the hard truncation limit', async () => {
    ledgerFills = [wcMovement()]
    await expect(getSupportWealthchartsReactivationLedgerFills({
      externalAccountId: ACCOUNT.externalAccountId,
      startExclusiveCursor: LEDGER_START,
      endInclusiveCursor: LEDGER_END,
    })).resolves.toHaveLength(1)
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('FROM wc_fills f')
    expect(query).toContain('f.redis_message_id')
    expect(query).toContain('> ROW($2::numeric, $3::numeric)')
    expect(query).toContain('<= ROW($4::numeric, $5::numeric)')
    expect(query).not.toContain('f.fill_time >=')
    expect(params).toEqual([
      ACCOUNT.externalAccountId,
      '1785999999000',
      '0',
      '1786000001000',
      '0',
      100_000,
    ])
  })

  it('vetoes cursorless, pre-added, post-prefix, and quarantine evidence in one strict read', async () => {
    const integrity = await getSupportWealthchartsReactivationEvidenceIntegrity({
      externalAccountId: ACCOUNT.externalAccountId,
      startCursor: LEDGER_START,
      endCursor: LEDGER_END,
      accountAddedObservedAt: iso(-60_000),
    })
    expect(integrity).toEqual({
      invalidSnapshotCount: 0,
      preAddedSnapshotCount: 0,
      postPrefixSnapshotCount: 0,
      invalidFillCount: 0,
      preAddedFillCount: 0,
      postPrefixFillCount: 0,
      quarantineGapCount: 0,
    })
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('AS invalid_snapshot_count')
    expect(query).toContain('AS pre_added_snapshot_count')
    expect(query).toContain('AS post_prefix_snapshot_count')
    expect(query).toContain('AS invalid_fill_count')
    expect(query).toContain('AS quarantine_gap_count')
    expect(query).toContain("q.resolution = 'dismissed'")
    expect(params.slice(0, 5)).toEqual([
      ACCOUNT.externalAccountId,
      '1785999999000',
      '0',
      '1786000001000',
      '0',
    ])
  })

  it('reads only exact target-account evidence in an advanced global-prefix delta', async () => {
    const delta = await getSupportWealthchartsReactivationEvidenceDelta({
      externalAccountId: ACCOUNT.externalAccountId,
      startExclusiveCursor: LEDGER_END,
      endInclusiveCursor: '1786000002000-0',
    })
    expect(delta).toEqual({ snapshotCount: 0, fillCount: 0, quarantineGapCount: 0 })
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('AS snapshot_count')
    expect(query).toContain('AS fill_count')
    expect(query).toContain('AS quarantine_gap_count')
    expect(query).toContain('s.external_account_id = $1')
    expect(query).toContain('f.external_account_id = $1')
    expect(query).toContain('q.external_account_id IS NULL')
    expect(query).toContain("s.redis_message_id !~ '^[0-9]+-[0-9]+$'")
    expect(query).toContain("f.redis_message_id !~ '^[0-9]+-[0-9]+$'")
    expect(params).toEqual([
      ACCOUNT.externalAccountId,
      '1786000001000',
      '0',
      '1786000002000',
      '0',
    ])
  })

  it('rejects an empty or reversed advanced-prefix delta window', async () => {
    await expect(getSupportWealthchartsReactivationEvidenceDelta({
      externalAccountId: ACCOUNT.externalAccountId,
      startExclusiveCursor: '1786000002000-0',
      endInclusiveCursor: LEDGER_END,
    })).rejects.toThrow('complete reactivation delta bounds are required')
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('reads refund, expiry, terminal, payout, and agreement guards strictly', async () => {
    guardRow = {
      refunded: true,
      evaluation_expired: true,
      terminal_failure: true,
      payout_in_flight: true,
      non_trading_lifecycle: true,
      inactivity_closed: true,
      agreement_covered: true,
    }
    const guards = await getSupportWealthchartsReactivationGuards({
      accountId: ACCOUNT.id,
      userId: ACCOUNT.userId,
    })
    expect(guards).toEqual({
      refunded: true,
      evaluationExpired: true,
      terminalFailure: true,
      payoutInFlight: true,
      nonTradingLifecycle: true,
      inactivityClosed: true,
      agreementCovered: true,
    })
  })

  it('repeats every mutable durable guard in the exact winning CAS', async () => {
    await reactivateSupportWealthchartsAccountExact({
      accountId: ACCOUNT.id,
      userId: ACCOUNT.userId,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
      accountType: 'evaluation',
      reactivationStatus: 'active',
      actorUserId: ACTOR.id,
      actorEmail: ACTOR.email,
      attestationId: 'saa-reactivate-1',
      evidenceCursor: LEDGER_END,
      attestationText: EXPOSURE_ATTESTATION,
      intentToken: supportWealthchartsReactivationIntentToken({
        accountType: 'evaluation',
        reactivationStatus: 'active',
        balance: 50_100,
        equity: 50_100,
        liquidationFloor: 49_000,
      }),
    })
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain('refunded_at IS NULL')
    expect(query).not.toContain("created_at < NOW() - INTERVAL '25 days'")
    expect(query).toContain("'eval_expired', 'eval_failed', 'funded_breached'")
    expect(query).toContain('FROM payout_requests payout_guard')
    expect(query).toContain('owner_guard.case_frozen_at IS NULL')
    expect(query).toContain('owner_guard.purchase_blocked')
    expect(query).toContain('owner_guard.awareness_flag')
    expect(query).toContain('FROM instasettle_orders standing_guard')
    expect(query).toContain("= 'chargeback'")
    expect(query).toContain("= 'refunded'")
    expect(query).toContain('standing_guard.fraud_signal_cleared_at IS NULL')
    expect(query).toContain("pass_guard.event_type IN ('eval_passed', 'awaiting_activation')")
    expect(query).toContain('FROM activation_invoices activation_guard')
    expect(query).toContain('FROM accounts funded_child_guard')
    expect(query).toContain('FROM provisioning_queue activation_task_guard')
    expect(query).toContain('account_type = $5')
    expect(query).toContain("COALESCE(provisioning_status, 'completed') = 'completed'")
    expect(query).toContain("external_user_id = LEFT('pf-' || user_id, 64)")
    expect(query).not.toContain('inactivity_closed_at IS NOT NULL')
    expect(query).toContain('AND inactivity_closed_at IS NULL')
    expect(query).not.toContain('inactivity_closed_at = NULL')
    expect(query).toContain("status = 'disabled'")
    expect(query).toContain('WITH authority AS MATERIALIZED')
    expect(query).toContain("att.action = 'support.wc_account_reactivate'")
    expect(query).toContain('att.attestation_text = $11')
    expect(query).toContain('att.outcome = $12')
    expect(query).toContain("SET state = 'applied'")
    expect(query).toContain('FROM activated')
    expect(query).toContain("$5::text = 'evaluation'")
    expect(query).toContain('FROM account_agreements agreement_guard')
    expect(params).toEqual([
      ACCOUNT.id,
      ACCOUNT.userId,
      ACCOUNT.externalAccountId,
      ACCOUNT.externalUserId,
      'evaluation',
      'active',
      ACTOR.id,
      ACTOR.email,
      'saa-reactivate-1',
      LEDGER_END,
      EXPOSURE_ATTESTATION,
      'wc_reactivation_enable_intent:v1:evaluation:active:5010000:5010000:4900000',
    ])
  })

  it('classifies an exact concurrent winner without losing its status', async () => {
    stateRows = [matchingState('awaiting_agreement')]
    const state = await readSupportWealthchartsReactivationStateExact({
      accountId: ACCOUNT.id,
      userId: ACCOUNT.userId,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
    })
    expect(state).toEqual({ kind: 'matching', status: 'awaiting_agreement' })
  })

  it('reads attestation state only through the exact bound authority identity', async () => {
    const state = await readSupportWealthchartsReactivationAttestationStateExact({
      id: 'saa-reactivate-1',
      actorUserId: ACTOR.id,
      actorEmail: ACTOR.email,
      userId: ACCOUNT.userId,
      accountId: ACCOUNT.id,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
      evidenceCursor: LEDGER_END,
      attestationText: EXPOSURE_ATTESTATION,
    })
    expect(state).toBe('claimed')
    const [query, params] = mocks.sqlQuery.mock.calls[0]
    expect(query).toContain("action = 'support.wc_account_reactivate'")
    expect(query).toContain('actor_user_id = $2')
    expect(query).toContain('external_account_id = $6')
    expect(query).toContain('attestation_text = $9')
    expect(params).toEqual([
      'saa-reactivate-1',
      ACTOR.id,
      ACTOR.email,
      ACCOUNT.userId,
      ACCOUNT.id,
      ACCOUNT.externalAccountId,
      ACCOUNT.externalUserId,
      LEDGER_END,
      EXPOSURE_ATTESTATION,
    ])
  })
})
