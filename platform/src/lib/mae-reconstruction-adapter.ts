import type { ReconstructablePosition, PositionLeg } from './mae-reconstruction'
import { toDatabentoRawSymbol } from './mae-bars-adapter'
import type { NormalizedTradeRow as TradeseaNormalizedTradeRow } from './tradesea-trade-normalize'

export interface WcMovementRow {
  providerTradeId?: string | null
  movementType?: string | null
  movementQuantity?: number | null
  executionTimeVerified?: boolean | null
  fillTime: string
  symbol?: string | null
  side?: string | null
  quantity?: number | null
  price?: number | null
  grossPnl?: number | null
  netPnl?: number | null
  commission?: number | null
  isClosing?: boolean | null
}

export interface WcPositionBuildResult {
  positions: ReconstructablePosition[]

  skipped: Array<{ providerTradeId: string; reason: string }>

  symbolByPositionId: Record<string, string>
}

export interface TradeseaPositionBuildResult {
  positions: ReconstructablePosition[]
  skipped: Array<{ providerTradeId: string; reason: string }>
  symbolByPositionId: Record<string, string>
}

const isEntry = (movementType: string): boolean => /^ENTER/i.test(movementType)
const isExit = (movementType: string): boolean => /^EXIT/i.test(movementType)

export function positionsFromWealthcharts(rows: readonly WcMovementRow[]): WcPositionBuildResult {
  const groups = new Map<string, WcMovementRow[]>()
  const skipped: WcPositionBuildResult['skipped'] = []
  const symbolByPositionId: Record<string, string> = {}

  for (const r of rows ?? []) {
    const id = String(r.providerTradeId ?? '').trim()
    if (!id) {

      skipped.push({ providerTradeId: '(missing)', reason: 'no_provider_trade_id' })
      continue
    }
    const list = groups.get(id)
    if (list) list.push(r)
    else groups.set(id, [r])
  }

  const positions: ReconstructablePosition[] = []
  for (const [providerTradeId, movements] of Array.from(groups.entries())) {
    const skip = (reason: string) => skipped.push({ providerTradeId, reason })

    if (movements.some(m => m.executionTimeVerified !== true)) {
      skip('execution_time_unverified'); continue
    }

    const symbols = Array.from(
      new Set(movements.map(m => String(m.symbol ?? '').trim().toUpperCase()).filter(Boolean)))
    if (symbols.length !== 1) { skip('mixed_or_missing_symbol'); continue }
    const rawSymbol = toDatabentoRawSymbol(symbols[0])
    if (!rawSymbol) { skip('unmapped_or_undated_symbol'); continue }

    const entries: PositionLeg[] = []
    const exits: PositionLeg[] = []
    let sawLong = false
    let sawShort = false
    let malformed = false

    for (const m of movements) {
      const mt = String(m.movementType ?? '').trim()
      const qty = Number(m.movementQuantity ?? m.quantity)
      const price = Number(m.price)
      const t = m.fillTime
      if (!mt || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0 || !t) {
        malformed = true; break
      }
      if (/LONG/i.test(mt)) sawLong = true
      if (/SHORT/i.test(mt)) sawShort = true
      const leg: PositionLeg = { timeIso: new Date(t).toISOString(), price, quantity: qty }
      if (isEntry(mt)) entries.push(leg)
      else if (isExit(mt)) exits.push(leg)
      else { malformed = true; break }
    }
    if (malformed) { skip('malformed_movement'); continue }
    if (entries.length === 0 || exits.length === 0) { skip('incomplete_lifecycle'); continue }
    if (sawLong && sawShort) { skip('mixed_direction'); continue }

    if (!sawLong && !sawShort) { skip('direction_unavailable'); continue }

    const entryQty = entries.reduce((s, l) => s + l.quantity, 0)
    const exitQty = exits.reduce((s, l) => s + l.quantity, 0)
    if (Math.abs(entryQty - exitQty) > 1e-9) { skip('unbalanced_quantities'); continue }

    const entryTimes = new Set(entries.map(l => Date.parse(l.timeIso)))
    const ambiguousInstants = Array.from(new Set(
      exits.map(l => Date.parse(l.timeIso)).filter(t => entryTimes.has(t))))
    const mixedSameInstant = ambiguousInstants.length > 0
    const singleRoundTrip = entries.length === 1 && exits.length === 1

    const oversizedDenseInstant = ambiguousInstants.some(t =>
      entries.filter(l => Date.parse(l.timeIso) === t).length
      + exits.filter(l => Date.parse(l.timeIso) === t).length > 8)
    if (oversizedDenseInstant) {
      skip('same_instant_multi_leg_order_unprovable'); continue
    }

    let realizedGrossPnl: number | null = 0
    for (const m of movements) {

      if (m.netPnl == null || m.commission == null) { realizedGrossPnl = null; break }
      const net = Number(m.netPnl)
      const comm = Number(m.commission)
      if (!Number.isFinite(net) || !Number.isFinite(comm)) { realizedGrossPnl = null; break }
      realizedGrossPnl += net + comm
    }
    if (realizedGrossPnl == null) { skip('realized_gross_unavailable'); continue }

    positions.push({
      positionId: providerTradeId,
      symbol: rawSymbol,
      side: sawShort ? 'SHORT' : 'LONG',
      entries: entries.sort((a, b) => Date.parse(a.timeIso) - Date.parse(b.timeIso)),
      exits: exits.sort((a, b) => Date.parse(a.timeIso) - Date.parse(b.timeIso)),
      realizedGrossPnl: Number(realizedGrossPnl.toFixed(2)),
      ...(mixedSameInstant && !singleRoundTrip
        ? { orderAmbiguousInstantsMs: ambiguousInstants }
        : {}),
    })
    symbolByPositionId[providerTradeId] = rawSymbol
  }

  return { positions, skipped, symbolByPositionId }
}

