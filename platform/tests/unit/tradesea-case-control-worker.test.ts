import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { generateKeyPairSync } from 'node:crypto'

const mocks = vi.hoisted(() => ({
  ensureSchemaStrict: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  bindPreDispatch: vi.fn(),
  claimPostAck: vi.fn(),
  claimNext: vi.fn(),
  finalizeRelease: vi.fn(),
  getHold: vi.fn(),
  listActive: vi.fn(),
  listFinalizations: vi.fn(),
  listPostAck: vi.fn(),
  markSubmitted: vi.fn(),
  quarantine: vi.fn(),
  recordTransport: vi.fn(),
  retry: vi.fn(),
  settlePostAck: vi.fn(),
  lookupEvidence: vi.fn(),
  bindingIdentity: vi.fn(),
  isProbeConfigured: vi.fn(),
  requestProbe: vi.fn(),
  assertVendorWrite: vi.fn(),
  canFinalizeCaseRelease: vi.fn(),
  shipAdminOp: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
}))
vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  bindCaseVendorHoldControlProbe: mocks.bindPreDispatch,
  claimAndBindCaseVendorHoldPostAckProbe: mocks.claimPostAck,
  claimNextCaseVendorHoldOperation: mocks.claimNext,
  finalizeCaseVendorRelease: mocks.finalizeRelease,
  getCaseVendorHoldById: mocks.getHold,
  listActiveCaseVendorHoldPreDispatchClaims: mocks.listActive,
  listCaseVendorReleaseFinalizationCandidates: mocks.listFinalizations,
  listCaseVendorHoldPostAckCandidates: mocks.listPostAck,
  markCaseVendorHoldBatchSubmitted: mocks.markSubmitted,
  quarantineExpiredCaseVendorHoldBatchReservations: mocks.quarantine,
  recordCaseVendorHoldTransportOutcome: mocks.recordTransport,
  retryCaseVendorHoldOperation: mocks.retry,
  settleCaseVendorHoldPostAckObservation: mocks.settlePostAck,
}))
vi.mock('@/lib/tradesea-control-evidence', () => ({
  TRADESEA_CONTROL_EVIDENCE_PURPOSE: 'case_hold_pre_dispatch',
  TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE: 'case_hold_post_ack',
  getVerifiedTradeseaControlObservationForProbe: mocks.lookupEvidence,
  tradeseaControlBindingIdentityFromEnvironment: mocks.bindingIdentity,
}))
vi.mock('@/lib/tradesea-control-probe-client', () => ({
  buildTradeseaControlProbeRequest: (input: any) => ({
    contract: 'tradesea_control_probe_request_v1',
    requestId: 'tscpr_test',
    ...input,
  }),
  isTradeseaControlProbeClientConfigured: mocks.isProbeConfigured,
  requestTradeseaControlProbe: mocks.requestProbe,
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: mocks.assertVendorWrite,
  canFinalizeTradeseaCaseRelease: mocks.canFinalizeCaseRelease,
}))
vi.mock('@/lib/rithmic/admin-ops', () => ({
  shipAdminOp: mocks.shipAdminOp,
}))
vi.mock('@/lib/rithmic/composer', () => ({
  setLiqOnly: (ibId: string, accountId: string, enabled: boolean) => ({
    op: 'set_liq_only',
    fields: [ibId, accountId, enabled ? 'Enabled' : 'Disabled'],
  }),
}))

import { runTradeseaCaseControlWorker } from '@/lib/tradesea-case-control-worker'

const ENV_KEYS = [
  'RITHMIC_CASE_CONTROL_WORKER_ID',
  'RITHMIC_CASE_CONTROL_WORKER_CLAIM_TOKEN',
  'RITHMIC_CONTROL_INGEST_BEARER_SECRET',
  'RITHMIC_CONTROL_EVIDENCE_KEY_ID',
  'RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY',
] as const
const env = process.env as Record<string, string | undefined>
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, env[key]]))
let publicKeyPem: string

