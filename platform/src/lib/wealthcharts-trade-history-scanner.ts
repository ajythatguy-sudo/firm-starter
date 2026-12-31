import type { PositionInterval } from './payout-conduct-checks'

const QUANTITY_EPSILON = 1e-9

export interface WealthchartsTradeMovement {
  providerTradeId?: string | null
  movementType?: string | null
  movementQuantity?: number | null

  orderQuantity?: number | null
  fillTime?: string | null

  executionTimeVerified?: boolean | null
  symbol?: string | null
  redisMessageId?: string | null
}

export type WealthchartsTradeIntervalIssueCode =
  | 'missing_provider_trade_id'
  | 'invalid_movement_type'
  | 'invalid_movement_quantity'
  | 'invalid_movement_timestamp'
  | 'unverified_movement_timestamp'
  | 'ambiguous_same_time_order'
  | 'missing_symbol'
  | 'mixed_symbol_group'
  | 'mixed_direction_group'
  | 'exit_before_entry'
  | 'over_close'
  | 'multiple_position_lifecycles'
  | 'unmatched_entry'

export interface WealthchartsTradeIntervalIssue {
  code: WealthchartsTradeIntervalIssueCode
  providerTradeId: string | null
  redisMessageId: string | null
  detail: string
}

export interface WealthchartsExactPositionInterval extends PositionInterval {
  providerTradeId: string
}

export interface WealthchartsExactOpenPosition {
  accountId: string
  providerTradeId: string
  symbol: string
  side: 'BUY' | 'SELL'
  quantity: number
  openedAt: string
}

export interface WealthchartsTradeIntervalScan {
  intervals: WealthchartsExactPositionInterval[]

  openPositions: WealthchartsExactOpenPosition[]
  complete: boolean
  rowsScanned: number
  groupsScanned: number
  completeGroupCount: number
  incompleteGroupCount: number

  sameTimestampMixedActionGroupCount: number

  structurallyResolvedSameTimestampGroupCount: number

  orderQuantityConflicts: Array<{
    providerTradeId: string
    redisMessageId: string | null
    movementQuantity: number
    orderQuantity: number
  }>
  issues: WealthchartsTradeIntervalIssue[]
}

type MovementIntent = {
  action: 'enter' | 'exit'
  direction: 1 | -1
}

function movementIntent(value: unknown): MovementIntent | null {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (normalized === 'enterlong') return { action: 'enter', direction: 1 }
  if (normalized === 'exitlong') return { action: 'exit', direction: 1 }
  if (normalized === 'entershort') return { action: 'enter', direction: -1 }
  if (normalized === 'exitshort') return { action: 'exit', direction: -1 }
  return null
}

function providerContractSymbol(value: unknown): string {
  let symbol = String(value ?? '').trim().toUpperCase()
  if (symbol.startsWith('/')) symbol = symbol.slice(1)
  const prefixed = symbol.match(/^[A-Z][A-Z0-9_-]{0,15}[.:](.+)$/)
  if (prefixed) {
    symbol = prefixed[1]
    if (symbol.startsWith('/')) symbol = symbol.slice(1)
  }
  return symbol
}

function cursorParts(cursor: string | null | undefined): [string, string] | null {
  const match = /^(\d+)-(\d+)$/.exec(String(cursor ?? '').trim())
  if (!match) return null
  return [match[1].replace(/^0+(?=\d)/, ''), match[2].replace(/^0+(?=\d)/, '')]
}

function compareUnsigned(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  return left === right ? 0 : left < right ? -1 : 1
}

function compareRows(left: WealthchartsTradeMovement, right: WealthchartsTradeMovement): number {
  const timeOrder = Date.parse(String(left.fillTime ?? '')) - Date.parse(String(right.fillTime ?? ''))
  if (timeOrder !== 0) return timeOrder
  const leftCursor = cursorParts(left.redisMessageId)
  const rightCursor = cursorParts(right.redisMessageId)
  if (leftCursor && rightCursor) {
    const millisecondOrder = compareUnsigned(leftCursor[0], rightCursor[0])
    if (millisecondOrder !== 0) return millisecondOrder
    const sequenceOrder = compareUnsigned(leftCursor[1], rightCursor[1])
    if (sequenceOrder !== 0) return sequenceOrder
  }
  return String(left.redisMessageId ?? '').localeCompare(String(right.redisMessageId ?? ''))
}

