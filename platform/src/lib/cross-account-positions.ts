import { createHash } from 'node:crypto'

import {
  getAccountsByUserId,
  getWealthchartsAccountEvidenceCheckpoint,
  getWealthchartsAccountIngestLowerBound,
  getWealthchartsFillsInWindow,
  getWealthchartsUnresolvedQuarantineGapCount,
  getTradeseaFillsInWindow,
  getLatestTradeseaFillsIngestWatermark,
} from './db'
import * as volumetrica from './volumetrica'
import {
  compareWealthchartsEvidenceCursors,
  wealthchartsContinuityProvesWindow,
} from './wealthcharts-evidence-window'
import { scanWealthchartsProviderTradeIntervals } from './wealthcharts-trade-history-scanner'
import type { PositionInterval } from './payout-conduct-checks'

const FILL_PREWINDOW_LOOKBACK_MS = 3 * 86400000

const DEEPCHARTS_REQUEST_PROOF_MAX_INTERVALS = 10_000
const DEEPCHARTS_REQUEST_PROOF_MAX_CAPTURE_LATENCY_MS = 5 * 60_000

export const FILL_WINDOW_READER_LIMIT = 5000

export const WC_FILL_WINDOW_READER_LIMIT = 100_000

const SIBLING_SCAN_BUDGET_MS = 120_000

const SIBLING_SCAN_CONCURRENCY = 3

const SIBLING_ACCOUNT_TIMEOUT_MS = 80_000

const POST_WINDOW_ROW_SLACK_MS = 48 * 3600_000

export function walkEndForFills(fills: Array<{ fillTime: string }>, windowEndIso: string): string {
  if (fills.length >= FILL_WINDOW_READER_LIMIT && fills.length > 0) {
    return fills[fills.length - 1].fillTime
  }
  return windowEndIso
}

export interface WcSiblingEvidenceBoundary {
  endCursor: string
  retainedFirstCursor: string | null
  source: 'eval_time_ingest_state'
}

export interface FrozenWcSiblingEvidenceBoundary {
  endCursor: string
  retainedFirstCursor: string | null
  source: 'frozen_sibling_request_cursor'
}

export function resolveFrozenWcSiblingBoundary(
  value: unknown,
  payoutCreatedAt: string,
): FrozenWcSiblingEvidenceBoundary | null {
  if (
    value == null
    || typeof value !== 'object'
    || Array.isArray(value)
  ) return null
  const boundary = value as Record<string, unknown>
  const requestBoundary = canonicalIso(
    boundary.requestBoundaryCreatedAt,
  )
  const expectedBoundary = canonicalIso(payoutCreatedAt)
  const verifiedAt = canonicalIso(boundary.verifiedAt)
  const endCursor =
    typeof boundary.endCursor === 'string'
      ? boundary.endCursor.trim()
      : ''
  if (
    boundary.ingestPrefixVerified !== true
    || !requestBoundary
    || requestBoundary !== expectedBoundary
    || !verifiedAt
    || Date.parse(verifiedAt) < Date.parse(requestBoundary)
    || Date.parse(verifiedAt) - Date.parse(requestBoundary)
      > DEEPCHARTS_REQUEST_PROOF_MAX_CAPTURE_LATENCY_MS
    || !endCursor
    || compareWealthchartsEvidenceCursors(endCursor, endCursor) == null
  ) return null
  const continuous =
    typeof boundary.continuousSinceCursorAtProof === 'string'
      ? boundary.continuousSinceCursorAtProof.trim()
      : ''
  const retained =
    typeof boundary.retainedFirstCursorAtProof === 'string'
      ? boundary.retainedFirstCursorAtProof.trim()
      : ''
  const floor = continuous || retained || null
  if (floor != null) {
    const floorOrder =
      compareWealthchartsEvidenceCursors(floor, endCursor)
    if (floorOrder == null || floorOrder > 0) return null
  }
  return {
    endCursor,
    retainedFirstCursor: floor,
    source: 'frozen_sibling_request_cursor',
  }
}

export function resolveEvalTimeWcSiblingBoundary(
  ingestState: {
    cursor: string
    retainedFirstCursor: string | null
    continuousSinceCursor?: string | null
  } | null,
  windowEndIso: string,
): WcSiblingEvidenceBoundary | null {
  if (!ingestState) return null
  const cursor = String(ingestState.cursor ?? '').trim()
  const cursorMs = Number(cursor.split('-')[0])
  if (!cursor || !Number.isFinite(cursorMs)) return null
  const windowEndMs = Date.parse(windowEndIso)
  if (!Number.isFinite(windowEndMs) || cursorMs < windowEndMs) return null
  const continuityFloor = String(ingestState.continuousSinceCursor ?? '').trim()
  return {
    endCursor: cursor,
    retainedFirstCursor: continuityFloor || (ingestState.retainedFirstCursor ?? null),
    source: 'eval_time_ingest_state',
  }
}

export interface SiblingFetchResult {
  intervals: PositionInterval[]

  accountsConsidered: number

  accountsAttempted: number

  accountsScanned: number

  accountsReused: number

  accountsWithPositions: number

  blockingFailures: Array<{ accountId: string; reason: string }>

  excluded: Array<{ accountId: string; reason: string }>

  skipped: Array<{ accountId: string; reason: string }>

  complete: boolean

  evidenceReceipt: SiblingScanEvidenceReceipt | null
}

export const SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION = 1 as const

export interface SiblingScanExpectedIdentity {
  accountId: string
  identityKey: string | null
  provider: string | null
  volumetricaAccountId: string | null
  externalAccountId: string | null
}

export interface SiblingScanCompleteAccountProof {
  accountId: string
  identityKey: string
  proofGeneration: number
  intervals: PositionInterval[]
}

export interface LegacyDeepchartsSiblingHistoryGapProof {
  accountId: string
  identityKey: string
  proofGeneration: number
  volumetricaAccountId: string
  siblingCreatedAt: string
  requestBoundaryIso: string
  cycleAnchorState: 'missing' | 'invalid'
  cycleStartedAtRaw: string | null
  frozenRequestEvidencePresent: false
  accountPositionsFieldPresent: true
  requestTimeOpenPositionCount: 0
  historicalTradesFetchSucceeded: true
  historyReadStartIso: string
  historyReadEndIso: string
  historicalTradeCount: number
  invalidHistoricalTradeCount: 0
  retainedRequestWindowIntervalCount: 0
}

export interface SiblingScanEvidenceReceipt {
  v: typeof SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION
  source: 'server_sibling_scanner'
  binding: {
    payoutId: string
    userId: string
    evaluatedAccountId: string
    requestCreatedAt: string
    windowStartIso: string
    windowEndIso: string
    evalGeneration: number
  }
  universeSource: 'frozen_submission' | 'legacy_unfrozen'
  expectedAccounts: SiblingScanExpectedIdentity[]
  completeAccountProofs: SiblingScanCompleteAccountProof[]

  legacyDeepchartsHistoryGapProofs?:
    LegacyDeepchartsSiblingHistoryGapProof[]

  observedPositiveIntervals?: PositionInterval[]
  attemptedAccountIds: string[]
  scannedAccountIds: string[]
  reusedAccountIds: string[]
  blockingFailures: Array<{ accountId: string; reason: string }>
  excluded: Array<{ accountId: string; reason: string }>
  rotationOffset: number
  complete: boolean
}

type SiblingIdentityLike = {
  id: string
  provider?: string | null
  volumetricaAccountId?: string | null
  externalAccountId?: string | null
  createdAt?: string | null
}

function siblingIdentityKey(account: SiblingIdentityLike): string {
  return JSON.stringify([
    String(account.id ?? '').trim(),
    String(account.provider ?? '').trim().toLowerCase(),
    String(account.volumetricaAccountId ?? '').trim(),
    String(account.externalAccountId ?? '').trim(),
    String(account.createdAt ?? '').trim(),
  ])
}

function isReusablePositionInterval(
  value: unknown,
  accountId: string,
): value is PositionInterval {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const interval = value as Record<string, unknown>
  return interval.accountId === accountId
    && typeof interval.symbol === 'string'
    && interval.symbol.trim().length > 0
    && (interval.side === 'BUY' || interval.side === 'SELL')
    && Number.isFinite(Number(interval.quantity))
    && Number(interval.quantity) > 0
    && typeof interval.openedAt === 'string'
    && Number.isFinite(Date.parse(interval.openedAt))
    && typeof interval.closedAt === 'string'
    && Number.isFinite(Date.parse(interval.closedAt))
    && Date.parse(interval.closedAt) >= Date.parse(interval.openedAt)
}

