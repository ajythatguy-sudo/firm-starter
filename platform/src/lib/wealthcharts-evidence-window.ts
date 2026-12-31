const MAX_REDIS_STREAM_SEQUENCE = '18446744073709551615'

interface RedisCursorParts {
  milliseconds: string
  sequence: string
}

function parseCursor(value: unknown): RedisCursorParts | null {
  const match = /^(\d+)-(\d+)$/.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    milliseconds: match[1].replace(/^0+(?=\d)/, ''),
    sequence: match[2].replace(/^0+(?=\d)/, ''),
  }
}

function compareUnsigned(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  return left === right ? 0 : left < right ? -1 : 1
}

export function compareWealthchartsEvidenceCursors(left: string, right: string): number | null {
  const leftParts = parseCursor(left)
  const rightParts = parseCursor(right)
  if (!leftParts || !rightParts) return null
  const millisecondOrder = compareUnsigned(leftParts.milliseconds, rightParts.milliseconds)
  return millisecondOrder !== 0
    ? millisecondOrder
    : compareUnsigned(leftParts.sequence, rightParts.sequence)
}

export function wealthchartsCursorAtEndOfInstant(iso: string): string | null {
  const epoch = Date.parse(iso)
  if (!Number.isFinite(epoch) || epoch < 0) return null
  return `${Math.trunc(epoch)}-${MAX_REDIS_STREAM_SEQUENCE}`
}

export type WealthchartsEvidenceWindowSource =
  | 'frozen_verified'
  | 'recovered_first_cycle'
  | 'unverified'

export type WealthchartsRiskResetPolicyStatus =
  | 'first_cycle_not_required'
  | 'provider_confirmed'
  | 'not_applicable_unobservable'
  | 'legacy_ledger_confirmed'
  | 'legacy_transport_accepted'
  | 'unverified'

export interface WealthchartsEvidenceWindowResolution {
  startExclusive: string | null
  endInclusive: string | null

  retainedFirstCursorAtProof: string | null
  startVerified: boolean
  ingestPrefixVerified: boolean
  riskResetPolicyVersion: 1 | 2
  riskResetPolicyStatus: WealthchartsRiskResetPolicyStatus
  riskResetPolicySatisfied: boolean

  riskResetVerified: boolean
  source: WealthchartsEvidenceWindowSource

  continuitySource: 'retention_floor' | 'checkpoint_or_watermark' | 'independent_ledger' | null
  failureReason: string | null
}

export interface WealthchartsAccountIngestProof {
  cursor: string
  observedAt: string
  source: 'provider_account_added_event'
}

export interface WealthchartsEvidenceCheckpointInput {

  verifiedFromCursor: string

  verifiedThroughCursor: string
}

export function wealthchartsContinuityProvesWindow(
  checkpoint: WealthchartsEvidenceCheckpointInput | null | undefined,
  startCursor: string,
  endCursor: string,
  live: { watermark: string | null; prefix: string | null },
): { proven: boolean; floor: string | null; source: 'live' | 'checkpoint' | 'union' | null } {
  const cmp = compareWealthchartsEvidenceCursors
  const w = String(live.watermark ?? '').trim()
  const p = String(live.prefix ?? '').trim()
  const liveStart = w ? cmp(w, startCursor) : null
  const liveEnd = p ? cmp(p, endCursor) : null
  if (liveStart != null && liveStart <= 0 && liveEnd != null && liveEnd >= 0) {
    return { proven: true, floor: w, source: 'live' }
  }
  const from = String(checkpoint?.verifiedFromCursor ?? '').trim()
  const through = String(checkpoint?.verifiedThroughCursor ?? '').trim()
  if (!from || !through) return { proven: false, floor: null, source: null }
  const cpStart = cmp(from, startCursor)
  if (cpStart == null || cpStart > 0) return { proven: false, floor: null, source: null }
  const cpEnd = cmp(through, endCursor)
  if (cpEnd != null && cpEnd >= 0) {
    return { proven: true, floor: from, source: 'checkpoint' }
  }
  const overlap = w ? cmp(w, through) : null
  if (overlap != null && overlap <= 0 && liveEnd != null && liveEnd >= 0) {
    return { proven: true, floor: from, source: 'union' }
  }
  return { proven: false, floor: null, source: null }
}

interface ResolveWealthchartsEvidenceWindowInput {
  frozenWindow?: any
  legacyEndCursor?: unknown
  requestCreatedAt: string
  firstCycle: boolean
  currentVerifiedPrefix?: {
    cursor: string
    verifiedAt?: string
    retainedFirstCursor?: string | null

    continuousSinceCursor?: string | null
  } | null
  accountIngestLowerBound?: WealthchartsAccountIngestProof | null

