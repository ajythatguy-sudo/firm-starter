import { describe, it, expect } from 'vitest'
import {
  FORBIDDEN_SUPPORT_RESPONSE_KEYS,
  findForbiddenKeys,
  toSupportPayoutDto,
  toSupportFraudRingDto,
  toSupportChargebackDto,
  toSupportUserDto,
  toSupportAccountDto,
  toSupportEvalReportDto,
  toSupportEvalMetaDto,
} from '@/lib/support-dto'

const REQUIRED_FORBIDDEN = [
  'routing_number', 'routingNumber',
  'account_number', 'accountNumber',
  'payment_details', 'paymentDetails',
  'mercuryRecipientId', 'mercuryTransactionId', 'mercuryRequestId',
  'wiseTransferId',
  'fingerprint', 'bankFingerprint',
  'payoutAddress',
]

describe('support DTO safety — the forbidden-key tripwire', () => {
  it('covers every key named in the brief', () => {
    for (const key of REQUIRED_FORBIDDEN) {
      expect(FORBIDDEN_SUPPORT_RESPONSE_KEYS, key).toContain(key)
    }
  })

  it('finds forbidden keys at any depth, in arrays, and through case/underscore variants', () => {
    expect(findForbiddenKeys({ ok: true })).toEqual([])

    expect(findForbiddenKeys({ a: { b: { routingNumber: '021000021' } } }))
      .toEqual(['$.a.b.routingNumber'])

    expect(findForbiddenKeys({ rows: [{ ok: 1 }, { payment_details: '{}' }] }))
      .toEqual(['$.rows[1].payment_details'])

    for (const spelling of ['ROUTING_NUMBER', 'routing-number', 'RoutingNumber', 'routingnumber']) {
      expect(findForbiddenKeys({ [spelling]: 'x' }), spelling).toHaveLength(1)
    }
  })

  it('does not hang on a self-referencing payload', () => {
    const cyclic: any = { safe: 1 }
    cyclic.self = cyclic
    expect(findForbiddenKeys(cyclic)).toEqual([])
  })
})

const RAW_PAYOUT = {
  id: 'payout_abc12345678',
  userId: 'user_1',
  userName: 'Dana Reyes',
  userEmail: 'dana@example.com',
  accountId: 'acc_1',
  volHeader: 'RF-1234',
  accountProvider: 'volumetrica',
  accountType: 'funded',
  accountSize: 50000,
  amount: '1500.00',
  status: 'pending_review',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-02T00:00:00.000Z',
  reviewedAt: null,
  paidAt: null,
  tradingDays: 12,
  winningDays: 5,
  aiEvalStatus: 'complete',
  aiEvalDecision: 'REVIEW',
  aiEvalReasonCode: 'shared_destination',
  aiEvalReasoning: 'Two accounts cashing out to one destination.',
  aiEvalMessage: 'We are reviewing your request.',
  aiEvalFlags: [{ severity: 'moderate', type: 'doubling_down', detail: 'x2' }],
  aiEvalEvaluatedAt: '2026-07-02T00:00:00.000Z',
  reviewReason: 'fraud',
  kycStatus: 'approved',
  purchaseBlocked: false,

  paymentDetails: '{"type":"ach","routingNumber":"021000021","accountNumber":"123456789012"}',
  mercuryRecipientId: 'mrec_1',
  mercuryTransactionId: 'mtxn_1',
  mercuryRequestId: 'mreq_1',
  mercuryExecutionAttemptId: 'mea_1',
  wiseRecipientId: 'wrec_1',
  wiseQuoteId: 'wq_1',
  wiseTransferId: 'wt_1',
  wiseExecutionAttemptId: 'wea_1',
  userAddress: '1 Main St',
  userCity: 'Chicago',
  userState: 'IL',
  userPostalCode: '60601',
  userPhone: '+1 555 0100',
  tosAckSignature: 'Dana Reyes',
  tosAckIp: '203.0.113.9',
  adminNotes: 'internal',
}

const RAW_OVERLAP = {
  severity: 'severe',
  sharedBank: [{ userId: 'user_2', email: 'other@example.com' }],
  sharedName: [{ userId: 'user_3', email: 'third@example.com' }],
  sharedAddress: [],
}

