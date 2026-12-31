import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import {
  claimSupportAccountActionAttestationStrict,
  completeSupportAccountActionAttestationStrict,
  logSupportAudit,
} from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  ensureSchemaStrict,
  getAccountByIdStrict,
  getUserById,
  listAccountsByFundedEvalAccountIdStrict,
  refreshUserBillingState,
  type Account,
} from '@/lib/db'
import { retireWealthchartsEvaluationWithLeaseHeld } from '@/lib/wealthcharts-eval-retirement'
import { wcUserIdForLocalUser } from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function storedWealthchartsId(account: Account): string | null {
  const externalId = String(account.externalAccountId ?? '').trim()
  if (!externalId) return null

  if (String(account.volumetricaAccountId ?? '').trim() !== `wealthcharts:${externalId}`) {
    return null
  }
  if (
    String(account.externalUserId ?? '').trim()
      !== wcUserIdForLocalUser(account.userId)
  ) {
    return null
  }
  return externalId
}

function styleOf(account: Account): 'track' | 'street' {
  return account.accountStyle === 'street' ? 'street' : 'track'
}

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT, actor.id)
  if (rl) return rl

  let body: any
  try {
    body = await request.json()
  } catch {
    return supportJson({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : ''
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  let targetUserId: string | null = null
  let targetEmail: string | null = null

  const audit = async (
    result: 'success' | 'failure' | 'denied',
    detail: string,
  ) => logSupportAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    actorRole: role,
    action: 'support.wc_eval_retire',
    targetUserId,
    targetEmail,
    targetAccountId: accountId || null,
    result,
    ...(result === 'success' ? { detail } : { failureReason: detail }),
  })

  try {
    await ensureSchemaStrict()

    const pinHolder = await verifyGrantPin(body?.grantPin)
    if (!pinHolder) {
      await audit('denied', 'invalid_or_missing_grant_pin')
      return supportJson(
        { error: 'A valid personal grant PIN is required to retire a passed evaluation.', gate: 'grant_pin_required' },
        { status: 403 },
      )
    }
    if (!reason) {
      return supportJson({ error: 'A reason is required for every passed-evaluation retirement.' }, { status: 400 })
    }
    if (!accountId) {
      return supportJson({ error: 'accountId is required.' }, { status: 400 })
    }

    const evaluation = await getAccountByIdStrict(accountId)
    if (!evaluation) {
      await audit('failure', 'account_not_found')
      return supportJson({ error: 'Account not found.' }, { status: 404 })
    }
    targetUserId = evaluation.userId
    const owner = await getUserById(evaluation.userId)
    targetEmail = owner?.email ?? null

    if (
      evaluation.provider !== 'wealthcharts'
      || evaluation.accountType !== 'evaluation'
      || evaluation.status !== 'upgraded'
    ) {
      await audit('denied', 'not_an_upgraded_wealthcharts_evaluation')
      return supportJson(
        { error: 'Only an upgraded WealthCharts evaluation can be retired here.' },
        { status: 409 },
      )
    }

    const externalId = storedWealthchartsId(evaluation)
    if (!externalId) {
      await audit('denied', 'ambiguous_vendor_identity')
      return supportJson(
        { error: 'The stored WealthCharts identity is missing or inconsistent. Escalate to an admin.' },
        { status: 409 },
      )
    }

    const children = await listAccountsByFundedEvalAccountIdStrict(evaluation.id)
    if (children.length !== 1) {
      await audit('denied', `invalid_funded_lineage_count:${children.length}`)
      return supportJson(
        { error: 'This evaluation does not have exactly one funded successor. Escalate to an admin.' },
        { status: 409 },
      )
    }
    const funded = children[0]!
    const childExternalId = storedWealthchartsId(funded)
    const lineageMatches =
      funded.userId === evaluation.userId
      && funded.provider === 'wealthcharts'
      && funded.accountType === 'funded'
      && funded.provisioningStatus === 'completed'
      && funded.accountSize === evaluation.accountSize
      && styleOf(funded) === styleOf(evaluation)
      && childExternalId != null
      && childExternalId !== externalId

    if (!lineageMatches) {
      await audit('denied', 'funded_lineage_mismatch')
      return supportJson(
        { error: 'The linked funded account does not match this evaluation. Escalate to an admin.' },
        { status: 409 },
      )
    }

    if (funded.externalUserId !== evaluation.externalUserId) {
      await audit('denied', 'funded_vendor_user_mismatch')
      return supportJson(
        { error: 'The evaluation and funded successor do not share the expected WealthCharts user identity. Escalate to an admin.' },
        { status: 409 },
      )
    }

    const expectedAttestation =
      `I VERIFIED ${externalId} HAS NO OPEN POSITIONS OR PENDING ORDERS`
    const exposureAttestation = typeof body?.exposureAttestation === 'string'
      ? body.exposureAttestation.trim()
      : ''
    if (exposureAttestation !== expectedAttestation) {
      await audit('denied', 'exposure_attestation_required')
      return supportJson(
        {
          error: `Open the exact WealthCharts Broker Portfolio, close any position, cancel every pending order, then type exactly: ${expectedAttestation}`,
          gate: 'exposure_attestation_required',
          expectedAttestation,
        },
        { status: 400 },
      )
    }

    const attestationId = await claimSupportAccountActionAttestationStrict({
      action: 'support.wc_eval_retire',
      actorUserId: actor.id,
      actorEmail: actor.email,
      targetUserId: evaluation.userId,
      targetAccountId: evaluation.id,
      externalAccountId: externalId,
      externalUserId: String(evaluation.externalUserId),
      attestationText: exposureAttestation,
      reason,
    })

    const retirement = await withWealthchartsAccountMutationLease(
      externalId,
      async (): Promise<
        | { kind: 'response'; response: Response }
        | { kind: 'retired'; alreadyRetired: boolean }
      > => {
    const [currentEvaluation, currentChildren] = await Promise.all([
      getAccountByIdStrict(evaluation.id),
      listAccountsByFundedEvalAccountIdStrict(evaluation.id),
    ])
    const currentChild = currentChildren.length === 1 ? currentChildren[0] : null
    if (
      !currentEvaluation
      || !currentChild
      || currentEvaluation.provider !== 'wealthcharts'
      || currentEvaluation.accountType !== 'evaluation'
      || currentEvaluation.status !== 'upgraded'
      || storedWealthchartsId(currentEvaluation) !== externalId
      || currentChild.id !== funded.id
      || currentChild.userId !== currentEvaluation.userId
      || currentChild.provider !== 'wealthcharts'
      || currentChild.accountType !== 'funded'
      || currentChild.provisioningStatus !== 'completed'
      || currentChild.accountSize !== currentEvaluation.accountSize
      || styleOf(currentChild) !== styleOf(currentEvaluation)
      || storedWealthchartsId(currentChild) !== childExternalId
      || currentChild.externalUserId !== currentEvaluation.externalUserId
    ) {
      await completeSupportAccountActionAttestationStrict({
        id: attestationId,
        state: 'denied',
        outcome: 'account_or_lineage_changed_before_vendor_write',
      })
      await audit('denied', 'account_or_lineage_changed_before_vendor_write')
      return {
        kind: 'response',
        response: supportJson(
          { error: 'The account or funded lineage changed while the action was being checked. Nothing was changed; refresh and try again.' },
          { status: 409 },
        ),
      }
    }

    const retired = await retireWealthchartsEvaluationWithLeaseHeld(externalId)
    if (!retired.ok) {
      await completeSupportAccountActionAttestationStrict({
        id: attestationId,
        state: 'failed',
        outcome: `vendor_disable_failed:${retired.status}`,
      })
      await audit('failure', `vendor_disable_failed:${retired.status}:${retired.message}`)
      return {
        kind: 'response',
        response: supportJson(
          { error: 'WealthCharts did not confirm the evaluation retirement. Nothing was deleted; retry or escalate.' },
          { status: 502 },
        ),
      }
    }

    await completeSupportAccountActionAttestationStrict({
      id: attestationId,
      state: 'applied',
      outcome: retired.alreadyRetired
        ? 'vendor_already_disabled'
        : 'vendor_disable_confirmed',
    })
    return { kind: 'retired', alreadyRetired: retired.alreadyRetired }
      },
    )
    if (retirement.kind === 'response') return retirement.response

    const maintenance = await Promise.allSettled([
      refreshUserBillingState(evaluation.userId),
    ])
    const maintenanceWarning = maintenance.some(result => result.status === 'rejected')
    await audit(
      'success',
      `pinHolder=${pinHolder} alreadyRetired=${retirement.alreadyRetired} maintenanceWarning=${maintenanceWarning} reason=${reason}`,
    )

    return supportJson({
      success: true,
      alreadyRetired: retirement.alreadyRetired,
      localStatus: 'upgraded',
      message: retirement.alreadyRetired
        ? 'The old WealthCharts evaluation was already inactive. Its history and funded link were preserved.'
        : 'The old WealthCharts evaluation is now inactive. Its history and funded link were preserved.',
      ...(maintenanceWarning ? { warning: 'The account was retired, but seat/billing reconciliation needs an admin retry.' } : {}),
    })
  } catch (error: any) {
    console.error('[SupportWcEvalRetire] failed:', error?.message || error)
    await audit('failure', error?.message || 'unknown_error')
    return supportJson(
      { error: redactSupportFreeText(error?.message) || 'Failed to retire the passed evaluation' },
      { status: 500 },
    )
  }
}
