import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { setRmsProduct, type SetRmsProductInput } from '@/lib/rithmic/composer'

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

  const body = (await request.json().catch(() => ({}))) as Partial<SetRmsProductInput>
  if (!body?.productCode || !body?.exchange) {
    return badRequest('productCode + exchange required')
  }

  const op = setRmsProduct({
    ...body,
    ibId,
    accountId: account.externalAccountId!,
  } as SetRmsProductInput)
  const result = await shipAdminOp({
    releaseCapability: 'admin_expansive_write',
    account,
    opType: 'set_rms_product',
    ops: [op],
    payload: { ...body, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
