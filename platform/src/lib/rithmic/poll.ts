import { createHash } from 'node:crypto'
import {
  withSftpSession, requestReport, listDir, getFile, deleteReportMarker,
  isRithmicConfigured, SFTP_FOLDERS,
} from './sftp'
import {
  listOpenRithmicBatches,
  markRithmicBatchCompleted,
  markRithmicBatchFailed,
  markRithmicBatchNeedsReview,
  markRithmicBatchArchiveObserved,
  touchRithmicCaseBatchSurveillance,
  markRithmicOutgoingAck,
  touchRithmicOutgoingPolled,
  claimRithmicBatchForCompletion,
  quarantineRithmicBatchClaim,
  parkRithmicGrantBatchClaim,
  scrubRithmicBatchPendingSecret,
  createAccount,
  getAccountByIdStrict,
  listAccountsByFundedEvalAccountIdStrict,
  getUserById,
  bindTradeseaActivationFinancialLineageStrict,
  activateTradeseaFinanciallyBoundAccountStrict,
  hydrateLegacyTradeseaActivationBatchEvidenceStrict,
  updateUser,
  upsertTradeseaSnapshot,
  type RithmicBatchQueueRow,
} from '@/lib/db'
import { sendTradeseaAccountCreatedEmail } from '@/lib/email'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import { decryptRithmicPassword } from '@/lib/rithmic-password-crypto'
import {
  assertTradeseaVendorWriteCapability,
  type TradeseaReleaseCapability,
} from '@/lib/tradesea-release-policy'
import { isSafeFilename } from '@/lib/rithmic/composer'
import {
  assertTradeseaGrantAccountMatchesBatch,
  blocksTradeseaGrantAccountSideEffects,
  requireTradeseaFundedGrantContract,
  requireTradeseaGrantAcknowledgementIdentity,
} from '@/lib/rithmic/grant-ack'
import {
  isExactTradeseaFundedAccount,
  type TradeseaFundedAccountIdentity,
} from '@/lib/tradesea-grant-identity'
import { summarizeRithmicErrorEvidence } from './evidence-safety'
import {
  applyRithmicNonGrantAcknowledgement,
  applyRithmicReviewProjection,
  applyRithmicWholeFileFailureProjection,
  resolveRithmicAcknowledgementHandler,
} from './acknowledgement'
import {
  getCaseVendorHoldOperationByBatchId,
  observeCaseVendorHoldTransport,
  refreshHeldCaseVendorTargets,
  type CaseVendorHoldOperation,
  type CaseVendorHoldTransportObservationEvidence,
  type CaseVendorHoldTransportObservationOutcome,
} from '@/lib/case-vendor-hold-ledger'
import {
  recoverTradeseaResetPostRename,
} from '@/lib/tradesea-reset-purchase'
import {
  classifyTradeseaActivationEvidence,
  loadTradeseaActivationContract,
  type TradeseaActivationContract,
  type TradeseaActivationEvidence,
} from '@/lib/tradesea-activation-contract'

const MARKER_FILENAME = () => `marker.${Date.now()}.txt`
const MAX_MARKER_AGE_MS = 30 * 60 * 1000
const ARCHIVE_SETTLE_MS = 2 * 60 * 1000
const MAX_CASE_ERROR_FILE_BYTES = 1024 * 1024
const GRANT_RELEASE_CAPABILITIES = new Set<TradeseaReleaseCapability>([
  'new_eval_purchase',
  'activation_purchase',
  'funded_auto_grant',
  'admin_expansive_write',
])

export class TradeseaGrantAuthorityParkedError extends Error {
  readonly name = 'TradeseaGrantAuthorityParkedError'

  constructor(
    message: string,
    public readonly accountId: string,
  ) {
    super(message)
  }
}

type GrantReleaseCapability =
  | 'new_eval_purchase'
  | 'activation_purchase'
  | 'funded_auto_grant'
  | 'admin_expansive_write'

function requirePersistedGrantReleaseCapability(
  batch: RithmicBatchQueueRow,
): GrantReleaseCapability {
  const persisted = batch.payloadJson?.releaseCapability
  if (
    typeof persisted !== 'string'
    || !GRANT_RELEASE_CAPABILITIES.has(persisted as TradeseaReleaseCapability)
  ) {
    throw new Error(
      `grant acknowledgement quarantined: batch ${batch.id} has missing or invalid releaseCapability`,
    )
  }

  return persisted as GrantReleaseCapability
}

export interface PollResult {
  scanned: number
  processed: number
  rejected: number
  stillPending: number
  errors: Array<{ batchId: string; error: string }>
}

type RithmicRemoteEntry =
  Awaited<ReturnType<typeof listDir>>[number]

