import {
  createPublicKey,
  randomBytes,
} from 'node:crypto'
import {
  bindCaseVendorHoldControlProbe,
  claimAndBindCaseVendorHoldPostAckProbe,
  claimNextCaseVendorHoldOperation,
  finalizeCaseVendorRelease,
  getCaseVendorHoldById,
  listActiveCaseVendorHoldPreDispatchClaims,
  listCaseVendorReleaseFinalizationCandidates,
  listCaseVendorHoldPostAckCandidates,
  markCaseVendorHoldBatchSubmitted,
  quarantineExpiredCaseVendorHoldBatchReservations,
  recordCaseVendorHoldTransportOutcome,
  retryCaseVendorHoldOperation,
  settleCaseVendorHoldPostAckObservation,
  type CaseVendorHold,
  type CaseVendorHoldOperation,
} from '@/lib/case-vendor-hold-ledger'
import {
  ensureSchemaStrict,
  getAccountByIdStrict,
  type Account,
} from '@/lib/db'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import {
  getVerifiedTradeseaControlObservationForProbe,
  TRADESEA_CONTROL_EVIDENCE_PURPOSE,
  TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE,
  tradeseaControlBindingIdentityFromEnvironment,
  type TradeseaControlEvidencePurpose,
  type TradeseaControlObservation,
} from '@/lib/tradesea-control-evidence'
import {
  buildTradeseaControlProbeRequest,
  isTradeseaControlProbeClientConfigured,
  requestTradeseaControlProbe,
} from '@/lib/tradesea-control-probe-client'
import {
  assertTradeseaVendorWriteCapability,
  canFinalizeTradeseaCaseRelease,
} from '@/lib/tradesea-release-policy'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { setLiqOnly } from '@/lib/rithmic/composer'

const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10
const CLAIM_LEASE_MS = 2 * 60 * 1000
const BATCH_RESERVATION_QUARANTINE_MS = 10 * 60 * 1000
const DEFAULT_PROBE_POLL_DELAYS_MS = [250, 500, 750, 1000] as const

interface WorkerConfig {
  workerId: string
  claimToken: string
}

export interface TradeseaCaseControlWorkerError {
  phase:
    | 'schema'
    | 'configuration'
    | 'quarantine'
    | 'pre_dispatch'
    | 'post_ack'
  operationId: string | null
  message: string
}

export interface TradeseaCaseControlWorkerResult {
  ready: boolean
  quarantinedBatchReservations: number
  preDispatch: {
    resumed: number
    claimed: number
    evidenceRequested: number
    awaitingEvidence: number
    staleEvidence: number
    submitted: number
    notDispatched: number
    unknownOutcome: number
    retriesReserved: number
    lostAuthority: number
  }
  postAck: {
    candidates: number
    claimed: number
    evidenceRequested: number
    awaitingEvidence: number
    staleEvidence: number
    settled: number
    duplicates: number
    lostAuthority: number
    finalizedReleases: number
  }
  errors: TradeseaCaseControlWorkerError[]
}

export interface RunTradeseaCaseControlWorkerOptions {
  limit?: number

  probePollDelaysMs?: readonly number[]
}

function emptyResult(): TradeseaCaseControlWorkerResult {
  return {
    ready: false,
    quarantinedBatchReservations: 0,
    preDispatch: {
      resumed: 0,
      claimed: 0,
      evidenceRequested: 0,
      awaitingEvidence: 0,
      staleEvidence: 0,
      submitted: 0,
      notDispatched: 0,
      unknownOutcome: 0,
      retriesReserved: 0,
      lostAuthority: 0,
    },
    postAck: {
      candidates: 0,
      claimed: 0,
      evidenceRequested: 0,
      awaitingEvidence: 0,
      staleEvidence: 0,
      settled: 0,
      duplicates: 0,
      lostAuthority: 0,
      finalizedReleases: 0,
    },
    errors: [],
  }
}

function requiredEnvironmentText(
  name: string,
  maxLength: number,
): string {
  const value = process.env[name]?.trim() ?? ''
  if (!value) throw new Error(`${name} is required`)
  if (value.length > maxLength) throw new Error(`${name} is too long`)
  return value
}

