import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { setUserStatus } from '@/lib/rithmic/composer'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  const resolved = await resolveTradeseaAccount(params.id)
  if (!resolved.ok) return resolved.response
  const { account, ibId } = resolved.data
  if (!account.externalUserId) return badRequest('Account has no externalUserId.')

  const body = await request.json().catch(() => ({}))
  const status = body?.status
  if (status !== 'Enabled' && status !== 'Disabled') {
    return badRequest('status must be Enabled or Disabled')
  }

  const op = setUserStatus({ ibId, userId: account.externalUserId, status })
  const result = await shipAdminOp({
    releaseCapability: status === 'Enabled' ? 'admin_expansive_write' : 'risk_containment_write',
    account,
    opType: 'set_user_status',
    ops: [op],
    payload: { newStatus: status, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