function parseReusableSiblingProofs(input: {
  value: unknown
  payoutId: string
  userId: string
  evaluatedAccountId: string
  requestCreatedAt: string
  windowStartIso: string
  windowEndIso: string
  evalGeneration: number
}): Map<string, SiblingScanCompleteAccountProof> {
  const receipt =
    input.value != null
    && typeof input.value === 'object'
    && !Array.isArray(input.value)
      ? input.value as Record<string, unknown>
      : null
  const binding =
    receipt?.binding != null
    && typeof receipt.binding === 'object'
    && !Array.isArray(receipt.binding)
      ? receipt.binding as Record<string, unknown>
      : null
  if (
    receipt?.v !== SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION
    || receipt?.source !== 'server_sibling_scanner'
    || binding?.payoutId !== input.payoutId
    || binding?.userId !== input.userId
    || binding?.evaluatedAccountId !== input.evaluatedAccountId
    || binding?.requestCreatedAt !== input.requestCreatedAt
    || binding?.windowStartIso !== input.windowStartIso
    || binding?.windowEndIso !== input.windowEndIso
    || !Number.isInteger(binding?.evalGeneration)
    || Number(binding?.evalGeneration) >= input.evalGeneration
    || !Array.isArray(receipt?.completeAccountProofs)
    || !Array.isArray(receipt?.expectedAccounts)
  ) {
    return new Map()
  }

  const expectedIdentityById = new Map<string, string>()
  for (const rawExpected of receipt.expectedAccounts) {
    if (
      rawExpected == null
      || typeof rawExpected !== 'object'
      || Array.isArray(rawExpected)
    ) continue
    const expected = rawExpected as Record<string, unknown>
    if (
      typeof expected.accountId === 'string'
      && typeof expected.identityKey === 'string'
    ) {
      expectedIdentityById.set(expected.accountId, expected.identityKey)
    }
  }

  const proofs = new Map<string, SiblingScanCompleteAccountProof>()
  for (const rawProof of receipt.completeAccountProofs) {
    if (
      rawProof == null
      || typeof rawProof !== 'object'
      || Array.isArray(rawProof)
    ) continue
    const proof = rawProof as Record<string, unknown>
    const accountId =
      typeof proof.accountId === 'string' ? proof.accountId.trim() : ''
    const identityKey =
      typeof proof.identityKey === 'string' ? proof.identityKey : ''
    const proofGeneration = Number(proof.proofGeneration)
    if (
      !accountId
      || !identityKey
      || expectedIdentityById.get(accountId) !== identityKey
      || !Number.isInteger(proofGeneration)
      || proofGeneration < 1
      || proofGeneration >= input.evalGeneration
      || !Array.isArray(proof.intervals)
      || !proof.intervals.every(interval =>
        isReusablePositionInterval(interval, accountId)
      )
    ) continue
    proofs.set(accountId, {
      accountId,
      identityKey,
      proofGeneration,
      intervals: proof.intervals as PositionInterval[],
    })
  }
  return proofs
}

function parseRetainedPositiveSiblingIntervals(input: {
  value: unknown
  payoutId: string
  userId: string
  evaluatedAccountId: string
  requestCreatedAt: string
  windowStartIso: string
  windowEndIso: string
  evalGeneration: number
}): { intervals: PositionInterval[]; malformed: boolean } {
  const receipt =
    input.value != null
    && typeof input.value === 'object'
    && !Array.isArray(input.value)
      ? input.value as Record<string, unknown>
      : null
  const binding =
    receipt?.binding != null
    && typeof receipt.binding === 'object'
    && !Array.isArray(receipt.binding)
      ? receipt.binding as Record<string, unknown>
      : null
  const bound =
    receipt?.v === SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION
    && receipt?.source === 'server_sibling_scanner'
    && binding?.payoutId === input.payoutId
    && binding?.userId === input.userId
    && binding?.evaluatedAccountId === input.evaluatedAccountId
    && binding?.requestCreatedAt === input.requestCreatedAt
    && binding?.windowStartIso === input.windowStartIso
    && binding?.windowEndIso === input.windowEndIso
    && Number.isInteger(binding?.evalGeneration)
    && Number(binding?.evalGeneration) < input.evalGeneration
  if (!bound) return { intervals: [], malformed: false }

  if (receipt?.observedPositiveIntervals == null) {
    return { intervals: [], malformed: false }
  }
  if (
    !Array.isArray(receipt.observedPositiveIntervals)
    || !Array.isArray(receipt.expectedAccounts)
  ) return { intervals: [], malformed: true }
  const expectedIds = new Set<string>()
  for (const raw of receipt.expectedAccounts) {
    if (
      raw == null
      || typeof raw !== 'object'
      || Array.isArray(raw)
      || typeof (raw as any).accountId !== 'string'
    ) return { intervals: [], malformed: true }
    expectedIds.add(String((raw as any).accountId))
  }
  const intervals: PositionInterval[] = []
  for (const interval of receipt.observedPositiveIntervals) {
    const accountId =
      interval != null && typeof interval === 'object'
        ? String((interval as any).accountId ?? '')
        : ''
    if (
      !expectedIds.has(accountId)
      || !isReusablePositionInterval(interval, accountId)
    ) return { intervals: [], malformed: true }
    intervals.push(interval as PositionInterval)
  }
  return { intervals, malformed: false }
}

function parseRetainedLegacySiblingIdentities(input: {
  value: unknown
  payoutId: string
  userId: string
  evaluatedAccountId: string
  requestCreatedAt: string
  windowStartIso: string
  windowEndIso: string
  evalGeneration: number
}): {
  accounts: Array<{
    id: string
    provider: string | null
    volumetricaAccountId: string | null
    externalAccountId: string | null
    status: null
    createdAt: string | null
    updatedAt: null
  }>
  malformed: boolean
} {
  const empty = { accounts: [], malformed: false }
  const receipt =
    input.value != null
    && typeof input.value === 'object'
    && !Array.isArray(input.value)
      ? input.value as Record<string, unknown>
      : null
  if (!receipt) return empty
  const binding =
    receipt.binding != null
    && typeof receipt.binding === 'object'
    && !Array.isArray(receipt.binding)
      ? receipt.binding as Record<string, unknown>
      : null
  const targetsThisRun =
    receipt.v === SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION
    && receipt.source === 'server_sibling_scanner'
    && receipt.universeSource === 'legacy_unfrozen'
    && binding?.payoutId === input.payoutId
    && binding?.userId === input.userId
    && binding?.evaluatedAccountId === input.evaluatedAccountId
    && binding?.requestCreatedAt === input.requestCreatedAt
    && binding?.windowStartIso === input.windowStartIso
    && binding?.windowEndIso === input.windowEndIso
    && Number.isInteger(binding?.evalGeneration)
    && Number(binding?.evalGeneration) < input.evalGeneration
  if (!targetsThisRun) return empty
  if (!Array.isArray(receipt.expectedAccounts)) {
    return { accounts: [], malformed: true }
  }

  const accounts: Array<{
    id: string
    provider: string | null
    volumetricaAccountId: string | null
    externalAccountId: string | null
    status: null
    createdAt: string | null
    updatedAt: null
  }> = []
  const seen = new Set<string>()
  for (const raw of receipt.expectedAccounts) {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { accounts: [], malformed: true }
    }
    const expected = raw as Record<string, unknown>
    const accountId =
      typeof expected.accountId === 'string'
        ? expected.accountId.trim()
        : ''
    const identityKey =
      typeof expected.identityKey === 'string'
        ? expected.identityKey
        : ''
    let identity: unknown
    try {
      identity = JSON.parse(identityKey)
    } catch {
      return { accounts: [], malformed: true }
    }
    if (
      !accountId
      || accountId === input.evaluatedAccountId
      || seen.has(accountId)
      || !Array.isArray(identity)
      || identity.length !== 5
      || identity.some(value => typeof value !== 'string')
    ) {
      return { accounts: [], malformed: true }
    }
    const [
      identityAccountId,
      identityProvider,
      identityVolumetricaId,
      identityExternalId,
      identityCreatedAt,
    ] = identity as string[]
    const provider =
      typeof expected.provider === 'string'
        ? expected.provider.trim().toLowerCase()
        : ''
    const volumetricaAccountId =
      typeof expected.volumetricaAccountId === 'string'
        ? expected.volumetricaAccountId.trim()
        : ''
    const externalAccountId =
      typeof expected.externalAccountId === 'string'
        ? expected.externalAccountId.trim()
        : ''
    if (
      identityAccountId !== accountId
      || identityProvider !== provider
      || identityVolumetricaId !== volumetricaAccountId
      || identityExternalId !== externalAccountId
      || (
        identityCreatedAt.length > 0
        && !Number.isFinite(Date.parse(identityCreatedAt))
      )
    ) {
      return { accounts: [], malformed: true }
    }
    seen.add(accountId)
    accounts.push({
      id: accountId,
      provider: provider || null,
      volumetricaAccountId: volumetricaAccountId || null,
      externalAccountId: externalAccountId || null,
      status: null,
      createdAt: identityCreatedAt || null,
      updatedAt: null,
    })
  }
  return { accounts, malformed: false }
}