export function positionsFromTradesea(
  rows: readonly TradeseaNormalizedTradeRow[],
): TradeseaPositionBuildResult {
  const positions: ReconstructablePosition[] = []
  const skipped: TradeseaPositionBuildResult['skipped'] = []
  const symbolByPositionId: Record<string, string> = {}

  for (const row of rows ?? []) {
    const positionId = String(row.providerPositionId ?? row.id ?? '').trim()
    const skip = (reason: string) => {
      skipped.push({
        providerTradeId: positionId || '(missing)',
        reason,
      })
    }
    if (!positionId) {
      skip('no_provider_trade_id')
      continue
    }
    const proof = row.maeReconstruction
    if (!proof || proof.entries.length === 0 || proof.exits.length === 0) {
      skip('incomplete_lifecycle')
      continue
    }
    const rawSymbol = toDatabentoRawSymbol(row.symbol)
    if (!rawSymbol) {
      skip('unmapped_or_undated_symbol')
      continue
    }
    const entries: PositionLeg[] = proof.entries.map(leg => ({ ...leg }))
    const exits: PositionLeg[] = proof.exits.map(leg => ({ ...leg }))
    const legsValid = [...entries, ...exits].every(leg =>
      Number.isFinite(Date.parse(leg.timeIso))
      && Number.isFinite(leg.price)
      && leg.price > 0
      && Number.isFinite(leg.quantity)
      && leg.quantity > 0,
    )
    if (!legsValid) {
      skip('malformed_movement')
      continue
    }
    const entryQty = entries.reduce((sum, leg) => sum + leg.quantity, 0)
    const exitQty = exits.reduce((sum, leg) => sum + leg.quantity, 0)
    if (Math.abs(entryQty - exitQty) > 1e-9) {
      skip('unbalanced_quantities')
      continue
    }
    if (
      proof.realizedGrossPnl == null
      || !Number.isFinite(proof.realizedGrossPnl)
    ) {
      skip('realized_gross_unavailable')
      continue
    }
    const side = String(row.side ?? '').trim().toUpperCase()
    if (side !== 'BUY' && side !== 'SELL') {
      skip('direction_unavailable')
      continue
    }

    const ambiguous = proof.orderAmbiguousInstantsMs.filter(Number.isFinite)
    const denseAmbiguousInstant = ambiguous.some(instant =>
      entries.filter(leg => Date.parse(leg.timeIso) === instant).length
      + exits.filter(leg => Date.parse(leg.timeIso) === instant).length > 2,
    )
    if (denseAmbiguousInstant) {
      skip('same_instant_multi_leg_order_unprovable')
      continue
    }
    const singleRoundTrip = entries.length === 1 && exits.length === 1
    if (ambiguous.length > 3 && !singleRoundTrip) {
      skip('same_instant_entry_and_exit_order_unprovable')
      continue
    }

    positions.push({
      positionId,
      symbol: rawSymbol,
      side: side === 'SELL' ? 'SHORT' : 'LONG',
      entries: entries.sort(
        (left, right) => Date.parse(left.timeIso) - Date.parse(right.timeIso),
      ),
      exits: exits.sort(
        (left, right) => Date.parse(left.timeIso) - Date.parse(right.timeIso),
      ),
      realizedGrossPnl: Number(proof.realizedGrossPnl.toFixed(2)),
      ...(ambiguous.length > 0 && !singleRoundTrip
        ? { orderAmbiguousInstantsMs: ambiguous }
        : {}),
    })
    symbolByPositionId[positionId] = rawSymbol
  }

  return { positions, skipped, symbolByPositionId }
}

