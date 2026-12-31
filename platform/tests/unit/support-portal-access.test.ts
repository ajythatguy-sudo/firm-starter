import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  ensureSchema: vi.fn(),
  sqlQuery: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getUserByEmail: vi.fn(),
}))

import { requireSupportAccess, resolveSupportRole, supportJson, setStaffRole, isStaffRole } from '@/lib/support-auth'
import { requireAdmin } from '@/lib/require-admin'

const TRADER = { id: 'u_trader', email: 'trader@example.com', name: 'T', isAdmin: false, staffRole: null }
const SUPPORT = { id: 'u_support', email: 'support@example.com', name: 'S', isAdmin: false, staffRole: 'support' }
const ADMIN = { id: 'u_admin', email: 'admin@example.com', name: 'A', isAdmin: true, staffRole: null }

function req(token: string | null = 'valid-token'): any {
  return {
    cookies: { get: () => (token === null ? undefined : { value: token }) },
    headers: new Headers(),
    url: 'https://pilot.test/api/support/session',
  }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.verifyToken.mockReturnValue({ userId: 'u_support', email: 'support@example.com' })
  mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 1 })
})

describe('requireSupportAccess — who gets in', () => {
  it('allows a granted support user, resolved as role "support"', async () => {
    mocks.getUserById.mockResolvedValue(SUPPORT)
    const gate = await requireSupportAccess(req())
    expect('actor' in gate).toBe(true)
    if ('actor' in gate) {
      expect(gate.actor.role).toBe('support')
      expect(gate.actor.user.email).toBe('support@example.com')
    }
  })

  it('allows a full admin, resolved as role "admin" (admins are a superset)', async () => {
    mocks.getUserById.mockResolvedValue(ADMIN)
    const gate = await requireSupportAccess(req())
    expect('actor' in gate).toBe(true)
    if ('actor' in gate) expect(gate.actor.role).toBe('admin')
  })

  it('refuses a regular trader with 403', async () => {
    mocks.getUserById.mockResolvedValue(TRADER)
    const gate = await requireSupportAccess(req())
    expect('response' in gate).toBe(true)
    if ('response' in gate) {
      expect(gate.response.status).toBe(403)
      await expect(gate.response.json()).resolves.toEqual({ error: 'Unauthorized' })
    }
  })

  it('refuses an unrecognised staff_role value', async () => {
    mocks.getUserById.mockResolvedValue({ ...TRADER, staffRole: 'Support' })
    const gate = await requireSupportAccess(req())
    expect('response' in gate).toBe(true)
  })

  it('401s with no cookie and with an unverifiable token', async () => {
    const noCookie = await requireSupportAccess(req(null))
    expect('response' in noCookie && noCookie.response.status).toBe(401)

    mocks.verifyToken.mockReturnValue(null)
    const badToken = await requireSupportAccess(req('garbage'))
    expect('response' in badToken && badToken.response.status).toBe(401)

    expect(mocks.getUserById).not.toHaveBeenCalled()
  })
})

describe('requireSupportAccess — revocation is immediate', () => {
  it('denies the very next request after a revoke, on the SAME valid cookie', async () => {

    mocks.getUserById.mockResolvedValueOnce(SUPPORT)
    const before = await requireSupportAccess(req('same-cookie'))
    expect('actor' in before).toBe(true)

    mocks.getUserById.mockResolvedValueOnce({ ...SUPPORT, staffRole: null })
    const after = await requireSupportAccess(req('same-cookie'))
    expect('response' in after).toBe(true)
    if ('response' in after) expect(after.response.status).toBe(403)
  })

  it('re-reads the database on EVERY call rather than caching the role', async () => {
    mocks.getUserById.mockResolvedValue(SUPPORT)
    await requireSupportAccess(req())
    await requireSupportAccess(req())
    await requireSupportAccess(req())
    expect(mocks.getUserById).toHaveBeenCalledTimes(3)
  })

  it('migrates the staff_role column before the read that decides access', async () => {
    mocks.getUserById.mockResolvedValue(SUPPORT)
    await requireSupportAccess(req())
    expect(mocks.ensureSchema).toHaveBeenCalled()
  })
})

describe('requireSupportAccess — the JWT claim is never the decision', () => {
  it('refuses a token claiming isAdmin when the database row says otherwise', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'u_trader', email: 'trader@example.com', isAdmin: true })
    mocks.getUserById.mockResolvedValue(TRADER)
    const gate = await requireSupportAccess(req())
    expect('response' in gate).toBe(true)
    if ('response' in gate) expect(gate.response.status).toBe(403)
  })

  it('allows a support user whose stale token carries no role information at all', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'u_support', email: 'support@example.com' })
    mocks.getUserById.mockResolvedValue(SUPPORT)
    const gate = await requireSupportAccess(req())
    expect('actor' in gate).toBe(true)
  })
})

describe('requireAdmin is unchanged — /api/admin/** stays full-admin-only', () => {
  it('still refuses a support user with 403', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'u_support', email: 'support@example.com' })
    mocks.getUserById.mockResolvedValue(SUPPORT)
    const auth = await requireAdmin(req() as any)
    expect('response' in auth).toBe(true)
    if ('response' in auth) {
      expect(auth.response.status).toBe(403)
      await expect(auth.response.json()).resolves.toEqual({ error: 'Unauthorized' })
    }
  })

  it('still admits a full admin', async () => {
    mocks.verifyToken.mockReturnValue({ userId: 'u_admin', email: 'admin@example.com' })
    mocks.getUserById.mockResolvedValue(ADMIN)
    const auth = await requireAdmin(req() as any)
    expect('user' in auth).toBe(true)
  })
})