export function rotateSiblingCandidatesForGeneration<
  T extends { id: string },
>(accounts: readonly T[], evalGeneration: number): T[] {
  if (accounts.length <= 1) return [...accounts]
  const generation = Number.isInteger(evalGeneration)
    ? Math.max(1, evalGeneration)
    : 1
  const offset = (generation - 1) % accounts.length
  return [...accounts.slice(offset), ...accounts.slice(0, offset)]
}

export interface FillLike {
  fillTime: string
  symbol?: string | null

  side?: string | null
  quantity?: number | null

  isClosing?: boolean | null
}

export function fillsToPositionIntervals(
  accountId: string,
  fills: FillLike[],
  windowEndIso: string,
): PositionInterval[] {
  const intervals: PositionInterval[] = []
  if (!Array.isArray(fills) || fills.length === 0) return intervals

  const bySymbol: Record<string, FillLike[]> = {}
  for (const f of fills) {
    const sym = (f.symbol ?? '').trim()
    if (!sym) continue
    ;(bySymbol[sym] = bySymbol[sym] || []).push(f)
  }

  for (const [symbol, rows] of Object.entries(bySymbol)) {
    const ordered = [...rows].sort(
      (a, b) => new Date(a.fillTime).getTime() - new Date(b.fillTime).getTime(),
    )
    let net = 0
    let openAt: string | null = null
    let maxAbs = 0
    let openSign = 0
    for (const f of ordered) {
      const qty = Math.abs(Number(f.quantity ?? 0))
      if (!Number.isFinite(qty) || qty === 0) continue
      const s = (f.side ?? '').trim().toUpperCase()
      const sign = s.startsWith('B') ? 1 : s.startsWith('S') ? -1 : 0
      if (sign === 0) continue

      if (f.isClosing === true) {
        if (net === 0) continue
        if (Math.sign(net) !== sign && qty > Math.abs(net)) {

          if (openAt != null && openSign !== 0) {
            intervals.push({
              accountId,
              symbol,
              side: openSign > 0 ? 'BUY' : 'SELL',
              quantity: maxAbs,
              openedAt: openAt,
              closedAt: f.fillTime,
            })
          }
          net = 0
          openAt = null
          openSign = 0
          maxAbs = 0
          continue
        }
      }

      const prevNet = net
      net = net + sign * qty
      if (prevNet === 0 && net !== 0) {

        openAt = f.fillTime
        openSign = Math.sign(net)
        maxAbs = Math.abs(net)
      } else if (prevNet !== 0 && net === 0) {

        if (openAt != null) {
          intervals.push({
            accountId,
            symbol,
            side: openSign > 0 ? 'BUY' : 'SELL',
            quantity: maxAbs,
            openedAt: openAt,
            closedAt: f.fillTime,
          })
        }
        openAt = null
        openSign = 0
        maxAbs = 0
      } else if (prevNet !== 0 && Math.sign(net) !== Math.sign(prevNet)) {

        if (openAt != null) {
          intervals.push({
            accountId,
            symbol,
            side: openSign > 0 ? 'BUY' : 'SELL',
            quantity: maxAbs,
            openedAt: openAt,
            closedAt: f.fillTime,
          })
        }
        openAt = f.fillTime
        openSign = Math.sign(net)
        maxAbs = Math.abs(net)
      } else if (net !== 0) {

        if (Math.abs(net) > maxAbs) maxAbs = Math.abs(net)
      }
    }

    if (openAt != null && openSign !== 0) {
      intervals.push({
        accountId,
        symbol,
        side: openSign > 0 ? 'BUY' : 'SELL',
        quantity: maxAbs,
        openedAt: openAt,
        closedAt: windowEndIso,
      })
    }
  }

  return intervals
}

function clipToWindow(
  intervals: PositionInterval[],
  windowStartMs: number,
  windowEndMs: number,
): PositionInterval[] {
  return intervals.filter(iv => {
    const o = iv.openedAt ? new Date(iv.openedAt).getTime() : NaN
    const c = iv.closedAt ? new Date(iv.closedAt).getTime() : NaN
    if (!Number.isFinite(o) || !Number.isFinite(c)) return false
    return c >= windowStartMs && o <= windowEndMs
  })
}

export interface DeepchartsPositionIntervalConversion {
  intervals: PositionInterval[]
  complete: boolean

  requestTimeOpenPositionProofVerified: boolean
  invalidRowCount: number
  invalidTimestampCount: number
  inexactTimestampCount: number
  invalidSymbolCount: number
  invalidSideCount: number
  invalidQuantityCount: number
}

export function deepchartsRowsToPositionIntervals(
  accountId: string,
  rows: ReadonlyArray<any>,
  opts: { requestTimeOpenPositionProofVerified?: boolean } = {},
): DeepchartsPositionIntervalConversion {
  const intervals: PositionInterval[] = []
  let invalidRowCount = 0
  let invalidTimestampCount = 0
  let inexactTimestampCount = 0
  let invalidSymbolCount = 0
  let invalidSideCount = 0
  let invalidQuantityCount = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const symbol = String(row?.symbol ?? '').trim()
    const rawSide = String(row?.side ?? '').trim().toUpperCase()
    const side = rawSide === 'B' || rawSide === 'BUY' || rawSide === 'LONG'
      ? 'BUY'
      : rawSide === 'S' || rawSide === 'SELL' || rawSide === 'SHORT'
        ? 'SELL'
        : null
    const quantity = Number(row?.quantity)
    const openedMs = Date.parse(String(row?.openedAt ?? ''))
    const closedMs = Date.parse(String(row?.closedAt ?? ''))
    let invalid = false
    if (!symbol) {
      invalidSymbolCount++
      invalid = true
    }
    if (!side) {
      invalidSideCount++
      invalid = true
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      invalidQuantityCount++
      invalid = true
    }
    if (!Number.isFinite(openedMs) || !Number.isFinite(closedMs) || closedMs < openedMs) {
      invalidTimestampCount++
      invalid = true
    } else if (row?.openedAtPrecision !== 'exact' || row?.closedAtPrecision !== 'exact') {
      inexactTimestampCount++
      invalid = true
    }
    if (invalid) {
      invalidRowCount++
      continue
    }
    intervals.push({
      accountId,
      symbol,
      side,
      quantity: Math.abs(quantity),
      openedAt: new Date(openedMs).toISOString(),
      closedAt: new Date(closedMs).toISOString(),
    })
  }
  return {
    intervals,
    complete: invalidRowCount === 0 && opts.requestTimeOpenPositionProofVerified === true,
    requestTimeOpenPositionProofVerified: opts.requestTimeOpenPositionProofVerified === true,
    invalidRowCount,
    invalidTimestampCount,
    inexactTimestampCount,
    invalidSymbolCount,
    invalidSideCount,
    invalidQuantityCount,
  }
}

export const DEEPCHARTS_SIBLING_REQUEST_EVIDENCE_VERSION = 1 as const

export interface DeepchartsSiblingRequestEvidence {
  v: typeof DEEPCHARTS_SIBLING_REQUEST_EVIDENCE_VERSION
  source: 'payout_submit_deepcharts_sibling_capture'
  binding: {
    evaluatedAccountId: string
    siblingAccountId: string
    volumetricaAccountId: string
    siblingCreatedAt: string
    windowStartIso: string
    coveredThroughIso: string
  }
  capture: {
    accountPositionsFieldPresent: true
    historicalTradesFetchSucceeded: true
    historicalTradeCount: number
    invalidHistoricalTradeCount: 0
    stateFingerprint: string
    capturedAt: string
  }
  intervals: PositionInterval[]
}

