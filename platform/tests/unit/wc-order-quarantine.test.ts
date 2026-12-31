import { describe, expect, it } from 'vitest'
import {
  classifyWealthchartsOrder,
  WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON,
} from '../../services/discord-bot/src/wc-order-quarantine'

describe('WealthCharts completed-order quarantine classification', () => {
  it('quarantines terminal completed orders without an object trade block', () => {
    for (const trade of [undefined, null, 'bad', 42, []]) {
      expect(classifyWealthchartsOrder({ order_state: 'completed', trade })).toBe(
        'quarantine_missing_trade_block',
      )
    }
  })

  it('accepts completed orders with an object trade block', () => {
    expect(classifyWealthchartsOrder({
      order_state: ' Completed ',
      trade: { trade: 'provider-uuid' },
    })).toBe('ingest_fill')
  })

  it('does not quarantine non-terminal order updates', () => {
    expect(classifyWealthchartsOrder({ order_state: 'working' })).toBe(
      'ignore_non_completed',
    )
    expect(classifyWealthchartsOrder({ order_state: 'partial' })).toBe(
      'ignore_non_completed',
    )
  })

  it('uses a stable persisted reason code', () => {
    expect(WC_COMPLETED_ORDER_MISSING_TRADE_BLOCK_REASON).toBe(
      'completed_order_missing_trade_block',
    )
  })
})
