import { describe, expect, it } from 'vitest'
import { resolveWealthchartsEvidenceWindow } from '@/lib/wealthcharts-evidence-window'

const REQUEST = '2026-08-10T16:13:05.556Z'

const CYCLE_START = '1784937600000-0'
const CYCLE_END = '1786550400000-5'

const FLOOR_AFTER_CYCLE = '1785198155839-0'

function frozenWindow(overrides: Record<string, unknown> = {}) {
  return {
    startExclusive: CYCLE_START,
    endInclusive: CYCLE_END,
    startVerified: true,
    ingestPrefixVerified: true,
    riskResetVerified: true,
    riskResetPolicyVersion: 2,
    riskResetPolicyStatus: 'provider_confirmed',
    continuityFloorCursorAtFreeze: FLOOR_AFTER_CYCLE,
    ...overrides,
  }
}

function resolve(extra: Record<string, unknown> = {}) {
  return resolveWealthchartsEvidenceWindow({
    requestCreatedAt: REQUEST,
    firstCycle: false,
    frozenWindow: frozenWindow(),
    currentVerifiedPrefix: null,
    accountIngestLowerBound: null,
    ...extra,
  } as any)
}

describe('pre-watermark continuity rescue', () => {
  it('reproduces the bug: a pre-watermark cycle is refused with no proof', () => {
    const result = resolve()
    expect(result.startVerified).toBe(false)
    expect(result.source).toBe('unverified')
    expect(result.failureReason).toBe('frozen_retention_starts_after_cycle')
  })

  it('stays refused when the ledger proof is absent, null, or unproven', () => {
    for (const proof of [undefined, null, {}, { proven: false }]) {
      const result = resolve({ independentLedgerProof: proof })
      expect(result.startVerified).toBe(false)
      expect(result.failureReason).toBe('frozen_retention_starts_after_cycle')
    }
  })

  it('only an explicit boolean true rescues — never a truthy value', () => {
    for (const proof of [{ proven: 'true' }, { proven: 1 }, { proven: {} }]) {
      const result = resolve({ independentLedgerProof: proof as any })
      expect(result.startVerified).toBe(false)
    }
  })

  it('verifies the window when the ledger proof holds, and says so in the audit trail', () => {
    const result = resolve({ independentLedgerProof: { proven: true } })
    expect(result).toMatchObject({
      source: 'frozen_verified',
      startVerified: true,
      startExclusive: CYCLE_START,
      endInclusive: CYCLE_END,

      continuitySource: 'independent_ledger',
      failureReason: null,
    })
  })

  it('labels a normal stream-proved window as retention_floor, not as a rescue', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      frozenWindow: frozenWindow({ continuityFloorCursorAtFreeze: '1784000000000-0' }),
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
    } as any)
    expect(result.startVerified).toBe(true)
    expect(result.continuitySource).toBe('retention_floor')
  })
})

describe('the rescue can never widen beyond one comparison', () => {
  it('cannot supply a MISSING cycle boundary', () => {

    const result = resolve({
      frozenWindow: frozenWindow({ startExclusive: '' }),
      independentLedgerProof: { proven: true },
    })
    expect(result.startVerified).toBe(false)
  })

  it('cannot rescue a window that was never frozen (later_cycle_cursor_not_frozen)', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      frozenWindow: null,
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
      independentLedgerProof: { proven: true },
    } as any)
    expect(result.startVerified).toBe(false)
    expect(result.failureReason).toBe('later_cycle_cursor_not_frozen')
  })

  it('DOES substitute the frozen ingest-prefix flag — deliberately', () => {

    const result = resolve({
      frozenWindow: frozenWindow({ ingestPrefixVerified: false }),
      independentLedgerProof: { proven: true },
    })
    expect(result.startVerified).toBe(true)
    expect(result.continuitySource).toBe('independent_ledger')
  })

  it('still refuses a false prefix flag when there is NO ledger proof', () => {
    const result = resolve({ frozenWindow: frozenWindow({ ingestPrefixVerified: false }) })
    expect(result.startVerified).toBe(false)
  })

  it('cannot substitute the frozen start flag', () => {
    const result = resolve({
      frozenWindow: frozenWindow({ startVerified: false }),
      independentLedgerProof: { proven: true },
    })
    expect(result.startVerified).toBe(false)
  })

  it('cannot rescue a backwards window', () => {
    const result = resolve({
      frozenWindow: frozenWindow({ startExclusive: CYCLE_END, endInclusive: CYCLE_START }),
      independentLedgerProof: { proven: true },
    })
    expect(result.startVerified).toBe(false)
  })

  it('does not manufacture a risk-reset policy the frozen window never had', () => {

    const result = resolve({
      frozenWindow: frozenWindow({
        riskResetPolicyStatus: 'unverified',
        riskResetPolicyVersion: 2,
      }),
      independentLedgerProof: { proven: true },
    })
    expect(result.riskResetPolicySatisfied).toBe(false)
  })
})
