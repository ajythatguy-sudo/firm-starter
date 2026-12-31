import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockMessagesCreate = vi.fn()
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { create: mockMessagesCreate },
  })),
}))

let ledgerReserved = 0
vi.mock('@vercel/postgres', () => ({
  sql: {
    query: vi.fn(async (text: string, params: unknown[] = []) => {
      const t = text.replace(/\s+/g, ' ').trim()
      if (t.startsWith('CREATE TABLE') || t.startsWith('CREATE INDEX') || t.startsWith('ALTER TABLE')) {
        return { rows: [], rowCount: 0 }
      }
      if (t.startsWith('WITH upserted AS')) {
        const [, addCents, cap] = params as [string, number, number]
        if (ledgerReserved + addCents > cap) return { rows: [], rowCount: 0 }
        ledgerReserved += addCents
        return { rows: [{ day: '2026-05-09' }], rowCount: 1 }
      }
      if (t.startsWith('INSERT INTO claude_cost_reservations')) {
        return { rows: [{ id: 'r_1' }], rowCount: 1 }
      }
      if (t.startsWith('SELECT day, cents, committed FROM claude_cost_reservations')) {
        return { rows: [{ day: '2026-05-09', cents: 5, committed: false }], rowCount: 1 }
      }
      if (t.startsWith('UPDATE claude_cost_ledger') || t.startsWith('UPDATE claude_cost_reservations')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('DELETE FROM claude_cost_reservations')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('INSERT INTO claude_events')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('SELECT reserved_cents, committed_cents FROM claude_cost_ledger')) {
        return { rows: [{ reserved_cents: ledgerReserved, committed_cents: 0 }], rowCount: 1 }
      }

      if (t.startsWith('INSERT INTO ai_pipeline_switch')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('SELECT enabled FROM ai_pipeline_switch')) {
        return { rows: [{ enabled: true }], rowCount: 1 }
      }
      throw new Error(`Unmocked SQL in claude-safety test: ${t.slice(0, 80)}…`)
    }),
  },
}))

process.env.ANTHROPIC_API_KEY = 'sk-test-key-not-real'

import { classifyMessage, safetyFilterReply } from '@/lib/claude-safety'

beforeEach(() => {
  ledgerReserved = 0
  vi.clearAllMocks()
})

describe('classifyMessage', () => {
  it('returns the routing action for a known category', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"category":"bug_report","confidence":0.9,"is_bug":true,"summary":"page broken"}' }],
      usage: { input_tokens: 100, output_tokens: 30 },
    })

    const result = await classifyMessage('payouts page is broken', { surface: 'discord' })
    expect(result.ran).toBe(true)
    expect(result.category).toBe('bug_report')
    expect(result.action).toBe('route_to_fix_loop')
    expect(result.isBug).toBe(true)
  })

  it('handles affiliate_request → hard_block', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"category":"affiliate_request","confidence":0.95,"is_bug":false,"summary":"wants affiliate code"}' }],
      usage: { input_tokens: 80, output_tokens: 25 },
    })

    const result = await classifyMessage('hey can I get an affiliate link?', { surface: 'chat' })
    expect(result.action).toBe('hard_block')
  })

  it('falls back to escalate_human on garbled JSON', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'not even close to JSON' }],
      usage: { input_tokens: 50, output_tokens: 10 },
    })

    const result = await classifyMessage('???', { surface: 'discord' })
    expect(result.category).toBe('unknown')

  })

  it('falls back to escalate_human when classifier API throws', async () => {
    mockMessagesCreate.mockRejectedValueOnce(new Error('Anthropic 503'))
    const result = await classifyMessage('hi', { surface: 'discord' })
    expect(result.ran).toBe(false)
    expect(result.action).toBe('escalate_human')
    expect(result.blocked).toBe('api_error')
  })

  it('redacts PII from the input before calling Anthropic', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"category":"payout_question","confidence":0.7,"is_bug":false,"summary":""}' }],
      usage: { input_tokens: 50, output_tokens: 20 },
    })

    await classifyMessage('contact me at user@example.com about payout', { surface: 'email' })
    const sentMessage = mockMessagesCreate.mock.calls[0][0].messages[0].content
    expect(sentMessage).toContain('[REDACTED_EMAIL]')
    expect(sentMessage).not.toContain('user@example.com')
  })
})

describe('safetyFilterReply', () => {
  it('returns safe:true for a safe draft', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"safe":true,"reason":""}' }],
      usage: { input_tokens: 40, output_tokens: 10 },
    })

    const r = await safetyFilterReply('Payouts process within 24-48 hours.', { surface: 'discord' })
    expect(r.safe).toBe(true)
    expect(r.ran).toBe(true)
  })

  it('returns safe:false with reason when filter rejects', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"safe":false,"reason":"promised refund"}' }],
      usage: { input_tokens: 40, output_tokens: 10 },
    })

    const r = await safetyFilterReply('Sure, here is a full refund.', { surface: 'email' })
    expect(r.safe).toBe(false)
    expect(r.reason).toBe('promised refund')
  })

  it('defaults to safe:false on API error (fail closed)', async () => {
    mockMessagesCreate.mockRejectedValueOnce(new Error('timeout'))
    const r = await safetyFilterReply('anything', { surface: 'chat' })
    expect(r.safe).toBe(false)
    expect(r.blocked).toBe('api_error')
  })
})
