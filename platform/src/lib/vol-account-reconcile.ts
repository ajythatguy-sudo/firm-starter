import {
  type Account,
  type VolReconcileExpectedAccountIdentity,
  type VolReconcileExpectedMutationIdentity,
  claimExactLinkedVolFailureTransitionStrict,
  claimLinkedVolReconcileVisitStrict,
  getUserByIdStrict,
  rearmExactLinkedVolReconcileVisitStrict,
  refreshExactVolumetricaBillingStateStrict,
} from '@/lib/db'
import {
  ACCOUNT_CONFIGS,
  getAccount as volGetAccount,
  type VolumetricaAccount,
} from '@/lib/volumetrica'
import { VOL_STATUS, ACCOUNT_STATUS } from '@/lib/accountRules'
import { sendEvaluationFailedEmail } from '@/lib/email'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { isCanonicalVolBillingOwnerId } from '@/lib/vol-billing-inventory'

type ClassifiedVolRule =
  | { type: 'evaluation' | 'funded'; accountSize: number }
  | { type: 'unknown'; accountSize: null }

function classifyVolRule(
  account: Pick<
    VolumetricaAccount,
    'tradingRuleId' | 'tradingRuleOrganizationReferenceId'
  >,
): ClassifiedVolRule {
  const ids = new Set([
    account.tradingRuleId,
    account.tradingRuleOrganizationReferenceId,
  ].filter((value): value is string => !!value))

  for (const config of Object.values(ACCOUNT_CONFIGS)) {
    if (ids.has(config.evalRuleId)) {
      return { type: 'evaluation', accountSize: config.size }
    }
    if (ids.has(config.fundedRuleId)) {
      return { type: 'funded', accountSize: config.size }
    }
  }
  return { type: 'unknown', accountSize: null }
}

const LIVE_VOL_STATUSES: ReadonlySet<number> = new Set([
  VOL_STATUS.ACTIVE,
  VOL_STATUS.ENABLED,
])

const FAIL_SYNC_LOCAL_STATUSES: ReadonlySet<string> = new Set([
  ACCOUNT_STATUS.ACTIVE,
  ACCOUNT_STATUS.AWAITING_AGREEMENT,
])

export type ReconcileOutcome =
  | 'failed_synced'
  | 'in_sync'
  | 'drift_reported'
  | 'skipped_error'
  | 'skipped_provider'
  | 'skipped_identity'
  | 'skipped_unknown'
  | 'skipped_nonlive'
  | 'skipped_race'

export interface ReconcileLineItem {
  accountId: string
  volumetricaAccountId: string
  outcome: ReconcileOutcome
  localType: string
  volType?: 'evaluation' | 'funded' | 'unknown'
  volStatus?: number
  newType?: string
  newStatus?: string
  inFlightPayoutCount?: number
  billingStatus?: 'active' | 'expired' | 'error'
  message?: string
}

function nullable(value: string | null | undefined): string | null {
  return value ?? null
}

export function freezeVolReconcileAccountIdentity(
  account: Account,
): VolReconcileExpectedAccountIdentity {
  return {
    accountId: account.id,
    expectedUserId: account.userId,
    expectedType: account.accountType,
    expectedSize: account.accountSize,
    expectedStatus: account.status,
    expectedProvider: nullable(account.provider),
    expectedVolumetricaAccountId: account.volumetricaAccountId,
    expectedExternalAccountId: nullable(account.externalAccountId),
    expectedExternalUserId: nullable(account.externalUserId),
    expectedFundedEvalAccountId: nullable(account.fundedEvalAccountId),
    expectedBillingStyle: nullable(account.billingStyle),
    expectedAccountStyle: nullable(account.accountStyle),
    expectedSplitBasisAt: nullable(account.splitBasisAt),
    expectedCursorAt: nullable(account.volAccountReconcileAt),
  }
}

type AdmissionFailure = {
  kind: 'provider' | 'identity'
  message: string
}

function preflightLinkedVolAccount(account: Account): AdmissionFailure | null {
  const resolution = resolveStoredAccountProvider(account)
  if (
    resolution.kind !== 'resolved'
    || resolution.provider !== 'volumetrica'
  ) {
    return {
      kind: 'provider',
      message: resolution.kind === 'invalid'
        ? `invalid provider attribution: ${resolution.reason}`
        : `provider=${resolution.provider} is not Volumetrica`,
    }
  }

  if (
    typeof account.externalUserId === 'string'
    && account.externalUserId.trim().length > 0
  ) {
    return {
      kind: 'provider',
      message: 'Volumetrica row carries an external user identity',
    }
  }

  const vendorId = typeof account.volumetricaAccountId === 'string'
    ? account.volumetricaAccountId
    : ''
  if (
    !vendorId
    || vendorId !== vendorId.trim()
    || vendorId.toLowerCase().startsWith('pending')
    || /^(tradesea|wealthcharts)\s*:/i.test(vendorId)
  ) {
    return {
      kind: 'identity',
      message: 'unsafe Volumetrica account identity',
    }
  }

  if (
    typeof account.id !== 'string'
    || !account.id.trim()
    || typeof account.userId !== 'string'
    || !account.userId.trim()
    || !Number.isFinite(account.accountSize)
    || account.accountSize <= 0
    || !['evaluation', 'funded'].includes(account.accountType)
    || !FAIL_SYNC_LOCAL_STATUSES.has(account.status)
  ) {
    return {
      kind: 'identity',
      message: 'unsupported local account identity/state',
    }
  }

  return null
}

