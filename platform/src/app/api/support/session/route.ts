import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  return supportJson({
    ok: true,
    role,
    email: user.email,
    name: [user.name, user.surname].filter(Boolean).join(' ').trim() || user.email,
  })
}
