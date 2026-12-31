import { sessionDateOf } from './cme-sessions'
import type { NormalizedVolumetricaTradeRow } from './volumetrica'

export interface ProviderCyclePnlEvidence {
  complete: boolean
  fillCount: number
  missingNetPnlCount: number
  totalNetPnlCents: number | null
}

export interface ProviderFillDayEvidence {
  complete: boolean
  tradingDays: number
  winningDays: number
  invalidFillTimeCount: number
  dailyNetPnl: Record<string, number>
}

export interface ProviderOpenPositionEvidence {

  count: number
  verifiable: boolean

  residualContradictsVerifiedFlat: boolean
}

export interface VerifiedFillPositionScan {
  complete: boolean
  openPositionCount: number | null
  openPositions: Array<{ symbol: string; netQuantity: number }>
  invalidFillCount: number
}

export interface ProviderCycleRecordBounds<T> {
  records: T[]
  boundaryValid: boolean
  invalidTimestampCount: number

  inexactTimestampCount: number
  beforeCycleCount: number
  afterCycleCount: number
}

export function boundProviderRecordsToCycle<T>(input: {
  records: readonly T[]
  cycleStartIso: string | null | undefined
  cycleEndIso: string | null | undefined
  closedAt: (record: T) => unknown

  timestampExact?: (record: T) => boolean
}): ProviderCycleRecordBounds<T> {
  const records = Array.isArray(input.records) ? input.records : []
  const startMs = Date.parse(String(input.cycleStartIso ?? ''))
  const endMs = Date.parse(String(input.cycleEndIso ?? ''))
  const boundaryValid = Number.isFinite(startMs)
    && Number.isFinite(endMs)
    && startMs <= endMs
  if (!boundaryValid) {
    return {
      records: [],
      boundaryValid: false,
      invalidTimestampCount: records.length,
      inexactTimestampCount: 0,
      beforeCycleCount: 0,
      afterCycleCount: 0,
    }
  }

  const bounded: T[] = []
  let invalidTimestampCount = 0
  let inexactTimestampCount = 0
  let beforeCycleCount = 0
  let afterCycleCount = 0
  for (const record of records) {
    const value = input.closedAt(record)
    const closedMs = value == null ? NaN : Date.parse(String(value))
    if (!Number.isFinite(closedMs)) {
      invalidTimestampCount++
    } else if (input.timestampExact && !input.timestampExact(record)) {
      inexactTimestampCount++
    } else if (closedMs < startMs) {
      beforeCycleCount++
    } else if (closedMs > endMs) {
      afterCycleCount++
    } else {
      bounded.push(record)
    }
  }
  return {
    records: bounded,
    boundaryValid: true,
    invalidTimestampCount,
    inexactTimestampCount,
    beforeCycleCount,
    afterCycleCount,
  }
}

export interface DeepchartsConductRowQuality<T = NormalizedVolumetricaTradeRow> {
  validRows: T[]
  complete: boolean
  invalidRowCount: number
  invalidTimestampCount: number
  inexactTimestampCount: number
  invalidSymbolCount: number
  invalidSideCount: number
  invalidQuantityCount: number
  invalidPriceCount: number
  invalidPnlCount: number
}

export function validateDeepchartsConductRows<
  T extends Partial<NormalizedVolumetricaTradeRow>,