describe('support DTO safety — payouts', () => {
  const dto = toSupportPayoutDto(RAW_PAYOUT, RAW_OVERLAP)

  it('emits no forbidden key', () => {
    expect(findForbiddenKeys(dto)).toEqual([])
  })

  it('carries no payment destination or rail identifier value anywhere', () => {
    const serialized = JSON.stringify(dto)
    for (const secret of [
      '021000021', '123456789012', 'mrec_1', 'mtxn_1', 'mreq_1',
      'wt_1', 'wrec_1', 'wq_1', '1 Main St', '60601', '+1 555 0100',
    ]) {
      expect(serialized, secret).not.toContain(secret)
    }
  })

  it('never leaks the identities of other traders sharing a destination', () => {
    const serialized = JSON.stringify(dto)
    expect(serialized).not.toContain('other@example.com')
    expect(serialized).not.toContain('third@example.com')
    expect(serialized).not.toContain('user_2')

    expect(dto.sharedPayoutDestination).toBe(true)
    expect(dto.sharedBankCount).toBe(1)
    expect(dto.sharedNameCount).toBe(1)
    expect(dto.sharedDestinationSeverity).toBe('severe')
  })

  it('keeps everything support is allowed to see', () => {
    expect(dto.payoutId).toBe('payout_abc12345678')

    expect(dto.displayId).toBe('RFP-12345678')
    expect(dto.traderName).toBe('Dana Reyes')
    expect(dto.traderEmail).toBe('dana@example.com')
    expect(dto.vendorAccountId).toBe('RF-1234')
    expect(dto.requestedAmount).toBe(1500)
    expect(dto.status).toBe('pending_review')
    expect(dto.tradingDays).toBe(12)
    expect(dto.winningDays).toBe(5)
    expect(dto.complianceDecision).toBe('REVIEW')
    expect(dto.complianceReasoning).toContain('one destination')
    expect(dto.reviewReason).toBe('fraud')
    expect(dto.complianceFlags).toEqual([{ severity: 'moderate', type: 'doubling_down', detail: 'x2' }])
  })

  it('reports no shared destination when there is no overlap row', () => {
    const plain = toSupportPayoutDto(RAW_PAYOUT, null)
    expect(plain.sharedPayoutDestination).toBe(false)
    expect(plain.sharedBankCount).toBe(0)
    expect(plain.sharedDestinationSeverity).toBeNull()
  })
})

describe('support DTO safety — fraud rings', () => {

  const RAW_RING = {
    ringType: 'bank',
    fingerprint: 'a1b2c3d4e5f60718',
    maskedDest: '021000021|••••9012',
    memberCount: 2,
    paidUsd: 4200,
    pendingUsd: 1500,
    topStatus: 'paid',
    members: [
      { userId: 'u1', email: 'a@example.com', name: 'A', paidUsd: 4200, pendingUsd: 0, rejectedUsd: 0, statuses: ['paid'] },
      { userId: 'u2', email: 'b@example.com', name: 'B', paidUsd: 0, pendingUsd: 1500, rejectedUsd: 0, statuses: ['pending'] },
    ],
  }

  const dto = toSupportFraudRingDto({
    ringId: 'payout-0',
    ringType: 'payout_destination',
    members: RAW_RING.members.map(m => ({
      userId: m.userId,
      email: m.email,
      name: m.name,
      chargebackLinked: m.email === 'b@example.com',
    })),
    reviewStatus: 'needs_review',
  })

  it('emits no forbidden key', () => {
    expect(findForbiddenKeys(dto)).toEqual([])
  })

  it('drops the fingerprint, the masked destination, and every dollar figure', () => {
    const serialized = JSON.stringify(dto)
    expect(serialized).not.toContain('a1b2c3d4e5f60718')
    expect(serialized).not.toContain('021000021')
    expect(serialized).not.toContain('9012')
    expect(serialized).not.toContain('4200')
    expect(serialized).not.toContain('1500')

    expect(serialized).not.toMatch(/usd/i)
  })

  it('keeps who is connected, why, how many, and the review status', () => {
    expect(dto.reason).toBe('Shared payout destination')
    expect(dto.connectedUserCount).toBe(2)
    expect(dto.members.map(m => m.email)).toEqual(['a@example.com', 'b@example.com'])
    expect(dto.chargebackConnectionCount).toBe(1)
    expect(dto.reviewStatus).toBe('needs_review')
  })

  it('labels card and KYC rings in plain English', () => {
    expect(toSupportFraudRingDto({ ringId: 'c0', ringType: 'card', members: [] }).reason)
      .toBe('Shared card')
    expect(toSupportFraudRingDto({ ringId: 'k0', ringType: 'kyc_document', members: [] }).reason)
      .toBe('Duplicate KYC document')
  })
})

