import { createHash, randomBytes } from 'node:crypto'
import { composeBatch, type RithmicOp } from './composer'
import {
  dispatchRithmicFile,
  makeBatchFilename,
  isRithmicConfigured,
  RithmicSftpDispatchError,
  SFTP_FOLDERS,
} from './sftp'
import {
  assertTradeseaVendorWriteCapability,
  type TradeseaReleaseCapability,
} from '@/lib/tradesea-release-policy'
import {
  createRithmicBatch,
  createRithmicOutgoingFile,
  markRithmicOutgoingAck,
  markRithmicBatchSubmitted,
  markRithmicBatchFailed,
  markRithmicBatchUnknownOutcome,
  type Account,
  type RithmicBatchOp,
  type RithmicNonGrantBatchOp,
} from '@/lib/db'

export interface AdminOpShipInput {
  releaseCapability: Extract<
    TradeseaReleaseCapability,
    | 'reset_purchase'
    | 'customer_self_service_write'
    | 'admin_expansive_write'
    | 'risk_containment_write'
    | 'case_control_write'
    | 'vendor_reconciliation'
  >
  account: Account

  opType: RithmicNonGrantBatchOp

  ops: RithmicOp[]

  payload?: Record<string, any>

  caseControlReservation?: {
    operationId: string
    workerId: string
    claimToken: string
    expectedHoldVersion: number
    controlObservationId: string | number
    direction: 'apply_hold' | 'release_hold'
  }

  resetPurchaseReservation?: {
    intentId: string
    expectedPlanSha256: string
    expectedCsvSha256: string
  }

  beforeDispatch?: (reservation: {
    batchId: string
    outgoingFileId: string
    filename: string
    rowCount: number
    expectedSftpPath: string
  }) => Promise<void>
}

export interface RithmicNotDispatchedTransportProof {
  contract: 'rithmic_sftp_not_dispatched_v1'
  outgoingFileId: string
  batchId: string
  filename: string
  expectedSftpPath: string
  phase: 'connect' | 'prepare' | 'upload'
  renameAttempted: false
}

export interface AdminOpShipResult {
  ok: boolean

  outcome: 'submitted' | 'not_dispatched' | 'unknown_outcome'
  batchId: string
  filename: string
  sftpPath?: string
  rowCount?: number

  transportProof?: RithmicNotDispatchedTransportProof
  error?: string
}

export class RithmicAdminOpCapabilityError extends Error {
  readonly code = 'rithmic_admin_op_capability_mismatch'

  constructor(message: string) {
    super(message)
    this.name = 'RithmicAdminOpCapabilityError'
  }
}

type NarrowAdminOpCapability = Exclude<
  AdminOpShipInput['releaseCapability'],
  'admin_expansive_write'
>

const NARROW_CAPABILITY_BATCH_OPS: Record<
  NarrowAdminOpCapability,
  readonly RithmicBatchOp[]
> = {
  reset_purchase: ['paid_reset'],
  customer_self_service_write: ['reset_password'],
  risk_containment_write: [
    'modify_account_status',
    'set_user_status',
    'set_user_exchange_entitlements',
    'force_fail',
    'tradesea_refund_disable',
    'chargeback_ban_disable',
    'eval_expiry_disable',
  ],
  case_control_write: ['set_liq_only'],
  vendor_reconciliation: ['reset_cycle_anchor'],
}

const BATCH_OP_ROW_KINDS: Partial<
  Record<RithmicBatchOp, readonly RithmicOp['op'][]>
> = {
  modify_account_status: ['modify_account'],
  reset_password: ['reset_password'],
  set_user_status: ['set_user_status'],
  set_liq_only: ['set_liq_only'],
  equity_run: ['equity_run'],
  set_rms_account: ['set_rms_account'],
  set_rms_product: ['set_rms_product'],
  set_user_exchange_entitlements: ['set_user_exchange_entitlements'],
  force_fail: ['modify_account'],
  tradesea_refund_disable: ['modify_account'],
  reset_cycle_anchor: ['set_peak_account_balance', 'equity_run'],
  chargeback_ban_disable: ['set_user_status'],
  eval_expiry_disable: ['modify_account'],
}