>(rows: readonly T[]): DeepchartsConductRowQuality<T> {
  const validRows: T[] = []
  let invalidRowCount = 0
  let invalidTimestampCount = 0
  let inexactTimestampCount = 0
  let invalidSymbolCount = 0
  let invalidSideCount = 0
  let invalidQuantityCount = 0
  let invalidPriceCount = 0
  let invalidPnlCount = 0
  const requiredFinite = (value: unknown): number | null => {
    if (value == null || (typeof value === 'string' && value.trim() === '')) return null
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }

  for (const row of Array.isArray(rows) ? rows : []) {
    let invalid = false
    const symbol = String(row?.symbol ?? '').trim()
    if (!symbol) {
      invalidSymbolCount++
      invalid = true
    }
    if (row?.side !== 'BUY' && row?.side !== 'SELL') {
      invalidSideCount++
      invalid = true
    }
    const quantity = requiredFinite(row?.quantity)
    if (quantity == null || quantity <= 0) {
      invalidQuantityCount++
      invalid = true
    }

    const openedMs = Date.parse(String(row?.openedAt ?? ''))
    const closedMs = Date.parse(String(row?.closedAt ?? ''))
    const timestampsValid = Number.isFinite(openedMs)
      && Number.isFinite(closedMs)
      && closedMs >= openedMs
    if (!timestampsValid) {
      invalidTimestampCount++
      invalid = true
    } else if (row?.openedAtPrecision !== 'exact' || row?.closedAtPrecision !== 'exact') {
      inexactTimestampCount++
      invalid = true
    }

    const entryPrice = requiredFinite(row?.entryPrice)
    const exitPrice = requiredFinite(row?.exitPrice)
    if (entryPrice == null || exitPrice == null) {
      invalidPriceCount++
      invalid = true
    }
    const grossPnl = requiredFinite(row?.grossPnl)
    const netPnl = requiredFinite(row?.netPnl)
    if (grossPnl == null || netPnl == null) {
      invalidPnlCount++
      invalid = true
    }

    if (invalid) invalidRowCount++
    else validRows.push(row)
  }

  return {
    validRows,
    complete: invalidRowCount === 0,
    invalidRowCount,
    invalidTimestampCount,
    inexactTimestampCount,
    invalidSymbolCount,
    invalidSideCount,
    invalidQuantityCount,
    invalidPriceCount,
    invalidPnlCount,
  }
}

export interface DeepchartsHistoryWindow {
  startIso: string | null
  boundaryVerified: boolean
}

export function resolveDeepchartsHistoryWindow(input: {
  cycleAnchorIso: string | null | undefined
  requestTimeIso: string
  fallbackLookbackDays?: number
}): DeepchartsHistoryWindow {
  const requestMs = Date.parse(input.requestTimeIso)
  if (!Number.isFinite(requestMs)) {
    return { startIso: null, boundaryVerified: false }
  }

  const cycleMs = Date.parse(String(input.cycleAnchorIso ?? ''))
  if (Number.isFinite(cycleMs) && cycleMs <= requestMs) {
    return {
      startIso: new Date(cycleMs).toISOString(),
      boundaryVerified: true,
    }
  }

  const requestedDays = Number(input.fallbackLookbackDays ?? 90)
  const fallbackDays = Number.isFinite(requestedDays) && requestedDays > 0
    ? requestedDays
    : 90
  return {
    startIso: new Date(requestMs - fallbackDays * 86_400_000).toISOString(),
    boundaryVerified: false,
  }
}

export interface ProviderContractedHoldEvidenceInput {
  provider: 'volumetrica' | 'wealthcharts' | 'tradesea'
  deepchartsTradeHistoryFetchSucceeded?: boolean
  deepchartsTradeHistoryTruncated?: boolean
  deepchartsTradeHistoryStartBoundaryVerified?: boolean
  deepchartsInvalidTradeTimestampCount?: number
  deepchartsInexactTradeTimestampCount?: number
  deepchartsInvalidTradeRecordCount?: number
  deepchartsCycleTradeRecordCount?: number
  wealthchartsFillLedgerVerified?: boolean
  fillFetchSucceeded?: boolean
  fillsTruncated?: boolean
  fillQualityComplete?: boolean
  pairingComplete?: boolean

  tradeseaFillLedgerVerified?: boolean
}

export function providerContractedHoldEvidenceComplete(
  input: ProviderContractedHoldEvidenceInput,
): boolean {
  if (input.provider === 'volumetrica') {
    return input.deepchartsTradeHistoryFetchSucceeded === true
      && input.deepchartsTradeHistoryTruncated !== true
      && input.deepchartsTradeHistoryStartBoundaryVerified === true
      && Number(input.deepchartsInvalidTradeTimestampCount ?? 0) === 0
      && Number(input.deepchartsInexactTradeTimestampCount ?? 0) === 0
      && Number(input.deepchartsInvalidTradeRecordCount ?? 0) === 0
      && Number(input.deepchartsCycleTradeRecordCount ?? 0) > 0
  }
  if (input.provider === 'wealthcharts') {
    return input.wealthchartsFillLedgerVerified === true
  }
  return input.tradeseaFillLedgerVerified === true
    && input.fillFetchSucceeded === true
    && input.fillsTruncated !== true
    && input.fillQualityComplete === true
    && input.pairingComplete === true
}

