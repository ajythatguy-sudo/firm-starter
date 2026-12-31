import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { setUserExchangeEntitlements } from '@/lib/rithmic/composer'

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
  const { account } = resolved.data
  if (!account.externalUserId) return badRequest('Account has no externalUserId.')

  const body = await request.json().catch(() => ({}))
  const exchange = (body?.exchange || '').toString().toUpperCase()
  const status = body?.status
  const marketDepthRaw = body?.marketDepth
  if (!exchange) return badRequest('exchange required (e.g. CME, COMEX, EUREX)')
  if (status !== 'Enabled' && status !== 'Disabled') return badRequest('status must be Enabled or Disabled')
  if (marketDepthRaw !== undefined && marketDepthRaw !== 'Enabled' && marketDepthRaw !== 'Disabled') {
    return badRequest('marketDepth must be Enabled or Disabled')
  }
  const marketDepth: 'Enabled' | 'Disabled' = marketDepthRaw === 'Enabled' ? 'Enabled' : 'Disabled'

  const op = setUserExchangeEntitlements({
    userId: account.externalUserId,
    exchange,
    status,
    marketDepth,
  })
  const result = await shipAdminOp({
    releaseCapability: status === 'Enabled' ? 'admin_expansive_write' : 'risk_containment_write',
    account,
    opType: 'set_user_exchange_entitlements',
    ops: [op],
    payload: { exchange, status, marketDepth, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
