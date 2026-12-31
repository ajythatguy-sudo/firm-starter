import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { equityRun } from '@/lib/rithmic/composer'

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

  const body = await request.json().catch(() => ({}))
  const operation = body?.operation as 'credit' | 'debit' | 'set' | undefined
  const amount = Number(body?.amount)
  const reservedCash = body?.reservedCash != null ? Number(body.reservedCash) : undefined
  if (!operation || !['credit', 'debit', 'set'].includes(operation)) {
    return badRequest('operation must be credit/debit/set')
  }
  if (!Number.isFinite(amount) || amount < 0) return badRequest('amount must be a non-negative number')

  const AMOUNT_CAP = 1_500_000
  if (amount > AMOUNT_CAP) {
    return badRequest(`amount must be ≤ $${AMOUNT_CAP.toLocaleString()}; got ${amount}`)
  }
  if (reservedCash !== undefined && (!Number.isFinite(reservedCash) || reservedCash < 0 || reservedCash > AMOUNT_CAP)) {
    return badRequest(`reservedCash must be a finite non-negative number ≤ $${AMOUNT_CAP.toLocaleString()}`)
  }

  const op = equityRun({
    operation,
    ibId,
    accountId: account.externalAccountId!,
    amount,
    reservedCash,
  })
  const result = await shipAdminOp({
    releaseCapability: 'admin_expansive_write',
    account,
    opType: 'equity_run',
    ops: [op],
    payload: { operation, amount, reservedCash, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