function operation(overrides: Record<string, unknown> = {}) {
  const now = Date.now()
  return {
    id: 'cvho_test',
    holdId: '17',
    logicalKey: 'tradesea|account|red00000123|1|apply_hold',
    attemptNumber: 1,
    direction: 'apply_hold',
    operationGeneration: 7,
    operationUnfreezeToken: null,
    expectedHoldVersion: 4,
    status: 'dispatch_claimed',
    workerId: 'tradesea-case-control-v1',
    workerClaimToken: 'w'.repeat(32),
    workerLeaseExpiresAt: new Date(now + 120_000).toISOString(),
    controlProbeNonce: 'n'.repeat(43),
    controlTargetAttestationSha256: 'a'.repeat(64),
    controlMutationTargetAttestationSha256: 'b'.repeat(64),
    controlEnvironmentId: 'rithmic-test',
    controlSourceEndpointId: 'confirmed-source',
    controlIbId: 'Demo-IB',
    controlProbeBoundAt: new Date(now - 1_000).toISOString(),
    rithmicBatchId: null,
    rithmicOutgoingFileId: null,
    filename: null,
    expectedSftpPath: null,
    preDispatchControlObservationId: null,
    preDispatchObservedState: null,
    preDispatchObservedAt: null,
    preDispatchEvidence: null,
    transportAcknowledgedAt: null,
    transportAckEvidence: null,
    postAckProbeNonce: null,
    postAckProbeBoundAt: null,
    postAckControlObservationId: null,
    observedState: null,
    ownershipState: null,
    evidence: null,
    lastError: null,
    createdAt: new Date(now - 2_000).toISOString(),
    updatedAt: new Date(now - 1_000).toISOString(),
    ...overrides,
  }
}

function hold() {
  const now = new Date().toISOString()
  return {
    id: '17',
    vendor: 'tradesea',
    resourceKind: 'account',
    vendorResourceId: 'red00000123',
    localAccountId: 'account-1',
    caseUserId: 'user-1',
    desiredState: 'held',
    desiredGeneration: 7,
    desiredUnfreezeToken: null,
    version: 4,
    observedState: 'unknown',
    ownershipState: 'unknown',
    automationState: 'ready',
    lastError: null,
    createdAt: now,
    updatedAt: now,
  }
}

function account() {
  return {
    id: 'account-1',
    userId: 'user-1',
    provider: 'tradesea',
    volumetricaAccountId: 'tradesea:red00000123',
    externalAccountId: 'red00000123',
  }
}

function observation(purpose = 'case_hold_pre_dispatch') {
  const now = new Date().toISOString()
  return {
    id: '91',
    purpose,
    sourceObservedAt: now,
    receivedAt: now,
    envelopeSha256: 'e'.repeat(64),
  }
}

beforeAll(() => {
  const keys = generateKeyPairSync('ed25519')
  publicKeyPem = String(keys.publicKey.export({
    type: 'spki',
    format: 'pem',
  }))
})

beforeEach(() => {
  vi.clearAllMocks()
  env.RITHMIC_CASE_CONTROL_WORKER_ID = 'tradesea-case-control-v1'
  env.RITHMIC_CASE_CONTROL_WORKER_CLAIM_TOKEN = 'w'.repeat(32)
  env.RITHMIC_CONTROL_INGEST_BEARER_SECRET = 'i'.repeat(32)
  env.RITHMIC_CONTROL_EVIDENCE_KEY_ID = 'fly-key-1'
  env.RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY = publicKeyPem

  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.quarantine.mockResolvedValue(0)
  mocks.isProbeConfigured.mockReturnValue(true)
  mocks.bindingIdentity.mockReturnValue({
    environmentId: 'rithmic-test',
    sourceEndpointId: 'confirmed-source',
    ibId: 'Demo-IB',
    mutationTargetAttestationSha256: 'b'.repeat(64),
  })
  mocks.assertVendorWrite.mockReturnValue(undefined)
  mocks.canFinalizeCaseRelease.mockReturnValue(false)
  mocks.listActive.mockResolvedValue([])
  mocks.listFinalizations.mockResolvedValue([])
  mocks.claimNext.mockResolvedValue(null)
  mocks.listPostAck.mockResolvedValue([])
  mocks.getHold.mockResolvedValue(hold())
  mocks.getAccountByIdStrict.mockResolvedValue(account())
  mocks.finalizeRelease.mockResolvedValue(false)
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] == null) delete env[key]
    else env[key] = originalEnv[key]
  }
})

