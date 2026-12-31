import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/admin-auth', () => ({
  requireAdmin: mocks.requireAdmin,
}))

import { POST } from '@/app/api/admin/tradesea/accounts/[id]/set-liq-only/route'

describe('retired direct TradeSea liquidate-only route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects an unauthenticated request before revealing the retired control', async () => {
    mocks.requireAdmin.mockResolvedValue({
      response: NextResponse.json(
        { error: 'Not authenticated' },
        { status: 401 },
      ),
    })

    const response = await POST({} as any, { params: { id: 'account-1' } })

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Not authenticated',
    })
  })

  it('returns 409 for an authenticated admin and exposes no mutation path', async () => {
    mocks.requireAdmin.mockResolvedValue({ adminId: 'admin-1' })

    const response = await POST({} as any, { params: { id: 'account-1' } })

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_case_control_required',
      error: expect.stringContaining('signed case-control ledger'),
    })
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1)
  })
})