describe('resolveSupportRole / isStaffRole', () => {
  it('maps rows to roles and rejects everything else', () => {
    expect(resolveSupportRole(ADMIN as any)).toBe('admin')
    expect(resolveSupportRole(SUPPORT as any)).toBe('support')
    expect(resolveSupportRole(TRADER as any)).toBeNull()
    expect(resolveSupportRole(null)).toBeNull()
    expect(resolveSupportRole({ ...TRADER, staffRole: 'admin' } as any)).toBeNull()
  })

  it('treats the role vocabulary as a closed set', () => {
    expect(isStaffRole('support')).toBe(true)
    expect(isStaffRole('Support')).toBe(false)
    expect(isStaffRole('admin')).toBe(false)
    expect(isStaffRole(undefined)).toBe(false)
  })
})

describe('supportJson', () => {
  it('marks every response private and uncacheable', async () => {
    const res = supportJson({ ok: true })
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(res.json()).resolves.toEqual({ ok: true })
  })

  it('fails CLOSED rather than shipping a body containing a forbidden key', async () => {
    const res = supportJson({ ok: true, payouts: [{ id: 'p1', paymentDetails: '{"routingNumber":"021000021"}' }] })
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'Response blocked by support-portal field policy' })
    expect(JSON.stringify(body)).not.toContain('021000021')
  })
})

describe('setStaffRole — the one write path', () => {
  it('stamps the grantor and time on grant', async () => {
    await setStaffRole('u_1', 'support', 'admin@example.com')
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    expect(statement).toContain('UPDATE users')
    expect(statement).toContain('staff_role = $2')
    expect(statement).toContain('staff_role_granted_by = $3')
    expect(params).toEqual(['u_1', 'support', 'admin@example.com'])
  })

  it('clears the role AND its provenance on revoke', async () => {
    await setStaffRole('u_1', null, 'admin@example.com')
    const [statement, params] = mocks.sqlQuery.mock.calls[0]

    expect(statement).toContain('staff_role = NULL')
    expect(statement).toContain('staff_role_granted_by = NULL')
    expect(statement).toContain('staff_role_granted_at = NULL')
    expect(statement).not.toContain('CASE WHEN')
    expect(params).toEqual(['u_1'])
  })

  it('never reuses one placeholder with conflicting types (the 42P08 trap)', async () => {
    for (const role of ['support', null] as const) {
      mocks.sqlQuery.mockClear()
      await setStaffRole('u_1', role, 'admin@example.com')
      const [statement, params] = mocks.sqlQuery.mock.calls[0]

      const placeholders = new Set([...statement.matchAll(/\$(\d+)/g)].map(m => Number(m[1])))
      expect(Math.max(0, ...placeholders)).toBe(params.length)
      expect(statement).not.toMatch(/\$\d+::/)
    }
  })

  it('reports false when no row matched, so the caller can 404', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(setStaffRole('missing', 'support', 'a@b.c')).resolves.toBe(false)
  })
})

describe('isOwnerAdmin — the second, tighter gate', () => {
  it('accepts only the ADMIN_EMAIL account, and only if it is also an admin', async () => {
    const { isOwnerAdmin, OWNER_ADMIN_EMAIL } = await import('@/lib/support-auth')

    expect(OWNER_ADMIN_EMAIL).toBe('admin@example.com')

    expect(isOwnerAdmin({ email: 'admin@example.com', isAdmin: true })).toBe(true)

    expect(isOwnerAdmin({ email: '  Admin@example.com ', isAdmin: true })).toBe(true)

    expect(isOwnerAdmin({ email: 'someone.else@example.com', isAdmin: true })).toBe(false)

    expect(isOwnerAdmin({ email: 'admin@example.com', isAdmin: false })).toBe(false)
    expect(isOwnerAdmin(null)).toBe(false)
    expect(isOwnerAdmin(undefined)).toBe(false)
  })
})

describe('support-access management is owner-gated on every verb', () => {
  it('applies isOwnerAdmin after requireAdmin on GET, POST and DELETE', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/support-access/route.ts'),
      'utf8',
    )

    expect(route.match(/await requireAdmin\(request\)/g)).toHaveLength(3)
    expect(route.match(/if \(!isOwnerAdmin\(auth\.user\)\) return notOwner\(\)/g)).toHaveLength(3)

    expect(route).toContain("supportJson({ error: 'Unauthorized' }, { status: 403 })")
  })

  it('hides the tab for non-owners without relying on that for security', () => {
    const admin = readFileSync(
      resolve(process.cwd(), 'src/components/admin/LegacyAdminPage.tsx'),
      'utf8',
    )
    expect(admin).toContain("...(isOwner ? [{ key: 'support-access' as TabType, label: 'Support Access' }] : [])")
    expect(admin).toContain("{tab === 'support-access' && isOwner && (")
    expect(admin).toContain('setIsOwner(userData.user?.isOwner === true)')
  })

  it('sources isOwner from /api/auth/me as an absent-or-true key', () => {
    const me = readFileSync(resolve(process.cwd(), 'src/app/api/auth/me/route.ts'), 'utf8')

    expect(me).toContain('...(isOwnerAdmin(user) ? { isOwner: true } : {})')
  })
})
