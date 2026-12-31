import type { WcFillRow, TradeseaFillRow } from './db'
import type { WealthchartsTradeIntervalScan } from './wealthcharts-trade-history-scanner'
import {
  normalizeTradeseaFillsWithCoverage,
  type FillNormalizationResult,
  type NormalizedTradeRow,
} from './tradesea-trade-normalize'

export function wcSideToBuySell(side: string | null | undefined, _quantity: number | null | undefined): string | null {
  const m = (side || '').trim().toLowerCase()
  if (m === 'enterlong' || m === 'exitshort') return 'BUY'
  if (m === 'entershort' || m === 'exitlong') return 'SELL'
  const up = (side || '').trim().toUpperCase()
  if (up === 'B' || up === 'BUY') return 'BUY'
  if (up === 'S' || up === 'SELL') return 'SELL'
  return null
}

function stripWcExchangePrefix(sym: string | null | undefined): string | null {
  const s = (sym || '').trim()
  if (!s) return null
  const m = s.match(/^[A-Za-z]{1,4}\.(.+)$/)
  return m ? m[1] : s
}

export function wealthchartsFillsToDisplayRows(fills: WcFillRow[]) {
  if (!Array.isArray(fills)) return []
  return fills.map((fill) => ({
    id: `wc-${fill.externalAccountId}-${fill.fillId ?? (fill.redisMessageId ?? fill.fillTime)}`,
    symbol: fill.symbol ?? null,
    side: wcSideToBuySell(fill.side, fill.quantity),
    quantity: fill.quantity ?? null,
    entryPrice: null,
    exitPrice: fill.price ?? null,
    pnl: fill.grossPnl ?? null,
    commission: fill.commission ?? null,
    netPnl: fill.netPnl ?? null,
    openedAt: null,
    closedAt: fill.fillTime,
    durationSeconds: fill.holdSeconds ?? null,
    maxAdverseExcursion: fill.mae ?? null,
    maxFavorableExcursion: fill.mfe ?? null,
    createdAt: fill.fillTime,
  }))
}

export function normalizeWealthchartsFillsWithCoverage(fills: WcFillRow[]): FillNormalizationResult {
  if (!Array.isArray(fills) || fills.length === 0) {
    return normalizeTradeseaFillsWithCoverage([])
  }
  const mapped: TradeseaFillRow[] = fills.map((f) => ({
    externalAccountId: f.externalAccountId,
    fillId: f.fillId ?? null,
    fillTime: f.fillTime,
    symbol: stripWcExchangePrefix(f.symbol),
    exchange: f.exchange ?? null,
    side: wcSideToBuySell(f.side, f.quantity),
    quantity: f.quantity ?? null,
    price: f.price ?? null,
    grossPnl: f.grossPnl ?? null,
    netPnl: f.netPnl ?? null,
    commission: f.commission ?? null,
    isClosing: f.isClosing ?? null,
    mae: f.mae ?? null,
    mfe: f.mfe ?? null,
    holdSeconds: f.holdSeconds ?? null,
    sourceFilename: 'wealthcharts:stream',
  }))
  return normalizeTradeseaFillsWithCoverage(mapped)
}

export interface WealthchartsExactConductNormalizationInput {
  fills: WcFillRow[]
  lifecycleScan: WealthchartsTradeIntervalScan
  cycleStartIso: string
  cycleEndIso: string
}

export interface WealthchartsExactConductTradeRow extends NormalizedTradeRow {

  providerPositionId: string

  tradeId: string

  grossPnl: number | null
}

