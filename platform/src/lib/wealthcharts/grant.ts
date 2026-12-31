import {
  createAccount,
  getAccountByExternalAccountIdStrict,
  getAccountsByUserIdStrict,
  wealthchartsSeatConfirmedEnabledExact,
  markWealthchartsSeatConfirmedEnabledExact,
  clearWealthchartsSeatConfirmedEnabledExact,
  type User,
  type Account,
} from '@/lib/db'
import * as wc from '@/lib/wealthcharts'
import { getAccountRules, classifyAccountGeneration, type AccountStyle } from '@/lib/accountRules'
import { isWealthchartsSeatLiveStatus } from '@/lib/wealthcharts-seat-state'
import { sendWealthchartsAccountCreatedEmail, sendFundedAccountActivatedEmail } from '@/lib/email'
import {
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld,
  withWealthchartsUserSeatMutationLease,
} from '@/lib/wealthcharts-account-mutation-lease'

function normalizeAccountStyle(style: string | null | undefined): AccountStyle {
  return style === 'street' ? 'street' : 'track'
}

export type WcGrantAccountType = 'evaluation' | 'funded'

export interface WcGrantParams {
  accountType: WcGrantAccountType
  accountSize: 25000 | 50000 | 100000 | 150000
  billingStyle?: string

  accountStyle?: string
  fundedEvalAccountId?: string

  requiresAgreement?: boolean

  skipHoldingCap?: boolean

  giveawayStatus?: 'confirmed' | 'possible'

  reuseVendorAccountId?: string

  stripePaymentId?: string

  cartIndex?: number
  cartTotalCount?: number

  initiallyDisabled?: boolean

  deferEmail?: boolean
}

export interface WcGrantResult {
  account: Account
  vendorAccountId: string
  vendorUserId: string
  emailSent: boolean
  emailError?: string
}

export class WealthChartsGrantError extends Error {
  constructor(
    message: string,
    public stage: 'precondition' | 'wc_user' | 'wc_account' | 'wc_permissions' | 'wc_product_risk' | 'wc_equity_run' | 'db',

    public vendorAccountId?: string,
  ) {
    super(message)
    this.name = 'WealthChartsGrantError'
  }
}

const WC_PLATFORM_URL = process.env.WEALTHCHARTS_PLATFORM_URL || 'https://app.wealthcharts.com/login'

function needsState(country: string): boolean {
  const c = country.trim().toLowerCase()
  return ['us', 'usa', 'united states', 'united states of america', 'ca', 'can', 'canada'].includes(c)
}

function fallbackStateFor(country: string): string {
  const c = country.trim().toLowerCase()
  if (['ca', 'can', 'canada'].includes(c)) return 'ON'
  return 'FL'
}

