import type { TradeseaFillRow } from './db'

export interface NormalizedTradeRow {
  id: string

  providerPositionId: string
  symbol: string | null
  side: 'BUY' | 'SELL' | string | null
  quantity: number | null
  entryPrice: number | null
  exitPrice: number | null

  pnl: number | null

  netPnl: number | null
  commission: number | null
  openedAt: string | null
  closedAt: string | null

  durationSeconds: number | null

  maxAdverseExcursion: number | null
  maxFavorableExcursion: number | null

  maeReconstruction?: {
    entries: Array<{ timeIso: string; price: number; quantity: number }>
    exits: Array<{ timeIso: string; price: number; quantity: number }>
    realizedGrossPnl: number | null
    orderAmbiguousInstantsMs: number[]
  } | null
}

export type FillNormalizationIssueCode =
  | 'missing_account'
  | 'invalid_symbol'
  | 'invalid_side'
  | 'invalid_quantity'
  | 'invalid_fill_time'
  | 'invalid_price'
  | 'invalid_net_pnl'

export interface FillNormalizationIssue {
  inputIndex: number
  fillId: string | null
  code: FillNormalizationIssueCode
}

export type FillPairingIssueCode = 'orphan_closing_fill'

export interface FillPairingIssue {
  inputIndex: number
  fillId: string | null
  code: FillPairingIssueCode
}

export interface FillNormalizationCoverage {

  complete: boolean
  fillQuality: {
    complete: boolean
    inputFillCount: number
    acceptedFillCount: number
    rejectedFillCount: number
    issues: FillNormalizationIssue[]
  }
  pairing: {
    complete: boolean
    closedPositionCount: number
    residualPositionCount: number

    residualQuantity: number

    reversalCount: number

    orphanClosingFillCount: number
    issues: FillPairingIssue[]
  }
}

export interface FillNormalizationResult {
  trades: NormalizedTradeRow[]
  coverage: FillNormalizationCoverage
}

type Direction = 1 | -1

interface ValidatedFill extends TradeseaFillRow {
  externalAccountId: string
  fillTime: string
  symbol: string
  side: 'BUY' | 'SELL'
  quantity: number
  price: number
  netPnl: number
  inputIndex: number
}

interface FillFragment extends ValidatedFill {

  quantity: number
}

interface OpenPosition {
  direction: Direction
  remainingQuantity: number

