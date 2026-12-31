import { sql } from '@vercel/postgres'
import { randomUUID } from 'crypto'
import {
  getUserById,
  getAccountById,
  getAccountByIdStrict,
  getAccountsByUserId,
  getAccountsByUserIdStrict,
  listAccountsByFundedEvalAccountIdStrict,
  listActiveRithmicGrantBatchesForUser,
  listRithmicGrantBatchesForEval,
  updateAccount,
  createAccount,
  logWebhook,
  acquireProvisioningLock,
  releaseProvisioningLock,
  acquireUserProvisioningLock,
  releaseUserProvisioningLock,
  getActivationInvoiceByEvalAccount,
  updateActivationInvoice,
  setAccountFailedWithResetWindow,
  getLatestAccountAgreement,
  activateParkedWealthchartsFundedExact,
  commitWealthchartsFundedHandoffBeforeEmailExact,
  markWealthchartsFundedWelcomeDeliveredExact,
  upgradeRetiredWealthchartsEvaluationExact,
  disableWealthchartsFundedAfterHandoffConflictExact,
  claimWealthchartsFundedHandoffExact,
  ownsWealthchartsFundedHandoffClaimExact,
  releaseWealthchartsFundedHandoffClaimExact,
  wealthchartsSeatConfirmedEnabledExact,
  markWealthchartsSeatConfirmedEnabledExact,
} from '@/lib/db'
import { isUniqueViolation } from '@/lib/db-errors'
import type { Account } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendEvaluationPassedEmail, sendFundedAccountActivatedEmail, sendEvaluationFailedEmail } from '@/lib/email'
import {
  classifyAccountGeneration,
  getAccountRules,
  isActivationBilling,
  isLiveFundedAccount,
  resolveCreatedAccountStatus,
} from '@/lib/accountRules'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import {
  getTradeseaReleaseDecision,
  type TradeseaReleaseCapability,
} from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { getCaseVendorAuthoritySnapshot } from '@/lib/case-vendor-hold-ledger'
import {
  isExactMaterializedTradeseaFundedAccount,
  isExactTradeseaFundedAccount,
  isExactTradeseaFundedGrantPayload,
} from '@/lib/tradesea-grant-identity'
import { retireWealthchartsEvaluation } from '@/lib/wealthcharts-eval-retirement'
import {
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld,
  withWealthchartsUserSeatMutationLease,
} from '@/lib/wealthcharts-account-mutation-lease'

export interface ActivationResult {
  success: boolean
  fundedAccountId?: string
  fundedVolumetricaId?: string
  warning?: string
  error?: string

  retryable?: boolean

  silentGuard?: boolean
}

export interface EvaluationPassedOptions {

  tradeseaTransitionCapability?: Extract<
    TradeseaReleaseCapability,
    'eval_auto_transition' | 'admin_expansive_write'
  >
  tradeseaFundedGrantCapability?: Extract<
    TradeseaReleaseCapability,
    'funded_auto_grant' | 'admin_expansive_write'
  >
}

