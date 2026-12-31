import { scanWealthchartsProviderTradeIntervals } from './wealthcharts-trade-history-scanner'

export const CME_FUTURES_POINT_VALUES = Object.freeze({

  ES: 50,
  MES: 5,
  NQ: 20,
  MNQ: 2,
  YM: 5,
  MYM: 0.5,
  RTY: 50,
  M2K: 5,
  EMD: 100,
  NKD: 5,

  CL: 1_000,
  MCL: 100,
  QM: 500,
  NG: 10_000,
  QG: 2_500,
  RB: 42_000,
  HO: 42_000,

  GC: 100,
  MGC: 10,
  QO: 50,
  SI: 5_000,
  QI: 2_500,
  HG: 25_000,
  MHG: 2_500,
  PL: 50,
  PA: 100,
  SIL: 1_000,

  '6A': 100_000,
  '6B': 62_500,
  '6C': 100_000,
  '6E': 125_000,
  '6J': 12_500_000,
  '6N': 100_000,
  '6S': 125_000,
  M6A: 10_000,
  M6E: 12_500,
  M6J: 1_250_000,

  ZT: 2_000,
  ZF: 1_000,
  ZN: 1_000,
  TN: 1_000,
  ZB: 1_000,
  UB: 1_000,
  '10Y': 1_000,

  LE: 400,
  HE: 400,
  GF: 500,

  ZC: 50,
  ZL: 600,
  ZM: 100,
  ZS: 50,
  ZW: 50,

  BTC: 5,
  MBT: 0.1,
  ETH: 50,
  MET: 0.1,
} as const)

export type SupportedCmeFuturesRoot = keyof typeof CME_FUTURES_POINT_VALUES

export interface ParsedCmeFuturesContract {

  contract: string
  root: SupportedCmeFuturesRoot
  pointValueDollars: number
  monthCode: string | null
  yearCode: string | null
}

const CME_MONTH_CODES = 'FGHJKMNQUVXZ'

export function parseCmeFuturesContract(
  symbol: string | null | undefined,
): ParsedCmeFuturesContract | null {
  let contract = typeof symbol === 'string' ? symbol.trim().toUpperCase() : ''
  if (!contract) return null

  if (contract.startsWith('/')) contract = contract.slice(1)

  const prefixed = contract.match(/^[A-Z][A-Z0-9_-]{0,15}[.:](.+)$/)
  if (prefixed) {
    contract = prefixed[1]
    if (contract.startsWith('/')) contract = contract.slice(1)
  }
  if (!/^[A-Z0-9]+$/.test(contract)) return null

  if (Object.prototype.hasOwnProperty.call(CME_FUTURES_POINT_VALUES, contract)) {
    const root = contract as SupportedCmeFuturesRoot
    return {
      contract,
      root,
      pointValueDollars: CME_FUTURES_POINT_VALUES[root],
      monthCode: null,
      yearCode: null,
    }
  }

  const dated = contract.match(
    new RegExp(`^([A-Z0-9]+)([${CME_MONTH_CODES}])(\\d{1,4})$`),
  )
  if (!dated) return null
  const rootCandidate = dated[1]
  if (!Object.prototype.hasOwnProperty.call(CME_FUTURES_POINT_VALUES, rootCandidate)) {
    return null
  }
  const root = rootCandidate as SupportedCmeFuturesRoot
  return {
    contract,
    root,
    pointValueDollars: CME_FUTURES_POINT_VALUES[root],
    monthCode: dated[2],
    yearCode: dated[3],
  }
}

export interface WealthchartsMaeFill {
  externalAccountId: string

  providerTradeId?: string | null
  redisMessageId?: string | null
  fillId?: string | null
  fillTime: string

  executionTimeVerified?: boolean | null
  symbol?: string | null
  side?: string | null
  quantity?: number | null
  price?: number | null
  isClosing?: boolean | null

  mae?: number | null
}

