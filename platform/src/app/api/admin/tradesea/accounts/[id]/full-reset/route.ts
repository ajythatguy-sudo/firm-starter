import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { ADMIN_FULL_RESET_PROJECTION_KIND } from '@/lib/rithmic/acknowledgement'
import { buildTradeseaResetPlan } from '@/lib/tradesea-reset-plan'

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

  const plan = buildTradeseaResetPlan({
    ibId,
    externalAccountId: account.externalAccountId!,
    accountSize: Number(account.accountSize),
    accountType: account.accountType === 'funded' ? 'funded' : 'evaluation',
    billingStyle:
      account.billingStyle === 'activation' || account.billingStyle === 'instant'
        ? account.billingStyle
        : 'standard',
    accountStyle: account.accountStyle === 'street' ? 'street' : 'track',
    createdAt: account.createdAt,
  })

  const result = await shipAdminOp({
    releaseCapability: 'admin_expansive_write',
    account,
    opType: 'full_eval_reset',
    ops: plan.ops,
    payload: {
      resetPlanVersion: plan.version,
      resetPlanSha256: plan.sha256,
      startingBalance: plan.startingBalance,
      ddThreshold: plan.maxDrawdown,
      drawdownMode: plan.drawdownMode,
      drawdownResetValue: plan.drawdownResetValue,
      requestedBy: gate.user.email,

      acknowledgementProjection: {
        kind: ADMIN_FULL_RESET_PROJECTION_KIND,
        reference: randomUUID(),
        accountId: account.id,
        externalAccountId: account.externalAccountId,
        expectedStatus: account.status,
        expectedResetCount: Number(account.resetCount ?? 0),
        expectedUpdatedAt: account.updatedAt,
      },
    },
  })

  return NextResponse.json(result)
}