function configuration(): WorkerConfig {
  if (!isTradeseaControlProbeClientConfigured()) {
    throw new Error(
      'TradeSea control probe endpoint and request authentication are not configured',
    )
  }

  const workerId = requiredEnvironmentText(
    'RITHMIC_CASE_CONTROL_WORKER_ID',
    200,
  )
  const claimToken = requiredEnvironmentText(
    'RITHMIC_CASE_CONTROL_WORKER_CLAIM_TOKEN',
    200,
  )
  if (Buffer.byteLength(claimToken, 'utf8') < 32) {
    throw new Error(
      'RITHMIC_CASE_CONTROL_WORKER_CLAIM_TOKEN must be at least 32 bytes',
    )
  }

  requiredEnvironmentText('RITHMIC_CONTROL_EVIDENCE_KEY_ID', 100)
  const ingestSecret = requiredEnvironmentText(
    'RITHMIC_CONTROL_INGEST_BEARER_SECRET',
    500,
  )
  if (Buffer.byteLength(ingestSecret, 'utf8') < 32) {
    throw new Error(
      'RITHMIC_CONTROL_INGEST_BEARER_SECRET must be at least 32 bytes',
    )
  }
  const publicKeyPem = requiredEnvironmentText(
    'RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY',
    10_000,
  ).replace(/\\n/g, '\n')
  let keyType: string | undefined
  try {
    keyType = createPublicKey(publicKeyPem).asymmetricKeyType
  } catch {
    throw new Error(
      'RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY must be a valid Ed25519 public key',
    )
  }
  if (keyType !== 'ed25519') {
    throw new Error(
      'RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY must be an Ed25519 public key',
    )
  }

  tradeseaControlBindingIdentityFromEnvironment()
  assertTradeseaVendorWriteCapability('case_control_write')

  return { workerId, claimToken }
}

function boundedLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LIMIT}`)
  }
  return limit
}

function boundedPollDelays(
  values: readonly number[] | undefined,
): readonly number[] {
  const delays = values ?? DEFAULT_PROBE_POLL_DELAYS_MS
  if (
    delays.length > 10
    || delays.some(
      (delay) =>
        !Number.isSafeInteger(delay)
        || delay < 0
        || delay > 5_000,
    )
    || delays.reduce((sum, delay) => sum + delay, 0) > 15_000
  ) {
    throw new Error('probe polling delays exceed the bounded worker budget')
  }
  return delays
}

function errorMessage(error: unknown): string {
  const message =
    error instanceof Error ? error.message : String(error || 'unknown error')
  return message.replace(/\s+/g, ' ').trim().slice(0, 500)
}

function addError(
  result: TradeseaCaseControlWorkerResult,
  phase: TradeseaCaseControlWorkerError['phase'],
  operationId: string | null,
  error: unknown,
): void {
  result.errors.push({
    phase,
    operationId,
    message: errorMessage(error),
  })
}

function nonce(): string {
  return randomBytes(32).toString('base64url')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function operationContext(
  operation: CaseVendorHoldOperation,
): Promise<{ hold: CaseVendorHold; account: Account }> {
  const hold = await getCaseVendorHoldById(operation.holdId)
  if (
    !hold
    || hold.id !== operation.holdId
    || hold.vendor !== 'tradesea'
    || hold.resourceKind !== 'account'
    || !hold.localAccountId
  ) {
    throw new Error('case-control hold target is absent or unsupported')
  }

  const account = await getAccountByIdStrict(hold.localAccountId)
  const providerResolution = account
    ? resolveStoredAccountProvider(account)
    : null
  if (
    !account
    || account.id !== hold.localAccountId
    || account.userId !== hold.caseUserId
    || account.externalAccountId?.trim() !== hold.vendorResourceId.trim()
    || providerResolution?.kind !== 'resolved'
    || providerResolution.provider !== 'tradesea'
  ) {
    throw new Error('case-control account identity no longer matches its hold')
  }
  return { hold, account }
}

function probeBinding(
  operation: CaseVendorHoldOperation,
  purpose: TradeseaControlEvidencePurpose,
): {
  probeNonce: string
  boundAt: string
  expiresAt: string
} {
  const postAck = purpose === TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE
  const probeNonce = postAck
    ? operation.postAckProbeNonce
    : operation.controlProbeNonce
  const boundAt = postAck
    ? operation.postAckProbeBoundAt
    : operation.controlProbeBoundAt
  const expiresAt = operation.workerLeaseExpiresAt
  if (!probeNonce || !boundAt || !expiresAt) {
    throw new Error('case-control probe binding is incomplete')
  }
  const boundMs = Date.parse(boundAt)
  const expiresMs = Date.parse(expiresAt)
  if (
    !Number.isFinite(boundMs)
    || !Number.isFinite(expiresMs)
    || expiresMs <= boundMs
  ) {
    throw new Error('case-control probe binding window is invalid')
  }
  return {
    probeNonce,
    boundAt: new Date(boundMs).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
  }
}

function evidenceIsFreshForLedger(
  observation: TradeseaControlObservation,
  boundAt: string,
  nowMs: number = Date.now(),
): boolean {
  const sourceMs = Date.parse(observation.sourceObservedAt)
  const receivedMs = Date.parse(observation.receivedAt)
  const boundMs = Date.parse(boundAt)
  return Number.isFinite(sourceMs)
    && Number.isFinite(receivedMs)
    && Number.isFinite(boundMs)
    && sourceMs >= boundMs
    && receivedMs >= boundMs
    && sourceMs <= nowMs + 4_000
    && receivedMs <= nowMs + 500

    && nowMs - sourceMs <= 50_000
    && nowMs - receivedMs <= 25_000
}

async function discoverOrRequestEvidence(input: {
  operation: CaseVendorHoldOperation
  hold: CaseVendorHold
  account: Account
  purpose: TradeseaControlEvidencePurpose
  pollDelaysMs: readonly number[]
  onRequested: () => void
}): Promise<{
  observation: TradeseaControlObservation | null
  boundAt: string
}> {
  const binding = probeBinding(input.operation, input.purpose)
  const lookup = () =>
    getVerifiedTradeseaControlObservationForProbe({
      operationId: input.operation.id,
      probeNonce: binding.probeNonce,
      purpose: input.purpose,
    })

  let observation = await lookup()
  if (observation) return { observation, boundAt: binding.boundAt }

  const operation = input.operation
  if (
    !operation.controlTargetAttestationSha256
    || !operation.controlMutationTargetAttestationSha256
    || !operation.controlEnvironmentId
    || !operation.controlSourceEndpointId
    || !operation.controlIbId
  ) {
    throw new Error('case-control target attestation is incomplete')
  }
  if (Date.parse(binding.expiresAt) <= Date.now() + 1_000) {
    return { observation: null, boundAt: binding.boundAt }
  }

  const request = buildTradeseaControlProbeRequest({
    requestedAt: binding.boundAt,
    expiresAt: binding.expiresAt,
    purpose: input.purpose,
    boundOperationId: operation.id,
    probeNonce: binding.probeNonce,
    targetAttestationSha256: operation.controlTargetAttestationSha256,
    mutationTargetAttestationSha256:
      operation.controlMutationTargetAttestationSha256,
    environmentId: operation.controlEnvironmentId,
    sourceEndpointId: operation.controlSourceEndpointId,
    ibId: operation.controlIbId,
    externalAccountId: input.hold.vendorResourceId,
    caseUserId: input.hold.caseUserId,
    localAccountId: input.account.id,
    holdId: input.hold.id,

    holdVersion: operation.expectedHoldVersion,
    operationGeneration: operation.operationGeneration,
  })
  input.onRequested()
  let requestError: unknown = null
  try {
    await requestTradeseaControlProbe(request)
  } catch (error) {

    requestError = error
  }

  observation = await lookup()
  for (const delay of input.pollDelaysMs) {
    if (observation) break
    if (delay > 0) await sleep(delay)
    observation = await lookup()
  }
  if (!observation && requestError) throw requestError
  return { observation, boundAt: binding.boundAt }
}

async function processPreDispatchOperation(input: {
  operation: CaseVendorHoldOperation
  config: WorkerConfig
  pollDelaysMs: readonly number[]
  result: TradeseaCaseControlWorkerResult
}): Promise<void> {
  const { result, config } = input
  let operation = input.operation
  try {
    const context = await operationContext(operation)
    if (!operation.controlProbeNonce) {
      const bound = await bindCaseVendorHoldControlProbe({
        operationId: operation.id,
        workerId: config.workerId,
        claimToken: config.claimToken,
        expectedHoldVersion: operation.expectedHoldVersion,
        probeNonce: nonce(),
      })
      if (!bound) {
        result.preDispatch.lostAuthority++
        return
      }
      operation = bound
    }

    const discovered = await discoverOrRequestEvidence({
      operation,
      ...context,
      purpose: TRADESEA_CONTROL_EVIDENCE_PURPOSE,
      pollDelaysMs: input.pollDelaysMs,
      onRequested: () => {
        result.preDispatch.evidenceRequested++
      },
    })
    if (!discovered.observation) {
      result.preDispatch.awaitingEvidence++
      return
    }
    if (
      !evidenceIsFreshForLedger(
        discovered.observation,
        discovered.boundAt,
      )
    ) {
      result.preDispatch.staleEvidence++
      return
    }

    const shipped = await shipAdminOp({
      releaseCapability: 'case_control_write',
      account: context.account,
      opType: 'set_liq_only',
      ops: [
        setLiqOnly(
          operation.controlIbId!,
          context.hold.vendorResourceId,
          operation.direction === 'apply_hold',
        ),
      ],
      payload: {
        caseControlContract: 'tradesea_case_control_worker_v1',
      },
      caseControlReservation: {
        operationId: operation.id,
        workerId: config.workerId,
        claimToken: config.claimToken,
        expectedHoldVersion: operation.expectedHoldVersion,
        controlObservationId: discovered.observation.id,
        direction: operation.direction,
      },
    })

    if (shipped.outcome === 'submitted') {
      const submitted = await markCaseVendorHoldBatchSubmitted({
        operationId: operation.id,
        batchId: shipped.batchId,
      })
      if (submitted) result.preDispatch.submitted++
      else result.preDispatch.lostAuthority++
      return
    }

    if (shipped.outcome === 'not_dispatched') {
      if (!shipped.transportProof) {
        throw new Error(
          shipped.error
            || 'case-control transport failed without a replay-safe proof',
        )
      }
      const recorded = await recordCaseVendorHoldTransportOutcome({
        operationId: operation.id,
        batchId: shipped.batchId,
        outcome: 'not_dispatched',
        error: shipped.error || 'case-control transport was not dispatched',
        transportProof: shipped.transportProof,
        evidence: {
          contract: 'tradesea_case_control_worker_transport_v1',
        },
      })
      if (!recorded) {
        result.preDispatch.lostAuthority++
        return
      }
      result.preDispatch.notDispatched++
      const retry = await retryCaseVendorHoldOperation({
        operationId: operation.id,
        evidence: {
          contract: 'tradesea_case_control_worker_retry_v1',
          priorOperationId: operation.id,
          priorBatchId: shipped.batchId,
        },
      })
      if (retry) result.preDispatch.retriesReserved++
      return
    }

    const recorded = await recordCaseVendorHoldTransportOutcome({
      operationId: operation.id,
      batchId: shipped.batchId,
      outcome: 'unknown_outcome',
      error:
        shipped.error
        || 'case-control SFTP rename outcome could not be established',
      evidence: {
        contract: 'tradesea_case_control_worker_transport_v1',
      },
    })
    if (recorded) result.preDispatch.unknownOutcome++
    else result.preDispatch.lostAuthority++
  } catch (error) {
    addError(result, 'pre_dispatch', operation.id, error)
  }
}

function hasExactActivePostAckClaim(
  operation: CaseVendorHoldOperation,
  config: WorkerConfig,
): boolean {
  const leaseMs = Date.parse(operation.workerLeaseExpiresAt ?? '')
  return operation.workerId === config.workerId
    && operation.workerClaimToken === config.claimToken
    && Number.isFinite(leaseMs)
    && leaseMs > Date.now()
    && Boolean(operation.postAckProbeNonce)
    && Boolean(operation.postAckProbeBoundAt)
}

async function processPostAckOperation(input: {
  candidate: CaseVendorHoldOperation
  config: WorkerConfig
  pollDelaysMs: readonly number[]
  result: TradeseaCaseControlWorkerResult
}): Promise<void> {
  const { result, config } = input
  let operation = input.candidate
  try {
    const context = await operationContext(operation)
    if (!operation.rithmicBatchId) {
      throw new Error('post-ACK operation has no bound Rithmic batch')
    }

    if (!hasExactActivePostAckClaim(operation, config)) {
      const claimed = await claimAndBindCaseVendorHoldPostAckProbe({
        operationId: operation.id,
        batchId: operation.rithmicBatchId,
        workerId: config.workerId,
        claimToken: config.claimToken,
        leaseMs: CLAIM_LEASE_MS,
        probeNonce: nonce(),
      })
      if (!claimed) {
        result.postAck.lostAuthority++
        return
      }
      operation = claimed
      result.postAck.claimed++
    }

    const discovered = await discoverOrRequestEvidence({
      operation,
      ...context,
      purpose: TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE,
      pollDelaysMs: input.pollDelaysMs,
      onRequested: () => {
        result.postAck.evidenceRequested++
      },
    })
    if (!discovered.observation) {
      result.postAck.awaitingEvidence++
      return
    }
    if (
      !evidenceIsFreshForLedger(
        discovered.observation,
        discovered.boundAt,
      )
    ) {
      result.postAck.staleEvidence++
      return
    }

    const settledBatchId = operation.rithmicBatchId
    if (!settledBatchId) {
      throw new Error('claimed post-ACK operation lost its Rithmic batch')
    }
    const settled = await settleCaseVendorHoldPostAckObservation({
      operationId: operation.id,
      batchId: settledBatchId,
      workerId: config.workerId,
      claimToken: config.claimToken,
      controlObservationId: discovered.observation.id,
      evidence: {
        contract: 'tradesea_case_control_post_ack_worker_v1',
        envelopeSha256: discovered.observation.envelopeSha256,
      },
    })
    if (!settled) {
      result.postAck.lostAuthority++
    } else if (settled.disposition === 'duplicate') {
      result.postAck.duplicates++
    } else if (settled.disposition === 'recorded') {
      result.postAck.settled++
    } else {
      result.postAck.lostAuthority++
    }

    if (
      settled
      && (
        settled.disposition === 'recorded'
        || settled.disposition === 'duplicate'
      )
      && operation.direction === 'release_hold'
      && operation.operationUnfreezeToken
      && canFinalizeTradeseaCaseRelease()
    ) {
      const finalized = await finalizeCaseVendorRelease({
        userId: context.hold.caseUserId,
        generation: operation.operationGeneration,
        unfreezeToken: operation.operationUnfreezeToken,
      })
      if (finalized) result.postAck.finalizedReleases++
    }
  } catch (error) {
    addError(result, 'post_ack', operation.id, error)
  }
}

export async function runTradeseaCaseControlWorker(
  options: RunTradeseaCaseControlWorkerOptions = {},
): Promise<TradeseaCaseControlWorkerResult> {
  const result = emptyResult()
  const limit = boundedLimit(options.limit)
  const pollDelaysMs = boundedPollDelays(options.probePollDelaysMs)

  let config: WorkerConfig
  try {

    config = configuration()
  } catch (error) {
    addError(result, 'configuration', null, error)
    return result
  }

  try {
    await ensureSchemaStrict()
  } catch (error) {
    addError(result, 'schema', null, error)
    return result
  }

  result.ready = true
  try {
    result.quarantinedBatchReservations =
      await quarantineExpiredCaseVendorHoldBatchReservations(
        BATCH_RESERVATION_QUARANTINE_MS,
      )
  } catch (error) {
    addError(result, 'quarantine', null, error)
  }

  const preDispatch: CaseVendorHoldOperation[] = []
  try {
    const resumed = await listActiveCaseVendorHoldPreDispatchClaims({
      workerId: config.workerId,
      claimToken: config.claimToken,
      vendor: 'tradesea',
      limit,
    })
    preDispatch.push(...resumed)
    result.preDispatch.resumed = resumed.length

    while (preDispatch.length < limit) {
      const claimed = await claimNextCaseVendorHoldOperation({
        workerId: config.workerId,
        claimToken: config.claimToken,
        leaseMs: CLAIM_LEASE_MS,
        vendor: 'tradesea',
      })
      if (!claimed) break
      preDispatch.push(claimed)
      result.preDispatch.claimed++
    }
  } catch (error) {
    addError(result, 'pre_dispatch', null, error)
  }

  for (const operation of preDispatch) {
    await processPreDispatchOperation({
      operation,
      config,
      pollDelaysMs,
      result,
    })
  }

  let postAckCandidates: CaseVendorHoldOperation[] = []
  try {
    postAckCandidates = await listCaseVendorHoldPostAckCandidates({
      vendor: 'tradesea',
      workerId: config.workerId,
      claimToken: config.claimToken,
      limit,
    })
    result.postAck.candidates = postAckCandidates.length
  } catch (error) {
    addError(result, 'post_ack', null, error)
  }

  for (const candidate of postAckCandidates) {
    await processPostAckOperation({
      candidate,
      config,
      pollDelaysMs,
      result,
    })
  }

  if (canFinalizeTradeseaCaseRelease()) {

    try {
      const finalizationCandidates =
        await listCaseVendorReleaseFinalizationCandidates(limit)
      for (const candidate of finalizationCandidates) {

        if (!canFinalizeTradeseaCaseRelease()) break
        try {
          if (await finalizeCaseVendorRelease(candidate)) {
            result.postAck.finalizedReleases++
          }
        } catch (error: any) {
          addError(
            result,
            'post_ack',
            null,
            `release finalization retry failed for ${candidate.userId}: ${
              error?.message ?? error
            }`,
          )
        }
      }
    } catch (error: any) {
      addError(
        result,
        'post_ack',
        null,
        `release finalization sweep failed: ${error?.message ?? error}`,
      )
    }
  }

  return result
}
