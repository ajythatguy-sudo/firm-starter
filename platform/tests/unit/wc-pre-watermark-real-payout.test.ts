import { describe, expect, it } from 'vitest'
import { resolveWealthchartsEvidenceWindow } from '@/lib/wealthcharts-evidence-window'

const REAL = {
  cycleStart: '1785169892608-0',
  cycleEnd:   '1787267337922-0',
  floor:      '1785198155839-0',
}

function resolveReal(extra: Record<string, unknown> = {}) {
  return resolveWealthchartsEvidenceWindow({
    requestCreatedAt: '2026-08-20T23:08:59.343Z',
    firstCycle: false,
    frozenWindow: {
      startExclusive: REAL.cycleStart,
      endInclusive: REAL.cycleEnd,
      startVerified: true,
      ingestPrefixVerified: false,
      riskResetVerified: true,
      riskResetPolicyVersion: 2,
      riskResetPolicyStatus: 'provider_confirmed',
      continuityFloorCursorAtFreeze: REAL.floor,
    },
    currentVerifiedPrefix: null,
    accountIngestLowerBound: null,
    ...extra,
  } as any)
}

describe('the real $507 payout that would have stalled at evaluation', () => {
  it('is refused without a ledger proof, and names a RESCUABLE reason', () => {
    const r = resolveReal()
    expect(r.startVerified).toBe(false)

    expect(['frozen_retention_starts_after_cycle', 'frozen_retention_floor_missing'])
      .toContain(r.failureReason)
  })

  it('IS rescued once the ledger proof holds — the whole point', () => {
    const r = resolveReal({ independentLedgerProof: { proven: true } })
    expect(r).toMatchObject({
      startVerified: true,
      source: 'frozen_verified',
      startExclusive: REAL.cycleStart,
      endInclusive: REAL.cycleEnd,
      continuitySource: 'independent_ledger',
      failureReason: null,
    })
  })

  it('stays refused when the ledger proof does NOT hold', () => {
    expect(resolveReal({ independentLedgerProof: { proven: false } }).startVerified).toBe(false)
  })

  it('still refuses to invent a boundary even with a ledger proof', () => {
    const r = resolveReal({
      frozenWindow: { startExclusive: '', endInclusive: REAL.cycleEnd, startVerified: true },
      independentLedgerProof: { proven: true },
    })
    expect(r.startVerified).toBe(false)
  })
})
