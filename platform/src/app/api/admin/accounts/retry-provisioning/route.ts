import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById, getAccountById, updateAccount, updateUser,
  getAccountsByUserId, acquireUserProvisioningLock, releaseUserProvisioningLock,
  resolveActivationStatusForRow,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendAccountCreatedEmail, sendFundedAccountActivatedEmail } from '@/lib/email'
import { classifyAccountGeneration } from '@/lib/accountRules'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

const TERMINAL_ACCOUNT_STATUSES = new Set(['cancelled', 'expired', 'upgraded', 'failed'])

export async function POST(request: NextRequest) {
  let userLockKey = ''
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    const { accountId } = await request.json()
    if (!accountId) return NextResponse.json({ error: 'Account ID required' }, { status: 400 })

    let account = await getAccountById(accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    const providerFence = adminAccountProviderFencePayload(
      'Provisioning retry',
      resolveStoredAccountProvider(account),
      ['volumetrica'],
    )
    if (providerFence) {
      return NextResponse.json(providerFence, { status: 409 })
    }

    if (account.volumetricaAccountId !== 'pending') {
      return NextResponse.json({
        error:
          'Provisioning retry refused because this account no longer has the '
          + 'exact pending vendor placeholder. Use dry-run repair diagnostics; '
          + 'no account link was changed.',
        code: 'provisioning_retry_source_not_pending',
      }, { status: 409 })
    }

    if (TERMINAL_ACCOUNT_STATUSES.has(String(account.status))) {
      return NextResponse.json({
        error:
          `Provisioning retry refused: account status '${account.status}' is `
          + 'terminal. Reactivate the account first if this retry is intentional. '
          + 'No account link was changed.',
        code: 'provisioning_retry_source_terminal_status',
      }, { status: 409 })
    }

    userLockKey = account.userId
    const lockAcquired = await acquireUserProvisioningLock(userLockKey)
    if (!lockAcquired) {
      userLockKey = ''
      return NextResponse.json(
        { error: 'Another provisioning flow is in progress for this user — wait a few seconds and try again' },
        { status: 409 },
      )
    }

    const currentAccount = await getAccountById(accountId)
    const sourceUnchanged = (
      currentAccount
      && currentAccount.userId === account.userId
      && (currentAccount.provider ?? null) === (account.provider ?? null)
      && currentAccount.volumetricaAccountId === 'pending'
      && (currentAccount.externalAccountId ?? null)
        === (account.externalAccountId ?? null)
      && (currentAccount.externalUserId ?? null)
        === (account.externalUserId ?? null)
      && (currentAccount.provisioningStatus ?? null)
        === (account.provisioningStatus ?? null)
      && !TERMINAL_ACCOUNT_STATUSES.has(String(currentAccount.status))
    )
    if (!sourceUnchanged) {
      return NextResponse.json({
        error:
          'Provisioning retry source changed while waiting for its lock; '
          + 'refresh before retrying. No account link was changed.',
        code: 'provisioning_retry_source_changed',
      }, { status: 409 })
    }
    account = currentAccount

    const user = await getUserById(account.userId)
    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 },
      )
    }

    const sizeKey = volumetrica.numericToSizeKey(account.accountSize)

    const accountConfig = volumetrica.getAccountConfig(sizeKey, volumetrica.normalizeAccountStyle(account.accountStyle))
    const isInstantFunded = account.billingStyle === 'instant'

    let volumetricaUserId = user.volumetricaUserId
    let volumetricaPassword = user.volumetricaPassword

    if (!volumetricaUserId) {
      const userResult = await volumetrica.createUser({
        email: user.email,
        name: user.name,
        surname: user.surname,
        mobilePhone: user.phone,
        country: user.country,
      })

      if (!userResult.success || !userResult.data) {
        const errorMsg = `Failed to create Volumetrica user: ${userResult.message || 'Unknown error'}`
        await updateAccount(accountId, { provisioningError: errorMsg })
        return NextResponse.json({ error: errorMsg }, { status: 502 })
      }

      volumetricaUserId = userResult.data.userId
      volumetricaPassword = userResult.data.password
      await updateUser(user.id, { volumetricaUserId, volumetricaPassword })
    }

    const ruleId = isInstantFunded ? accountConfig.fundedRuleId : accountConfig.evalRuleId
    let volAccountId = ''
    const userAccounts = await getAccountsByUserId(user.id)
    const linkedVolIds = new Set(
      userAccounts.map(a => a.volumetricaAccountId).filter(v => v && v !== 'pending')
    )
    try {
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
          console.log(`[Retry] Reusing unlinked Vol account ${volAccountId} (rule ${ruleId}, status=${realStatus}) — avoiding double-create`)
          break
        }
      }
    } catch (err: any) {
      console.warn('[Retry] Vol orphan-list check failed (non-fatal, will create new):', err?.message)
    }

    if (!volAccountId) {
      const description = isInstantFunded
        ? `Funded Account - $${accountConfig.size / 1000}K (Instant)`
        : accountConfig.description

      const accountResult = await volumetrica.createTradingAccount({
        userId: volumetricaUserId,
        description,
        accountRuleId: ruleId,
        platform: user.platform ?? 0,

        expirationDays: isInstantFunded ? undefined : volumetrica.getEvalExpiryDays(),
      })

      if (!accountResult.success || !accountResult.data) {
        const errorMsg = `Failed to create Volumetrica account: ${accountResult.message || 'Unknown error'}`
        await updateAccount(accountId, { provisioningError: errorMsg })
        return NextResponse.json({ error: errorMsg }, { status: 502 })
      }
      volAccountId = accountResult.data.accountId
    }

    await volumetrica.enableAccount(volAccountId)
    await volumetrica.reactivateUserSubscription(volumetricaUserId)
      .catch(err => console.error('[Retry] Subscription reactivation error:', err?.message))

    const retryStatus = await resolveActivationStatusForRow(accountId, 'active')
    await updateAccount(accountId, {
      volumetricaAccountId: volAccountId,
      status: retryStatus,
      provisioningStatus: 'completed',
      provisioningError: undefined,
    })

    if (isInstantFunded) {
      await sendFundedAccountActivatedEmail(
        user.email, user.name, accountId, accountConfig.size, accountConfig.maxDrawdown,
        {
          accountStyle: account.accountStyle,
          billingStyle: account.billingStyle,
          accountCreatedAt: account.splitBasisAt ?? account.createdAt,
          fundedCreatedAt: account.createdAt,
          generation: classifyAccountGeneration(account),
        },
      ).catch(err => console.error("[Retry] Email failed [retry-provisioning/route.ts:210]"))
    } else {
      await sendAccountCreatedEmail(
        user.email, user.name, volAccountId,
        user.email, volumetricaPassword || undefined, accountConfig.size,
        account.accountStyle as 'track' | 'street' | undefined
      ).catch(err => console.error("[Retry] Email failed [retry-provisioning/route.ts:216]"))
    }

    return NextResponse.json({
      success: true,
      volumetricaAccountId: volAccountId,
      message: 'Account provisioned successfully',
    })
  } catch (error: any) {
    console.error('[Retry Provisioning] Error:', error)
    return NextResponse.json({ error: error.message || 'Retry failed' }, { status: 500 })
  } finally {
    if (userLockKey) {
      await releaseUserProvisioningLock(userLockKey).catch(() => {})
    }
  }
}