describe('support DTO safety — chargebacks', () => {
  const RAW_CASE = {
    familyId: 'FAM123',
    caseNumber: 'CB-9001',
    caseStatus: 'Retrieval',
    caseType: 'First Chargeback',
    reasonCode: '4853',
    reasonDesc: 'Cardholder dispute',
    transactionDate: '2026-06-01',
    chargebackDate: '2026-06-20',
    responseDueDate: '2026-07-05',
    matchedEmail: 'dana@example.com',
    matchedOrderId: 'order_1',
    matchedBlocked: true,

    originalAmountCents: -19900,
    amountCents: -19900,
    cardholderMasked: '542418XXXXXX1778',
    acquirerRef: '24445001',
    authCode: '004411',
    stages: [{ caseStatus: 'Retrieval', amountCents: -19900 }],
  }

  const dto = toSupportChargebackDto(RAW_CASE)

  it('emits no forbidden key', () => {
    expect(findForbiddenKeys(dto)).toEqual([])
  })

  it('drops the masked PAN, acquirer reference, auth code and stage history', () => {
    const serialized = JSON.stringify(dto)
    expect(serialized).not.toContain('542418XXXXXX1778')
    expect(serialized).not.toContain('24445001')
    expect(serialized).not.toContain('004411')
    expect(dto).not.toHaveProperty('stages')
    expect(dto).not.toHaveProperty('matchedOrderId')
  })

  it('keeps the case-level fields support needs, with a positive amount', () => {
    expect(dto.familyId).toBe('FAM123')
    expect(dto.caseNumber).toBe('CB-9001')
    expect(dto.caseStatus).toBe('Retrieval')
    expect(dto.reasonDesc).toBe('Cardholder dispute')
    expect(dto.transactionDate).toBe('2026-06-01')
    expect(dto.responseDueDate).toBe('2026-07-05')
    expect(dto.matchedEmail).toBe('dana@example.com')

    expect(dto.caseAmountUsd).toBe(199)
  })
})

describe('support DTO safety — users and accounts', () => {
  const RAW_USER = {
    id: 'user_1',
    email: 'dana@example.com',
    name: 'Dana',
    surname: 'Reyes',
    createdAt: '2026-01-01T00:00:00.000Z',
    emailVerified: true,
    kycStatus: 'approved',
    kycProvider: 'idenfy',
    kycSubmittedAt: '2026-02-01T00:00:00.000Z',
    kycApprovedAt: '2026-02-02T00:00:00.000Z',
    volumetricaUserId: 'vol_1',
    rithmicUserId: 'PFMDana',
    purchaseBlocked: false,
    caseFrozenAt: null,

    passwordHash: '$2b$12$abcdefghijklmnop',
    volumetricaPassword: 'vol-secret',
    rithmicPassword: 'rithmic-secret',
    kycDocumentType: 'passport',
    kycDocumentUrl: 'https://idenfy.example/doc.jpg',
    kycSelfieUrl: 'https://idenfy.example/selfie.jpg',
    dateOfBirth: '1990-04-01',
    address: '1 Main St',
    city: 'Chicago',
    state: 'IL',
    postalCode: '60601',
    phone: '+1 555 0100',
    affiliatePayoutEmail: 'payme@example.com',
    l2AuthnetCustomerProfileId: 'cust_1',
    l2AuthnetPaymentProfileId: 'pay_1',
  }

  it('projects a user with no credential, document or home-address field', () => {
    const dto = toSupportUserDto(RAW_USER)
    expect(findForbiddenKeys(dto)).toEqual([])

    const serialized = JSON.stringify(dto)
    for (const secret of [
      '$2b$12$abcdefghijklmnop', 'vol-secret', 'rithmic-secret',
      'idenfy.example', '1990-04-01', '1 Main St', '60601',
      '+1 555 0100', 'payme@example.com', 'cust_1', 'pay_1',
    ]) {
      expect(serialized, secret).not.toContain(secret)
    }

    expect(dto.kycStatus).toBe('approved')
    expect(dto.kycApprovedAt).toBe('2026-02-02T00:00:00.000Z')
    expect(dto).not.toHaveProperty('kycDocumentType')
  })

  it('projects an account to provider / type / size / status / diagnostics', () => {
    const dto = toSupportAccountDto({
      id: 'acc_1',
      provider: 'wealthcharts',
      accountType: 'evaluation',
      accountSize: 50000,
      accountStyle: 'street',
      billingStyle: 'activation',
      status: 'active',
      provisioningStatus: 'failed',
      provisioningError: 'vendor 502',
      volumetricaAccountId: 'wealthcharts:ext-1',
      volHeader: 'WC-77',
      createdAt: '2026-05-01T00:00:00.000Z',
    })
    expect(findForbiddenKeys(dto)).toEqual([])
    expect(dto.provider).toBe('wealthcharts')
    expect(dto.accountSize).toBe(50000)
    expect(dto.provisioningStatus).toBe('failed')
    expect(dto.provisioningError).toBe('vendor 502')
  })

  it('defaults a null provisioning_status to completed, matching mapAccountRow', () => {
    expect(toSupportAccountDto({ id: 'a', provisioningStatus: null }).provisioningStatus).toBe('completed')
  })
})