  peakQuantity: number
  openingFills: FillFragment[]
  closingFills: FillFragment[]
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function canonicalSide(side: unknown): 'BUY' | 'SELL' | null {
  if (typeof side !== 'string') return null
  const normalized = side.trim().toUpperCase()
  if (normalized === 'B' || normalized === 'BUY') return 'BUY'
  if (normalized === 'S' || normalized === 'SELL') return 'SELL'
  return null
}

function fillIdentity(fill: TradeseaFillRow, inputIndex: number): string | null {
  if (fill.fillId != null && String(fill.fillId).trim()) return String(fill.fillId)
  return `input:${inputIndex}`
}

function sumKnown(values: Array<number | null | undefined>): number | null {
  const known = values.filter((value): value is number =>
    value != null && Number.isFinite(value),
  )
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : null
}

function splitCommission(value: number | null | undefined, closeRatio: number): [number | null, number | null] {
  const amount = finiteNumber(value)
  if (amount == null) return [null, null]
  const closing = amount * closeRatio

  return [closing, amount - closing]
}

function splitReversalFill(
  fill: ValidatedFill,
  closingQuantity: number,
): [FillFragment, FillFragment] {
  const ratio = closingQuantity / fill.quantity
  const [closingCommission, residualCommission] = splitCommission(fill.commission, ratio)
  const sourceGross = finiteNumber(fill.grossPnl)
  const sourceNet = fill.netPnl
  const closing: FillFragment = {
    ...fill,
    quantity: closingQuantity,
    grossPnl: sourceGross,
    netPnl: sourceNet,
    commission: closingCommission,
  }
  const residual: FillFragment = {
    ...fill,
    quantity: fill.quantity - closingQuantity,
    grossPnl: sourceGross == null ? null : 0,
    netPnl: 0,
    commission: residualCommission,
    mae: null,
    mfe: null,
    holdSeconds: null,
    isClosing: false,
  }
  return [closing, residual]
}

function cmeSessionDay(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find(p => p.type === t)?.value || ''
  const y = get('year'), mo = get('month'), da = get('day')
  const hrStr = get('hour')

  const hr = (hrStr === '24' ? 0 : parseInt(hrStr, 10))
  if (!y || !mo || !da) return ''
  if (Number.isFinite(hr) && hr >= 16) {

    const next = new Date(Date.UTC(parseInt(y, 10), parseInt(mo, 10) - 1, parseInt(da, 10) + 1))
    return next.toISOString().slice(0, 10)
  }
  return `${y}-${mo}-${da}`
}

export function normalizeTradeseaFillsWithCoverage(
  fills: TradeseaFillRow[],
): FillNormalizationResult {
  const input = Array.isArray(fills) ? fills : []
  const issues: FillNormalizationIssue[] = []
  const valid: ValidatedFill[] = []

  const reject = (
    fill: TradeseaFillRow,
    inputIndex: number,
    code: FillNormalizationIssueCode,
  ) => {
    issues.push({ inputIndex, fillId: fillIdentity(fill, inputIndex), code })
  }

  input.forEach((fill, inputIndex) => {
    const account = typeof fill.externalAccountId === 'string'
      ? fill.externalAccountId.trim()
      : ''
    const symbol = typeof fill.symbol === 'string' ? fill.symbol.trim() : ''
    const side = canonicalSide(fill.side)
    const quantity = finiteNumber(fill.quantity)
    const price = finiteNumber(fill.price)
    const netPnl = finiteNumber(fill.netPnl)
    const fillEpoch = typeof fill.fillTime === 'string'
      ? new Date(fill.fillTime).getTime()
      : NaN

    let rejected = false
    if (!account) {
      reject(fill, inputIndex, 'missing_account')
      rejected = true
    }
    if (!symbol) {
      reject(fill, inputIndex, 'invalid_symbol')
      rejected = true
    }
    if (!side) {
      reject(fill, inputIndex, 'invalid_side')
      rejected = true
    }
    if (quantity == null || quantity <= 0) {
      reject(fill, inputIndex, 'invalid_quantity')
      rejected = true
    }
    if (!Number.isFinite(fillEpoch)) {
      reject(fill, inputIndex, 'invalid_fill_time')
      rejected = true
    }
    if (price == null || price <= 0) {
      reject(fill, inputIndex, 'invalid_price')
      rejected = true
    }
    if (netPnl == null) {
      reject(fill, inputIndex, 'invalid_net_pnl')
      rejected = true
    }
    if (rejected || !side || quantity == null || price == null || netPnl == null) return

    valid.push({
      ...fill,
      externalAccountId: account,
      symbol,
      side,
      quantity,
      price,
      netPnl,
      inputIndex,
    })
  })

  valid.sort((a, b) => {
    const accountOrder = a.externalAccountId.localeCompare(b.externalAccountId)
    if (accountOrder !== 0) return accountOrder
    const symbolOrder = a.symbol.localeCompare(b.symbol)
    if (symbolOrder !== 0) return symbolOrder
    const timeOrder = new Date(a.fillTime).getTime() - new Date(b.fillTime).getTime()
    return timeOrder !== 0 ? timeOrder : a.inputIndex - b.inputIndex
  })

  const buckets = new Map<string, ValidatedFill[]>()
  for (const fill of valid) {
    const key = `${fill.externalAccountId}|${fill.symbol}|${cmeSessionDay(fill.fillTime)}`
    const group = buckets.get(key) ?? []
    group.push(fill)
    buckets.set(key, group)
  }

  const trades: NormalizedTradeRow[] = []
  let closedPositionCount = 0
  let residualPositionCount = 0
  let residualQuantity = 0
  let reversalCount = 0
  const pairingIssues: FillPairingIssue[] = []

  const emitPosition = (
    key: string,
    position: OpenPosition,
    fullyClosed: boolean,
    closedAt: string | null,
  ) => {
    const all = [...position.openingFills, ...position.closingFills]
    if (all.length === 0) return

    const openingQuantity = position.openingFills.reduce((sum, fill) => sum + fill.quantity, 0)
    const openingPriceTotal = position.openingFills.reduce(
      (sum, fill) => sum + fill.quantity * fill.price,
      0,
    )
    const closingQuantity = position.closingFills.reduce((sum, fill) => sum + fill.quantity, 0)
    const closingPriceTotal = position.closingFills.reduce(
      (sum, fill) => sum + fill.quantity * fill.price,
      0,
    )
    const openedAt = position.openingFills[0]?.fillTime ?? null
    const finiteMetric = (value: unknown): value is number =>
      value != null && Number.isFinite(Number(value))
    const maeComplete = all.every(fill => finiteMetric(fill.mae))
    const mfeComplete = all.every(fill => finiteMetric(fill.mfe))
    const maxAdverseExcursion = maeComplete
      ? all.map(fill => Number(fill.mae)).reduce((worst, value) =>
          Math.abs(value) > Math.abs(worst) ? value : worst, 0)
      : null
    const maxFavorableExcursion = mfeComplete
      ? all.map(fill => Number(fill.mfe)).reduce((best, value) =>
          Math.abs(value) > Math.abs(best) ? value : best, 0)
      : null
    const timestampDurationSeconds = fullyClosed && openedAt && closedAt
      ? Math.max(0, Math.floor(
          (new Date(closedAt).getTime() - new Date(openedAt).getTime()) / 1000,
        ))
      : null
    const suppliedHoldSeconds = all
      .map(fill => finiteNumber(fill.holdSeconds))
      .filter((value): value is number => value != null && value >= 0)
    const durationSeconds = timestampDurationSeconds
      ?? (suppliedHoldSeconds.length > 0 ? Math.max(...suppliedHoldSeconds) : null)

    const id = `tsea-norm-${key}-${fillIdentity(all[0], all[0].inputIndex)}`
    const reconstructionEntries = position.openingFills.map(fill => ({
      timeIso: fill.fillTime,
      price: fill.price,
      quantity: fill.quantity,
    }))
    const reconstructionExits = position.closingFills.map(fill => ({
      timeIso: fill.fillTime,
      price: fill.price,
      quantity: fill.quantity,
    }))
    const exactGrossValues = all.map(fill => finiteNumber(fill.grossPnl))
    const realizedGrossPnl = exactGrossValues.every(
      (value): value is number => value != null,
    )
      ? exactGrossValues.reduce((sum, value) => sum + value, 0)
      : null
    const entryInstants = new Set(
      reconstructionEntries.map(leg => Date.parse(leg.timeIso)),
    )
    const orderAmbiguousInstantsMs = Array.from(new Set(
      reconstructionExits
        .map(leg => Date.parse(leg.timeIso))
        .filter(instant => entryInstants.has(instant)),
    )).filter(Number.isFinite)

    trades.push({
      id,
      providerPositionId: id,
      symbol: all[0].symbol,
      side: position.direction === 1 ? 'BUY' : 'SELL',

      quantity: position.peakQuantity,
      entryPrice: openingQuantity > 0 ? openingPriceTotal / openingQuantity : null,
      exitPrice: closingQuantity > 0 ? closingPriceTotal / closingQuantity : null,
      pnl: sumKnown(all.map(fill => finiteNumber(fill.grossPnl))),
      netPnl: sumKnown(all.map(fill => finiteNumber(fill.netPnl))),
      commission: sumKnown(all.map(fill => finiteNumber(fill.commission))),
      openedAt,

      closedAt: fullyClosed ? closedAt : null,
      durationSeconds,
      maxAdverseExcursion,
      maxFavorableExcursion,
      maeReconstruction: fullyClosed
        ? {
            entries: reconstructionEntries,
            exits: reconstructionExits,
            realizedGrossPnl,
            orderAmbiguousInstantsMs,
          }
        : null,
    })
  }

  for (const [key, group] of Array.from(buckets.entries())) {
    let position: OpenPosition | null = null

    for (const fill of group) {
      const direction: Direction = fill.side === 'BUY' ? 1 : -1
      const fragment: FillFragment = { ...fill }
      if (!position) {

        if (fill.isClosing === true) {
          pairingIssues.push({
            inputIndex: fill.inputIndex,
            fillId: fillIdentity(fill, fill.inputIndex),
            code: 'orphan_closing_fill',
          })
          continue
        }
        position = {
          direction,
          remainingQuantity: fill.quantity,
          peakQuantity: fill.quantity,
          openingFills: [fragment],
          closingFills: [],
        }
        continue
      }

      if (position.direction === direction) {
        position.openingFills.push(fragment)
        position.remainingQuantity += fill.quantity
        position.peakQuantity = Math.max(
          position.peakQuantity,
          position.remainingQuantity,
        )
        continue
      }

      const closingQuantity = Math.min(position.remainingQuantity, fill.quantity)
      const isReversal = fill.quantity > position.remainingQuantity
      let closingFragment = fragment
      let residualFragment: FillFragment | null = null
      if (isReversal) {
        ;[closingFragment, residualFragment] = splitReversalFill(fill, closingQuantity)
        reversalCount += 1
      }
      position.closingFills.push(closingFragment)
      position.remainingQuantity -= closingQuantity

      if (position.remainingQuantity <= Number.EPSILON) {
        emitPosition(key, position, true, fill.fillTime)
        closedPositionCount += 1
        position = residualFragment
          ? {
              direction,
              remainingQuantity: residualFragment.quantity,
              peakQuantity: residualFragment.quantity,
              openingFills: [residualFragment],
              closingFills: [],
            }
          : null
      }
    }

    if (position) {
      emitPosition(key, position, false, null)
      residualPositionCount += 1
      residualQuantity += position.remainingQuantity
    }
  }

  trades.sort((a, b) => {
    const aTime = a.closedAt ?? a.openedAt ?? ''
    const bTime = b.closedAt ?? b.openedAt ?? ''
    return aTime.localeCompare(bTime)
  })

  const fillQualityComplete = issues.length === 0
  const pairingComplete = residualPositionCount === 0 && pairingIssues.length === 0
  return {
    trades,
    coverage: {
      complete: fillQualityComplete && pairingComplete,
      fillQuality: {
        complete: fillQualityComplete,
        inputFillCount: input.length,
        acceptedFillCount: valid.length,
        rejectedFillCount: input.length - valid.length,
        issues,
      },
      pairing: {
        complete: pairingComplete,
        closedPositionCount,
        residualPositionCount,
        residualQuantity,
        reversalCount,
        orphanClosingFillCount: pairingIssues.length,
        issues: pairingIssues,
      },
    },
  }
}

export function tradeseaFillsToTradeRows(fills: TradeseaFillRow[]): NormalizedTradeRow[] {
  return normalizeTradeseaFillsWithCoverage(fills).trades
}