function baseLineItem(account: Account): ReconcileLineItem {
  return {
    accountId: account.id,
    volumetricaAccountId:
      typeof account.volumetricaAccountId === 'string'
        ? account.volumetricaAccountId
        : '',
    outcome: 'in_sync',
    localType: account.accountType,
  }
}

async function sendExactVolFailureEmail(
  claimed: Account,
  expectedOwnerVolumetricaUserId: string,
  reason: string,
): Promise<void> {
  const owner = await getUserByIdStrict(claimed.userId)
  if (
    !owner?.email
    || owner.volumetricaUserId !== expectedOwnerVolumetricaUserId
  ) {
    throw new Error('failure email owner identity changed after claim')
  }

  await sendEvaluationFailedEmail(
    owner.email,
    owner.name,
    claimed.volumetricaAccountId,
    reason,
    {
      accountLocalId: claimed.id,
      accountSize: claimed.accountSize,
      billingStyle: claimed.billingStyle
        ?? (claimed.accountType === 'funded' ? 'instant' : 'standard'),
      resetEligibleUntil: claimed.resetEligibleUntil ?? null,
      accountStyle: claimed.accountStyle ?? null,
      accountType: claimed.accountType ?? null,
      splitBasisAt: claimed.splitBasisAt ?? null,
      createdAt: claimed.createdAt ?? null,
    },
    'volumetrica',
  )
}

