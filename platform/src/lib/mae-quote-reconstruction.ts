import { contractSpecFor } from './futures-contract-specs'
import { BarsBudget } from './mae-bars-adapter'
import type {
  PositionLeg,
  PositionMaeReconstruction,
  ReconstructablePosition,
} from './mae-reconstruction'

const HIST_BASE = process.env.DATABENTO_HIST_BASE || 'https://hist.databento.com/v0'
const DATASET = 'GLBX.MDP3'

const QUOTE_LOOKBACK_MS = 2_000
const MAX_MIXED_LEGS_AT_ONE_INSTANT = 8

const QUOTE_BUCKET_MS = 30_000

interface QuoteSecond {
  minBid: number
  maxAsk: number
  valid: boolean
}

interface QuoteWindow {
  seconds: Map<number, QuoteSecond>
  recordCount: number
}

interface Event {
  kind: 'entry' | 'exit'
  leg: PositionLeg
}

interface State {
  qty: number
  cost: number
  worstMaeUsd: number
}

export interface QuoteMaeResult extends PositionMaeReconstruction {
  quoteRecordCount: number
}

const second = (value: number): number => Math.floor(value / 1000) * 1000

function unresolved(
  positionId: string,
  denyLineUsd: number,
  reason: string,
  quoteRecordCount = 0,
): QuoteMaeResult {
  return {
    positionId,
    status: 'unresolved',
    reason,
    maeLowerBoundUsd: null,
    maeUpperBoundUsd: null,
    denyLineUsd,
    barsUsed: 0,
    quoteRecordCount,
  }
}

function parseEventMs(row: any): number {
  const raw = row?.hd?.ts_event ?? row?.ts_event
  return typeof raw === 'string' ? Date.parse(raw) : Number.NaN
}

function parseLevel(row: any): { bid: number; ask: number } | null {
  const level = Array.isArray(row?.levels) ? row.levels[0] : null
  const bid = Number(level?.bid_px ?? row?.bid_px_00)
  const ask = Number(level?.ask_px ?? row?.ask_px_00)
  return Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0 && bid <= ask
    ? { bid, ask }
    : null
}

type QuoteFetchResult = QuoteWindow | { reason: string }
const quoteWindowCache = new Map<string, Promise<QuoteFetchResult>>()

export function clearMaeQuoteWindowCacheForTests(): void {
  quoteWindowCache.clear()
}

