import {
  type Account,
  getAccountsByUserIdStrict,
  getUserByIdStrict,
  listAccountsByFundedEvalAccountIdStrict,
  listAccountsByVolumetricaIdsStrict,
  logWebhook,
  repairVolumetricaOrphanAccountAtomic,
} from '@/lib/db'
import {
  ACCOUNT_CONFIGS,
  type VolumetricaAccount,
  getAccount as volGetAccount,
  getAccountsByUserId as volGetAccountsByUserId,
  disableAccount as volDisableAccount,
} from '@/lib/volumetrica'
import { VOL_STATUS, classifyAccountGeneration } from '@/lib/accountRules'
import { sendFundedAccountActivatedEmail } from '@/lib/email'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export type Confidence = 'high' | 'medium' | 'low' | 'unknown'
export type OrphanReconcileReasonCode =
  | 'orphan_parent_provider_not_supported'
  | 'orphan_parent_provider_attribution_invalid'
  | 'orphan_parent_lineage_ambiguous'
  | 'orphan_parent_identity_changed'
  | 'orphan_vendor_identity_conflict'
  | 'orphan_vendor_identity_changed'

export interface OrphanFinding {
  volumetricaAccountId: string
  classification: 'funded' | 'eval' | 'unknown'
  accountSize: number
  sizeKey: string
  parentEvalId?: string
  parentEvalStatus?: string
  parentEvalCreatedAt?: string
  candidateCount: number
  confidence: Confidence
  reason?: string

  realStatus?: number

  volCreatedAt?: string
  balance?: number

  quarantined?: boolean
  reasonCode?: OrphanReconcileReasonCode
}

export interface ReconcileResult {
  userId: string
  email: string
  orphans: OrphanFinding[]
  applied: Array<{ volumetricaAccountId: string; localAccountId: string; parentEvalId: string }>
  skipped: OrphanFinding[]

  disabled: Array<{ volumetricaAccountId: string; reason: string }>
  errors: Array<{ volumetricaAccountId: string; error: string }>
}

export interface ReconcileOpts {

  dryRun?: boolean

  autoApplyOnly?: boolean
}

function classifyTradingRule(account: Pick<VolumetricaAccount, 'tradingRuleId' | 'tradingRuleOrganizationReferenceId'>): {
  type: 'eval' | 'funded' | 'unknown'
  accountSize: number
  sizeKey: string
} {
  const ids = [account.tradingRuleId, account.tradingRuleOrganizationReferenceId].filter(Boolean)
  if (!ids.length) return { type: 'unknown', accountSize: 0, sizeKey: '' }
  for (const [sizeKey, config] of Object.entries(ACCOUNT_CONFIGS)) {
    if (ids.includes(config.evalRuleId)) {
      return { type: 'eval', accountSize: config.size, sizeKey }
    }
    if (ids.includes(config.fundedRuleId)) {
      return { type: 'funded', accountSize: config.size, sizeKey }
    }
  }
  return { type: 'unknown', accountSize: 0, sizeKey: '' }
}

function structuralParentEvals(
  localAccounts: Account[],
  accountSize: number,
): Account[] {
  return localAccounts
    .filter(a =>
      a.accountType === 'evaluation' &&
      a.accountSize === accountSize &&
      (a.status === 'passed' || a.status === 'upgraded'),
    )
    .sort((x, y) => {
      const xt = new Date(x.createdAt).getTime()
      const yt = new Date(y.createdAt).getTime()
      return yt - xt
    })
}

interface ProviderSafeParentSelection {
  candidates: Account[]
  parentEval?: Account
  quarantined: boolean
  reasonCode?: OrphanReconcileReasonCode
  reason?: string
}

type StoredProvider = 'volumetrica' | 'tradesea' | 'wealthcharts'
type LineageProviderResolution =
  | { kind: 'resolved'; provider: StoredProvider }
  | { kind: 'invalid'; reason: string }

