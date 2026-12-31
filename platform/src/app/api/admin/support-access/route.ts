import { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { ensureSchema, getUserByEmail, getUserById } from '@/lib/db'
import { listSupportStaff, setStaffRole, supportJson, isOwnerAdmin } from '@/lib/support-auth'
import { logSupportAudit, listSupportAuditEvents } from '@/lib/support-audit'

export const dynamic = 'force-dynamic'

function notOwner() {
  return supportJson({ error: 'Unauthorized' }, { status: 403 })
}

function badEmail() {
  return supportJson({ error: 'A valid email is required' }, { status: 400 })
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const email = raw.trim().toLowerCase().slice(0, 200)
  if (!email || !email.includes('@')) return null
  return email
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  if (!isOwnerAdmin(auth.user)) return notOwner()

  try {

    await ensureSchema()
    const [staff, audit] = await Promise.all([
      listSupportStaff(),
      listSupportAuditEvents({ limit: 100 }),
    ])
    return supportJson({ ok: true, staff, audit })
  } catch (error: any) {
    console.error('[SupportAccess] list failed:', error?.message || error)
    return supportJson({ error: 'Failed to load support access' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  if (!isOwnerAdmin(auth.user)) return notOwner()
  const admin = auth.user

  let email: string | null = null
  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    email = normalizeEmail(body?.email)
    if (!email) return badEmail()

    const target = await getUserByEmail(email)
    if (!target) {

      await logSupportAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: 'admin',
        action: 'support_access.grant',
        targetEmail: email,
        result: 'failure',
        failureReason: 'no_registered_user',
      })
      return supportJson(
        { error: 'User must register first — no Pilot account exists for that email.' },
        { status: 404 },
      )
    }

    if (target.isAdmin) {

      await logSupportAudit({
        actorUserId: admin.id,
        actorEmail: admin.email,
        actorRole: 'admin',
        action: 'support_access.grant',
        targetUserId: target.id,
        targetEmail: target.email,
        result: 'failure',
        failureReason: 'target_is_full_admin',
      })
      return supportJson(
        { error: 'That user is already a full admin — they have support access implicitly.' },
        { status: 409 },
      )
    }

    const updated = await setStaffRole(target.id, 'support', admin.email)
    if (!updated) {
      return supportJson({ error: 'User not found' }, { status: 404 })
    }

    await logSupportAudit({
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'support_access.grant',
      targetUserId: target.id,
      targetEmail: target.email,
      result: 'success',
      detail: 'staff_role=support',
    })

    return supportJson({
      ok: true,
      message: `Support access granted to ${target.email}`,
      staff: await listSupportStaff(),
    })
  } catch (error: any) {
    console.error('[SupportAccess] grant failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'support_access.grant',
      targetEmail: email,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to grant support access' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  if (!isOwnerAdmin(auth.user)) return notOwner()
  const admin = auth.user

  let email: string | null = null
  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
    email = normalizeEmail(body?.email)
    if (!userId && !email) return badEmail()

    const target = userId ? await getUserById(userId) : await getUserByEmail(email!)
    if (!target) {
      return supportJson({ error: 'User not found' }, { status: 404 })
    }

    const revoked = await setStaffRole(target.id, null, null)

    await logSupportAudit({
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'support_access.revoke',
      targetUserId: target.id,
      targetEmail: target.email,
      result: revoked ? 'success' : 'failure',
      failureReason: revoked ? null : 'no_row_updated',
      detail: 'staff_role=null',
    })

    return supportJson({
      ok: true,

      message: `Support access revoked for ${target.email}. Takes effect on their next request.`,
      staff: await listSupportStaff(),
    })
  } catch (error: any) {
    console.error('[SupportAccess] revoke failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'support_access.revoke',
      targetEmail: email,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to revoke support access' }, { status: 500 })
  }
}