const RESET_BATCH_ROW_KIND_VARIANTS: readonly (
  readonly RithmicOp['op'][]
)[] = [
  [
    'modify_account',
    'set_peak_account_balance',
    'reset_auto_liquidate_threshold_value',
    'equity_run',
  ],
  [
    'modify_account',
    'set_peak_account_balance',
    'reset_auto_liquidate_eod_threshold_value',
    'equity_run',
  ],
]

function notDispatchedTransportProof(input: {
  outgoingFileId: string
  batchId: string
  filename: string
  expectedSftpPath: string
  phase: 'connect' | 'prepare' | 'upload'
}): RithmicNotDispatchedTransportProof {
  return {
    contract: 'rithmic_sftp_not_dispatched_v1',
    outgoingFileId: input.outgoingFileId,
    batchId: input.batchId,
    filename: input.filename,
    expectedSftpPath: input.expectedSftpPath,
    phase: input.phase,
    renameAttempted: false,
  }
}

function sameOpKindMultiset(
  actual: readonly RithmicOp['op'][],
  expected: readonly RithmicOp['op'][],
): boolean {
  if (actual.length !== expected.length) return false
  const sort = (values: readonly RithmicOp['op'][]) => [...values].sort().join('|')
  return sort(actual) === sort(expected)
}

export function assertAdminOpCapabilityCompatibility(
  input: Pick<AdminOpShipInput, 'releaseCapability' | 'opType' | 'ops'>,
): void {
  if ((input.opType as RithmicBatchOp) === 'grant_account') {
    throw new RithmicAdminOpCapabilityError(
      'grant_account is owned exclusively by the case-authorized grant admission path',
    )
  }

  if (
    input.ops.some((operation) => operation.op === 'set_liq_only')
    && input.releaseCapability !== 'case_control_write'
  ) {
    throw new RithmicAdminOpCapabilityError(
      'set_liq_only is owned exclusively by an exact case-control ledger reservation',
    )
  }

  if (input.releaseCapability !== 'admin_expansive_write') {
    const allowedBatchOps =
      NARROW_CAPABILITY_BATCH_OPS[input.releaseCapability as NarrowAdminOpCapability]
    if (!allowedBatchOps || !allowedBatchOps.includes(input.opType)) {
      throw new RithmicAdminOpCapabilityError(
        `${input.releaseCapability} cannot ship Rithmic batch op ${input.opType}`,
      )
    }
  }

  const expectedKinds = BATCH_OP_ROW_KINDS[input.opType]
  const expectedKindVariants =
    input.opType === 'full_eval_reset' || input.opType === 'paid_reset'
      ? RESET_BATCH_ROW_KIND_VARIANTS
      : expectedKinds
        ? [expectedKinds]
        : []
  const actualKinds = input.ops.map((op) => op.op)
  if (
    input.releaseCapability !== 'admin_expansive_write'
    && expectedKindVariants.length === 0
  ) {
    throw new RithmicAdminOpCapabilityError(
      `${input.opType} has no narrow-capability wire-op policy`,
    )
  }
  if (
    expectedKindVariants.length > 0
    && !expectedKindVariants.some(expected =>
      sameOpKindMultiset(actualKinds, expected),
    )
  ) {
    throw new RithmicAdminOpCapabilityError(
      `${input.opType} received invalid rows [${actualKinds.join(', ')}]`,
    )
  }

  if (input.releaseCapability !== 'risk_containment_write') return

  for (const op of input.ops) {
    if (
      op.op === 'modify_account'
      && !['Inactive', 'Admin Only', 'Done for Day'].includes(String(op.fields[6]))
    ) {
      throw new RithmicAdminOpCapabilityError(
        `risk_containment_write cannot set account status ${String(op.fields[6])}`,
      )
    }
    if (op.op === 'set_user_status' && op.fields[2] !== 'Disabled') {
      throw new RithmicAdminOpCapabilityError(
        `risk_containment_write cannot set user status ${String(op.fields[2])}`,
      )
    }
    if (
      op.op === 'set_user_exchange_entitlements'
      && (op.fields[2] !== 'Disabled' || op.fields[3] !== 'Disabled')
    ) {
      throw new RithmicAdminOpCapabilityError(
        `risk_containment_write cannot enable exchange entitlements or market depth`,
      )
    }
  }
}

