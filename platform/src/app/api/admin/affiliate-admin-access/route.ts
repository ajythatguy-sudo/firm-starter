import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUserByEmail, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

async function requireFullAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin access required', status: 403 as const }
  return { user }
}

const PERM_KEYS = ['view_overview', 'view_requests', 'grant_accounts', 'code_changes', 'view_payouts'] as const
const VIEW_KEYS = new Set(['view_overview', 'view_requests'])

function normalizePerms(role: string, raw: any): Record<string, boolean | string> {
  const isAdminRole = role === 'admin'
  const isHead = role === 'head'
  const out: Record<string, boolean | string> = { role: isAdminRole ? 'admin' : isHead ? 'head' : 'moderator' }

  out.scope = isHead || raw?.scope === 'network' ? 'network' : 'all'
  for (const k of PERM_KEYS) {
    if (typeof raw?.[k] === 'boolean') { out[k] = raw[k]; continue }

    out[k] = isAdminRole ? true : isHead ? k === 'view_overview' : VIEW_KEYS.has(k)
  }
  return out
}

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireFullAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const [holders, admins] = await Promise.all([
      sql.query(
        `SELECT id, email, name, surname, affiliate_code, affiliate_admin_perms AS perms
           FROM users WHERE is_affiliate_admin = TRUE ORDER BY email`,
      ),

      sql.query(`SELECT id, email, name, surname FROM users WHERE is_admin = TRUE ORDER BY email`),
    ])
    return NextResponse.json({ holders: holders.rows, admins: admins.rows })
  } catch (err: any) {
    console.error('[affiliate-admin-access] GET failed:', err?.message)
    return NextResponse.json({ error: 'Failed to load access list' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireFullAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const body = await request.json().catch(() => ({}))
    const action = ['grant', 'update', 'revoke'].includes(body.action) ? body.action : null
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!action || !email) {
      return NextResponse.json({ error: 'action (grant|update|revoke) and email are required' }, { status: 400 })
    }

    const target = await getUserByEmail(email)
    if (!target) return NextResponse.json({ error: `No user found for ${email}` }, { status: 404 })

    if (action === 'revoke') {
      await sql.query(
        `UPDATE users SET is_affiliate_admin = FALSE, affiliate_admin_perms = NULL, updated_at = NOW() WHERE id = $1`,
        [target.id],
      )
    } else {
      const role = body.role === 'admin' ? 'admin' : body.role === 'head' ? 'head' : 'moderator'
      const perms = normalizePerms(role, body.perms)
      await sql.query(
        `UPDATE users SET is_affiliate_admin = TRUE, affiliate_admin_perms = $2::jsonb, updated_at = NOW() WHERE id = $1`,
        [target.id, JSON.stringify(perms)],
      )
    }
    console.log("[affiliate-admin-access] [affiliate-admin-access/route.ts:84]")
    return NextResponse.json({ success: true, action, email })
  } catch (err: any) {
    console.error('[affiliate-admin-access] POST failed:', err?.message)
    return NextResponse.json({ error: 'Failed to update access' }, { status: 500 })
  }
}