export function volumetricaGroupMaeByTradeId(
  rows: readonly VolTradeRow[],
): Map<string, number> {

  const TOL_MS = 1000
  interface Carrier { entryMs: number; exitMs: number; mae: number | null }
  const carriersByContract = new Map<string, Carrier[]>()
  for (const r of rows ?? []) {
    if (r.isCloseTrade !== true) continue
    const contractId = (r as any).contractId
    if (contractId == null || contractId === '') continue
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)
    if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs)) continue
    const raw = (r as any).maxDrawdown
    const mae = raw == null || raw === '' ? null : Number(raw)
    const list = carriersByContract.get(String(contractId)) ?? []

    list.push({ entryMs, exitMs, mae: mae != null && Number.isFinite(mae) ? Math.abs(mae) : null })
    carriersByContract.set(String(contractId), list)
  }

  const out = new Map<string, number>()
  for (const r of rows ?? []) {
    if (r.isCloseTrade === true) continue
    if ((r as any).maxDrawdown != null) continue
    const id = String(r.tradeId ?? '').trim()
    if (!id) continue
    const contractId = (r as any).contractId
    if (contractId == null || contractId === '') continue
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)
    if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs)) continue
    const containing = (carriersByContract.get(String(contractId)) ?? []).filter(c =>
      c.entryMs <= entryMs + TOL_MS && c.exitMs >= exitMs - TOL_MS)
    if (containing.length !== 1) continue
    const only = containing[0]
    if (only.mae == null) continue
    out.set(id, only.mae)
  }
  return out
}

export interface VolTradeRow {
  tradeId?: string | number | null
  symbolName?: string | null
  entryDate?: number | null
  exitDate?: number | null
  entryPrice?: number | null
  exitPrice?: number | null
  quantity?: number | null

  maxQuantity?: number | null
  grossPl?: number | null
  isCloseTrade?: boolean | null
  maxDrawdown?: number | null
  contractId?: number | string | null
}

export function positionsFromVolumetricaTrades(
  rows: readonly VolTradeRow[],
  allowedTradeIds?: ReadonlySet<string>,
  opts?: { allowScaleOutUnsafe?: boolean },
): WcPositionBuildResult {
  if (!opts?.allowScaleOutUnsafe) {
    return {
      positions: [],
      skipped: (rows ?? [])
        .filter(r => String(r.tradeId ?? '').trim() && (!allowedTradeIds || allowedTradeIds.has(String(r.tradeId).trim())))
        .map(r => ({ providerTradeId: String(r.tradeId), reason: 'vol_bars_reconstruction_disabled_scale_out_unprovable' })),
      symbolByPositionId: {},
    }
  }
  return positionsFromVolumetricaTradesUnsafe(rows, allowedTradeIds)
}

