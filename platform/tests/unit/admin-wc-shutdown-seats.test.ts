import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), schema: vi.fn(), query: vi.fn(), disable: vi.fn(),
  seatLease: vi.fn(), accountLeases: vi.fn(), salesDisabled: true,
}))
vi.mock('@/lib/admin-auth', () => ({ requireAdmin: mocks.auth }))
vi.mock('@/lib/db', () => ({ ensureSchema: mocks.schema }))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/sales-shutdown', () => ({ get SALES_DISABLED() { return mocks.salesDisabled } }))
vi.mock('@/lib/wealthcharts', () => ({ setWcUserStatusWithLeaseHeld: mocks.disable }))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsUserSeatMutationLease: mocks.seatLease,
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld: mocks.accountLeases,
}))
import { POST } from '@/app/api/admin/wealthcharts/shutdown-seats/route'

const ids = ['pf-operatorcontent', 'pf-user_mm483wo6_3o6on0xoo']
let rows = [{ id: 'account-1', user_id: 'user-1', external_account_id: 'wc-1', external_user_id: ids[0], status: 'disabled' }]
function post(body: unknown = { externalUserIds: ids }, headers: Record<string, string> = {}) {
  return POST(new NextRequest('https://pilot.test/api/admin/wealthcharts/shutdown-seats', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
  }))
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.salesDisabled = true
  rows = [{ id: 'account-1', user_id: 'user-1', external_account_id: 'wc-1', external_user_id: ids[0], status: 'disabled' }]
  mocks.auth.mockResolvedValue({ user: { id: 'admin-1' } })
  mocks.schema.mockResolvedValue(undefined)
  mocks.seatLease.mockImplementation(async (_id, work) => work())
  mocks.accountLeases.mockImplementation(async (_ids, work) => work())
  mocks.disable.mockResolvedValue({ success: true, status: 200, message: 'disabled' })
  mocks.query.mockImplementation(async (query: string, params: unknown[]) => {
    if (query.startsWith('SELECT id, user_id')) return { rows: structuredClone(rows).map(row => ({
      ...row, external_user_id: params[0], external_account_id: `${row.external_account_id}-${params[0]}`,
    })) }
    if (query.startsWith('UPDATE webhook_logs')) return { rows: [{ id: 'receipt' }] }
    return { rows: [] }
  })
})