export function scanWealthchartsProviderTradeIntervals(
  accountId: string,
  fills: ReadonlyArray<WealthchartsTradeMovement>,
): WealthchartsTradeIntervalScan {
  const issues: WealthchartsTradeIntervalIssue[] = []
  const orderQuantityConflicts: WealthchartsTradeIntervalScan['orderQuantityConflicts'] = []
  const groups = new Map<string, WealthchartsTradeMovement[]>()

  for (const row of Array.isArray(fills) ? fills : []) {
    const providerTradeId = String(row.providerTradeId ?? '').trim()
    if (!providerTradeId) {
      issues.push({
        code: 'missing_provider_trade_id',
        providerTradeId: null,
        redisMessageId: row.redisMessageId ?? null,
        detail: 'Movement has no WealthCharts trade.trade UUID.',
      })
      continue
    }
    const bucket = groups.get(providerTradeId) ?? []
    bucket.push(row)
    groups.set(providerTradeId, bucket)
  }

  const intervals: WealthchartsExactPositionInterval[] = []
  const openPositions: WealthchartsExactOpenPosition[] = []
  let incompleteGroupCount = 0
  let sameTimestampMixedActionGroupCount = 0
  let structurallyResolvedSameTimestampGroupCount = 0

  for (const [providerTradeId, groupRows] of Array.from(groups.entries())) {
    const groupIssues: WealthchartsTradeIntervalIssue[] = []
    const addIssue = (
      code: WealthchartsTradeIntervalIssueCode,
      row: WealthchartsTradeMovement | null,
      detail: string,
    ) => groupIssues.push({
      code,
      providerTradeId,
      redisMessageId: row?.redisMessageId ?? null,
      detail,
    })

    const normalized = groupRows.map((row: WealthchartsTradeMovement) => {
      const intent = movementIntent(row.movementType)
      const quantity = Math.abs(Number(row.movementQuantity))
      const orderQuantity = row.orderQuantity == null ? null : Math.abs(Number(row.orderQuantity))
      const timestampMs = Date.parse(String(row.fillTime ?? ''))
      const symbol = providerContractSymbol(row.symbol)
      if (!intent) addIssue('invalid_movement_type', row, `Unsupported movement type: ${String(row.movementType ?? '')}`)
      if (!Number.isFinite(quantity) || quantity <= 0) {
        addIssue('invalid_movement_quantity', row, `Invalid trade.exec_qty: ${String(row.movementQuantity ?? '')}`)
      }
      if (orderQuantity != null
        && Number.isFinite(orderQuantity)
        && Number.isFinite(quantity)
        && Math.abs(orderQuantity - quantity) > QUANTITY_EPSILON) {

        orderQuantityConflicts.push({
          providerTradeId,
          redisMessageId: row.redisMessageId ?? null,
          movementQuantity: quantity,
          orderQuantity,
        })
      }
      if (!Number.isFinite(timestampMs)) addIssue('invalid_movement_timestamp', row, 'Movement has no valid execution timestamp.')
      if (row.executionTimeVerified !== true) {
        addIssue(
          'unverified_movement_timestamp',
          row,
          'Movement timestamp did not come from WealthCharts trade.mov_time.',
        )
      }
      if (!symbol) addIssue('missing_symbol', row, 'Movement has no contract symbol.')
      return { row, intent, quantity, timestampMs, symbol }
    })

    const symbols = new Set(normalized.map((row: { symbol: string }) => row.symbol).filter(Boolean))
    if (symbols.size > 1) addIssue('mixed_symbol_group', null, 'One provider trade UUID contains multiple symbols.')
    const directions = new Set(normalized
      .map((row: { intent: MovementIntent | null }) => row.intent?.direction)
      .filter((value: 1 | -1 | undefined): value is 1 | -1 => value != null))
    if (directions.size > 1) addIssue('mixed_direction_group', null, 'One provider trade UUID mixes long and short intents.')

    if (groupIssues.length > 0) {
      incompleteGroupCount++
      issues.push(...groupIssues)
      continue
    }

    const ordered = [...normalized].sort((left, right) => compareRows(left.row, right.row))
    type ReplayState = {
      openQuantity: number
      maxOpenQuantity: number
      openedAt: string | null
      closedAt: string | null
      closedOnce: boolean
    }
    type ReplayFailure = {
      code: WealthchartsTradeIntervalIssueCode
      row: WealthchartsTradeMovement | null
      detail: string
    }
    type ReplayResult = { state: ReplayState; failure: ReplayFailure | null }
    let state: ReplayState = {
      openQuantity: 0,
      maxOpenQuantity: 0,
      openedAt: null,
      closedAt: null,
      closedOnce: false,
    }

    const replayAction = (
      base: ReplayState,
      action: 'enter' | 'exit',
      quantity: number,
      timestampMs: number,
      row: WealthchartsTradeMovement | null,
    ): ReplayResult => {
      const next = { ...base }
      if (quantity <= QUANTITY_EPSILON) return { state: next, failure: null }
      if (action === 'enter') {
        if (next.closedOnce || next.closedAt != null) {
          return {
            state: next,
            failure: {
              code: 'multiple_position_lifecycles',
              row,
              detail: 'A provider trade UUID reopened after reaching flat.',
            },
          }
        }
        if (next.openedAt == null) next.openedAt = new Date(timestampMs).toISOString()
        next.openQuantity += quantity
        next.maxOpenQuantity = Math.max(next.maxOpenQuantity, next.openQuantity)
        return { state: next, failure: null }
      }

      if (next.closedOnce && next.openQuantity <= QUANTITY_EPSILON) {
        return {
          state: next,
          failure: {
            code: 'over_close',
            row,
            detail: `Exit quantity ${quantity} arrived after this provider trade UUID was already flat.`,
          },
        }
      }
      if (next.openedAt == null || next.openQuantity <= QUANTITY_EPSILON) {
        return {
          state: next,
          failure: {
            code: 'exit_before_entry',
            row,
            detail: 'Exit movement has no preceding entry in this provider trade UUID.',
          },
        }
      }
      if (quantity - next.openQuantity > QUANTITY_EPSILON) {
        return {
          state: next,
          failure: {
            code: 'over_close',
            row,
            detail: `Exit quantity ${quantity} exceeds open quantity ${next.openQuantity}.`,
          },
        }
      }
      next.openQuantity -= quantity
      if (Math.abs(next.openQuantity) <= QUANTITY_EPSILON) {
        next.openQuantity = 0
        next.closedAt = new Date(timestampMs).toISOString()
        next.closedOnce = true
      }
      return { state: next, failure: null }
    }

    const replaySequence = (
      base: ReplayState,
      actions: Array<{
        action: 'enter' | 'exit'
        quantity: number
        row: WealthchartsTradeMovement | null
      }>,
      timestampMs: number,
    ): ReplayResult => {
      let result: ReplayResult = { state: { ...base }, failure: null }
      for (const action of actions) {
        result = replayAction(
          result.state,
          action.action,
          action.quantity,
          timestampMs,
          action.row,
        )
        if (result.failure) return result
      }
      return result
    }

    const sameStructure = (left: ReplayState, right: ReplayState): boolean =>
      Math.abs(left.openQuantity - right.openQuantity) <= QUANTITY_EPSILON
      && Math.abs(left.maxOpenQuantity - right.maxOpenQuantity) <= QUANTITY_EPSILON
      && left.openedAt === right.openedAt
      && left.closedAt === right.closedAt
      && left.closedOnce === right.closedOnce

    const replayAllSameTimestampOrders = (
      base: ReplayState,
      batch: typeof ordered,
      timestampMs: number,
    ): { states: ReplayState[]; firstFailure: ReplayFailure | null; bounded: boolean } => {

      if (batch.length > 12) return { states: [], firstFailure: null, bounded: false }

      const fullMask = (1 << batch.length) - 1
      const frontier = new Map<number, ReplayState[]>([[0, [{ ...base }]]])
      let firstFailure: ReplayFailure | null = null

      for (let mask = 0; mask < fullMask; mask++) {
        const states = frontier.get(mask) ?? []
        for (const candidate of states) {
          for (let movementIndex = 0; movementIndex < batch.length; movementIndex++) {
            const bit = 1 << movementIndex
            if ((mask & bit) !== 0) continue
            const movement = batch[movementIndex]
            const result = replayAction(
              candidate,
              movement.intent!.action,
              movement.quantity,
              timestampMs,
              movement.row,
            )
            if (result.failure) {
              firstFailure ??= result.failure
              continue
            }
            const nextMask = mask | bit
            const nextStates = frontier.get(nextMask) ?? []
            if (!nextStates.some(existing => sameStructure(existing, result.state))) {
              nextStates.push(result.state)
              frontier.set(nextMask, nextStates)
            }
          }
        }
      }

      return {
        states: frontier.get(fullMask) ?? [],
        firstFailure,
        bounded: true,
      }
    }

    let groupHadMixedTimestamp = false
    for (let index = 0; index < ordered.length;) {
      let end = index + 1
      while (end < ordered.length && ordered[end].timestampMs === ordered[index].timestampMs) end++
      const batch = ordered.slice(index, end)
      const entries = batch.filter(movement => movement.intent!.action === 'enter')
      const exits = batch.filter(movement => movement.intent!.action === 'exit')
      const entryQuantity = entries.reduce((sum, movement) => sum + movement.quantity, 0)
      const exitQuantity = exits.reduce((sum, movement) => sum + movement.quantity, 0)
      const timestampMs = batch[0].timestampMs
      const entry = { action: 'enter' as const, quantity: entryQuantity, row: entries[0]?.row ?? null }
      const exit = { action: 'exit' as const, quantity: exitQuantity, row: exits[0]?.row ?? null }

      if (entries.length > 0 && exits.length > 0) {
        groupHadMixedTimestamp = true
        const explored = replayAllSameTimestampOrders(state, batch, timestampMs)
        if (!explored.bounded) {
          addIssue(
            'ambiguous_same_time_order',
            batch[0].row,
            'More than 12 provider movements share one trade.mov_time; exact lifecycle order is not safely bounded.',
          )
          break
        }
        if (explored.states.length === 0) {

          const entryFirst = replaySequence(state, [entry, exit], timestampMs)
          const exitFirst = replaySequence(state, [exit, entry], timestampMs)
          const failure = entryFirst.failure ?? exitFirst.failure ?? explored.firstFailure!
          addIssue(failure.code, failure.row, failure.detail)
          break
        }
        if (explored.states.length > 1) {
          addIssue(
            'ambiguous_same_time_order',
            batch[0].row,
            'Multiple feasible provider movement orders at one trade.mov_time produce different lifecycle exposure.',
          )
          break
        }

        state = explored.states[0]
      } else {
        const action = entries.length > 0 ? entry : exit
        const result = replaySequence(state, [action], timestampMs)
        if (result.failure) {
          addIssue(result.failure.code, result.failure.row, result.failure.detail)
          break
        }
        state = result.state
      }
      index = end
    }

    if (groupHadMixedTimestamp) sameTimestampMixedActionGroupCount++

    if (groupIssues.length > 0) {
      incompleteGroupCount++
      issues.push(...groupIssues)
      continue
    }
    if (groupHadMixedTimestamp) structurallyResolvedSameTimestampGroupCount++

    if (state.openedAt == null) {

      incompleteGroupCount++
      issues.push({
        code: 'unmatched_entry',
        providerTradeId,
        redisMessageId: null,
        detail: 'Provider trade UUID has no verified opening movement.',
      })
      continue
    }

    const common = {
      accountId,
      providerTradeId,
      symbol: ordered[0].symbol,
      side: ordered[0].intent!.direction > 0 ? 'BUY' as const : 'SELL' as const,
      openedAt: state.openedAt,
    }
    if (state.closedAt == null || state.openQuantity > QUANTITY_EPSILON) {
      openPositions.push({
        ...common,
        quantity: state.openQuantity,
      })
    } else {
      intervals.push({
        ...common,
        quantity: state.maxOpenQuantity,
        closedAt: state.closedAt,
      })
    }
  }

  return {
    intervals,
    openPositions,
    complete: issues.length === 0,
    rowsScanned: Array.isArray(fills) ? fills.length : 0,
    groupsScanned: groups.size,
    completeGroupCount: intervals.length + openPositions.length,
    incompleteGroupCount,
    sameTimestampMixedActionGroupCount,
    structurallyResolvedSameTimestampGroupCount,
    orderQuantityConflicts,
    issues,
  }
}