function hasExternalUserIdentity(account: Account): boolean {
  return typeof account.externalUserId === 'string'
    && account.externalUserId.trim().length > 0
}

function volumetricaOrphanIdentityViolation(value: unknown): string | null {
  if (typeof value !== 'string') return 'missing_vendor_account_id'
  const canonical = value.trim()
  if (!canonical) return 'blank_vendor_account_id'
  if (canonical !== value) return 'untrimmed_vendor_account_id'

  const normalized = canonical.toLowerCase()
  if (normalized.startsWith('pending')) {
    return 'pending_vendor_account_id'
  }
  if (/^(tradesea|wealthcharts)\s*:/i.test(canonical)) {
    return 'foreign_provider_sentinel'
  }
  return null
}

function resolveOrphanLineageProvider(
  account: Account,
): LineageProviderResolution {
  const resolution = resolveStoredAccountProvider(account)
  if (resolution.kind === 'invalid') return resolution
  const canonicalVolumetricaAccountId =
    typeof account.volumetricaAccountId === 'string'
      ? account.volumetricaAccountId.trim()
      : ''
  if (
    resolution.provider === 'volumetrica'
    && (
      hasExternalUserIdentity(account)
      || canonicalVolumetricaAccountId.length === 0
      || canonicalVolumetricaAccountId
        .toLowerCase()
        .startsWith('pending')
    )
  ) {
    return {
      kind: 'invalid',
      reason: hasExternalUserIdentity(account)
        ? 'external_user_id_on_volumetrica'
        : 'invalid_volumetrica_account_id',
    }
  }
  return { kind: 'resolved', provider: resolution.provider }
}

async function selectProviderSafeParentEval(
  localAccounts: Account[],
  accountSize: number,
  loadChildren: (evalAccountId: string) => Promise<Account[]>,
): Promise<ProviderSafeParentSelection> {
  const structural = structuralParentEvals(localAccounts, accountSize)
  const candidates: Account[] = []
  const invalidSpentLineages: string[] = []

  for (const parent of structural) {
    const children = await loadChildren(parent.id)
    if (children.length === 0) {
      candidates.push(parent)
      continue
    }

    if (children.length !== 1) {
      invalidSpentLineages.push(
        `${parent.id}:expected_one_child_found_${children.length}`,
      )
      continue
    }

    const child = children[0]
    const parentProvider = resolveOrphanLineageProvider(parent)
    const childProvider = resolveOrphanLineageProvider(child)
    const structurallyValidChild =
      child.userId === parent.userId
      && child.accountType === 'funded'
      && child.accountSize === parent.accountSize
      && child.fundedEvalAccountId === parent.id
    if (
      !structurallyValidChild
      || parentProvider.kind === 'invalid'
      || childProvider.kind === 'invalid'
      || parentProvider.provider !== childProvider.provider
    ) {
      invalidSpentLineages.push(`${parent.id}:invalid_or_mismatched_child`)
    }
  }

  if (invalidSpentLineages.length > 0) {
    return {
      candidates,
      quarantined: true,
      reasonCode: 'orphan_parent_lineage_ambiguous',
      reason:
        'Provider quarantine: matching evaluation has an unproven funded lineage '
        + invalidSpentLineages.join(', '),
    }
  }

  if (candidates.length === 0) {
    return { candidates, quarantined: false }
  }

  const invalidCandidates: Array<{ account: Account; reason: string }> = []
  const foreignCandidates: Array<{ account: Account; provider: string }> = []

  for (const account of candidates) {
    const resolution = resolveOrphanLineageProvider(account)
    if (resolution.kind === 'invalid') {
      invalidCandidates.push({ account, reason: resolution.reason })
      continue
    }
    if (resolution.provider !== 'volumetrica') {
      foreignCandidates.push({
        account,
        provider: resolution.provider,
      })
    }
  }

  if (invalidCandidates.length > 0) {
    return {
      candidates,
      quarantined: true,
      reasonCode: 'orphan_parent_provider_attribution_invalid',
      reason:
        'Provider quarantine: matching evaluation attribution is invalid '
        + invalidCandidates
          .map(({ account, reason }) => `${account.id}:${reason}`)
          .join(', '),
    }
  }

  if (foreignCandidates.length > 0) {
    if (candidates.length > 1) {
      return {
        candidates,
        quarantined: true,
        reasonCode: 'orphan_parent_lineage_ambiguous',
        reason:
          `Provider quarantine: ${candidates.length} matching evaluation lineages span multiple providers`,
      }
    }
    return {
      candidates,
      quarantined: true,
      reasonCode: 'orphan_parent_provider_not_supported',
      reason:
        'Provider quarantine: matching evaluation belongs to a non-Volumetrica provider '
        + foreignCandidates
          .map(({ account, provider }) => `${account.id}:${provider}`)
          .join(', '),
    }
  }

  if (candidates.length !== 1) {
    return {
      candidates,
      quarantined: true,
      reasonCode: 'orphan_parent_lineage_ambiguous',
      reason:
        `Provider quarantine: ${candidates.length} clean Volumetrica evaluation lineages match this orphan`,
    }
  }

  return {
    candidates,
    parentEval: candidates[0],
    quarantined: false,
  }
}