async function fetchQuoteWindowUncached(input: {
  rawSymbol: string
  startMs: number
  endMs: number
  budget: BarsBudget
}): Promise<QuoteFetchResult> {
  const key = process.env.DATABENTO_API_KEY?.trim()
  if (!key) return { reason: 'quote_no_api_key' }
  const remaining = input.budget.remainingMs()
  if (remaining <= 0) return { reason: 'quote_budget_exhausted' }

  const params = new URLSearchParams({
    dataset: DATASET,
    symbols: input.rawSymbol,
    schema: 'mbp-1',
    start: new Date(input.startMs - QUOTE_LOOKBACK_MS).toISOString(),
    end: new Date(input.endMs + 1000).toISOString(),
    stype_in: 'raw_symbol',
    encoding: 'json',
    pretty_px: 'true',
    pretty_ts: 'true',
    map_symbols: 'true',
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), remaining)
  try {
    const response = await fetch(`${HIST_BASE}/timeseries.get_range`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: controller.signal,
    })
    if (!response.ok || !response.body) return { reason: `quote_vendor_http_${response.status}` }

    const rawSeconds = new Map<number, QuoteSecond>()
    let lastBeforeStartBid = Number.NaN
    let lastBeforeStartAsk = Number.NaN
    let recordCount = 0
    let malformed = false
    let buffer = ''
    const decoder = new TextDecoder()
    const reader = response.body.getReader()
    const consume = (line: string) => {
      if (!line.trim() || malformed) return
      try {
        const row = JSON.parse(line)
        const at = parseEventMs(row)
        if (!Number.isFinite(at)) { malformed = true; return }
        const level = parseLevel(row)

        if (!level) {
          const sec = second(at)
          if (sec >= second(input.startMs) && sec <= second(input.endMs)) {
            rawSeconds.set(sec, { minBid: Number.NaN, maxAsk: Number.NaN, valid: false })
          }
          recordCount++
          return
        }
        if (at < second(input.startMs)) {
          lastBeforeStartBid = level.bid
          lastBeforeStartAsk = level.ask
        }
        const sec = second(at)
        if (sec >= second(input.startMs) && sec <= second(input.endMs)) {
          const prior = rawSeconds.get(sec)
          rawSeconds.set(sec, {
            minBid: prior?.valid ? Math.min(prior.minBid, level.bid) : level.bid,
            maxAsk: prior?.valid ? Math.max(prior.maxAsk, level.ask) : level.ask,
            valid: prior?.valid !== false,
          })
        }
        recordCount++
      } catch {
        malformed = true
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        consume(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    }
    buffer += decoder.decode()
    consume(buffer)
    if (malformed) return { reason: 'quote_vendor_partial_response' }
    if (recordCount === 0) return { reason: 'quote_empty' }

    const seconds = new Map<number, QuoteSecond>()
    let carried: { bid: number; ask: number } | null =
      Number.isFinite(lastBeforeStartBid) && Number.isFinite(lastBeforeStartAsk)
        ? { bid: lastBeforeStartBid, ask: lastBeforeStartAsk }
        : null
    for (let sec = second(input.startMs); sec <= second(input.endMs); sec += 1000) {
      const observed = rawSeconds.get(sec)
      if (observed?.valid) {
        const minBid = carried ? Math.min(carried.bid, observed.minBid) : observed.minBid
        const maxAsk = carried ? Math.max(carried.ask, observed.maxAsk) : observed.maxAsk
        seconds.set(sec, { minBid, maxAsk, valid: true })
        carried = { bid: observed.minBid, ask: observed.maxAsk }
      } else if (observed && !observed.valid) {
        seconds.set(sec, observed)
        carried = null
      } else if (carried) {
        seconds.set(sec, { minBid: carried.bid, maxAsk: carried.ask, valid: true })
      } else {
        seconds.set(sec, { minBid: Number.NaN, maxAsk: Number.NaN, valid: false })
      }
    }
    return { seconds, recordCount }
  } catch (error: any) {
    return {
      reason: error?.name === 'AbortError'
        ? 'quote_budget_exhausted'
        : `quote_vendor_error:${String(error?.name ?? 'Error').replace(/[^A-Za-z0-9_]/g, '')}`,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchQuoteWindow(input: {
  rawSymbol: string
  startMs: number
  endMs: number
  budget: BarsBudget
}): Promise<QuoteFetchResult> {
  const bucketStart = Math.floor(input.startMs / QUOTE_BUCKET_MS) * QUOTE_BUCKET_MS
  const bucketEnd = bucketStart + QUOTE_BUCKET_MS - 1
  const fitsBucket = input.endMs <= bucketEnd
  const startMs = fitsBucket ? bucketStart : input.startMs
  const endMs = fitsBucket ? bucketEnd : input.endMs
  const cacheKey = `${input.rawSymbol}|${startMs}|${endMs}`
  const cached = quoteWindowCache.get(cacheKey)
  if (cached) return cached
  const pending = fetchQuoteWindowUncached({ ...input, startMs, endMs })
  quoteWindowCache.set(cacheKey, pending)

  if (quoteWindowCache.size > 128) {
    const oldest = quoteWindowCache.keys().next().value
    if (oldest) quoteWindowCache.delete(oldest)
  }
  const result = await pending
  if ('reason' in result) quoteWindowCache.delete(cacheKey)
  return result
}

function adverse(state: State, quote: QuoteSecond, side: 'LONG' | 'SHORT', pointValue: number): number {
  if (state.qty <= 0) return 0
  const basis = state.cost / state.qty
  return side === 'LONG'
    ? Math.max(0, (basis - quote.minBid) * state.qty * pointValue)
    : Math.max(0, (quote.maxAsk - basis) * state.qty * pointValue)
}

function applyEvent(state: State, event: Event): State | null {
  const qty = event.leg.quantity
  if (event.kind === 'entry') {
    return { ...state, qty: state.qty + qty, cost: state.cost + event.leg.price * qty }
  }
  if (qty > state.qty + 1e-9 || state.qty <= 0) return null
  const remaining = Math.max(0, state.qty - qty)
  return {
    ...state,
    qty: remaining,
    cost: remaining <= 1e-9 ? 0 : state.cost * (remaining / state.qty),
  }
}

function stateKey(state: State): string {
  return `${state.qty.toFixed(8)}|${state.cost.toFixed(8)}`
}

function applySameSecondGroup(input: {
  state: State
  events: Event[]
  quote: QuoteSecond
  side: 'LONG' | 'SHORT'
  pointValue: number
}): State[] | null {
  const { state, events, quote, side, pointValue } = input
  const hasEntry = events.some(event => event.kind === 'entry')
  const hasExit = events.some(event => event.kind === 'exit')

  if (!hasEntry || !hasExit) {
    let next = { ...state, worstMaeUsd: Math.max(state.worstMaeUsd, adverse(state, quote, side, pointValue)) }
    if (hasEntry) {
      const totalQty = events.reduce((sum, event) => sum + event.leg.quantity, 0)
      const worstBasis = side === 'LONG'
        ? Math.max(...events.map(event => event.leg.price), next.qty > 0 ? next.cost / next.qty : -Infinity)
        : Math.min(...events.map(event => event.leg.price), next.qty > 0 ? next.cost / next.qty : Infinity)
      const transient: State = {
        qty: next.qty + totalQty,
        cost: worstBasis * (next.qty + totalQty),
        worstMaeUsd: next.worstMaeUsd,
      }
      next.worstMaeUsd = Math.max(next.worstMaeUsd, adverse(transient, quote, side, pointValue))
    }
    for (const event of events) {
      const applied = applyEvent(next, event)
      if (!applied) return null
      next = applied
    }
    next.worstMaeUsd = Math.max(next.worstMaeUsd, adverse(next, quote, side, pointValue))
    return [next]
  }

  if (events.length > MAX_MIXED_LEGS_AT_ONE_INSTANT) return null
  const out = new Map<string, State>()
  const used = new Array(events.length).fill(false)
  const walk = (current: State, depth: number) => {
    if (depth === events.length) {
      const key = stateKey(current)
      const prior = out.get(key)
      if (!prior || current.worstMaeUsd > prior.worstMaeUsd) out.set(key, current)
      return
    }
    const seen = new Set<string>()
    for (let i = 0; i < events.length; i++) {
      if (used[i]) continue
      const event = events[i]
      const signature = `${event.kind}|${event.leg.quantity}|${event.kind === 'entry' ? event.leg.price : ''}`
      if (seen.has(signature)) continue
      seen.add(signature)
      const applied = applyEvent(current, event)
      if (!applied) continue
      applied.worstMaeUsd = Math.max(applied.worstMaeUsd, adverse(applied, quote, side, pointValue))
      used[i] = true
      walk(applied, depth + 1)
      used[i] = false
    }
  }
  walk({ ...state, worstMaeUsd: Math.max(state.worstMaeUsd, adverse(state, quote, side, pointValue)) }, 0)
  return Array.from(out.values())
}

export async function reconstructPositionMaeFromQuotes(input: {
  position: ReconstructablePosition
  denyLineUsd: number
  budget: BarsBudget
}): Promise<QuoteMaeResult> {
  const { position, denyLineUsd, budget } = input
  const spec = contractSpecFor(position.symbol)
  if (!spec) return unresolved(position.positionId, denyLineUsd, 'quote_unmapped_symbol')
  const allLegs = [...position.entries, ...position.exits]
  const times = allLegs.map(leg => Date.parse(leg.timeIso))
  if (allLegs.length === 0 || times.some(time => !Number.isFinite(time))) {
    return unresolved(position.positionId, denyLineUsd, 'quote_invalid_legs')
  }
  const entryQty = position.entries.reduce((sum, leg) => sum + leg.quantity, 0)
  const exitQty = position.exits.reduce((sum, leg) => sum + leg.quantity, 0)
  if (Math.abs(entryQty - exitQty) > 1e-9) {
    return unresolved(position.positionId, denyLineUsd, 'quote_incomplete_legs')
  }
  if (position.realizedGrossPnl == null || !Number.isFinite(position.realizedGrossPnl)) {
    return unresolved(position.positionId, denyLineUsd, 'quote_realized_pnl_unavailable')
  }
  const direction = position.side === 'LONG' ? 1 : -1
  const entryNotional = position.entries.reduce((sum, leg) => sum + leg.price * leg.quantity, 0)
  const exitNotional = position.exits.reduce((sum, leg) => sum + leg.price * leg.quantity, 0)
  const recomputed = direction * (exitNotional - entryNotional) * spec.pointValueUsd
  const tolerance = Math.max(2, Math.abs(position.realizedGrossPnl) * 0.005)
  if (Math.abs(recomputed - position.realizedGrossPnl) > tolerance) {
    return unresolved(position.positionId, denyLineUsd, 'quote_unit_mismatch')
  }

  const startMs = Math.min(...times)
  const endMs = Math.max(...times)
  const fetched = await fetchQuoteWindow({ rawSymbol: position.symbol, startMs, endMs, budget })
  if ('reason' in fetched) return unresolved(position.positionId, denyLineUsd, fetched.reason)

  for (const leg of allLegs) {
    const quote = fetched.seconds.get(second(Date.parse(leg.timeIso)))
    const tolerancePx = spec.tickSize * 4
    if (!quote?.valid
        || leg.price < quote.minBid - tolerancePx
        || leg.price > quote.maxAsk + tolerancePx) {
      return unresolved(position.positionId, denyLineUsd, 'quote_does_not_contain_fill', fetched.recordCount)
    }
  }

  const grouped = new Map<number, Event[]>()
  position.entries.forEach(leg => {
    const at = second(Date.parse(leg.timeIso))
    grouped.set(at, [...(grouped.get(at) ?? []), { kind: 'entry', leg }])
  })
  position.exits.forEach(leg => {
    const at = second(Date.parse(leg.timeIso))
    grouped.set(at, [...(grouped.get(at) ?? []), { kind: 'exit', leg }])
  })
  const instants = Array.from(grouped.keys()).sort((a, b) => a - b)
  let states: State[] = [{ qty: 0, cost: 0, worstMaeUsd: 0 }]
  let previousInstant = instants[0]
  for (const at of instants) {
    const intervalQuotes: QuoteSecond[] = []
    for (let sec = previousInstant; sec <= at; sec += 1000) {
      const quote = fetched.seconds.get(sec)
      if (!quote?.valid) return unresolved(position.positionId, denyLineUsd, 'quote_coverage_incomplete', fetched.recordCount)
      intervalQuotes.push(quote)
    }
    for (const state of states) {
      for (const quote of intervalQuotes) {
        state.worstMaeUsd = Math.max(
          state.worstMaeUsd,
          adverse(state, quote, position.side, spec.pointValueUsd),
        )
      }
    }
    const quote = fetched.seconds.get(at)!
    const next = new Map<string, State>()
    for (const state of states) {
      const variants = applySameSecondGroup({
        state,
        events: grouped.get(at) ?? [],
        quote,
        side: position.side,
        pointValue: spec.pointValueUsd,
      })
      if (!variants) {
        return unresolved(position.positionId, denyLineUsd, 'quote_same_instant_order_unprovable', fetched.recordCount)
      }
      for (const variant of variants) {
        const key = stateKey(variant)
        const prior = next.get(key)
        if (!prior || variant.worstMaeUsd > prior.worstMaeUsd) next.set(key, variant)
      }
    }
    states = Array.from(next.values())
    if (states.length === 0) {
      return unresolved(position.positionId, denyLineUsd, 'quote_same_instant_order_unprovable', fetched.recordCount)
    }
    previousInstant = at
  }
  if (states.some(state => Math.abs(state.qty) > 1e-9)) {
    return unresolved(position.positionId, denyLineUsd, 'quote_incomplete_legs', fetched.recordCount)
  }
  const upper = Number(Math.max(...states.map(state => state.worstMaeUsd)).toFixed(2))
  if (upper < denyLineUsd) {
    return {
      positionId: position.positionId,
      status: 'clean_proven',
      reason: null,
      maeLowerBoundUsd: 0,
      maeUpperBoundUsd: upper,
      denyLineUsd,
      barsUsed: 0,
      quoteRecordCount: fetched.recordCount,
    }
  }
  return {
    ...unresolved(position.positionId, denyLineUsd, 'quote_upper_not_clean', fetched.recordCount),
    maeLowerBoundUsd: 0,
    maeUpperBoundUsd: upper,
  }
}
