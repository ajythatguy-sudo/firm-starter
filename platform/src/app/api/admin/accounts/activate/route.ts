import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountById, getAccountsByUserId, updateAccount, createAccount, logWebhook } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendFundedAccountActivatedEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { isLiveFundedAccount, classifyAccountGeneration } from '@/lib/accountRules'
import { isUniqueViolation } from '@/lib/db-errors'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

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
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const body = await request.json()
    const { accountId } = body

    if (!accountId) {
      return NextResponse.json({ error: 'Account ID required' }, { status: 400 })
    }

    const evalAccount = await getAccountById(accountId)
    if (!evalAccount) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const providerFence = adminAccountProviderFencePayload(
      'Admin evaluation activation',
      resolveStoredAccountProvider(evalAccount),
      ['volumetrica'],
    )
    if (providerFence) {
      return NextResponse.json(providerFence, { status: 409 })
    }

    if (evalAccount.accountType !== 'evaluation') {
      return NextResponse.json({ error: 'Account is not an evaluation account' }, { status: 400 })
    }

    if (!['passed', 'awaiting_activation'].includes(evalAccount.status)) {
      return NextResponse.json({ error: 'Account has not passed evaluation yet' }, { status: 400 })
    }

    const accountOwner = await getUserById(evalAccount.userId)
    if (!accountOwner) {
      return NextResponse.json({ error: 'Account owner not found' }, { status: 404 })
    }

    if (!accountOwner.volumetricaUserId) {
      return NextResponse.json({ error: 'User does not have a Volumetrica account' }, { status: 400 })
    }

    const accountSizeKey = volumetrica.numericToSizeKey(evalAccount.accountSize)

    const accountConfig = volumetrica.getAccountConfig(accountSizeKey, volumetrica.normalizeAccountStyle(evalAccount.accountStyle))

    const userAccounts = await getAccountsByUserId(accountOwner.id).catch(() => [])
    const existingFunded = userAccounts.find(a =>
      a.fundedEvalAccountId === evalAccount.id
      && a.accountType === 'funded'
      && isLiveFundedAccount(a),
    )
    if (existingFunded) {
      if (evalAccount.status !== 'upgraded') {
        await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
      }
      return NextResponse.json({
        success: true,
        message: 'Funded account already exists for this evaluation — no action taken',
        fundedAccount: existingFunded,
        volumetricaAccountId: existingFunded.volumetricaAccountId,
        alreadyExisted: true,
      })
    }

    const anyFundedForEval = userAccounts.find(a =>
      a.fundedEvalAccountId === evalAccount.id
      && a.accountType === 'funded',
    )
    if (anyFundedForEval) {
      if (evalAccount.status !== 'upgraded') {
        await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
      }
      return NextResponse.json({
        success: false,
        error: `Eval already has a funded account (id=${anyFundedForEval.id}, status=${anyFundedForEval.status}). Refusing to mint a second funded. If the existing funded was incorrectly cancelled, reverse the cancellation first.`,
        existingFundedId: anyFundedForEval.id,
        existingFundedStatus: anyFundedForEval.status,
      }, { status: 409 })
    }

    try {

      await volumetrica.disableAccount(evalAccount.volumetricaAccountId, 'Upgraded to funded account')

      const fundedResult = await volumetrica.createTradingAccount({
        userId: accountOwner.volumetricaUserId,
        description: `Funded Account`,
        accountRuleId: accountConfig.fundedRuleId,
      })

      if (!fundedResult.success || !fundedResult.data) {
        throw new Error(fundedResult.message || 'Failed to create funded account in Volumetrica')
      }

      const fundedVolId = fundedResult.data.accountId

      await volumetrica.enableAccount(fundedVolId)

      let fundedAccount: any = null
      try {
        fundedAccount = await createAccount({
          userId: accountOwner.id,
          volumetricaAccountId: fundedVolId,
          accountType: 'funded',
          accountSize: accountConfig.size,
          status: 'active',
          skipHoldingCap: true,
          billingStyle: evalAccount.billingStyle || 'standard',
          fundedEvalAccountId: evalAccount.id,

          requiresAgreement: true,
        })

        await updateAccount(evalAccount.id, {
          status: 'upgraded',
          accountType: 'evaluation'
        })
      } catch (dbError: any) {
        if (isUniqueViolation(dbError)) {
          console.warn(`[Activate] RACE: funded already exists for eval ${evalAccount.id}; disposing orphan Vol ${fundedVolId}`)
          await volumetrica.disableAccount(fundedVolId, `Race with concurrent pass for eval ${evalAccount.id} (admin/activate)`)
            .catch(err => console.error('[Activate] Failed to disable race orphan:', err))
          await logWebhook({
            source: 'admin-activate',
            entityId: evalAccount.id,
            entityType: 'account',
            payload: { race: true, viaUniqueIndex: true, orphanVolId: fundedVolId },
          }).catch(() => {})
          const refreshed = await getAccountsByUserId(accountOwner.id).catch(() => [])
          const existing = refreshed.find(a =>
            a.fundedEvalAccountId === evalAccount.id
            && a.accountType === 'funded',
          )
          if (existing) {
            if (evalAccount.status !== 'upgraded') {
              await updateAccount(evalAccount.id, { status: 'upgraded' }).catch(() => {})
            }
            return NextResponse.json({
              success: true,
              message: 'Race detected; existing funded account returned',
              fundedAccount: existing,
              volumetricaAccountId: existing.volumetricaAccountId,
              alreadyExisted: true,
            })
          }
        }
        throw dbError
      }

      await sendFundedAccountActivatedEmail(
        accountOwner.email,
        accountOwner.name,
        fundedAccount?.id || fundedVolId,
        accountConfig.size,
        accountConfig.maxDrawdown,
        {
          accountStyle: evalAccount.accountStyle,
          billingStyle: (fundedAccount ?? evalAccount).billingStyle,
          accountCreatedAt: (fundedAccount ?? evalAccount).splitBasisAt ?? (fundedAccount ?? evalAccount).createdAt,
          fundedCreatedAt: (fundedAccount ?? evalAccount).createdAt,
          generation: classifyAccountGeneration(fundedAccount ?? evalAccount),
        },
      ).catch(err => console.error("[Activate] Email send error (non-fatal) [activate/route.ts:195]"))

      return NextResponse.json({
        success: true,
        message: 'Funded account activated successfully',
        fundedAccount,
        volumetricaAccountId: fundedVolId,
      })

    } catch (err: any) {
      console.error('Failed to activate funded account:', err)
      return NextResponse.json({
        error: 'Failed to create funded account in Volumetrica',
        details: err.message
      }, { status: 500 })
    }

  } catch (error: any) {
    console.error('Activate account error:', error)
    return NextResponse.json({ error: error.message || 'Failed to activate account' }, { status: 500 })
  }
}