export function deepchartsMaeBreachApplies(input: {
  exactCycleBoundaryValid: boolean
  conclusiveThresholdBreach: boolean

  breachingTradeIds: readonly string[]

  completelyMappedTradeIds: readonly string[]
  conductSeverity: unknown
}): boolean {
  const mapped = new Set(input.completelyMappedTradeIds)
  return input.exactCycleBoundaryValid
    && input.conclusiveThresholdBreach
    && input.breachingTradeIds.length > 0
    && input.breachingTradeIds.every(tradeId => mapped.has(tradeId))
    && (input.conductSeverity === 'deny' || input.conductSeverity === 'terminate')
}

export interface DeepchartsDrawdownStatusEvidence {
  complete: boolean
  breached: boolean
  providerStatus: number | null
  source: 'provider_risk_status' | 'unavailable'
}

export function assessDeepchartsDrawdownStatus(input: {
  accountFetchSucceeded: boolean
  providerStatus: unknown
}): DeepchartsDrawdownStatusEvidence {
  const parsed = Number(input.providerStatus)
  const providerStatus = Number.isFinite(parsed) ? parsed : null
  if (!input.accountFetchSucceeded || (providerStatus !== 1 && providerStatus !== 4)) {
    return {
      complete: false,
      breached: false,
      providerStatus,
      source: 'unavailable',
    }
  }
  return {
    complete: true,
    breached: providerStatus === 4,
    providerStatus,
    source: 'provider_risk_status',
  }
}

export function scanVerifiedFillOpenPositions(
  fills: ReadonlyArray<{
    symbol?: string | null
    side?: string | null
    quantity?: number | null
    fillTime?: string | null
  }>,
): VerifiedFillPositionScan {
  const netBySymbol = new Map<string, number>()
  let invalidFillCount = 0

  for (const fill of fills) {
    const symbol = String(fill.symbol ?? '').trim().toUpperCase()
    const side = String(fill.side ?? '').trim().toUpperCase()
    const quantity = Math.abs(Number(fill.quantity))
    const fillTime = Date.parse(String(fill.fillTime ?? ''))
    const sign = side === 'B' || side === 'BUY'
      ? 1
      : side === 'S' || side === 'SELL'
        ? -1
        : 0
    if (!symbol || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(fillTime) || sign === 0) {
      invalidFillCount++
      continue
    }
    netBySymbol.set(symbol, (netBySymbol.get(symbol) ?? 0) + sign * quantity)
  }

  if (invalidFillCount > 0) {
    return {
      complete: false,
      openPositionCount: null,
      openPositions: [],
      invalidFillCount,
    }
  }

  const openPositions = Array.from(netBySymbol.entries())
    .filter(([, netQuantity]) => Math.abs(netQuantity) > 1e-9)
    .map(([symbol, netQuantity]) => ({ symbol, netQuantity }))
    .sort((left, right) => left.symbol.localeCompare(right.symbol))
  return {
    complete: true,
    openPositionCount: openPositions.length,
    openPositions,
    invalidFillCount: 0,
  }
}

export function resolveProviderOpenPositionEvidence(input: {
  reconstructedResidualCount: number
  fillLedgerVerified?: boolean
}): ProviderOpenPositionEvidence {
  const residualCount = Number.isFinite(input.reconstructedResidualCount)
    ? Math.max(0, Math.trunc(input.reconstructedResidualCount))
    : 0
  if (input.fillLedgerVerified === true) {
    return {
      count: residualCount,
      verifiable: true,
      residualContradictsVerifiedFlat: false,
    }
  }
  return {
    count: 0,
    verifiable: false,
    residualContradictsVerifiedFlat: false,
  }
}

