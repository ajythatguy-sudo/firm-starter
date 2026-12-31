import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, type User } from '@/lib/db'
import { findForbiddenKeys } from '@/lib/support-dto'

export const STAFF_ROLES = ['support'] as const
export type StaffRole = (typeof STAFF_ROLES)[number]

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value)
}

export const OWNER_ADMIN_EMAIL = (
  process.env.ADMIN_EMAIL || ''
).trim().toLowerCase()

export function isOwnerAdmin(user: Pick<User, 'email' | 'isAdmin'> | null | undefined): boolean {
  if (!user?.isAdmin || !OWNER_ADMIN_EMAIL) return false
  return String(user.email ?? '').trim().toLowerCase() === OWNER_ADMIN_EMAIL
}

export type SupportActorRole = 'admin' | 'support'

export interface SupportActor {
  user: User
  role: SupportActorRole
}

export type SupportAuthGate =
  | { actor: SupportActor }
  | { response: NextResponse }

export function resolveSupportRole(user: User | null | undefined): SupportActorRole | null {
  if (!user) return null
  if (user.isAdmin === true) return 'admin'
  if (user.staffRole === 'support') return 'support'
  return null
}

export async function requireSupportAccess(request: NextRequest): Promise<SupportAuthGate> {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return { response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  }

  const payload = verifyToken(token)
  if (!payload) {
    return { response: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  }

  await ensureSchema()

  const user = await getUserById(payload.userId)
  const role = resolveSupportRole(user)
  if (!user || !role) {
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  }

  return { actor: { user, role } }
}

export function supportJson(body: unknown, init?: { status?: number }): NextResponse {
  const leaks = findForbiddenKeys(body)
  if (leaks.length > 0) {

    console.error('[SupportPortal] BLOCKED response — forbidden keys present:', leaks.join(', '))
    return NextResponse.json(
      { error: 'Response blocked by support-portal field policy' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: {
      'Cache-Control': 'private, no-store',
      'Vary': 'Cookie',
    },
  })
}

export interface SupportStaffRow {
  userId: string
  email: string
  name: string
  staffRole: StaffRole
  grantedBy: string | null
  grantedAt: string | null
}

export async function listSupportStaff(): Promise<SupportStaffRow[]> {
  await ensureSchema()
  const result = await sql.query(
    `SELECT id, email, name, surname, staff_role, staff_role_granted_by, staff_role_granted_at
       FROM users
      WHERE staff_role IS NOT NULL
      ORDER BY staff_role_granted_at DESC NULLS LAST, email ASC`,
  )
  return result.rows
    .filter((row: any) => isStaffRole(row.staff_role))
    .map((row: any) => ({
      userId: row.id,
      email: row.email,
      name: [row.name, row.surname].filter(Boolean).join(' ').trim() || row.email,
      staffRole: row.staff_role as StaffRole,
      grantedBy: row.staff_role_granted_by ?? null,
      grantedAt: row.staff_role_granted_at
        ? (row.staff_role_granted_at instanceof Date
            ? row.staff_role_granted_at.toISOString()
            : String(row.staff_role_granted_at))
        : null,
    }))
}

export async function setStaffRole(
  userId: string,
  role: StaffRole | null,
  grantedByEmail: string | null,
): Promise<boolean> {
  await ensureSchema()

  const result = role
    ? await sql.query(
        `UPDATE users
            SET staff_role = $2,
                staff_role_granted_by = $3,
                staff_role_granted_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [userId, role, grantedByEmail],
      )
    : await sql.query(
        `UPDATE users
            SET staff_role = NULL,
                staff_role_granted_by = NULL,
                staff_role_granted_at = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [userId],
      )

  return (result.rowCount || 0) > 0
}