export function assertCaseControlShipCompatibility(
  input: AdminOpShipInput,
): void {
  const reservation = input.caseControlReservation
  if (input.releaseCapability !== 'case_control_write') {
    if (reservation != null) {
      throw new RithmicAdminOpCapabilityError(
        'case-control reservation cannot authorize a non-case capability',
      )
    }
    return
  }
  if (!reservation) {
    throw new RithmicAdminOpCapabilityError(
      'case_control_write requires an exact case-ledger reservation',
    )
  }
  if (input.resetPurchaseReservation) {
    throw new RithmicAdminOpCapabilityError(
      'case_control_write cannot carry a reset-purchase reservation',
    )
  }
  if (input.beforeDispatch) {
    throw new RithmicAdminOpCapabilityError(
      'case_control_write owns the pre-dispatch reservation callback',
    )
  }
  if (
    input.opType !== 'set_liq_only'
    || input.ops.length !== 1
    || input.ops[0]?.op !== 'set_liq_only'
  ) {
    throw new RithmicAdminOpCapabilityError(
      'case_control_write requires exactly one set_liq_only row',
    )
  }
  const op = input.ops[0]
  const externalAccountId = String(input.account.externalAccountId ?? '')
  const ibId = String(process.env.RITHMIC_IB_ID ?? '')
  const desiredWireState =
    reservation.direction === 'apply_hold' ? 'Enabled' : 'Disabled'
  if (
    !externalAccountId
    || !ibId
    || op.fields[0] !== ibId
    || op.fields[1] !== externalAccountId
    || op.fields[2] !== desiredWireState
  ) {
    throw new RithmicAdminOpCapabilityError(
      'case_control_write row does not match its pinned IB, account, and direction',
    )
  }
}

export function assertResetPurchaseShipCompatibility(
  input: AdminOpShipInput,
): void {
  const reservation = input.resetPurchaseReservation
  if (input.releaseCapability !== 'reset_purchase') {
    if (reservation != null) {
      throw new RithmicAdminOpCapabilityError(
        'reset-purchase reservation cannot authorize a different capability',
      )
    }
    return
  }
  if (input.caseControlReservation) {
    throw new RithmicAdminOpCapabilityError(
      'reset_purchase cannot carry a case-control reservation',
    )
  }
  if (input.beforeDispatch) {
    throw new RithmicAdminOpCapabilityError(
      'reset_purchase owns the pre-dispatch reservation callback',
    )
  }
  if (
    input.opType !== 'paid_reset'
    || !reservation
    || !reservation.intentId
    || !/^[0-9a-f]{64}$/.test(reservation.expectedPlanSha256)
    || !/^[0-9a-f]{64}$/.test(reservation.expectedCsvSha256)
  ) {
    throw new RithmicAdminOpCapabilityError(
      'reset_purchase requires an exact paid-reset intent reservation',
    )
  }

  const projection = input.payload?.acknowledgementProjection
  const resetPlan = input.payload?.resetPlan
  if (
    projection?.kind !== 'tradesea_paid_reset_v1'
    || projection?.intentId !== reservation.intentId
    || projection?.accountId !== input.account.id
    || projection?.externalAccountId !== input.account.externalAccountId
    || projection?.resetPlanSha256 !== reservation.expectedPlanSha256
    || projection?.resetPlanCsvSha256 !== reservation.expectedCsvSha256
    || !projection?.authnetTransId
    || resetPlan?.sha256 !== reservation.expectedPlanSha256
    || resetPlan?.csvSha256 !== reservation.expectedCsvSha256
  ) {
    throw new RithmicAdminOpCapabilityError(
      'paid-reset payload does not match its intent and vendor target',
    )
  }

  let actualCsvSha256: string
  try {
    const { csv } = composeBatch(input.ops)
    actualCsvSha256 = createHash('sha256').update(csv, 'utf8').digest('hex')
  } catch (error: any) {
    throw new RithmicAdminOpCapabilityError(
      `paid-reset rows cannot be composed: ${error?.message || error}`,
    )
  }
  if (actualCsvSha256 !== reservation.expectedCsvSha256) {
    throw new RithmicAdminOpCapabilityError(
      'paid-reset vendor bytes do not match the captured intent',
    )
  }
}

