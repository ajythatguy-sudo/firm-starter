import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  ensureSchema: vi.fn(),
  logWebhook: vi.fn(),
  grantTradeseaAccount: vi.fn(),
  getReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getUserByEmail: mocks.getUserByEmail,
  ensureSchema: mocks.ensureSchema,
  logWebhook: mocks.logWebhook,
}))
vi.mock('@/lib/rithmic/grant', () => ({
  grantTradeseaAccount: mocks.grantTradeseaAccount,
  TradeseaGrantError: class TradeseaGrantError extends Error {},
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getReleaseDecision,
  TRADESEA_INTERNAL_ACTION_DISABLED: {
    error: 'TradeSea internal action disabled',
    code: 'tradesea_internal_action_disabled',
  },
}))

import { POST as grantOne } from '@/app/api/admin/tradesea/grant/route'
import { POST as grantBulk } from '@/app/api/admin/tradesea/grant-bulk/route'

const routes = [
  ['single', '/api/admin/tradesea/grant', grantOne],
  ['bulk', '/api/admin/tradesea/grant-bulk', grantBulk],
] as const

function request(
  path: string,
  authenticated: boolean,
): NextRequest {
  return new NextRequest(`https://pilot.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authenticated ? { cookie: 'token=valid-token' } : {}),
    },
    body: JSON.stringify({
      email: 'target@example.com',
      accountType: 'evaluation',
      accountSize: 50_000,
      rows: [{
        email: 'target@example.com',
        accountType: 'evaluation',
        accountSize: 50_000,
      }],
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: 'admin-1' })
  mocks.getUserById.mockResolvedValue({
    id: 'admin-1',
    email: 'admin@example.com',
    isAdmin: true,
  })
  mocks.getReleaseDecision.mockReturnValue({
    allowed: false,
    capability: 'admin_expansive_write',
    ceiling: 'coming_soon',
    reason: 'runtime_control_missing',
  })
})

describe('TradeSea admin grant admission order', () => {
  it.each(routes)(
    '%s rejects anonymous requests before schema, body, lookup, or grant work',
    async (_label, path, handler) => {
      const req = request(path, false)
      const jsonSpy = vi.spyOn(req, 'json')

      const response = await handler(req)

      expect(response.status).toBe(401)
      expect(jsonSpy).not.toHaveBeenCalled()
      expect(mocks.verifyToken).not.toHaveBeenCalled()
      expect(mocks.ensureSchema).not.toHaveBeenCalled()
      expect(mocks.getUserByEmail).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    },
  )

  it.each(routes)(
    '%s keeps a disabled expansive action read-only after admin authorization',
    async (_label, path, handler) => {
      const req = request(path, true)
      const jsonSpy = vi.spyOn(req, 'json')

      const response = await handler(req)

      expect(response.status).toBe(503)
      expect(mocks.getUserById).toHaveBeenCalledWith('admin-1')
      expect(mocks.getReleaseDecision).toHaveBeenCalledWith('admin_expansive_write')
      expect(jsonSpy).not.toHaveBeenCalled()
      expect(mocks.ensureSchema).not.toHaveBeenCalled()
      expect(mocks.getUserByEmail).not.toHaveBeenCalled()
      expect(mocks.grantTradeseaAccount).not.toHaveBeenCalled()
    },
  )
})
