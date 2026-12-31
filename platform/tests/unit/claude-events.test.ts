import { describe, it, expect, vi, beforeEach } from 'vitest'

interface FakeEvent {
  id: number
  event_type: string
  surface: string | null
  user_id: string | null
  discord_user_id: string | null
  bug_report_id: number | null
  error_report_id: number | null
  proposal_id: number | null
  model: string | null
  cost_cents: number | null
  data: unknown
  created_at: Date
}

let canned: FakeEvent[]

vi.mock('@vercel/postgres', () => ({
  sql: {
    query: vi.fn(async (text: string, params: unknown[] = []) => {
      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('ALTER TABLE')) return { rows: [], rowCount: 0 }

      if (t.startsWith('INSERT INTO claude_events')) {
        const [
          eventType, surface, userId, discordUserId,
          bugReportId, errorReportId, proposalId,
          model, costCents, dataJson,
        ] = params as Array<string | number | null>
        canned.push({
          id: canned.length + 1,
          event_type: eventType as string,
          surface: surface as string | null,
          user_id: userId as string | null,
          discord_user_id: discordUserId as string | null,
          bug_report_id: bugReportId as number | null,
          error_report_id: errorReportId as number | null,
          proposal_id: proposalId as number | null,
          model: model as string | null,
          cost_cents: costCents as number | null,
          data: dataJson != null ? JSON.parse(dataJson as string) : {},
          created_at: new Date(),
        })
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('SELECT COUNT(*)::int AS n FROM claude_events')) {
        const eventType = params[0] as string
        const hours = params[1] as number
        const cutoff = Date.now() - hours * 3600 * 1000
        const filtered = canned.filter(r => r.event_type === eventType && r.created_at.getTime() >= cutoff)

        return { rows: [{ n: filtered.length }], rowCount: 1 }
      }

      if (t.startsWith('SELECT id, event_type, surface')) {
        const sorted = [...canned].sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
        return { rows: sorted, rowCount: sorted.length }
      }

      throw new Error(`Unmocked SQL in claude-events test: ${t.slice(0, 80)}…`)
    }),
  },
}))

import { logClaudeEvent, countRecentEvents, listRecentEvents } from '@/lib/claude-events'

beforeEach(() => {
  canned = []
  vi.clearAllMocks()
})

describe('logClaudeEvent', () => {
  it('writes a basic event with all the typed fields', async () => {
    await logClaudeEvent({
      type: 'classifier_run',
      surface: 'discord',
      model: 'claude-haiku-4-5-20251001',
      costCents: 2,
      data: { category: 'bug_report', confidence: 0.9 },
    })
    expect(canned).toHaveLength(1)
    const ev = canned[0]
    expect(ev.event_type).toBe('classifier_run')
    expect(ev.surface).toBe('discord')
    expect(ev.model).toBe('claude-haiku-4-5-20251001')
    expect(ev.cost_cents).toBe(2)
    expect((ev.data as any).category).toBe('bug_report')
  })

  it('redacts PII from `data` before write', async () => {
    await logClaudeEvent({
      type: 'bug_intake',
      data: { reporterEmail: 'user@example.com', stack: 'at handler (src/lib/db.ts:1)' },
    })
    const stored = canned[0].data as Record<string, unknown>
    expect(stored.reporterEmail).toBe('[REDACTED_EMAIL]')
    expect(stored.stack).toBe('at handler (src/lib/db.ts:1)')
  })

  it('persists FK columns when provided', async () => {
    await logClaudeEvent({
      type: 'fix_proposal_drafted',
      errorReportId: 42,
      proposalId: 7,
    })
    expect(canned[0].error_report_id).toBe(42)
    expect(canned[0].proposal_id).toBe(7)
  })

  it('never throws on DB failure', async () => {
    const sqlMock = (await import('@vercel/postgres')).sql.query as any
    const original = sqlMock.getMockImplementation()
    sqlMock.mockImplementationOnce(() => Promise.reject(new Error('DB down')))
    await expect(logClaudeEvent({ type: 'classifier_run' })).resolves.toBeUndefined()
    sqlMock.mockImplementation(original)
  })
})

describe('countRecentEvents', () => {
  it('counts only the requested type within the window', async () => {
    await logClaudeEvent({ type: 'admin_approved', discordUserId: '111' })
    await logClaudeEvent({ type: 'admin_approved', discordUserId: '222' })
    await logClaudeEvent({ type: 'admin_rejected', discordUserId: '333' })

    expect(await countRecentEvents('admin_approved', 24)).toBe(2)
    expect(await countRecentEvents('admin_rejected', 24)).toBe(1)
    expect(await countRecentEvents('admin_dm_posted', 24)).toBe(0)
  })
})

describe('listRecentEvents', () => {
  it('returns events most-recent first', async () => {
    await logClaudeEvent({ type: 'classifier_run' })
    await new Promise(r => setTimeout(r, 5))
    await logClaudeEvent({ type: 'fix_proposal_drafted' })

    const events = await listRecentEvents()
    expect(events).toHaveLength(2)
    expect(events[0].type).toBe('fix_proposal_drafted')
    expect(events[1].type).toBe('classifier_run')
  })
})