describe('support DTO safety — compliance eval report', () => {

  const RAW_REPORT = {
    decision: 'REVIEW',
    deterministic_verdict: 'REVIEW',
    review_reason: 'data_unverifiable',
    reason_code: 'wc_data_unverifiable',
    _llm_unavailable: false,
    payout_amount: 1500,
    account_id: 'acct_1',
    account_generation: 3,
    account_style: 'street',
    mae_deny_pct: 50,
    checks: {
      min_trading_days: { passed: true, value: 9, required: 8 },
      min_winning_days: { passed: false, value: 5, required: 6 },
      payout_cap: { passed: true, value: 1500, size_cap_usd: 1500 },
      profit_share_limit: { passed: true, requested_gross_usd: 1500, allowed_gross_usd: 2100 },
      drawdown: { passed: true, peak: 52000, lowest_balance: 49500, max_drawdown_observed: 2500, verifiable: false },
      open_positions: { passed: true, count: 0 },
      contracted_holds: { passed: true, overnight_count: 1, weekend_count: 0, applies: false },
      min_profit_per_win: { passed: false, violations: [{ date: '2026-07-01', pnl: 42 }] },
    },
    informational: {
      holds_ban_applies: false,
      overnight_holds: { count: 1, samples: [{ symbol: 'MES', accountNumber: '123456789012' }] },
      weekend_holds: { count: 0, samples: [] },
    },
    conduct_flags: {
      rationale: 'internal',
      positions: [{ routingNumber: '021000021' }],
    },
    fraud_disposition: {
      disposition: 'none',
      adminSummary: 'Payment account holder "Garzali Haruna" mismatch',
    },
    gambling_flags: [
      {
        severity: 'moderate',
        type: 'payment_name_mismatch',
        detail: 'Payment account holder "Garzali Haruna" doesn\'t match trader name.',
      },
      { severity: 'severe', type: 'doubling_down', detail: 'Added to a loser 4 times.' },
    ],
    review_only_model_flags: [
      { severity: 'moderate', type: 'session_pattern', detail: 'sent to 123456789012 maybe' },
    ],
    violations_summary: 'Destination account 123456789012 could not be verified.',
    recommended_message_to_trader: 'We are verifying the account ending 987654321098.',
    provider_data_coverage: { complete: false, missing: ['wc:snapshot_gap', 'wc:fills_truncated'] },
  }
  const dto = toSupportEvalReportDto(RAW_REPORT)

  it('emits no forbidden key even when the raw report is saturated with them', () => {
    expect(findForbiddenKeys(dto)).toEqual([])
  })

  it('drops the conduct/fraud evidence blobs and the raw hold samples entirely', () => {
    const json = JSON.stringify(dto)
    expect(json).not.toContain('021000021')
    expect(json).not.toContain('Garzali Haruna')
    expect(json).not.toContain('samples')
    expect(json).not.toContain('rationale')
  })

  it('scrubs digit runs from prose and cans the destination-derived flag', () => {
    expect(dto.violationsSummary).not.toContain('123456789012')
    expect(dto.recommendedMessageToTrader).not.toContain('987654321098')
    expect(dto.gamblingFlags[0].detail).toContain('does not match the trader name')
    expect(dto.gamblingFlags[1].detail).toBe('Added to a loser 4 times.')
    expect(dto.reviewOnlyModelFlags[0].detail).not.toContain('123456789012')
  })

  it('keeps every reason support needs: verdict, checks, flags, coverage', () => {
    expect(dto.decision).toBe('REVIEW')
    expect(dto.reviewReason).toBe('data_unverifiable')
    expect(dto.reasonCode).toBe('wc_data_unverifiable')
    expect(dto.accountGeneration).toBe(3)
    expect(dto.maeDenyPct).toBe(50)
    expect(dto.checks).toHaveLength(8)
    const byKey = Object.fromEntries(dto.checks.map(c => [c.key, c]))
    expect(byKey.min_winning_days).toMatchObject({ passed: false, verifiable: true, detail: '5 / 6' })
    expect(byKey.drawdown.verifiable).toBe(false)
    expect(byKey.contracted_holds.detail).toContain('1 overnight')
    expect(byKey.min_profit_per_win.detail).toContain('1 non-qualifying')
    expect(dto.overnightHoldCount).toBe(1)
    expect(dto.coverageComplete).toBe(false)
    expect(dto.coverageMissing).toEqual(['wc:snapshot_gap', 'wc:fills_truncated'])
  })

  it('projects meta without leaking anything beyond run facts', () => {
    const meta = toSupportEvalMetaDto({
      model: 'claude-opus-4-8',
      evaluatedAt: '2026-07-29T00:00:00.000Z',
      evaluatedBy: 'cron',
      tradeCount: 42,
      snapshotCapturedAt: '2026-07-28T00:00:00.000Z',
      manualFraudDenialFinalized: false,
      evalGeneration: 7,
    })
    expect(findForbiddenKeys(meta)).toEqual([])
    expect(meta).toEqual({
      model: 'claude-opus-4-8',
      evaluatedAt: '2026-07-29T00:00:00.000Z',
      tradeCount: 42,
      snapshotCapturedAt: '2026-07-28T00:00:00.000Z',
      evalGeneration: 7,
    })
  })
})

