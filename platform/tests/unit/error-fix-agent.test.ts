import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  messagesCreate: vi.fn(),
  getMainHeadSha: vi.fn(),
  getFileContent: vi.fn(),
  createBranch: vi.fn(),
  commitFile: vi.fn(),
  openDraftPullRequest: vi.fn(),
}))

const mockMessagesCreate = mocks.messagesCreate
const mockGetMainHeadSha = mocks.getMainHeadSha
const mockGetFileContent = mocks.getFileContent
const mockCreateBranch = mocks.createBranch
const mockCommitFile = mocks.commitFile
const mockOpenDraftPullRequest = mocks.openDraftPullRequest

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({ messages: { create: mocks.messagesCreate } })),
}))

vi.mock('@/lib/github-app', () => ({
  getMainHeadSha: mocks.getMainHeadSha,
  getFileContent: mocks.getFileContent,
  createBranch: mocks.createBranch,
  commitFile: mocks.commitFile,
  openDraftPullRequest: mocks.openDraftPullRequest,
}))

const errorReports = new Map<number, any>()
const proposals: any[] = []
let ledger: { reserved: number; committed: number } = { reserved: 0, committed: 0 }

vi.mock('@vercel/postgres', () => ({
  sql: {
    query: vi.fn(async (text: string, params: unknown[] = []) => {
      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('CREATE TABLE') || t.startsWith('CREATE INDEX') || t.startsWith('ALTER TABLE')) {
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('WITH upserted AS')) {
        const [, addCents, cap] = params as [string, number, number]
        if (ledger.reserved + ledger.committed + addCents > cap) return { rows: [], rowCount: 0 }
        ledger.reserved += addCents
        return { rows: [{ day: '2026-05-09' }], rowCount: 1 }
      }
      if (t.startsWith('INSERT INTO claude_cost_reservations')) {
        return { rows: [{ id: 'r_1' }], rowCount: 1 }
      }
      if (t.startsWith('SELECT day, cents, committed FROM claude_cost_reservations')) {
        return { rows: [{ day: '2026-05-09', cents: 25, committed: false }], rowCount: 1 }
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

      if (t.startsWith('SELECT id, signature, error_class')) {
        const [id] = params as [number]
        const er = errorReports.get(id)
        return er ? { rows: [er], rowCount: 1 } : { rows: [], rowCount: 0 }
      }

      if (t.startsWith('SELECT 1 FROM error_fix_proposals p')) {
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('SELECT iteration, diff, previous_failure_reason')) {
        return { rows: [], rowCount: 0 }
      }

      if (t.startsWith('INSERT INTO error_fix_proposals')) {
        if (t.includes('preview_token')) {

          const id = proposals.length + 1
          proposals.push({ id, status: 'pending' })
          return { rows: [{ id }], rowCount: 1 }
        }

        proposals.push({ status: 'rejected' })
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('UPDATE error_reports SET iteration')) {
        return { rows: [], rowCount: 1 }
      }

      if (t.startsWith('INSERT INTO ai_pipeline_switch')) {
        return { rows: [], rowCount: 1 }
      }
      if (t.startsWith('SELECT enabled FROM ai_pipeline_switch')) {
        return { rows: [{ enabled: true }], rowCount: 1 }
      }

      throw new Error(`Unmocked SQL in error-fix-agent test: ${t.slice(0, 80)}…`)
    }),
  },
}))

process.env.ANTHROPIC_API_KEY = 'sk-test-key'

import { proposeFixForError } from '@/lib/error-fix-agent'

beforeEach(() => {
  errorReports.clear()
  proposals.length = 0
  ledger = { reserved: 0, committed: 0 }
  vi.clearAllMocks()

  errorReports.set(1, {
    id: 1,
    signature: 'a'.repeat(64),
    error_class: 'TypeError',
    message: 'Cannot read x of null',
    file_path: 'src/app/dashboard/page.tsx',
    line: 100,
    stack: 'at handler (src/app/dashboard/page.tsx:100:10)',
    iteration: 0,
  })
  mockGetFileContent.mockResolvedValue({
    content: 'export default function Page() {\n  return <div>hi</div>\n}\n',
    sha: 'blob123',
  })
  mockGetMainHeadSha.mockResolvedValue('mainSha')
  mockCreateBranch.mockResolvedValue(undefined)
  mockCommitFile.mockResolvedValue('newCommit')
  mockOpenDraftPullRequest.mockResolvedValue({ number: 99, url: 'https://github.com/x/y/pull/99' })
})

describe('proposeFixForError', () => {
  it('refuses to touch a safety-floor path', async () => {
    errorReports.set(2, {
      ...errorReports.get(1),
      id: 2,
      file_path: 'config/bot/safety-floor.yaml',
    })
    const r = await proposeFixForError(2)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('safety_floor')
  })

  it('returns unknown_error_report for missing id', async () => {
    const r = await proposeFixForError(9999)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('unknown_error_report')
  })

  it('opens a draft PR on a valid diff', async () => {
    const validDiff = [
      '--- a/src/app/dashboard/page.tsx',
      '+++ b/src/app/dashboard/page.tsx',
      '@@ -1,3 +1,3 @@',
      ' export default function Page() {',
      '-  return <div>hi</div>',
      '+  return <div>hello</div>',
      ' }',
    ].join('\n') + '\n'

    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: validDiff }],
      usage: { input_tokens: 500, output_tokens: 100 },
    })

    const r = await proposeFixForError(1)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.prNumber).toBe(99)
      expect(r.iteration).toBe(1)
    }
    expect(mockCreateBranch).toHaveBeenCalled()
    expect(mockCommitFile).toHaveBeenCalled()
    expect(mockOpenDraftPullRequest).toHaveBeenCalled()
  })

  it('rejects an unparseable diff', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'this is not a diff at all' }],
      usage: { input_tokens: 500, output_tokens: 50 },
    })
    const r = await proposeFixForError(1)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('invalid_diff')
    expect(mockOpenDraftPullRequest).not.toHaveBeenCalled()
  })

  it('respects the NEEDS_NEW_FILE escape sentinel', async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'NEEDS_NEW_FILE: this fix requires a new helper file' }],
      usage: { input_tokens: 400, output_tokens: 30 },
    })
    const r = await proposeFixForError(1)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('invalid_diff')
    expect(mockOpenDraftPullRequest).not.toHaveBeenCalled()
  })
})