export interface WealthchartsExactConductNormalizationResult {
  trades: WealthchartsExactConductTradeRow[]
  coverage: FillNormalizationResult['coverage']
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function movementAction(value: unknown): 'enter' | 'exit' | null {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (normalized === 'enterlong' || normalized === 'entershort') return 'enter'
  if (normalized === 'exitlong' || normalized === 'exitshort') return 'exit'
  return null
}

function sumKnown(values: unknown[]): number | null {
  const known = values
    .map(finiteNumber)
    .filter((value): value is number => value != null)
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : null
}

function weightedMovementPrice(rows: WcFillRow[]): number | null {
  let totalQuantity = 0
  let weightedPrice = 0
  for (const row of rows) {
    const quantity = finiteNumber(row.movementQuantity)
    const price = finiteNumber(row.price)
    if (quantity == null || quantity <= 0 || price == null || price <= 0) return null
    totalQuantity += Math.abs(quantity)
    weightedPrice += Math.abs(quantity) * price
  }
  return totalQuantity > 0 ? weightedPrice / totalQuantity : null
}

function completeExcursionMetric(
  rows: WcFillRow[],
  field: 'mae' | 'mfe',
): number | null {
  const values = rows.map(row => finiteNumber(row[field]))
  if (values.length === 0 || values.some(value => value == null)) return null
  return (values as number[]).reduce(
    (selected, value) => Math.abs(value) > Math.abs(selected) ? value : selected,
    0,
  )
}

export function normalizeWealthchartsExactConductWithCoverage(
  input: WealthchartsExactConductNormalizationInput,
): WealthchartsExactConductNormalizationResult {
  const fills = Array.isArray(input.fills) ? input.fills : []

  const movementFills = fills.map(fill => ({
    ...fill,
    side: fill.movementType,
    quantity: fill.movementQuantity,
  }))
  const fillQuality = normalizeWealthchartsFillsWithCoverage(movementFills).coverage.fillQuality
  const startMs = Date.parse(input.cycleStartIso)
  const endMs = Date.parse(input.cycleEndIso)
  const exactWindowValid = Number.isFinite(startMs)
    && Number.isFinite(endMs)
    && startMs <= endMs

  const byProviderTradeId = new Map<string, WcFillRow[]>()
  for (const fill of fills) {
    const providerTradeId = String(fill.providerTradeId ?? '').trim()
    if (!providerTradeId) continue
    const group = byProviderTradeId.get(providerTradeId) ?? []
    group.push(fill)
    byProviderTradeId.set(providerTradeId, group)
  }

  const trades: WealthchartsExactConductTradeRow[] = []
  let omittedClosedPositionCount = 0
  if (exactWindowValid) {
    for (const interval of input.lifecycleScan.intervals) {
      const openedAt = interval.openedAt
      const closedAt = interval.closedAt
      const openedMs = openedAt ? Date.parse(openedAt) : NaN
      const closedMs = closedAt ? Date.parse(closedAt) : NaN
      if (!Number.isFinite(closedMs) || closedMs < startMs || closedMs > endMs) continue
      const group = byProviderTradeId.get(interval.providerTradeId) ?? []
      const entryRows = group.filter(row => movementAction(row.movementType) === 'enter')
      const exitRows = group.filter(row => movementAction(row.movementType) === 'exit')
      const entryPrice = weightedMovementPrice(entryRows)
      const exitPrice = weightedMovementPrice(exitRows)
      const netValues = group.map(row => finiteNumber(row.netPnl))

      if (
        group.length === 0
        || !Number.isFinite(openedMs)
        || entryPrice == null
        || exitPrice == null
        || netValues.some(value => value == null)
      ) {
        omittedClosedPositionCount++
        continue
      }

      const grossPnl = sumKnown(group.map(row => row.grossPnl))
      const netPnl = (netValues as number[]).reduce((sum, value) => sum + value, 0)
      const commission = sumKnown(group.map(row => row.commission))
      const durationSeconds = Math.max(
        0,
        Math.floor((closedMs - openedMs) / 1000),
      )
      trades.push({
        id: `wc-uuid-${interval.providerTradeId}`,
        tradeId: interval.providerTradeId,
        providerPositionId: interval.providerTradeId,
        symbol: interval.symbol,
        side: interval.side,
        quantity: interval.quantity,
        entryPrice,
        exitPrice,
        pnl: grossPnl,
        grossPnl,
        netPnl,
        commission,
        openedAt,
        closedAt,
        durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
        maxAdverseExcursion: completeExcursionMetric(group, 'mae'),
        maxFavorableExcursion: completeExcursionMetric(group, 'mfe'),
      })
    }
  }

  trades.sort((left, right) => String(left.closedAt ?? '').localeCompare(String(right.closedAt ?? '')))
  const residualQuantity = input.lifecycleScan.openPositions.reduce(
    (sum, position) => sum + Math.abs(position.quantity),
    0,
  )
  const lifecycleComplete = exactWindowValid
    && input.lifecycleScan.complete
    && omittedClosedPositionCount === 0
  const pairingComplete = lifecycleComplete
    && input.lifecycleScan.openPositions.length === 0
  const orphanClosingFillCount = input.lifecycleScan.issues.filter(issue =>
    issue.code === 'exit_before_entry' || issue.code === 'over_close',
  ).length

  return {
    trades,
    coverage: {
      complete: fillQuality.complete && pairingComplete,
      fillQuality,
      pairing: {
        complete: pairingComplete,
        closedPositionCount: trades.length,
        residualPositionCount: input.lifecycleScan.openPositions.length,
        residualQuantity,
        reversalCount: 0,
        orphanClosingFillCount,

        issues: [],
      },
    },
  }
}

export function wealthchartsFillsToTradeRows(fills: WcFillRow[]): NormalizedTradeRow[] {
  return normalizeWealthchartsFillsWithCoverage(fills).trades
}
