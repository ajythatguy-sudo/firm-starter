import {
  createAccount, updateUser,
  getUserByEmail, createPasswordlessUser, createAuthToken, setPendingAccountGrant,
  refreshExactVolumetricaBillingStateStrict,
  type User, type Account,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendAccountCreatedEmail, sendFundedAccountActivatedEmail, sendGrantedAccountWelcomeEmail } from '@/lib/email'
import { classifyAccountGeneration } from '@/lib/accountRules'

export type GrantAccountType = 'evaluation' | 'funded'
export type GrantBillingStyle = 'standard' | 'activation' | 'instant'

export interface GrantAccountParams {
  accountType: GrantAccountType
  accountSize: 25000 | 50000 | 100000 | 150000
  billingStyle: GrantBillingStyle

  accountStyle?: volumetrica.AccountStyle
}

export interface GrantAccountResult {
  account: Account
  volumetricaAccountId: string
  volumetricaUserId: string

  emailSent: boolean

  emailError?: string

  vendorEnabled: boolean

  vendorEnableError?: string
}

export class GrantAccountError extends Error {
  constructor(
    message: string,
    public stage: 'vol_user' | 'vol_account' | 'db' | 'precondition',

    public volumetricaAccountId?: string,
  ) {
    super(message)
    this.name = 'GrantAccountError'
  }
}

export async function provisionAccountForUser(
  user: User,
  params: GrantAccountParams,
): Promise<GrantAccountResult> {
  if (!user.name || !user.surname) {
    throw new GrantAccountError(
      'User profile is incomplete: name and surname are required before Volumetrica provisioning.',
      'precondition',
    )
  }

  const sizeKey = volumetrica.numericToSizeKey(params.accountSize)

  const accountStyle = volumetrica.normalizeAccountStyle(params.accountStyle)
  const config = volumetrica.getAccountConfig(sizeKey, accountStyle)

  let volumetricaUserId = user.volumetricaUserId
  let volumetricaPassword = user.volumetricaPassword

  if (!volumetricaUserId) {
    const volUserResult = await volumetrica.getOrCreateUser({
      email: user.email,
      name: user.name,
      surname: user.surname,
      mobilePhone: user.phone || undefined,
      country: user.country || undefined,
    })

    if (!volUserResult.success || !volUserResult.data) {
      const detailsStr = volUserResult.details ? ` (${volUserResult.details.join(', ')})` : ''
      throw new GrantAccountError(
        'Failed to create Volumetrica user: ' + (volUserResult.message || 'Unknown error') + detailsStr,
        'vol_user',
      )
    }
    volumetricaUserId = volUserResult.data.userId
    volumetricaPassword = volUserResult.data.password

    const updateData: any = { volumetricaUserId }
    if (volumetricaPassword) updateData.volumetricaPassword = volumetricaPassword
    await updateUser(user.id, updateData)
  }

  const accountRuleId = params.accountType === 'funded' ? config.fundedRuleId : config.evalRuleId

  const accountResult = await volumetrica.createTradingAccount({
    userId: volumetricaUserId,
    description: `${params.accountType === 'funded' ? 'Funded' : 'Evaluation'} Account`,
    accountRuleId,

    expirationDays: params.accountType === 'funded' ? undefined : volumetrica.getEvalExpiryDays(),
  })

  if (!accountResult.success || !accountResult.data) {
    throw new GrantAccountError(
      'Failed to create Volumetrica account: ' + (accountResult.message || 'Unknown error'),
      'vol_account',
    )
  }

  const enableResult = await volumetrica.enableAccount(accountResult.data.accountId)
  const vendorEnabled = enableResult?.success === true
  const vendorEnableError = vendorEnabled
    ? undefined
    : (enableResult?.message || 'Volumetrica did not confirm the account was enabled')
  if (!vendorEnabled) {

    console.error("Application diagnostic [lib/grant-account.ts:115]"
    )
  }

  let account: Account
  try {
    account = await createAccount({
      userId: user.id,
      volumetricaAccountId: accountResult.data.accountId,
      accountType: params.accountType,
      accountSize: params.accountSize,
      status: 'active',

      ...(vendorEnabled ? {} : { provisioningStatus: 'failed' as const }),
      skipHoldingCap: true,
      billingStyle: params.billingStyle,

      accountStyle,
      fundedEvalAccountId: undefined,

      requiresAgreement: true,

      giveawayStatus: 'confirmed',
    })
  } catch (err: any) {
    throw new GrantAccountError(
      `Volumetrica account ${accountResult.data.accountId} was created but the local DB insert failed: ${err?.message ?? 'unknown'}`,
      'db',
      accountResult.data.accountId,
    )
  }

  await refreshExactVolumetricaBillingStateStrict(
    user.id,
    volumetricaUserId,
    { verifyVendorState: 'active' },
  ).catch(err =>
    console.error(
      '[provisionAccountForUser] Strict subscription activation error '
      + '(retry armed):',
      err,
    ),
  )

  let emailSent = false
  let emailError: string | undefined
  try {
    if (!vendorEnabled) {

      throw new Error(
        `welcome email SUPPRESSED — the Volumetrica account was created but never enabled (${vendorEnableError}). `
        + 'Repair the account, then resend the welcome email.',
      )
    }
    if (params.accountType === 'funded') {
      await sendFundedAccountActivatedEmail(
        user.email,
        user.name,
        account?.id || accountResult.data.accountId,
        params.accountSize,
        config.maxDrawdown,
        {
          tradingEmail: user.email,
          tradingPassword: volumetricaPassword || undefined,
          accountStyle,
          billingStyle: params.billingStyle,
          accountCreatedAt: account.splitBasisAt ?? account.createdAt,
          fundedCreatedAt: account.createdAt,
          generation: classifyAccountGeneration(account),
        },
      )
    } else {
      await sendAccountCreatedEmail(
        user.email,
        user.name,
        accountResult.data.accountId,
        user.email,
        volumetricaPassword || undefined,
        params.accountSize,
        accountStyle,
      )
    }
    emailSent = true
  } catch (err: any) {
    emailError = err?.message ?? 'unknown email error'
    console.error("[provisionAccountForUser] [lib/grant-account.ts:202]")
  }

  return {
    account,
    volumetricaAccountId: accountResult.data.accountId,
    volumetricaUserId,
    emailSent,
    emailError,
    vendorEnabled,
    vendorEnableError,
  }
}