describe('closure-only legacy WealthCharts seat shutdown', () => {
  it.each([401, 403])('refuses non-admin access (%s) before all work', async status => {
    mocks.auth.mockResolvedValue({ response: NextResponse.json({ error: 'denied' }, { status }) })
    expect((await post()).status).toBe(status)
    expect(mocks.schema).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('requires the sales shutdown flag', async () => {
    mocks.salesDisabled = false
    expect((await post()).status).toBe(409)
    expect(mocks.query).not.toHaveBeenCalled()
  })
  it.each([
    { externalUserIds: ['unrelated-seat'] }, { externalUserIds: [ids[0], ids[0]] },
    { externalUserIds: [] }, { externalUserIds: ids, status: 'enabled' },
    { externalUserIds: [...ids, 'third'] },
  ])('rejects invalid scope %j', async body => {
    expect((await post(body)).status).toBe(400)
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('rejects cross-origin and non-JSON requests', async () => {
    expect((await post(undefined, { origin: 'https://other.test' })).status).toBe(403)
    expect((await post(undefined, { 'content-type': 'text/plain' })).status).toBe(403)
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it.each(['active', 'passed', 'provisioning', 'awaiting_agreement', 'awaiting_activation', 'pending_activation', 'waiting_slot', 'initialized', 'unknown'])('refuses %s state', async status => {
    rows[0].status = status
    expect((await post()).status).toBe(207)
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('refuses unowned and missing seats', async () => {
    rows = []
    await post()
    expect(mocks.disable).not.toHaveBeenCalled()
    rows = [{ id: 'a', user_id: '', external_account_id: 'v', external_user_id: ids[0], status: 'disabled' }]
    await post()
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('rechecks identities after account leases', async () => {
    mocks.accountLeases.mockImplementation(async (_ids, work) => {
      rows[0].external_account_id = 'changed'
      return work()
    })
    await post({ externalUserIds: [ids[0]] })
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('refuses any remaining company live account', async () => {
    mocks.query.mockImplementation(async (query: string) => ({ rows: query.startsWith('SELECT id, user_id') ? rows : [{ id: 'live' }] }))
    await post()
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('disables exact seats under ordered leases and audits; never edits account or user state', async () => {
    const response = await post()
    expect(response.status).toBe(200)
    expect(mocks.disable.mock.calls).toEqual(ids.map(id => [id, 'disabled']))
    expect(mocks.accountLeases.mock.calls.map(call => call[0])).toEqual(ids.map(id => [`wc-1-${id}`]))
    expect(mocks.seatLease.mock.invocationCallOrder[0]).toBeLessThan(mocks.accountLeases.mock.invocationCallOrder[0])
    const statements = mocks.query.mock.calls.map(call => call[0])
    expect(statements.every(query => /^(SELECT|INSERT INTO webhook_logs|UPDATE webhook_logs)/.test(query))).toBe(true)
    const insertIndex = mocks.query.mock.calls.findIndex(call => call[0].startsWith('INSERT'))
    expect(mocks.query.mock.invocationCallOrder[insertIndex]).toBeLessThan(mocks.disable.mock.invocationCallOrder[0])
    await expect(response.json()).resolves.toMatchObject({ ok: true, receipts: ids.map(externalUserId => ({ externalUserId, providerConfirmed: true, vendorStatus: 200, vendorMessage: 'disabled', auditRecorded: true })) })
  })
  it('reports partial provider errors without calling them successful', async () => {
    mocks.disable.mockResolvedValueOnce({ success: false, status: 400, message: 'User still active' })
    const response = await post()
    expect(response.status).toBe(207)
    expect((await response.json()).receipts).toMatchObject([
      { providerConfirmed: false, vendorStatus: 400, vendorMessage: 'User still active' },
      { providerConfirmed: true, vendorStatus: 200 },
    ])
  })
  it('does not accept a 2xx response containing an explicit provider error', async () => {
    mocks.disable.mockResolvedValue({ success: true, status: 200, data: { error: true, response: 'Cannot disable' } })
    const response = await post({ externalUserIds: [ids[0]] })
    expect(response.status).toBe(207)
    expect((await response.json()).receipts[0]).toMatchObject({ providerConfirmed: false, vendorMessage: 'Cannot disable' })
  })
  it('treats exceptions as unknown without retrying or exposing credentials', async () => {
    mocks.disable.mockRejectedValue(new Error('secret-key'))
    const response = await post({ externalUserIds: [ids[0]] })
    expect(response.status).toBe(207)
    expect(JSON.stringify(await response.json())).not.toContain('secret-key')
    expect(mocks.disable).toHaveBeenCalledTimes(1)
  })
  it('does not mutate if durable audit intent cannot be saved', async () => {
    mocks.query.mockImplementation(async (query: string) => {
      if (query.startsWith('INSERT')) throw new Error('db unavailable')
      return { rows: query.startsWith('SELECT id, user_id') ? rows : [] }
    })
    await post()
    expect(mocks.disable).not.toHaveBeenCalled()
  })
  it('preserves provider confirmation when final audit storage fails', async () => {
    mocks.query.mockImplementation(async (query: string) => {
      if (query.startsWith('UPDATE')) throw new Error('db unavailable')
      return { rows: query.startsWith('SELECT id, user_id') ? rows : [] }
    })
    const response = await post({ externalUserIds: [ids[0]] })
    expect(response.status).toBe(207)
    expect((await response.json()).receipts[0]).toMatchObject({ providerConfirmed: true, auditRecorded: false })
  })
})