type VolumetricaOrphanVendorRevalidation =
  | {
      kind: 'valid'
      listAccount: VolumetricaAccount
      detailAccount: VolumetricaAccount
    }
  | { kind: 'invalid'; reason: string }

async function revalidateVolumetricaOrphanVendor(
  volumetricaUserId: string,
  orphan: Pick<
    OrphanFinding,
    'volumetricaAccountId' | 'accountSize' | 'sizeKey'
  >,
): Promise<VolumetricaOrphanVendorRevalidation> {
  const identityViolation =
    volumetricaOrphanIdentityViolation(orphan.volumetricaAccountId)
  if (identityViolation) {
    return {
      kind: 'invalid',
      reason: `unsafe vendor account identity (${identityViolation})`,
    }
  }

  const freshVolList = await volGetAccountsByUserId(volumetricaUserId)
  if (!freshVolList.success || !freshVolList.data) {
    return {
      kind: 'invalid',
      reason:
        `Volumetrica list revalidation failed (${freshVolList.message || 'unknown'})`,
    }
  }

  const vendorMatches = freshVolList.data.filter(
    account => account.accountId === orphan.volumetricaAccountId,
  )
  const vendorAccount = vendorMatches[0]
  const vendorClassification = vendorAccount
    ? classifyTradingRule(vendorAccount)
    : null
  if (
    vendorMatches.length !== 1
    || vendorAccount.userId !== volumetricaUserId
    || vendorAccount.enabled !== true
    || vendorClassification?.type !== 'funded'
    || vendorClassification.accountSize !== orphan.accountSize
    || vendorClassification.sizeKey !== orphan.sizeKey
  ) {
    return {
      kind: 'invalid',
      reason:
        'vendor ownership, rule, or enabled state changed before mutation',
    }
  }

  const freshVolDetail = await volGetAccount(orphan.volumetricaAccountId)
  if (
    !freshVolDetail.success
    || !freshVolDetail.data
    || freshVolDetail.data.accountId !== orphan.volumetricaAccountId
    || freshVolDetail.data.userId !== volumetricaUserId
    || Number(freshVolDetail.data.status) !== VOL_STATUS.ACTIVE
  ) {
    return {
      kind: 'invalid',
      reason:
        `Volumetrica detail revalidation failed (${freshVolDetail.message || 'identity/status mismatch'})`,
    }
  }

  return {
    kind: 'valid',
    listAccount: vendorAccount,
    detailAccount: freshVolDetail.data,
  }
}