export interface GrantOrQueueResult {

  status: 'granted' | 'queued' | 'failed' | 'orphaned'

  accountId?: string

  volumetricaAccountId?: string

  userId?: string

  emailSent?: boolean

  detail?: string
}

export async function grantOrQueueAccountByEmail(
  emailRaw: string,
  params: GrantAccountParams,
  meta: { grantedByEmail: string },
): Promise<GrantOrQueueResult> {
  const email = (emailRaw || '').trim().toLowerCase()
  if (!email) return { status: 'failed', detail: 'empty email' }
  try {
    let user = await getUserByEmail(email)

    if (!user) {
      try {
        const placeholder = await createPasswordlessUser({ email, name: '', surname: '' })
        return await queuePendingGrant(placeholder.id, email, params, meta)
      } catch (err: any) {
        if (err?.message === 'Email already registered') {
          user = await getUserByEmail(email)
        } else {
          throw err
        }
      }
    }

    if (!user) return { status: 'failed', detail: 'could not create or fetch user' }

    if (!user.name || !user.surname) {
      return await queuePendingGrant(user.id, email, params, meta)
    }

    const result = await provisionAccountForUser(user, params)
    return {
      status: 'granted',
      accountId: result.account?.id,
      userId: user.id,
      emailSent: result.emailSent,
      detail: result.emailError,
    }
  } catch (err: any) {

    if (err instanceof GrantAccountError && err.volumetricaAccountId) {
      return { status: 'orphaned', volumetricaAccountId: err.volumetricaAccountId, detail: err.message }
    }
    const detail = err instanceof GrantAccountError ? err.message : (err?.message ?? 'unknown error')
    return { status: 'failed', detail }
  }
}

async function queuePendingGrant(
  userId: string,
  email: string,
  params: GrantAccountParams,
  meta: { grantedByEmail: string },
): Promise<GrantOrQueueResult> {
  await setPendingAccountGrant(userId, {
    accountType: params.accountType,
    accountSize: params.accountSize,
    billingStyle: params.billingStyle,

    accountStyle: params.accountStyle,
    grantedByEmail: meta.grantedByEmail,
    grantedAt: new Date().toISOString(),
  })
  let emailSent = false
  let detail: string | undefined
  try {
    const setPwdToken = await createAuthToken({
      userId,
      source: 'welcome_email',
      expiresInSeconds: 7 * 24 * 60 * 60,
      requestedBy: meta.grantedByEmail,
    })
    await sendGrantedAccountWelcomeEmail({
      to: email,
      name: '',
      setPasswordToken: setPwdToken,
      accountType: params.accountType,
      accountSize: params.accountSize,
      accountStyle: params.accountStyle,
      billingStyle: params.billingStyle,
    })
    emailSent = true
  } catch (err: any) {
    detail = err?.message ?? 'welcome email failed'
  }
  return { status: 'queued', userId, emailSent, detail }
}