export interface DeepchartsSiblingCaptureAccount {
  accountId: string
  provider: string | null
  volumetricaAccountId: string | null
  status: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface DeepchartsSiblingCaptureResult {
  proofs: DeepchartsSiblingRequestEvidence[]
  failures: Array<{ accountId: string; reason: string }>
  excluded: Array<{ accountId: string; reason: string }>
}

function canonicalIso(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

function parseDeepchartsOpenPositionIntervals(
  accountId: string,
  rawPositions: readonly any[],
  coveredThroughIso: string,
): { complete: true; intervals: PositionInterval[] }
  | { complete: false; intervals: PositionInterval[] } {
  const intervals: PositionInterval[] = []
  for (const position of rawPositions) {
    const rawQuantity = position?.quantity ?? position?.Quantity
    if (
      rawQuantity == null
      || (typeof rawQuantity === 'string' && rawQuantity.trim() === '')
    ) {
      return { complete: false, intervals: [] }
    }
    const quantity = Number(rawQuantity)
    if (!Number.isFinite(quantity)) {
      return { complete: false, intervals: [] }
    }
    if (quantity === 0) continue

    const bought = Number(position?.bought ?? position?.Bought)
    const sold = Number(position?.sold ?? position?.Sold)
    const net =
      Number.isFinite(bought) && Number.isFinite(sold) ? bought - sold : null
    const symbol = String(
      position?.symbolName ?? position?.SymbolName ?? '',
    ).trim()
    const openedAt = canonicalIso(
      position?.entryDateUtc ?? position?.EntryDateUtc,
    )
    const side = net != null && net !== 0
      ? (net > 0 ? 'BUY' : 'SELL')
      : quantity < 0
        ? 'SELL'
        : null
    const absoluteQuantity = Math.abs(net ?? quantity)
    if (
      !symbol
      || !openedAt
      || side == null
      || !Number.isFinite(absoluteQuantity)
      || absoluteQuantity <= 0
      || Date.parse(openedAt) > Date.parse(coveredThroughIso)
    ) {
      return { complete: false, intervals: [] }
    }
    intervals.push({
      accountId,
      symbol,
      side,
      quantity: absoluteQuantity,
      openedAt,
      closedAt: coveredThroughIso,
    })
  }
  return { complete: true, intervals }
}

function intervalIdentity(interval: PositionInterval): string {
  return JSON.stringify([
    interval.accountId,
    String(interval.symbol ?? ''),
    String(interval.side ?? ''),
    interval.quantity,
    String(interval.openedAt ?? ''),
  ])
}

function mergeDeepchartsRequestIntervals(
  historical: readonly PositionInterval[],
  openAtBoundary: readonly PositionInterval[],
): PositionInterval[] {
  const merged = new Map<string, PositionInterval>()
  for (const interval of historical) {
    merged.set(intervalIdentity(interval), interval)
  }
  for (const interval of openAtBoundary) {
    if (!merged.has(intervalIdentity(interval))) {
      merged.set(intervalIdentity(interval), interval)
    }
  }
  return Array.from(merged.values()).sort((left, right) =>
    Date.parse(String(left.openedAt ?? ''))
      - Date.parse(String(right.openedAt ?? ''))
    || String(left.symbol ?? '').localeCompare(String(right.symbol ?? ''))
    || String(left.side ?? '').localeCompare(String(right.side ?? '')))
}

function isTerminalSiblingBeforeWindow(
  account: Pick<DeepchartsSiblingCaptureAccount, 'status' | 'updatedAt'>,
  windowStartMs: number,
): boolean {
  const terminal = new Set([
    'failed', 'cancelled', 'disabled', 'upgraded', 'provisioning_failed',
  ])
  const updatedAtMs = Date.parse(String(account.updatedAt ?? ''))
  return terminal.has(String(account.status ?? '').trim().toLowerCase())
    && Number.isFinite(updatedAtMs)
    && updatedAtMs < windowStartMs
}

export async function captureDeepchartsSiblingRequestEvidence(input: {
  evaluatedAccountId: string
  windowStartIso: string

  requestBoundaryIso?: string
  accounts: readonly DeepchartsSiblingCaptureAccount[]
}): Promise<DeepchartsSiblingCaptureResult> {
  const result: DeepchartsSiblingCaptureResult = {
    proofs: [],
    failures: [],
    excluded: [],
  }
  const windowStartIso = canonicalIso(input.windowStartIso)
  const requestBoundaryIso = input.requestBoundaryIso == null
    ? null
    : canonicalIso(input.requestBoundaryIso)
  if (!windowStartIso || !input.evaluatedAccountId.trim()) {
    result.failures.push({ accountId: '*', reason: 'invalid_capture_binding' })
    return result
  }
  if (input.requestBoundaryIso != null && !requestBoundaryIso) {
    result.failures.push({
      accountId: '*',
      reason: 'invalid_request_boundary',
    })
    return result
  }
  const windowStartMs = Date.parse(windowStartIso)
  const symbolMap = await volumetrica.getSymbolMap().catch(() => null)
  if (!symbolMap) {
    result.failures.push({ accountId: '*', reason: 'symbol_map_unavailable' })
    return result
  }

  for (const account of input.accounts) {
    const accountId = String(account.accountId ?? '').trim()
    const provider = String(account.provider ?? '').trim().toLowerCase()
    const volumetricaAccountId =
      String(account.volumetricaAccountId ?? '').trim()
    if (
      !accountId
      || accountId === input.evaluatedAccountId
      || provider !== 'volumetrica'
      || !volumetricaAccountId
      || volumetricaAccountId.startsWith('wealthcharts:')
      || volumetricaAccountId.startsWith('tradesea:')
    ) continue
    if (isTerminalSiblingBeforeWindow(account, windowStartMs)) {
      result.excluded.push({
        accountId,
        reason: 'inert_terminal_prewindow',
      })
      continue
    }
    const siblingCreatedAt = canonicalIso(account.createdAt)
    if (!siblingCreatedAt) {
      result.failures.push({
        accountId,
        reason: 'vol_account_history_start_unverified',
      })
      continue
    }

    try {

      const accountResult = await volumetrica.getAccount(
        volumetricaAccountId,
        { retries: 0 },
      )
      const positionsObservedAt = new Date().toISOString()
      const coveredThroughIso =
        requestBoundaryIso ?? positionsObservedAt
      if (Date.parse(coveredThroughIso) > Date.parse(positionsObservedAt)) {
        result.failures.push({
          accountId,
          reason: 'vol_request_boundary_not_reached',
        })
        continue
      }
      if (
        accountResult.success !== true
        || !accountResult.data
        || accountResult.data.positionsFieldPresent !== true
        || !Array.isArray(accountResult.data.positions)
      ) {
        result.failures.push({
          accountId,
          reason: 'vol_open_position_check_failed',
        })
        continue
      }
      const open = parseDeepchartsOpenPositionIntervals(
        accountId,
        accountResult.data.positions,
        coveredThroughIso,
      )
      if (!open.complete) {
        result.failures.push({
          accountId,
          reason: 'vol_live_position_fields_unverifiable',
        })
        continue
      }

      const historyReadThroughIso = new Date().toISOString()
      const history = await volumetrica.getHistoricalTrades(
        volumetricaAccountId,
        siblingCreatedAt,
        historyReadThroughIso,
        { retries: 0 },
      )
      if (history.success !== true || !Array.isArray(history.data)) {
        result.failures.push({ accountId, reason: 'vol_fetch_failed' })
        continue
      }
      const normalized = history.data.map(row =>
        volumetrica.normalizeTradeRow(row, symbolMap))
      const converted = deepchartsRowsToPositionIntervals(
        accountId,
        normalized,
        { requestTimeOpenPositionProofVerified: true },
      )
      if (!converted.complete || converted.invalidRowCount > 0) {
        result.failures.push({
          accountId,
          reason: `vol_invalid_trade_rows:${converted.invalidRowCount}`,
        })
        continue
      }

      if (
        input.requestBoundaryIso != null
        && converted.intervals.some(interval =>
          Date.parse(String(interval.openedAt ?? ''))
            > Date.parse(coveredThroughIso)
          || Date.parse(String(interval.closedAt ?? ''))
            > Date.parse(coveredThroughIso))
      ) {
        result.failures.push({
          accountId,
          reason: 'vol_activity_after_request_boundary',
        })
        continue
      }
      const intervals = clipToWindow(
        mergeDeepchartsRequestIntervals(converted.intervals, open.intervals),
        windowStartMs,
        Date.parse(coveredThroughIso),
      )
      if (intervals.length > DEEPCHARTS_REQUEST_PROOF_MAX_INTERVALS) {
        result.failures.push({
          accountId,
          reason: 'vol_request_evidence_oversized',
        })
        continue
      }
      const stateFingerprint = createHash('sha256')
        .update(JSON.stringify({
          historical: converted.intervals.map(interval => [
            interval.accountId,
            interval.symbol,
            interval.side,
            interval.quantity,
            interval.openedAt,
            interval.closedAt,
          ]).sort((left, right) =>
            JSON.stringify(left).localeCompare(JSON.stringify(right))),
          open: open.intervals.map(interval => [
            interval.accountId,
            interval.symbol,
            interval.side,
            interval.quantity,
            interval.openedAt,
          ]).sort((left, right) =>
            JSON.stringify(left).localeCompare(JSON.stringify(right))),
        }))
        .digest('hex')
      const capturedAt = new Date().toISOString()
      if (
        requestBoundaryIso != null
        && Date.parse(capturedAt) - Date.parse(requestBoundaryIso)
          > DEEPCHARTS_REQUEST_PROOF_MAX_CAPTURE_LATENCY_MS
      ) {
        result.failures.push({
          accountId,
          reason: 'vol_request_capture_latency_exceeded',
        })
        continue
      }
      result.proofs.push({
        v: DEEPCHARTS_SIBLING_REQUEST_EVIDENCE_VERSION,
        source: 'payout_submit_deepcharts_sibling_capture',
        binding: {
          evaluatedAccountId: input.evaluatedAccountId,
          siblingAccountId: accountId,
          volumetricaAccountId,
          siblingCreatedAt,
          windowStartIso,
          coveredThroughIso,
        },
        capture: {
          accountPositionsFieldPresent: true,
          historicalTradesFetchSucceeded: true,
          historicalTradeCount: history.data.length,
          invalidHistoricalTradeCount: 0,
          stateFingerprint,
          capturedAt,
        },
        intervals,
      })
    } catch (error: any) {
      result.failures.push({
        accountId,
        reason: `vol_capture_error:${error?.message ?? 'unknown'}`,
      })
    }
  }
  return result
}

export function deepchartsSiblingCaptureDrifted(
  earlier: readonly DeepchartsSiblingRequestEvidence[],
  final: readonly DeepchartsSiblingRequestEvidence[],
): boolean {
  const fingerprintByAccount = (proofs: readonly DeepchartsSiblingRequestEvidence[]) =>
    new Map(proofs.map(proof => [
      JSON.stringify([
        proof.binding.siblingAccountId,
        proof.binding.volumetricaAccountId,
        proof.binding.siblingCreatedAt,
      ]),
      proof.capture.stateFingerprint,
    ]))
  const left = fingerprintByAccount(earlier)
  const right = fingerprintByAccount(final)
  if (left.size !== right.size) return true
  for (const [identity, fingerprint] of Array.from(left.entries())) {
    if (right.get(identity) !== fingerprint) return true
  }
  return false
}

function parseDeepchartsSiblingRequestEvidence(input: {
  value: unknown
  evaluatedAccountId: string
  siblingAccountId: string
  volumetricaAccountId: string
  siblingCreatedAt: string | null
  windowStartIso: string
  windowEndIso: string
}): DeepchartsSiblingRequestEvidence | null {
  if (
    input.value == null
    || typeof input.value !== 'object'
    || Array.isArray(input.value)
  ) return null
  const proof = input.value as Record<string, any>
  const binding = proof.binding
  const capture = proof.capture
  const siblingCreatedAt = canonicalIso(input.siblingCreatedAt)
  const windowStartIso = canonicalIso(input.windowStartIso)
  const windowEndIso = canonicalIso(input.windowEndIso)
  const coveredThroughIso = canonicalIso(binding?.coveredThroughIso)
  const capturedAt = canonicalIso(capture?.capturedAt)
  if (
    proof.v !== DEEPCHARTS_SIBLING_REQUEST_EVIDENCE_VERSION
    || proof.source !== 'payout_submit_deepcharts_sibling_capture'
    || !binding
    || binding.evaluatedAccountId !== input.evaluatedAccountId
    || binding.siblingAccountId !== input.siblingAccountId
    || binding.volumetricaAccountId !== input.volumetricaAccountId
    || !siblingCreatedAt
    || canonicalIso(binding.siblingCreatedAt) !== siblingCreatedAt
    || !windowStartIso
    || canonicalIso(binding.windowStartIso) !== windowStartIso
    || !windowEndIso
    || !coveredThroughIso
    || Date.parse(coveredThroughIso) < Date.parse(windowStartIso)
    || coveredThroughIso !== windowEndIso
    || !capture
    || capture.accountPositionsFieldPresent !== true
    || capture.historicalTradesFetchSucceeded !== true
    || !Number.isInteger(capture.historicalTradeCount)
    || capture.historicalTradeCount < 0
    || capture.invalidHistoricalTradeCount !== 0
    || typeof capture.stateFingerprint !== 'string'
    || !/^[a-f0-9]{64}$/.test(capture.stateFingerprint)
    || !capturedAt
    || Date.parse(capturedAt) < Date.parse(coveredThroughIso)
    || Date.parse(capturedAt) - Date.parse(coveredThroughIso)
      > DEEPCHARTS_REQUEST_PROOF_MAX_CAPTURE_LATENCY_MS
    || !Array.isArray(proof.intervals)
    || proof.intervals.length > DEEPCHARTS_REQUEST_PROOF_MAX_INTERVALS
    || !proof.intervals.every((interval: unknown) =>
      isReusablePositionInterval(interval, input.siblingAccountId)
      && Date.parse(String(interval.openedAt ?? ''))
        <= Date.parse(coveredThroughIso)
      && Date.parse(String(interval.closedAt ?? ''))
        <= Date.parse(coveredThroughIso))
  ) return null
  return proof as DeepchartsSiblingRequestEvidence
}

export async function assembleSiblingPositionIntervals(opts: {
  userId: string
  excludeAccountId: string
  windowStartIso: string
  windowEndIso: string

  payoutId?: string
  payoutCreatedAt?: string | null
  evalGeneration?: number

  priorScanReceipt?: unknown

  expectedSiblingAccountIds?: readonly string[]

  expectedSiblingAccounts?: readonly {
    accountId: string
    provider: string | null
    volumetricaAccountId: string | null
    externalAccountId: string | null
    status: string | null
    createdAt: string | null
    updatedAt: string | null
    cycleStartedAt?: string | null
    deepchartsRequestEvidence?: DeepchartsSiblingRequestEvidence | null
  }[]

  wealthchartsEvidenceEndCursor?: string | null
  wealthchartsIngestPrefixVerified?: boolean

  wealthchartsRetainedFirstCursorAtProof?: string | null
}): Promise<SiblingFetchResult> {
  const blockingFailures: Array<{ accountId: string; reason: string }> = []
  const result: SiblingFetchResult = {
    intervals: [],
    accountsConsidered: 0,
    accountsAttempted: 0,
    accountsScanned: 0,
    accountsReused: 0,
    accountsWithPositions: 0,
    blockingFailures,
    excluded: [],

    skipped: blockingFailures,
    complete: true,
    evidenceReceipt: null,
  }
  const block = (accountId: string, reason: string) => {
    result.blockingFailures.push({ accountId, reason })
    result.complete = false
  }
  const windowStartMs = new Date(opts.windowStartIso).getTime()
  const windowEndMs = new Date(opts.windowEndIso).getTime()
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs)) {
    block('*', 'invalid_window')
    return result
  }
  const evalGeneration = Number.isInteger(opts.evalGeneration)
    ? Math.max(1, Number(opts.evalGeneration))
    : 1
  const payoutCreatedAtMs = Date.parse(String(opts.payoutCreatedAt ?? ''))
  const payoutCreatedAtIso = Number.isFinite(payoutCreatedAtMs)
    ? new Date(payoutCreatedAtMs).toISOString()
    : ''
  const receiptBindingValid =
    typeof opts.payoutId === 'string'
    && opts.payoutId.trim().length > 0
    && payoutCreatedAtIso.length > 0
  const frozenUniverseCaptured = Array.isArray(
    opts.expectedSiblingAccountIds,
  )
  if (!frozenUniverseCaptured) {

    block('*', 'legacy_sibling_universe_unfrozen')
  }
  const retainedLegacyIdentities =
    !frozenUniverseCaptured && receiptBindingValid
      ? parseRetainedLegacySiblingIdentities({
          value: opts.priorScanReceipt,
          payoutId: opts.payoutId!,
          userId: opts.userId,
          evaluatedAccountId: opts.excludeAccountId,
          requestCreatedAt: payoutCreatedAtIso,
          windowStartIso: opts.windowStartIso,
          windowEndIso: opts.windowEndIso,
          evalGeneration,
        })
      : { accounts: [], malformed: false }
  if (retainedLegacyIdentities.malformed) {
    block('*', 'legacy_prior_scan_identity_malformed')
  }