function positionsFromVolumetricaTradesUnsafe(
  rows: readonly VolTradeRow[],
  allowedTradeIds?: ReadonlySet<string>,
): WcPositionBuildResult {
  const positions: ReconstructablePosition[] = []
  const skipped: WcPositionBuildResult['skipped'] = []
  const symbolByPositionId: Record<string, string> = {}

  for (const r of rows ?? []) {
    const id = String(r.tradeId ?? '').trim()
    if (!id) continue
    if (allowedTradeIds && !allowedTradeIds.has(id)) continue
    const skip = (reason: string) => skipped.push({ providerTradeId: id, reason })

    if (r.isCloseTrade !== true) { skip('not_a_final_row'); continue }
    const qty = Number(r.quantity)
    const maxQty = r.maxQuantity == null ? qty : Number(r.maxQuantity)
    if (!Number.isFinite(qty) || qty <= 0) { skip('invalid_quantity'); continue }
    if (Number.isFinite(maxQty) && Math.abs(maxQty - qty) > 1e-9) {

      skip('group_average_prices_only'); continue
    }

    const entryPrice = Number(r.entryPrice)
    const exitPrice = Number(r.exitPrice)
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)
    const gross = Number(r.grossPl)
    if (![entryPrice, exitPrice].every(v => Number.isFinite(v) && v > 0)) { skip('invalid_prices'); continue }
    if (![entryMs, exitMs].every(v => Number.isFinite(v) && v > 0) || exitMs <= entryMs) { skip('invalid_timestamps'); continue }
    if (!Number.isFinite(gross)) { skip('realized_gross_unavailable'); continue }

    const rawSymbol = toDatabentoRawSymbol(r.symbolName)
    if (!rawSymbol) { skip('unmapped_or_undated_symbol'); continue }

    const move = exitPrice - entryPrice
    if (Math.abs(move) < 1e-9 || Math.abs(gross) < 1e-9) { skip('direction_ambiguous'); continue }
    const side: 'LONG' | 'SHORT' = (gross > 0) === (move > 0) ? 'LONG' : 'SHORT'

    positions.push({
      positionId: id,
      symbol: rawSymbol,
      side,
      entries: [{ timeIso: new Date(entryMs).toISOString(), price: entryPrice, quantity: qty }],
      exits: [{ timeIso: new Date(exitMs).toISOString(), price: exitPrice, quantity: qty }],
      realizedGrossPnl: gross,
    })
    symbolByPositionId[id] = rawSymbol
  }

  return { positions, skipped, symbolByPositionId }
}