describe('support DTO safety — free-text values, not just keys', () => {
  it('replaces the destination-derived flag detail with a canned message', () => {
    const dto = toSupportPayoutDto({
      id: 'payout_1',
      aiEvalFlags: [{
        severity: 'moderate',
        type: 'payment_name_mismatch',
        detail: 'Payment account holder "Garzali Haruna" doesn\'t match trader name "Dana Reyes". Verify identity before paying.',
      }],
    })
    const detail = dto.complianceFlags[0].detail
    expect(detail).not.toContain('Garzali Haruna')
    expect(detail).toContain('does not match the trader name')

    expect(dto.complianceFlags[0].type).toBe('payment_name_mismatch')
    expect(dto.complianceFlags[0].severity).toBe('moderate')
  })

  it('scrubs bank-length digit runs and quoted holder names from any flag detail', () => {
    const dto = toSupportPayoutDto({
      id: 'payout_2',
      aiEvalFlags: [
        { severity: 'severe', type: 'other', detail: 'sent to 123456789012 via routing 021000021' },
        { severity: 'moderate', type: 'other', detail: 'recipient "Someone Else" flagged' },
      ],
    })
    expect(dto.complianceFlags[0].detail).not.toContain('123456789012')
    expect(dto.complianceFlags[0].detail).not.toContain('021000021')
    expect(dto.complianceFlags[1].detail).not.toContain('Someone Else')
  })

  it('scrubs the model prose fields too', () => {
    const dto = toSupportPayoutDto({
      id: 'payout_3',
      aiEvalReasoning: 'Destination account 123456789012 shared with another trader.',
      aiEvalMessage: 'We are verifying the account ending 987654321098.',
    })
    expect(dto.complianceReasoning).not.toContain('123456789012')
    expect(dto.complianceTraderMessage).not.toContain('987654321098')

    expect(dto.complianceReasoning).toContain('shared with another trader')
  })

  it('leaves ordinary compliance detail untouched', () => {
    const dto = toSupportPayoutDto({
      id: 'payout_4',
      aiEvalFlags: [{ severity: 'moderate', type: 'doubling_down', detail: 'Added to a losing position 2 times on 2026-07-01.' }],
    })
    expect(dto.complianceFlags[0].detail).toBe('Added to a losing position 2 times on 2026-07-01.')
  })
})
