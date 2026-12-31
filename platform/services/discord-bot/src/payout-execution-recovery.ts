import {
  getRecoverableMercuryPayoutExecutions,
  getRecoverableWisePayoutExecutions,
} from './db'
import { executeApprovedPayout } from './payout-proposal'
import { executeApprovedWisePayout } from './wise-payout-proposal'
import { isMercuryWriteConfigured } from './mercury'
import { isWiseWriteConfigured } from './wise'

export interface PayoutExecutionRecoveryResult {
  mercuryFound: number
  mercuryResumed: number
  wiseFound: number
  wiseResumed: number
  errors: string[]
}

export async function recoverStalePayoutExecutions(
  limitPerRail = 10,
): Promise<PayoutExecutionRecoveryResult> {
  const result: PayoutExecutionRecoveryResult = {
    mercuryFound: 0,
    mercuryResumed: 0,
    wiseFound: 0,
    wiseResumed: 0,
    errors: [],
  }

  if (isMercuryWriteConfigured()) {
    const rows = await getRecoverableMercuryPayoutExecutions(limitPerRail)
    result.mercuryFound = rows.length
    for (const row of rows) {
      try {
        await executeApprovedPayout(
          row.proposal_id,
          row.execution_attempt_id,
          row.payment_terms_sha256,
          row.approval_evidence_sha256,
          row.payout_request_id,
        )
        result.mercuryResumed++
      } catch (err: any) {
        result.errors.push(
          `mercury:${row.payout_request_id}/${row.execution_attempt_id}:` +
          `${err?.message ?? 'unknown'}`,
        )
      }
    }
  }

  if (isWiseWriteConfigured()) {
    const rows = await getRecoverableWisePayoutExecutions(limitPerRail)
    result.wiseFound = rows.length
    for (const row of rows) {
      try {
        await executeApprovedWisePayout(
          row.payout_request_id,
          row.execution_attempt_id,
          row.payment_terms_sha256,
          row.approval_evidence_sha256,
        )
        result.wiseResumed++
      } catch (err: any) {
        result.errors.push(
          `wise:${row.payout_request_id}/${row.execution_attempt_id}:` +
          `${err?.message ?? 'unknown'}`,
        )
      }
    }
  }

  return result
}

let recoveryTimer: NodeJS.Timeout | null = null
let recoveryRunning = false

export function startPayoutExecutionRecoveryLoop(
  intervalMs = 60_000,
  limitPerRail = 10,
): void {
  if (recoveryTimer) return

  const run = async () => {
    if (recoveryRunning) return
    recoveryRunning = true
    try {
      const result = await recoverStalePayoutExecutions(limitPerRail)
      if (result.mercuryFound || result.wiseFound || result.errors.length) {
        console.log('[bot/payout-recovery]', JSON.stringify(result))
      }
    } catch (err: any) {
      console.error('[bot/payout-recovery] sweep failed:', err?.message ?? err)
    } finally {
      recoveryRunning = false
    }
  }

  void run()
  recoveryTimer = setInterval(() => void run(), intervalMs)
  recoveryTimer.unref()
}

export function stopPayoutExecutionRecoveryLoop(): void {
  if (recoveryTimer) clearInterval(recoveryTimer)
  recoveryTimer = null
}