type CaseBatchPollResult = {
  state: 'processed' | 'rejected' | 'still_pending' | 'monitored'
  error?: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function exactArchiveEntries(
  entries: RithmicRemoteEntry[],
  filename: string,
): RithmicRemoteEntry[] {
  const pattern = new RegExp(
    `^coperations_${escapeRegExp(filename)}_[0-9]{8}_[0-9]{6}$`,
  )
  return entries
    .filter((entry) => entry.type === '-' && pattern.test(entry.name))
    .sort((left, right) => right.name.localeCompare(left.name))
}

function exactRemoteEntry(
  entries: RithmicRemoteEntry[],
  filename: string,
): RithmicRemoteEntry | null {
  return entries.find(
    (entry) => entry.type === '-' && entry.name === filename,
  ) ?? null
}

function remotePath(folder: string, filename: string): string {

  return `${folder}/${filename}`
}

function requiredRemoteMetadata(
  entry: RithmicRemoteEntry,
): { remoteMtimeMs: number; remoteSizeBytes: number } {
  const remoteMtimeMs = Number(entry.modifyTime)
  const remoteSizeBytes = Number(entry.size)
  if (
    !Number.isSafeInteger(remoteMtimeMs)
    || remoteMtimeMs <= 0
  ) {
    throw new Error(
      `case-control transport evidence for ${entry.name} has no valid remote mtime`,
    )
  }
  if (
    !Number.isSafeInteger(remoteSizeBytes)
    || remoteSizeBytes < 0
  ) {
    throw new Error(
      `case-control transport evidence for ${entry.name} has no valid remote size`,
    )
  }
  return { remoteMtimeMs, remoteSizeBytes }
}

function isCaseControlPayload(
  payload: Record<string, unknown>,
): boolean {
  return payload.releaseCapability === 'case_control_write'
    || typeof payload.caseVendorHoldOperationId === 'string'
}

function paidResetIntentId(
  batch: RithmicBatchQueueRow,
  payload: Record<string, any>,
): string | null {
  const projection = payload.acknowledgementProjection
  if (
    batch.opType !== 'paid_reset'
    || payload.releaseCapability !== 'reset_purchase'
    || projection?.kind !== 'tradesea_paid_reset_v1'
    || typeof projection.intentId !== 'string'
    || !projection.intentId
    || projection.accountId !== batch.accountId
  ) {
    return null
  }
  return projection.intentId
}

async function reconcileCaseOwnedBatch(input: {
  client: Parameters<typeof getFile>[0]
  batch: RithmicBatchQueueRow
  operation: CaseVendorHoldOperation
  filename: string
  archiveEntries: RithmicRemoteEntry[]
  errorEntries: RithmicRemoteEntry[]
  unprocessedEntries: RithmicRemoteEntry[]
}): Promise<CaseBatchPollResult> {
  const {
    client,
    batch,
    operation,
    filename,
    archiveEntries,
    errorEntries,
    unprocessedEntries,
  } = input
  const outgoingFileId = operation.rithmicOutgoingFileId
  const contentSha256 = batch.payloadJson?.csvSha256
  const expectedSftpPath = remotePath(SFTP_FOLDERS.COPERATIONS, filename)

  if (!outgoingFileId) {
    throw new Error(
      `case-control operation ${operation.id} has no outgoing-file identity`,
    )
  }
  const exactOutgoingFileId = outgoingFileId
  if (
    typeof contentSha256 !== 'string'
    || !/^[0-9a-f]{64}$/.test(contentSha256)
  ) {
    throw new Error(
      `case-control batch ${batch.id} has no valid immutable CSV SHA-256`,
    )
  }

  const exactErrors = new Map(
    errorEntries
      .filter((entry) => entry.type === '-')
      .map((entry) => [entry.name, entry] as const),
  )

  async function errorSha256(
    errorFilename: string | null,
  ): Promise<string | null> {
    if (errorFilename == null) return null
    const entry = exactErrors.get(errorFilename)
    const expectedBytes = Number(entry?.size)
    if (
      !entry
      || !Number.isSafeInteger(expectedBytes)
      || expectedBytes < 0
      || expectedBytes > MAX_CASE_ERROR_FILE_BYTES
    ) {
      throw new Error(
        `case-control row-error evidence ${errorFilename} has an invalid or oversized remote length`,
      )
    }
    const contents = await getFile(
      client,
      remotePath(SFTP_FOLDERS.ERRORS, errorFilename),
    )
    if (contents.length !== expectedBytes) {
      throw new Error(
        `case-control row-error evidence ${errorFilename} changed while being read`,
      )
    }
    return createHash('sha256').update(contents).digest('hex')
  }

  async function settle(observation: {
    outcome: CaseVendorHoldTransportObservationOutcome
    evidence: CaseVendorHoldTransportObservationEvidence
  }): Promise<CaseBatchPollResult> {
    const observed = await observeCaseVendorHoldTransport({
      operationId: operation.id,
      batchId: batch.id,
      outgoingFileId: exactOutgoingFileId,
      filename,
      expectedSftpPath,
      contentSha256,
      outcome: observation.outcome,
      evidence: observation.evidence,
    })
    if (!observed) {
      throw new Error(
        `case-control transport observation lost operation ${operation.id}`,
      )
    }
    if (observed.disposition === 'conflicting_duplicate') {
      return {
        state: 'rejected',
        error:
          `case-control transport identity or outcome conflicted for operation ${operation.id}`,
      }
    }
    if (
      observed.disposition === 'duplicate'
      && ['completed', 'failed'].includes(batch.status)
    ) {
      return { state: 'monitored' }
    }
    return {
      state: observation.outcome === 'clean_ack'
        ? 'processed'
        : 'rejected',
    }
  }

  const unprocessed = exactRemoteEntry(unprocessedEntries, filename)
  if (unprocessed) {
    const errorFilename = exactErrors.has(`${filename}.err`)
      ? `${filename}.err`
      : null
    const metadata = requiredRemoteMetadata(unprocessed)
    return settle({
      outcome: 'rejected',
      evidence: {
        contract: 'rithmic_case_control_transport_v1',
        source: 'unprocessed_files',
        observedAt: new Date().toISOString(),
        remotePath: remotePath(SFTP_FOLDERS.UNPROCESSED, filename),
        remoteFilename: filename,
        ...metadata,
        archiveFilename: null,
        errorFilename,
        errorContentSha256: await errorSha256(errorFilename),
      },
    })
  }

  const archives = exactArchiveEntries(archiveEntries, filename)
  if (archives.length === 0) {
    return {
      state: ['completed', 'failed'].includes(batch.status)
        ? 'monitored'
        : 'still_pending',
    }
  }

  const archiveWithError = archives.find((entry) =>
    exactErrors.has(`${entry.name}.err`),
  )
  const archived = archiveWithError ?? archives[0]
  const errorFilename = archiveWithError
    ? `${archiveWithError.name}.err`
    : exactErrors.has(`${filename}.err`)
      ? `${filename}.err`
      : null
  const metadata = requiredRemoteMetadata(archived)

  if (errorFilename) {
    return settle({
      outcome: 'needs_review',
      evidence: {
        contract: 'rithmic_case_control_transport_v1',
        source: 'archive_with_errors',
        observedAt: new Date().toISOString(),
        remotePath: remotePath(SFTP_FOLDERS.ARCHIVE, archived.name),
        remoteFilename: archived.name,
        ...metadata,
        archiveFilename: archived.name,
        errorFilename,
        errorContentSha256: await errorSha256(errorFilename),
      },
    })
  }

  const firstObservedAt = batch.archiveObservedAt
    ? Date.parse(batch.archiveObservedAt)
    : Number.NaN
  const sameArchiveArtifact =
    batch.archiveObservedFilename === archived.name
    && batch.archiveObservedMtimeMs === metadata.remoteMtimeMs
    && batch.archiveObservedSizeBytes === metadata.remoteSizeBytes
  const settled =
    sameArchiveArtifact
    &&
    Number.isFinite(firstObservedAt)
    && Date.now() - firstObservedAt >= ARCHIVE_SETTLE_MS
  if (!settled) {
    await markRithmicBatchArchiveObserved(batch.id, {
      filename: archived.name,
      ...metadata,
    })
    return { state: 'still_pending' }
  }

  return settle({
    outcome: 'clean_ack',
    evidence: {
      contract: 'rithmic_case_control_transport_v1',
      source: 'archive',
      observedAt: new Date().toISOString(),
      remotePath: remotePath(SFTP_FOLDERS.ARCHIVE, archived.name),
      remoteFilename: archived.name,
      ...metadata,
      archiveFilename: archived.name,
      errorFilename: null,
      errorContentSha256: null,
    },
  })
}

export async function runRithmicPoll(): Promise<PollResult> {
  const t0 = Date.now()
  console.log('[tradesea-poll] START')

  if (!isRithmicConfigured()) {
    console.error('[tradesea-poll] Rithmic SFTP env vars not set — bailing')
    return { scanned: 0, processed: 0, rejected: 0, stillPending: 0, errors: [{ batchId: '-', error: 'Rithmic SFTP env vars not set' }] }
  }

  try {

    assertTradeseaVendorWriteCapability('background_vendor_read')
  } catch (err: any) {
    const message = `Rithmic target attestation failed: ${err?.message || err}`
    console.error(`[tradesea-poll] ${message}`)
    return {
      scanned: 0,
      processed: 0,
      rejected: 0,
      stillPending: 0,
      errors: [{ batchId: '-', error: message }],
    }
  }

  const openBatches = await listOpenRithmicBatches()
  console.log(`[tradesea-poll] open batches: ${openBatches.length}`)
  if (openBatches.length === 0) {
    console.log(`[tradesea-poll] nothing to do (totalMs=${Date.now() - t0})`)
    return { scanned: 0, processed: 0, rejected: 0, stillPending: 0, errors: [] }
  }

  const result: PollResult = { scanned: openBatches.length, processed: 0, rejected: 0, stillPending: 0, errors: [] }

  await withSftpSession('background_vendor_read', async (client) => {
    const marker = MARKER_FILENAME()
    try {
      await requestReport(client, SFTP_FOLDERS.REPORT_ACCOUNTS, 'background_vendor_read', marker)
    } catch (err: any) {
      console.error(`[tradesea-poll] requestReport failed: ${err?.message || err}`)
      result.errors.push({ batchId: '-', error: `requestReport failed: ${err?.message || err}` })
    }

    const coperationsEntries = await listDir(client, SFTP_FOLDERS.COPERATIONS)
    const coperationsNames = new Set(coperationsEntries.filter(e => e.type === '-').map(e => e.name))
    console.log(`[tradesea-poll] ${SFTP_FOLDERS.COPERATIONS}: ${coperationsNames.size} files still pending Rithmic ingest`)

    const archiveEntries = await listDir(client, SFTP_FOLDERS.ARCHIVE)
    const archiveNames = archiveEntries.filter(e => e.type === '-').map(e => e.name)
    console.log(`[tradesea-poll] ${SFTP_FOLDERS.ARCHIVE}: ${archiveNames.length} archived files`)

    const errorEntries = await listDir(client, SFTP_FOLDERS.ERRORS)
    const errorNames = new Set(errorEntries.filter(e => e.type === '-').map(e => e.name))
    console.log(`[tradesea-poll] ${SFTP_FOLDERS.ERRORS}: ${errorNames.size} error reports`)

    const unprocessedEntries = await listDir(client, SFTP_FOLDERS.UNPROCESSED)
    const unprocessedNames = new Set(unprocessedEntries.filter(e => e.type === '-').map(e => e.name))
    console.log(`[tradesea-poll] ${SFTP_FOLDERS.UNPROCESSED}: ${unprocessedNames.size} entries`)

    function findArchivedMatch(filename: string): string | null {
      return exactArchiveEntries(archiveEntries, filename)[0]?.name ?? null
    }

    for (const batch of openBatches) {
      const payload = batch.payloadJson || {}
      const caseControlPayload = isCaseControlPayload(payload)
      const resetIntentId = paidResetIntentId(batch, payload)
      if (
        caseControlPayload
        && ['completed', 'failed'].includes(batch.status)
      ) {
        try {
          await touchRithmicCaseBatchSurveillance(batch.id)
        } catch (error: any) {
          const message =
            `case-control surveillance cursor update failed: ${error?.message || error}`
          console.error(`[tradesea-poll] batch=${batch.id} ${message}`)
          result.errors.push({ batchId: batch.id, error: message })
        }
      }
      const payloadFilename =
        typeof payload.filename === 'string'
        && isSafeFilename(payload.filename)
          ? payload.filename
          : ''

      const filename =
        batch.submittedFilename
        || (caseControlPayload || resetIntentId ? payloadFilename : '')
      const externalUserId = String(payload.externalUserId || '')
      const externalAccountId = String(payload.externalAccountId || '')

      if (!filename) {
        console.warn(`[tradesea-poll] batch=${batch.id} has no submitted_filename — skipping (manual cleanup needed)`)
        result.stillPending += 1
        continue
      }

      if (batch.status === 'pending' && resetIntentId) {
        const recoveryEvidence =
          unprocessedNames.has(filename)
            ? 'unprocessed'
            : findArchivedMatch(filename) != null
              ? 'archive'
              : coperationsNames.has(filename)
                ? 'coperations'
                : null
        if (recoveryEvidence) {
          try {
            if (!await recoverTradeseaResetPostRename({
              intentId: resetIntentId,
              batchId: batch.id,
              filename,
              evidence: recoveryEvidence,
            })) {
              throw new Error(
                'pending paid-reset atomic submitted recovery refused',
              )
            }
          } catch (error: any) {
            const message =
              `paid-reset post-rename recovery failed: ${error?.message || error}`
            console.error(`[tradesea-poll] batch=${batch.id} ${message}`)
            result.errors.push({ batchId: batch.id, error: message })
            result.stillPending += 1
            continue
          }
        }
      }

      let caseOperation: CaseVendorHoldOperation | null
      try {
        caseOperation = await getCaseVendorHoldOperationByBatchId(batch.id)
      } catch (error: any) {
        const message =
          `case-control ownership lookup failed: ${error?.message || error}`
        console.error(`[tradesea-poll] batch=${batch.id} ${message}`)
        result.errors.push({ batchId: batch.id, error: message })
        result.stillPending += 1
        continue
      }
      if (caseOperation || caseControlPayload) {
        if (!caseOperation) {
          const message =
            'case-control payload has no matching hold operation; generic acknowledgement blocked'
          console.error(`[tradesea-poll] batch=${batch.id} ${message}`)
          result.errors.push({ batchId: batch.id, error: message })
          result.stillPending += 1
          continue
        }
        try {
          const caseResult = await reconcileCaseOwnedBatch({
            client,
            batch,
            operation: caseOperation,
            filename,
            archiveEntries,
            errorEntries,
            unprocessedEntries,
          })
          if (caseResult.state === 'processed') {
            result.processed += 1
          } else if (caseResult.state === 'rejected') {
            result.rejected += 1
          } else if (caseResult.state === 'still_pending') {
            result.stillPending += 1
          }
          if (caseResult.error) {
            result.errors.push({
              batchId: batch.id,
              error: caseResult.error,
            })
          }
        } catch (error: any) {
          const message =
            `case-control transport reconciliation failed: ${error?.message || error}`
          console.error(`[tradesea-poll] batch=${batch.id} ${message}`)
          result.errors.push({ batchId: batch.id, error: message })
          result.stillPending += 1
        }
        continue
      }

      if (unprocessedNames.has(filename)) {
        console.log(`[tradesea-poll] REJECTED (unprocessed_files) batch=${batch.id} file=${filename}`)
        const claimed = await claimRithmicBatchForCompletion(batch.id).catch((e) => {
          console.error(`[tradesea-poll] rejection claim FAILED batch=${batch.id}: ${e?.message}`)
          return false
        })
        if (!claimed) {
          console.log(
            `[tradesea-poll] SKIP rejection batch=${batch.id} — already claimed by another process`,
          )
          result.stillPending += 1
          continue
        }
        try {
          const rejection = `File moved to ${SFTP_FOLDERS.UNPROCESSED}/ by Rithmic`
          if (batch.opType === 'paid_reset') {

            await markRithmicOutgoingAck(
              filename,
              'rejected',
              SFTP_FOLDERS.UNPROCESSED,
            )
          }
          await applyRithmicWholeFileFailureProjection(batch, rejection)
          if (!await markRithmicBatchFailed(
            batch.id,
            rejection,
            ['completing'],
          )) {
            throw new Error('failed transition refused for whole-file rejection')
          }
          await markRithmicOutgoingAck(filename, 'rejected', SFTP_FOLDERS.UNPROCESSED)
          result.rejected += 1

          const { sendOpsAlert } = await import('@/lib/ops-alert')
          await sendOpsAlert({
            key: `rithmic-batch-rejected:${batch.id}`,
            title: 'Rithmic batch REJECTED (unprocessed_files)',
            body: 'Rithmic moved a submitted batch file to unprocessed_files/ — the whole file failed (bad filename, >1000 rows, or format error). Check the .err file and re-ship.',
            context: { batchId: batch.id, file: filename, externalAccountId },
          })
        } catch (err: any) {
          console.error(`[tradesea-poll] mark-failed FAILED batch=${batch.id}: ${err?.message}`)
          await quarantineRithmicBatchClaim(
            batch.id,
            `Whole-file failure projection failed after claim: ${err?.message || err}`,
          ).catch((e) => {
            console.error(
              `[tradesea-poll] rejection quarantine ALSO failed batch=${batch.id}: ${e?.message}`,
            )
          })
          result.errors.push({ batchId: batch.id, error: `mark-failed: ${err?.message || err}` })
        }
        continue
      }

      const archivedAs = findArchivedMatch(filename)
      if (archivedAs) {

        const errName =
          [`${filename}.err`, `${archivedAs}.err`].find((n) => errorNames.has(n)) ||
          errorEntries.find((e) => e.type === '-' && e.name.endsWith('.err') && e.name.startsWith(filename))?.name ||
          null
        let errContent: string | null = null
        if (errName) {
          try {
            const buf = await getFile(client, `${SFTP_FOLDERS.ERRORS}/${errName}`)
            errContent = summarizeRithmicErrorEvidence(buf)
            console.warn(`[tradesea-poll] PROCESSED-WITH-ROW-ERRORS batch=${batch.id} archivedAs=${archivedAs} errFile=${errName} errBytes=${buf.length}`)
          } catch (err: any) {
            console.warn(`[tradesea-poll] could not fetch .err file for batch=${batch.id}: ${err?.message}`)
            errContent = 'rithmic_row_error; unreadable=true'
          }

          try {
            const { sendOpsAlert } = await import('@/lib/ops-alert')
            await sendOpsAlert({
              key: `rithmic-batch-row-errors:${batch.id}`,
              title: 'Rithmic action NEEDS REVIEW — archived with row errors',
              body: `Rithmic archived ${filename} but wrote ${errName}. At least one row was rejected, so local side effects and automatic retry are blocked. Reconcile every row in R|Manager before manually resolving the action.\n\nSafe evidence summary: ${errContent}`,
              context: { batchId: batch.id, file: filename, archivedAs, errFile: errName, externalAccountId },
            })
          } catch (e: any) {
            console.warn(`[tradesea-poll] ops-alert for row-errors failed batch=${batch.id}: ${e?.message}`)
          }
        } else {
          console.log(`[tradesea-poll] PROCESSED (clean) batch=${batch.id} archivedAs=${archivedAs}`)
        }
        const handler = resolveRithmicAcknowledgementHandler(batch.opType)
        if (!errContent) {
          const firstObservedAt = batch.archiveObservedAt
            ? Date.parse(batch.archiveObservedAt)
            : Number.NaN
          const settled =
            Number.isFinite(firstObservedAt) &&
            Date.now() - firstObservedAt >= ARCHIVE_SETTLE_MS
          if (!settled) {
            await markRithmicBatchArchiveObserved(batch.id)
            await markRithmicOutgoingAck(
              filename,
              'archive_observed',
              `archive=${archivedAs}; awaiting a second clean observation`,
            ).catch(() => {})
            result.stillPending += 1
            console.log(
              `[tradesea-poll] SETTLING batch=${batch.id} — clean archive must remain error-free for ${ARCHIVE_SETTLE_MS}ms`,
            )
            continue
          }
        }

        let grantPreflightError: string | null = null
        if (!errContent && handler === 'grant') {
          try {
            requireTradeseaGrantAcknowledgementIdentity(batch)
            requirePersistedGrantReleaseCapability(batch)
          } catch (err: any) {
            grantPreflightError = err?.message || String(err)
          }
        }

        const claimed = await claimRithmicBatchForCompletion(batch.id).catch((e) => {
          console.error(`[tradesea-poll] claim FAILED batch=${batch.id}: ${e?.message}`)
          return false
        })
        if (!claimed) {
          console.log(`[tradesea-poll] SKIP batch=${batch.id} — already claimed by another process (likely admin mark-status)`)
          result.stillPending += 1
          continue
        }
        try {
          if (grantPreflightError) {
            if (!await markRithmicBatchNeedsReview(batch.id, grantPreflightError)) {
              throw new Error('needs-review transition refused after grant preflight rejection')
            }
            result.rejected += 1
          } else if (errContent) {
            const reviewError =
              `Rithmic archived ${batch.opType} with row errors: ${errContent}`
            if (batch.opType === 'paid_reset') {

              await markRithmicOutgoingAck(
                filename,
                'archive_observed',
                `archive=${archivedAs}; row errors present`,
              )
            }
            await applyRithmicReviewProjection(batch, reviewError)
            if (!await markRithmicBatchNeedsReview(batch.id, reviewError)) {
              throw new Error('needs-review transition refused after row errors')
            }
            result.rejected += 1
          } else if (handler === 'grant') {
            await completeGrant(batch)
            result.processed += 1
          } else if (handler === 'non_grant') {

            await applyRithmicNonGrantAcknowledgement(batch)
            if (!await markRithmicBatchCompleted(batch.id, batch.accountId)) {
              throw new Error('completed transition refused after non-grant acknowledgement')
            }
            await scrubRithmicBatchPendingSecret(batch.id)
            result.processed += 1
          } else {
            const reviewError =
              `Unknown Rithmic operation type ${JSON.stringify(batch.opType)}; no acknowledgement handler`
            if (!await markRithmicBatchNeedsReview(
              batch.id,
              reviewError,
            )) {
              throw new Error('needs-review transition refused for unknown operation')
            }
            result.rejected += 1
          }
          await markRithmicOutgoingAck(
            filename,
            'processed',
            errContent ? `archive=${archivedAs} (per-row errors: ${errContent.slice(0, 300)}...)` : `archive=${archivedAs}`,
          )
        } catch (err: any) {
          console.error(`[tradesea-poll] acknowledgement apply FAILED batch=${batch.id}: ${err?.message || err}`)
          if (err instanceof TradeseaGrantAuthorityParkedError) {
            const parked = await parkRithmicGrantBatchClaim(
              batch.id,
              err.accountId,
              err.message,
            ).catch((parkError: any) => {
              console.error(
                `[tradesea-poll] authority park FAILED batch=${batch.id}: ${parkError?.message || parkError}`,
              )
              return false
            })
            if (parked) {
              result.stillPending += 1
              continue
            }
          }

          await quarantineRithmicBatchClaim(
            batch.id,
            `Acknowledgement apply failed after claim: ${err?.message || err}`,
          ).catch((e) => {
            console.error(`[tradesea-poll] quarantine-claim ALSO failed batch=${batch.id}: ${e?.message}`)
          })
          result.errors.push({ batchId: batch.id, error: `acknowledgement-apply: ${err?.message || err}` })
        }
        continue
      }

      if (coperationsNames.has(filename)) {
        console.log(`[tradesea-poll] file present in coperations batch=${batch.id} (may be processed or pending — verify in R|Manager and use admin Mark Complete)`)
        await touchRithmicOutgoingPolled(filename).catch(() => {})
        result.stillPending += 1
        continue
      }

      console.warn(`[tradesea-poll] INDETERMINATE batch=${batch.id} file=${filename} — not in coperations, audit_trail, or unprocessed. Verify in R|Manager and use admin Mark Complete/Fail.`)
      await touchRithmicOutgoingPolled(filename).catch(() => {})
      result.stillPending += 1
    }

    try {
      const reportEntries = await listDir(client, SFTP_FOLDERS.REPORT_ACCOUNTS)
      let cleanedMarkers = 0
      for (const e of reportEntries) {
        if (e.type !== '-' || !e.name.startsWith('marker.')) continue
        if (!isSafeFilename(e.name)) {
          console.warn("[tradesea-poll] skipped unsafe marker filename [rithmic/poll.ts:826]")
          continue
        }
        const modifiedAt = Number(e.modifyTime)
        if (!Number.isFinite(modifiedAt) || modifiedAt <= 0) {
          console.warn(`[tradesea-poll] skipped marker ${e.name}: missing/invalid mtime`)
          continue
        }
        const ageMs = Date.now() - modifiedAt
        if (ageMs > MAX_MARKER_AGE_MS) {
          await deleteReportMarker(
            client,
            SFTP_FOLDERS.REPORT_ACCOUNTS,
            e.name,
            'background_vendor_read',
          ).catch((err) => {
            console.warn(`[tradesea-poll] marker cleanup failed for ${e.name}: ${err?.message}`)
          })
          cleanedMarkers++
        }
      }
      if (cleanedMarkers > 0) console.log(`[tradesea-poll] cleaned ${cleanedMarkers} stale markers`)
    } catch (err: any) {
      console.warn(`[tradesea-poll] marker cleanup phase failed: ${err?.message}`)
    }
  })

  console.log(`[tradesea-poll] DONE scanned=${result.scanned} processed=${result.processed} rejected=${result.rejected} stillPending=${result.stillPending} errors=${result.errors.length} totalMs=${Date.now() - t0}`)
  return result
}

async function readAndConcat(client: any, folder: string, names: string[]): Promise<string> {
  let out = ''
  for (const name of names) {
    try {
      const buf = await getFile(client, `${folder}/${name}`)
      out += buf.toString('utf8') + '\n'
    } catch (err: any) {
      console.warn(`[tradesea-poll] failed to read ${folder}/${name}: ${err?.message || err}`)
    }
  }
  return out
}

export async function completeGrant(batch: RithmicBatchQueueRow): Promise<void> {
  console.log(`[tradesea-poll] completeGrant START batch=${batch.id}`)

  const persistedCapability = requirePersistedGrantReleaseCapability(batch)

  const payload = batch.payloadJson || {}
  const {
    userId,
    externalAccountId,
    externalUserId,
  } = requireTradeseaGrantAcknowledgementIdentity(batch)

  const accountSize = Number(payload.accountSize)
  if (![25_000, 50_000, 100_000, 150_000].includes(accountSize)) {
    throw new Error(`unexpected accountSize=${payload.accountSize}`)
  }

  const encryptedPendingPassword =
    typeof payload.encryptedPassword === 'string'
      ? payload.encryptedPassword
      : null
  const legacyPendingPassword =
    encryptedPendingPassword == null && typeof payload.password === 'string'
      ? payload.password
      : null

  const pendingPassword = decryptRithmicPassword(
    encryptedPendingPassword ?? legacyPendingPassword,
  )
  if (!pendingPassword) {
    throw new Error(`batch ${batch.id} has no decryptable pending credential`)
  }
  const billingStyle =
    payload.billingStyle === 'activation'
    || payload.billingStyle === 'instant'
    || payload.billingStyle === 'standard'
      ? payload.billingStyle
      : 'standard'
  const accountType =
    payload.accountType === 'funded'
    || payload.accountType === 'evaluation'
      ? payload.accountType
      : 'evaluation'
  if (
    (
      persistedCapability === 'activation_purchase'
      || persistedCapability === 'funded_auto_grant'
    )
    && accountType !== 'funded'
  ) {
    throw new Error(
      `grant acknowledgement quarantined: ${persistedCapability} is not a funded grant`,
    )
  }
  if (
    persistedCapability === 'new_eval_purchase'
    && accountType !== 'evaluation'
  ) {
    throw new Error(
      'grant acknowledgement quarantined: new_eval_purchase is not an evaluation grant',
    )
  }
  const evalAccountId =
    accountType === 'funded' && typeof payload.evalAccountId === 'string'
      ? payload.evalAccountId.trim()
      : ''
  if (
    accountType === 'funded'
    && (
      persistedCapability === 'activation_purchase'
      || persistedCapability === 'funded_auto_grant'
    )
    && !evalAccountId
  ) {
    throw new Error(
      `grant acknowledgement quarantined: ${persistedCapability} has no originating eval lineage`,
    )
  }
  let originatingEval: Awaited<ReturnType<typeof getAccountByIdStrict>> = null
  let fundedAccountIdentity: TradeseaFundedAccountIdentity | null = null
  let activationEvidence: TradeseaActivationEvidence | null = null
  let activationContract: TradeseaActivationContract | null = null
  if (evalAccountId) {
    originatingEval = await getAccountByIdStrict(evalAccountId)
    if (!originatingEval) {
      throw new Error(
        `grant acknowledgement quarantined: funded eval lineage ${evalAccountId} was not found`,
      )
    }
    fundedAccountIdentity = requireTradeseaFundedGrantContract(
      originatingEval,
      batch,
      {
        userId,
        externalAccountId,
        externalUserId,
      },
      evalAccountId,
      persistedCapability,
    )
    if (persistedCapability === 'activation_purchase') {
      let evidenceState =
        classifyTradeseaActivationEvidence(payload)
      if (evidenceState.kind === 'partial') {
        throw new Error(
          `grant acknowledgement quarantined: activation batch ${batch.id} has partial or blank immutable payment evidence`,
        )
      }
      if (evidenceState.kind === 'absent') {
        const recovered =
          await hydrateLegacyTradeseaActivationBatchEvidenceStrict({
            batchId: batch.id,
            evalAccountId,
            userId,
          })
        Object.assign(payload, {
          activationInvoiceId: recovered.invoiceId,
          activationOrderId: recovered.orderId,
          activationPaymentId: recovered.paymentId,
        })
        batch.payloadJson = payload
        evidenceState =
          classifyTradeseaActivationEvidence(payload)
      }
      if (evidenceState.kind !== 'complete') {
        throw new Error(
          `grant acknowledgement quarantined: activation batch ${batch.id} has no immutable payment evidence`,
        )
      }
      activationEvidence = evidenceState.evidence
      activationContract = await loadTradeseaActivationContract({
        evalAccountId,
        expectedUserId: userId,
        expectedInvoiceId: activationEvidence.invoiceId,
        expectedOrderId: activationEvidence.orderId,
        expectedPaymentId: activationEvidence.paymentId,
        phase: 'acknowledgement',
        requirePaymentEvidence: true,
      })
      if (
        activationContract.accountSize !== fundedAccountIdentity.accountSize
        || activationContract.accountStyle
          !== fundedAccountIdentity.accountStyle
        || activationContract.externalUserId
          !== fundedAccountIdentity.externalUserId
      ) {
        throw new Error(
          `grant acknowledgement quarantined: activation evidence for batch ${batch.id} no longer matches its funded contract`,
        )
      }
    }
  }

  let account
  const {
    getAccountByExternalAccountIdStrict,
    updateAccount,
    resolveActivationStatusForRow,
  } = await import('@/lib/db')
  if (fundedAccountIdentity) {
    const linkedFundedRows =
      await listAccountsByFundedEvalAccountIdStrict(
        fundedAccountIdentity.evalAccountId,
      )
    if (linkedFundedRows.length > 1) {
      throw new Error(
        `grant acknowledgement quarantined: eval ${fundedAccountIdentity.evalAccountId} has multiple funded rows`,
      )
    }
    const linkedFunded = linkedFundedRows[0]
    if (
      linkedFunded
      && (
        linkedFunded.externalAccountId?.trim() !== externalAccountId
        || !isExactTradeseaFundedAccount(
          linkedFunded,
          fundedAccountIdentity,
        )
      )
    ) {
      throw new Error(
        `grant acknowledgement quarantined: eval ${fundedAccountIdentity.evalAccountId} is already linked to another funded account`,
      )
    }
  }

  const existing = await getAccountByExternalAccountIdStrict(externalAccountId)
  if (existing) {

    assertTradeseaGrantAccountMatchesBatch(existing, batch, {
      userId,
      externalAccountId,
      externalUserId,
    })
    if (
      fundedAccountIdentity
      && !isExactTradeseaFundedAccount(
        existing,
        fundedAccountIdentity,
      )
    ) {
      throw new Error(
        `grant acknowledgement quarantined: account ${existing.id} does not match the funded contract for eval ${evalAccountId}`,
      )
    }
  }

  const user = await getUserById(userId)
  if (!user) {
    throw new Error(`user ${userId} is missing or unreadable during grant acknowledgement`)
  }

  let heldAtAcknowledgement =
    await refreshHeldCaseVendorTargets(userId) != null
  if (user.purchaseBlocked === true && !heldAtAcknowledgement) {

    const { freezeUserForCase } = await import('@/lib/case-freeze')
    await freezeUserForCase(userId, {
      actor: 'rithmic-poll',
      reason: 'Purchase-blocked user had an in-flight TradeSea grant acknowledgement',
      deferVendorPauses: true,
    })
    heldAtAcknowledgement =
      await refreshHeldCaseVendorTargets(userId) != null
    if (!heldAtAcknowledgement) {
      throw new Error(
        `purchase-blocked grant acknowledgement could not establish held vendor authority for user ${userId}`,
      )
    }
  }
  const caseHeldAtAcknowledgement =
    user.caseFrozenAt != null || heldAtAcknowledgement
  if (user.rithmicUserId && user.rithmicUserId !== externalUserId) {
    throw new Error(
      `batch ${batch.id} targets Rithmic user ${externalUserId} but local user is ${user.rithmicUserId}`,
    )
  }

  if (existing) {
    if (blocksTradeseaGrantAccountSideEffects(existing)) {
      throw new Error(
        `grant acknowledgement blocked because account ${existing.id} is closed or lifecycle-advanced (${existing.status})`,
      )
    } else if (activationContract) {

      account = existing
    } else {

      const flipStatus = caseHeldAtAcknowledgement
        ? existing.status === 'waiting_slot'
          ? 'waiting_slot'
          : 'awaiting_agreement'
        : existing.status === 'awaiting_agreement' || existing.status === 'waiting_slot'
          ? existing.status
          : await resolveActivationStatusForRow(existing.id, 'active')
      console.log(`[tradesea-poll] existing accounts row found id=${existing.id} status=${existing.status} — UPDATE to ${flipStatus}`)
      account = await updateAccount(existing.id, {
        status: flipStatus,
        provisioningStatus: 'completed',
      } as any)
      if (!account) {
        throw new Error(`Failed to update existing TradeSea account ${existing.id}`)
      }
    }
  } else {
    account = await createAccount({
      userId,
      volumetricaAccountId: `tradesea:${externalAccountId}`,
      accountType,
      accountSize:
        fundedAccountIdentity?.accountSize
        ?? accountSize as 25_000 | 50_000 | 100_000 | 150_000,
      status: activationContract
        ? 'provisioning'
        : caseHeldAtAcknowledgement
          ? 'awaiting_agreement'
          : 'active',
      skipHoldingCap: true,
      billingStyle:
        fundedAccountIdentity?.billingStyle ?? billingStyle,

      accountStyle:
        fundedAccountIdentity?.accountStyle
        ?? (payload.accountStyle === 'street' ? 'street' : 'track'),
      fundedEvalAccountId: fundedAccountIdentity
        ? fundedAccountIdentity.evalAccountId
        : undefined,
      stripePaymentId: activationEvidence?.orderId,
      provisioningStatus:
        activationContract ? 'pending' : 'completed',
      provider: 'tradesea',
      externalAccountId,
      externalUserId,

      requiresAgreement: true,

      giveawayStatus:
        persistedCapability === 'admin_expansive_write'
        && !fundedAccountIdentity
          ? 'confirmed'
          : undefined,
    } as any)
  }
  console.log(`[tradesea-poll] accounts row resolved id=${account?.id} batch=${batch.id} (mode=${existing ? 'update' : 'insert'})`)

  if (activationEvidence && activationContract) {
    await bindTradeseaActivationFinancialLineageStrict({
      invoiceId: activationEvidence.invoiceId,
      orderId: activationEvidence.orderId,
      paymentId: activationEvidence.paymentId,
      evalAccountId: activationContract.evalAccountId,
      userId: activationContract.userId,
      fundedAccountId: account.id,
      amountCents: activationContract.invoice.amount,
    })
    console.log(
      `[tradesea-poll] activation financial lineage bound batch=${batch.id} account=${account.id}`,
    )

    activationContract = await loadTradeseaActivationContract({
      evalAccountId,
      expectedUserId: userId,
      expectedInvoiceId: activationEvidence.invoiceId,
      expectedOrderId: activationEvidence.orderId,
      expectedPaymentId: activationEvidence.paymentId,
      expectedFundedAccountId: account.id,
      phase: 'acknowledgement',
      requirePaymentEvidence: true,
    })
  }

  const heldAfterMaterialization =
    await refreshHeldCaseVendorTargets(userId) != null
  if (caseHeldAtAcknowledgement || heldAfterMaterialization) {
    throw new TradeseaGrantAuthorityParkedError(
      `grant acknowledgement parked under held case authority for user ${userId}`,
      account.id,
    )
  }

  if (activationContract) {
    const flipStatus =
      account.status === 'awaiting_agreement'
      || account.status === 'waiting_slot'
        ? account.status
        : await resolveActivationStatusForRow(account.id, 'active')
    try {
      account = await activateTradeseaFinanciallyBoundAccountStrict({
        invoiceId: activationEvidence!.invoiceId,
        orderId: activationEvidence!.orderId,
        paymentId: activationEvidence!.paymentId,
        evalAccountId: activationContract.evalAccountId,
        userId: activationContract.userId,
        fundedAccountId: account.id,
        amountCents: activationContract.invoice.amount,
        accountSize: activationContract.accountSize,
        accountStyle: activationContract.accountStyle,
        externalAccountId,
        externalUserId,
        expectedStatus: account.status,
        nextStatus: flipStatus,
      })
    } catch (promotionError) {

      const freshOwner = await getUserById(userId)
      let heldAfterPromotionRace =
        await refreshHeldCaseVendorTargets(userId) != null
      if (
        freshOwner?.purchaseBlocked === true
        && !heldAfterPromotionRace
      ) {
        const { freezeUserForCase } = await import('@/lib/case-freeze')
        await freezeUserForCase(userId, {
          actor: 'rithmic-poll',
          reason:
            'Purchase-blocked user won the TradeSea activation promotion race',
          deferVendorPauses: true,
        })
        heldAfterPromotionRace =
          await refreshHeldCaseVendorTargets(userId) != null
      }
      if (freshOwner?.caseFrozenAt != null || heldAfterPromotionRace) {
        throw new TradeseaGrantAuthorityParkedError(
          `grant acknowledgement parked because case authority advanced before activation promotion for user ${userId}`,
          account.id,
        )
      }
      throw promotionError
    }
    console.log(
      `[tradesea-poll] financially bound activation account ${account.id} promoted to ${account.status}`,
    )
  }

  if (
    originatingEval
    && ['passed', 'pending_activation', 'awaiting_activation'].includes(
      originatingEval.status,
    )
    && account?.id
  ) {
    const updatedEval = await updateAccount(originatingEval.id, {
      status: 'upgraded',
    } as any)
    if (!updatedEval) {
      throw new Error(
        `Failed to persist originating TradeSea eval ${originatingEval.id} as upgraded`,
      )
    }
    console.log(`[tradesea-poll] eval ${originatingEval.id} flipped ${originatingEval.status} → upgraded (funded=${account.id})`)
  }

  try {
    await upsertTradeseaSnapshot({
      externalAccountId,
      dumpFilename: `seed:grant:${batch.id}`,
      dumpObservedAt: new Date().toISOString(),
      rithmicStatus: 'Active',
      balance: accountSize,
      equity: accountSize,
      peakBalance: accountSize,
      dailyPnl: 0,
      openPositionCount: 0,
      lossLimit: null,
      minAccountBalance: null,
      maxMinAccountBalance: null,
    })
    console.log(`[tradesea-poll] seeded initial snapshot for ${externalAccountId} (balance=${accountSize})`)
  } catch (err: any) {
    console.warn(`[tradesea-poll] initial-snapshot seed failed for ${externalAccountId}: ${err?.message || err}`)
  }

  if (!user.rithmicUserId || !user.rithmicPassword) {
    const promotedUser = await updateUser(userId, {
      rithmicUserId: user.rithmicUserId || externalUserId,
      rithmicPassword: user.rithmicPassword || pendingPassword,
    } as any)
    if (!promotedUser) {
      throw new Error(
        `credential promotion failed for user ${userId} during grant acknowledgement`,
      )
    }
    ;(user as any).rithmicUserId =
      promotedUser.rithmicUserId || user.rithmicUserId || externalUserId
    ;(user as any).rithmicPassword =
      promotedUser.rithmicPassword || user.rithmicPassword || pendingPassword
    console.log("[tradesea-poll] promoted clean-ack Rithmic credentials [rithmic/poll.ts:1316]"
    )
  }

  if (!await markRithmicBatchCompleted(batch.id, account?.id || null)) {
    throw new Error(`completed transition refused for grant batch ${batch.id}`)
  }
  await scrubRithmicBatchPendingSecret(batch.id)
  console.log(`[tradesea-poll] batch marked completed batch=${batch.id}`)

  try {

    const emailUserId = user.rithmicUserId || externalUserId
    const emailPassword = user.rithmicPassword || pendingPassword
    if (
      typeof user.email !== 'string'
      || !user.email.trim()
      || typeof emailUserId !== 'string'
      || !emailUserId.trim()
      || typeof emailPassword !== 'string'
      || !emailPassword.trim()
    ) {
      console.warn("[tradesea-poll] credentials email suppressed [rithmic/poll.ts:1339]"
      )
      return
    }

    const { classifyAccountGeneration } = await import('@/lib/accountRules')
    await sendTradeseaAccountCreatedEmail({
      to: user.email,
      name: user.name || '',
      externalUserId: emailUserId,
      externalAccountId,
      password: emailPassword,
      accountSize: accountSize as 25_000 | 50_000 | 100_000 | 150_000,
      accountType,
      accountStyle: (account as any)?.accountStyle ?? (payload.accountStyle as string | undefined) ?? null,
      billingStyle,
      generation: account ? classifyAccountGeneration(account as any) : undefined,
      splitBasisAt: (account as any)?.splitBasisAt ?? (account as any)?.createdAt ?? null,
      fundedCreatedAt: (account as any)?.createdAt ?? null,
    })
    console.log("[tradesea-poll] credentials email sent [rithmic/poll.ts:1360]")

    if (accountType === 'funded' && isDiscordConfigured()) {
      syncDiscordRoleForUser(userId).catch(err =>
        console.error(`[tradesea-poll] Discord role sync failed (non-blocking) batch=${batch.id}:`, err?.message))
    }
  } catch (err: any) {
    console.error("[tradesea-poll] credentials email FAILED [rithmic/poll.ts:1367]")
  }
}
