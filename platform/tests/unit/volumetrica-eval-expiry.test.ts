import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as vol from '@/lib/volumetrica'

vi.mock('@/lib/feed-shutdown', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/feed-shutdown')>(),
  isFeedActivationBlocked: () => false,
}))

describe('volumetrica eval expiry', () => {
  let captured: { url: string; body: any } | null = null

  beforeEach(() => {
    captured = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        captured = { url: String(url), body: init?.body ? JSON.parse(init.body) : null }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, data: { accountId: 'acc_test' } }),
        } as any
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS
  })

  it('default create never expires (expirationMode 0, no endDate)', async () => {
    await vol.createTradingAccount({ userId: 'u1', accountRuleId: 'r1' })
    expect(captured?.body.expirationMode).toBe(0)
    expect(captured?.body.endDate).toBeUndefined()
  })

  it('eval create sets EndDate mode + endDate ~25 days out', async () => {
    const before = Date.now()
    await vol.createTradingAccount({ userId: 'u1', accountRuleId: 'r1', expirationDays: 25 })
    expect(captured?.body.expirationMode).toBe(1)
    expect(typeof captured?.body.endDate).toBe('string')
    const days = (new Date(captured!.body.endDate).getTime() - before) / (24 * 60 * 60 * 1000)
    expect(days).toBeGreaterThan(24.9)
    expect(days).toBeLessThan(25.1)
  })

  it('expirationDays <= 0 → never expires (funded path)', async () => {
    await vol.createTradingAccount({ userId: 'u1', accountRuleId: 'r1', expirationDays: 0 })
    expect(captured?.body.expirationMode).toBe(0)
    expect(captured?.body.endDate).toBeUndefined()
  })

  it('getEvalExpiryDays defaults to 25, honors env, disables at 0/invalid', () => {
    delete process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS
    expect(vol.getEvalExpiryDays()).toBe(25)
    process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS = '30'
    expect(vol.getEvalExpiryDays()).toBe(30)
    process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS = '0'
    expect(vol.getEvalExpiryDays()).toBe(0)
    process.env.VOLUMETRICA_EVAL_EXPIRY_DAYS = 'abc'
    expect(vol.getEvalExpiryDays()).toBe(0)
  })
})
