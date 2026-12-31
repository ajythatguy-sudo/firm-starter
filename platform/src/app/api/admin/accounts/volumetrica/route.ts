import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountByIdStrict, getAccountsByUserId, updateAccount, createAccount, createActivationInvoice, getActivationInvoiceByEvalAccount, updateActivationInvoice, refreshUserBillingState, setAccountFailedWithResetWindow, setWealthchartsAccountStatusExact, deactivateWealthchartsSeatIfIdle, logWebhook, resolveActivationStatusForRow } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import * as wc from '@/lib/wealthcharts'
import { sendEvaluationPassedEmail, sendEvaluationFailedEmail, sendFundedAccountActivatedEmail, sendActivationFeeEmail } from '@/lib/email'
import { generateActivationToken } from '@/lib/activation'
import { ACTIVATION_FEE } from '@/lib/whop'
import { isActivationBilling, isLiveFundedAccount, classifyAccountGeneration } from '@/lib/accountRules'
import { isUniqueViolation } from '@/lib/db-errors'
import { stampAdminReactivated } from '@/lib/admin-reactivation'
import {
  admitLegacyAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { wealthchartsProviderAccountStatusForLocalWinner } from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  let billingRefreshUserId: string | undefined
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json()
    const { action, accountId, reason, status } = body

    console.log('[Admin Vol] Action:', action, 'AccountId:', accountId, 'Reason:', reason, 'Status:', status)

    if (!action || !accountId) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'volumetrica_id', id: accountId },
      operation: 'Legacy admin account status action',
      supportedProviders: ['volumetrica', 'wealthcharts'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const localAccount = admission.account
    const vendorAccountId = admission.vendorAccountId!
    billingRefreshUserId = localAccount.userId
    console.log('[Admin Vol] Local account found:', !!localAccount, localAccount?.id, localAccount?.accountType)

    if (admission.provider === 'wealthcharts') {
      if (action === 'disable' || action === 'fail') {
        if (!reason) return NextResponse.json({ error: 'Reason is required' }, { status: 400 })
        const wcRes = await withWealthchartsAccountMutationLease(
          vendorAccountId,
          async () => {
            const current = await getAccountByIdStrict(localAccount.id)
            if (
              !current
              || current.id !== localAccount.id
              || current.userId !== localAccount.userId
              || current.provider !== localAccount.provider
              || current.externalAccountId !== vendorAccountId
              || current.volumetricaAccountId !== localAccount.volumetricaAccountId
              || !current.externalUserId
            ) {
              return {
                success: false,
                status: 409,
                message: 'Local WealthCharts identity changed before status write',
              }
            }
            const result = await wc.modifyWcAccountWithLeaseHeld(
              vendorAccountId,
              { accountStatus: 'disabled' },
            )
            if (result.success) {
              const nextStatus = action === 'fail' ? 'failed' : 'disabled'
              const committed = await setWealthchartsAccountStatusExact({
                accountId: current.id,
                userId: current.userId,
                externalAccountId: vendorAccountId,
                externalUserId: current.externalUserId,
                expectedStatus: current.status,
                nextStatus,
              })
              if (!committed) {
                const after = await getAccountByIdStrict(current.id)
                if (
                  !after
                  || after.id !== current.id
                  || after.userId !== current.userId
                  || after.provider !== current.provider
                  || after.externalAccountId !== vendorAccountId
                  || after.volumetricaAccountId !== current.volumetricaAccountId
                  || after.externalUserId !== current.externalUserId
                ) {
                  return {
                    success: false,
                    status: 409,
                    message: 'Local identity changed after vendor disable; manual reconciliation required',
                  }
                }
                const requiredStatus = wealthchartsProviderAccountStatusForLocalWinner(
                  after.status,
                )
                if (!requiredStatus) {
                  return {
                    success: false,
                    status: 409,
                    message: `Local status ${after.status} has no safe vendor compensation mapping; manual reconciliation required`,
                  }
                }
                await wc.modifyWcAccountWithLeaseHeld(
                  vendorAccountId,
                  { accountStatus: requiredStatus },
                ).catch(() => null)
                const proof = await wc.getWcAccount(vendorAccountId).catch(() => null)
                if (
                  !proof?.success
                  || String(proof.data?.account_id ?? '').trim() !== vendorAccountId
                  || String(proof.data?.status ?? '').trim().toLowerCase() !== requiredStatus
                ) {
                  return {
                    success: false,
                    status: 503,
                    message: 'Local status conflict and vendor realignment was not confirmed; manual reconciliation required',
                  }
                }
                return {
                  success: false,
                  status: 409,
                  message: 'Local status changed concurrently; vendor was realigned to the exact local winner',
                }
              }
            }
            return result
          },
        )
        if (!wcRes.success) {
          return NextResponse.json({ error: `WealthCharts ${action} failed: ${wcRes.message}` }, { status: 502 })
        }

        await deactivateWealthchartsSeatIfIdle(localAccount.userId).catch(() => {})
        await refreshUserBillingState(localAccount.userId).catch(() => {})
        return NextResponse.json({ success: true, provider: 'wealthcharts', action, message: `WealthCharts account ${action === 'fail' ? 'failed' : 'disabled'}.` })
      }

      if (action === 'enable') {

        return NextResponse.json({
          error: 'wc_enable_needs_reset',
          message: 'Re-enabling this WealthCharts account here would make it instantly re-liquidate (its balance is below the floor). Use the WealthCharts restore flow, which also resets the balance.',
        }, { status: 400 })
      }

      return NextResponse.json({ error: 'unsupported_wc_action', message: `"${action}" is not supported for WealthCharts accounts here.` }, { status: 400 })
    }

    let result
    let newLocalStatus = ''
    let enableWarning = ''

    switch (action) {
      case 'enable': {
        result = await volumetrica.enableAccount(vendorAccountId)
        newLocalStatus = 'active'

        if (localAccount) {
          const owner = await getUserById(localAccount.userId)
          if (owner?.volumetricaUserId) {
            const subOk = await volumetrica.reactivateUserSubscription(owner.volumetricaUserId)
              .catch(err => { console.error('[Admin Vol] Subscription activation error:', err); return false })
            if (!subOk) {
              enableWarning = ' WARNING: data-feed subscription reactivation FAILED — trader may have no live data. Retry Enable or check the subscription in Volumetrica.'
            }
          }
        }
        break
      }

      case 'disable':
        if (!reason) {
          return NextResponse.json({ error: 'Reason is required for disabling' }, { status: 400 })
        }
        result = await volumetrica.disableAccount(vendorAccountId, reason)
        newLocalStatus = 'disabled'
        break

      case 'pass':
      case 'changeStatus': {
        const targetStatus = action === 'pass' ? 2 : status
        const isPassing = targetStatus === 2
        const isFailing = targetStatus === 4

        console.log(`[Admin Vol] Changing Volumetrica status to ${targetStatus}...`)
        result = await volumetrica.changeAccountStatus(vendorAccountId, targetStatus, reason || (isPassing ? 'Evaluation passed' : 'Status change'))

        if (!result?.success) {
          return NextResponse.json({
            error: 'Volumetrica API error: ' + (result?.message || 'Unknown error')
          }, { status: 500 })
        }

        const statusMap: Record<number, string> = {
          0: 'initialized', 1: 'active', 2: 'passed', 4: 'failed', 8: 'disabled',
        }
        newLocalStatus = statusMap[targetStatus] || 'active'

        if (isPassing && localAccount && localAccount.accountType === 'evaluation') {
          console.log('[Admin Vol] 🎉 Evaluation passed! Starting funded account creation...')

          const owner = await getUserById(localAccount.userId)
          if (!owner) {
            return NextResponse.json({ error: 'Account owner not found' }, { status: 404 })
          }

          if (!owner.volumetricaUserId) {
            await updateAccount(localAccount.id, { status: 'passed' })
            return NextResponse.json({
              success: true,
              message: 'Account marked as passed, but user has no Volumetrica user ID. Funded account NOT created.',
              newStatus: 'passed',
              warning: 'no_volumetrica_user',
            })
          }

          if (isActivationBilling(localAccount.billingStyle)) {
            console.log('[Admin Vol] Activation billing style — creating invoice instead of funded account')

            try {

              await sendEvaluationPassedEmail(owner.email, owner.name, vendorAccountId, undefined, localAccount.splitBasisAt ?? localAccount.createdAt, localAccount.accountSize, classifyAccountGeneration(localAccount), localAccount.accountStyle as 'track' | 'street' | null | undefined)
                .catch(err => console.error("[Admin Vol] Passed email error [volumetrica/route.ts:245]"))

              await volumetrica.disableAccount(vendorAccountId, 'Evaluation passed - awaiting activation fee')
                .catch(err => console.error('[Admin Vol] Failed to disable eval:', err))

              const activationToken = generateActivationToken(localAccount.id, owner.id)
              const invoice = await createActivationInvoice({
                userId: owner.id,
                evalAccountId: localAccount.id,
                token: activationToken,
                amount: ACTIVATION_FEE,
              })

              if (!invoice) {
                await updateAccount(localAccount.id, { status: 'passed' })
                return NextResponse.json({
                  success: false,
                  error: 'Eval marked as passed but failed to create activation invoice.',
                  newStatus: 'passed',
                }, { status: 500 })
              }

              await updateAccount(localAccount.id, { status: 'awaiting_activation' })

              const sizeKey = volumetrica.numericToSizeKey(localAccount.accountSize)
              const config = volumetrica.getAccountConfig(sizeKey)

              await sendActivationFeeEmail(
                owner.email, owner.name, localAccount.id,
                config.size, config.maxDrawdown,
                undefined, undefined, classifyAccountGeneration(localAccount),
                localAccount.splitBasisAt ?? localAccount.createdAt,
                localAccount.accountStyle,
              ).catch(err => console.error("[Admin Vol] Activation email error [volumetrica/route.ts:278]"))

              console.log("[Admin Vol] ✅ Activation invoice created for eval [volumetrica/route.ts:280]")

              return NextResponse.json({
                success: true,
                message: 'Evaluation passed! Activation fee invoice sent to user.',
                newStatus: 'awaiting_activation',
              })
            } catch (err: any) {
              console.error('[Admin Vol] Activation invoice error:', err)
              await updateAccount(localAccount.id, { status: 'passed' })
              return NextResponse.json({
                success: false,
                error: `Eval marked as passed but activation invoice failed: ${err.message}`,
                newStatus: 'passed',
              }, { status: 500 })
            }
          }

          const userAccountsForGuard = await getAccountsByUserId(owner.id).catch(() => [])
          const existingForEval = userAccountsForGuard.find(a =>
            a.fundedEvalAccountId === localAccount.id
            && a.accountType === 'funded'
            && isLiveFundedAccount(a),
          )
          if (existingForEval) {
            if (localAccount.status !== 'upgraded') {
              await updateAccount(localAccount.id, { status: 'upgraded' }).catch(() => {})
            }
            return NextResponse.json({
              success: true,
              message: 'Funded account already exists for this evaluation — no action taken',
              newStatus: 'upgraded',
              fundedAccountId: existingForEval.id,
              fundedVolumetricaId: existingForEval.volumetricaAccountId,
              alreadyExisted: true,
            })
          }

          const anyFundedForEvalAdmin = userAccountsForGuard.find(a =>
            a.fundedEvalAccountId === localAccount.id
            && a.accountType === 'funded',
          )
          if (anyFundedForEvalAdmin) {
            if (localAccount.status !== 'upgraded') {
              await updateAccount(localAccount.id, { status: 'upgraded' }).catch(() => {})
            }
            return NextResponse.json({
              success: false,
              error: `Eval already has a funded account (id=${anyFundedForEvalAdmin.id}, status=${anyFundedForEvalAdmin.status}). Refusing to mint a second funded. If the existing funded was incorrectly cancelled, reverse the cancellation first.`,
              existingFundedId: anyFundedForEvalAdmin.id,
              existingFundedStatus: anyFundedForEvalAdmin.status,
            }, { status: 409 })
          }

          try {

            console.log("[Admin Vol] Sending passed email to [volumetrica/route.ts:336]")
            await sendEvaluationPassedEmail(owner.email, owner.name, vendorAccountId, undefined, localAccount.splitBasisAt ?? localAccount.createdAt, localAccount.accountSize, classifyAccountGeneration(localAccount), localAccount.accountStyle as 'track' | 'street' | null | undefined)
              .catch(err => console.error("[Admin Vol] Passed email error [volumetrica/route.ts:338]"))

            console.log('[Admin Vol] Disabling evaluation account...')
            await volumetrica.disableAccount(vendorAccountId, 'Evaluation passed - upgraded to funded')
              .catch(err => console.error('[Admin Vol] Failed to disable eval:', err))

            const sizeKey = volumetrica.numericToSizeKey(localAccount.accountSize)
            const config = volumetrica.getAccountConfig(sizeKey, volumetrica.normalizeAccountStyle(localAccount.accountStyle))

            console.log(`[Admin Vol] Creating funded account with rule ${config.fundedRuleId}...`)
            const fundedResult = await volumetrica.createTradingAccount({
              userId: owner.volumetricaUserId,
              description: `Funded Account - ${config.size / 1000}K`,
              accountRuleId: config.fundedRuleId,
            })

            if (!fundedResult.success || !fundedResult.data) {
              await updateAccount(localAccount.id, { status: 'passed' })
              return NextResponse.json({
                success: false,
                error: `Eval marked as passed but funded account creation failed: ${fundedResult.message || 'Unknown'}. Use "Activate Funded" to retry.`,
                newStatus: 'passed',
              }, { status: 500 })
            }

            const fundedVolId = fundedResult.data.accountId
            console.log('[Admin Vol] Funded account created:', fundedVolId)

            await volumetrica.enableAccount(fundedVolId)
            await volumetrica.reactivateUserSubscription(owner.volumetricaUserId)
              .catch(err => console.error('[Admin Vol] Subscription activation error:', err))

            let fundedAccount: any = null
            try {
              fundedAccount = await createAccount({
                userId: owner.id,
                volumetricaAccountId: fundedVolId,
                accountType: 'funded',
                accountSize: config.size,
                status: 'active',
                skipHoldingCap: true,
                billingStyle: localAccount.billingStyle || 'standard',

                accountStyle: localAccount.accountStyle || 'track',
                fundedEvalAccountId: localAccount.id,

                requiresAgreement: true,
              })

              await updateAccount(localAccount.id, {
                status: 'upgraded',
                accountType: 'evaluation'
              })
            } catch (dbError: any) {
              if (isUniqueViolation(dbError)) {
                console.warn(`[Admin Vol] RACE: funded already exists for eval ${localAccount.id}; disposing orphan Vol ${fundedVolId}`)
                await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${localAccount.id} (admin/vol)`)
                  .catch(err => console.error('[Admin Vol] Failed to disable race orphan:', err))
                await logWebhook({
                  source: 'admin-vol',
                  entityId: localAccount.id,
                  entityType: 'account',
                  payload: { race: true, viaUniqueIndex: true, orphanVolId: fundedVolId },
                }).catch(() => {})
                const refreshed = (await getAccountsByUserId(owner.id).catch(() => []))
                  .find(a =>
                    a.fundedEvalAccountId === localAccount.id
                    && a.accountType === 'funded',
                  )
                if (refreshed) {
                  if (localAccount.status !== 'upgraded') {
                    await updateAccount(localAccount.id, { status: 'upgraded' }).catch(() => {})
                  }
                  return NextResponse.json({
                    success: true,
                    message: 'Race detected; existing funded account returned',
                    newStatus: 'upgraded',
                    fundedAccountId: refreshed.id,
                    fundedVolumetricaId: refreshed.volumetricaAccountId,
                    alreadyExisted: true,
                  })
                }
              }
              throw dbError
            }

            console.log("[Admin Vol] Sending funded email to [volumetrica/route.ts:424]")

            const certAccountId = fundedAccount?.id || fundedVolId
            await sendFundedAccountActivatedEmail(
              owner.email, owner.name, certAccountId, config.size, config.maxDrawdown,
              {
                accountStyle: localAccount.accountStyle,
                billingStyle: (fundedAccount ?? localAccount).billingStyle,
                accountCreatedAt: (fundedAccount ?? localAccount).splitBasisAt ?? (fundedAccount ?? localAccount).createdAt,
                fundedCreatedAt: (fundedAccount ?? localAccount).createdAt,
                generation: classifyAccountGeneration(fundedAccount ?? localAccount),
              },
            ).catch(err => console.error("[Admin Vol] Funded email error [volumetrica/route.ts:436]"))

            console.log(`[Admin Vol] ✓ Pass→Funded complete. Eval ${localAccount.id} → Funded ${fundedAccount?.id}`)

            return NextResponse.json({
              success: true,
              message: `Evaluation passed! Funded account created and activated.`,
              newStatus: 'upgraded',
              fundedAccountId: fundedAccount?.id,
              fundedVolumetricaId: fundedVolId,
            })

          } catch (err: any) {
            console.error('[Admin Vol] Error during funded creation:', err)
            await updateAccount(localAccount.id, { status: 'passed' })
            return NextResponse.json({
              success: false,
              error: `Eval marked as passed but funded creation failed: ${err.message}. Use "Activate Funded" to retry.`,
              newStatus: 'passed',
            }, { status: 500 })
          }
        }

        if (isFailing && localAccount) {
          const refreshed = await setAccountFailedWithResetWindow(localAccount.id)
          const owner = await getUserById(localAccount.userId)
          if (owner) {
            console.log("[Admin Vol] Sending failed email to [volumetrica/route.ts:463]")
            await sendEvaluationFailedEmail(owner.email, owner.name, vendorAccountId, reason || 'Evaluation failed', {
              accountLocalId: localAccount.id,
              accountSize: localAccount.accountSize,
              billingStyle: localAccount.billingStyle ?? 'standard',
              resetEligibleUntil: refreshed?.resetEligibleUntil ?? null,
              accountStyle: localAccount.accountStyle ?? null,
              accountType: localAccount.accountType ?? null,

              splitBasisAt: localAccount.splitBasisAt ?? null,
              createdAt: localAccount.createdAt ?? null,
            })
              .catch(err => console.error("[Admin Vol] Failed email error [volumetrica/route.ts:475]"))
          }
          return NextResponse.json({
            success: true,
            message: 'Account marked as failed. User notified by email.',
            newStatus: 'failed',
          })
        }

        if (localAccount && newLocalStatus) {
          await updateAccount(localAccount.id, { status: newLocalStatus })

          if (newLocalStatus === 'active') {
            await stampAdminReactivated(localAccount.id)
          }
        }

        return NextResponse.json({
          success: true,
          message: `Account status changed to ${newLocalStatus}`,
          newStatus: newLocalStatus,
        })
      }

      case 'fail': {
        result = await volumetrica.changeAccountStatus(vendorAccountId, 4, reason || 'Evaluation failed')

        if (!result?.success) {
          return NextResponse.json({
            error: 'Volumetrica API error: ' + (result?.message || 'Unknown error')
          }, { status: 500 })
        }

        if (localAccount) {
          const refreshed = await setAccountFailedWithResetWindow(localAccount.id)
          const owner = await getUserById(localAccount.userId)
          if (owner) {
            console.log("[Admin Vol] Sending failed email to [volumetrica/route.ts:512]")
            await sendEvaluationFailedEmail(owner.email, owner.name, vendorAccountId, reason || 'Evaluation failed', {
              accountLocalId: localAccount.id,
              accountSize: localAccount.accountSize,
              billingStyle: localAccount.billingStyle ?? 'standard',
              resetEligibleUntil: refreshed?.resetEligibleUntil ?? null,
              accountStyle: localAccount.accountStyle ?? null,
              accountType: localAccount.accountType ?? null,

              splitBasisAt: localAccount.splitBasisAt ?? null,
              createdAt: localAccount.createdAt ?? null,
            })
              .catch(err => console.error("[Admin Vol] Failed email error [volumetrica/route.ts:524]"))
          }
        }

        return NextResponse.json({
          success: true,
          message: 'Account marked as failed. User notified by email.',
          newStatus: 'failed',
        })
      }

      case 'unlockActivation': {
        if (!localAccount) {
          return NextResponse.json({ error: 'Account not found in local DB' }, { status: 404 })
        }
        if (localAccount.accountType !== 'evaluation') {
          return NextResponse.json({ error: 'Only evaluation accounts can be unlocked' }, { status: 400 })
        }
        if (!isActivationBilling(localAccount.billingStyle)) {
          return NextResponse.json({ error: 'Only activation-billing accounts can be unlocked' }, { status: 400 })
        }
        if (localAccount.status !== 'disabled' && localAccount.status !== 'active') {
          return NextResponse.json({ error: `Account is ${localAccount.status} — only disabled or active accounts can be unlocked` }, { status: 400 })
        }

        const existingInvoice = await getActivationInvoiceByEvalAccount(localAccount.id)
        if (!existingInvoice) {
          return NextResponse.json({
            error: 'No activation invoice exists for this account — it has not passed evaluation yet. Refusing to unlock.',
          }, { status: 400 })
        }

        const owner = await getUserById(localAccount.userId)
        if (!owner) {
          return NextResponse.json({ error: 'Account owner not found' }, { status: 404 })
        }

        if (localAccount.status === 'active') {
          const disableResult = await volumetrica.disableAccount(
            vendorAccountId,
            'Re-closing passed evaluation — restoring activation flow',
          )
          if (!disableResult.success) {
            console.warn('[Admin Vol] Re-disable in Volumetrica returned non-success (continuing):', disableResult.message)

          }
        }

        const activationToken = generateActivationToken(localAccount.id, owner.id)
        if (existingInvoice.status !== 'pending') {
          const newInvoice = await createActivationInvoice({
            userId: owner.id,
            evalAccountId: localAccount.id,
            token: activationToken,
            amount: ACTIVATION_FEE,
          })
          if (!newInvoice) {
            return NextResponse.json({ error: 'Failed to create activation invoice. Check server logs.' }, { status: 500 })
          }
        } else {
          await updateActivationInvoice(existingInvoice.id, { token: activationToken })
        }

        await updateAccount(localAccount.id, { status: 'awaiting_activation' })

        const sizeKey = volumetrica.numericToSizeKey(localAccount.accountSize)
        const config = volumetrica.getAccountConfig(sizeKey)

        await sendActivationFeeEmail(
          owner.email, owner.name, localAccount.id,
          config.size, config.maxDrawdown,
          undefined, undefined, classifyAccountGeneration(localAccount),
          localAccount.splitBasisAt ?? localAccount.createdAt,
          localAccount.accountStyle,
        )

        console.log("[Admin Vol] Unlocked activation for [volumetrica/route.ts:600]")

        return NextResponse.json({
          success: true,
          message: `Account unlocked & activation email sent to ${owner.email}`,
          newStatus: 'awaiting_activation',
        })
      }

      case 'resendActivation': {
        if (!localAccount) {
          return NextResponse.json({ error: 'Account not found in local DB' }, { status: 404 })
        }
        if (localAccount.status !== 'awaiting_activation' && localAccount.status !== 'passed') {
          return NextResponse.json({ error: 'Account is not in passed or awaiting_activation status' }, { status: 400 })
        }
        if (localAccount.accountType !== 'evaluation') {
          return NextResponse.json({ error: 'Only evaluation accounts can receive activation emails' }, { status: 400 })
        }

        const owner = await getUserById(localAccount.userId)
        if (!owner) {
          return NextResponse.json({ error: 'Account owner not found' }, { status: 404 })
        }

        const activationToken = generateActivationToken(localAccount.id, owner.id)

        const existingInvoice = await getActivationInvoiceByEvalAccount(localAccount.id)
        if (!existingInvoice || existingInvoice.status !== 'pending') {
          const newInvoice = await createActivationInvoice({
            userId: owner.id,
            evalAccountId: localAccount.id,
            token: activationToken,
            amount: ACTIVATION_FEE,
          })
          if (!newInvoice) {
            console.error(`[Admin Vol] Failed to create activation invoice for eval ${localAccount.id}`)
            return NextResponse.json({ error: 'Failed to create activation invoice. Check server logs.' }, { status: 500 })
          }
        } else {

          await updateActivationInvoice(existingInvoice.id, { token: activationToken })
        }

        if (localAccount.status === 'passed') {
          await updateAccount(localAccount.id, { status: 'awaiting_activation' })
        }

        const sizeKey = volumetrica.numericToSizeKey(localAccount.accountSize)
        const config = volumetrica.getAccountConfig(sizeKey)

        await sendActivationFeeEmail(
          owner.email, owner.name, localAccount.id,
          config.size, config.maxDrawdown,
          undefined, undefined, classifyAccountGeneration(localAccount),
          localAccount.splitBasisAt ?? localAccount.createdAt,
          localAccount.accountStyle,
        )

        console.log("[Admin Vol] Resent activation email for account [volumetrica/route.ts:659]")

        return NextResponse.json({
          success: true,
          message: `Activation fee email sent to ${owner.email}`,
          newStatus: 'awaiting_activation',
        })
      }

      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }

    let resolvedLocalStatus: string | null = newLocalStatus

    console.log('[Admin Vol] Result: success=%s', result?.success)

    if (!result?.success) {
      return NextResponse.json({
        error: 'Volumetrica API error: ' + (result?.message || 'Unknown error')
      }, { status: 500 })
    }

    if (localAccount && newLocalStatus) {

      resolvedLocalStatus = action === 'enable'
        ? await resolveActivationStatusForRow(localAccount.id, newLocalStatus)
        : newLocalStatus
      await updateAccount(localAccount.id, {
        status: resolvedLocalStatus,
        ...(action === 'enable' && localAccount.provisioningStatus === 'failed'
          ? { provisioningStatus: 'completed' }
          : {}),
      })

      if (resolvedLocalStatus === 'active') {
        await stampAdminReactivated(localAccount.id)
      }
    }

    return NextResponse.json({
      success: true,
      message: `Account ${action} successful${enableWarning}`,
      newStatus: resolvedLocalStatus,
    })
  } catch (error: any) {
    console.error('[Admin Vol] Error:', error)
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  } finally {
    if (billingRefreshUserId) {
      refreshUserBillingState(billingRefreshUserId).catch(err =>
        console.error('[Admin Vol] refreshUserBillingState failed:', err?.message)
      )
    }
  }
}
