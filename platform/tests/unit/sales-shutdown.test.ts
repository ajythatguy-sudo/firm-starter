import { describe, expect, it } from 'vitest'
import {
  assertSalesEnabled,
  isSalesRequestBlocked,
  SALES_DISABLED_CODE,
} from '@/lib/sales-shutdown'

describe('production sales shutdown', () => {
  it.each([
    '/api/checkout',
    '/api/checkout/preview',
    '/api/checkout/tradesea',
    '/api/activate',
    '/api/powerups/purchase',
    '/api/accounts/account_123/reset/start',
    '/api/upgrades/l2/start',
  ])('blocks POST %s', pathname => {
    expect(isSalesRequestBlocked(pathname, 'POST')).toBe(true)
  })

  it.each([
    ['/api/webhooks/authnet', 'POST'],
    ['/api/webhooks/instasettle', 'POST'],
    ['/api/admin/refunds/execute', 'POST'],
    ['/api/billing/cancel', 'POST'],
    ['/api/checkout/status', 'GET'],
    ['/api/crypto/verify', 'POST'],
    ['/api/cron/l2-renew', 'GET'],
  ])('leaves non-sale operation %s %s available', (pathname, method) => {
    expect(isSalesRequestBlocked(pathname, method)).toBe(false)
  })

  it('fails closed at the processor adapter backstop', () => {
    expect(() => assertSalesEnabled()).toThrowError(
      expect.objectContaining({ code: SALES_DISABLED_CODE }),
    )
  })
})