export type WealthchartsMaeIssueCode =
  | 'invalid_account_id'
  | 'mixed_account'
  | 'missing_provider_trade_id'
  | 'invalid_provider_trade_lifecycle'
  | 'duplicate_redis_cursor'
  | 'invalid_fill_time'
  | 'invalid_symbol'
  | 'unsupported_symbol'
  | 'invalid_side'
  | 'invalid_quantity'
  | 'invalid_price'
  | 'invalid_provider_mae'
  | 'contradictory_fill_intent'
  | 'ambiguous_same_time_order'
  | 'orphan_closing_fill'
  | 'closing_direction_mismatch'
  | 'overclosing_fill'
  | 'invalid_threshold'

export interface WealthchartsMaeIssue {
  code: WealthchartsMaeIssueCode
  inputIndex: number | null
  fillId: string | null
  contract: string | null
}

export type WealthchartsMaeEvidenceSource =
  | 'provider_reported'
  | 'observed_execution_loss_lower_bound'
  | 'unavailable'

export interface WealthchartsPositionMaeEvidence {
  positionId: string
  providerTradeId: string
  contract: string
  root: SupportedCmeFuturesRoot
  pointValueDollars: number
  direction: 'LONG' | 'SHORT'
  openedAt: string
  closedAt: string | null
  peakQuantity: number
  sourceFillIds: string[]

  observedExecutionCount: number

  observedExecutionLossLowerBoundDollars: number | null

  providerReportedMaeDollars: number | null

  maeDollars: number | null

  lowerBoundDollars: number | null
  source: WealthchartsMaeEvidenceSource

  complete: boolean

  isLowerBound: boolean
  thresholdBreached: boolean
}

export type WealthchartsMaeConclusion = 'threshold_breached' | 'clean' | 'unknown'

export interface WealthchartsMaeCycleSummary {
  accountId: string
  thresholdDollars: number | null
  conclusion: WealthchartsMaeConclusion
  conclusiveThresholdBreach: boolean
  canConcludeClean: boolean
  complete: boolean
  maxLowerBoundDollars: number | null
  breachingPositionIds: string[]
  positions: WealthchartsPositionMaeEvidence[]
  coverage: {
    inputFillCount: number
    acceptedFillCount: number
    rejectedFillCount: number
    closedPositionCount: number
    residualPositionCount: number
    positionsWithCompleteProviderMae: number
    positionsUsingLowerBound: number
  }
  issues: WealthchartsMaeIssue[]
}

interface RedisCursor {
  milliseconds: bigint
  sequence: bigint
}

interface ValidatedFill {
  inputIndex: number
  identity: string
  providerTradeId: string
  externalAccountId: string
  redisMessageId: string | null
  epoch: number
  fillTime: string
  contract: ParsedCmeFuturesContract
  direction: 1 | -1
  declaredClosing: boolean | null
  quantity: number
  price: number
  providerMae: number | null
}