export function positionsFromVolumetricaFills(
  rows: readonly VolTradeRow[],
  fills: readonly {
    fillId?: string
    contractId: string
    executeDtUtc: string
    price: number
    quantity: number
  }[],
  allowedTradeIds?: ReadonlySet<string>,
): WcPositionBuildResult {
  const positions: ReconstructablePosition[] = []
  const skipped: WcPositionBuildResult['skipped'] = []
  const symbolByPositionId: Record<string, string> = {}

  const byId = new Map<string, typeof fills[number]>()
  const poisonedIds = new Set<string>()
  const unidentified: typeof fills[number][] = []
  for (const f of fills ?? []) {
    if (!f.fillId) { unidentified.push(f); continue }
    const prev = byId.get(f.fillId)
    if (!prev) { byId.set(f.fillId, f); continue }
    const same = prev.price === f.price && prev.quantity === f.quantity
      && prev.executeDtUtc === f.executeDtUtc && String(prev.contractId) === String(f.contractId)
    if (!same) poisonedIds.add(f.fillId)
  }

  const poisonedMarks: { contractId: string; t: number }[] = []
  for (const id of Array.from(poisonedIds)) {
    const f = byId.get(id)
    if (f) poisonedMarks.push({ contractId: String(f.contractId), t: Date.parse(f.executeDtUtc) })
    byId.delete(id)
  }
  const deduped = [...Array.from(byId.values()), ...unidentified]

  const byContract = new Map<string, typeof fills[number][]>()
  for (const f of deduped) {
    const k = String(f.contractId)
    const list = byContract.get(k)
    if (list) list.push(f); else byContract.set(k, [f])
  }
  for (const list of Array.from(byContract.values())) {
    list.sort((a, b) => Date.parse(a.executeDtUtc) - Date.parse(b.executeDtUtc))
  }

  for (const r of rows ?? []) {
    const id = String(r.tradeId ?? '').trim()
    if (!id) continue
    if (allowedTradeIds && !allowedTradeIds.has(id)) continue
    const skip = (reason: string) => skipped.push({ providerTradeId: id, reason })

    if (r.isCloseTrade !== true) continue

    const contractId = r.contractId == null ? '' : String(r.contractId)
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)

    let gross = Number.NaN
    {
      let sum = 0
      let ok = false
      for (const sib of rows ?? []) {
        if (String(sib.contractId ?? '') !== contractId) continue
        const sibEntry = Number(sib.entryDate)
        const sibExit = Number(sib.exitDate)
        if (!Number.isFinite(sibEntry) || !Number.isFinite(sibExit)) continue
        if (sibEntry < entryMs - 1000 || sibExit > exitMs + 1000) continue

        const sibGross = sib.grossPl == null ? Number.NaN : Number(sib.grossPl)
        if (!Number.isFinite(sibGross)) { ok = false; break }
        sum += sibGross
        ok = true
      }
      if (ok) gross = sum
    }
    const entryPrice = Number(r.entryPrice)
    const exitPrice = Number(r.exitPrice)
    if (!contractId) { skip('missing_contract_id'); continue }
    if (![entryMs, exitMs].every(v => Number.isFinite(v) && v > 0) || exitMs <= entryMs) {
      skip('invalid_timestamps'); continue
    }
    if (!Number.isFinite(gross)) { skip('realized_gross_unavailable'); continue }
    if (![entryPrice, exitPrice].every(v => Number.isFinite(v) && v > 0)) { skip('invalid_prices'); continue }

    const rawSymbol = toDatabentoRawSymbol(r.symbolName)
    if (!rawSymbol) { skip('unmapped_or_undated_symbol'); continue }

    const move = exitPrice - entryPrice
    if (Math.abs(move) < 1e-9 || Math.abs(gross) < 1e-9) { skip('direction_ambiguous'); continue }
    const side: 'LONG' | 'SHORT' = (gross > 0) === (move > 0) ? 'LONG' : 'SHORT'

    const groupFills = (byContract.get(contractId) ?? []).filter(f => {
      const t = Date.parse(f.executeDtUtc)
      return t >= entryMs - 1000 && t <= exitMs + 1000
    })
    if (groupFills.length === 0) { skip('no_fills_for_group'); continue }
    if (poisonedMarks.some(m => m.contractId === contractId
        && m.t >= entryMs - 1000 && m.t <= exitMs + 1000)) {
      skip('conflicting_duplicate_fill'); continue
    }

    const signedSum = groupFills.reduce((acc, f) => acc + f.quantity, 0)
    const hasPositive = groupFills.some(f => f.quantity > 0)
    const hasNegative = groupFills.some(f => f.quantity < 0)
    if (!hasPositive || !hasNegative || Math.abs(signedSum) > 1e-9) {
      skip('fill_quantities_not_directional'); continue
    }

    const byInstant = new Map<number, Set<number>>()
    for (const f of groupFills) {
      const t = Date.parse(f.executeDtUtc)
      const signs = byInstant.get(t) ?? new Set<number>()
      signs.add(Math.sign(f.quantity))
      byInstant.set(t, signs)
    }

    const isSingleRoundTrip = groupFills.length === 2
      && groupFills.some(f => f.quantity > 0)
      && groupFills.some(f => f.quantity < 0)
    const volAmbiguousInstants = Array.from(byInstant.entries())
      .filter(([, sg]) => sg.size > 1)
      .map(([t]) => t)
    if (!isSingleRoundTrip && volAmbiguousInstants.length > 3) {
      skip('same_instant_entry_and_exit_order_unprovable'); continue
    }

    if (!isSingleRoundTrip && volAmbiguousInstants.some(t =>
      groupFills.filter(f => Date.parse(f.executeDtUtc) === t).length > 2)) {
      skip('same_instant_multi_leg_order_unprovable'); continue
    }
    if (isSingleRoundTrip || volAmbiguousInstants.length > 0) {

      const openSignRT = side === 'LONG' ? 1 : -1
      groupFills.sort((a, b) =>
        (Date.parse(a.executeDtUtc) - Date.parse(b.executeDtUtc))
        || (Math.sign(a.quantity) === openSignRT ? -1 : 1))
    }

    const openSign = side === 'LONG' ? 1 : -1

    const declaredPeak = r.maxQuantity == null ? Number(r.quantity) : Number(r.maxQuantity)
    if (!Number.isFinite(declaredPeak) || declaredPeak <= 0) { skip('declared_peak_unavailable'); continue }

    const walkOne = (fills: typeof groupFills): { err: string | null; peak: number } => {
      let running = 0
      let peak = 0
      for (let i = 0; i < fills.length; i++) {
        running += fills[i].quantity
        if (running !== 0 && Math.sign(running) !== openSign) return { err: 'exposure_sign_flip', peak }
        peak = Math.max(peak, Math.abs(running))
        if (running === 0 && i < fills.length - 1) return { err: 'multiple_lifecycles_in_window', peak }
      }
      if (running !== 0) return { err: 'lifecycle_not_flat_at_end', peak }
      return { err: null, peak }
    }
    const orderVariant = (mask: number) => [...groupFills].sort((a, b) => {
      const ta = Date.parse(a.executeDtUtc)
      const tb = Date.parse(b.executeDtUtc)
      if (ta !== tb) return ta - tb
      const idx = volAmbiguousInstants.indexOf(ta)
      const exitFirst = idx >= 0 && (mask & (1 << idx)) !== 0
      const aEntry = Math.sign(a.quantity) === openSign
      const bEntry = Math.sign(b.quantity) === openSign
      if (aEntry === bEntry) return 0
      return (aEntry ? 1 : -1) * (exitFirst ? 1 : -1)
    })
    const variantCount = volAmbiguousInstants.length > 0
      ? (1 << volAmbiguousInstants.length)
      : 1
    let firstStructuralErr: string | null = null
    let plausibleCount = 0
    let anyShortOfPeak = false
    for (let mask = 0; mask < variantCount; mask++) {
      const { err, peak } = walkOne(orderVariant(mask))
      if (err) { firstStructuralErr = firstStructuralErr ?? err; continue }
      if (peak > declaredPeak + 1e-9) continue
      plausibleCount++
      if (Math.abs(peak - declaredPeak) > 1e-9) anyShortOfPeak = true
    }
    if (plausibleCount === 0) { skip(firstStructuralErr ?? 'fill_lifecycle_incomplete'); continue }
    if (anyShortOfPeak) { skip('fill_lifecycle_incomplete'); continue }

    const entries: PositionLeg[] = []
    const exits: PositionLeg[] = []
    for (const f of groupFills) {
      const leg: PositionLeg = {
        timeIso: f.executeDtUtc,
        price: f.price,
        quantity: Math.abs(f.quantity),
      }
      if (Math.sign(f.quantity) === openSign) entries.push(leg)
      else exits.push(leg)
    }
    if (entries.length === 0 || exits.length === 0) { skip('incomplete_lifecycle'); continue }
    if (Math.sign(groupFills[0].quantity) !== openSign) { skip('window_starts_mid_position'); continue }

    positions.push({
      positionId: id,
      symbol: rawSymbol,
      side,
      entries,
      exits,
      realizedGrossPnl: gross,
      ...(!isSingleRoundTrip && volAmbiguousInstants.length > 0
        ? { orderAmbiguousInstantsMs: volAmbiguousInstants }
        : {}),
    })
    symbolByPositionId[id] = rawSymbol
  }

  return { positions, skipped, symbolByPositionId }
}