export async function scanUserForOrphans(userId: string): Promise<{
  user: { id: string; email: string; name: string; volumetricaUserId: string | undefined }
  orphans: OrphanFinding[]
} | { error: string }> {
  let user: Awaited<ReturnType<typeof getUserByIdStrict>>
  try {
    user = await getUserByIdStrict(userId)
  } catch (error: any) {
    return {
      error: `Local user lookup failed: ${error?.message || String(error)}`,
    }
  }
  if (!user) return { error: 'User not found' }
  if (!user.volumetricaUserId) {
    return {
      user: { id: user.id, email: user.email, name: user.name, volumetricaUserId: undefined },
      orphans: [],
    }
  }

  const volResult = await volGetAccountsByUserId(user.volumetricaUserId)
  if (!volResult.success || !volResult.data) {
    return { error: `Volumetrica list failed: ${volResult.message || 'unknown'}` }
  }
  const volAccounts: VolumetricaAccount[] = volResult.data

  let localAccounts: Account[]
  try {
    localAccounts = await getAccountsByUserIdStrict(user.id)
  } catch (error: any) {
    return {
      error:
        `Local account inventory failed: ${error?.message || String(error)}`,
    }
  }
  let globalVendorOwners: Account[]
  try {
    globalVendorOwners = await listAccountsByVolumetricaIdsStrict(
      volAccounts
        .map(account => account.accountId?.trim() || '')
        .filter(Boolean),
    )
  } catch (error: any) {
    return {
      error:
        `Global Volumetrica ownership lookup failed: ${error?.message || String(error)}`,
    }
  }
  const globalOwnersByVendorId = new Map<string, Account[]>()
  for (const account of globalVendorOwners) {
    const key = account.volumetricaAccountId?.trim()
    if (!key) continue
    const owners = globalOwnersByVendorId.get(key) ?? []
    owners.push(account)
    globalOwnersByVendorId.set(key, owners)
  }

  const lineageChildrenCache = new Map<string, Promise<Account[]>>()
  const loadLineageChildren = (evalAccountId: string): Promise<Account[]> => {
    const existing = lineageChildrenCache.get(evalAccountId)
    if (existing) return existing
    const pending = listAccountsByFundedEvalAccountIdStrict(evalAccountId)
    lineageChildrenCache.set(evalAccountId, pending)
    return pending
  }

  const orphans: OrphanFinding[] = []

  for (const vol of volAccounts) {
    const rawVolumetricaAccountId =
      typeof vol.accountId === 'string' ? vol.accountId : ''
    const identityViolation =
      volumetricaOrphanIdentityViolation(rawVolumetricaAccountId)
    if (identityViolation) {
      orphans.push({
        volumetricaAccountId: rawVolumetricaAccountId,
        classification: 'unknown',
        accountSize: 0,
        sizeKey: '',
        candidateCount: 0,
        confidence: 'unknown',
        quarantined: true,
        reasonCode: 'orphan_vendor_identity_conflict',
        reason:
          `Vendor identity quarantine: unsafe Volumetrica account ID (${identityViolation})`,
      })
      continue
    }
    const volumetricaAccountId = rawVolumetricaAccountId

    const existingOwners =
      globalOwnersByVendorId.get(volumetricaAccountId) ?? []
    if (existingOwners.length > 0) {
      const existing = existingOwners[0]
      const existingProvider = existing
        ? resolveOrphanLineageProvider(existing)
        : null
      const cleanOwnedVolumetricaRow =
        existingOwners.length === 1
        && existing.userId === user.id
        && existing.volumetricaAccountId?.trim() === volumetricaAccountId
        && existingProvider?.kind === 'resolved'
        && existingProvider.provider === 'volumetrica'
      if (cleanOwnedVolumetricaRow) continue

      orphans.push({
        volumetricaAccountId,
        classification: 'unknown',
        accountSize: Number(existing?.accountSize || 0),
        sizeKey: '',
        candidateCount: 0,
        confidence: 'unknown',
        quarantined: true,
        reasonCode: 'orphan_vendor_identity_conflict',
        reason:
          'Vendor identity quarantine: the Volumetrica account ID is occupied by a duplicate, foreign, corrupt, or wrong-owner local row',
      })
      continue
    }

    if (vol.enabled === false) continue

    const detail = await volGetAccount(volumetricaAccountId)
    if (!detail.success || !detail.data) {
      orphans.push({
        volumetricaAccountId,
        classification: 'unknown',
        accountSize: 0,
        sizeKey: '',
        candidateCount: 0,
        confidence: 'unknown',
        volCreatedAt: vol.createdAt || undefined,
        reason: `Vol detail fetch failed (${detail.message || 'unknown'}) — status unverifiable, no action taken`,
      })
      continue
    }
    const realStatus = Number(detail.data.status)
    const balance = detail.data.balance

    if (
      realStatus === VOL_STATUS.DISABLED ||
      realStatus === VOL_STATUS.EXPIRED ||
      realStatus === VOL_STATUS.CHALLENGE_FAILED
    ) {
      continue
    }

    if (realStatus === VOL_STATUS.INITIALIZED || realStatus === VOL_STATUS.ON_HOLD) {
      const cls = classifyTradingRule(vol)
      orphans.push({
        volumetricaAccountId,
        classification: cls.type,
        accountSize: cls.type !== 'unknown' ? cls.accountSize : 0,
        sizeKey: cls.type !== 'unknown' ? cls.sizeKey : '',
        candidateCount: 0,
        confidence: 'low',
        realStatus,
        volCreatedAt: vol.createdAt || undefined,
        balance,
        reason: `Vol status=${realStatus} (${realStatus === VOL_STATUS.INITIALIZED ? 'initialized — not yet enabled' : 'on hold'}). Admin must enable in Volumetrica before this orphan can be linked locally.`,
      })
      continue
    }

    const cls = classifyTradingRule(vol)

    if (cls.type === 'unknown') {
      orphans.push({
        volumetricaAccountId,
        classification: 'unknown',
        accountSize: 0,
        sizeKey: '',
        candidateCount: 0,
        confidence: 'unknown',
        realStatus,
        volCreatedAt: vol.createdAt || undefined,
        balance,
        reason: `Trading rule ${vol.tradingRuleId} (orgRef ${vol.tradingRuleOrganizationReferenceId ?? '-'}) does not match any known eval/funded rule`,
      })
      continue
    }

    if (cls.type === 'eval') {

      orphans.push({
        volumetricaAccountId,
        classification: 'eval',
        accountSize: cls.accountSize,
        sizeKey: cls.sizeKey,
        candidateCount: 0,
        confidence: 'low',
        realStatus,
        volCreatedAt: vol.createdAt || undefined,
        balance,
        reason: 'Eval-type orphan — admin must decide whether to create local row',
      })
      continue
    }

    let selection: ProviderSafeParentSelection
    try {
      selection = await selectProviderSafeParentEval(
        localAccounts,
        cls.accountSize,
        loadLineageChildren,
      )
    } catch (error: any) {
      return {
        error:
          `Global funded-lineage lookup failed: ${error?.message || String(error)}`,
      }
    }
    const candidates = selection.candidates
    let confidence: Confidence
    if (selection.quarantined) confidence = 'unknown'
    else if (selection.parentEval) confidence = 'high'
    else confidence = 'low'

    orphans.push({
      volumetricaAccountId,
      classification: 'funded',
      accountSize: cls.accountSize,
      sizeKey: cls.sizeKey,
      parentEvalId: selection.parentEval?.id,
      parentEvalStatus: selection.parentEval?.status,
      parentEvalCreatedAt: selection.parentEval?.createdAt,
      candidateCount: candidates.length,
      confidence,
      realStatus,
      volCreatedAt: vol.createdAt || undefined,
      balance,
      quarantined: selection.quarantined || undefined,
      reasonCode: selection.reasonCode,
      reason:
        selection.reason
        ?? (confidence === 'low'
          ? 'No unused parent eval (passed/upgraded, matching size, with no funded lineage)'
          : undefined),
    })
  }

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      volumetricaUserId: user.volumetricaUserId,
    },
    orphans,
  }
}