interface OpenPosition {
  sequence: number
  providerTradeId: string
  contract: ParsedCmeFuturesContract
  direction: 1 | -1
  openedAt: string
  averageEntryPrice: number
  quantity: number
  peakQuantity: number
  sourceFillIds: string[]
  providerMetricExpectedCount: number
  providerMaeValues: number[]
  observedExecutionCount: number
  observedLossLowerBound: number | null
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseRedisCursor(value: string | null): RedisCursor | null {
  if (!value) return null
  const match = value.match(/^(\d+)-(\d+)$/)
  if (!match) return null
  try {
    return { milliseconds: BigInt(match[1]), sequence: BigInt(match[2]) }
  } catch {
    return null
  }
}

function compareRedisCursor(a: RedisCursor, b: RedisCursor): number {
  if (a.milliseconds < b.milliseconds) return -1
  if (a.milliseconds > b.milliseconds) return 1
  if (a.sequence < b.sequence) return -1
  if (a.sequence > b.sequence) return 1
  return 0
}

function fillIdentity(fill: WealthchartsMaeFill, inputIndex: number): string {
  const redisId = typeof fill.redisMessageId === 'string'
    ? fill.redisMessageId.trim()
    : ''
  if (redisId) return `redis:${redisId}`
  const fillId = fill.fillId == null ? '' : String(fill.fillId).trim()
  return fillId ? `fill:${fillId}` : `input:${inputIndex}`
}

function issueIdentity(fill: WealthchartsMaeFill, inputIndex: number): string {
  const id = fill.fillId == null ? '' : String(fill.fillId).trim()
  if (id) return id
  const redisId = typeof fill.redisMessageId === 'string'
    ? fill.redisMessageId.trim()
    : ''
  return redisId || `input:${inputIndex}`
}

function parseSideAndIntent(
  side: unknown,
  isClosing: boolean | null | undefined,
): { direction: 1 | -1; declaredClosing: boolean | null; contradictory: boolean } | null {
  if (typeof side !== 'string') return null
  const normalized = side.trim().toUpperCase()
  let direction: 1 | -1
  let sideIntent: boolean | null = null
  if (normalized === 'B' || normalized === 'BUY') direction = 1
  else if (normalized === 'S' || normalized === 'SELL') direction = -1
  else if (normalized === 'ENTERLONG') {
    direction = 1
    sideIntent = false
  } else if (normalized === 'EXITLONG') {
    direction = -1
    sideIntent = true
  } else if (normalized === 'ENTERSHORT') {
    direction = -1
    sideIntent = false
  } else if (normalized === 'EXITSHORT') {
    direction = 1
    sideIntent = true
  } else {
    return null
  }

  const flagIntent = typeof isClosing === 'boolean' ? isClosing : null
  return {
    direction,
    declaredClosing: sideIntent ?? flagIntent,
    contradictory: sideIntent != null && flagIntent != null && sideIntent !== flagIntent,
  }
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function maxOrNull(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value != null && Number.isFinite(value))
  return known.length > 0 ? Math.max(...known) : null
}

export function scanWealthchartsTradeHistoryMae(input: {
  accountId: string
  fills: readonly WealthchartsMaeFill[]
  thresholdDollars: number
}): WealthchartsMaeCycleSummary {
  const fills = Array.isArray(input.fills) ? input.fills : []
  const accountId = typeof input.accountId === 'string' ? input.accountId.trim() : ''
  const threshold = finiteNumber(input.thresholdDollars)
  const validThreshold = threshold != null && threshold > 0
  const issues: WealthchartsMaeIssue[] = []
  const validatedRows: ValidatedFill[] = []
  const invalidProviderTradeIds = new Set<string>()
  const seenRedisCursors = new Set<string>()

  const pushIssue = (
    code: WealthchartsMaeIssueCode,
    fill: WealthchartsMaeFill | null,
    inputIndex: number | null,
    contract: string | null = null,
  ) => {
    issues.push({
      code,
      inputIndex,
      fillId: fill && inputIndex != null ? issueIdentity(fill, inputIndex) : null,
      contract,
    })
  }

  if (!accountId) pushIssue('invalid_account_id', null, null)
  if (!validThreshold) pushIssue('invalid_threshold', null, null)

  const lifecycleScan = scanWealthchartsProviderTradeIntervals(
    accountId,
    fills.map(fill => ({
      providerTradeId: fill?.providerTradeId ?? null,
      movementType: fill?.side ?? null,
      movementQuantity: fill?.quantity ?? null,
      fillTime: fill?.fillTime ?? null,
      executionTimeVerified: fill?.executionTimeVerified ?? null,
      symbol: fill?.symbol ?? null,
      redisMessageId: fill?.redisMessageId ?? null,
    })),
  )
  const completeProviderTradeIds = new Set(
    [...lifecycleScan.intervals, ...lifecycleScan.openPositions]
      .map(position => position.providerTradeId),
  )
  const inputIndexByRedisId = new Map<string, number>()
  fills.forEach((fill, index) => {
    const redisId = String(fill?.redisMessageId ?? '').trim()
    if (redisId && !inputIndexByRedisId.has(redisId)) inputIndexByRedisId.set(redisId, index)
  })
  for (const lifecycleIssue of lifecycleScan.issues) {
    const inputIndex = lifecycleIssue.redisMessageId
      ? inputIndexByRedisId.get(lifecycleIssue.redisMessageId) ?? null
      : null
    const sourceFill = inputIndex == null ? null : fills[inputIndex]
    pushIssue(
      lifecycleIssue.code === 'missing_provider_trade_id'
        ? 'missing_provider_trade_id'
        : lifecycleIssue.code === 'ambiguous_same_time_order'
          ? 'ambiguous_same_time_order'
        : 'invalid_provider_trade_lifecycle',
      sourceFill,
      inputIndex,
      sourceFill ? parseCmeFuturesContract(sourceFill.symbol)?.contract ?? null : null,
    )
  }

  fills.forEach((fill, inputIndex) => {
    let rejected = false
    const providerTradeId = typeof fill?.providerTradeId === 'string'
      ? fill.providerTradeId.trim()
      : ''
    if (!providerTradeId || !completeProviderTradeIds.has(providerTradeId)) {
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }
    const rowAccount = typeof fill?.externalAccountId === 'string'
      ? fill.externalAccountId.trim()
      : ''
    if (!accountId || rowAccount !== accountId) {
      pushIssue('mixed_account', fill, inputIndex)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    const redisMessageId = typeof fill?.redisMessageId === 'string'
      ? fill.redisMessageId.trim() || null
      : null
    if (redisMessageId) {
      const cursor = parseRedisCursor(redisMessageId)
      const cursorKey = cursor
        ? `${cursor.milliseconds.toString()}-${cursor.sequence.toString()}`
        : redisMessageId
      if (seenRedisCursors.has(cursorKey)) {
        pushIssue('duplicate_redis_cursor', fill, inputIndex)
        rejected = true
        if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
      } else {
        seenRedisCursors.add(cursorKey)
      }
    }

    const epoch = typeof fill?.fillTime === 'string'
      ? new Date(fill.fillTime).getTime()
      : NaN
    if (!Number.isFinite(epoch)) {
      pushIssue('invalid_fill_time', fill, inputIndex)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    const rawSymbol = typeof fill?.symbol === 'string' ? fill.symbol.trim() : ''
    const contract = parseCmeFuturesContract(rawSymbol)
    if (!rawSymbol) {
      pushIssue('invalid_symbol', fill, inputIndex)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    } else if (!contract) {
      pushIssue('unsupported_symbol', fill, inputIndex)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    const side = parseSideAndIntent(fill?.side, fill?.isClosing)
    if (!side) {
      pushIssue('invalid_side', fill, inputIndex, contract?.contract ?? null)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    } else if (side.contradictory) {
      pushIssue('contradictory_fill_intent', fill, inputIndex, contract?.contract ?? null)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    const quantity = finiteNumber(fill?.quantity)
    if (quantity == null || quantity <= 0) {
      pushIssue('invalid_quantity', fill, inputIndex, contract?.contract ?? null)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    const price = finiteNumber(fill?.price)
    if (price == null) {
      pushIssue('invalid_price', fill, inputIndex, contract?.contract ?? null)
      rejected = true
      if (providerTradeId) invalidProviderTradeIds.add(providerTradeId)
    }

    let providerMae: number | null = null
    if (fill?.mae != null) {
      const parsedMae = finiteNumber(fill.mae)
      if (parsedMae == null) {
        pushIssue('invalid_provider_mae', fill, inputIndex, contract?.contract ?? null)
      } else {
        providerMae = Math.abs(parsedMae)
      }
    }

    if (rejected || !contract || !side || quantity == null || price == null) return
    validatedRows.push({
      inputIndex,
      identity: fillIdentity(fill, inputIndex),
      providerTradeId,
      externalAccountId: rowAccount,
      redisMessageId,
      epoch,
      fillTime: new Date(epoch).toISOString(),
      contract,
      direction: side.direction,
      declaredClosing: side.declaredClosing,
      quantity,
      price,
      providerMae,
    })
  })

  const valid = validatedRows.filter(fill => !invalidProviderTradeIds.has(fill.providerTradeId))

  const buckets = new Map<string, ValidatedFill[]>()
  for (const fill of valid) {
    const bucket = buckets.get(fill.providerTradeId) ?? []
    bucket.push(fill)
    buckets.set(fill.providerTradeId, bucket)
  }

  const positions: WealthchartsPositionMaeEvidence[] = []
  let positionSequence = 0

  const startPosition = (
    fill: ValidatedFill,
    quantity: number = fill.quantity,
    carryProviderMetric: boolean = true,
  ): OpenPosition => ({
    sequence: positionSequence++,
    providerTradeId: fill.providerTradeId,
    contract: fill.contract,
    direction: fill.direction,
    openedAt: fill.fillTime,
    averageEntryPrice: fill.price,
    quantity,
    peakQuantity: quantity,
    sourceFillIds: [fill.identity],
    providerMetricExpectedCount: 1,
    providerMaeValues: carryProviderMetric && fill.providerMae != null
      ? [fill.providerMae]
      : [],
    observedExecutionCount: 0,
    observedLossLowerBound: null,
  })

  const addFillEvidence = (position: OpenPosition, fill: ValidatedFill) => {
    position.sourceFillIds.push(fill.identity)
    position.providerMetricExpectedCount += 1
    if (fill.providerMae != null) position.providerMaeValues.push(fill.providerMae)
  }

  const observePreFillPrice = (position: OpenPosition, price: number) => {
    const openPnl = position.direction
      * (price - position.averageEntryPrice)
      * position.quantity
      * position.contract.pointValueDollars
    const adverseLoss = Math.max(0, -openPnl)
    position.observedExecutionCount += 1
    position.observedLossLowerBound = Math.max(
      position.observedLossLowerBound ?? 0,
      adverseLoss,
    )
  }

  const emitPosition = (position: OpenPosition, closedAt: string | null) => {
    const providerReportedMaeDollars = position.providerMaeValues.length > 0
      ? Math.max(...position.providerMaeValues)
      : null
    const providerComplete = closedAt != null
      && position.providerMetricExpectedCount > 0
      && position.providerMaeValues.length === position.providerMetricExpectedCount
    const observed = position.observedLossLowerBound == null
      ? null
      : roundMoney(position.observedLossLowerBound)
    const provider = providerReportedMaeDollars == null
      ? null
      : roundMoney(providerReportedMaeDollars)

    const lowerBound = providerComplete
      ? provider
      : maxOrNull([provider, observed])
    let source: WealthchartsMaeEvidenceSource = 'unavailable'
    if (providerComplete) source = 'provider_reported'
    else if (lowerBound != null && provider != null && provider >= (observed ?? -Infinity)) {
      source = 'provider_reported'
    } else if (lowerBound != null) {
      source = 'observed_execution_loss_lower_bound'
    }

    const thresholdBreached = validThreshold
      && lowerBound != null
      && lowerBound >= (threshold as number)
    positions.push({
      positionId: `wc-mae-${position.providerTradeId}-${position.sequence}`,
      providerTradeId: position.providerTradeId,
      contract: position.contract.contract,
      root: position.contract.root,
      pointValueDollars: position.contract.pointValueDollars,
      direction: position.direction === 1 ? 'LONG' : 'SHORT',
      openedAt: position.openedAt,
      closedAt,
      peakQuantity: position.peakQuantity,
      sourceFillIds: position.sourceFillIds,
      observedExecutionCount: position.observedExecutionCount,
      observedExecutionLossLowerBoundDollars: observed,
      providerReportedMaeDollars: provider,
      maeDollars: providerComplete ? provider : null,
      lowerBoundDollars: lowerBound,
      source,
      complete: providerComplete,
      isLowerBound: !providerComplete,
      thresholdBreached,
    })
  }

  for (const [, bucket] of Array.from(buckets.entries())) {
    const contractKey = bucket[0]?.contract.contract ?? null
    if (!contractKey) continue
    bucket.sort((a, b) => {
      const timeOrder = a.epoch - b.epoch
      if (timeOrder !== 0) return timeOrder
      const aCursor = parseRedisCursor(a.redisMessageId)
      const bCursor = parseRedisCursor(b.redisMessageId)
      if (aCursor && bCursor) {
        const cursorOrder = compareRedisCursor(aCursor, bCursor)
        if (cursorOrder !== 0) return cursorOrder
      }
      return a.inputIndex - b.inputIndex
    })

    let ambiguousOrder = false
    for (let i = 0; i < bucket.length;) {
      let end = i + 1
      while (end < bucket.length && bucket[end].epoch === bucket[i].epoch) end += 1
      const sameTime = bucket.slice(i, end)
      const first = sameTime[0]
      const economicallyIdentical = sameTime.every(fill =>
        fill.direction === first.direction
        && fill.quantity === first.quantity
        && fill.price === first.price
        && fill.declaredClosing === first.declaredClosing,
      )
      if (end - i > 1 && !economicallyIdentical) {
        const fill = fills[bucket[i].inputIndex]
        pushIssue('ambiguous_same_time_order', fill, bucket[i].inputIndex, contractKey)
        ambiguousOrder = true
      }
      i = end
    }
    if (ambiguousOrder) continue

    let position: OpenPosition | null = null
    for (const fill of bucket) {
      if (!position) {
        if (fill.declaredClosing === true) {
          pushIssue(
            'orphan_closing_fill',
            fills[fill.inputIndex],
            fill.inputIndex,
            contractKey,
          )
          continue
        }
        position = startPosition(fill)
        continue
      }

      observePreFillPrice(position, fill.price)

      if (fill.direction === position.direction) {
        if (fill.declaredClosing === true) {
          pushIssue(
            'closing_direction_mismatch',
            fills[fill.inputIndex],
            fill.inputIndex,
            contractKey,
          )
          emitPosition(position, null)
          position = null
          break
        }
        addFillEvidence(position, fill)
        const nextQuantity = position.quantity + fill.quantity
        position.averageEntryPrice = (
          position.averageEntryPrice * position.quantity + fill.price * fill.quantity
        ) / nextQuantity
        position.quantity = nextQuantity
        position.peakQuantity = Math.max(position.peakQuantity, nextQuantity)
        continue
      }

      if (fill.declaredClosing === true && fill.quantity > position.quantity + Number.EPSILON) {
        pushIssue(
          'overclosing_fill',
          fills[fill.inputIndex],
          fill.inputIndex,
          contractKey,
        )
        emitPosition(position, null)
        position = null
        break
      }

      addFillEvidence(position, fill)
      if (fill.quantity < position.quantity - Number.EPSILON) {
        position.quantity -= fill.quantity
        continue
      }

      const residualQuantity: number = fill.quantity - position.quantity
      emitPosition(position, fill.fillTime)
      position = residualQuantity > Number.EPSILON

        ? startPosition(fill, residualQuantity, false)
        : null
    }

    if (position) emitPosition(position, null)
  }

  positions.sort((a, b) => {
    const timeOrder = new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime()
    return timeOrder !== 0 ? timeOrder : a.positionId.localeCompare(b.positionId)
  })

  const hardInputIssue = issues.length > 0
  const completePositions = positions.filter(position => position.complete).length
  const residualPositions = positions.filter(position => position.closedAt == null).length
  const scanComplete = fills.length > 0
    && !hardInputIssue
    && positions.length > 0
    && residualPositions === 0
    && completePositions === positions.length
  const breachingPositionIds = positions
    .filter(position => position.thresholdBreached)
    .map(position => position.positionId)

  const conclusiveThresholdBreach = validThreshold
    && !hardInputIssue
    && breachingPositionIds.length > 0
  const canConcludeClean = validThreshold && scanComplete && breachingPositionIds.length === 0
  const maxLowerBoundDollars = maxOrNull(positions.map(position => position.lowerBoundDollars))

  return {
    accountId,
    thresholdDollars: validThreshold ? threshold : null,
    conclusion: conclusiveThresholdBreach
      ? 'threshold_breached'
      : canConcludeClean
        ? 'clean'
        : 'unknown',
    conclusiveThresholdBreach,
    canConcludeClean,
    complete: scanComplete,
    maxLowerBoundDollars,
    breachingPositionIds,
    positions,
    coverage: {
      inputFillCount: fills.length,
      acceptedFillCount: valid.length,
      rejectedFillCount: fills.length - valid.length,
      closedPositionCount: positions.length - residualPositions,
      residualPositionCount: residualPositions,
      positionsWithCompleteProviderMae: completePositions,
      positionsUsingLowerBound: positions.length - completePositions,
    },
    issues,
  }
}
