import {
  getWealthchartsEvaluationSnapshots,
  getWealthchartsFillsInWindow,
  getWealthchartsSnapshotAtOrBeforeCursor,
  getWealthchartsDismissedQuarantineCount,
  getWealthchartsDeclaredBalanceMutations,
} from '@/lib/db'
import { proveWealthchartsLedgerCompleteness } from '@/lib/wc-ledger-completeness'

function cursorToIso(cursor: unknown): string | null {
  const match = /^(\d+)-(\d+)$/.exec(String(cursor ?? '').trim())
  if (!match) return null
  const ms = Number(match[1])
  if (!Number.isFinite(ms) || ms < 0) return null
  return new Date(ms).toISOString()
}

export interface PreWatermarkContinuityResult {
  proven: boolean
  reason: string
  framesUsed: number
  worstDivergenceUsd: number | null
}

const NOT_PROVEN = (reason: string): PreWatermarkContinuityResult => ({
  proven: false,
  reason,
  framesUsed: 0,
  worstDivergenceUsd: null,
})

export async function proveWealthchartsPreWatermarkContinuity(input: {
  externalAccountId: string | null | undefined
  frozenWindow: any
  accountSize?: number | null
  label?: string
}): Promise<PreWatermarkContinuityResult> {
  const accountId = String(input.externalAccountId ?? '').trim()
  if (!accountId) return NOT_PROVEN('no_external_account_id')

  const frozen = input.frozenWindow && typeof input.frozenWindow === 'object'
    ? input.frozenWindow
    : null
  if (!frozen) return NOT_PROVEN('no_frozen_window')

  const startCursor = String(frozen.startExclusive ?? '').trim()
  const endCursor = String(frozen.endInclusive ?? '').trim()
  const startIso = cursorToIso(startCursor)
  const endIso = cursorToIso(endCursor)
  if (!startIso || !endIso) return NOT_PROVEN('frozen_cursors_unparseable')
  if (Date.parse(endIso) <= Date.parse(startIso)) return NOT_PROVEN('frozen_window_not_ordered')

  try {

    const anchorSnap = await getWealthchartsSnapshotAtOrBeforeCursor(accountId, startCursor)
      .catch(() => null)
    const anchorBalance = anchorSnap?.balance != null ? Number(anchorSnap.balance) : null

    const [snapshotWindow, fills, dismissed, declaredMutations] = await Promise.all([
      getWealthchartsEvaluationSnapshots(accountId, startIso, endIso, undefined, {
        startExclusiveCursor: startCursor,
        endInclusiveCursor: endCursor,
      }),
      getWealthchartsFillsInWindow(accountId, startIso, endIso, {
        startExclusiveCursor: startCursor,
        endInclusiveCursor: endCursor,
      }),
      getWealthchartsDismissedQuarantineCount(accountId, startIso, endIso).catch(() => null),
      getWealthchartsDeclaredBalanceMutations(accountId, startIso, endIso).catch(() => []),
    ])

    if (snapshotWindow?.truncated === true) return NOT_PROVEN('snapshot_window_truncated')

    const result = proveWealthchartsLedgerCompleteness({
      anchorBalance,
      frames: (snapshotWindow?.snapshots ?? []).map((s: any) => ({
        observedAt: s.observedAt,
        balance: s.balance ?? null,
        providerPayloadPresent: s.providerPayloadPresent === true,
      })),
      movements: (fills ?? []).map((f: any) => ({
        fillTime: f.fillTime,
        movementType: f.movementType ?? f.side ?? null,
        netPnl: f.netPnl ?? null,
      })),
      dismissedQuarantineCount: dismissed,

      unresolvedQuarantineCount: 0,
      declaredMutations,
      knownStartingBalance: Number.isFinite(input.accountSize as number)
        ? Number(input.accountSize)
        : null,
    })

    if (input.label) {
      console.log(
        `[${input.label}] WC pre-watermark continuity rescue: `
        + `${result.proven ? 'PROVEN' : 'not proven (' + result.reason + ')'} `
        + `over ${result.framesUsed} frames, worst divergence `
        + `$${Number(result.worstDivergenceUsd ?? 0).toFixed(2)}`,
      )
    }

    return {
      proven: result.proven === true,
      reason: result.reason ?? (result.proven ? 'proven' : 'unproven'),
      framesUsed: result.framesUsed ?? 0,
      worstDivergenceUsd: result.worstDivergenceUsd ?? null,
    }
  } catch (error: any) {
    console.error(
      `[${input.label ?? 'WC'}] pre-watermark continuity rescue failed (payout stays blocked):`,
      error?.message ?? error,
    )
    return NOT_PROVEN('rescue_read_failed')
  }
}
