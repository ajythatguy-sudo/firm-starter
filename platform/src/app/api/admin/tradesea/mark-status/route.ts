import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  claimRithmicBatchForCompletion,
  ensureSchema,
  getRithmicBatchById,
  getUserById,
  markRithmicBatchCompleted,
  markRithmicBatchFailed,
  markRithmicOutgoingAck,
  parkRithmicGrantBatchClaim,
  quarantineRithmicBatchClaim,
  scrubRithmicBatchPendingSecret,
  type RithmicBatchStatus,
} from '@/lib/db'
import {
  applyRithmicNonGrantAcknowledgement,
  applyRithmicWholeFileFailureProjection,
  resolveRithmicAcknowledgementHandler,
} from '@/lib/rithmic/acknowledgement'
import {
  getCaseVendorHoldOperationByBatchId,
} from '@/lib/case-vendor-hold-ledger'
import { completeGrant } from '@/lib/rithmic/poll'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MANUAL_RESOLUTION_STATES: readonly RithmicBatchStatus[] = [
  'submitted',
  'unknown_outcome',
  'needs_review',
]

const MANUAL_FAILURE_STATES: readonly RithmicBatchStatus[] = [
  ...MANUAL_RESOLUTION_STATES,
]

export async function POST(request: NextRequest) {
  const startedAt = Date.now()
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }
    const session = verifyToken(token)
    if (!session) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }
    const admin = await getUserById(session.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const batchId =
      typeof body?.batchId === 'string'
        ? body.batchId.trim()
        : ''
    const status = body?.status
    const reason =
      typeof body?.reason === 'string'
        ? body.reason.trim()
        : ''

    if (!batchId || (status !== 'completed' && status !== 'failed')) {
      return NextResponse.json(
        { error: 'batchId and status ("completed" or "failed") are required' },
        { status: 400 },
      )
    }
    if (reason.length < 12) {
      return NextResponse.json(
        { error: 'A verification reason of at least 12 characters is required' },
        { status: 400 },
      )
    }

    const batch = await getRithmicBatchById(batchId)
    if (!batch) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
    }
    if (batch.status === 'completed' || batch.status === 'failed') {
      return NextResponse.json(
        { error: `Batch is already terminal (${batch.status})` },
        { status: 409 },
      )
    }

    const caseOperation =
      await getCaseVendorHoldOperationByBatchId(batchId)
    const payload = batch.payloadJson || {}
    if (
      caseOperation
      || payload.releaseCapability === 'case_control_write'
      || typeof payload.caseVendorHoldOperationId === 'string'
    ) {
      return NextResponse.json(
        {
          error:
            'Case-owned batches can only be resolved by case-control transport reconciliation',
        },
        { status: 409 },
      )
    }
    if (batch.opType === 'paid_reset') {
      return NextResponse.json(
        {
          error:
            'Paid-reset batches require exact persisted Rithmic file evidence and cannot be resolved from an admin reason string',
        },
        { status: 409 },
      )
    }

    const evidenceNote =
      `manual ${status} by ${admin.email}: ${reason}`.slice(0, 500)

    if (status === 'failed') {

      const claimed = await claimRithmicBatchForCompletion(
        batchId,
        MANUAL_FAILURE_STATES,
      )
      if (!claimed) {
        return NextResponse.json(
          { error: 'Batch state changed before manual failure could claim it' },
          { status: 409 },
        )
      }

      try {
        await applyRithmicWholeFileFailureProjection(batch, evidenceNote)
        const changed = await markRithmicBatchFailed(
          batchId,
          evidenceNote,
          ['completing'],
        )
        if (!changed) {
          throw new Error('failed transition refused after manual claim')
        }
        if (batch.submittedFilename) {
          await markRithmicOutgoingAck(
            batch.submittedFilename,
            'rejected',
            evidenceNote,
          ).catch(() => {})
        }
      } catch (error: any) {
        await quarantineRithmicBatchClaim(
          batchId,
          `Manual failure projection failed after claim: ${error?.message || error}`,
        ).catch(() => false)
        throw error
      }

      return NextResponse.json({
        success: true,
        batchId,
        newStatus: 'failed',
      })
    }

    const handler = resolveRithmicAcknowledgementHandler(batch.opType)
    if (!handler) {
      return NextResponse.json(
        { error: `Unknown operation type ${JSON.stringify(batch.opType)}` },
        { status: 400 },
      )
    }

    const claimed = await claimRithmicBatchForCompletion(
      batchId,
      MANUAL_RESOLUTION_STATES,
    )
    if (!claimed) {
      return NextResponse.json(
        { error: 'Batch state changed before manual completion could claim it' },
        { status: 409 },
      )
    }

    try {
      if (handler === 'grant') {

        await completeGrant(batch)
      } else {
        await applyRithmicNonGrantAcknowledgement(batch)
        if (!await markRithmicBatchCompleted(batchId, batch.accountId)) {
          throw new Error('completed transition refused')
        }
        await scrubRithmicBatchPendingSecret(batchId)
      }
      if (batch.submittedFilename) {
        await markRithmicOutgoingAck(
          batch.submittedFilename,
          'processed',
          evidenceNote,
        ).catch(() => {})
      }
    } catch (error: any) {
      if (
        error?.name === 'TradeseaGrantAuthorityParkedError'
        && typeof error?.accountId === 'string'
      ) {
        const parked = await parkRithmicGrantBatchClaim(
          batchId,
          error.accountId,
          error.message,
        ).catch(() => false)
        if (parked) {
          return NextResponse.json(
            {
              error:
                'Grant acknowledgement is parked under case authority and will resume automatically after unfreeze',
              batchId,
              parked: true,
            },
            { status: 409 },
          )
        }
      }
      await quarantineRithmicBatchClaim(
        batchId,
        `Manual resolution failed after claim: ${error?.message || error}`,
      ).catch(() => false)
      throw error
    }

    console.log("[api/admin/tradesea/mark-status] resolved [mark-status/route.ts:232]"
    )
    return NextResponse.json({
      success: true,
      batchId,
      newStatus: 'completed',
      operation: batch.opType,
    })
  } catch (error: any) {
    console.error(
      `[api/admin/tradesea/mark-status] FAILED totalMs=${Date.now() - startedAt}:`,
      error?.stack || error,
    )
    return NextResponse.json(
      { error: `Mark status failed: ${error?.message || 'unknown'}` },
      { status: 500 },
    )
  }
}
