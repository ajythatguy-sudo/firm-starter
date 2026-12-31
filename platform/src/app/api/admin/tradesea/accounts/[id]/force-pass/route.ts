import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  const releaseDecision = getTradeseaReleaseDecision('admin_expansive_write')
  if (!releaseDecision.allowed) {
    return NextResponse.json({
      error: 'TradeSea force-pass is disabled while the integration is in Coming Soon mode.',
      code: 'tradesea_admin_expansive_write_disabled',
      reason: releaseDecision.reason,
    }, { status: 503 })
  }

  const resolved = await resolveTradeseaAccount(params.id)
  if (!resolved.ok) return resolved.response
  const { account } = resolved.data

  if (account.accountType !== 'evaluation') {
    return badRequest('force-pass only applies to evaluation accounts')
  }
  if (account.status === 'awaiting_activation') {

    return NextResponse.json({ ok: true, alreadyPassed: true, status: account.status })
  }

  console.log("[admin-tradesea force-pass] [force-pass/route.ts:38]")
  const { handleEvaluationPassed } = await import('@/lib/auto-activate')
  const result = await handleEvaluationPassed(account.id, {
    tradeseaTransitionCapability: 'admin_expansive_write',
    tradeseaFundedGrantCapability: 'admin_expansive_write',
  })

  return NextResponse.json({
    ok: result.success,
    forcedBy: gate.user.email,
    warning: result.warning ?? null,
    error: result.error ?? null,
    retryable: result.retryable ?? false,
    fundedAccountId: result.fundedAccountId ?? null,
  }, {
    status: result.success ? 200 : result.retryable ? 409 : 500,
  })
}
