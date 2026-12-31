import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { modifyAccountStatus } from '@/lib/rithmic/composer'
import { markAccountFailed, recordLifecycleEvent } from '@/lib/db'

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

  await markAccountFailed(account.id)

  const eventType = account.accountType === 'funded' ? 'funded_breached' : 'eval_failed'
  const { fired } = await recordLifecycleEvent({
    accountId: account.id,
    eventType: eventType as any,
    provider: 'tradesea',
    payload: { forcedBy: gate.user.email },
  })

  if (fired) {
    try {
      if (account.accountType === 'funded') {
        const { sendFundedBreachEmail } = await import('@/lib/auto-activate')
        await sendFundedBreachEmail(account.id, 'Your funded account was marked failed for a rule breach.')
      } else {
        const { getUserById } = await import('@/lib/db')
        const { sendEvaluationFailedEmail } = await import('@/lib/email')
        const owner = await getUserById(account.userId)
        if (owner) {
          await sendEvaluationFailedEmail(
            owner.email,
            owner.name,
            account.externalAccountId || account.id,
            'Your evaluation was marked failed.',
            {
              accountLocalId: account.id,
              accountSize: account.accountSize,
              billingStyle: account.billingStyle || 'standard',
              resetEligibleUntil: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
              accountStyle: account.accountStyle ?? null,
              accountType: account.accountType ?? null,
              splitBasisAt: account.splitBasisAt ?? null,
              createdAt: account.createdAt ?? null,
            },
            'tradesea',
          )
        }
      }
    } catch (err: any) {
      console.error("[force-fail] breach/failed email failed (non-blocking) [force-fail/route.ts:62]")
    }
  }

  const op = modifyAccountStatus(ibId, account.externalAccountId!, 'Done for Day')
  const result = await shipAdminOp({
    releaseCapability: 'risk_containment_write',
    account,
    opType: 'force_fail',
    ops: [op],
    payload: { requestedBy: gate.user.email, accountType: account.accountType },
  })

  return NextResponse.json({ ok: true, lifecycleEventFired: fired, ship: result })
}