export function positionWindow(p: ReconstructablePosition, padSeconds: number): { startIso: string; endIso: string } {
  const times = [...p.entries, ...p.exits].map(l => Date.parse(l.timeIso)).filter(Number.isFinite)
  const start = Math.min(...times) - padSeconds * 1000
  const end = Math.max(...times) + padSeconds * 1000
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString() }
}

export interface ExecutionLedgerChoice {
  source: 'frozen' | 'live' | 'none'

  reason?: string
}

export function resolveExecutionLedgerSource(input: {
  frozenFills: unknown
  frozenComplete: boolean
  frozenReason?: string | null
  volResetFired: boolean
}): ExecutionLedgerChoice {
  const frozen = Array.isArray(input.frozenFills) ? input.frozenFills : null
  if (frozen && frozen.length > 0 && input.frozenComplete === true) {
    return { source: 'frozen' }
  }
  if (input.volResetFired !== true) {
    return { source: 'live' }
  }
  return {
    source: 'none',
    reason: frozen == null
      ? 'no_frozen_ledger_post_reset'
      : `frozen_ledger_incomplete:${input.frozenReason ?? (frozen.length === 0 ? 'empty' : 'unknown')}`,
  }
}

export function positionsFromVolumetricaSingleLotTrades(
  rows: readonly VolTradeRow[],
  allowedTradeIds?: ReadonlySet<string>,
): WcPositionBuildResult {
  const positions: ReconstructablePosition[] = []
  const skipped: WcPositionBuildResult['skipped'] = []
  const symbolByPositionId: Record<string, string> = {}
  for (const r of rows ?? []) {
    const id = String(r.tradeId ?? '').trim()
    if (!id) continue
    if (allowedTradeIds && !allowedTradeIds.has(id)) continue
    const skip = (reason: string) => skipped.push({ providerTradeId: id, reason })

    if (r.isCloseTrade !== true) { skip('not_close_row'); continue }
    const qty = Number(r.quantity)
    if (r.maxQuantity == null) { skip('max_quantity_unavailable'); continue }
    const maxQty = Number(r.maxQuantity)
    if (qty !== 1 || maxQty !== 1) { skip('not_single_lot'); continue }
    const entryMs = Number(r.entryDate)
    const exitMs = Number(r.exitDate)
    const entryPrice = Number(r.entryPrice)
    const exitPrice = Number(r.exitPrice)
    const gross = r.grossPl == null ? Number.NaN : Number(r.grossPl)
    if (![entryMs, exitMs].every(v => Number.isFinite(v) && v > 0) || exitMs <= entryMs) {
      skip('invalid_timestamps'); continue
    }
    if (![entryPrice, exitPrice].every(v => Number.isFinite(v) && v > 0)) {
      skip('invalid_prices'); continue
    }
    if (!Number.isFinite(gross)) { skip('realized_gross_unavailable'); continue }
    const move = exitPrice - entryPrice
    if (Math.abs(move) < 1e-9 || Math.abs(gross) < 1e-9) { skip('direction_ambiguous'); continue }
    const rawSymbol = toDatabentoRawSymbol(r.symbolName)
    if (!rawSymbol) { skip('unmapped_or_undated_symbol'); continue }
    positions.push({
      positionId: id,
      symbol: rawSymbol,
      side: (gross > 0) === (move > 0) ? 'LONG' : 'SHORT',
      entries: [{ timeIso: new Date(entryMs).toISOString(), price: entryPrice, quantity: 1 }],
      exits: [{ timeIso: new Date(exitMs).toISOString(), price: exitPrice, quantity: 1 }],
      realizedGrossPnl: gross,
    })
    symbolByPositionId[id] = rawSymbol
  }
  return { positions, skipped, symbolByPositionId }
}