  const all = await getAccountsByUserId(opts.userId)

  if (!all.some(account => account.id === opts.excludeAccountId)) {
    block(opts.excludeAccountId, 'account_enumeration_unverified')
  }
  const frozenSiblingAccounts = Array.isArray(opts.expectedSiblingAccounts)
    ? opts.expectedSiblingAccounts
      .map(account => ({
        accountId: String(account?.accountId ?? '').trim(),
        provider: String(account?.provider ?? '').trim().toLowerCase() || null,
        volumetricaAccountId:
          String(account?.volumetricaAccountId ?? '').trim() || null,
        externalAccountId:
          String(account?.externalAccountId ?? '').trim() || null,
          status: String(account?.status ?? '').trim() || null,
          createdAt: account?.createdAt ?? null,
          updatedAt: account?.updatedAt ?? null,
          cycleStartedAt: account?.cycleStartedAt ?? null,
          deepchartsRequestEvidence:
            account?.deepchartsRequestEvidence ?? null,
      }))
      .filter(account =>
        account.accountId.length > 0
        && account.accountId !== opts.excludeAccountId,
      )
    : []
  const frozenSiblingIds = frozenUniverseCaptured
    ? Array.from(new Set(
        [
          ...(opts.expectedSiblingAccountIds ?? []),
          ...frozenSiblingAccounts.map(account => account.accountId),
        ]
          .map(id => String(id ?? '').trim())
          .filter(id => id.length > 0 && id !== opts.excludeAccountId),
      ))
    : null
  const currentAccountIds = new Set(all.map(account => String(account.id ?? '').trim()))
  const frozenIdentityById = new Map(
    frozenSiblingAccounts.map(account => [account.accountId, account]),
  )
  const missingFrozenSiblingIds = frozenSiblingIds == null
    ? []
    : frozenSiblingIds.filter(accountId => !currentAccountIds.has(accountId))
  const missingFrozenSiblingIdsWithoutIdentity = missingFrozenSiblingIds.filter(
    accountId => !frozenIdentityById.has(accountId),
  )
  for (const accountId of missingFrozenSiblingIdsWithoutIdentity) {
    block(accountId, 'frozen_sibling_missing_from_current_universe')
  }

