import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getPayoutRequestById: vi.fn(),
  getUserById: vi.fn(),
  logClaudeEvent: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getPayoutRequestById: mocks.getPayoutRequestById,
  getUserById: mocks.getUserById,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: 'auth_strict' },
}))

import { PATCH as patchEvalMessage } from '@/app/api/admin/payouts/[payoutId]/eval-message/route'

function req(body: unknown, opts: { token?: string | null } = {}): any {
  return {
    cookies: { get: () => (opts.token === null ? undefined : { value: opts.token ?? 'admin-token' }) },
    headers: new Headers(),
    json: async () => body,
  }
}

const PARAMS = { params: { payoutId: 'payout-1' } }

describe('admin eval-message edit endpoint', () => {
  beforeEach(() => {
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 1 })
    mocks.verifyToken.mockReset().mockReturnValue({ userId: 'admin-1' })
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.getPayoutRequestById.mockReset().mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      status: 'pending',
    })
    mocks.getUserById.mockReset().mockResolvedValue({
      id: 'admin-1',
      email: 'admin@pilot.test',
      isAdmin: true,
    })
    mocks.logClaudeEvent.mockReset().mockResolvedValue(undefined)
    mocks.rateLimit.mockReset().mockResolvedValue(null)
  })

  it('persists the edited message to ai_eval_message and audits by admin ID (never the email — redaction-proof)', async () => {
    const res = await patchEvalMessage(req({ message: '  Hi — your payout of $630 was approved. \n\nDetails follow.  ' }), PARAMS)
    expect(res.status).toBe(200)
    const [sqlText, params] = mocks.sqlQuery.mock.calls[0]
    expect(sqlText).toContain('SET ai_eval_message = $1')
    expect(params[0]).toBe('Hi — your payout of $630 was approved. \n\nDetails follow.')
    expect(params[1]).toBe('payout-1')
    expect(mocks.logClaudeEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'payout_eval_message_edited',
      data: expect.objectContaining({ payoutId: 'payout-1', editedByAdminId: 'admin-1' }),
    }))

    const audited = JSON.stringify(mocks.logClaudeEvent.mock.calls[0][0])
    expect(audited).not.toContain('admin@pilot.test')
  })

  it('is rate-limited with the AUTH_STRICT preset like its sibling admin text-write routes', async () => {
    const limited = { status: 429 } as any
    mocks.rateLimit.mockResolvedValue(limited)
    const res = await patchEvalMessage(req({ message: 'hello' }), PARAMS)
    expect(res).toBe(limited)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('guards the write on the eval generation the modal loaded (409 on a stale save)', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    const res = await patchEvalMessage(req({ message: 'edited for eval N', evalGeneration: 3 }), PARAMS)
    expect(res.status).toBe(409)
    const [sqlText, params] = mocks.sqlQuery.mock.calls[0]
    expect(sqlText).toContain('COALESCE(ai_eval_generation, 0) = $3')
    expect(params).toEqual(['edited for eval N', 'payout-1', 3])
    expect(mocks.logClaudeEvent).not.toHaveBeenCalled()
  })

  it('saves unguarded when the modal has no generation (legacy rows)', async () => {
    const res = await patchEvalMessage(req({ message: 'legacy edit' }), PARAMS)
    expect(res.status).toBe(200)
    const [sqlText, params] = mocks.sqlQuery.mock.calls[0]
    expect(sqlText).not.toContain('ai_eval_generation')
    expect(params).toEqual(['legacy edit', 'payout-1'])
  })

  it('refuses non-admins and missing auth', async () => {
    mocks.getUserById.mockResolvedValue({ id: 'user-2', isAdmin: false })
    expect((await patchEvalMessage(req({ message: 'x' }), PARAMS)).status).toBe(403)
    expect((await patchEvalMessage(req({ message: 'x' }, { token: null }), PARAMS)).status).toBe(401)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('rejects empty, non-string, and oversize messages without writing', async () => {
    expect((await patchEvalMessage(req({ message: '   ' }), PARAMS)).status).toBe(400)
    expect((await patchEvalMessage(req({ message: 42 }), PARAMS)).status).toBe(400)
    expect((await patchEvalMessage(req({}), PARAMS)).status).toBe(400)
    expect((await patchEvalMessage(req({ message: 'x'.repeat(8001) }), PARAMS)).status).toBe(413)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('404s on an unknown payout without writing', async () => {
    mocks.getPayoutRequestById.mockResolvedValue(null)
    expect((await patchEvalMessage(req({ message: 'hello trader' }), PARAMS)).status).toBe(404)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('still saves when the audit log write fails (best-effort)', async () => {
    mocks.logClaudeEvent.mockRejectedValue(new Error('events table down'))
    const res = await patchEvalMessage(req({ message: 'hello trader' }), PARAMS)
    expect(res.status).toBe(200)
    expect(mocks.sqlQuery).toHaveBeenCalledTimes(1)
  })
})

describe('trader-message prompt + UI conformance', () => {
  it('prompt demands a complete per-verdict draft with the customer-safety bans intact', async () => {
    const { readFileSync } = await import('fs')
    const { resolve } = await import('path')
    const prompt = readFileSync(resolve(process.cwd(), 'config/bot/prompts/payout-compliance-evaluator.md'), 'utf8')
    expect(prompt).toContain('## Trader message')
    expect(prompt).toMatch(/3-6 short paragraphs/)

    expect(prompt).toMatch(/fraud_disposition\.customerMessage`, verbatim/)
    expect(prompt).toMatch(/never disclose signal names, peer identities/i)

    expect(prompt).toMatch(/REVIEW: emit `""`/)
    expect(prompt).toMatch(/Never draft "still collecting evidence", "pending", "will retry", or "under review" copy/i)
    expect(prompt).toMatch(/Hard bans in every message/)
  })

  it('admin modal has the editable draft wired to the save endpoint', async () => {
    const { readFileSync } = await import('fs')
    const { resolve } = await import('path')
    const ui = readFileSync(resolve(process.cwd(), 'src/components/admin/LegacyAdminPage.tsx'), 'utf8')
    expect(ui).toContain('/eval-message`')
    expect(ui).toContain('setEvalMsgDraft(data.report?.recommended_message_to_trader')
    expect(ui).toContain('value={evalMsgDraft}')
    expect(ui).toContain('Revert to AI draft')
  })
})