const US_STATES: Record<string, string> = {
  al: 'AL', alabama: 'AL', ak: 'AK', alaska: 'AK', az: 'AZ', arizona: 'AZ', ar: 'AR', arkansas: 'AR',
  ca: 'CA', california: 'CA', co: 'CO', colorado: 'CO', ct: 'CT', connecticut: 'CT', de: 'DE', delaware: 'DE',
  fl: 'FL', florida: 'FL', ga: 'GA', georgia: 'GA', hi: 'HI', hawaii: 'HI', id: 'ID', idaho: 'ID',
  il: 'IL', illinois: 'IL', in: 'IN', indiana: 'IN', ia: 'IA', iowa: 'IA', ks: 'KS', kansas: 'KS',
  ky: 'KY', kentucky: 'KY', la: 'LA', louisiana: 'LA', me: 'ME', maine: 'ME', md: 'MD', maryland: 'MD',
  ma: 'MA', massachusetts: 'MA', mi: 'MI', michigan: 'MI', mn: 'MN', minnesota: 'MN', ms: 'MS', mississippi: 'MS',
  mo: 'MO', missouri: 'MO', mt: 'MT', montana: 'MT', ne: 'NE', nebraska: 'NE', nv: 'NV', nevada: 'NV',
  nh: 'NH', 'new hampshire': 'NH', nj: 'NJ', 'new jersey': 'NJ', nm: 'NM', 'new mexico': 'NM',
  ny: 'NY', 'new york': 'NY', nc: 'NC', 'north carolina': 'NC', nd: 'ND', 'north dakota': 'ND',
  oh: 'OH', ohio: 'OH', ok: 'OK', oklahoma: 'OK', or: 'OR', oregon: 'OR', pa: 'PA', pennsylvania: 'PA',
  ri: 'RI', 'rhode island': 'RI', sc: 'SC', 'south carolina': 'SC', sd: 'SD', 'south dakota': 'SD',
  tn: 'TN', tennessee: 'TN', tx: 'TX', texas: 'TX', ut: 'UT', utah: 'UT', vt: 'VT', vermont: 'VT',
  va: 'VA', virginia: 'VA', wa: 'WA', washington: 'WA', wv: 'WV', 'west virginia': 'WV',
  wi: 'WI', wisconsin: 'WI', wy: 'WY', wyoming: 'WY', dc: 'DC', 'district of columbia': 'DC',

}
const CA_PROVINCES: Record<string, string> = {
  ab: 'AB', alberta: 'AB', bc: 'BC', 'british columbia': 'BC', mb: 'MB', manitoba: 'MB',
  nb: 'NB', 'new brunswick': 'NB', nl: 'NL', 'newfoundland and labrador': 'NL', newfoundland: 'NL',
  ns: 'NS', 'nova scotia': 'NS', nt: 'NT', 'northwest territories': 'NT', nu: 'NU', nunavut: 'NU',
  on: 'ON', ontario: 'ON', pe: 'PE', 'prince edward island': 'PE', qc: 'QC', quebec: 'QC',
  sk: 'SK', saskatchewan: 'SK', yt: 'YT', yukon: 'YT',
}

function canonicalizeStateForWc(country: string, raw: string | null | undefined): string {
  const table = ['ca', 'can', 'canada'].includes(country.trim().toLowerCase()) ? CA_PROVINCES : US_STATES
  const key = (raw || '').replace(/\./g, '').replace(/\s+/g, ' ').trim().toLowerCase()
  return table[key] || fallbackStateFor(country)
}

