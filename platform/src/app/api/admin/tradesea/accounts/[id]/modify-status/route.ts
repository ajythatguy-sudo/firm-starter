import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { modifyAccountStatus } from '@/lib/rithmic/composer'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ALLOWED = ['Active', 'Inactive', 'Admin Only', 'Done for Day'] as const
type Status = (typeof ALLOWED)[number]

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  const resolved = await resolveTradeseaAccount(params.id)
  if (!resolved.ok) return resolved.response
  const { account, ibId } = resolved.data

  const body = await request.json().catch(() => ({}))
  const status = body?.status as Status | undefined
  if (!status || !ALLOWED.includes(status)) {
    return badRequest(`status required: one of ${ALLOWED.join(', ')}`)
  }

  const op = modifyAccountStatus(ibId, account.externalAccountId!, status)
  const result = await shipAdminOp({
    releaseCapability: status === 'Active' ? 'admin_expansive_write' : 'risk_containment_write',
    account,
    opType: 'modify_account_status',
    ops: [op],
    payload: { newStatus: status, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
