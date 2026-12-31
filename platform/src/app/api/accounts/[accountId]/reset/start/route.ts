import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { waitUntil } from '@vercel/functions'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getAccountById,
  getAccountByIdStrict,
  getUserById,
  consumeResetEligibilityAndReactivate,
  consumeWealthchartsResetEligibilityAndReactivateExact,
  createWealthchartsPaidResetIntentExact,
  markWealthchartsPaidResetProviderConfirmedExact,
  finalizeWealthchartsPaidResetIntentExact,
  createPayment,
} from '@/lib/db'
import { rateLimit, chargeCooldownActive, recordChargeDecline, claimChargeDup, releaseChargeDup } from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { clientIpFrom } from '@/lib/turnstile'
import { chargeWithNonce } from '@/lib/authnet'
import { getResetPriceUsd } from '@/lib/stripe'
import { isLegacyAccount, MAX_RESETS_PER_ACCOUNT } from '@/lib/accountRules'
import * as volumetrica from '@/lib/volumetrica'
import { sendAccountResetEmail } from '@/lib/email'
import { evalLifespanDeadlineIso } from '@/lib/eval-lifespan'
import {
  getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'
import { cache } from '@/lib/cache'
import {
  resolveStoredAccountProvider,
  type StoredAccountProvider,
} from '@/lib/account-provider-attribution'
import { getCaseVendorAuthoritySnapshot } from '@/lib/case-vendor-hold-ledger'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { wealthchartsProviderAccountStatusForLocalWinner } from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const TRADESEA_RESET_PURCHASE_DISABLED = Object.freeze({
  error: 'TradeSea resets are coming soon. No payment was processed.',
  code: 'tradesea_reset_purchase_disabled',
})

function canAcceptTradeseaResetPurchase(): boolean {
  return false
}

function generateResetRefId(): string {
  return 'rs' + crypto.randomBytes(9).toString('hex')
}

async function invalidateAccountReadCache(
  provider: StoredAccountProvider,
  account: { volumetricaAccountId: string; externalAccountId?: string | null },
): Promise<void> {
  try {
    if (provider === 'wealthcharts') {
      if (account.externalAccountId) {
        await cache.invalidate(`wc_account:${account.externalAccountId}`)
      }
    } else if (provider === 'tradesea') {
      if (account.externalAccountId) {
        await cache.invalidate(`tradesea_account:${account.externalAccountId}`)
      }
    } else {
      await cache.invalidate(`vol_account:${account.volumetricaAccountId}`)
    }
  } catch (err: any) {
    console.error('[Reset Start] account cache invalidation failed (non-fatal):', err?.message)
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { accountId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const account = await getAccountById(params.accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    if (account.userId !== payload.userId) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[Reset Start] invalid provider attribution account=${account.id} reason=${providerResolution.reason}`,
      )
      return NextResponse.json({
        error:
          'Account provider attribution is invalid. No payment was processed. Please contact support.',
        code: 'account_provider_attribution_invalid',
      }, { status: 409 })
    }
    const accountProvider = providerResolution.provider

    if (accountProvider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('reset_purchase')
      if (!decision.allowed || !canAcceptTradeseaResetPurchase()) {
        console.log(`[Reset Start] TradeSea reset blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
      }
    }

    const rl = await rateLimit(
      request,
      { maxRequests: 5, windowMs: 60_000, message: 'Too many reset attempts. Please wait a minute.' },
      payload.userId,
    )
    if (rl) return rl

    const body = await request.json().catch(() => ({} as any))
    const dataDescriptor = String(body?.dataDescriptor || '')
    const dataValue = String(body?.dataValue || '')
    if (!dataDescriptor || !dataValue) {
      return NextResponse.json(
        { error: 'Missing payment token (Accept.js dataDescriptor/dataValue)' },
        { status: 400 },
      )
    }

    await ensureSchema()

    if (isLegacyAccount(account.splitBasisAt ?? account.createdAt)) {
      return NextResponse.json(
        { error: 'Resets are no longer available for accounts created before the 2026-06-07 update. Please purchase a new evaluation.' },
        { status: 422 },
      )
    }
    const billingStyle = (account.billingStyle || 'standard') as 'standard' | 'activation' | 'instant'
    if (account.accountType !== 'evaluation' && account.accountType !== 'funded') {
      return NextResponse.json({ error: 'Resets are only for evaluation or funded accounts' }, { status: 422 })
    }
    if (account.accountType === 'evaluation' && billingStyle !== 'standard' && billingStyle !== 'activation') {
      return NextResponse.json({ error: 'Resets are only for regular and activation-style evals' }, { status: 422 })
    }
    if (account.status !== 'failed') {
      return NextResponse.json({ error: `Account is '${account.status}', not 'failed'` }, { status: 422 })
    }
    if (!account.resetEligibleUntil) {
      return NextResponse.json({ error: 'No reset window on this account' }, { status: 422 })
    }
    const expiresMs = new Date(account.resetEligibleUntil).getTime()
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return NextResponse.json({ error: 'Reset offer expired' }, { status: 410 })
    }

    if ((account.resetCount ?? 0) >= MAX_RESETS_PER_ACCOUNT) {
      return NextResponse.json(
        { error: `This account has reached the ${MAX_RESETS_PER_ACCOUNT}-reset lifetime limit. Please purchase a new evaluation.` },
        { status: 403 },
      )
    }

    const resetCountBeforeCharge = Number(account.resetCount ?? 0)

    const priceUsd = getResetPriceUsd(account.accountSize, billingStyle, account.accountType, account.accountStyle)
    if (priceUsd == null || priceUsd <= 0) {
      return NextResponse.json({ error: 'Pricing unavailable' }, { status: 500 })
    }

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (user.caseFrozenAt) {
      console.warn('[Reset Start] case-frozen user blocked', user.id)
      return NextResponse.json(
        { error: 'This account is not eligible for a reset right now. Please contact support@example.com.' },
        { status: 403 },
      )
    }

    const cooldown = await chargeCooldownActive(request, user.email)
    if (cooldown) return cooldown

    const budgetGuard = await chargeBudgetGuard()
    if (budgetGuard) return budgetGuard

    const refId = generateResetRefId()

    const chargeSignature = ['reset', account.id, Math.round(priceUsd * 100)].join('|')
    const dupBlocked = await claimChargeDup(user.email, chargeSignature)
    if (dupBlocked) return dupBlocked

    if (
      accountProvider === 'tradesea' &&
      !canAcceptTradeseaResetPurchase()
    ) {
      return NextResponse.json(
        TRADESEA_RESET_PURCHASE_DISABLED,
        { status: 503 },
      )
    }

    let charge: { transId: string; responseCode: string; authCode: string; cardLast4?: string; cardBrand?: string; cvvResult?: string }
    try {
      charge = await chargeWithNonce({
        orderId: refId,
        amount: priceUsd,
        description: account.accountType === 'funded'
          ? `Funded reset $${(account.accountSize / 1000).toFixed(0)}K`
          : `Eval reset $${(account.accountSize / 1000).toFixed(0)}K`,
        customerEmail: user.email,
        dataDescriptor,
        dataValue,
        customerIP: clientIpFrom(request),
        context: { source: 'reset', userId: user.id },
      })
    } catch (chargeErr: any) {

      await recordChargeDecline(request, user.email)
      await recordChargeDeclineGlobal()

      const rc = chargeErr?.declineInfo?.responseCode
      if (rc === '2' || rc === '3') {
        await releaseChargeDup(user.email, chargeSignature)
      } else {
        console.warn('[Reset Start] duplicate-charge claim NOT released (held/ambiguous outcome) — kept to prevent a duplicate charge', { accountId: account.id, responseCode: rc ?? null })
      }
      console.error('[Reset Start] charge failed for account', account.id, ':', chargeErr?.message)
      return NextResponse.json({
        error: chargeErr?.message || 'Card was declined. Please try a different card.',
      }, { status: 402 })
    }

    {
      const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
      await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4: charge.cardLast4, cardBrand: charge.cardBrand, cvvResult: charge.cvvResult, source: 'reset' }).catch(() => {})
    }

    let volOk = false
    let volErrorDetail = ''
    const isTradeseaReset = accountProvider === 'tradesea'
    const isWcReset = accountProvider === 'wealthcharts'
    let wcResetReactivated: Awaited<ReturnType<
      typeof consumeWealthchartsResetEligibilityAndReactivateExact
    >> = null
    const wcResetIntentId = `wcr-${refId}`
    try {
      if (isWcReset) {

        if (!account.externalAccountId) {
          volErrorDetail = 'WealthCharts account has no externalAccountId — cannot reset'
        } else {
          await withWealthchartsAccountMutationLease(
            account.externalAccountId,
            async () => {

              const [current, authority] = await Promise.all([
                getAccountByIdStrict(account.id),
                getCaseVendorAuthoritySnapshot(account.userId),
              ])
              const exactIdentity = current
                && current.userId === account.userId
                && current.provider === 'wealthcharts'
                && current.externalAccountId === account.externalAccountId
                && current.volumetricaAccountId
                  === `wealthcharts:${account.externalAccountId}`
                && current.externalUserId
                  === `pf-${account.userId}`.slice(0, 64)
                && current.status === 'failed'
              if (
                !exactIdentity
                || !authority
                || authority.userId !== account.userId
                || authority.caseFrozenAt != null
              ) {
                volErrorDetail = 'WealthCharts reset authority changed after payment; manual reconciliation required'
                return
              }

              const wc = await import('@/lib/wealthcharts')
              const resetIntent = await createWealthchartsPaidResetIntentExact({
                id: wcResetIntentId,
                accountId: current.id,
                userId: current.userId,
                externalAccountId: account.externalAccountId!,
                externalUserId: String(current.externalUserId),
                targetBalance: Number(current.accountSize),
                resetCountBefore: Number(current.resetCount ?? 0),
              })
              if (!resetIntent) {
                volErrorDetail = 'The durable WealthCharts reset intent could not be reserved after payment; no vendor mutation was attempted'
                return
              }
              const readExactVendorState = async () => {
                const read = await wc.getWcAccount(account.externalAccountId!)
                  .catch(() => null)
                if (
                  read?.success !== true
                  || String(read.data?.account_id ?? '').trim()
                    !== account.externalAccountId
                ) return null
                const balance = Number(read.data?.current_balance)
                return {
                  status: String(read.data?.status ?? '').trim().toLowerCase(),
                  balance: Number.isFinite(balance) ? balance : null,
                }
              }
              const containPartialReset = async (failure: string) => {

                const local = await getAccountByIdStrict(current.id)
                  .catch(() => null)
                const stillFailedAuthority = local
                  && local.userId === current.userId
                  && local.provider === 'wealthcharts'
                  && local.externalAccountId === account.externalAccountId
                  && local.volumetricaAccountId
                    === `wealthcharts:${account.externalAccountId}`
                  && local.externalUserId === current.externalUserId
                  && local.status === 'failed'
                if (!stillFailedAuthority) {
                  volErrorDetail = `${failure}; local reset authority changed, so no blind vendor compensation was attempted`
                  return
                }

                const containment = await wc.applyWcAccountChangesWithLeaseHeld(
                  account.externalAccountId!,
                  { accountStatus: 'disabled' },
                  'reset-contain-partial',
                ).catch(() => null)
                const contained = containment?.ok === true
                volErrorDetail = contained
                  ? `${failure}; the exact failed account was re-disabled for manual reconciliation`
                  : `${failure}; vendor disable was not exactly confirmed and urgent manual reconciliation is required`
                await finalizeWealthchartsPaidResetIntentExact(
                  resetIntent,
                  contained ? 'contained' : 'needs_review',
                  volErrorDetail,
                ).catch(() => false)
              }
              const risk = wc.wcAccountRiskFields(
                current.accountSize,
                current.accountStyle === 'street' ? 'street' : 'track',
                current.accountType as 'evaluation' | 'funded',

                { billingStyle: current.billingStyle, createdAt: current.createdAt },
              )
              const mod = await wc.modifyWcAccountWithLeaseHeld(
                account.externalAccountId!,
                risk,
              ).catch(() => null)
              if (mod?.success !== true) {
                await containPartialReset(
                  `wc modify-account failed or was ambiguous (${mod?.status ?? 0}): ${mod?.message ?? '(no response)'}`,
                )
                return
              }
              const eq = await wc.wcEquityRunSetWithLeaseHeld(
                account.externalAccountId!,
                current.accountSize,
              ).catch(() => null)

              const postReset = await readExactVendorState()
              const exactPostcondition = !!postReset
                && postReset.balance === Number(current.accountSize)
              if (!exactPostcondition) {
                await containPartialReset(
                  `wc reset postcondition was not confirmed after equity-run (${eq?.status ?? 0}): ${eq?.message ?? '(no response)'}`,
                )
                return
              }

              if (!await markWealthchartsPaidResetProviderConfirmedExact(resetIntent)) {
                await containPartialReset(
                  'wc reset provider postcondition was exact, but its durable intent confirmation CAS failed',
                )
                return
              }

              const { clearWealthchartsBlowupLatch } = await import('@/lib/db')
              try {
                await clearWealthchartsBlowupLatch(account.externalAccountId!, {
                  resetBalance: Number(current.accountSize),
                })
              } catch (error: any) {
                await containPartialReset(
                  `wc reset blowup-latch clearance failed: ${error?.message || 'unknown'}`,
                )
                return
              }
              wcResetReactivated = await consumeWealthchartsResetEligibilityAndReactivateExact({
                accountId: current.id,
                userId: current.userId,
                externalAccountId: account.externalAccountId!,
                externalUserId: String(current.externalUserId),
                expectedResetCount: resetIntent.resetCountBefore,
              }).catch(() => null)
              if (!wcResetReactivated) {

                const winner = await getAccountByIdStrict(current.id)
                  .catch(() => null)
                const exactWinner = winner
                  && winner.userId === current.userId
                  && winner.provider === 'wealthcharts'
                  && winner.externalAccountId === account.externalAccountId
                  && winner.volumetricaAccountId
                    === `wealthcharts:${account.externalAccountId}`
                  && winner.externalUserId === current.externalUserId
                const target = exactWinner
                  ? wealthchartsProviderAccountStatusForLocalWinner(winner.status)
                  : null
                if (target === 'disabled') {
                  const contained = await wc.applyWcAccountChangesWithLeaseHeld(
                    account.externalAccountId!,
                    { accountStatus: 'disabled' },
                    'reset-cas-lost-contain',
                  ).catch(() => null)
                  const confirmedDisabled = contained?.ok === true
                  volErrorDetail = confirmedDisabled
                    ? 'WealthCharts reset applied, but the exact local reset CAS lost; vendor account was re-disabled for manual reconciliation'
                    : 'WealthCharts reset applied, the exact local reset CAS lost, and vendor disable was not confirmed; urgent manual reconciliation required'
                } else {
                  volErrorDetail = target === 'enabled'
                    ? 'WealthCharts reset applied, but another exact live local transition won; manual payment reconciliation required'
                    : 'WealthCharts reset applied, but local identity/authority changed; urgent manual reconciliation required'
                }
                return
              }
              await finalizeWealthchartsPaidResetIntentExact(
                resetIntent,
                'completed',
              ).catch(() => false)
              volOk = true
            },
          )
        }
      } else if (isTradeseaReset) {

        volErrorDetail =
          'TradeSea reset release invariant violated; vendor dispatch suppressed'
      } else {
        const resetResult = await volumetrica.resetTradingAccount(account.volumetricaAccountId)
        volOk = !!resetResult?.success
        if (!volOk) {
          volErrorDetail = `non-success (${resetResult?.statusCode ?? '?'}): ${resetResult?.message ?? '(no message)'}`
        }
      }
    } catch (volErr: any) {
      volErrorDetail = `threw: ${volErr?.message || 'unknown'}`
    }

    if (!volOk) {

      console.error(
        `[Reset Start] CRITICAL: charged but Vol reset failed for account ${account.id} (vol ${account.volumetricaAccountId}) — transId: ${charge.transId}, refId: ${refId}, amountUsd: ${priceUsd}, detail: ${volErrorDetail}`,
      )
      await createPayment({
        oderId: refId,
        userId: user.id,
        accountId: account.id,
        amount: Math.round(priceUsd * 100),
        currency: 'usd',
        status: 'vol_pending',
        stripePaymentIntentId: undefined,
        paymentType: 'eval_reset',

        authnetTransId: charge.transId,
        authnetRefId: refId,
      }).catch(err => console.error('[Reset Start] createPayment (vol_pending) failed:', err?.message))
      return NextResponse.json({
        error: `Payment processed but reset is pending. Contact support@example.com with reference ${refId} — we'll have your account reset within a few hours.`,
        status: 'paid_pending_vol',
        refId,
        transId: charge.transId,
      }, { status: 502 })
    }

    let reactivated: Awaited<
      ReturnType<typeof consumeResetEligibilityAndReactivate>
    > = null

    let localCasError: string | null = null
    if (isWcReset) {
      reactivated = wcResetReactivated
    } else {
      try {
        reactivated = await consumeResetEligibilityAndReactivate(account.id)
      } catch (casErr: any) {
        localCasError = casErr?.message || 'unknown'
        console.error(
          `[Reset Start] CRITICAL: charged + vendor reset OK but the local reset CAS THREW for account ${account.id} — transId: ${charge.transId}, refId: ${refId}, amountUsd: ${priceUsd}, detail: ${localCasError}`,
        )
      }
    }
    if (!reactivated) {

      const post = await getAccountById(account.id).catch(() => null)
      const rawPostResetCount = post ? Number(post.resetCount ?? 0) : NaN

      const postResetCount = Number.isFinite(rawPostResetCount) ? rawPostResetCount : null

      const duplicateConsumer =
        localCasError === null
        && postResetCount !== null
        && postResetCount === resetCountBeforeCharge + 1

      if (duplicateConsumer) {

        console.error(
          `[Reset Start] CRITICAL: charged + vendor reset OK but a concurrent consumer took the eligibility slot for account ${account.id} — transId: ${charge.transId}, refId: ${refId}, amountUsd: ${priceUsd}, resetCount ${resetCountBeforeCharge} -> ${postResetCount}`,
        )
        await createPayment({
          oderId: refId,
          userId: user.id,
          accountId: account.id,
          amount: Math.round(priceUsd * 100),
          currency: 'usd',
          status: 'duplicate_refund_pending',
          stripePaymentIntentId: undefined,
          paymentType: 'eval_reset',

          authnetTransId: charge.transId,
          authnetRefId: refId,
        }).catch(err => console.error('[Reset Start] createPayment (dup) failed:', err?.message))
        return NextResponse.json({
          error: `Duplicate reset detected. Your card was charged twice. Contact support@example.com with reference ${refId} for a refund.`,
          status: 'paid_duplicate',
          refId,
          transId: charge.transId,
        }, { status: 409 })
      }

      const chargeCountConfirmed =
        postResetCount !== null
        && Number.isFinite(resetCountBeforeCharge)
        && postResetCount === resetCountBeforeCharge
      console.error(
        `[Reset Start] CRITICAL: charged + vendor reset OK but the local reset CAS matched zero rows for account ${account.id} — transId: ${charge.transId}, refId: ${refId}, amountUsd: ${priceUsd}, resetCount ${resetCountBeforeCharge} -> ${postResetCount ?? 'unreadable'}, status: ${post?.status ?? 'unreadable'}, casError: ${localCasError ?? 'none'}`,
      )
      await createPayment({
        oderId: refId,
        userId: user.id,
        accountId: account.id,
        amount: Math.round(priceUsd * 100),
        currency: 'usd',
        status: 'vol_pending',
        stripePaymentIntentId: undefined,
        paymentType: 'eval_reset',
        authnetTransId: charge.transId,
        authnetRefId: refId,
      }).catch(err => console.error('[Reset Start] createPayment (local_pending) failed:', err?.message))
      return NextResponse.json({
        error: chargeCountConfirmed
          ? `Your card was charged once and your platform account was reset, but the last step is still being applied. Contact support@example.com with reference ${refId} — we'll finish it within a few hours.`
          : `Your platform account was reset, but we could not confirm the final state of your account here, and your payment is being reconciled. Contact support@example.com with reference ${refId} — we'll confirm and resolve it within a few hours.`,
        status: chargeCountConfirmed ? 'paid_pending_local' : 'paid_pending_unverified',
        refId,
        transId: charge.transId,
      }, { status: 502 })
    }

    await invalidateAccountReadCache(accountProvider, account)

    if (isWcReset) {
      const { reactivateWealthchartsSeatIfActive } = await import('@/lib/db')
      await reactivateWealthchartsSeatIfActive(user.id).catch((err: any) =>
        console.error('[Reset Start] WC seat re-enable failed (non-fatal):', err?.message),
      )
    }

    await createPayment({
      oderId: refId,
      userId: user.id,
      accountId: account.id,
      amount: Math.round(priceUsd * 100),
      currency: 'usd',
      status: 'succeeded',
      stripePaymentIntentId: undefined,
      paymentType: 'eval_reset',

      authnetTransId: charge.transId,
      authnetRefId: refId,
    }).catch(err => console.error('[Reset Start] createPayment failed (non-fatal):', err?.message))

    if (accountProvider === 'volumetrica' && account.accountType === 'evaluation') {
      const expiryDays = volumetrica.getEvalExpiryDays()
      if (expiryDays > 0) {
        const endDate = evalLifespanDeadlineIso(reactivated, expiryDays)
        waitUntil(volumetrica
          .changeAccountSchedule(account.volumetricaAccountId, undefined, endDate, { retries: 0 })
          .then(schedule => {
            if (!schedule?.success) {
              console.error(
                `[Reset Start] Vol ChangeSchedule endDate=${endDate} failed for account ${account.id} (vol ${account.volumetricaAccountId}): ${schedule?.message ?? '(no message)'} — reset committed; vendor end date NOT extended, admin schedule follow-up required`,
              )
            }
          })
          .catch(err => console.error(
            `[Reset Start] Vol ChangeSchedule failed for account ${account.id} — reset committed; admin schedule follow-up required:`,
            err?.message,
          )))
      }
    }

    waitUntil(sendAccountResetEmail({
      to: user.email,
      name: user.name || '',
      accountId: account.id,
      accountSize: account.accountSize,
      amountUsd: priceUsd,
      refId,
      provider: accountProvider,
    }).catch(err => console.error("[Reset Start] reset email failed (non-fatal) [start/route.ts:612]")))

    return NextResponse.json({
      success: true,
      status: 'reset',
      refId,
      transId: charge.transId,
      amountUsd: priceUsd,
      account: {
        id: reactivated.id,
        status: reactivated.status,
        resetCount: reactivated.resetCount,
      },
    })
  } catch (err: any) {
    console.error('[Reset Start] unexpected error:', err?.message || err)
    return NextResponse.json({ error: 'Unexpected error. Please try again.' }, { status: 500 })
  }
}
