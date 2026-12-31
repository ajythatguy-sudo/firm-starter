import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchemaStrict,
  claimProvisioningTasks, completeProvisioningTask, failProvisioningTask,
  deferProvisioningTask,
  getUserById, updateUser, updateAccount, createAccount, getAccountById,
  getAccountsByUserId, listAccountsByFundedEvalAccountIdStrict,
  listActiveRithmicGrantBatchesForUser,
  listRithmicGrantBatchesForEval, logWebhook,
  acquireUserProvisioningLock, releaseUserProvisioningLock,
  resetStaleProvisioningTasks, reArmFailedProvisioningTasks, refreshUserBillingState,
  resolveActivationStatusForRow,
  hydrateLegacyTradeseaActivationTaskEvidenceStrict,
  hydrateLegacyTradeseaActivationBatchEvidenceStrict,
  bindTradeseaActivationFinancialLineageStrict,
  type ProvisioningTask,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  sendAccountCreatedEmail, sendFundedAccountActivatedEmail,
  sendAdminProvisioningFailureAlert,
} from '@/lib/email'
import { handleEvaluationPassed } from '@/lib/auto-activate'
import { isLiveFundedAccount, classifyAccountGeneration } from '@/lib/accountRules'
import { isUniqueViolation } from '@/lib/db-errors'
import { ensureLiveTradingPassword } from '@/lib/deepcharts-login'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { getCaseVendorAuthoritySnapshot } from '@/lib/case-vendor-hold-ledger'
import { TRADESEA_UNRESOLVED_GRANT_STATUSES } from '@/lib/tradesea-grant-admission-schema'
import {
  isExactMaterializedTradeseaFundedAccount,
  isExactTradeseaFundedAccount,
  isExactTradeseaFundedGrantPayload,
} from '@/lib/tradesea-grant-identity'
import {
  classifyTradeseaActivationEvidence,
  loadTradeseaActivationContract,
  type TradeseaActivationContract,
  type TradeseaActivationEvidence,
} from '@/lib/tradesea-activation-contract'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

class ProvisioningDeferral extends Error {
  readonly delayMinutes: number
  readonly reason: string

  constructor(reason: string, delayMinutes: number = 5) {
    super(reason)
    this.name = 'ProvisioningDeferral'
    this.delayMinutes = delayMinutes
    this.reason = reason
  }
}

async function requireTaskActivationEvidence(
  task: ProvisioningTask,
): Promise<TradeseaActivationEvidence> {
  const state = classifyTradeseaActivationEvidence(task.payload)
  if (state.kind === 'complete') return state.evidence
  if (state.kind === 'partial') {
    throw new Error(
      `TradeSea activation task ${task.id} has partial or blank immutable payment evidence`,
    )
  }
  return hydrateLegacyTradeseaActivationTaskEvidenceStrict({
    taskId: task.id,
    evalAccountId: task.accountId,
    userId: task.userId,
  })
}