export async function shipAdminOp(input: AdminOpShipInput): Promise<AdminOpShipResult> {

  assertTradeseaVendorWriteCapability(input.releaseCapability)
  assertAdminOpCapabilityCompatibility(input)
  assertCaseControlShipCompatibility(input)
  assertResetPurchaseShipCompatibility(input)

  const batchId = `rab_${Date.now()}_${randomBytes(4).toString('hex')}`
  const ofId = `raf_${Date.now()}_${randomBytes(4).toString('hex')}`
  if (!isRithmicConfigured()) {
    return {
      ok: false,
      outcome: 'not_dispatched',
      batchId,
      filename: '',
      error: 'Rithmic SFTP env vars not set',
    }
  }

  let csv: string
  let rowCount: number
  try {
    const composed = composeBatch(input.ops)
    csv = composed.csv
    rowCount = composed.rowCount
  } catch (error: any) {
    return {
      ok: false,
      outcome: 'not_dispatched',
      batchId,
      filename: '',
      error: `Rithmic operation composition failed before dispatch: ${error?.message || error}`,
    }
  }
  const contentSha256 = createHash('sha256').update(csv, 'utf8').digest('hex')

  const filename = makeBatchFilename(batchId.slice(-8))

  try {
    await createRithmicBatch({
      id: batchId,
      opType: input.opType,
      userId: input.account.userId,
      accountId: input.account.id,
      payloadJson: {
        ...(input.payload || {}),
        adminOp: input.opType,
        externalAccountId: input.account.externalAccountId,
        externalUserId: input.account.externalUserId,
        filename,
        releaseCapability: input.releaseCapability,
        csvSha256: contentSha256,
        ...(input.caseControlReservation
          ? {
              caseVendorHoldOperationId:
                input.caseControlReservation.operationId,
              caseVendorDirection:
                input.caseControlReservation.direction,
              caseControlIbId: input.ops[0]?.fields[0],
              caseControlExternalAccountId: input.ops[0]?.fields[1],
              caseControlEnabled:
                input.caseControlReservation.direction === 'apply_hold',
            }
          : {}),
      },
    })
  } catch (error: any) {
    return {
      ok: false,
      outcome: 'not_dispatched',
      batchId,
      filename,
      rowCount,
      error: `Pre-SFTP batch insert failed: ${error?.message || error}`,
    }
  }

  const expectedSftpPath = `${SFTP_FOLDERS.COPERATIONS}/${filename}`
  try {
    await createRithmicOutgoingFile({
      id: ofId,
      filename,
      sftpPath: expectedSftpPath,
      rowCount,
      ackState: 'in_flight',
      contentSha256,
    })
  } catch (err: any) {
    const msg = `Pre-SFTP outgoing-file insert failed: ${err?.message || err}`
    await markRithmicBatchFailed(batchId, msg).catch(() => {})
    return {
      ok: false,
      outcome: 'not_dispatched',
      batchId,
      filename,
      rowCount,
      error: msg,
    }
  }

  if (
    input.caseControlReservation
    || input.resetPurchaseReservation
    || input.beforeDispatch
  ) {
    try {
      if (input.caseControlReservation) {
        const { reserveCaseVendorHoldBatch } =
          await import('@/lib/case-vendor-hold-ledger')
        const reserved = await reserveCaseVendorHoldBatch({
          operationId: input.caseControlReservation.operationId,
          workerId: input.caseControlReservation.workerId,
          claimToken: input.caseControlReservation.claimToken,
          expectedHoldVersion:
            input.caseControlReservation.expectedHoldVersion,
          batchId,
          outgoingFileId: ofId,
          filename,
          expectedSftpPath,
          controlObservationId:
            input.caseControlReservation.controlObservationId,
        })
        if (!reserved) {
          throw new Error(
            'case-control reservation lost its authority or transport identity',
          )
        }
      } else if (input.resetPurchaseReservation) {
        const { bindTradeseaResetBatch } =
          await import('@/lib/tradesea-reset-purchase')
        await bindTradeseaResetBatch({
          intentId: input.resetPurchaseReservation.intentId,
          batchId,
          outgoingFileId: ofId,
          filename,
          expectedSftpPath,
          expectedPlanSha256:
            input.resetPurchaseReservation.expectedPlanSha256,
          expectedCsvSha256:
            input.resetPurchaseReservation.expectedCsvSha256,
        })
      } else if (input.beforeDispatch) {
        await input.beforeDispatch({
          batchId,
          outgoingFileId: ofId,
          filename,
          rowCount,
          expectedSftpPath,
        })
      }
    } catch (err: any) {
      const msg =
        `Pre-SFTP domain reservation failed: ${err?.message || err}`
      await markRithmicOutgoingAck(
        filename,
        'not_dispatched',
        msg,
      ).catch(() => {})
      await markRithmicBatchFailed(batchId, msg).catch(() => false)
      return {
        ok: false,
        outcome: 'not_dispatched',
        batchId,
        filename,
        sftpPath: expectedSftpPath,
        rowCount,
        transportProof: notDispatchedTransportProof({
          outgoingFileId: ofId,
          batchId,
          filename,
          expectedSftpPath,
          phase: 'prepare',
        }),
        error: msg,
      }
    }
  }

  let sftpPath = expectedSftpPath
  try {
    const dispatched = await dispatchRithmicFile(
      input.releaseCapability,
      filename,
      csv,
    )
    sftpPath = dispatched.finalPath
  } catch (err: any) {
    const outcome =
      err instanceof RithmicSftpDispatchError
        ? err.outcome
        : 'unknown_outcome'
    const msg =
      outcome === 'not_dispatched'
        ? `SFTP dispatch failed before rename: ${err?.message || err}`
        : `SFTP put/rename outcome unknown: ${err?.message || err}`
    if (outcome === 'not_dispatched') {
      await markRithmicOutgoingAck(filename, 'not_dispatched', msg).catch(() => {})
      await markRithmicBatchFailed(batchId, msg).catch(() => false)
    } else {
      await markRithmicOutgoingAck(filename, 'unknown_outcome', msg).catch(() => {})
      await markRithmicBatchUnknownOutcome(batchId, msg).catch(() => false)
    }
    return {
      ok: false,
      outcome,
      batchId,
      filename,
      sftpPath,
      rowCount,
      transportProof:
        outcome === 'not_dispatched'
        && err instanceof RithmicSftpDispatchError
        && err.phase !== 'rename'
          ? notDispatchedTransportProof({
              outgoingFileId: ofId,
              batchId,
              filename,
              expectedSftpPath,
              phase: err.phase,
            })
          : undefined,
      error: msg,
    }
  }

  try {
    await markRithmicOutgoingAck(filename, 'submitted')
    if (!await markRithmicBatchSubmitted(batchId, filename)) {
      throw new Error('submitted transition refused because the batch left pending state')
    }
  } catch (err: any) {
    const msg = `SFTP rename succeeded but post-SFTP DB write failed: ${err?.message || err}`
    await markRithmicBatchUnknownOutcome(batchId, msg).catch(() => false)
    return {
      ok: false,
      outcome: 'unknown_outcome',
      batchId,
      filename,
      sftpPath,
      rowCount,
      error: msg,
    }
  }

  return {
    ok: true,
    outcome: 'submitted',
    batchId,
    filename,
    sftpPath,
    rowCount,
  }
}
