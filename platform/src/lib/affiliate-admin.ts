import { NextRequest } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import type { User } from '@/lib/db'

export type AffiliateAdminPerm = 'view_overview' | 'view_requests' | 'grant_accounts' | 'code_changes' | 'view_payouts'

export interface ResolvedAffiliateAdmin {
  user: User
  isFullAdmin: boolean
  role: 'admin' | 'moderator' | 'head'

  scope: 'all' | 'network'
  perms: Record<AffiliateAdminPerm, boolean>
}

export function resolveAffiliateAdminPerms(user: User): ResolvedAffiliateAdmin {
  if (user.isAdmin) {
    return {
      user, isFullAdmin: true, role: 'admin', scope: 'all',
      perms: { view_overview: true, view_requests: true, grant_accounts: true, code_changes: true, view_payouts: true },
    }
  }
  const p: any = user.affiliateAdminPerms || {}
  const role = p.role === 'admin' ? 'admin' : p.role === 'head' ? 'head' : 'moderator'
  return {
    user, isFullAdmin: false, role,

    scope: role === 'head' || p.scope === 'network' ? 'network' : 'all',
    perms: {

      view_overview: p.view_overview !== false,
      view_requests: p.view_requests !== false,
      grant_accounts: p.grant_accounts === true,
      code_changes: p.code_changes === true,
      view_payouts: p.view_payouts === true || p.role === 'admin',
    },
  }
}

export async function requireAffiliateAdmin(
  request: NextRequest,
): Promise<ResolvedAffiliateAdmin | { error: string; status: number }> {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 }

  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 }

  const user = await getUserById(payload.userId)
  if (!user) return { error: 'User not found', status: 404 }

  if (user.isAdmin || user.isAffiliateAdmin) return resolveAffiliateAdminPerms(user)
  return { error: 'Affiliate admin access required', status: 403 }
}

export async function requireAffiliateAdminPerm(
  request: NextRequest,
  perm: AffiliateAdminPerm,
): Promise<ResolvedAffiliateAdmin | { error: string; status: number }> {
  const auth = await requireAffiliateAdmin(request)
  if ('error' in auth) return auth
  if (!auth.perms[perm]) return { error: 'You do not have permission for this action.', status: 403 }
  return auth
}