export async function GET(request: NextRequest) {

  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchemaStrict()

    const resetCount = await resetStaleProvisioningTasks(5)
    if (resetCount > 0) {
      console.log(`[Cron] Reset ${resetCount} stale provisioning tasks`)
    }

    const reArmed = await reArmFailedProvisioningTasks(25)
    if (reArmed > 0) {
      console.log(`[Cron] Re-armed ${reArmed} terminal-failed new_account tasks for retry`)
    }

    const tasks = await claimProvisioningTasks(25)

    if (tasks.length === 0) {
      return NextResponse.json({ processed: 0 })
    }

    console.log(`[Cron] Processing ${tasks.length} provisioning tasks`)

    let successCount = 0
    let failCount = 0

    const CONCURRENCY = 5
    const tasksByUser = new Map<string, typeof tasks>()
    for (const t of tasks) {
      const k = t.userId
      const arr = tasksByUser.get(k) ?? []
      arr.push(t)
      tasksByUser.set(k, arr)
    }
    const userGroups = Array.from(tasksByUser.values())
    for (let i = 0; i < userGroups.length; i += CONCURRENCY) {
      const groupSlice = userGroups.slice(i, i + CONCURRENCY)
      await Promise.allSettled(
        groupSlice.map(async (userTasks) => {

          try {
            const groupUser = await getCaseVendorAuthoritySnapshot(
              userTasks[0].userId,
            )
            if (!groupUser) {
              throw new Error('provisioning owner not found')
            }
            if (groupUser.caseFrozenAt) {
              console.log(`[Cron] Deferring ${userTasks.length} provisioning task(s) for case-frozen user ${userTasks[0].userId}`)
              for (const task of userTasks) {
                await deferProvisioningTask(task.id, 15, 'deferred — user case-frozen')
              }
              return
            }
          } catch (gateErr: any) {

            console.error('[Cron] case-freeze gate check failed (deferring):', gateErr?.message)
            for (const task of userTasks) {
              await deferProvisioningTask(
                task.id,
                15,
                'deferred — case-freeze gate unavailable',
              )
            }
            return
          }
          for (const task of userTasks) {
            try {
              await processTask(task)
              await completeProvisioningTask(task.id)
              successCount++
            } catch (err: any) {
              const errorMsg = err?.message || String(err)
              console.error(`[Cron] Task ${task.id} (${task.taskType}) failed:`, errorMsg)
              if (err instanceof ProvisioningDeferral) {

                await deferProvisioningTask(
                  task.id,
                  err.delayMinutes,
                  err.reason,
                )
                continue
              }
              if (
                err?.name === 'TradeseaGrantError'
                && err?.stage === 'authority'
              ) {

                await deferProvisioningTask(
                  task.id,
                  15,
                  'deferred — TradeSea grant blocked by case authority',
                )
                continue
              }
              await failProvisioningTask(task.id, errorMsg)
              failCount++

              if (task.attempts + 1 >= task.maxAttempts) {
                console.error(`[Cron] CRITICAL: Task ${task.id} exhausted all ${task.maxAttempts} attempts. Account ${task.accountId} may not be provisioned.`)
                sendAdminProvisioningFailureAlert(task.id, task.accountId, task.taskType, errorMsg).catch(err =>
                  console.error('[Cron] Failed to send provisioning failure alert:', err)
                )
              }
            }
          }
        })
      )
    }

    console.log(`[Cron] Done: ${successCount} succeeded, ${failCount} failed`)
    return NextResponse.json({ processed: tasks.length, success: successCount, failed: failCount })
  } catch (error: any) {
    console.error('[Cron] Provisioning worker error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

async function processTask(task: ProvisioningTask): Promise<void> {
  switch (task.taskType) {
    case 'new_account':
      await processNewAccount(task)
      break
    case 'activation_funded':
      await processActivationFunded(task)
      break
    case 'auto_activate':
      await processAutoActivate(task)
      break
    default:
      throw new Error(`Unknown task type: ${task.taskType}`)
  }

  try {
    await refreshUserBillingState(task.userId)
  } catch (err: any) {
    console.error('[Cron] refreshUserBillingState failed for', task.userId, err?.message)
  }
}

async function processNewAccount(task: ProvisioningTask): Promise<void> {
  const { payload, accountId, userId } = task
  const {
    accountSize, billingStyle, isInstantFunded, accountTypeLabel,
    userEmail, userName, userSurname, userPhone, userCountry,
  } = payload

  const accountStyle = volumetrica.normalizeAccountStyle(payload.accountStyle)

  const userLockAcquired = await acquireUserProvisioningLock(userId)
  if (!userLockAcquired) {
    throw new Error(`User ${userId} has another provisioning flow in flight — will retry`)
  }
  try {

    const currentAccount = await getAccountById(accountId)
    if (!currentAccount) throw new Error(`Account ${accountId} not found`)
    if (
      currentAccount.volumetricaAccountId !== 'pending'
      && currentAccount.provisioningStatus === 'completed'
      && currentAccount.welcomeEmailSentAt
    ) {
      console.log(`[Cron] Account ${accountId} already provisioned + welcomed, skipping`)
      return
    }

    const accountConfig = volumetrica.getAccountConfig(accountSize, accountStyle)

    const user = await getUserById(userId)
    if (!user) throw new Error(`User ${userId} not found`)

    if (
      currentAccount.volumetricaAccountId !== 'pending'
      && currentAccount.provisioningStatus === 'completed'
      && !currentAccount.welcomeEmailSentAt
    ) {
      console.log("[Cron] Account [process-provisioning/route.ts:256]")

      const ensuredRetry = await ensureLiveTradingPassword(user)
      const pwForRetry = ensuredRetry.password || payload.volumetricaPassword
      const emailRes = isInstantFunded
        ? await sendFundedAccountActivatedEmail(
            userEmail, userName, accountId,
            accountConfig.size, accountConfig.maxDrawdown,
            {
              tradingEmail: userEmail,
              tradingPassword: pwForRetry || undefined,
              accountStyle,
              billingStyle: currentAccount.billingStyle,
              accountCreatedAt: currentAccount.splitBasisAt ?? currentAccount.createdAt,
              fundedCreatedAt: currentAccount.createdAt,
              generation: classifyAccountGeneration(currentAccount),
            },
          )
        : await sendAccountCreatedEmail(
            userEmail, userName,
            currentAccount.volumetricaAccountId,
            userEmail, pwForRetry || undefined,
            accountConfig.size,
            accountStyle,
          )
      if (!emailRes?.success) {
        throw new Error(`Welcome email retry failed: ${emailRes?.error || 'unknown'}`)
      }
      await updateAccount(accountId, { welcomeEmailSentAt: new Date().toISOString() } as any)
      return
    }

    let volumetricaUserId = user.volumetricaUserId || payload.volumetricaUserId
    let volumetricaPassword = user.volumetricaPassword || payload.volumetricaPassword

    let createdFreshVolUser = false

    if (!volumetricaUserId) {
      console.log("[Cron] Creating/finding Volumetrica user for [process-provisioning/route.ts:294]")
      const userResult = await volumetrica.getOrCreateUser({
        email: userEmail,
        name: userName,
        surname: userSurname,
        mobilePhone: userPhone,
        country: userCountry,
      })

      if (!userResult.success || !userResult.data) {
        throw new Error(`Failed to create Volumetrica user: ${userResult.message || 'Unknown error'}`)
      }

      volumetricaUserId = userResult.data.userId
      if (userResult.data.password) {
        volumetricaPassword = userResult.data.password
        createdFreshVolUser = true
      }
      await updateUser(userId, { volumetricaUserId, volumetricaPassword })
      console.log(`[Cron] Volumetrica user ready: ${volumetricaUserId}`)
    }

    const ruleId = isInstantFunded ? accountConfig.fundedRuleId : accountConfig.evalRuleId
    const description = isInstantFunded
      ? `Funded Account - $${accountConfig.size / 1000}K (Instant)`
      : accountConfig.description

    let volAccountId = ''
    if (task.attempts > 0) {
      try {
        const existingLocal = await getAccountsByUserId(userId)
        const linkedVolIds = new Set(
          existingLocal.map(a => a.volumetricaAccountId).filter(v => v && v !== 'pending'),
        )
        const list = await volumetrica.getAccountsByUserId(volumetricaUserId)
        if (list.success && list.data) {
          const orphanCandidates = list.data.filter(v =>
            v.accountId &&
            volumetrica.accountMatchesRuleId(v, ruleId) &&
            !linkedVolIds.has(v.accountId),
          )
          for (const candidate of orphanCandidates) {
            const detail = await volumetrica.getAccount(candidate.accountId)
            if (!detail.success || !detail.data) continue
            const realStatus = Number(detail.data.status)
            if (realStatus !== volumetrica.AccountStatus.INITIALIZED && realStatus !== volumetrica.AccountStatus.ENABLED) continue
            volAccountId = candidate.accountId
            console.log(`[Cron] ✓ Reusing existing unlinked Vol account ${volAccountId} (rule ${ruleId}, status=${realStatus}) — avoiding double-create on retry ${task.attempts}`)
            await logWebhook({
              source: 'process-provisioning',
              entityId: accountId,
              entityType: 'account',
              payload: { reusedExistingVolAccount: true, volAccountId, realStatus, attempt: task.attempts },
            }).catch(() => {})
            break
          }
        }
      } catch (err: any) {
        console.warn('[Cron] Vol orphan-list check failed (non-fatal, will create new):', err?.message)
      }
    }

    if (!volAccountId) {
      console.log(`[Cron] Creating ${accountTypeLabel} account, rule: ${ruleId}, platform: ${user.platform}`)
      const accountResult = await volumetrica.createTradingAccount({
        userId: volumetricaUserId,
        description,
        accountRuleId: ruleId,
        platform: user.platform ?? 0,

        expirationDays: isInstantFunded ? undefined : volumetrica.getEvalExpiryDays(),
      })

      if (!accountResult.success || !accountResult.data) {
        throw new Error(`Failed to create Volumetrica account: ${accountResult.message || 'Unknown error'}`)
      }
      volAccountId = accountResult.data.accountId
    }

    await volumetrica.enableAccount(volAccountId)
    await volumetrica.reactivateUserSubscription(volumetricaUserId)
      .catch(err => console.error('[Cron] Subscription activation error:', err))

    const activatedStatus = await resolveActivationStatusForRow(accountId, 'active')
    await updateAccount(accountId, {
      volumetricaAccountId: volAccountId,
      status: activatedStatus,
      provisioningStatus: 'completed',
      provisioningError: undefined,
    })

    console.log(`[Cron] Provisioning complete: ${volAccountId} (status=${activatedStatus})`)

    if (!createdFreshVolUser && volumetricaUserId) {
      const ensured = await ensureLiveTradingPassword({
        id: userId,
        email: userEmail,
        volumetricaUserId,
        volumetricaPassword,
      })
      if (ensured.password) volumetricaPassword = ensured.password
    }

    const emailResult = isInstantFunded
      ? await sendFundedAccountActivatedEmail(
          userEmail, userName, accountId,
          accountConfig.size, accountConfig.maxDrawdown,
          {
            tradingEmail: userEmail,
            tradingPassword: volumetricaPassword || undefined,
            accountStyle,
            billingStyle: currentAccount.billingStyle,
            accountCreatedAt: currentAccount.splitBasisAt ?? currentAccount.createdAt,
            generation: classifyAccountGeneration(currentAccount),
          },
        )
      : await sendAccountCreatedEmail(
          userEmail, userName,
          volAccountId,
          userEmail,
          volumetricaPassword || undefined,
          accountConfig.size,
          accountStyle,
        )
    if (!emailResult?.success) {

      throw new Error(`Welcome email send failed: ${emailResult?.error || 'unknown'}`)
    }

    await updateAccount(accountId, { welcomeEmailSentAt: new Date().toISOString() } as any)
  } finally {
    await releaseUserProvisioningLock(userId).catch(err =>
      console.error('[Cron/new_account] Failed to release user lock:', err?.message),
    )
  }
}

async function processActivationFunded(task: ProvisioningTask): Promise<void> {
  const { payload, userId } = task
  const { evalAccountId, sizeKey, volumetricaUserId, userEmail, userName } = payload

  const taskAccountStyle =
    volumetrica.normalizeAccountStyle(payload.accountStyle)

  let evalAccount = await getAccountById(evalAccountId)
  if (!evalAccount) throw new Error(`Eval account ${evalAccountId} not found`)
  if (evalAccount.userId !== userId) {
    throw new Error(
      `Activation task/account owner mismatch: task=${task.id} eval=${evalAccountId}`,
    )
  }

  const providerResolution = resolveStoredAccountProvider(evalAccount)
  if (providerResolution.kind === 'invalid') {
    throw new Error(
      `Activation task provider attribution invalid (${providerResolution.reason}): ${evalAccountId}`,
    )
  }
  const evalProvider = providerResolution.provider
  let tradeseaActivationContract: TradeseaActivationContract | null = null
  let tradeseaActivationEvidence: TradeseaActivationEvidence | null = null
  if (evalProvider === 'tradesea') {
    tradeseaActivationEvidence = await requireTaskActivationEvidence(task)
    tradeseaActivationContract = await loadTradeseaActivationContract({
      evalAccountId,
      expectedUserId: userId,
      expectedInvoiceId: tradeseaActivationEvidence.invoiceId,
      expectedOrderId: tradeseaActivationEvidence.orderId,
      expectedPaymentId: tradeseaActivationEvidence.paymentId,
      phase: 'replay',
      requirePaymentEvidence: true,
    })

    evalAccount = tradeseaActivationContract.evalAccount
  }

  const accountStyle = evalProvider === 'tradesea'
    ? tradeseaActivationContract!.accountStyle
    : taskAccountStyle

  if (evalProvider === 'wealthcharts') {
    throw new Error(
      `activation_funded task reached for WealthCharts eval ${evalAccountId}; refusing Volumetrica dispatch`,
    )
  }
  if (evalProvider === 'volumetrica' && !volumetricaUserId) {
    throw new Error('No Volumetrica user ID for activation')
  }

  const userLockAcquired = await acquireUserProvisioningLock(userId)
  if (!userLockAcquired) {
    throw new ProvisioningDeferral(
      `deferred — user ${userId} has another provisioning flow in flight`,
    )
  }
  try {

  const userAccounts = evalProvider === 'tradesea'
    ? await listAccountsByFundedEvalAccountIdStrict(evalAccount.id)
    : await getAccountsByUserId(evalAccount.userId)

  if (evalProvider === 'tradesea') {
    const owner = tradeseaActivationContract!.owner
    const accountSize = tradeseaActivationContract!.accountSize
    const fundedAccountIdentity = {
      userId: owner.id,
      evalAccountId: evalAccount.id,
      accountSize,
      billingStyle: 'activation' as const,
      accountStyle,
      externalUserId: tradeseaActivationContract!.externalUserId,
    }

    const inspectExactLinkedFunded = async (
      accounts: typeof userAccounts,
    ): Promise<(typeof userAccounts)[number] | null> => {
      const linkedRows = accounts.filter(
        account =>
          account.fundedEvalAccountId?.trim() === evalAccountId.trim(),
      )
      if (linkedRows.length > 1) {
        throw new Error(
          `TradeSea eval ${evalAccountId} has multiple linked account rows; admin reconciliation required`,
        )
      }
      const fundedForEval = linkedRows[0]
      if (!fundedForEval) return null

      if (
        !isExactTradeseaFundedAccount(
          fundedForEval,
          fundedAccountIdentity,
        )
      ) {
        await logWebhook({
          source: 'process-provisioning',
          entityId: evalAccountId,
          entityType: 'account',
          errorMessage:
            `TradeSea activation replay blocked: linked funded ${fundedForEval.id} does not match the paid conversion identity.`,
          payload: { existingFundedId: fundedForEval.id },
        }).catch(() => {})
        throw new Error(
          `Linked funded ${fundedForEval.id} does not match TradeSea activation identity; admin reconciliation required`,
        )
      }
      return fundedForEval
    }
    const initialLinkedFunded =
      await inspectExactLinkedFunded(userAccounts)

    const fundedGrantIdentity = {
      ...fundedAccountIdentity,
      releaseCapability: 'activation_purchase' as const,
      activationInvoiceId: tradeseaActivationEvidence!.invoiceId,
      activationOrderId: tradeseaActivationEvidence!.orderId,
      activationPaymentId: tradeseaActivationEvidence!.paymentId,
    }
    const priorGrantBatches = await listRithmicGrantBatchesForEval(
      owner.id,
      evalAccount.id,
    )
    for (const priorBatch of priorGrantBatches) {
      if (
        priorBatch.payloadJson?.releaseCapability
          !== 'activation_purchase'
      ) {
        continue
      }
      const evidenceState = classifyTradeseaActivationEvidence(
        priorBatch.payloadJson,
      )
      if (evidenceState.kind === 'partial') {
        throw new Error(
          `TradeSea activation batch ${priorBatch.id} has partial or blank immutable payment evidence`,
        )
      }
      if (evidenceState.kind === 'absent') {
        const recovered =
          await hydrateLegacyTradeseaActivationBatchEvidenceStrict({
            batchId: priorBatch.id,
            evalAccountId: evalAccount.id,
            userId: owner.id,
          })
        priorBatch.payloadJson = {
          ...priorBatch.payloadJson,
          activationInvoiceId: recovered.invoiceId,
          activationOrderId: recovered.orderId,
          activationPaymentId: recovered.paymentId,
        }
      }
    }
    const acceptExactlyCompletedBatch = async (
      completedBatch: (typeof priorGrantBatches)[number],
    ): Promise<boolean> => {
      const fundedForCompletedBatch = await inspectExactLinkedFunded(
        await listAccountsByFundedEvalAccountIdStrict(evalAccount.id),
      )
      const batchExternalAccountId =
        typeof completedBatch.payloadJson?.externalAccountId === 'string'
          ? completedBatch.payloadJson.externalAccountId.trim()
          : ''
      if (
        !fundedForCompletedBatch
        || !isExactMaterializedTradeseaFundedAccount(
          fundedForCompletedBatch,
          fundedAccountIdentity,
        )
        || !batchExternalAccountId
        || fundedForCompletedBatch.externalAccountId?.trim()
          !== batchExternalAccountId
        || completedBatch.accountId !== fundedForCompletedBatch.id
      ) {
        return false
      }

      await bindTradeseaActivationFinancialLineageStrict({
        invoiceId: tradeseaActivationEvidence!.invoiceId,
        orderId: tradeseaActivationEvidence!.orderId,
        paymentId: tradeseaActivationEvidence!.paymentId,
        evalAccountId: tradeseaActivationContract!.evalAccountId,
        userId: tradeseaActivationContract!.userId,
        fundedAccountId: fundedForCompletedBatch.id,
        amountCents: tradeseaActivationContract!.invoice.amount,
      })
      tradeseaActivationContract =
        await loadTradeseaActivationContract({
          evalAccountId,
          expectedUserId: owner.id,
          expectedInvoiceId: tradeseaActivationEvidence!.invoiceId,
          expectedOrderId: tradeseaActivationEvidence!.orderId,
          expectedPaymentId: tradeseaActivationEvidence!.paymentId,
          expectedFundedAccountId: fundedForCompletedBatch.id,
          phase: 'acknowledgement',
          requirePaymentEvidence: true,
        })
      if (evalAccount.status !== 'upgraded') {
        const upgraded = await updateAccount(evalAccountId, {
          status: 'upgraded',
        })
        if (!upgraded) {
          throw new Error(
            `Funded ${fundedForCompletedBatch.id} exists but eval ${evalAccountId} could not be persisted as upgraded`,
          )
        }
      }
      console.log(
        `[Cron/Tradesea] completed batch ${completedBatch.id} exactly materialized funded ${fundedForCompletedBatch.id}; activation task is a no-op`,
      )
      return true
    }
    const mismatchedBatch = priorGrantBatches.find(batch =>
      !isExactTradeseaFundedGrantPayload(
        batch.payloadJson,
        fundedGrantIdentity,
      ),
    )
    if (mismatchedBatch) {
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccountId,
        entityType: 'account',
        errorMessage:
          `TradeSea activation replay blocked: batch ${mismatchedBatch.id} has the eval lineage but not the exact funded grant identity.`,
        payload: {
          batchId: mismatchedBatch.id,
          batchStatus: mismatchedBatch.status,
        },
      }).catch(() => {})
      throw new Error(
        `TradeSea grant identity mismatch for eval ${evalAccountId}; admin reconciliation required`,
      )
    }

    const completedBatch = priorGrantBatches.find(
      batch => batch.status === 'completed',
    )
    if (completedBatch) {

      if (await acceptExactlyCompletedBatch(completedBatch)) return
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccountId,
        entityType: 'account',
        errorMessage:
          `TradeSea activation replay blocked: completed batch ${completedBatch.id} has no exactly bound materialized funded account.`,
        payload: {
          batchId: completedBatch.id,
          batchAccountId: completedBatch.accountId,
        },
      }).catch(() => {})
      throw new Error(
        `Completed TradeSea grant ${completedBatch.id} has no exactly bound funded row; admin reconciliation required`,
      )
    }

    const reviewBatch = priorGrantBatches.find(
      batch => batch.status === 'needs_review',
    )
    if (reviewBatch) {
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccountId,
        entityType: 'account',
        errorMessage:
          `TradeSea activation replay blocked: batch ${reviewBatch.id} requires manual review.`,
        payload: { batchId: reviewBatch.id },
      }).catch(() => {})
      throw new Error(
        `TradeSea grant ${reviewBatch.id} requires manual reconciliation`,
      )
    }

    const unresolvedBatch = priorGrantBatches.find(batch =>
      TRADESEA_UNRESOLVED_GRANT_STATUSES.includes(
        batch.status as (typeof TRADESEA_UNRESOLVED_GRANT_STATUSES)[number],
      ),
    )
    if (unresolvedBatch) {

      throw new ProvisioningDeferral(
        `deferred — TradeSea grant ${unresolvedBatch.id} is ${unresolvedBatch.status}; awaiting funded account materialization`,
      )
    }

    if (initialLinkedFunded) {
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccountId,
        entityType: 'account',
        errorMessage:
          `TradeSea activation replay blocked: funded ${initialLinkedFunded.id} exists without an exactly completed grant batch.`,
        payload: {
          existingFundedId: initialLinkedFunded.id,
          existingFundedStatus: initialLinkedFunded.status,
          existingProvisioningStatus:
            initialLinkedFunded.provisioningStatus ?? null,
        },
      }).catch(() => {})
      throw new Error(
        `TradeSea eval ${evalAccountId} has funded ${initialLinkedFunded.id} without completed acknowledgement; admin reconciliation required`,
      )
    }

    const hasDefinitiveFailedBatch = priorGrantBatches.some(
      batch => batch.status === 'failed',
    )
    if (evalAccount.status === 'upgraded' && !hasDefinitiveFailedBatch) {
      throw new Error(
        `Orphan TradeSea funded state for eval ${evalAccountId}; admin reconciliation required`,
      )
    }

    const releaseDecision =
      getTradeseaReleaseDecision('activation_purchase')
    if (!releaseDecision.allowed) {
      throw new ProvisioningDeferral(
        `deferred — TradeSea activation vendor release is ${releaseDecision.reason}`,
        15,
      )
    }
    const dispatchContract = await loadTradeseaActivationContract({
      evalAccountId,
      expectedUserId: owner.id,
      expectedInvoiceId: tradeseaActivationEvidence!.invoiceId,
      expectedOrderId: tradeseaActivationEvidence!.orderId,
      expectedPaymentId: tradeseaActivationEvidence!.paymentId,
      phase: 'dispatch',
      requirePaymentEvidence: true,
    })
    const { grantTradeseaAccount, TradeseaGrantError } =
      await import('@/lib/rithmic/grant')
    try {
      const result = await grantTradeseaAccount({
        releaseCapability: 'activation_purchase',
        user: dispatchContract.owner,
        accountSize: dispatchContract.accountSize,
        accountType: 'funded',
        billingStyle: 'activation',

        accountStyle: dispatchContract.accountStyle,
        evalAccountId: dispatchContract.evalAccountId,
        activationEvidence: tradeseaActivationEvidence!,
      })
      console.log(`[Cron/Tradesea] activation_funded grant submitted batch=${result.batchId} externalAcct=${result.externalAccountId}`)

      throw new ProvisioningDeferral(
        `deferred — TradeSea grant ${result.batchId} submitted; awaiting funded account materialization`,
      )
    } catch (err: any) {
      console.error(`[Cron/Tradesea] activation_funded grant FAILED for eval ${evalAccountId}:`, err)
      if (err instanceof TradeseaGrantError && err.stage === 'concurrent') {
        if (err.conflictingBatch) {
          if (err.conflictingBatch.userId !== owner.id) {
            throw new Error(
              `TradeSea funded-eval lineage is owned by batch ${err.conflictingBatch.id} for another user; admin reconciliation required`,
            )
          }
          if (
            !isExactTradeseaFundedGrantPayload(
              err.conflictingBatch.payloadJson,
              fundedGrantIdentity,
            )
          ) {
            throw new Error(
              `TradeSea conflict batch ${err.conflictingBatch.id} does not match the paid conversion identity; admin reconciliation required`,
            )
          }
          if (err.conflictingBatch.status === 'completed') {
            if (await acceptExactlyCompletedBatch(err.conflictingBatch)) {
              return
            }
            throw new Error(
              `Completed TradeSea grant ${err.conflictingBatch.id} has no exactly bound funded row; admin reconciliation required`,
            )
          }
          if (err.conflictingBatch.status === 'needs_review') {
            throw new Error(
              `TradeSea grant ${err.conflictingBatch.id} requires manual reconciliation`,
            )
          }
        }

        const currentHistory = await listRithmicGrantBatchesForEval(
          owner.id,
          evalAccount.id,
        )
        const mismatchedCurrent = currentHistory.find(batch =>
          !isExactTradeseaFundedGrantPayload(
            batch.payloadJson,
            fundedGrantIdentity,
          ),
        )
        if (mismatchedCurrent) {
          throw new Error(
            `TradeSea grant ${mismatchedCurrent.id} does not match the paid conversion identity; admin reconciliation required`,
          )
        }
        const completedCurrent = currentHistory.find(
          batch => batch.status === 'completed',
        )
        if (completedCurrent) {
          if (await acceptExactlyCompletedBatch(completedCurrent)) return
          throw new Error(
            `Completed TradeSea grant ${completedCurrent.id} has no exactly bound funded row; admin reconciliation required`,
          )
        }
        const reviewCurrent = currentHistory.find(
          batch => batch.status === 'needs_review',
        )
        if (reviewCurrent) {
          throw new Error(
            `TradeSea grant ${reviewCurrent.id} requires manual reconciliation`,
          )
        }
        const activeBlockers =
          await listActiveRithmicGrantBatchesForUser(owner.id)
        if (activeBlockers.length > 1) {
          throw new Error(
            'Multiple active TradeSea grant blockers were found; admin reconciliation required',
          )
        }
        if (activeBlockers[0]?.status === 'needs_review') {
          throw new Error(
            `TradeSea grant ${activeBlockers[0].id} requires manual reconciliation`,
          )
        }
        throw new ProvisioningDeferral(
          'deferred — another TradeSea grant is unresolved',
        )
      }
      throw err
    }
  }

  const existingFunded = userAccounts.find(a =>
    a.fundedEvalAccountId === evalAccountId
    && a.accountType === 'funded'
    && isLiveFundedAccount(a),
  )
  if (existingFunded) {
    if (evalAccount.status !== 'upgraded') {
      await updateAccount(evalAccountId, { status: 'upgraded' })
    }

    if (!existingFunded.welcomeEmailSentAt) {
      console.log("[Cron] Funded [process-provisioning/route.ts:880]")
      const cfgForRetry = volumetrica.getAccountConfig(sizeKey, accountStyle)
      const emailRes = await sendFundedAccountActivatedEmail(
        userEmail, userName, existingFunded.id,
        cfgForRetry.size, cfgForRetry.maxDrawdown,
        {
          accountStyle,
          billingStyle: existingFunded.billingStyle,
          accountCreatedAt: existingFunded.splitBasisAt ?? existingFunded.createdAt,
          fundedCreatedAt: existingFunded.createdAt,
          generation: classifyAccountGeneration(existingFunded),
        },
      )
      if (!emailRes?.success) {
        throw new Error(`Welcome email retry failed for funded ${existingFunded.id}: ${emailRes?.error || 'unknown'}`)
      }
      await updateAccount(existingFunded.id, { welcomeEmailSentAt: new Date().toISOString() } as any)
    }
    console.log(`[Cron] Eval ${evalAccountId} already has funded ${existingFunded.id} — activation_funded task is a no-op`)
    return
  }

  const anyFundedForEval = userAccounts.find(a =>
    a.fundedEvalAccountId === evalAccountId
    && a.accountType === 'funded',
  )
  if (anyFundedForEval) {
    console.error(`[Cron] AUTOGRANT GUARD: eval ${evalAccountId} already has funded ${anyFundedForEval.id} (status=${anyFundedForEval.status}). Refusing to mint another.`)
    await logWebhook({
      source: 'process-provisioning',
      entityId: evalAccountId,
      entityType: 'account',
      errorMessage: `AUTOGRANT BLOCKED: eval has existing funded ${anyFundedForEval.id} (status=${anyFundedForEval.status}). Refusing activation_funded re-mint.`,
      payload: { existingFundedId: anyFundedForEval.id, existingFundedStatus: anyFundedForEval.status },
    }).catch(() => {})
    if (evalAccount.status !== 'upgraded') {
      await updateAccount(evalAccountId, { status: 'upgraded' }).catch(() => {})
    }
    return
  }

  if (evalAccount.status === 'upgraded') {

    console.error(`[Cron] ORPHAN DETECTED: eval ${evalAccountId} status=upgraded but no funded row exists`)
    await logWebhook({
      source: 'process-provisioning',
      entityId: evalAccountId,
      entityType: 'account',
      statusBefore: 'upgraded',
      statusAfter: 'upgraded',
      errorMessage: 'ORPHAN: activation_funded task found eval upgraded with no linked funded row. Manual reconciliation required.',
    }).catch(() => {})
    throw new Error(`Orphan funded state for eval ${evalAccountId} — admin reconciliation required`)
  }

  const config = volumetrica.getAccountConfig(sizeKey, accountStyle)
  const user = await getUserById(userId)

  console.log(`[Cron] Disabling eval account ${evalAccount.volumetricaAccountId}`)
  await volumetrica.disableAccount(
    evalAccount.volumetricaAccountId,
    'Evaluation passed - upgraded to funded account (activation fee paid)'
  ).catch(err => console.error('[Cron] Failed to disable eval:', err))

  let fundedVolId = ''
  let reusedExistingVolFunded = false

  const volListResult = await volumetrica.getAccountsByUserId(volumetricaUserId)
  if (volListResult.success && volListResult.data) {
    const linkedVolIds = new Set(userAccounts.map(a => a.volumetricaAccountId).filter(Boolean))

    const orphanCandidates = volListResult.data.filter(v =>
      v.accountId &&
      volumetrica.accountMatchesRuleId(v, config.fundedRuleId) &&
      !linkedVolIds.has(v.accountId),
    )
    for (const candidate of orphanCandidates) {
      const detail = await volumetrica.getAccount(candidate.accountId)
      if (!detail.success || !detail.data) continue
      const realStatus = Number(detail.data.status)
      if (realStatus !== volumetrica.AccountStatus.INITIALIZED && realStatus !== volumetrica.AccountStatus.ENABLED) continue
      fundedVolId = candidate.accountId
      reusedExistingVolFunded = true
      console.log(`[Cron] ✓ Reusing existing unlinked Vol funded ${fundedVolId} (status=${realStatus}, avoiding double-create)`)
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccountId,
        entityType: 'account',
        payload: { reusedExistingVolFunded: true, fundedVolId, realStatus },
      }).catch(() => {})
      break
    }
  }

  if (!reusedExistingVolFunded) {
    const accountResult = await volumetrica.createTradingAccount({
      userId: volumetricaUserId,
      description: `Funded Account - $${config.size / 1000}K`,
      accountRuleId: config.fundedRuleId,
      platform: user?.platform ?? 0,
    })

    if (!accountResult.success || !accountResult.data) {
      throw new Error(`Failed to create funded account: ${accountResult.message || 'Unknown error'}`)
    }

    fundedVolId = accountResult.data.accountId
  }

  const enableResult = await volumetrica.enableAccount(fundedVolId)
  if (!enableResult.success) {
    console.warn(`[Cron] Enable returned non-success for funded ${fundedVolId}:`, enableResult.message)

  }

  await volumetrica.reactivateUserSubscription(volumetricaUserId)
    .catch(err => console.error('[Cron] Subscription activation error:', err))

  const reChecked = await getAccountsByUserId(evalAccount.userId).catch(() => null)
  const raceWinner = reChecked?.find(a =>
    a.fundedEvalAccountId === evalAccount.id
    && a.accountType === 'funded'
    && isLiveFundedAccount(a),
  )
  if (raceWinner) {
    console.warn(`[Cron] RACE: funded ${raceWinner.id} already exists for eval ${evalAccount.id}; disposing orphan Vol ${fundedVolId}`)
    if (!reusedExistingVolFunded) {
      await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${evalAccount.id}`)
        .catch(err => console.error('[Cron] Failed to disable race orphan:', err))
    }
    await logWebhook({
      source: 'process-provisioning',
      entityId: evalAccount.id,
      entityType: 'account',
      payload: { race: true, orphanVolId: fundedVolId, existingFundedId: raceWinner.id, reusedExistingVolFunded },
    }).catch(() => {})
    if (evalAccount.status !== 'upgraded') {
      await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
    }
    return
  }

  let fundedAccount: any = null
  try {
    fundedAccount = await createAccount({
      userId,
      volumetricaAccountId: fundedVolId,
      accountType: 'funded',
      accountSize: config.size,
      status: 'active',
      billingStyle: 'activation',

      accountStyle,
      fundedEvalAccountId: evalAccount.id,

      requiresAgreement: true,
    })

    await updateAccount(evalAccount.id, { status: 'upgraded' })
  } catch (dbError: any) {

    if (isUniqueViolation(dbError)) {
      console.warn(`[Cron] RACE (DB unique): funded for eval ${evalAccount.id} already exists; disposing orphan Vol ${fundedVolId}`)
      if (!reusedExistingVolFunded) {
        await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${evalAccount.id} (DB unique)`)
          .catch(err => console.error('[Cron] Failed to disable race orphan:', err))
      }
      await logWebhook({
        source: 'process-provisioning',
        entityId: evalAccount.id,
        entityType: 'account',
        payload: { race: true, viaUniqueIndex: true, orphanVolId: fundedVolId },
      }).catch(() => {})
      if (evalAccount.status !== 'upgraded') {
        await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
      }
      return
    }

    console.error(`[Cron] DB write failed after Volumetrica funded account created: ${fundedVolId}`, dbError)
    await logWebhook({
      source: 'process-provisioning',
      entityId: evalAccount.id,
      entityType: 'account',
      errorMessage: `ORPHANED: Volumetrica funded ${fundedVolId} created but local DB write failed: ${dbError?.message}`,
      payload: { userId, fundedVolId, sizeKey, dbError: dbError?.message },
    }).catch(() => {})
    throw new Error(`DB write failed after funded account creation. Orphaned Volumetrica account: ${fundedVolId}`)
  }

  const certAccountId = fundedAccount?.id || fundedVolId
  const genBasisAccount = fundedAccount ?? evalAccount
  const emailResult = await sendFundedAccountActivatedEmail(
    userEmail, userName, certAccountId,
    config.size, config.maxDrawdown,
    {
      accountStyle,
      billingStyle: genBasisAccount.billingStyle,
      accountCreatedAt: genBasisAccount.splitBasisAt ?? genBasisAccount.createdAt,
      fundedCreatedAt: genBasisAccount.createdAt,
      generation: classifyAccountGeneration(genBasisAccount),
    },
  )
  if (!emailResult?.success) {
    throw new Error(`Welcome email send failed for funded ${certAccountId}: ${emailResult?.error || 'unknown'}`)
  }

  if (fundedAccount?.id) {
    await updateAccount(fundedAccount.id, { welcomeEmailSentAt: new Date().toISOString() } as any)
  }

  console.log(`[Cron] Activation funded complete: ${fundedVolId}`)
  } finally {
    await releaseUserProvisioningLock(userId)
  }
}

async function processAutoActivate(task: ProvisioningTask): Promise<void> {
  const evalAccountId = task.payload.evalAccountId || task.accountId
  console.log(`[Cron] Auto-activating eval account: ${evalAccountId}`)
  const result = await handleEvaluationPassed(evalAccountId)
  if (!result.success) {
    if (result.retryable) {
      throw new ProvisioningDeferral(
        `deferred — ${result.error || 'TradeSea grant remains unresolved'}`,
      )
    }
    throw new Error(result.error || 'Auto-activation failed')
  }
  console.log(`[Cron] Auto-activate complete: funded=${result.fundedVolumetricaId || 'pending'}`)
}