  accountCheckpoint?: WealthchartsEvidenceCheckpointInput | null

  independentLedgerProof?: { proven?: boolean } | null
}

function unverified(
  reason: string,
  readEndInclusive: string | null = null,
): WealthchartsEvidenceWindowResolution {
  return {
    startExclusive: null,

    endInclusive: readEndInclusive,
    retainedFirstCursorAtProof: null,
    startVerified: false,
    ingestPrefixVerified: false,
    riskResetPolicyVersion: 2,
    riskResetPolicyStatus: 'unverified',
    riskResetPolicySatisfied: false,
    riskResetVerified: false,
    source: 'unverified',
    continuitySource: null,
    failureReason: reason,
  }
}

export function resolveWealthchartsEvidenceWindow(
  input: ResolveWealthchartsEvidenceWindowInput,
): WealthchartsEvidenceWindowResolution {
  const requestCutoff = wealthchartsCursorAtEndOfInstant(input.requestCreatedAt)
  if (!requestCutoff) return unverified('invalid_request_timestamp')

  const frozen = input.frozenWindow && typeof input.frozenWindow === 'object'
    ? input.frozenWindow
    : null

  const frozenSaysFirstCycle = Boolean(
    frozen
    && frozen.startProof != null
    && String(frozen.startExclusive ?? '').trim() === '',
  )
  const firstCycle = input.firstCycle || frozenSaysFirstCycle
  const frozenPolicyStatus: WealthchartsRiskResetPolicyStatus = firstCycle
    ? 'first_cycle_not_required'
    : frozen?.riskResetPolicyVersion === 2
      && (
        frozen?.riskResetPolicyStatus === 'provider_confirmed'
        || frozen?.riskResetPolicyStatus === 'not_applicable_unobservable'
      )
      ? frozen.riskResetPolicyStatus
      : frozen?.riskResetPolicyVersion === 1
        && (
          frozen?.riskResetPolicyStatus === 'legacy_ledger_confirmed'
          || frozen?.riskResetPolicyStatus === 'legacy_transport_accepted'
        )
        ? frozen.riskResetPolicyStatus
      : 'unverified'
  const frozenPolicySatisfied = firstCycle
    || frozenPolicyStatus === 'provider_confirmed'
    || frozenPolicyStatus === 'not_applicable_unobservable'
    || frozenPolicyStatus === 'legacy_ledger_confirmed'
    || frozenPolicyStatus === 'legacy_transport_accepted'
  const frozenEnd = String(
    frozen?.endInclusive ?? input.legacyEndCursor ?? '',
  ).trim()

  const frozenStartRaw = String(frozen?.startExclusive ?? '').trim()
  const frozenStart = frozenStartRaw
    || (firstCycle ? String(frozen?.startProof?.cursor ?? '').trim() : '')
  const liveAdded = input.accountIngestLowerBound
  const firstCycleStart = frozenStart
    || (firstCycle ? String(liveAdded?.cursor ?? '').trim() : '')
  const unverifiedReadEnd = parseCursor(frozenEnd) ? frozenEnd : null
  const fail = (reason: string) => unverified(reason, unverifiedReadEnd)

  let frozenRetainedFirst = String(
    frozen?.continuityFloorCursorAtFreeze
      ?? frozen?.retainedFirstCursorAtFreeze
      ?? '',
  ).trim()

  const frozenWindowBounded = Boolean(
    parseCursor(frozenEnd)
    && frozen?.startVerified === true
    && parseCursor(firstCycleStart)
    && compareWealthchartsEvidenceCursors(firstCycleStart, frozenEnd)! < 0,
  )
  const frozenWindowOtherwiseVerified = Boolean(
    frozenWindowBounded && frozen?.ingestPrefixVerified === true,
  )
  let frozenRetentionOrder = compareWealthchartsEvidenceCursors(
    frozenRetainedFirst,
    firstCycleStart,
  )
  let frozenPrefixProvenByLedger = false
  let frozenContinuitySource: WealthchartsEvidenceWindowResolution['continuitySource'] =
    frozenRetentionOrder != null && frozenRetentionOrder <= 0 ? 'retention_floor' : null

  if (
    frozenWindowOtherwiseVerified
    && (frozenRetentionOrder == null || frozenRetentionOrder > 0)
  ) {
    const liveWatermark = String(input.currentVerifiedPrefix?.continuousSinceCursor ?? '').trim()
    const livePrefix = String(input.currentVerifiedPrefix?.cursor ?? '').trim()

    const rescue = wealthchartsContinuityProvesWindow(
      input.accountCheckpoint ?? null,
      firstCycleStart,
      frozenEnd,
      { watermark: liveWatermark || null, prefix: livePrefix || null },
    )
    if (rescue.proven) {
      frozenRetentionOrder = -1
      frozenContinuitySource = 'checkpoint_or_watermark'
      if (rescue.floor && !parseCursor(frozenRetainedFirst)) {
        frozenRetainedFirst = rescue.floor
      }
    }
  }

  if (
    frozenWindowBounded
    && (frozenRetentionOrder == null || frozenRetentionOrder > 0)
    && input.independentLedgerProof?.proven === true
  ) {
    frozenRetentionOrder = -1
    frozenContinuitySource = 'independent_ledger'
    frozenPrefixProvenByLedger = true
  }

  if (
    (frozenWindowOtherwiseVerified || (frozenWindowBounded && frozenPrefixProvenByLedger))
    && frozenRetentionOrder != null
    && frozenRetentionOrder <= 0
  ) {
    return {
      startExclusive: firstCycleStart,
      endInclusive: frozenEnd,
      retainedFirstCursorAtProof: frozenRetainedFirst,
      startVerified: true,
      ingestPrefixVerified: true,
      riskResetPolicyVersion: (
        frozenPolicyStatus === 'legacy_ledger_confirmed'
        || frozenPolicyStatus === 'legacy_transport_accepted'
      ) ? 1 : 2,
      riskResetPolicyStatus: frozenPolicyStatus,
      riskResetPolicySatisfied: frozenPolicySatisfied,
      riskResetVerified: firstCycle
        || (
          (
            frozenPolicyStatus === 'provider_confirmed'
            || frozenPolicyStatus === 'legacy_ledger_confirmed'
          )
          && frozen?.riskResetVerified === true
        ),
      source: 'frozen_verified',
      continuitySource: frozenContinuitySource,
      failureReason: null,
    }
  }

  const frozenContinuityFailure = frozenWindowBounded
    ? frozenRetentionOrder == null
      ? 'frozen_retention_floor_missing'
      : 'frozen_retention_starts_after_cycle'
    : null
  if (!firstCycle) {
    return fail(frozenContinuityFailure ?? 'later_cycle_cursor_not_frozen')
  }
  if (!liveAdded || liveAdded.source !== 'provider_account_added_event') {
    return fail('provider_account_added_proof_missing')
  }
  if (!parseCursor(liveAdded.cursor)) return fail('provider_account_added_cursor_invalid')
  const addedObservedAt = Date.parse(liveAdded.observedAt)
  const requestEpoch = Date.parse(input.requestCreatedAt)
  if (!Number.isFinite(addedObservedAt) || addedObservedAt > requestEpoch) {
    return fail('provider_account_added_after_request')
  }
  const addedBeforeRequest = compareWealthchartsEvidenceCursors(
    liveAdded.cursor,
    requestCutoff,
  )
  if (addedBeforeRequest == null || addedBeforeRequest >= 0) {
    return fail('provider_account_added_cursor_after_request')
  }

  const currentPrefix = String(input.currentVerifiedPrefix?.cursor ?? '').trim()
  const prefixBeyondRequest = compareWealthchartsEvidenceCursors(
    currentPrefix,
    requestCutoff,
  )

  const retainedFirstCursor = String(
    input.currentVerifiedPrefix?.continuousSinceCursor
      ?? input.currentVerifiedPrefix?.retainedFirstCursor
      ?? '',
  ).trim()

  const recovery = wealthchartsContinuityProvesWindow(
    input.accountCheckpoint ?? null,
    liveAdded.cursor,
    requestCutoff,
    { watermark: retainedFirstCursor || null, prefix: currentPrefix || null },
  )
  if (!recovery.proven) {

    if (prefixBeyondRequest == null || prefixBeyondRequest <= 0) {
      return fail('current_verified_prefix_does_not_cover_request')
    }
    return fail('retained_stream_starts_after_account_added')
  }

  return {
    startExclusive: liveAdded.cursor,
    endInclusive: requestCutoff,
    retainedFirstCursorAtProof: recovery.floor,
    startVerified: true,
    ingestPrefixVerified: true,
    riskResetPolicyVersion: 2,
    riskResetPolicyStatus: 'first_cycle_not_required',
    riskResetPolicySatisfied: true,
    riskResetVerified: true,
    source: 'recovered_first_cycle',

    continuitySource: 'checkpoint_or_watermark',
    failureReason: null,
  }
}