export async function reconcileLinkedAccount(
  selected: Account,
): Promise<ReconcileLineItem> {
  const selectedBase = baseLineItem(selected)
  const preflight = preflightLinkedVolAccount(selected)
  if (preflight) {
    return {
      ...selectedBase,
      outcome: preflight.kind === 'provider'
        ? 'skipped_provider'
        : 'skipped_identity',
      message: preflight.message,
    }
  }

  let account: Account
  try {
    const admitted = await claimLinkedVolReconcileVisitStrict(
      freezeVolReconcileAccountIdentity(selected),
    )
    if (!admitted) {
      return {
        ...selectedBase,
        outcome: 'skipped_race',
        message: 'visit admission lost: identity or cursor changed',
      }
    }
    account = admitted
  } catch (error: any) {
    return {
      ...selectedBase,
      outcome: 'skipped_error',
      message: `visit admission failed: ${error?.message || 'database error'}`,
    }
  }

  const base = baseLineItem(account)
  const admittedPreflight = preflightLinkedVolAccount(account)
  if (admittedPreflight) {
    return {
      ...base,
      outcome: admittedPreflight.kind === 'provider'
        ? 'skipped_provider'
        : 'skipped_identity',
      message: `admitted row failed defense-in-depth: ${admittedPreflight.message}`,
    }
  }

  let owner: Awaited<ReturnType<typeof getUserByIdStrict>>
  try {
    owner = await getUserByIdStrict(account.userId)
  } catch (error: any) {
    return {
      ...base,
      outcome: 'skipped_error',
      message: `strict owner read failed: ${error?.message || 'database error'}`,
    }
  }
  const ownerVolumetricaUserId = owner?.volumetricaUserId
  if (!isCanonicalVolBillingOwnerId(ownerVolumetricaUserId)) {
    return {
      ...base,
      outcome: 'skipped_identity',
      message: 'owner has no canonical Volumetrica user identity',
    }
  }

  let volResponse
  try {

    volResponse = await volGetAccount(
      account.volumetricaAccountId,
      { retries: 0 },
    )
  } catch (error: any) {
    return {
      ...base,
      outcome: 'skipped_error',
      message: `Vol read threw: ${error?.message || 'exception'}`,
    }
  }
  if (!volResponse.success || !volResponse.data) {
    return {
      ...base,
      outcome: 'skipped_error',
      message:
        `Vol read non-success: ${volResponse?.message || 'missing data'}`,
    }
  }

  const vol = volResponse.data
  base.volStatus = vol.status
  if (
    vol.accountId !== account.volumetricaAccountId
    || vol.userId !== ownerVolumetricaUserId
  ) {
    return {
      ...base,
      outcome: 'skipped_identity',
      message: 'Vol response account/user identity does not match local link',
    }
  }
  if (
    typeof vol.initialBalance !== 'number'
    || !Number.isFinite(vol.initialBalance)
    || vol.initialBalance !== account.accountSize
  ) {
    return {
      ...base,
      outcome: 'skipped_identity',
      message: 'Vol response starting balance does not match local size',
    }
  }

  const classifiedRule = classifyVolRule(vol)
  base.volType = classifiedRule.type
  if (
    classifiedRule.type !== 'unknown'
    && classifiedRule.accountSize !== account.accountSize
  ) {
    return {
      ...base,
      outcome: 'skipped_identity',
      message: 'Vol rule size conflicts with the linked local account',
    }
  }

  if (
    vol.status === VOL_STATUS.CHALLENGE_FAILED
    && FAIL_SYNC_LOCAL_STATUSES.has(account.status)
  ) {
    if (
      classifiedRule.type !== 'unknown'
      && classifiedRule.type !== account.accountType
    ) {
      return {
        ...base,
        outcome: 'skipped_identity',
        message:
          'failed Vol account rule type conflicts with local account type',
      }
    }

    const mutationIdentity: VolReconcileExpectedMutationIdentity = {
      ...freezeVolReconcileAccountIdentity(account),
      expectedOwnerVolumetricaUserId: ownerVolumetricaUserId,
    }
    let failureClaim
    try {
      failureClaim = await claimExactLinkedVolFailureTransitionStrict(
        mutationIdentity,
      )
    } catch (error: any) {
      return {
        ...base,
        outcome: 'skipped_error',
        message:
          `failure-sync claim failed: ${error?.message || 'database error'}`,
      }
    }
    if (!failureClaim) {
      let retryRearmed = false
      try {
        retryRearmed =
          await rearmExactLinkedVolReconcileVisitStrict(mutationIdentity)
      } catch (error: any) {
        return {
          ...base,
          outcome: 'skipped_error',
          message:
            `failure-sync retry rearm failed: ${
              error?.message || 'database error'
            }`,
        }
      }
      return {
        ...base,
        outcome: 'skipped_race',
        message: retryRearmed
          ? 'failure-sync deferred by owner billing lock; retry rearmed'
          : 'failure-sync lost: provider/vendor/owner/state identity changed',
      }
    }

    const claimed = failureClaim.account
    const reason = vol.reason || 'Trading rule breach detected'
    let billingStatus: 'active' | 'expired' | 'error' = 'error'
    let billingFlag = ''
    try {
      const billing =
        await refreshExactVolumetricaBillingStateStrict(
          claimed.userId,
          ownerVolumetricaUserId,
        )
      billingStatus = billing.status
    } catch (error: any) {
      billingFlag = ' ⚠️ strict Vol billing recompute failed — review'
      console.error(
        `[VolReconcile] strict billing refresh error for ${claimed.id}:`,
        error?.message,
      )
    }

    try {
      await sendExactVolFailureEmail(
        claimed,
        ownerVolumetricaUserId,
        reason,
      )
    } catch (error: any) {

      console.error("[VolReconcile] exact failure email error for [lib/vol-account-reconcile.ts:426]"
      )
    }

    const inFlight = failureClaim.inFlightPayoutCount
    const payoutFlag = inFlight > 0
      ? ` ⚠️ ${inFlight} in-flight payout request(s) — review`
      : ''
    if (inFlight > 0) {
      console.warn(
        `[VolReconcile] failure-sync: account ${claimed.id} has `
        + `${inFlight} in-flight payout request(s)`,
      )
    }

    return {
      ...base,
      outcome: 'failed_synced',
      newStatus: ACCOUNT_STATUS.FAILED,
      inFlightPayoutCount: inFlight,
      billingStatus,
      message:
        `status drift: local ${account.status} → failed `
        + `(Vol CHALLENGE_FAILED: ${reason})`
        + `${payoutFlag}${billingFlag}`,
    }
  }

  if (account.status !== ACCOUNT_STATUS.ACTIVE) {
    return {
      ...base,
      outcome: 'skipped_nonlive',
      message:
        `local status '${account.status}' — only failure-sync applies`,
    }
  }
  if (!LIVE_VOL_STATUSES.has(Number(vol.status))) {
    return {
      ...base,
      outcome: 'skipped_nonlive',
      message: `Vol status=${vol.status} is not an exact live status`,
    }
  }
  if (classifiedRule.type === 'unknown') {
    return {
      ...base,
      outcome: 'skipped_unknown',
      message:
        `Vol rule ${vol.tradingRuleId ?? '-'} `
        + `(orgRef ${vol.tradingRuleOrganizationReferenceId ?? '-'}) `
        + 'is not in the report-only rule catalog',
    }
  }
  if (classifiedRule.type === account.accountType) {
    return { ...base, outcome: 'in_sync' }
  }

  return {
    ...base,
    outcome: 'drift_reported',
    newType: classifiedRule.type,
    message:
      `type drift quarantined: local ${account.accountType} vs `
      + `Vol ${classifiedRule.type}; no lifecycle mutation applied`,
  }
}