export async function provisionWealthchartsAccount(
  user: User,
  params: WcGrantParams,
): Promise<WcGrantResult> {
  if (!user.name || !user.surname) {
    throw new WealthChartsGrantError(
      'User profile is incomplete: name and surname are required before WealthCharts provisioning.',
      'precondition',
    )
  }

  const accountStyle = normalizeAccountStyle(params.accountStyle)
  const country = (user.country || 'United States').trim()
  const vendorUserId = wc.wcUserIdForLocalUser(user.id)
  const vendorAccountId = params.reuseVendorAccountId || wc.newWcAccountId(params.accountType)

  const risk = wc.wcAccountRiskFields(params.accountSize, accountStyle, params.accountType, {
    billingStyle: params.billingStyle,
    createdAt: new Date().toISOString(),
  })

  const miniContractCap = wc.wcContractCaps(params.accountSize, accountStyle, params.accountType).mini

  const deferredPage: {
    permissions400: { vendorUserId: string; vendorAccountId: string; message: string } | null
  } = { permissions400: null }

  return withWealthchartsUserSeatMutationLease(vendorUserId, async () => {
    const initialUserAccounts = await getAccountsByUserIdStrict(user.id)
    const initialWcAccounts = initialUserAccounts.filter(
      (account) => account.provider === 'wealthcharts',
    )
    if (initialWcAccounts.some((account) =>
      !account.externalAccountId
      || account.externalUserId !== vendorUserId,
    )) {
      throw new WealthChartsGrantError(
        'The user has a missing or drifted WealthCharts identity; refusing to provision another account.',
        'precondition',
        vendorAccountId,
      )
    }
    const initialAccountIds = initialWcAccounts
      .map((account) => String(account.externalAccountId).trim())
    return withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld(
      [...initialAccountIds, vendorAccountId],
      async () => {
        const currentWcAccounts = (await getAccountsByUserIdStrict(user.id))
          .filter((account) => account.provider === 'wealthcharts')
        const currentAccountIds = currentWcAccounts
          .map((account) => String(account.externalAccountId ?? '').trim())
          .sort()
        const expectedAccountIds = [...initialAccountIds].sort()
        if (
          currentAccountIds.length !== expectedAccountIds.length
          || currentAccountIds.some((id, index) => id !== expectedAccountIds[index])
          || currentWcAccounts.some((account) =>
            !account.externalAccountId
            || account.externalUserId !== vendorUserId,
          )
        ) {
          throw new WealthChartsGrantError(
            'The user WealthCharts inventory changed while provisioning authority was acquired.',
            'precondition',
            vendorAccountId,
          )
        }
        const existingSeatProof = !params.initiallyDisabled
          && await wealthchartsSeatConfirmedEnabledExact(user.id, vendorUserId)
            .catch(() => false)
        let seatEnableConfirmedThisAttempt = false

  const userRes = await wc.createWcUser({
    vendorUserId,
    firstName: user.name,
    lastName: user.surname,
    email: user.email,
    address1: (user.address || '').trim() || 'On file',
    city: (user.city || '').trim() || 'On file',
    country,
    zipcode: (user.postalCode || '').trim() || '00000',
    state: needsState(country) ? canonicalizeStateForWc(country, user.state) : undefined,
    cellphone: user.phone || undefined,

    userStatus: 'enabled',
  })
  if (!userRes.success) {
    throw new WealthChartsGrantError(
      `WealthCharts create-user failed (${userRes.status}): ${userRes.message}`,
      'wc_user',
    )
  }

  if (!params.initiallyDisabled && !existingSeatProof) {
    const hasExistingLocalLiveAccount = currentWcAccounts.some((account) =>
      isWealthchartsSeatLiveStatus(account.status),
    )
    if (!hasExistingLocalLiveAccount) {

      const existingVendorStates = await Promise.all(currentWcAccounts.map(
        async (account) => {
          const externalAccountId = String(account.externalAccountId ?? '').trim()
          if (!externalAccountId) return true
          const applied = await wc.applyWcAccountChangesWithLeaseHeld(
            externalAccountId,
            { accountStatus: 'disabled' },
            'grant-seat-cycle',
          ).catch(() => null)
          return applied?.ok === true
        },
      ))
      if (existingVendorStates.some((disabled) => !disabled)) {
        throw new WealthChartsGrantError(
          'WealthCharts user seat is unproven and an existing vendor account could not be disabled.',
          'wc_user',
          vendorAccountId,
        )
      }
      const directSeatRes = await wc.setWcUserStatusWithLeaseHeld(
        vendorUserId,
        'enabled',
      ).catch(() => null)
      if (directSeatRes?.success === true) {
        seatEnableConfirmedThisAttempt = true
      } else {

        await clearWealthchartsSeatConfirmedEnabledExact(user.id, vendorUserId)
          .catch(() => false)
        await wc.setWcUserStatusWithLeaseHeld(vendorUserId, 'disabled')
          .catch(() => null)
        const seatRes = await wc.setWcUserStatusWithLeaseHeld(
          vendorUserId,
          'enabled',
        ).catch(() => null)
        if (seatRes?.success !== true) {
          throw new WealthChartsGrantError(
            `WealthCharts user seat could not be confirmed enabled (${seatRes?.status ?? 0}): ${seatRes?.message ?? 'transport error'}`,
            'wc_user',
          )
        }
        seatEnableConfirmedThisAttempt = true
      }
    } else {

      const seatRes = await wc.setWcUserStatusWithLeaseHeld(
        vendorUserId,
        'enabled',
      ).catch(() => null)
      seatEnableConfirmedThisAttempt = seatRes?.success === true
    }
  }

  const accountRisk = params.initiallyDisabled
    ? { ...risk, accountStatus: 'disabled' as const }
    : risk
  if (params.initiallyDisabled) {

    const existingLocal = await getAccountByExternalAccountIdStrict(vendorAccountId)
    if (existingLocal) {
      throw new WealthChartsGrantError(
        `WealthCharts parked-account id ${vendorAccountId} is already linked locally; refusing to adopt or mutate it`,
        'wc_account',
        vendorAccountId,
      )
    }
  }
  const acctRes = await wc.createWcAccountWithLeaseHeld({ vendorAccountId, vendorUserId, ...accountRisk })
  if (!acctRes.success) {

    const check = await wc.getWcAccount(vendorAccountId).catch(() => null)
    if (!check?.success) {
      throw new WealthChartsGrantError(
        `WealthCharts create-account failed (${acctRes.status}): ${acctRes.message}`,
        'wc_account',
        vendorAccountId,
      )
    }
  }
  if (params.initiallyDisabled) {

    const parked = await wc.getWcAccount(vendorAccountId).catch(() => null)
    const parkedIdentity = parked
      ? wc.wcAccountIdentity(parked, vendorAccountId)
      : { matched: false, token: null }
    wc.recordWcReadVocabulary(
      'grant-park-funded-child',
      vendorAccountId,
      'disabled',
      parkedIdentity,
    )
    const parkedClass = wc.classifyWcReadToken(parkedIdentity.token)
    if (parkedIdentity.matched && parkedClass !== 'parked') {
      throw new WealthChartsGrantError(
        `WealthCharts funded child ${vendorAccountId} reads ${parkedClass} `
        + `(${JSON.stringify(parkedIdentity.token)}) instead of parked; `
        + 'an administrator must reconcile it before the handoff continues',
        'wc_account',
        vendorAccountId,
      )
    }
    if (!parkedIdentity.matched) {
      throw new WealthChartsGrantError(
        `WealthCharts funded child ${vendorAccountId} was not readable under its exact id after create/retry`,
        'wc_account',
        vendorAccountId,
      )
    }
  }

  const permRes = await wc.setWcUserPermissions(vendorUserId)
  if (!permRes.success && permRes.status !== 400) {
    throw new WealthChartsGrantError(
      `WealthCharts set-permissions failed (${permRes.status}): ${permRes.message}`,
      'wc_permissions',
      vendorAccountId,
    )
  }
  if (!permRes.success) {

    console.error(
      `[WcGrant] set-permissions returned 400 for vendorUser=${vendorUserId} `
      + `(account=${vendorAccountId}) — TOLERATED, but entitlements may be partial: ${permRes.message}`,
    )

    deferredPage.permissions400 = {
      vendorUserId,
      vendorAccountId,
      message: String(permRes.message ?? ''),
    }
  }

  const riskRes = await wc.setWcAccountProductRiskWithLeaseHeld(vendorAccountId, miniContractCap)
  if (!riskRes.success) {
    throw new WealthChartsGrantError(
      `WealthCharts set-product-risk failed (${riskRes.status}): ${riskRes.message}`,
      'wc_product_risk',
      vendorAccountId,
    )
  }

  const eqRes = await wc.wcEquityRunSetWithLeaseHeld(vendorAccountId, risk.initialBalance)
  if (!eqRes.success) {
    throw new WealthChartsGrantError(
      `WealthCharts equity-run set failed (${eqRes.status}): ${eqRes.message}`,
      'wc_equity_run',
      vendorAccountId,
    )
  }

  let account: Account
  try {
    account = await createAccount({
      userId: user.id,
      provider: 'wealthcharts',
      externalAccountId: vendorAccountId,
      externalUserId: vendorUserId,

      volumetricaAccountId: `wealthcharts:${vendorAccountId}`,
      accountType: params.accountType,
      accountSize: params.accountSize,
      status: params.initiallyDisabled ? 'provisioning' : 'active',
      stripePaymentId: params.stripePaymentId,
      billingStyle: params.billingStyle,
      accountStyle,
      fundedEvalAccountId: params.fundedEvalAccountId,
      provisioningStatus: params.initiallyDisabled ? 'pending' : undefined,
      requiresAgreement: params.requiresAgreement,
      skipHoldingCap: params.skipHoldingCap,
      giveawayStatus: params.giveawayStatus,
      cartIndex: params.cartIndex,
      cartTotalCount: params.cartTotalCount,
    })
  } catch (err: any) {

    const isUniqueViolation =
      err?.code === '23505' || /duplicate key|unique constraint/i.test(String(err?.message || ''))
    if (isUniqueViolation && params.fundedEvalAccountId) {
      const winner = await getAccountByExternalAccountIdStrict(vendorAccountId)
      const exactWinner = winner
        && winner.userId === user.id
        && winner.provider === 'wealthcharts'
        && winner.externalUserId === vendorUserId
        && winner.volumetricaAccountId === `wealthcharts:${vendorAccountId}`
        && winner.accountType === params.accountType
        && winner.fundedEvalAccountId === params.fundedEvalAccountId
      if (exactWinner) {

        account = winner
      } else {
        await wc.modifyWcAccountWithLeaseHeld(vendorAccountId, { accountStatus: 'disabled' }).catch(() => {})
        throw new WealthChartsGrantError(
          `WealthCharts funded for eval ${params.fundedEvalAccountId} already exists (concurrent mint) — disabled the unmatched vendor account ${vendorAccountId}`,
          'db',
          vendorAccountId,
        )
      }
    } else {

      throw new WealthChartsGrantError(
        `WealthCharts account ${vendorAccountId} created but the local DB insert failed: ${err?.message ?? 'unknown'}`,
        'db',
        vendorAccountId,
      )
    }
  }

  if (!params.initiallyDisabled && seatEnableConfirmedThisAttempt) {
    const marked = await markWealthchartsSeatConfirmedEnabledExact(
      user.id,
      vendorUserId,
    ).catch(() => false)
    if (!marked) {
      console.error(
        '[wealthcharts-grant] positive seat confirmation marker did not persist',
        user.id,
        vendorUserId,
      )
    }
  }

  return { account, vendorAccountId, vendorUserId, emailSent: false }
      },
    )
  }).finally(async () => {

    const page = deferredPage.permissions400
    if (page) {
      try {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({
          key: `wc-permissions-400:${page.vendorUserId}`,
          title: 'WealthCharts set-permissions returned 400 (tolerated)',
          body:
            'The grant continued (a 400 here is usually "already entitled" and is never fatal), '
            + 'but WealthCharts grants entitlement PER EXCHANGE and there is no read-back API. '
            + 'If this is a real validation failure the trader gets dead charts on some exchanges '
            + '(COMEX GC/SI, NYMEX CL/NG, CBOT ZB/ZN) while CME ES/NQ work. Verify the user\'s '
            + 'exchange entitlements in the WealthCharts admin.',
          context: {
            vendorUserId: page.vendorUserId,
            vendorAccountId: page.vendorAccountId,
            vendorMessage: page.message,
          },
        })
      } catch (alertErr: any) {
        console.warn(`[WcGrant] ops-alert for permissions 400 failed: ${alertErr?.message}`)
      }
    }
  }).then(async (provisioned) => {
    if (params.deferEmail) return provisioned
    const { account } = provisioned

  let emailSent = false
  let emailError: string | undefined
  try {
    if (params.accountType === 'funded' && params.fundedEvalAccountId) {

      await sendFundedAccountActivatedEmail(
        user.email,
        user.name,
        account.id,
        params.accountSize,
        getAccountRules(params.accountSize, accountStyle).maxDrawdown,
        {
          provider: 'wealthcharts',
          accountStyle,
          billingStyle: account.billingStyle ?? params.billingStyle,
          accountCreatedAt: account.splitBasisAt ?? account.createdAt,
          fundedCreatedAt: account.createdAt,
          generation: classifyAccountGeneration(account),
        },
      )
    } else {

      await sendWealthchartsAccountCreatedEmail({
        to: user.email,
        name: user.name,
        accountId: vendorAccountId,
        accountSize: params.accountSize,
        accountType: params.accountType,
        accountStyle,
        billingStyle: params.billingStyle,
        platformUrl: WC_PLATFORM_URL,
      })
    }
    emailSent = true
  } catch (err: any) {
    emailError = err?.message ?? 'unknown email error'
    console.error("[wealthcharts-grant] grant email failed [wealthcharts/grant.ts:504]")
  }

  return { account, vendorAccountId, vendorUserId, emailSent, emailError }
  })
}