describe('TradeSea case-control worker', () => {
  it('does not claim work until the direct control probe is configured', async () => {
    mocks.isProbeConfigured.mockReturnValue(false)

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(result.ready).toBe(false)
    expect(result.errors).toEqual([
      expect.objectContaining({ phase: 'configuration' }),
    ])
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.quarantine).not.toHaveBeenCalled()
    expect(mocks.claimNext).not.toHaveBeenCalled()
    expect(mocks.listPostAck).not.toHaveBeenCalled()
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
  })

  it('ships one exact set_liq_only row only after signed evidence exists', async () => {
    const claimed = operation()
    mocks.claimNext
      .mockResolvedValueOnce(claimed)
      .mockResolvedValueOnce(null)
    mocks.lookupEvidence
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(observation())
    mocks.requestProbe.mockResolvedValue({
      requested: true,
      requestId: 'tscpr_test',
      observationId: '91',
      envelopeSha256: 'e'.repeat(64),
    })
    mocks.shipAdminOp.mockResolvedValue({
      ok: true,
      outcome: 'submitted',
      batchId: 'rab_1',
      filename: 'batch.csv',
    })
    mocks.markSubmitted.mockResolvedValue({
      ...claimed,
      status: 'submitted',
      rithmicBatchId: 'rab_1',
    })

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(mocks.requestProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'case_hold_pre_dispatch',
        boundOperationId: 'cvho_test',
        externalAccountId: 'red00000123',
      }),
    )
    expect(mocks.shipAdminOp).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseCapability: 'case_control_write',
        opType: 'set_liq_only',
        ops: [{
          op: 'set_liq_only',
          fields: ['Demo-IB', 'red00000123', 'Enabled'],
        }],
        caseControlReservation: expect.objectContaining({
          operationId: 'cvho_test',
          controlObservationId: '91',
          direction: 'apply_hold',
        }),
      }),
    )
    expect(mocks.markSubmitted).toHaveBeenCalledWith({
      operationId: 'cvho_test',
      batchId: 'rab_1',
    })
    expect(result.preDispatch).toMatchObject({
      claimed: 1,
      evidenceRequested: 1,
      submitted: 1,
    })
  })

  it('never opens SFTP when no signed observation is discoverable', async () => {
    mocks.claimNext
      .mockResolvedValueOnce(operation())
      .mockResolvedValueOnce(null)
    mocks.lookupEvidence.mockResolvedValue(null)
    mocks.requestProbe.mockResolvedValue({
      requested: true,
      requestId: 'tscpr_test',
      observationId: null,
      envelopeSha256: null,
    })

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(result.preDispatch.awaitingEvidence).toBe(1)
    expect(mocks.shipAdminOp).not.toHaveBeenCalled()
    expect(mocks.markSubmitted).not.toHaveBeenCalled()
  })

  it('recovers signed evidence when the probe HTTP response is lost', async () => {
    const claimed = operation()
    mocks.claimNext
      .mockResolvedValueOnce(claimed)
      .mockResolvedValueOnce(null)
    mocks.lookupEvidence
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(observation())
    mocks.requestProbe.mockRejectedValue(new Error('response timed out'))
    mocks.shipAdminOp.mockResolvedValue({
      ok: true,
      outcome: 'submitted',
      batchId: 'rab_1',
      filename: 'batch.csv',
    })
    mocks.markSubmitted.mockResolvedValue({
      ...claimed,
      status: 'submitted',
      rithmicBatchId: 'rab_1',
    })

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(mocks.shipAdminOp).toHaveBeenCalledTimes(1)
    expect(result.preDispatch).toMatchObject({
      evidenceRequested: 1,
      submitted: 1,
    })
    expect(result.errors).toEqual([])
  })

  it('retries only a typed pre-rename not-dispatched outcome', async () => {
    const claimed = operation()
    const proof = {
      contract: 'rithmic_sftp_not_dispatched_v1',
      outgoingFileId: 'raf_1',
      batchId: 'rab_1',
      filename: 'batch.csv',
      expectedSftpPath: 'RithmicTest/coperations/batch.csv',
      phase: 'upload',
      renameAttempted: false,
    }
    mocks.claimNext
      .mockResolvedValueOnce(claimed)
      .mockResolvedValueOnce(null)
    mocks.lookupEvidence.mockResolvedValue(observation())
    mocks.shipAdminOp.mockResolvedValue({
      ok: false,
      outcome: 'not_dispatched',
      batchId: 'rab_1',
      filename: 'batch.csv',
      transportProof: proof,
      error: 'upload failed before rename',
    })
    mocks.recordTransport.mockResolvedValue({
      ...claimed,
      status: 'not_dispatched',
      rithmicBatchId: 'rab_1',
    })
    mocks.retry.mockResolvedValue(operation({
      id: 'cvho_retry',
      status: 'reserved',
      attemptNumber: 2,
    }))

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(mocks.recordTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'not_dispatched',
        transportProof: proof,
      }),
    )
    expect(mocks.retry).toHaveBeenCalledTimes(1)
    expect(result.preDispatch).toMatchObject({
      notDispatched: 1,
      retriesReserved: 1,
    })
  })

  it('settles post-ACK state without clearing the app-side case freeze', async () => {
    const candidate = operation({
      status: 'transport_acknowledged',
      rithmicBatchId: 'rab_1',
      rithmicOutgoingFileId: 'raf_1',
      filename: 'batch.csv',
      expectedSftpPath: 'RithmicTest/coperations/batch.csv',
      transportAcknowledgedAt: new Date().toISOString(),
      postAckProbeNonce: 'p'.repeat(43),
      postAckProbeBoundAt: new Date(Date.now() - 1_000).toISOString(),
    })
    mocks.listPostAck.mockResolvedValue([candidate])
    mocks.lookupEvidence.mockResolvedValue(
      observation('case_hold_post_ack'),
    )
    mocks.settlePostAck.mockResolvedValue({
      disposition: 'recorded',
      operation: { ...candidate, status: 'acknowledged' },
    })

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(mocks.claimPostAck).not.toHaveBeenCalled()
    expect(mocks.settlePostAck).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'cvho_test',
        batchId: 'rab_1',
        controlObservationId: '91',
      }),
    )
    expect(result.postAck.settled).toBe(1)
    expect(mocks.finalizeRelease).not.toHaveBeenCalled()
  })

  it('finalizes an exact release only after its signed post-ACK settlement', async () => {
    mocks.canFinalizeCaseRelease.mockReturnValue(true)
    const candidate = operation({
      direction: 'release_hold',
      operationGeneration: 8,
      operationUnfreezeToken: 'release-token-8',
      status: 'transport_acknowledged',
      rithmicBatchId: 'rab_release_8',
      rithmicOutgoingFileId: 'raf_release_8',
      filename: 'release-8.csv',
      expectedSftpPath: 'RithmicTest/coperations/release-8.csv',
      transportAcknowledgedAt: new Date().toISOString(),
      postAckProbeNonce: 'q'.repeat(43),
      postAckProbeBoundAt: new Date(Date.now() - 1_000).toISOString(),
    })
    mocks.listPostAck.mockResolvedValue([candidate])
    mocks.lookupEvidence.mockResolvedValue(
      observation('case_hold_post_ack'),
    )
    mocks.settlePostAck.mockResolvedValue({
      disposition: 'recorded',
      operation: { ...candidate, status: 'acknowledged' },
    })
    mocks.finalizeRelease.mockResolvedValue(true)

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(mocks.finalizeRelease).toHaveBeenCalledWith({
      userId: 'user-1',
      generation: 8,
      unfreezeToken: 'release-token-8',
    })
    expect(result.postAck).toMatchObject({
      settled: 1,
      finalizedReleases: 1,
    })
  })

  it('settles signed release evidence but keeps the app freeze when the finalization permit is closed', async () => {
    const candidate = operation({
      direction: 'release_hold',
      operationGeneration: 9,
      operationUnfreezeToken: 'release-token-9',
      status: 'transport_acknowledged',
      rithmicBatchId: 'rab_release_9',
      rithmicOutgoingFileId: 'raf_release_9',
      filename: 'release-9.csv',
      expectedSftpPath: 'RithmicTest/coperations/release-9.csv',
      transportAcknowledgedAt: new Date().toISOString(),
      postAckProbeNonce: 'z'.repeat(43),
      postAckProbeBoundAt: new Date(Date.now() - 1_000).toISOString(),
    })
    mocks.listPostAck.mockResolvedValue([candidate])
    mocks.lookupEvidence.mockResolvedValue(
      observation('case_hold_post_ack'),
    )
    mocks.settlePostAck.mockResolvedValue({
      disposition: 'recorded',
      operation: { ...candidate, status: 'acknowledged' },
    })
    mocks.listFinalizations.mockResolvedValue([{
      userId: 'user-1',
      generation: 9,
      unfreezeToken: 'release-token-9',
    }])

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(result.postAck).toMatchObject({
      settled: 1,
      finalizedReleases: 0,
    })
    expect(mocks.finalizeRelease).not.toHaveBeenCalled()
    expect(mocks.listFinalizations).not.toHaveBeenCalled()
  })

  it('stops the finalizer sweep when its permit expires before mutation', async () => {
    mocks.canFinalizeCaseRelease
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
    mocks.listFinalizations.mockResolvedValue([{
      userId: 'user-1',
      generation: 10,
      unfreezeToken: 'release-token-10',
    }])

    const result = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })

    expect(result.postAck.finalizedReleases).toBe(0)
    expect(mocks.listFinalizations).toHaveBeenCalledTimes(1)
    expect(mocks.finalizeRelease).not.toHaveBeenCalled()
  })

  it('retries a settled release finalizer on a later tick without a post-ACK candidate', async () => {
    mocks.canFinalizeCaseRelease.mockReturnValue(true)
    const release = {
      userId: 'user-1',
      generation: 8,
      unfreezeToken: 'release-token-8',
    }
    mocks.listPostAck.mockResolvedValue([])
    mocks.listFinalizations.mockResolvedValue([release])
    mocks.finalizeRelease
      .mockRejectedValueOnce(new Error('transient database failure'))
      .mockResolvedValueOnce(true)

    const first = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })
    expect(first.postAck).toMatchObject({
      candidates: 0,
      finalizedReleases: 0,
    })
    expect(first.errors).toEqual([
      expect.objectContaining({
        phase: 'post_ack',
        message: expect.stringContaining('transient database failure'),
      }),
    ])

    const second = await runTradeseaCaseControlWorker({
      probePollDelaysMs: [],
    })
    expect(second.postAck).toMatchObject({
      candidates: 0,
      finalizedReleases: 1,
    })
    expect(mocks.finalizeRelease).toHaveBeenLastCalledWith(release)
  })
})