  const recoveredFrozenSiblings = missingFrozenSiblingIds
    .map(accountId => frozenIdentityById.get(accountId))
    .filter((account): account is NonNullable<typeof account> => account != null)
    .map(account => ({
      id: account.accountId,
      provider: account.provider,
      volumetricaAccountId: account.volumetricaAccountId,
      externalAccountId: account.externalAccountId,
      status: account.status,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      cycleStartedAt: account.cycleStartedAt,
      deepchartsRequestEvidence: account.deepchartsRequestEvidence,
    } as unknown as (typeof all)[number]))
  const siblingCandidateUnion = [

    ...all.filter(a => a.id !== opts.excludeAccountId).map(account => {
      const frozen = frozenIdentityById.get(account.id)
      return frozen
        ? ({
            ...account,
            id: frozen.accountId,
            provider: frozen.provider,
            volumetricaAccountId: frozen.volumetricaAccountId,
            externalAccountId: frozen.externalAccountId,
            status: frozen.status,
            createdAt: frozen.createdAt,
            updatedAt: frozen.updatedAt,
            cycleStartedAt:
              frozen.cycleStartedAt ?? account.cycleStartedAt ?? null,
            deepchartsRequestEvidence:
              frozen.deepchartsRequestEvidence ?? null,
          } as (typeof all)[number])
        : account
    }),
    ...recoveredFrozenSiblings,

    ...retainedLegacyIdentities.accounts,
  ]
  const siblingCandidates = Array.from(
    new Map(
      siblingCandidateUnion.map(candidate => [candidate.id, candidate]),
    ).values(),
  )
  const createdAfterWindow = siblingCandidates.filter(a => {
    if (!a.createdAt) return false
    const createdMs = new Date(a.createdAt).getTime()
    return Number.isFinite(createdMs) && createdMs > windowEndMs
  })
  for (const future of createdAfterWindow) {
    result.excluded.push({ accountId: future.id, reason: 'created_after_window' })
  }
  let siblings = siblingCandidates.filter(a => !createdAfterWindow.includes(a))

  const TERMINAL_SIBLING_STATUSES = new Set([
    'failed', 'cancelled', 'disabled', 'upgraded', 'provisioning_failed',
  ])
  const inert = (a: { status?: string | null; updatedAt?: string | null }): boolean =>
    TERMINAL_SIBLING_STATUSES.has(String(a.status ?? '').toLowerCase())
    && !!a.updatedAt
    && new Date(a.updatedAt).getTime() < windowStartMs
  const inertSiblings = siblings.filter(inert)
  if (inertSiblings.length > 0) {
    for (const dead of inertSiblings) {
      result.excluded.push({ accountId: dead.id, reason: 'inert_terminal_prewindow' })
    }
    siblings = siblings.filter(a => !inert(a))
  }

  result.accountsConsidered =
    siblings.length + missingFrozenSiblingIdsWithoutIdentity.length

  const identityKeyById = new Map(
    siblings.map(account => [account.id, siblingIdentityKey(account)]),
  )
  const priorProofs = receiptBindingValid
    ? parseReusableSiblingProofs({
        value: opts.priorScanReceipt,
        payoutId: opts.payoutId!,
        userId: opts.userId,
        evaluatedAccountId: opts.excludeAccountId,
        requestCreatedAt: payoutCreatedAtIso,
        windowStartIso: opts.windowStartIso,
        windowEndIso: opts.windowEndIso,
        evalGeneration,
      })
    : new Map<string, SiblingScanCompleteAccountProof>()
  const retainedPositiveEvidence = receiptBindingValid
    ? parseRetainedPositiveSiblingIntervals({
        value: opts.priorScanReceipt,
        payoutId: opts.payoutId!,
        userId: opts.userId,
        evaluatedAccountId: opts.excludeAccountId,
        requestCreatedAt: payoutCreatedAtIso,
        windowStartIso: opts.windowStartIso,
        windowEndIso: opts.windowEndIso,
        evalGeneration,
      })
    : { intervals: [], malformed: false }
  if (retainedPositiveEvidence.malformed) {
    block('*', 'prior_positive_evidence_malformed')
  }
  const reusableProofs = new Map(
    siblings
      .map(account => {
        const proof = priorProofs.get(account.id)
        return proof?.identityKey === identityKeyById.get(account.id)
          ? [account.id, proof] as const
          : null
      })
      .filter(
        (
          entry,
        ): entry is readonly [string, SiblingScanCompleteAccountProof] =>
          entry != null,
      ),
  )
  const unresolvedSiblings = siblings.filter(
    account => !reusableProofs.has(account.id),
  )
  const scanQueue = rotateSiblingCandidatesForGeneration(
    unresolvedSiblings,
    evalGeneration,
  )
  const rotationOffset = unresolvedSiblings.length === 0
    ? 0
    : (evalGeneration - 1) % unresolvedSiblings.length

  const lookbackStartIso = new Date(
    windowStartMs - FILL_PREWINDOW_LOOKBACK_MS,
  ).toISOString()
  const symbolMap = await volumetrica.getSymbolMap().catch(() => new Map<number, string>())
  const scanStartedAt = Date.now()

