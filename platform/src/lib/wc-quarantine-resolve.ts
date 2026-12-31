export const WC_QUARANTINE_RESOLUTIONS = ['reingested', 'dismissed'] as const
export type WcQuarantineResolution = (typeof WC_QUARANTINE_RESOLUTIONS)[number]

const WC_NUMERIC_14_4_MAX = 9_999_999_999.9999

function boundedText(value: unknown, maxLength: number): string | null {
  const normalized = String(value ?? '').trim()
  return normalized.length > 0 && normalized.length <= maxLength
    ? normalized
    : null
}

function boundedMovementQuantity(value: unknown): number | null {
  if (value == null) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  const magnitude = Math.abs(parsed)
  return magnitude <= WC_NUMERIC_14_4_MAX ? magnitude : null
}

function num(v: unknown): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export interface QuarantinedWcFill {
  externalAccountId: string
  redisMessageId: string
  fillId: string | null
  providerTradeId: string | null
  movementType: string | null
  movementQuantity: number | null
  fillTimeIso: string
  symbol: string | null
  side: string | null
  quantity: number | null
  price: number | null
  grossPnl: number | null
  netPnl: number | null
  commission: number | null
  isClosing: boolean | null
  mae: number | null
  mfe: number | null
  holdSeconds: number | null
  rawRow: any
}

export type QuarantinedWcOrderParse =
  | { ok: true; fill: QuarantinedWcFill }
  | { ok: false; reason: string }

export function parseQuarantinedWcOrderFill(input: {
  redisMessageId: string
  externalAccountId: string
  rawFields: Record<string, unknown> | null | undefined
}): QuarantinedWcOrderParse {
  const fields = input.rawFields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { ok: false, reason: 'raw_fields_not_an_object' }
  }

  let payload: any = fields
  for (const k of ['data', 'payload', 'body', 'message']) {
    if (typeof (fields as any)[k] === 'string') {
      try {
        payload = JSON.parse((fields as any)[k])
        break
      } catch {
        return { ok: false, reason: `malformed_json_in_field_${k}` }
      }
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'payload_not_a_json_object' }
  }

  const cmd = String(payload.cmd || (fields as any).cmd || '').toLowerCase()
  const cmdBase = cmd.replace(/s$/, '')
  if (cmdBase !== 'order') {
    return { ok: false, reason: `not_an_order_frame_cmd_${cmd || 'missing'}` }
  }

  const externalAccountIdRaw = payload.account_name || payload.accountName || (fields as any).account_name || ''
  const externalAccountId = typeof externalAccountIdRaw === 'string' ? externalAccountIdRaw.trim() : ''
  if (!externalAccountId) return { ok: false, reason: 'no_valid_account_name' }
  if (externalAccountId !== String(input.externalAccountId ?? '').trim()) {
    return { ok: false, reason: 'account_name_mismatch_with_quarantine_row' }
  }

  const orderState = String(payload.order_state ?? '').trim().toLowerCase()
  if (orderState !== 'completed') return { ok: false, reason: 'order_not_completed' }
  const trade = payload.trade
  if (trade == null || typeof trade !== 'object' || Array.isArray(trade)) {
    return { ok: false, reason: 'still_missing_trade_block' }
  }

  const orderQty = num(payload.qty_done)
  const movementQty = boundedMovementQuantity(trade.exec_qty)
  const qty = movementQty ?? orderQty
  const providerTradeId = boundedText(trade.trade, 100)
  const netPnl = num(trade.profit)
  const comm = num(trade.comm)

  const grossPnl = (netPnl != null && comm != null) ? Number((netPnl + comm).toFixed(2)) : netPnl
  const movType = boundedText(trade.mov_type, 30) ?? ''
  const isClosing = movType ? /^exit/i.test(movType) : null
  const mae = num(trade.mae ?? trade.max_adverse_excursion ?? payload.mae ?? payload.max_adverse_excursion)
  const mfe = num(trade.mfe ?? trade.max_favorable_excursion ?? payload.mfe ?? payload.max_favorable_excursion)
  const holdSeconds = num(trade.hold_seconds ?? trade.hold_duration_seconds ?? payload.hold_seconds ?? payload.hold_duration_seconds)

  const rawFillTime = trade.mov_time ?? payload.last_time ?? payload.order_date ?? null
  const fillTimeMs = rawFillTime == null ? NaN : Date.parse(String(rawFillTime))
  if (!Number.isFinite(fillTimeMs)) return { ok: false, reason: 'no_valid_fill_timestamp' }

  return {
    ok: true,
    fill: {
      externalAccountId,
      redisMessageId: input.redisMessageId,
      fillId: boundedText(payload.order_id ?? trade.trade, 80),
      providerTradeId,
      movementType: movType || null,
      movementQuantity: movementQty != null ? Math.abs(movementQty) : null,
      fillTimeIso: new Date(fillTimeMs).toISOString(),
      symbol: boundedText(payload.symbol, 40),
      side: boundedText(trade.mov_type, 10) ?? (qty != null ? (qty < 0 ? 'SELL' : 'BUY') : null),
      quantity: qty != null && Math.abs(qty) <= WC_NUMERIC_14_4_MAX ? Math.abs(qty) : null,
      price: num(payload.price_done) ?? num(trade.price_done),
      grossPnl,
      netPnl,
      commission: comm,
      isClosing,
      mae,
      mfe,
      holdSeconds,
      rawRow: payload,
    },
  }
}
