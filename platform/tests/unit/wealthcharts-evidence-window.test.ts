import { describe, expect, it } from 'vitest'
import {
  resolveWealthchartsEvidenceWindow,
  wealthchartsCursorAtEndOfInstant,
} from '@/lib/wealthcharts-evidence-window'

const REQUEST = '2026-07-14T16:13:05.556Z'
const REQUEST_CUTOFF = '1784045585556-18446744073709551615'
const ADDED = {
  cursor: '1782954643293-0',
  observedAt: '2026-07-02T01:10:43.293Z',
  source: 'provider_account_added_event' as const,
}

describe('WealthCharts evidence-window recovery', () => {
  it('constructs an inclusive Redis cutoff for every sequence in the request millisecond', () => {
    expect(wealthchartsCursorAtEndOfInstant(REQUEST)).toBe(REQUEST_CUTOFF)
    expect(wealthchartsCursorAtEndOfInstant('not-a-date')).toBeNull()
  })

  it('prefers a request-time frozen verified window', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      frozenWindow: {
        startExclusive: ADDED.cursor,
        endInclusive: '1784045585000-2',
        startVerified: true,
        ingestPrefixVerified: true,
        riskResetVerified: true,
        retainedFirstCursorAtFreeze: ADDED.cursor,
      },
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
    })

    expect(result).toMatchObject({
      source: 'frozen_verified',
      startExclusive: ADDED.cursor,
      endInclusive: '1784045585000-2',
      retainedFirstCursorAtProof: ADDED.cursor,
      startVerified: true,
      ingestPrefixVerified: true,
      riskResetVerified: true,
    })
  })

  it('recovers a legacy first cycle from provider-added proof and a current complete prefix', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1782954643293-0',
      },
      accountIngestLowerBound: ADDED,
    })

    expect(result).toMatchObject({
      source: 'recovered_first_cycle',
      startExclusive: ADDED.cursor,
      endInclusive: REQUEST_CUTOFF,
      retainedFirstCursorAtProof: '1782954643293-0',
      startVerified: true,
      ingestPrefixVerified: true,
      riskResetVerified: true,
      failureReason: null,
    })
  })

  it('does not recover before the complete prefix has advanced beyond the request', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: '1784045585556-0',
        retainedFirstCursor: '1782954643293-0',
      },
      accountIngestLowerBound: ADDED,
    })

    expect(result).toMatchObject({
      source: 'unverified',
      failureReason: 'current_verified_prefix_does_not_cover_request',
    })
  })

  it('requires an account-added lower bound for legacy recovery', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1782954643293-0',
      },
      accountIngestLowerBound: null,
    })

    expect(result.failureReason).toBe('provider_account_added_proof_missing')
  })

  it('never invents a later-cycle boundary from wall-clock time', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1782954643293-0',
      },
      accountIngestLowerBound: ADDED,
    })

    expect(result.failureReason).toBe('later_cycle_cursor_not_frozen')
  })

  it('keeps a legacy request cursor as an unverified read cutoff', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      legacyEndCursor: '1784045585000-2',
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1784500000000-0',
      },
      accountIngestLowerBound: null,
    })

    expect(result).toMatchObject({
      source: 'unverified',
      startExclusive: null,
      endInclusive: '1784045585000-2',
      ingestPrefixVerified: false,
      failureReason: 'later_cycle_cursor_not_frozen',
    })
  })

  it('does not trust an older frozen window that omitted its retention floor', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      frozenWindow: {
        startExclusive: ADDED.cursor,
        endInclusive: '1784045585000-2',
        startVerified: true,
        ingestPrefixVerified: true,
      },
    })

    expect(result).toMatchObject({
      source: 'unverified',
      endInclusive: '1784045585000-2',
      retainedFirstCursorAtProof: null,
      failureReason: 'frozen_retention_floor_missing',
    })
  })

  it('does not certify history Redis has already trimmed away', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1784500000000-0',
      },
      accountIngestLowerBound: ADDED,
    })

    expect(result).toMatchObject({
      source: 'unverified',
      failureReason: 'retained_stream_starts_after_account_added',
    })
  })

  it('retains the frozen read cutoff when trimmed history prevents certification', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      legacyEndCursor: '1784045585000-2',
      currentVerifiedPrefix: {
        cursor: '1784599538255-0',
        retainedFirstCursor: '1784500000000-0',
      },
      accountIngestLowerBound: ADDED,
    })

    expect(result.endInclusive).toBe('1784045585000-2')
    expect(result.ingestPrefixVerified).toBe(false)
    expect(result.failureReason).toBe('retained_stream_starts_after_account_added')
  })

  it('preserves Phase-B compatibility for a typed legacy transport-accepted predecessor without inventing proof', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      frozenWindow: {
        startExclusive: ADDED.cursor,
        endInclusive: '1784045585000-2',
        startVerified: true,
        ingestPrefixVerified: true,
        retainedFirstCursorAtFreeze: ADDED.cursor,
        riskResetPolicyVersion: 1,
        riskResetPolicyStatus: 'legacy_transport_accepted',
        riskResetPolicySatisfied: true,
        riskResetVerified: false,
      },
    })

    expect(result).toMatchObject({
      source: 'frozen_verified',
      riskResetPolicyVersion: 1,
      riskResetPolicyStatus: 'legacy_transport_accepted',
      riskResetPolicySatisfied: true,
      riskResetVerified: false,
    })
  })

  it('retains typed legacy ledger proof without rewriting it as v2', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      frozenWindow: {
        startExclusive: ADDED.cursor,
        endInclusive: '1784045585000-2',
        startVerified: true,
        ingestPrefixVerified: true,
        retainedFirstCursorAtFreeze: ADDED.cursor,
        riskResetPolicyVersion: 1,
        riskResetPolicyStatus: 'legacy_ledger_confirmed',
        riskResetPolicySatisfied: true,
        riskResetVerified: true,
      },
    })

    expect(result).toMatchObject({
      source: 'frozen_verified',
      riskResetPolicyVersion: 1,
      riskResetPolicyStatus: 'legacy_ledger_confirmed',
      riskResetPolicySatisfied: true,
      riskResetVerified: true,
    })
  })
})
