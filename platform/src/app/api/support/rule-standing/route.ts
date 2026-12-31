import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema, getAccountById, getUserById } from '@/lib/db'
import { computeAccountRuleCheck } from '@/lib/account-rule-check'
import { toSupportAccountDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const PARTIAL_LIMITATION =
  'Only part of this cycle could be read, so every ratio below is computed over an '
  + 'incomplete set and can be wrong in either direction. Do not quote these numbers — '
  + 'escalate for a full evaluation.'

const ADVISORY_LIMITATION =
  'Live standing on the CURRENT cycle, recomputed from the payout evaluator\'s own analyzers. '
  + 'It is advisory: the evaluator re-runs at payout-request time over the cycle as it stands '
  + 'then, so these ratios move while the trader keeps trading. A flag here is not a denial.'

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const accountId = searchParams.get('accountId')?.trim() || ''
  if (!accountId) {
    return supportJson({ error: 'accountId is required' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const account = await getAccountById(accountId)
    if (!account) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.rule_standing',
        targetAccountId: accountId,
        result: 'failure',
        failureReason: 'account_not_found',
      })
      return supportJson({ error: 'Account not found' }, { status: 404 })
    }

    const owner = await getUserById(account.userId).catch(() => null)
    const ruleCheck = await computeAccountRuleCheck(account)

    const assertable = ruleCheck.dataAvailable && ruleCheck.complete

    const flags: string[] = []
    if (assertable) {
      if (ruleCheck.consistency.inForce && ruleCheck.consistency.breach) {
        flags.push('consistency')
      }
      if (ruleCheck.concentration.breach && !ruleCheck.concentration.waived) {
        flags.push('profit_concentration')
      }

      if (ruleCheck.mae.breach && ruleCheck.mae.dataComplete) {
        flags.push('excessive_single_trade_risk')
      }
    }

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.rule_standing',
      targetUserId: account.userId,
      targetEmail: owner?.email ?? null,
      targetAccountId: account.id,
      result: 'success',
      detail: `assertable=${assertable} flags=${flags.join(',') || 'none'} positions=${ruleCheck.positionsAnalyzed}`,
    })

    return supportJson({
      ok: true,
      account: toSupportAccountDto(account),
      ruleCheck,

      assertable,

      flags,
      advisory: true,
      limitation: assertable ? ADVISORY_LIMITATION : PARTIAL_LIMITATION,
    })
  } catch (error: any) {
    console.error('[SupportRuleStanding] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.rule_standing',
      targetAccountId: accountId,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Rule standing check failed' }, { status: 500 })
  }
}