  let tradeseaWatermarkLookup: Promise<boolean> | null = null
  const tradeseaWindowCoverageVerified = (): Promise<boolean> => {
    if (!tradeseaWatermarkLookup) {
      tradeseaWatermarkLookup = getLatestTradeseaFillsIngestWatermark()
        .then(w => w != null
          && Number.isFinite(Date.parse(w.dumpMtime))
          && Date.parse(w.dumpMtime) >= Date.parse(opts.windowEndIso))
        .catch(() => false)
    }
    return tradeseaWatermarkLookup
  }

  interface SiblingScanOutcome {
    intervals: PositionInterval[]
    skips: Array<{ accountId: string; reason: string }>
    incomplete: boolean
    legacyDeepchartsHistoryGapProof?: Omit<
      LegacyDeepchartsSiblingHistoryGapProof,
      'identityKey' | 'proofGeneration'
    >
  }
  const scanOneSibling = async (acct: (typeof siblings)[number]): Promise<SiblingScanOutcome> => {
    const out: SiblingScanOutcome = { intervals: [], skips: [], incomplete: false }
    const skip = (reason: string) => {
      out.skips.push({ accountId: acct.id, reason })
      out.incomplete = true
    }
    try {
      let intervals: PositionInterval[] = []
      if (acct.provider === 'wealthcharts') {
        if (!acct.externalAccountId) {
          skip('no_external_account_id')
          return out
        }
        const endCursor = String(opts.wealthchartsEvidenceEndCursor ?? '').trim()
        if (!endCursor) {
          skip('wc_request_boundary_unverified')
          return out
        }
        const [accountAdded, accountCheckpoint] = await Promise.all([
          getWealthchartsAccountIngestLowerBound(acct.externalAccountId),

          getWealthchartsAccountEvidenceCheckpoint(acct.externalAccountId)
            .catch(() => null),
        ])
        const startCursor = String(accountAdded?.cursor ?? '').trim()
        const cursorOrder = startCursor && endCursor
          ? compareWealthchartsEvidenceCursors(startCursor, endCursor)
          : null
        if (
          accountAdded?.source !== 'provider_account_added_event'
          || cursorOrder == null
          || cursorOrder >= 0
        ) {
          skip('wc_account_added_boundary_unverified')

          const retainedFills = await getWealthchartsFillsInWindow(
            acct.externalAccountId,
            '1970-01-01T00:00:00.000Z',
            opts.windowEndIso,
            { endInclusiveCursor: endCursor },
          )
          const retainedTruncated =
            retainedFills.length >= WC_FILL_WINDOW_READER_LIMIT
          if (retainedTruncated) skip('fill_limit_truncated')
          const retainedTradeScan =
            scanWealthchartsProviderTradeIntervals(acct.id, retainedFills)
          intervals = retainedTradeScan.intervals
          if (!retainedTradeScan.complete) {
            skip(
              `wc_provider_trade_groups_incomplete:${retainedTradeScan.incompleteGroupCount}`,
            )
          }
        } else {
          const continuity = wealthchartsContinuityProvesWindow(
            accountCheckpoint,
            startCursor,
            endCursor,
            opts.wealthchartsIngestPrefixVerified === true
              ? {
                  watermark: String(opts.wealthchartsRetainedFirstCursorAtProof ?? '').trim() || null,
                  prefix: endCursor,
                }
              : { watermark: null, prefix: null },
          )
          if (!continuity.proven) {
            skip('wc_retained_stream_boundary_unverified')
            return out
          }
          const quarantineGapCount = await getWealthchartsUnresolvedQuarantineGapCount(
            acct.externalAccountId,
            startCursor,
            endCursor,
          )
          if (quarantineGapCount > 0) {
            skip(`wc_unresolved_stream_gaps:${quarantineGapCount}`)
            return out
          }
          const fills = await getWealthchartsFillsInWindow(
            acct.externalAccountId,
            '1970-01-01T00:00:00.000Z',
            opts.windowEndIso,
            {
              startExclusiveCursor: startCursor,
              endInclusiveCursor: endCursor,
            },
          )
          const fillsTruncated = fills.length >= WC_FILL_WINDOW_READER_LIMIT
          if (fillsTruncated) {
            skip('fill_limit_truncated')
          }
          const tradeScan = scanWealthchartsProviderTradeIntervals(acct.id, fills)
          intervals = tradeScan.intervals
          if (!tradeScan.complete) {
            skip(`wc_provider_trade_groups_incomplete:${tradeScan.incompleteGroupCount}`)
          }

          if (!fillsTruncated && tradeScan.complete) {
            intervals = [
              ...intervals,
              ...tradeScan.openPositions.map(position => ({
                accountId: position.accountId,
                symbol: position.symbol,
                side: position.side,
                quantity: position.quantity,
                openedAt: position.openedAt,
                closedAt: opts.windowEndIso,
              })),
            ]
          }
        }
      } else if (acct.provider === 'tradesea') {
        if (!acct.externalAccountId) {
          skip('no_external_account_id')
          return out
        }
        const fills = await getTradeseaFillsInWindow(
          acct.externalAccountId,
          lookbackStartIso,
          opts.windowEndIso,
        )

        const tradeseaCoverageVerified = await tradeseaWindowCoverageVerified()
        if (!tradeseaCoverageVerified) {
          if (fills.length === 0) {
            skip('tradesea_ingest_unverified')
            return out
          }
          skip('tradesea_ingest_coverage_unverified')
        }
        if (fills.length >= FILL_WINDOW_READER_LIMIT) {
          skip('fill_limit_truncated')
        }
        intervals = fillsToPositionIntervals(acct.id, fills, walkEndForFills(fills, opts.windowEndIso))
      } else if (
        acct.volumetricaAccountId
        && !String(acct.volumetricaAccountId).startsWith('wealthcharts:')
        && !String(acct.volumetricaAccountId).startsWith('tradesea:')
      ) {
        const frozenRequestEvidence =
          parseDeepchartsSiblingRequestEvidence({
            value: (acct as any).deepchartsRequestEvidence,
            evaluatedAccountId: opts.excludeAccountId,
            siblingAccountId: acct.id,
            volumetricaAccountId: acct.volumetricaAccountId,
            siblingCreatedAt: acct.createdAt ?? null,
            windowStartIso: opts.windowStartIso,
            windowEndIso: opts.windowEndIso,
          })
        if (frozenRequestEvidence) {

          intervals = frozenRequestEvidence.intervals
          out.intervals = clipToWindow(
            intervals,
            windowStartMs,
            windowEndMs,
          )
          return out
        }
        if ((acct as any).deepchartsRequestEvidence != null) {

          skip('vol_frozen_request_evidence_invalid')
        }

        const accountCreatedAt = canonicalIso(acct.createdAt)
        if (!accountCreatedAt) {
          skip('vol_account_history_start_unverified')
          return out
        }
        const rawCycleStartedAt =
          String((acct as any).cycleStartedAt ?? '').trim()
        const cycleStartedAtMs = Date.parse(rawCycleStartedAt)
        const cycleAnchorState:
          | 'verified'
          | 'missing'
          | 'invalid' = rawCycleStartedAt.length === 0
            ? 'missing'
            : Number.isFinite(cycleStartedAtMs)
              ? 'verified'
              : 'invalid'
        if (
          Number.isFinite(cycleStartedAtMs)
          && cycleStartedAtMs > windowEndMs
        ) {

          skip('vol_paid_cycle_history_reset_after_request')
        } else if (cycleAnchorState !== 'verified') {

          skip('vol_request_boundary_reset_state_unverified')
        } else if (!currentAccountIds.has(acct.id)) {

          skip('vol_request_boundary_reset_state_unverified')
        }

        const acctRes = await volumetrica.getAccount(acct.volumetricaAccountId)
        const acctData: any = acctRes.success ? acctRes.data : null
        const positionsFieldPresent = acctData?.positionsFieldPresent === true
        const rawPositions = positionsFieldPresent && Array.isArray(acctData?.positions)
          ? (acctData.positions as any[])
          : null
        let liveIntervals: PositionInterval[] = []
        let liveRowsSound = false
        if (rawPositions == null) {
          skip('vol_open_position_check_failed')
        } else {
          const parsedOpen = parseDeepchartsOpenPositionIntervals(
            acct.id,
            rawPositions,
            opts.windowEndIso,
          )
          liveRowsSound = parsedOpen.complete
          liveIntervals = parsedOpen.intervals
          if (!parsedOpen.complete) {
            skip('vol_live_position_fields_unverifiable')
          }
        }

        const historyEndMs = Date.now()
        const historyReadEndIso = new Date(historyEndMs).toISOString()
        const live = await volumetrica.getHistoricalTrades(
          acct.volumetricaAccountId,
          accountCreatedAt,
          historyReadEndIso,
        )
        if (!live.success || !Array.isArray(live.data)) {
          skip('vol_fetch_failed')
          return out
        }
        const normalized = live.data.map(t => volumetrica.normalizeTradeRow(t, symbolMap))

        const postWindowCutoffMs = windowEndMs + POST_WINDOW_ROW_SLACK_MS
        const windowRows = normalized.filter((row: any) => {
          const openedMs = Date.parse(String(row?.openedAt ?? ''))
          return !(Number.isFinite(openedMs) && openedMs > postWindowCutoffMs)
        })

        const converted = deepchartsRowsToPositionIntervals(acct.id, windowRows, {
          requestTimeOpenPositionProofVerified:
            rawPositions != null && liveRowsSound,
        })
        intervals = mergeDeepchartsRequestIntervals(
          converted.intervals,
          liveIntervals,
        )
        if (converted.invalidRowCount > 0) {
          skip(`vol_invalid_trade_rows:${converted.invalidRowCount}`)
        }
        if (!converted.requestTimeOpenPositionProofVerified) {
          skip('vol_request_time_open_positions_unverified')
        }
        const retainedRequestWindowIntervals = clipToWindow(
          intervals,
          windowStartMs,
          windowEndMs,
        )
        if (
          cycleAnchorState !== 'verified'
          && rawPositions != null
          && liveRowsSound
          && liveIntervals.length === 0
          && converted.invalidRowCount === 0
          && converted.requestTimeOpenPositionProofVerified
          && retainedRequestWindowIntervals.length === 0
          && Date.parse(historyReadEndIso) >= windowEndMs
        ) {
          out.legacyDeepchartsHistoryGapProof = {
            accountId: acct.id,
            volumetricaAccountId: acct.volumetricaAccountId,
            siblingCreatedAt: accountCreatedAt,
            requestBoundaryIso: opts.windowEndIso,
            cycleAnchorState,
            cycleStartedAtRaw:
              rawCycleStartedAt.length > 0
                ? rawCycleStartedAt
                : null,
            frozenRequestEvidencePresent: false,
            accountPositionsFieldPresent: true,
            requestTimeOpenPositionCount: 0,
            historicalTradesFetchSucceeded: true,
            historyReadStartIso: accountCreatedAt,
            historyReadEndIso,
            historicalTradeCount: live.data.length,
            invalidHistoricalTradeCount: 0,
            retainedRequestWindowIntervalCount: 0,
          }
        }
      } else {
        skip('no_provider_ids')
        return out
      }

      out.intervals = clipToWindow(intervals, windowStartMs, windowEndMs)
    } catch (err: any) {
      skip(`error: ${err?.message ?? 'unknown'}`)
    }
    return out
  }