export function summarizeProviderFillDays(
  fills: ReadonlyArray<{ fillTime?: string | null; netPnl?: number | null }>,
  winningPnlMin: number,
): ProviderFillDayEvidence {
  const dailyCents = new Map<string, number>()
  let invalidFillTimeCount = 0
  let missingNetPnlCount = 0
  for (const fill of fills) {
    const epoch = Date.parse(String(fill.fillTime ?? ''))
    if (!Number.isFinite(epoch)) {
      invalidFillTimeCount++
      continue
    }
    const pnl = fill.netPnl == null ? NaN : Number(fill.netPnl)
    if (!Number.isFinite(pnl)) {
      missingNetPnlCount++
      continue
    }
    const sessionDate = sessionDateOf(epoch).sessionDate
    dailyCents.set(sessionDate, (dailyCents.get(sessionDate) ?? 0) + Math.round(pnl * 100))
  }
  const dailyNetPnl = Object.fromEntries(
    Array.from(dailyCents.entries()).map(([date, cents]) => [date, cents / 100]),
  )
  return {
    complete: fills.length > 0
      && invalidFillTimeCount === 0
      && missingNetPnlCount === 0
      && dailyCents.size > 0,
    tradingDays: dailyCents.size,
    winningDays: Array.from(dailyCents.values()).filter(cents => cents >= Math.round(winningPnlMin * 100)).length,
    invalidFillTimeCount,
    dailyNetPnl,
  }
}

export function summarizeProviderCyclePnl(
  fills: ReadonlyArray<{ netPnl?: number | null }>,
): ProviderCyclePnlEvidence {
  const cents = fills.map(fill => {
    if (fill.netPnl == null) return null
    const value = Number(fill.netPnl)
    return Number.isFinite(value) ? Math.round(value * 100) : null
  })
  const missingNetPnlCount = cents.filter(value => value == null).length
  const complete = fills.length > 0 && missingNetPnlCount === 0
  return {
    complete,
    fillCount: fills.length,
    missingNetPnlCount,
    totalNetPnlCents: complete
      ? cents.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null,
  }
}

export interface WealthchartsThresholdFrameInput {
  balance: number | null
  equity: number | null
  liquidationThreshold: number | null
  providerPayloadPresent: boolean
}

export type WealthchartsThresholdFrameEvidence =
  | { status: 'synthetic_ignored' }
  | { status: 'missing' }
  | {
      status: 'checked'
      riskValue: number
      threshold: number
      buffer: number
      breached: boolean
    }

export function inspectWealthchartsThresholdFrame(
  frame: WealthchartsThresholdFrameInput,
): WealthchartsThresholdFrameEvidence {
  if (!frame.providerPayloadPresent) return { status: 'synthetic_ignored' }

  const balance = frame.balance != null ? Number(frame.balance) : NaN
  const equity = frame.equity != null ? Number(frame.equity) : NaN
  const threshold = frame.liquidationThreshold != null
    ? Number(frame.liquidationThreshold)
    : NaN
  if ((!Number.isFinite(equity) && !Number.isFinite(balance)) || !Number.isFinite(threshold) || threshold <= 0) {
    return { status: 'missing' }
  }

  const riskValue = Number.isFinite(equity) ? equity : balance
  const buffer = riskValue - threshold
  return {
    status: 'checked',
    riskValue,
    threshold,
    buffer,
    breached: buffer <= 0,
  }
}

export interface RedisStreamIdParts {
  milliseconds: bigint
  sequence: bigint
}

export function parseRedisStreamId(value: string | null | undefined): RedisStreamIdParts | null {
  const match = /^(\d+)-(\d+)$/.exec(String(value ?? ''))
  if (!match) return null
  try {
    return { milliseconds: BigInt(match[1]), sequence: BigInt(match[2]) }
  } catch {
    return null
  }
}

export function compareRedisStreamIds(
  left: string | null | undefined,
  right: string | null | undefined,
): number | null {
  const a = parseRedisStreamId(left)
  const b = parseRedisStreamId(right)
  if (!a || !b) return null
  if (a.milliseconds !== b.milliseconds) return a.milliseconds < b.milliseconds ? -1 : 1
  if (a.sequence !== b.sequence) return a.sequence < b.sequence ? -1 : 1
  return 0
}

export function maxRedisStreamId(
  values: ReadonlyArray<string | null | undefined>,
): string | null {
  let max: string | null = null
  for (const value of values) {
    if (!parseRedisStreamId(value)) continue
    if (max == null || compareRedisStreamIds(value, max) === 1) max = String(value)
  }
  return max
}
