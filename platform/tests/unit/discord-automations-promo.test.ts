import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { query, activePromo } = vi.hoisted(() => ({
  query: vi.fn(async () => ({

    rows: [{ code: 'INTERNAL_ONLY', discount_rate: '0.90', description: 'Private' }],
    rowCount: 1,
  })),
  activePromo: {
    live: true,
    code: 'PUBLIC',
    rate: 0.30,
    label: 'Public banner: 30% off',
    endsAt: '2026-07-31T23:59:00-07:00',
  },
}))

vi.mock('@vercel/postgres', () => ({ sql: { query } }))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: vi.fn() }))
vi.mock('@/lib/promo', () => ({
  ACTIVE_PROMO: activePromo,
  activePromoAppliesTo: ({ billingStyle }: { billingStyle?: string }) => billingStyle !== 'instant',
}))

import { buildAutomationPayload, type AutomationRowForDispatch } from '@/lib/discord-automations'

const row = (messageType: string): AutomationRowForDispatch => ({
  id: 1,
  name: 'Public promo automation',
  message_type: messageType,
  channel_id: '123',
  body: null,
  params: null,
  interval_minutes: 1440,
})

function expectPublicBannerEmbed(embed: any): void {
  expect(embed.title).toBe('🔥 30% OFF with code `PUBLIC`')
  expect(embed.description).toBe('Public banner: 30% off')
  expect(embed.footer.text).toContain('Apply PUBLIC')
  expect(JSON.stringify(embed)).not.toContain('INTERNAL_ONLY')
  expect(embed.fields[0].value).toContain('**Standard:** ~~$119~~ → **$83.30**')
  expect(embed.fields[0].value).toContain('**Activation:** ~~$47~~ → **$32.90**')
  expect(embed.fields[0].value).toContain('**Instant Funded:** $327 one-time')
  expect(embed.fields[0].value).not.toContain('**Instant Funded:** ~~')
}

describe('Discord automation public promo source', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-20T12:00:00-07:00'))
    activePromo.live = true
    activePromo.endsAt = '2026-07-31T23:59:00-07:00'
    query.mockClear()
  })

  afterEach(() => vi.useRealTimers())

  it('uses the sitewide banner for deal cards and ignores internal coupons', async () => {
    const { embed } = await buildAutomationPayload(row('deal_card'))

    expectPublicBannerEmbed(embed)
    expect(query).not.toHaveBeenCalled()
  })

  it('uses the same sitewide banner for scheduled promo announcements', async () => {
    const payload = await buildAutomationPayload(row('promo_announcement'))

    expect(payload.content).toContain('@everyone')
    expect(payload.allowedMentions).toEqual({ parse: ['everyone'] })
    expectPublicBannerEmbed(payload.embed)
    expect(query).not.toHaveBeenCalled()
  })

  it('shows normal pricing once the public banner has expired', async () => {
    vi.setSystemTime(new Date('2026-08-01T00:00:00-07:00'))

    const { embed } = await buildAutomationPayload(row('deal_card'))

    expect(embed.title).toBe("📊 Today's pricing")
    expect(embed.description).toContain('no promo active')
    expect(embed.footer.text).toBe('example.com/#pricing')
    expect(JSON.stringify(embed.fields)).not.toContain('~~')
    expect(query).not.toHaveBeenCalled()
  })

  it('fails closed when the public banner expiration is invalid', async () => {
    activePromo.endsAt = 'not-a-date'

    const { embed } = await buildAutomationPayload(row('deal_card'))

    expect(embed.title).toBe("📊 Today's pricing")
    expect(JSON.stringify(embed)).not.toContain('Apply PUBLIC')
    expect(JSON.stringify(embed.fields)).not.toContain('~~')
  })
})