  const outcomes = new Map<string, SiblingScanOutcome | 'timeout' | 'deadline'>()
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.max(1, Math.min(SIBLING_SCAN_CONCURRENCY, scanQueue.length)) },
    async () => {
      for (;;) {
        const i = nextIndex++
        if (i >= scanQueue.length) return
        const acct = scanQueue[i]

        const remainingMs = SIBLING_SCAN_BUDGET_MS - (Date.now() - scanStartedAt)
        if (remainingMs < 5_000) {
          outcomes.set(acct.id, 'deadline')
          continue
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const raced = await Promise.race([
          scanOneSibling(acct),
          new Promise<'timeout'>(resolve => {
            timer = setTimeout(
              () => resolve('timeout'),
              Math.min(SIBLING_ACCOUNT_TIMEOUT_MS, remainingMs),
            )
          }),
        ])
        clearTimeout(timer)
        outcomes.set(acct.id, raced)
      }
    },
  )
  await Promise.all(workers)

  const completeAccountProofs: SiblingScanCompleteAccountProof[] = []
  const attemptedAccountIds: string[] = []
  const scannedAccountIds: string[] = []
  const reusedAccountIds: string[] = []
  const legacyDeepchartsHistoryGapProofs:
    LegacyDeepchartsSiblingHistoryGapProof[] = []
  for (const acct of siblings) {
    const reusable = reusableProofs.get(acct.id)
    if (reusable) {
      result.accountsReused++
      result.accountsScanned++
      reusedAccountIds.push(acct.id)
      if (reusable.intervals.length > 0) result.accountsWithPositions++
      result.intervals.push(...reusable.intervals)
      completeAccountProofs.push(reusable)
      continue
    }
    const outcome = outcomes.get(acct.id)
    if (outcome === 'deadline' || outcome === undefined) {
      block(acct.id, 'time_budget_exhausted')
      continue
    }
    result.accountsAttempted++
    attemptedAccountIds.push(acct.id)
    if (outcome === 'timeout') {
      block(acct.id, 'account_scan_timeout')
      continue
    }
    if (outcome.incomplete) {
      for (const failure of outcome.skips) block(failure.accountId, failure.reason)
    } else {

      result.accountsScanned++
      scannedAccountIds.push(acct.id)
      completeAccountProofs.push({
        accountId: acct.id,
        identityKey: identityKeyById.get(acct.id)
          ?? siblingIdentityKey(acct),
        proofGeneration: evalGeneration,
        intervals: outcome.intervals,
      })
    }
    if (outcome.legacyDeepchartsHistoryGapProof) {
      legacyDeepchartsHistoryGapProofs.push({
        ...outcome.legacyDeepchartsHistoryGapProof,
        identityKey: identityKeyById.get(acct.id)
          ?? siblingIdentityKey(acct),
        proofGeneration: evalGeneration,
      })
    }
    if (outcome.intervals.length > 0) result.accountsWithPositions++
    result.intervals.push(...outcome.intervals)
  }

  result.intervals = Array.from(new Map(
    [
      ...retainedPositiveEvidence.intervals,
      ...result.intervals,
    ].map(interval => [
      JSON.stringify([
        interval.accountId,
        interval.symbol,
        interval.side,
        interval.quantity,
        interval.openedAt,
        interval.closedAt,
      ]),
      interval,
    ]),
  ).values())

  if (receiptBindingValid) {
    const expectedAccounts: SiblingScanExpectedIdentity[] = [
      ...siblingCandidates.map(account => ({
        accountId: account.id,
        identityKey: siblingIdentityKey(account),
        provider:
          String(account.provider ?? '').trim().toLowerCase() || null,
        volumetricaAccountId:
          String(account.volumetricaAccountId ?? '').trim() || null,
        externalAccountId:
          String(account.externalAccountId ?? '').trim() || null,
      })),
      ...missingFrozenSiblingIdsWithoutIdentity.map(accountId => ({
        accountId,
        identityKey: null,
        provider: null,
        volumetricaAccountId: null,
        externalAccountId: null,
      })),
    ]
      .sort((left, right) => left.accountId.localeCompare(right.accountId))
    result.evidenceReceipt = {
      v: SIBLING_SCAN_EVIDENCE_RECEIPT_VERSION,
      source: 'server_sibling_scanner',
      binding: {
        payoutId: opts.payoutId!,
        userId: opts.userId,
        evaluatedAccountId: opts.excludeAccountId,
        requestCreatedAt: payoutCreatedAtIso,
        windowStartIso: opts.windowStartIso,
        windowEndIso: opts.windowEndIso,
        evalGeneration,
      },
      universeSource: frozenUniverseCaptured
        ? 'frozen_submission'
        : 'legacy_unfrozen',
      expectedAccounts,
      completeAccountProofs: completeAccountProofs
        .sort((left, right) => left.accountId.localeCompare(right.accountId)),
      legacyDeepchartsHistoryGapProofs:
        legacyDeepchartsHistoryGapProofs
          .sort((left, right) =>
            left.accountId.localeCompare(right.accountId)),
      observedPositiveIntervals: [...result.intervals],
      attemptedAccountIds: [...attemptedAccountIds].sort(),
      scannedAccountIds: [...scannedAccountIds].sort(),
      reusedAccountIds: [...reusedAccountIds].sort(),
      blockingFailures: [...result.blockingFailures],
      excluded: [...result.excluded],
      rotationOffset,
      complete: result.complete,
    }
  }

  return result
}