export async function reconcileUserOrphans(
  userId: string,
  opts: ReconcileOpts = {},
): Promise<ReconcileResult | { error: string }> {
  const dryRun = opts.dryRun ?? true

  const scan = await scanUserForOrphans(userId)
  if ('error' in scan) return { error: scan.error }

  const result: ReconcileResult = {
    userId: scan.user.id,
    email: scan.user.email,
    orphans: scan.orphans,
    applied: [],
    skipped: [],
    disabled: [],
    errors: [],
  }

  for (const orphan of scan.orphans) {

    const eligibleConfidence = orphan.confidence === 'high'

    const shouldApply =
      orphan.classification === 'funded' &&
      orphan.parentEvalId &&
      orphan.quarantined !== true &&
      eligibleConfidence

    if (!shouldApply) {
      result.skipped.push(orphan)

      if (!dryRun) {

        const ageMs = orphan.volCreatedAt ? Date.now() - new Date(orphan.volCreatedAt).getTime() : NaN
        const staleDisableCandidate =
          orphan.classification === 'funded' &&
          orphan.quarantined !== true &&
          orphan.candidateCount === 0 &&
          orphan.realStatus === VOL_STATUS.ACTIVE &&
          Number.isFinite(ageMs) && ageMs > 24 * 60 * 60 * 1000

        let disabledNow = false
        if (staleDisableCandidate) {
          try {

            const currentOwners =
              await listAccountsByVolumetricaIdsStrict([
                orphan.volumetricaAccountId,
              ])
            if (currentOwners.length !== 0) {
              throw new Error(
                'local vendor ownership appeared after orphan scan',
              )
            }

            const currentLocalAccounts =
              await getAccountsByUserIdStrict(scan.user.id)
            const currentSelection = await selectProviderSafeParentEval(
              currentLocalAccounts,
              orphan.accountSize,
              listAccountsByFundedEvalAccountIdStrict,
            )
            if (
              currentSelection.quarantined
              || currentSelection.parentEval
              || currentSelection.candidates.length !== 0
            ) {
              throw new Error(
                'an adoptable or quarantined lineage appeared after orphan scan',
              )
            }

            const currentVendor =
              await revalidateVolumetricaOrphanVendor(
                scan.user.volumetricaUserId!,
                orphan,
              )
            if (currentVendor.kind === 'invalid') {
              throw new Error(currentVendor.reason)
            }
            const currentAgeMs =
              Date.now()
              - new Date(currentVendor.listAccount.createdAt).getTime()
            if (
              !Number.isFinite(currentAgeMs)
              || currentAgeMs <= 24 * 60 * 60 * 1000
            ) {
              throw new Error(
                'vendor account is no longer proven stale',
              )
            }

            const dis = await volDisableAccount(orphan.volumetricaAccountId, 'Unlinked duplicate account - reconcile cleanup')
            if (dis.success) {
              disabledNow = true
              result.disabled.push({ volumetricaAccountId: orphan.volumetricaAccountId, reason: orphan.reason || 'unadoptable orphan' })
            } else {
              result.errors.push({ volumetricaAccountId: orphan.volumetricaAccountId, error: `phantom disable failed: ${dis.message || 'unknown'}` })
            }
          } catch (err: any) {
            result.errors.push({
              volumetricaAccountId: orphan.volumetricaAccountId,
              error:
                `phantom disable revalidation failed: ${err?.message || err}`,
            })
          }
        }

        await logWebhook({
          source: 'orphan-reconcile',
          entityId: orphan.volumetricaAccountId,
          entityType: 'account',
          errorMessage: `Orphan ${disabledNow ? 'DISABLED (stale enabled phantom)' : 'skipped'}: ${orphan.reason || 'no auto-apply path'}`,
          payload: { ...orphan, action: disabledNow ? 'disabled' : 'skipped', userId: scan.user.id, email: scan.user.email },
        }).catch(() => {})
      }
      continue
    }

    if (dryRun) {

      continue
    }

    try {

      let localAccounts: Account[]
      try {
        localAccounts = await getAccountsByUserIdStrict(scan.user.id)
      } catch (error: any) {
        throw new Error(
          `orphan_parent_identity_changed: local account inventory failed during apply: ${error?.message || String(error)}`,
        )
      }
      const revalidated = await selectProviderSafeParentEval(
        localAccounts,
        orphan.accountSize,
        listAccountsByFundedEvalAccountIdStrict,
      )
      const parentEval = revalidated.parentEval
      if (
        revalidated.quarantined
        || !parentEval
        || parentEval.id !== orphan.parentEvalId
      ) {
        throw new Error(
          'orphan_parent_identity_changed: provider or lineage changed between scan and apply',
        )
      }

      const currentVendor = await revalidateVolumetricaOrphanVendor(
        scan.user.volumetricaUserId!,
        orphan,
      )
      if (currentVendor.kind === 'invalid') {
        throw new Error(
          `orphan_vendor_identity_changed: ${currentVendor.reason}`,
        )
      }

      const repair = await repairVolumetricaOrphanAccountAtomic({
        userId: scan.user.id,
        parentEvalId: parentEval.id,
        orphanVolumetricaAccountId: orphan.volumetricaAccountId,
        accountSize: orphan.accountSize,
        expectedParentStatus: parentEval.status,
        expectedParentProvider: parentEval.provider ?? null,
        expectedParentVolumetricaAccountId:
          parentEval.volumetricaAccountId ?? null,
        expectedParentExternalAccountId:
          parentEval.externalAccountId ?? null,
        expectedParentExternalUserId:
          parentEval.externalUserId ?? null,
      })
      if (repair.kind === 'conflict') {
        throw new Error(repair.reason)
      }
      const fundedAccount = repair.account

      await logWebhook({
        source: 'orphan-reconcile',
        entityId: fundedAccount.id,
        entityType: 'account',
        statusBefore: parentEval.status,
        statusAfter: 'upgraded',
        payload: {
          repairedFrom: 'reconcile',
          orphanedVolumetricaAccountId: orphan.volumetricaAccountId,
          parentEvalId: parentEval.id,
          confidence: orphan.confidence,
          atomicResult: repair.kind,
          dryRun: false,
        },
      }).catch(() => {})

      if (repair.kind === 'applied') {
        await sendFundedAccountActivatedEmail(
          scan.user.email,
          scan.user.name,
          fundedAccount.id,
          orphan.accountSize,
          ACCOUNT_CONFIGS[orphan.sizeKey as keyof typeof ACCOUNT_CONFIGS]?.maxDrawdown ?? 0,
          {
            provider: 'volumetrica',
            accountStyle: parentEval.accountStyle,
            billingStyle:
              fundedAccount.billingStyle ?? parentEval.billingStyle,
            accountCreatedAt:
              fundedAccount.splitBasisAt ?? fundedAccount.createdAt,
            fundedCreatedAt: fundedAccount.createdAt,
            generation: classifyAccountGeneration(fundedAccount),
          },
        ).catch(err =>
          console.error("[OrphanReconcile] funded email failed [lib/orphan-reconcile.ts:835]"),
        )
      }

      result.applied.push({
        volumetricaAccountId: orphan.volumetricaAccountId,
        localAccountId: fundedAccount.id,
        parentEvalId: parentEval.id,
      })
    } catch (err: any) {
      result.errors.push({
        volumetricaAccountId: orphan.volumetricaAccountId,
        error: err?.message || String(err),
      })
    }
  }

  return result
}