export async function handleEvaluationPassed(
  localAccountId: string,
  options: EvaluationPassedOptions = {},
): Promise<ActivationResult> {
  const lockAcquired = await acquireProvisioningLock(localAccountId)
  if (!lockAcquired) {
    console.log(`[AutoActivate] Account ${localAccountId} already being processed, skipping`)
    return { success: true, warning: 'Already being processed' }
  }

  let userLockKey = ''

  let accountLockHeld = true

  try {
    console.log(`[AutoActivate] ▶ Starting for account ${localAccountId}`)

    const evalAccount = await getAccountById(localAccountId)
    if (!evalAccount) {
      return { success: false, error: 'Account not found' }
    }

    if (evalAccount.accountType !== 'evaluation') {
      console.log(`[AutoActivate] Account ${localAccountId} is not an evaluation (type: ${evalAccount.accountType}), skipping`)
      return { success: true }
    }

    const providerResolution = resolveStoredAccountProvider(evalAccount)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[AutoActivate] provider attribution invalid for ${localAccountId}: ${providerResolution.reason}`,
      )
      return {
        success: false,
        error: `Account provider attribution invalid (${providerResolution.reason})`,
      }
    }
    const evalProvider = providerResolution.provider

    let ownerCaseAuthority
    try {
      ownerCaseAuthority = await getCaseVendorAuthoritySnapshot(
        evalAccount.userId,
      )
    } catch (gateError: any) {
      console.error(
        `[AutoActivate] eval pass PARKED — case authority unavailable for user ${evalAccount.userId}:`,
        gateError?.message,
      )
      return {
        success: false,
        error:
          'Eval pass parked — case-freeze authority is unavailable; no funded account was created',
      }
    }
    if (!ownerCaseAuthority) {
      return {
        success: false,
        error:
          'Eval pass parked — account owner authority was not found; no funded account was created',
      }
    }
    if (ownerCaseAuthority.caseFrozenAt) {
      console.warn(`[AutoActivate] eval pass PARKED — user ${evalAccount.userId} is case-frozen (eval ${localAccountId})`)

      try {
        const { rows } = await sql.query(
          `SELECT 1 FROM webhook_logs
            WHERE source = 'auto-activate'
              AND entity_id = $1
              AND payload->>'parkedCaseFreeze' = 'true'
              AND created_at >= $2::timestamptz
            LIMIT 1`,
          [localAccountId, ownerCaseAuthority.caseFrozenAt],
        )
        if (rows.length === 0) {
          await logWebhook({
            source: 'auto-activate',
            entityId: localAccountId,
            entityType: 'account',
            errorMessage: 'eval pass parked — user case-frozen',
            payload: { parkedCaseFreeze: true, userId: evalAccount.userId },
          })
        }
      } catch (parkErr: any) {
        console.warn('[AutoActivate] park-note write failed (non-fatal):', parkErr?.message)
      }
      return { success: true, warning: 'Eval pass parked — user is case-frozen; will process after unfreeze' }
    }

    if (evalProvider === 'tradesea') {

      accountLockHeld = false
      await releaseProvisioningLock(localAccountId)
      const tradeseaResult = await handleTradeseaEvaluationPassed(evalAccount.id, options)
      return tradeseaResult
    }

    if (evalProvider === 'wealthcharts') {
      accountLockHeld = false
      await releaseProvisioningLock(localAccountId)
      return await handleWealthchartsEvaluationPassed(evalAccount.id)
    }

    try {
      const existingInvoice = await getActivationInvoiceByEvalAccount(localAccountId)
      if (existingInvoice?.status === 'paid') {

        const userAccounts = await getAccountsByUserId(evalAccount.userId).catch(() => [])
        const liveFunded = userAccounts.find(a =>
          a.fundedEvalAccountId === localAccountId
          && a.accountType === 'funded'
          && isLiveFundedAccount(a),
        )
        if (liveFunded) {
          console.log("[AutoActivate] Eval [lib/auto-activate.ts:202]")
          return { success: true, warning: 'Activation already paid and funded created' }
        }
        console.error(`[AutoActivate] STUCK-PAID: eval ${localAccountId} has PAID activation invoice but NO live funded counterpart. Surfacing for admin reconciliation.`)
        await logWebhook({
          source: 'auto-activate',
          entityId: localAccountId,
          entityType: 'account',
          errorMessage: 'STUCK-PAID: activation invoice paid but no live funded counterpart — activation_funded task likely failed mid-flight, run repair or re-enqueue.',
        }).catch(() => {})
        return { success: false, error: 'Activation paid but funded creation incomplete — admin reconciliation required' }
      }

      if (existingInvoice) {
        console.log("[AutoActivate] Eval [lib/auto-activate.ts:216]")
        return { success: true, warning: `Activation invoice exists (status=${existingInvoice.status}); email not re-sent` }
      }
    } catch (invErr: any) {

      console.warn(`[AutoActivate] Invoice lookup failed for ${localAccountId}:`, invErr?.message)
    }

    userLockKey = evalAccount.userId
    const userLockAcquired = await acquireUserProvisioningLock(userLockKey)
    if (!userLockAcquired) {
      console.log(`[AutoActivate] User ${userLockKey} has another pass in flight — yielding to it`)
      userLockKey = ''
      return { success: true, warning: 'Another pass is being processed for this user — will retry' }
    }

    const userAccounts = await getAccountsByUserId(evalAccount.userId)

    const existingFunded = userAccounts.find(a =>
      a.fundedEvalAccountId === localAccountId
      && a.accountType === 'funded'
      && isLiveFundedAccount(a),
    )
    if (existingFunded) {
      if (evalAccount.status !== 'upgraded') {
        await updateAccount(localAccountId, { status: 'upgraded' })
      }
      console.log(`[AutoActivate] Funded account ${existingFunded.id} already exists for eval ${localAccountId}`)
      return { success: true, fundedAccountId: existingFunded.id }
    }

    const anyFundedForEval = userAccounts.find(a =>
      a.fundedEvalAccountId === localAccountId
      && a.accountType === 'funded',
    )
    if (anyFundedForEval) {
      console.error(`[AutoActivate] AUTOGRANT GUARD: eval ${localAccountId} already has a funded row (id=${anyFundedForEval.id}, status=${anyFundedForEval.status}). NOT creating another. Admin reconciliation required.`)

      const alreadyRecorded = evalAccount.status === 'upgraded'
      if (!alreadyRecorded) {
        await logWebhook({
          source: 'auto-activate',
          entityId: localAccountId,
          entityType: 'account',
          statusBefore: evalAccount.status,
          statusAfter: 'upgraded',
          errorMessage: `AUTOGRANT BLOCKED: eval has existing funded ${anyFundedForEval.id} (status=${anyFundedForEval.status}). Refusing to mint a second funded.`,
          payload: { existingFundedId: anyFundedForEval.id, existingFundedStatus: anyFundedForEval.status },
        }).catch(() => {})
        await updateAccount(localAccountId, { status: 'upgraded' }).catch(err =>
          console.error(`[AutoActivate] AUTOGRANT GUARD: failed to flip ${localAccountId} to 'upgraded' — re-mint loop will continue. Error: ${err?.message}`)
        )
      }

      return { success: false, silentGuard: alreadyRecorded, error: `Eval already has a funded account (${anyFundedForEval.status}). Admin reconciliation required to avoid re-mint loop.` }
    }

    if (evalAccount.status === 'upgraded') {
      console.error(`[AutoActivate] ORPHAN DETECTED: eval ${localAccountId} status=upgraded but no funded row exists`)
      await logWebhook({
        source: 'auto-activate',
        entityId: localAccountId,
        entityType: 'account',
        statusBefore: 'upgraded',
        statusAfter: 'upgraded',
        errorMessage: 'ORPHAN: eval marked upgraded with no linked funded row. Manual reconciliation required.',
      }).catch(() => {})
      return { success: false, error: 'Orphan funded account state — admin reconciliation required' }
    }

    const owner = await getUserById(evalAccount.userId)
    if (!owner) {
      return { success: false, error: 'Account owner not found' }
    }

    if (!owner.volumetricaUserId) {

      await updateAccount(evalAccount.id, { status: 'passed' })
      return { success: false, error: 'User has no Volumetrica account - marked as passed for manual processing' }
    }

    const evalWasAlreadyPassed = evalAccount.status === 'passed'

    await updateAccount(evalAccount.id, { status: 'passed' })
    console.log(`[AutoActivate] ✓ Eval ${localAccountId} marked as passed`)

    if (!evalWasAlreadyPassed) {
      await sendEvaluationPassedEmail(owner.email, owner.name, evalAccount.volumetricaAccountId, undefined, evalAccount.splitBasisAt ?? evalAccount.createdAt, evalAccount.accountSize, classifyAccountGeneration(evalAccount), evalAccount.accountStyle as 'track' | 'street' | null | undefined)
        .catch(err => console.error("[AutoActivate] Passed email failed [lib/auto-activate.ts:304]"))
    } else {
      console.log("[AutoActivate] Eval [lib/auto-activate.ts:306]"
      )
    }

    console.log(`[AutoActivate] Disabling eval ${evalAccount.volumetricaAccountId} in Volumetrica`)
    const disableResult = await volumetrica.disableAccount(
      evalAccount.volumetricaAccountId,
      'Evaluation passed - upgraded to funded account'
    )
    if (!disableResult.success) {
      console.warn(`[AutoActivate] Eval disable returned non-success (may already be disabled):`, disableResult.message)

    }

    if (isActivationBilling(evalAccount.billingStyle)) {
      console.log(`[AutoActivate] Activation billing style detected (${evalAccount.billingStyle}) - creating activation invoice`)

      const { generateActivationToken } = await import('@/lib/activation')
      const { createActivationInvoice } = await import('@/lib/db')
      const { ACTIVATION_FEE } = await import('@/lib/whop')

      const activationToken = generateActivationToken(evalAccount.id, owner.id)

      const invoice = await createActivationInvoice({
        userId: owner.id,
        evalAccountId: evalAccount.id,
        token: activationToken,
        amount: ACTIVATION_FEE,
      })

      if (!invoice) {
        console.error(`[AutoActivate] Failed to create activation invoice`)
        return { success: false, error: 'Failed to create activation invoice' }
      }

      await updateAccount(evalAccount.id, { status: 'awaiting_activation' })

      const sizeKey = volumetrica.numericToSizeKey(evalAccount.accountSize)
      const config = volumetrica.getAccountConfig(sizeKey, volumetrica.normalizeAccountStyle(evalAccount.accountStyle))

      const { sendActivationFeeEmail } = await import('@/lib/email')
      await sendActivationFeeEmail(
        owner.email,
        owner.name,
        evalAccount.id,
        config.size,
        config.maxDrawdown,
        undefined,
        undefined,
        classifyAccountGeneration(evalAccount),
        evalAccount.splitBasisAt ?? evalAccount.createdAt,
        evalAccount.accountStyle,
      ).catch(err => console.error("[AutoActivate] Activation email failed [lib/auto-activate.ts:359]"))

      console.log(`[AutoActivate] ✅ Activation invoice created. Email sent with payment link.`)

      return {
        success: true,
        warning: 'Awaiting activation fee payment',
      }
    }

    const evalAccountStyle = volumetrica.normalizeAccountStyle(evalAccount.accountStyle)
    const sizeKey = volumetrica.numericToSizeKey(evalAccount.accountSize)
    const config = volumetrica.getAccountConfig(sizeKey, evalAccountStyle)

    let fundedVolId = ''
    let reusedExistingVolFunded = false

    const volListResult = await volumetrica.getAccountsByUserId(owner.volumetricaUserId)
    if (!volListResult.success || !volListResult.data) {

      console.error(`[AutoActivate] Vol getAccountsByUserId failed (${volListResult.message}) — DEFERRING funded creation (fail closed, no blind mint).`)
      await logWebhook({
        source: 'auto-activate',
        entityId: localAccountId,
        entityType: 'account',
        statusBefore: 'passed',
        statusAfter: 'passed',
        errorMessage: `Funded creation deferred: Vol account list unavailable (${volListResult.message || 'unknown'}). Retried on next pass tick.`,
        payload: { failClosed: true, evalId: localAccountId },
      }).catch(() => {})
      return { success: false, error: 'Volumetrica account list unavailable — deferred to avoid duplicate mint' }
    }

    {

      const linkedVolIds = new Set(userAccounts.map(a => a.volumetricaAccountId).filter(Boolean))

      const candidates = volListResult.data.filter(v =>
        v.accountId &&
        volumetrica.accountMatchesRuleId(v, config.fundedRuleId) &&
        !linkedVolIds.has(v.accountId),
      )
      for (const candidate of candidates) {

        const detail = await volumetrica.getAccount(candidate.accountId)
        if (!detail.success || !detail.data) {
          console.warn(`[AutoActivate] Orphan candidate ${candidate.accountId} detail fetch failed — skipping candidate`)
          continue
        }
        const realStatus = Number(detail.data.status)
        if (realStatus !== volumetrica.AccountStatus.INITIALIZED && realStatus !== volumetrica.AccountStatus.ENABLED) {
          console.log(`[AutoActivate] Orphan candidate ${candidate.accountId} has dead status ${realStatus} — not reusing`)
          continue
        }
        fundedVolId = candidate.accountId
        reusedExistingVolFunded = true
        console.log(`[AutoActivate] ✓ Reusing existing unlinked Vol funded ${fundedVolId} (status=${realStatus}, avoiding double-create)`)
        await logWebhook({
          source: 'auto-activate',
          entityId: localAccountId,
          entityType: 'account',
          payload: { reusedExistingVolFunded: true, fundedVolId, realStatus, evalId: localAccountId },
        }).catch(() => {})
        break
      }
    }

    if (!reusedExistingVolFunded) {
      console.log(`[AutoActivate] Creating funded account: user=${owner.volumetricaUserId}, rule=${config.fundedRuleId}, size=${sizeKey}`)
      const createResult = await volumetrica.createTradingAccount({
        userId: owner.volumetricaUserId,
        description: `Funded Account - $${config.size / 1000}K`,
        accountRuleId: config.fundedRuleId,
      })

      if (!createResult.success || !createResult.data?.accountId) {
        const errMsg = createResult.message || 'Unknown Volumetrica error'
        console.error(`[AutoActivate] ✗ Failed to create funded account:`, errMsg)

        await logWebhook({
          source: 'auto-activate',
          entityId: localAccountId,
          entityType: 'account',
          statusBefore: 'passed',
          statusAfter: 'passed',
          errorMessage: `Funded creation failed: ${errMsg}`,
          payload: { userId: owner.id, sizeKey, createResult },
        })

        return { success: false, error: `Failed to create funded account: ${errMsg}` }
      }

      fundedVolId = createResult.data.accountId
      console.log(`[AutoActivate] ✓ Funded account created: ${fundedVolId}`)
    }

    console.log(`[AutoActivate] Enabling funded account ${fundedVolId}`)
    const enableResult = await volumetrica.enableAccount(fundedVolId)
    if (!enableResult.success) {
      console.warn(`[AutoActivate] Enable returned non-success:`, enableResult.message)

    }

    if (owner.volumetricaUserId) {
      await volumetrica.reactivateUserSubscription(owner.volumetricaUserId)
        .catch(err => console.error('[AutoActivate] Subscription activation error:', err))
    }

    const refreshed = await getAccountsByUserId(owner.id).catch(() => null)
    const raceWinner = refreshed?.find(a =>
      a.fundedEvalAccountId === evalAccount.id
      && a.accountType === 'funded'
      && isLiveFundedAccount(a),
    )
    if (raceWinner) {
      console.warn(`[AutoActivate] RACE detected: funded ${raceWinner.id} already exists for eval ${localAccountId}; disposing orphan Vol ${fundedVolId}`)
      if (!reusedExistingVolFunded) {
        await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${localAccountId}`)
          .catch(err => console.error('[AutoActivate] Failed to disable race orphan:', err))
      }
      await logWebhook({
        source: 'auto-activate',
        entityId: localAccountId,
        entityType: 'account',
        payload: { race: true, orphanVolId: fundedVolId, existingFundedId: raceWinner.id, reusedExistingVolFunded },
      }).catch(() => {})
      if (evalAccount.status !== 'upgraded') {
        await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
      }
      return { success: true, fundedAccountId: raceWinner.id, warning: 'Race detected; reused existing funded row' }
    }

    const evalAlreadySigned = !!(await getLatestAccountAgreement(evalAccount.id))
    console.log(`[AutoActivate] funded-from-eval agreement gate: evalAlreadySigned=${evalAlreadySigned} (eval=${evalAccount.id}) → funded requiresAgreement=${!evalAlreadySigned}`)
    let fundedAccount: any = null
    try {
      fundedAccount = await createAccount({
        userId: owner.id,
        volumetricaAccountId: fundedVolId,
        accountType: 'funded',
        accountSize: config.size,
        status: 'active',
        billingStyle: evalAccount.billingStyle || 'standard',

        accountStyle: evalAccountStyle,
        fundedEvalAccountId: evalAccount.id,

        requiresAgreement: !evalAlreadySigned,
      })

      console.log(`[AutoActivate] ✓ Local funded record: ${fundedAccount?.id}`)

      await updateAccount(evalAccount.id, { status: 'upgraded' })

      if (fundedAccount?.id) {
        try {
          const inv = await getActivationInvoiceByEvalAccount(evalAccount.id)
          if (inv && !inv.funded_account_id) {
            await updateActivationInvoice(inv.id, { fundedAccountId: fundedAccount.id })
          }
        } catch (linkErr: any) {
          console.warn('[AutoActivate] invoice→funded backlink failed (non-fatal):', linkErr?.message)
        }
      }
    } catch (dbError: any) {

      if (isUniqueViolation(dbError)) {
        console.warn(`[AutoActivate] RACE (DB unique): funded row for eval ${localAccountId} already exists; disposing orphan Vol ${fundedVolId}`)
        if (!reusedExistingVolFunded) {
          await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${localAccountId} (DB unique)`)
            .catch(err => console.error('[AutoActivate] Failed to disable race orphan:', err))
        }
        const rerefreshed = await getAccountsByUserId(owner.id).catch(() => [])
        const existing = rerefreshed.find(a =>
          a.fundedEvalAccountId === evalAccount.id
          && a.accountType === 'funded',
        )
        await logWebhook({
          source: 'auto-activate',
          entityId: localAccountId,
          entityType: 'account',
          payload: { race: true, viaUniqueIndex: true, orphanVolId: fundedVolId, existingFundedId: existing?.id },
        }).catch(() => {})
        if (existing) {
          if (evalAccount.status !== 'upgraded') {
            await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
          }
          return { success: true, fundedAccountId: existing.id, warning: 'Race detected via DB unique; reused existing funded row' }
        }
      }

      console.error(`[AutoActivate] ✗ DB write failed after Volumetrica account created!`, dbError)
      console.error(`[AutoActivate] ORPHANED ACCOUNT: volId=${fundedVolId}, userId=${owner.id}, size=${config.size}`)
      await logWebhook({
        source: 'auto-activate',
        entityId: localAccountId,
        entityType: 'account',
        statusBefore: 'passed',
        statusAfter: 'passed',
        errorMessage: `ORPHANED: Volumetrica account ${fundedVolId} created but local DB write failed: ${dbError.message}`,
        payload: { userId: owner.id, fundedVolId, sizeKey, dbError: dbError.message },
      }).catch(() => {})
      return { success: false, error: `DB write failed after Volumetrica account creation. Orphaned account: ${fundedVolId}` }
    }

    const certAccountId = fundedAccount?.id || fundedVolId
    await sendFundedAccountActivatedEmail(
      owner.email,
      owner.name,
      certAccountId,
      config.size,
      config.maxDrawdown,
      {
        accountStyle: evalAccountStyle,
        billingStyle: (fundedAccount ?? evalAccount).billingStyle,
        accountCreatedAt: (fundedAccount ?? evalAccount).splitBasisAt ?? (fundedAccount ?? evalAccount).createdAt,
        fundedCreatedAt: (fundedAccount ?? evalAccount).createdAt,
        generation: classifyAccountGeneration(fundedAccount ?? evalAccount),
      },
    ).catch(err => console.error("[AutoActivate] Funded email failed [lib/auto-activate.ts:578]"))

    if (isDiscordConfigured()) {
      syncDiscordRoleForUser(owner.id).catch(err =>
        console.error('[AutoActivate] Discord role sync failed (non-blocking):', err?.message))
    }

    await logWebhook({
      source: 'auto-activate',
      entityId: localAccountId,
      entityType: 'account',
      statusBefore: 'passed',
      statusAfter: 'upgraded',
      payload: {
        userId: owner.id,
        evalVolId: evalAccount.volumetricaAccountId,
        fundedVolId,
        fundedLocalId: fundedAccount?.id,
        sizeKey,
      },
    })

    console.log(`[AutoActivate] ✅ Complete: ${localAccountId} → funded ${fundedVolId}`)

    return {
      success: true,
      fundedAccountId: fundedAccount?.id,
      fundedVolumetricaId: fundedVolId,
    }

  } catch (error: any) {
    console.error(`[AutoActivate] ✗ Error for ${localAccountId}:`, error)

    await logWebhook({
      source: 'auto-activate',
      entityId: localAccountId,
      entityType: 'account',
      errorMessage: error?.message || String(error),
      processed: false,
    }).catch(() => {})

    return { success: false, error: error?.message || String(error) }
  } finally {
    if (userLockKey) {
      await releaseUserProvisioningLock(userLockKey)
    }
    if (accountLockHeld) {
      await releaseProvisioningLock(localAccountId)
    }
  }
}

export async function handleEvaluationFailed(
  localAccountId: string,
  reason?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const account = await getAccountById(localAccountId)
    if (!account) return { success: false, error: 'Account not found' }

    const refreshed = await setAccountFailedWithResetWindow(account.id)
      ?? (await updateAccount(account.id, { status: 'failed' }), account)

    const owner = await getUserById(account.userId)
    if (owner) {
      await sendEvaluationFailedEmail(
        owner.email,
        owner.name,
        account.volumetricaAccountId,
        reason || 'Trading rule breach detected',
        {
          accountLocalId: account.id,
          accountSize: account.accountSize,
          billingStyle: account.billingStyle ?? 'standard',
          resetEligibleUntil: (refreshed as Account | null)?.resetEligibleUntil ?? null,
          accountStyle: account.accountStyle ?? null,
          accountType: account.accountType ?? null,

          splitBasisAt: account.splitBasisAt ?? null,
          createdAt: account.createdAt ?? null,
        },
      ).catch(err => console.error("[AutoActivate] Failed email error [lib/auto-activate.ts:659]"))

      if (owner.volumetricaUserId) {
        const accounts = await getAccountsByUserId(owner.id).catch(() => [])
        const liveStates = new Set(['active', 'passed', 'awaiting_activation', 'pending_activation', 'upgraded', 'provisioning'])
        const stillLive = accounts.some(a => a.id !== account.id && liveStates.has(a.status))
        if (stillLive) {
          console.log(`[AutoActivate] Re-activating dxFeed for user ${owner.id} after eval fail (other live accounts present)`)
          await volumetrica.reactivateUserSubscription(owner.volumetricaUserId)
            .catch(err => console.error('[AutoActivate] Failed to re-activate subscription after eval failure:', err))
        } else {
          console.log(`[AutoActivate] Skipping dxFeed re-activate for user ${owner.id} — no live accounts remain after fail`)
        }
      }
    }

    console.log(`[AutoActivate] Account ${localAccountId} marked as failed: ${reason}`)
    return { success: true }
  } catch (error: any) {
    console.error(`[AutoActivate] handleEvaluationFailed error:`, error)
    return { success: false, error: error?.message || String(error) }
  }
}

export async function sendFundedBreachEmail(localAccountId: string, reason: string): Promise<void> {
  try {
    const account = await getAccountById(localAccountId)
    if (!account || account.accountType !== 'funded') return
    const owner = await getUserById(account.userId)
    if (!owner?.email) return
    await sendEvaluationFailedEmail(
      owner.email,
      owner.name,
      account.volumetricaAccountId,
      reason || 'Funded account rule breach',
      {
        accountLocalId: account.id,
        accountSize: account.accountSize,
        billingStyle: account.billingStyle ?? 'instant',
        resetEligibleUntil: account.resetEligibleUntil ?? null,
        accountStyle: account.accountStyle ?? null,
        accountType: 'funded',
        splitBasisAt: account.splitBasisAt ?? null,
        createdAt: account.createdAt ?? null,
      },
      account.provider,
    )
  } catch (err: any) {
    console.error("[AutoActivate] sendFundedBreachEmail error [lib/auto-activate.ts:707]")
  }
}

async function handleTradeseaEvaluationPassed(
  localAccountId: string,
  options: EvaluationPassedOptions,
): Promise<ActivationResult> {
  const transitionCapability =
    options.tradeseaTransitionCapability ?? 'eval_auto_transition'
  const transitionDecision = getTradeseaReleaseDecision(transitionCapability)
  if (!transitionDecision.allowed) {
    console.warn(
      `[AutoActivate/Tradesea] blocked ${transitionCapability} for ${localAccountId}: ${transitionDecision.reason}`,
    )
    return {
      success: false,
      error: `TradeSea lifecycle transition disabled (${transitionDecision.reason})`,
    }
  }

  const lockAcquired = await acquireProvisioningLock(localAccountId)
  if (!lockAcquired) {
    return { success: true, warning: 'Already being processed' }
  }
  try {
    const evalAccount = await getAccountById(localAccountId)
    if (!evalAccount) return { success: false, error: 'Account not found' }
    if (evalAccount.accountType !== 'evaluation') return { success: true }

    const owner = await getUserById(evalAccount.userId)
    if (!owner) return { success: false, error: 'Owner not found' }
    if (
      !owner.rithmicUserId?.trim()
      || !owner.rithmicPassword?.trim()
    ) {
      return {
        success: false,
        error:
          'TradeSea funded conversion requires complete existing Rithmic credentials; admin reconciliation required',
      }
    }
    if (
      !evalAccount.externalUserId?.trim()
      || evalAccount.externalUserId.trim()
        !== owner.rithmicUserId.trim()
    ) {
      return {
        success: false,
        error:
          'TradeSea eval and owner Rithmic identities do not match; admin reconciliation required',
      }
    }
    const billingStyle = (evalAccount.billingStyle || 'standard').toLowerCase()
    const isActivation = isActivationBilling(billingStyle)
    const newStatus = isActivation ? 'awaiting_activation' : 'passed'
    const fundedGrantCapability =
      options.tradeseaFundedGrantCapability ?? 'funded_auto_grant'
    const fundedAccountIdentity = {
      userId: owner.id,
      evalAccountId: evalAccount.id,
      accountSize: evalAccount.accountSize as
        25_000 | 50_000 | 100_000 | 150_000,
      billingStyle: billingStyle as
        'standard' | 'activation' | 'instant',
      accountStyle:
        evalAccount.accountStyle === 'street' ? 'street' as const : 'track' as const,
      externalUserId: owner.rithmicUserId,
    }
    const fundedGrantIdentity = {
      ...fundedAccountIdentity,
      releaseCapability: fundedGrantCapability,
    }

    const inspectExactFundedMaterialization =
      async (): Promise<ActivationResult | null> => {
        const linkedRows =
          await listAccountsByFundedEvalAccountIdStrict(evalAccount.id)
        if (linkedRows.length > 1) {
          return {
            success: false,
            error:
              'TradeSea eval has multiple linked account rows; admin reconciliation required',
          }
        }
        const linked = linkedRows[0]
        if (!linked) return null
        if (
          !isExactTradeseaFundedAccount(
            linked,
            fundedAccountIdentity,
          )
        ) {
          return {
            success: false,
            error:
              `Linked funded ${linked.id} does not match TradeSea conversion identity; admin reconciliation required`,
          }
        }
        if (
          isExactMaterializedTradeseaFundedAccount(
            linked,
            fundedAccountIdentity,
          )
        ) {
          if (evalAccount.status !== 'upgraded') {
            const repairedEval = await updateAccount(evalAccount.id, {
              status: 'upgraded',
            })
            if (!repairedEval) {
              console.error(
                `[AutoActivate/Tradesea] funded ${linked.id} exists, but eval ${localAccountId} could not be persisted as upgraded`,
              )
              return {
                success: false,
                error:
                  'Funded account exists but eval status repair could not be persisted',
              }
            }
          }
          return {
            success: true,
            warning: 'Funded already exists',
            fundedAccountId: linked.id,
          }
        }
        console.error(
          `[AutoActivate/Tradesea] eval ${localAccountId} already spent funded mint ${linked.id} (${linked.status}); refusing a replacement`,
        )
        return {
          success: false,
          error:
            `TradeSea eval already has terminal funded ${linked.id} (${linked.status}); admin reconciliation required`,
        }
      }

    const initialFundedResolution =
      await inspectExactFundedMaterialization()
    if (initialFundedResolution) return initialFundedResolution

    const classifyFundedGrantHistory = async (
      batches: Awaited<ReturnType<
        typeof listRithmicGrantBatchesForEval
      >>,
    ): Promise<ActivationResult | null> => {
      const mismatchedBatch = batches.find(batch =>
        !isExactTradeseaFundedGrantPayload(
          batch.payloadJson,
          fundedGrantIdentity,
        ),
      )
      if (mismatchedBatch) {
        return {
          success: false,
          error:
            `TradeSea grant ${mismatchedBatch.id} has mismatched eval lineage; admin reconciliation required`,
        }
      }

      const completedBatch = batches.find(
        batch => batch.status === 'completed',
      )
      if (completedBatch) {
        const refreshedFundedResolution =
          await inspectExactFundedMaterialization()
        if (refreshedFundedResolution) {
          return refreshedFundedResolution
        }
        return {
          success: false,
          error:
            `Completed TradeSea grant ${completedBatch.id} has no funded row; admin reconciliation required`,
        }
      }
      const reviewBatch = batches.find(
        batch => batch.status === 'needs_review',
      )
      if (reviewBatch) {
        return {
          success: false,
          error:
            `TradeSea funded grant ${reviewBatch.id} requires manual reconciliation`,
        }
      }
      const pendingBatch = batches.find(
        batch => batch.status === 'pending',
      )
      if (pendingBatch) {
        return {
          success: false,
          retryable: true,
          error:
            'TradeSea funded grant is pending transport reconciliation; this eval remains passed for retry',
        }
      }
      const inFlightBatch = batches.find(batch =>
        ['submitted', 'completing', 'unknown_outcome'].includes(
          batch.status,
        ),
      )
      if (inFlightBatch) {
        return {
          success: true,
          warning: 'Funded grant already in flight for this eval',
        }
      }
      return null
    }
    const priorGrantBatches = await listRithmicGrantBatchesForEval(
      owner.id,
      evalAccount.id,
    )
    const priorGrantResolution =
      await classifyFundedGrantHistory(priorGrantBatches)
    if (priorGrantResolution) return priorGrantResolution

    if (!isActivation) {
      const fundedGrantDecision = getTradeseaReleaseDecision(fundedGrantCapability)
      if (!fundedGrantDecision.allowed) {
        return {
          success: false,
          error: `TradeSea funded grant disabled (${fundedGrantDecision.reason})`,
        }
      }
    }

    const { recordLifecycleEvent } = await import('@/lib/db')
    const { fired } = await recordLifecycleEvent({
      accountId: evalAccount.id,
      eventType: 'eval_passed',
      provider: 'tradesea',
      payload: { handler: 'auto-activate' },
    })
    if (fired) {
      const updatedEval = await updateAccount(evalAccount.id, { status: newStatus })
      if (!updatedEval) {
        console.error(
          `[AutoActivate/Tradesea] refusing customer communication/funded grant because ${localAccountId} -> ${newStatus} was not persisted`,
        )
        return {
          success: false,
          error: `Failed to persist TradeSea eval status ${newStatus}`,
        }
      }
      console.log(`[AutoActivate/Tradesea] ${localAccountId} -> ${newStatus} (billing=${billingStyle})`)

      await sendEvaluationPassedEmail(
        owner.email,
        owner.name,
        evalAccount.externalAccountId || evalAccount.id,
        'tradesea',
        evalAccount.splitBasisAt ?? evalAccount.createdAt,
        evalAccount.accountSize,
        classifyAccountGeneration(evalAccount),
        evalAccount.accountStyle as 'track' | 'street' | null | undefined,
      ).catch((err) => console.error("[AutoActivate/Tradesea] passed-email failed [lib/auto-activate.ts:962]"))
    } else if (evalAccount.status === 'active') {

      const repairedEval = await updateAccount(evalAccount.id, { status: newStatus })
      if (!repairedEval) {
        console.error(
          `[AutoActivate/Tradesea] refusing funded grant because ${localAccountId} -> ${newStatus} repair was not persisted`,
        )
        return {
          success: false,
          error: `Failed to repair TradeSea eval status ${newStatus}`,
        }
      }
    }

    if (isActivation) {

      return { success: true, warning: 'Awaiting activation fee' }
    }

    try {
      const { grantTradeseaAccount, TradeseaGrantError } = await import('@/lib/rithmic/grant')
      try {
        const result = await grantTradeseaAccount({
          releaseCapability: fundedGrantCapability,
          user: owner,
          accountSize: evalAccount.accountSize as 25_000 | 50_000 | 100_000 | 150_000,
          accountType: 'funded',
          billingStyle: billingStyle as 'standard' | 'activation' | 'instant',
          accountStyle: evalAccount.accountStyle === 'street' ? 'street' : 'track',
          evalAccountId: evalAccount.id,
        })
        console.log(`[AutoActivate/Tradesea] funded grant submitted batch=${result.batchId} externalAcct=${result.externalAccountId}`)
        return { success: true, fundedAccountId: result.externalAccountId }
      } catch (err: any) {
        if (err instanceof TradeseaGrantError && err.stage === 'concurrent') {

          try {
            if (err.conflictingBatch) {
              if (err.conflictingBatch.userId !== owner.id) {
                return {
                  success: false,
                  error:
                    `TradeSea funded-eval lineage is owned by batch ${err.conflictingBatch.id} for another user; admin reconciliation required`,
                }
              }
              const conflictResolution =
                await classifyFundedGrantHistory([
                  err.conflictingBatch,
                ])
              if (conflictResolution) return conflictResolution
            }

            const currentHistory = await listRithmicGrantBatchesForEval(
              owner.id,
              evalAccount.id,
            )
            const historyResolution =
              await classifyFundedGrantHistory(currentHistory)
            if (historyResolution) return historyResolution

            const activeGrants =
              await listActiveRithmicGrantBatchesForUser(
                owner.id,
              )
            if (activeGrants.length > 1) {
              return {
                success: false,
                error:
                  'Multiple active TradeSea grant blockers were found; admin reconciliation required',
              }
            }
            const blockingGrant = activeGrants.length === 1
              ? activeGrants[0]
              : null
            if (blockingGrant?.status === 'needs_review') {
              return {
                success: false,
                error:
                  `Another TradeSea grant (${blockingGrant.id}) requires manual reconciliation before this eval can continue`,
              }
            }
            return {
              success: false,
              retryable: true,
              error:
                'Another TradeSea grant is unresolved; this eval remains passed and will retry after it settles',
            }
          } catch (verificationError: any) {
            console.error(
              `[AutoActivate/Tradesea] could not verify concurrent grant identity for ${localAccountId}:`,
              verificationError,
            )
            return {
              success: false,
              retryable: true,
              error:
                'TradeSea grant identity could not be verified; this eval remains passed for retry',
            }
          }
        }
        if (err instanceof TradeseaGrantError && err.stage === 'authority') {

          return {
            success: true,
            warning:
              'Funded grant parked — user case authority changed; will process after unfreeze',
          }
        }
        throw err
      }
    } catch (err: any) {
      console.error(`[AutoActivate/Tradesea] funded grant FAILED for ${localAccountId} (will retry next tick):`, err)
      return { success: false, error: `Funded grant failed: ${err?.message || err}` }
    }
  } finally {
    await releaseProvisioningLock(localAccountId)
  }
}

function validateWealthchartsFundedHandoffIdentity(
  evalAccount: Account,
  funded: Account,
  owner: NonNullable<Awaited<ReturnType<typeof getUserById>>>,
): { ok: true } | { ok: false; result: ActivationResult } {
  const vendorId = String(funded.externalAccountId ?? '').trim()
  const evalVendorId = String(evalAccount.externalAccountId ?? '').trim()
  const expectedExternalUserId = `pf-${evalAccount.userId}`.slice(0, 64)
  if (
    !vendorId
    || !evalVendorId
    || evalAccount.userId !== owner.id
    || evalAccount.provider !== 'wealthcharts'
    || evalAccount.accountType !== 'evaluation'
    || !['passed', 'upgraded'].includes(evalAccount.status)
    || evalAccount.volumetricaAccountId !== `wealthcharts:${evalVendorId}`
    || evalAccount.externalUserId !== expectedExternalUserId
    || funded.provider !== 'wealthcharts'
    || funded.accountType !== 'funded'
    || funded.fundedEvalAccountId !== evalAccount.id
    || funded.userId !== evalAccount.userId
    || funded.externalUserId !== expectedExternalUserId
    || funded.volumetricaAccountId !== `wealthcharts:${vendorId}`
    || funded.accountSize !== evalAccount.accountSize
    || (funded.accountStyle === 'street' ? 'street' : 'track')
      !== (evalAccount.accountStyle === 'street' ? 'street' : 'track')
    || String(funded.billingStyle ?? 'standard').toLowerCase()
      !== String(evalAccount.billingStyle ?? 'standard').toLowerCase()
    || !funded.splitBasisAt
    || Date.parse(funded.splitBasisAt)
      !== Date.parse(evalAccount.splitBasisAt ?? evalAccount.createdAt)
    || vendorId === evalVendorId
    || ![
      'provisioning',
      'active',
      'awaiting_agreement',
    ].includes(funded.status)
    || !['pending', 'completed'].includes(funded.provisioningStatus ?? '')
  ) {
    return {
      ok: false,
      result: {
        success: false,
        fundedAccountId: funded.id,
        error: 'The parked WealthCharts funded account has inconsistent lineage; admin reconciliation required',
      },
    }
  }

  return { ok: true }
}

async function finishWealthchartsFundedHandoffIdentityOnly(
  evalAccount: Account,
  funded: Account,
  owner: NonNullable<Awaited<ReturnType<typeof getUserById>>>,
): Promise<{ ok: true } | { ok: false; result: ActivationResult }> {
  return validateWealthchartsFundedHandoffIdentity(evalAccount, funded, owner)
}

async function deliverWealthchartsFundedActivationEmail(
  owner: NonNullable<Awaited<ReturnType<typeof getUserById>>>,
  funded: Account,
): Promise<void> {
  const emailResult = await sendFundedAccountActivatedEmail(
    owner.email,
    owner.name,
    funded.id,
    funded.accountSize,
    getAccountRules(
      funded.accountSize,
      funded.accountStyle === 'street' ? 'street' : 'track',
    ).maxDrawdown,
    {
      provider: 'wealthcharts',
      accountStyle: funded.accountStyle === 'street' ? 'street' : 'track',
      billingStyle: funded.billingStyle,
      accountCreatedAt: funded.splitBasisAt ?? funded.createdAt,
      fundedCreatedAt: funded.createdAt,
      generation: classifyAccountGeneration(funded),
      idempotencyKey: `wc-funded-activation-${funded.id}`,
    },
  )
  if (emailResult.success !== true) {
    throw new Error(emailResult.error || 'email provider did not confirm delivery')
  }
}

async function finishWealthchartsFundedHandoff(
  evalAccount: Account,
  funded: Account,
  owner: NonNullable<Awaited<ReturnType<typeof getUserById>>>,
): Promise<{ ok: true; account: Account } | { ok: false; result: ActivationResult }> {
  const identity = validateWealthchartsFundedHandoffIdentity(
    evalAccount,
    funded,
    owner,
  )
  if (!identity.ok) return identity

  const claimToken = randomUUID()
  const claimed = await claimWealthchartsFundedHandoffExact({
    evalAccountId: evalAccount.id,
    evalExternalAccountId: String(evalAccount.externalAccountId),
    fundedAccountId: funded.id,
    fundedExternalAccountId: String(funded.externalAccountId),
    userId: evalAccount.userId,
    externalUserId: String(funded.externalUserId),
    accountSize: evalAccount.accountSize,
    accountStyle: evalAccount.accountStyle === 'street' ? 'street' : 'track',
    billingStyle: String(evalAccount.billingStyle ?? 'standard').toLowerCase(),
    splitBasisAt: String(evalAccount.splitBasisAt ?? evalAccount.createdAt),
    claimToken,
  })
  if (!claimed) {
    return {
      ok: false,
      result: {
        success: false,
        retryable: true,
        fundedAccountId: funded.id,
        error: 'Another exact WealthCharts funded handoff owns this evaluation; it will retry after that operation settles',
      },
    }
  }

  try {

    const retirement = await retireWealthchartsEvaluation(
      evalAccount.externalAccountId || '',
    )
    if (!retirement.ok) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: `Funded account exists but the old evaluation could not be disabled: ${retirement.message}`,
        },
      }
    }
    return await finishWealthchartsFundedHandoffOwned(
      evalAccount,
      funded,
      owner,
      claimToken,
    )
  } finally {
    await releaseWealthchartsFundedHandoffClaimExact({
      evalAccountId: evalAccount.id,
      userId: evalAccount.userId,
      claimToken,
    }).catch((error) => {
      console.error('[AutoActivate/WC] failed to release exact handoff claim:', error)
    })
  }
}

async function finishWealthchartsFundedHandoffOwned(
  evalAccount: Account,
  fundedInput: Account,
  owner: NonNullable<Awaited<ReturnType<typeof getUserById>>>,
  claimToken: string,
): Promise<{ ok: true; account: Account } | { ok: false; result: ActivationResult }> {
  let funded = fundedInput
  const identity = validateWealthchartsFundedHandoffIdentity(
    evalAccount,
    funded,
    owner,
  )
  if (!identity.ok) return identity

  const vendorId = String(funded.externalAccountId).trim()
  const evalVendorId = String(evalAccount.externalAccountId).trim()
  const expectedExternalUserId = `pf-${evalAccount.userId}`.slice(0, 64)

  const exactIdentity = {
    evalAccountId: evalAccount.id,
    evalExternalAccountId: evalVendorId,
    fundedAccountId: funded.id,
    fundedExternalAccountId: vendorId,
    userId: evalAccount.userId,
    externalUserId: expectedExternalUserId,
    accountSize: evalAccount.accountSize,
    accountStyle: evalAccount.accountStyle === 'street' ? 'street' as const : 'track' as const,
    billingStyle: String(evalAccount.billingStyle ?? 'standard').toLowerCase(),
    splitBasisAt: String(evalAccount.splitBasisAt ?? evalAccount.createdAt),
    claimToken,
  }
  const ownsClaim = () => ownsWealthchartsFundedHandoffClaimExact({
    evalAccountId: evalAccount.id,
    fundedAccountId: funded.id,
    userId: evalAccount.userId,
    claimToken,
  })
  const evalAlreadySigned = !!(await getLatestAccountAgreement(evalAccount.id))
  const activationStatus = resolveCreatedAccountStatus('active', {
    requiresAgreement: !evalAlreadySigned,
    splitBasisAt: funded.splitBasisAt ?? evalAccount.splitBasisAt,
    createdAt: funded.createdAt,
  }) as 'active' | 'awaiting_agreement'

  if (
    funded.provisioningStatus === 'completed'
    && ['active', 'awaiting_agreement'].includes(funded.status)
  ) {
    const upgraded = await upgradeRetiredWealthchartsEvaluationExact(
      exactIdentity,
    )
    if (!upgraded) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The funded account exists, but the exact retired-evaluation lineage changed before local convergence',
        },
      }
    }
    if (
      funded.wcHandoffNoticeState === 'pending'
      && !funded.welcomeEmailSentAt
    ) {
      try {
        await deliverWealthchartsFundedActivationEmail(owner, funded)
      } catch (error: any) {
        return {
          ok: false,
          result: {
            success: false,
            retryable: true,
            fundedAccountId: funded.id,
            error: `The funded lifecycle is committed, but its activation email failed and will retry: ${error?.message || error}`,
          },
        }
      }
      const delivered = await markWealthchartsFundedWelcomeDeliveredExact({
        ...exactIdentity,
        activationStatus: funded.status as 'active' | 'awaiting_agreement',
      })
      if (!delivered) {
        return {
          ok: false,
          result: {
            success: false,
            retryable: true,
            fundedAccountId: funded.id,
            error: 'The activation email was accepted idempotently, but its exact delivery marker did not persist; it will reconcile on retry',
          },
        }
      }
      funded = delivered
    }
    return { ok: true, account: funded }
  }

  type HandoffTransition =
    | { ok: true; account: Account }
    | { ok: false; result: ActivationResult }
  const transition = await withWealthchartsUserSeatMutationLease<HandoffTransition>(
    expectedExternalUserId,
    async () => {
      let initialUserAccounts: Account[]
      try {
        initialUserAccounts = await getAccountsByUserIdStrict(evalAccount.userId)
      } catch {
        return {
          ok: false,
          result: {
            success: false,
            retryable: true,
            fundedAccountId: funded.id,
            error: 'The complete WealthCharts account inventory could not be loaded before the handoff',
          },
        }
      }
      const initialWcAccounts = initialUserAccounts.filter(
        (account) => account.provider === 'wealthcharts',
      )
      const initialAccountIds = initialWcAccounts
        .map((account) => String(account.externalAccountId ?? '').trim())
        .filter(Boolean)
      if (
        !initialAccountIds.includes(evalVendorId)
        || !initialAccountIds.includes(vendorId)
        || initialWcAccounts.some((account) =>
          !account.externalAccountId
          || account.externalUserId !== expectedExternalUserId,
        )
      ) {
        return {
          ok: false,
          result: {
            success: false,
            fundedAccountId: funded.id,
            error: 'The user has a missing or drifted WealthCharts identity; admin reconciliation required',
          },
        }
      }
      return withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld<HandoffTransition>(
        initialAccountIds,
        async () => {

          const currentUserAccounts = await getAccountsByUserIdStrict(evalAccount.userId)
          const currentWcAccounts = currentUserAccounts.filter(
            (account) => account.provider === 'wealthcharts',
          )
          const currentAccountIds = currentWcAccounts
            .map((account) => String(account.externalAccountId ?? '').trim())
            .filter(Boolean)
            .sort()
          const lockedAccountIds = Array.from(new Set(initialAccountIds)).sort()
          if (
            currentAccountIds.length !== lockedAccountIds.length
            || currentAccountIds.some((id, index) => id !== lockedAccountIds[index])
            || currentWcAccounts.some((account) =>
              !account.externalAccountId
              || account.externalUserId !== expectedExternalUserId,
            )
          ) {
            return {
              ok: false,
              result: {
                success: false,
                retryable: true,
                fundedAccountId: funded.id,
                error: 'The user WealthCharts account inventory changed while the handoff was acquiring authority',
              },
            }
          }

  if (funded.status === 'provisioning') {
    const wc = await import('@/lib/wealthcharts')
    if (!(await ownsClaim())) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The exact WealthCharts handoff claim changed before vendor enable; no provider mutation was attempted',
        },
      }
    }
    const enable = await wc.modifyWcAccountWithLeaseHeld(vendorId, { accountStatus: 'enabled' })
      .catch(() => null)
    let enabled = enable?.success === true
    if (!enabled) {
      const read = await wc.getWcAccount(vendorId).catch(() => null)

      enabled = read?.success === true
        && String(read.data?.account_id ?? '').trim() === vendorId
        && wc.classifyWcReadToken(read.data?.status) === 'live'
    }
    if (!enabled) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The old evaluation is retired, but the parked funded account could not be confirmed enabled; it will retry',
        },
      }
    }

    const activated = await activateParkedWealthchartsFundedExact({
      ...exactIdentity,
      activationStatus,
    })
    if (!activated) {
      const stillOwned = await ownsClaim()
      const disabled = stillOwned
        ? await wc.modifyWcAccountWithLeaseHeld(vendorId, { accountStatus: 'disabled' })
          .catch(() => null)
        : null
      const confirmation = stillOwned
        ? await wc.getWcAccount(vendorId).catch(() => null)
        : null
      const contained = (
        disabled?.success === true
        || (
          confirmation?.success === true
          && String(confirmation.data?.account_id ?? '').trim() === vendorId
          && wc.classifyWcReadToken(confirmation.data?.status) === 'parked'
        )
      )
      return {
        ok: false,
        result: {
          success: false,
          retryable: contained || !stillOwned,
          fundedAccountId: funded.id,
          error: !stillOwned
            ? 'The handoff claim changed after vendor enable; this worker did not compensate a possible newer owner'
            : contained
            ? 'Funded enable was rolled back because local activation did not persist; it will retry'
            : 'Funded vendor enable applied but local activation failed and rollback was not confirmed; admin reconciliation required',
        },
      }
    }
    funded = activated
  }

  if (funded.provisioningStatus === 'pending') {
    if (!(await ownsClaim())) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The exact WealthCharts handoff claim changed before seat confirmation',
        },
      }
    }
    const wc = await import('@/lib/wealthcharts')

    const enableApplied = await wc.applyWcAccountChangesWithLeaseHeld(
      vendorId,
      { accountStatus: 'enabled' },
      'funded-handoff-enable',
    ).catch(() => null)
    const vendorEnabled = enableApplied?.ok === true
    if (!vendorEnabled) {
      await disableWealthchartsFundedAfterHandoffConflictExact({
        evalAccountId: evalAccount.id,
        fundedAccountId: funded.id,
        fundedExternalAccountId: vendorId,
        userId: funded.userId,
        externalUserId: expectedExternalUserId,
        activationStatus,
        claimToken,
      }).catch(() => false)
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The funded account could not be confirmed enabled immediately before customer notification; it remains pending for retry',
        },
      }
    }

    let seatAuthorized = await wealthchartsSeatConfirmedEnabledExact(
      evalAccount.userId,
      expectedExternalUserId,
    ).catch(() => false)

    if (!seatAuthorized) {

      const exactEvalContinuity = currentWcAccounts.some((account) =>
        account.id === evalAccount.id
        && account.userId === evalAccount.userId
        && account.provider === 'wealthcharts'
        && account.externalUserId === expectedExternalUserId
        && account.externalAccountId === evalVendorId
        && account.status === 'passed',
      ) && await ownsClaim()

      if (exactEvalContinuity) {
        seatAuthorized = true

        const seat = await wc.setWcUserStatusWithLeaseHeld(
          expectedExternalUserId,
          'enabled',
        ).catch(() => null)
        if (seat?.success === true) {
          await markWealthchartsSeatConfirmedEnabledExact(
            evalAccount.userId,
            expectedExternalUserId,
          ).catch(() => false)
        }
      }
    }
    if (!seatAuthorized) {
      const stillOwned = await ownsClaim()
      const disabled = stillOwned
        ? await wc.modifyWcAccountWithLeaseHeld(vendorId, { accountStatus: 'disabled' })
          .catch(() => null)
        : null
      const confirmation = stillOwned
        ? await wc.getWcAccount(vendorId).catch(() => null)
        : null
      const contained = disabled?.success === true || (
        confirmation?.success === true
        && String(confirmation.data?.account_id ?? '').trim() === vendorId
        && String(confirmation.data?.status ?? '').trim().toLowerCase()
          === 'disabled'
      )
      if (contained) {
        await disableWealthchartsFundedAfterHandoffConflictExact({
          evalAccountId: evalAccount.id,
          fundedAccountId: funded.id,
          fundedExternalAccountId: vendorId,
          userId: funded.userId,
          externalUserId: expectedExternalUserId,
          activationStatus,
          claimToken,
        }).catch(() => false)
      }
      return {
        ok: false,
        result: {
          success: false,
          retryable: contained || !stillOwned,
          fundedAccountId: funded.id,
          error: !stillOwned
            ? 'The handoff claim changed during seat confirmation; this worker did not mutate the provider'
            : contained
              ? 'The funded child was re-parked because its WealthCharts seat could not be confirmed enabled'
              : 'The WealthCharts seat failed and funded account containment was not confirmed; admin reconciliation required',
        },
      }
    }
  }

  if (funded.provisioningStatus === 'pending') {

    let committed = await commitWealthchartsFundedHandoffBeforeEmailExact({
      ...exactIdentity,
      activationStatus,
    })
    if (!committed) {
      const [currentEval, currentFunded] = await Promise.all([
        getAccountByIdStrict(evalAccount.id).catch(() => null),
        getAccountByIdStrict(funded.id).catch(() => null),
      ])
      if (
        currentEval
        && currentFunded
        && currentEval.status === 'upgraded'
        && currentFunded.status === activationStatus
        && currentFunded.provisioningStatus === 'completed'
        && currentFunded.wcHandoffNoticeState === 'pending'
        && !currentFunded.welcomeEmailSentAt
        && validateWealthchartsFundedHandoffIdentity(
          currentEval,
          currentFunded,
          owner,
        ).ok
        && await ownsClaim()
      ) {

        committed = currentFunded
      }
    }
    if (!committed) {
      const stillOwned = await ownsClaim()
      if (!stillOwned) {
        return {
          ok: false,
          result: {
            success: false,
            retryable: true,
            fundedAccountId: funded.id,
            error: 'The exact handoff authority changed before notification; this worker did not compensate a possible newer owner',
          },
        }
      }
      const wc = await import('@/lib/wealthcharts')
      const disabled = await wc.modifyWcAccountWithLeaseHeld(vendorId, {
        accountStatus: 'disabled',
      }).catch(() => null)
      const confirmation = await wc.getWcAccount(vendorId).catch(() => null)
      const contained = disabled?.success === true || (
        confirmation?.success === true
        && String(confirmation.data?.account_id ?? '').trim() === vendorId
        && String(confirmation.data?.status ?? '').trim().toLowerCase()
          === 'disabled'
      )
      if (contained) {
        await disableWealthchartsFundedAfterHandoffConflictExact({
          evalAccountId: evalAccount.id,
          fundedAccountId: funded.id,
          fundedExternalAccountId: vendorId,
          userId: funded.userId,
          externalUserId: expectedExternalUserId,
          activationStatus,
          claimToken,
        }).catch(() => false)
      }
      return {
        ok: false,
        result: {
          success: false,
          retryable: contained,
          fundedAccountId: funded.id,
          error: contained
            ? 'The funded lifecycle changed before customer notification; the vendor child was disabled and re-parked for reconciliation'
            : 'The funded lifecycle changed before notification and vendor containment was not confirmed; admin reconciliation required',
        },
      }
    }
    funded = committed
  }
    return { ok: true as const, account: funded }
        },
      )
    },
  )
  if (!transition.ok) return transition
  funded = transition.account
  if (
    funded.provisioningStatus === 'completed'
    && funded.wcHandoffNoticeState === 'pending'
    && !funded.welcomeEmailSentAt
  ) {
    if (!(await ownsClaim())) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'The exact handoff authority changed before the activation email; no customer notification was sent',
        },
      }
    }
    try {
      await deliverWealthchartsFundedActivationEmail(owner, funded)
    } catch (error: any) {
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: `Funded account is safely live, but its activation email failed and will retry: ${error?.message || error}`,
        },
      }
    }
    const completed = await markWealthchartsFundedWelcomeDeliveredExact({
      ...exactIdentity,
      activationStatus,
    })
    if (!completed) {
      const [currentEval, currentFunded] = await Promise.all([
        getAccountByIdStrict(evalAccount.id).catch(() => null),
        getAccountByIdStrict(funded.id).catch(() => null),
      ])
      if (
        currentEval
        && currentFunded
        && currentEval.status === 'upgraded'
        && currentFunded.status === activationStatus
        && currentFunded.provisioningStatus === 'completed'
        && currentFunded.wcHandoffNoticeState === 'delivered'
        && !!currentFunded.welcomeEmailSentAt
        && validateWealthchartsFundedHandoffIdentity(
          currentEval,
          currentFunded,
          owner,
        ).ok
      ) {

        return { ok: true, account: currentFunded }
      }
      const stillOwned = await ownsClaim()
      if (!stillOwned) {
        return {
          ok: false,
          result: {
            success: false,
            retryable: true,
            fundedAccountId: funded.id,
            error: 'Funded activation delivery completed, but the handoff claim moved to another exact worker; this worker did not compensate the possible winner',
          },
        }
      }
      return {
        ok: false,
        result: {
          success: false,
          retryable: true,
          fundedAccountId: funded.id,
          error: 'Funded activation delivery completed, but its durable delivery marker lost the exact guard; the live lifecycle remains intact and notification reconciliation will retry',
        },
      }
    }
    funded = completed
  }

  return { ok: true, account: funded }
}

async function handleWealthchartsEvaluationPassed(localAccountId: string): Promise<ActivationResult> {
  const lockAcquired = await acquireProvisioningLock(localAccountId)
  if (!lockAcquired) {
    return { success: true, warning: 'Already being processed' }
  }
  try {
    let evalAccount = await getAccountById(localAccountId)
    if (!evalAccount) return { success: false, error: 'Account not found' }
    if (evalAccount.accountType !== 'evaluation') return { success: true }

    const owner = await getUserById(evalAccount.userId)
    if (!owner) return { success: false, error: 'Owner not found' }

    const fundedChildren = await listAccountsByFundedEvalAccountIdStrict(
      evalAccount.id,
    )
    if (fundedChildren.length > 1) {
      return {
        success: false,
        error: 'Multiple funded rows reference this WealthCharts evaluation; admin reconciliation required',
      }
    }
    const linkedFunded = fundedChildren[0]
    if (
      linkedFunded
      && (
        linkedFunded.accountType !== 'funded'
        || ![
          'provisioning',
          'active',
          'awaiting_agreement',
        ].includes(linkedFunded.status)
        || !['pending', 'completed'].includes(
          linkedFunded.provisioningStatus ?? '',
        )
      )
    ) {
      return {
        success: false,
        silentGuard: true,
        fundedAccountId: linkedFunded.id,
        error: `This evaluation already has a ${linkedFunded.status} funded lineage. It requires admin reconciliation and must not mint a replacement.`,
      }
    }
    const existingFunded = linkedFunded
    if (existingFunded) {

      const identityCheck = await finishWealthchartsFundedHandoffIdentityOnly(
        evalAccount,
        existingFunded,
        owner,
      )
      if (!identityCheck.ok) return identityCheck.result
      const handoff = await finishWealthchartsFundedHandoff(
        evalAccount,
        existingFunded,
        owner,
      )
      if (!handoff.ok) return handoff.result
      return { success: true, warning: 'Funded already exists', fundedAccountId: handoff.account.id }
    }

    const billingStyle = (evalAccount.billingStyle || 'standard').toLowerCase()

    const { recordLifecycleEvent } = await import('@/lib/db')
    const { fired } = await recordLifecycleEvent({
      accountId: evalAccount.id,
      eventType: 'eval_passed',
      provider: 'wealthcharts',
      payload: { handler: 'auto-activate' },
    })
    if (fired || evalAccount.status !== 'passed') {
      const markedPassed = await updateAccount(evalAccount.id, {
        status: 'passed',
      })
      if (!markedPassed) {
        return {
          success: false,
          retryable: true,
          error: 'WealthCharts evaluation pass was recorded, but its local status did not persist',
        }
      }
      evalAccount = markedPassed
      if (fired) {
        await sendEvaluationPassedEmail(
          owner.email,
          owner.name,
          evalAccount.externalAccountId || evalAccount.id,
          'wealthcharts',
          evalAccount.splitBasisAt ?? evalAccount.createdAt,
          evalAccount.accountSize,
          classifyAccountGeneration(evalAccount),
          evalAccount.accountStyle as 'track' | 'street' | null | undefined,
        ).catch((err) => console.error("[AutoActivate/WC] passed-email failed [lib/auto-activate.ts:1864]"))
      }
    }

    try {
      const evalAlreadySigned = !!(await getLatestAccountAgreement(evalAccount.id))
      const { provisionWealthchartsAccount } = await import('@/lib/wealthcharts/grant')
      const { newWcAccountId } = await import('@/lib/wealthcharts')
      const result = await provisionWealthchartsAccount(owner, {
        accountSize: evalAccount.accountSize as 25_000 | 50_000 | 100_000 | 150_000,
        accountType: 'funded',
        billingStyle: billingStyle as 'standard' | 'activation' | 'instant',
        accountStyle: evalAccount.accountStyle === 'street' ? 'street' : 'track',
        fundedEvalAccountId: evalAccount.id,
        requiresAgreement: !evalAlreadySigned,
        skipHoldingCap: true,

        initiallyDisabled: true,
        deferEmail: true,

        reuseVendorAccountId: newWcAccountId('funded', evalAccount.id),
      })
      const identityCheck = await finishWealthchartsFundedHandoffIdentityOnly(
        evalAccount,
        result.account,
        owner,
      )
      if (!identityCheck.ok) return identityCheck.result
      const handoff = await finishWealthchartsFundedHandoff(
        evalAccount,
        result.account,
        owner,
      )
      if (!handoff.ok) return handoff.result

      console.log(`[AutoActivate/WC] funded created id=${handoff.account.id} vendor=${result.vendorAccountId}; eval ${localAccountId} -> upgraded`)
      return { success: true, fundedAccountId: handoff.account.id }
    } catch (err: any) {
      console.error(`[AutoActivate/WC] funded grant FAILED for ${localAccountId} (will retry next tick):`, err)
      return { success: false, error: `Funded grant failed: ${err?.message || err}` }
    }
  } finally {
    await releaseProvisioningLock(localAccountId)
  }
}
