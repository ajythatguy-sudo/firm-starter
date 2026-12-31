export const WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON =
  'completed_order_missing_trade_block'

export type WealthchartsOrderDisposition =
  | 'ignore_non_completed'
  | 'ingest_fill'
  | 'quarantine_missing_trade_block'

export function classifyWealthchartsOrder(
  payload: Record<string, unknown>,
): WealthchartsOrderDisposition {
  const orderState = String(payload.order_state ?? '').trim().toLowerCase()
  if (orderState !== 'completed') return 'ignore_non_completed'

  const trade = payload.trade
  return trade != null && typeof trade === 'object' && !Array.isArray(trade)
    ? 'ingest_fill'
    : 'quarantine_missing_trade_block'
}
