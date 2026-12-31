import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import {
  getUserById, updateUser, createAccount, createPayment,
  getUserByAffiliateCode, createCommission, createOverrideCommission,
  updateInstasettleOrderStatus, enqueueProvisioningTask,
  enqueueTradeseaActivationTaskStrict,
  getAccountById, updateActivationInvoice,
  markActivationInvoicePaidForOrderStrict,
  completeTradeseaActivationOrderStrict,
  createTradeseaActivationPaymentForOrderStrict,
  refreshUserBillingState, incrementCouponUseCount,
  getActiveGiveaway, createGiveawayEntry, resolveOrderPromoCode,
  updatePaymentStatus,
  type Account, type InstasettleOrder, type User,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { provisionWealthchartsAccount } from '@/lib/wealthcharts/grant'
import { getProductType, getOneTimePrice } from '@/lib/crypto-payments'
import { computeDirectCommissionCents, type CommissionCartLine } from '@/lib/commission-math'
import { DEFAULT_COMMISSION_RATE, OVERRIDE_COMMISSION_RATE } from '@/lib/accountRules'
import { refundTransaction } from '@/lib/authnet'
import {
  assertGenericOrderProvider,
  assertVolumetricaRepairOrderProvider,
} from '@/lib/order-provider-routing'
import { assertTradeseaReleaseCapability } from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import {
  loadTradeseaActivationContract,
  type TradeseaActivationContract,
  type TradeseaActivationEvidence,
} from '@/lib/tradesea-activation-contract'

function generateAccountId(): string {
  const timestamp = Date.now().toString(36)
  const randomPart = crypto.randomBytes(8).toString('hex')
  return `acc_${timestamp}_${randomPart}`
}

function directCommissionCents(
  items: CommissionCartLine[],
  amountCents: number,
  affiliate: { affiliateCommissionRate?: number | null; affiliateDiscountRate?: number | null },
  context: string,
): number {
  const { cents, alerts } = computeDirectCommissionCents({
    items,
    amountCents,
    normalRate: affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE,
    customDiscountRate: affiliate.affiliateDiscountRate ?? null,
    pricer: getOneTimePrice,
  })
  for (const a of alerts) {
    console.error(`[ALERT] [CommissionGuard] ${context}: ${a}`)
  }
  return cents
}

async function mintSponsorOverride(
  affiliate: User,
  referredUserId: string,
  amountCents: number,
  sourceCommissionId: string,
): Promise<void> {
  try {
    if (!affiliate.parentAffiliateUserId) return

    const idx = await sql.query(
      `SELECT 1 FROM pg_indexes WHERE indexname = 'uq_commissions_override_source' LIMIT 1`,
    )
    if (idx.rows.length === 0) {
      console.error('[OrderComplete] uq_commissions_override_source MISSING — skipping override mint (fail-closed) to avoid double-mint')
      return
    }
    const parent = await getUserById(affiliate.parentAffiliateUserId)
    if (!parent || !parent.isAffiliate || !parent.partnerProgramEnabled) return

    if (parent.id === referredUserId || parent.id === affiliate.id) return
    const rate = parent.partnerOverrideRate ?? OVERRIDE_COMMISSION_RATE
    const amount = Math.floor(amountCents * rate)
    if (amount <= 0) return
    await createOverrideCommission({
      affiliateUserId: parent.id,
      referredUserId,
      sourceCommissionId,
      amount,
    })
    console.log("[OrderComplete] Override commission: $ [lib/order-completion.ts:89]")
  } catch (err) {
    console.error('[OrderComplete] Failed to mint sponsor override (non-fatal):', err)
  }
}

export async function completePlanPurchase(
  order: InstasettleOrder,
  txHash?: string,
  cryptoAmount?: number
): Promise<{ accountId: string; paymentId: string }> {
  const t0 = Date.now()
  const orderProvider = assertGenericOrderProvider(
    order.provider,
    `completePlanPurchase(${order.id})`,
    order.productId,
  )
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    billingStyle: order.billingStyle,
    accountSize: order.accountSize,
  }

  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision account`)
  }

  if (orderProvider === 'wealthcharts') {
    const r = await completeWealthChartsPurchase(order, txHash, cryptoAmount)
    return { accountId: r.accountIds[0], paymentId: r.paymentId }
  }

  console.log('[OrderComplete] ▶ completePlanPurchase start', logCtx)

  const { rows: accRows } = await sql.query(
    `SELECT id FROM accounts WHERE stripe_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  if (accRows[0] && payRows[0]) {

    if (order.status !== 'completed') {
      await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount).catch(err =>
        console.warn('[OrderComplete] late status-flip failed:', err?.message),
      )
    }

    try {
      const { rows: taskRows } = await sql.query(
        `SELECT id, status FROM provisioning_queue
         WHERE account_id = $1 AND task_type = 'new_account'
         ORDER BY created_at DESC LIMIT 1`,
        [accRows[0].id],
      )
      if (!taskRows[0]) {
        const user = await getUserById(order.userId)
        const isInstantFunded = order.billingStyle === 'instant'

        const accountStyle = isInstantFunded ? 'street' : volumetrica.normalizeAccountStyle(order.accountStyle)
        const accountConfig = volumetrica.getAccountConfig(order.accountSize, accountStyle)
        const accountTypeLabel = isInstantFunded ? 'funded' : 'evaluation'
        console.warn('[OrderComplete] short-circuit found account+payment but no provisioning task — re-enqueuing', logCtx)
        await enqueueProvisioningTask({
          accountId: accRows[0].id,
          userId: order.userId,
          taskType: 'new_account',
          payload: {
            accountSize: order.accountSize,
            billingStyle: order.billingStyle,
            accountStyle,
            isInstantFunded,
            accountTypeLabel,
            volumetricaUserId: user?.volumetricaUserId,
            volumetricaPassword: user?.volumetricaPassword,
            userEmail: user?.email,
            userName: user?.name,
            userSurname: user?.surname,
            userPhone: user?.phone,
            userCountry: user?.country,
            stripePaymentId: order.id,
          },
        }).catch(err => console.error('[OrderComplete] short-circuit re-enqueue failed:', err))
      }
    } catch (taskCheckErr: any) {
      console.warn('[OrderComplete] provisioning-queue check failed during short-circuit:', taskCheckErr?.message)
    }
    console.log('[OrderComplete] ◀ already completed — short-circuit', {
      ...logCtx, accountId: accRows[0].id, paymentId: payRows[0].id,
    })
    return { accountId: accRows[0].id, paymentId: payRows[0].id }
  }
  if (accRows[0] || payRows[0]) {

    console.error('[OrderComplete] PARTIAL COMPLETION — admin reconciliation required', {
      ...logCtx,
      hasAccount: !!accRows[0],
      hasPayment: !!payRows[0],
    })
    throw new Error(`Partial completion for order ${order.id}: ${accRows[0] ? 'account' : 'payment'} exists, ${accRows[0] ? 'payment' : 'account'} missing`)
  }

  const user = await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }

  const productType = getProductType(order.accountSize, order.billingStyle as 'standard' | 'activation' | 'instant')
  const amountCents = Math.round(order.amountUsd * 100)

  const payment = await createPayment({
    userId: order.userId,
    oderId: order.id,
    whopPaymentId: order.id,
    whopMembershipId: order.id,
    amount: amountCents,
    currency: 'usd',
    status: 'succeeded',
    productType,
    affiliateCode: order.affiliateCode || undefined,
  })

  if (order.affiliateCode) {
    try {
      const affiliate = await getUserByAffiliateCode(order.affiliateCode)
      if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
        const commissionAmount = directCommissionCents(
          [{ accountSize: order.accountSize, billingStyle: order.billingStyle, accountStyle: order.accountStyle }],
          amountCents,
          affiliate,
          'plan',
        )

        const direct = await createCommission({
          affiliateUserId: affiliate.id,
          referredUserId: user.id,
          paymentId: payment.id,
          amount: commissionAmount,
        })

        console.log("[OrderComplete] Affiliate commission: $ [lib/order-completion.ts:232]")

        await mintSponsorOverride(affiliate, user.id, amountCents, direct.id)
      } else if (affiliate && affiliate.id === user.id) {
        console.warn(`[OrderComplete] Blocked self-referral commission for user ${user.id}`)
      }
    } catch (err) {
      console.error('[OrderComplete] Failed to create affiliate commission:', err)
    }
  }

  const isInstantFunded = order.billingStyle === 'instant'
  const accountTypeLabel = isInstantFunded ? 'funded' : 'evaluation'

  const accountStyle = isInstantFunded ? 'street' : volumetrica.normalizeAccountStyle(order.accountStyle)
  const accountConfig = volumetrica.getAccountConfig(order.accountSize, accountStyle)

  await sql.query('BEGIN')
  let pendingAccount
  try {
    pendingAccount = await createAccount({
      userId: order.userId,
      volumetricaAccountId: 'pending',
      accountType: accountTypeLabel,
      accountSize: accountConfig.size,
      status: 'provisioning',
      stripePaymentId: order.id,

      giveawayStatus: order.amountUsd === 0 ? 'confirmed' : undefined,
      billingStyle: order.billingStyle,
      accountStyle,
      provisioningStatus: 'pending',
    })

    await enqueueProvisioningTask({
      accountId: pendingAccount.id,
      userId: order.userId,
      taskType: 'new_account',
      payload: {
        accountSize: order.accountSize,
        billingStyle: order.billingStyle,
        accountStyle,
        isInstantFunded,
        accountTypeLabel,
        volumetricaUserId: user.volumetricaUserId,
        volumetricaPassword: user.volumetricaPassword,
        userEmail: user.email,
        userName: user.name,
        userSurname: user.surname,
        userPhone: user.phone,
        userCountry: user.country,
        stripePaymentId: order.id,
      },
    })

    await sql.query('COMMIT')
  } catch (txErr: any) {
    await sql.query('ROLLBACK')
    console.error('[OrderComplete] ✗ account-creation transaction failed', {
      ...logCtx,
      durationMs: Date.now() - t0,
      error: txErr?.message,
    })
    throw txErr
  }

  await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount)

  if (order.couponId) {
    try {
      await incrementCouponUseCount(order.couponId)
    } catch (err: any) {
      console.error('[OrderComplete] incrementCouponUseCount failed:', err?.message)
    }
  }

  try {
    const giveaway = await getActiveGiveaway()
    if (giveaway) {
      let eligible = true
      if (giveaway.requiredPromoCode) {
        const orderCode = await resolveOrderPromoCode({
          affiliateCode: order.affiliateCode ?? null,
          couponId: order.couponId ?? null,
        })
        eligible = orderCode === giveaway.requiredPromoCode
      }
      if (eligible) {
        await createGiveawayEntry({
          giveawayId: giveaway.id,
          userId: order.userId,
          paymentId: payment.id,
          orderId: order.id,
          amountDollars: order.amountUsd,
          utmSource: (order as any).utmSource ?? null,
          utmMedium: (order as any).utmMedium ?? null,
          utmCampaign: (order as any).utmCampaign ?? null,
        })
      }
    }
  } catch (err: any) {
    console.error('[OrderComplete] giveaway entry creation failed:', err?.message)
  }

  await updateUser(order.userId, {
    platform: order.platform,
  })

  try {
    await refreshUserBillingState(order.userId)
  } catch (err: any) {
    console.error('[OrderComplete] refreshUserBillingState failed:', err?.message)
  }

  console.log('[OrderComplete] ◀ completePlanPurchase done', {
    ...logCtx,
    accountId: pendingAccount.id,
    paymentId: payment.id,
    durationMs: Date.now() - t0,
  })

  return { accountId: pendingAccount.id, paymentId: payment.id }
}

async function enqueuePaidActivationFundedTask(input: {
  evalAccount: Account
  owner: User
  fallbackEmail: string
  tradeseaEvidence?: TradeseaActivationEvidence
}): Promise<string> {
  const {
    evalAccount,
    owner,
    fallbackEmail,
    tradeseaEvidence,
  } = input
  const payload = {
    evalAccountId: evalAccount.id,
    sizeKey: volumetrica.numericToSizeKey(evalAccount.accountSize),
    accountStyle: volumetrica.normalizeAccountStyle(
      evalAccount.accountStyle,
    ),
    volumetricaUserId: owner.volumetricaUserId,
    userEmail: owner.email || fallbackEmail,
    userName: owner.name,
    ...(tradeseaEvidence
      ? {
          activationInvoiceId: tradeseaEvidence.invoiceId,
          activationOrderId: tradeseaEvidence.orderId,
          activationPaymentId: tradeseaEvidence.paymentId,
        }
      : {}),
  }
  if (tradeseaEvidence) {
    return enqueueTradeseaActivationTaskStrict({
      accountId: evalAccount.id,
      userId: owner.id,
      payload: {
        ...payload,
        activationInvoiceId: tradeseaEvidence.invoiceId,
        activationOrderId: tradeseaEvidence.orderId,
        activationPaymentId: tradeseaEvidence.paymentId,
      },
    })
  }
  return enqueueProvisioningTask({
    accountId: evalAccount.id,
    userId: owner.id,
    taskType: 'activation_funded',
    payload,
  })
}

export async function completeActivationFee(
  order: InstasettleOrder,
  txHash?: string,
  cryptoAmount?: number
): Promise<{ paymentId: string }> {
  const t0 = Date.now()
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    productId: order.productId,
  }

  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision account`)
  }

  console.log('[OrderComplete] ▶ completeActivationFee start', logCtx)

  const parts = order.productId.split(':')
  const evalAccountId = parts[1]
  const invoiceId = parts[2]

  if (!evalAccountId) {
    throw new Error(`Order ${order.id} activation_fee missing evalAccountId in productId: ${order.productId}`)
  }

  const evalAccount = await getAccountById(evalAccountId)
  if (!evalAccount) {
    throw new Error(`Evaluation account not found: ${evalAccountId}`)
  }
  if (evalAccount.userId !== order.userId) {
    throw new Error(
      `Activation order/account owner mismatch: order=${order.id} eval=${evalAccountId}`,
    )
  }
  const providerResolution = resolveStoredAccountProvider(evalAccount)
  if (providerResolution.kind === 'invalid') {
    throw new Error(
      `Invalid evaluation provider attribution (${providerResolution.reason}): ${evalAccountId}`,
    )
  }
  const evalProvider = providerResolution.provider

  if (evalProvider === 'tradesea') {

    console.log(
      `[OrderComplete] recording captured TradeSea activation eval=${evalAccountId}`,
    )
  }
  if (evalProvider === 'wealthcharts') {
    throw new Error(`completeActivationFee reached for WealthCharts eval ${evalAccountId} — WC has no activation-fee flow; refund the charge and investigate the checkout/activate guards`)
  }

  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )

  const amountCents = Math.round(order.amountUsd * 100)
  let tradeseaContract: TradeseaActivationContract | null = null
  if (evalProvider === 'tradesea') {
    if (!invoiceId) {
      throw new Error(
        `TradeSea activation order ${order.id} has no exact invoice id`,
      )
    }
    tradeseaContract = await loadTradeseaActivationContract({
      evalAccountId,
      expectedUserId: order.userId,
      expectedInvoiceId: invoiceId,
      expectedOrderId: order.id,
      expectedAmountCents: amountCents,
      phase: payRows[0] ? 'replay' : 'dispatch',
      requirePaymentEvidence: false,
    })
  }

  if (payRows[0]) {
    let replayAccount = evalAccount
    let replayOwner: User | null = null
    if (tradeseaContract) {
      await markActivationInvoicePaidForOrderStrict({
        invoiceId: tradeseaContract.invoice.id,
        evalAccountId,
        userId: order.userId,
        orderId: order.id,
        amountCents,
        paidAt: new Date().toISOString(),
      })
      tradeseaContract = await loadTradeseaActivationContract({
        evalAccountId,
        expectedUserId: order.userId,
        expectedInvoiceId: tradeseaContract.invoice.id,
        expectedOrderId: order.id,
        expectedPaymentId: payRows[0].id,
        expectedAmountCents: amountCents,
        phase: 'replay',
        requirePaymentEvidence: true,
      })
      replayAccount = tradeseaContract.evalAccount
      replayOwner = tradeseaContract.owner
    } else {
      replayOwner = await getUserById(evalAccount.userId)
      if (!replayOwner) {
        throw new Error(`User not found: ${evalAccount.userId}`)
      }
    }

    await enqueuePaidActivationFundedTask({
      evalAccount: replayAccount,
      owner: replayOwner,
      fallbackEmail: order.email,
      tradeseaEvidence: tradeseaContract
        ? {
            invoiceId: tradeseaContract.invoice.id,
            orderId: order.id,
            paymentId: tradeseaContract.payment!.id,
          }
        : undefined,
    })
    if (tradeseaContract) {
      await completeTradeseaActivationOrderStrict({
        invoiceId: tradeseaContract.invoice.id,
        orderId: order.id,
        paymentId: tradeseaContract.payment!.id,
        evalAccountId,
        userId: order.userId,
        amountCents,
        txidOut: txHash,
        valueCoin: cryptoAmount,
      })
    } else if (order.status !== 'completed') {
      await updateInstasettleOrderStatus(
        order.id,
        'completed',
        txHash,
        cryptoAmount,
      )
    }
    console.log('[OrderComplete] ◀ activation-fee already completed — short-circuit', {
      ...logCtx, paymentId: payRows[0].id,
    })
    return { paymentId: payRows[0].id }
  }

  const user = tradeseaContract?.owner ?? await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }

  if (tradeseaContract) {
    await markActivationInvoicePaidForOrderStrict({
      invoiceId: tradeseaContract.invoice.id,
      evalAccountId,
      userId: user.id,
      orderId: order.id,
      amountCents,
      paidAt: new Date().toISOString(),
    })
  } else if (invoiceId) {
    const updatedInvoice = await updateActivationInvoice(invoiceId, {
      status: 'paid',
      stripePaymentIntentId: order.id,
      paidAt: new Date().toISOString(),
    })
    if (!updatedInvoice) {
      throw new Error(
        `Activation invoice ${invoiceId} could not be marked paid`,
      )
    }
  }

  const payment = tradeseaContract
    ? await createTradeseaActivationPaymentForOrderStrict({
        orderId: order.id,
        userId: user.id,
        amountCents,
      })
    : await createPayment({
        userId: user.id,
        oderId: order.id,
        whopPaymentId: order.id,
        whopMembershipId: order.id,
        amount: amountCents,
        currency: 'usd',
        status: 'succeeded',
        productType: 'activation_fee',
        provider: evalProvider,
      })

  if (tradeseaContract) {
    tradeseaContract = await loadTradeseaActivationContract({
      evalAccountId,
      expectedUserId: order.userId,
      expectedInvoiceId: tradeseaContract.invoice.id,
      expectedOrderId: order.id,
      expectedPaymentId: payment.id,
      expectedAmountCents: amountCents,
      phase: 'dispatch',
      requirePaymentEvidence: true,
    })
  }
  await enqueuePaidActivationFundedTask({
    evalAccount: tradeseaContract?.evalAccount ?? evalAccount,
    owner: tradeseaContract?.owner ?? user,
    fallbackEmail: order.email,
    tradeseaEvidence: tradeseaContract
      ? {
          invoiceId: tradeseaContract.invoice.id,
          orderId: order.id,
          paymentId: payment.id,
        }
      : undefined,
  })

  if (tradeseaContract) {
    await completeTradeseaActivationOrderStrict({
      invoiceId: tradeseaContract.invoice.id,
      orderId: order.id,
      paymentId: payment.id,
      evalAccountId,
      userId: order.userId,
      amountCents,
      txidOut: txHash,
      valueCoin: cryptoAmount,
    })
  } else {
    await updateInstasettleOrderStatus(
      order.id,
      'completed',
      txHash,
      cryptoAmount,
    )
  }

  try {
    await refreshUserBillingState(order.userId)
  } catch (err: any) {
    console.error('[OrderComplete] refreshUserBillingState failed:', err?.message)
  }

  console.log('[OrderComplete] ◀ completeActivationFee done', {
    ...logCtx,
    paymentId: payment.id,
    evalAccountId,
    durationMs: Date.now() - t0,
  })

  return { paymentId: payment.id }
}

export async function repairPartialPlanPurchase(
  order: InstasettleOrder,
): Promise<{ accountId: string; reusedPaymentId: string }> {
  const t0 = Date.now()
  assertVolumetricaRepairOrderProvider(
    order.provider,
    `repairPartialPlanPurchase(${order.id})`,
    order.productId,
  )
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    billingStyle: order.billingStyle,
    accountSize: order.accountSize,
  }

  console.log('[OrderRepair] ▶ repairPartialPlanPurchase start', logCtx)

  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision account`)
  }

  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  if (!payRows[0]) {
    throw new Error(`Order ${order.id} has no payment row — use completePlanPurchase instead`)
  }
  const reusedPaymentId = payRows[0].id as string

  const { rows: accRows } = await sql.query(
    `SELECT id FROM accounts WHERE stripe_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  if (accRows[0]) {
    throw new Error(`Order ${order.id} already has account ${accRows[0].id} — nothing to repair`)
  }

  const user = await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }

  const isInstantFunded = order.billingStyle === 'instant'
  const accountTypeLabel = isInstantFunded ? 'funded' : 'evaluation'

  const accountStyle = isInstantFunded ? 'street' : volumetrica.normalizeAccountStyle(order.accountStyle)
  const accountConfig = volumetrica.getAccountConfig(order.accountSize, accountStyle)

  await sql.query('BEGIN')
  let pendingAccount
  try {
    pendingAccount = await createAccount({
      userId: order.userId,
      volumetricaAccountId: 'pending',
      accountType: accountTypeLabel,
      accountSize: accountConfig.size,
      status: 'provisioning',
      stripePaymentId: order.id,

      giveawayStatus: order.amountUsd === 0 ? 'confirmed' : undefined,
      billingStyle: order.billingStyle,
      accountStyle,
      provisioningStatus: 'pending',
    })

    await enqueueProvisioningTask({
      accountId: pendingAccount.id,
      userId: order.userId,
      taskType: 'new_account',
      payload: {
        accountSize: order.accountSize,
        billingStyle: order.billingStyle,
        accountStyle,
        isInstantFunded,
        accountTypeLabel,
        volumetricaUserId: user.volumetricaUserId,
        volumetricaPassword: user.volumetricaPassword,
        userEmail: user.email,
        userName: user.name,
        userSurname: user.surname,
        userPhone: user.phone,
        userCountry: user.country,
        stripePaymentId: order.id,
      },
    })

    await sql.query('COMMIT')
  } catch (txErr: any) {
    await sql.query('ROLLBACK')
    console.error('[OrderRepair] ✗ account-creation transaction failed', {
      ...logCtx,
      durationMs: Date.now() - t0,
      error: txErr?.message,
    })
    throw txErr
  }

  await updateInstasettleOrderStatus(order.id, 'completed')

  try {
    await refreshUserBillingState(order.userId)
  } catch (err: any) {
    console.error('[OrderRepair] refreshUserBillingState failed:', err?.message)
  }

  console.log('[OrderRepair] ◀ repairPartialPlanPurchase done', {
    ...logCtx,
    accountId: pendingAccount.id,
    reusedPaymentId,
    durationMs: Date.now() - t0,
  })

  return { accountId: pendingAccount.id, reusedPaymentId }
}

export async function completeMultiAccountPurchase(
  order: InstasettleOrder,
  txHash?: string,
  cryptoAmount?: number,
): Promise<{ accountIds: string[]; paymentId: string }> {
  const t0 = Date.now()
  const orderProvider = assertGenericOrderProvider(
    order.provider,
    `completeMultiAccountPurchase(${order.id})`,
    order.productId,
  )
  const items = Array.isArray(order.cartItems) ? order.cartItems : null
  if (!items || items.length === 0) {
    throw new Error(`Order ${order.id} has no cartItems — cannot multi-grant`)
  }
  if (items.length > 5) {

    throw new Error(`Order ${order.id} has cart of ${items.length} items, max 5`)
  }
  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision`)
  }

  if (orderProvider === 'wealthcharts') {
    return completeWealthChartsPurchase(order, txHash, cryptoAmount)
  }

  const N = items.length

  const accountStyle = volumetrica.normalizeAccountStyle(order.accountStyle)
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    cartSize: N,
  }
  console.log('[OrderComplete] ▶ completeMultiAccountPurchase start', logCtx)

  const { rows: accRows } = await sql.query(
    `SELECT id, cart_index FROM accounts WHERE stripe_payment_id = $1 ORDER BY cart_index ASC`,
    [order.id],
  )
  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )

  if (accRows.length === N && payRows[0]) {

    if (order.status !== 'completed') {
      await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount).catch(err =>
        console.warn('[OrderComplete:multi] late status-flip failed:', err?.message),
      )
    }
    try {
      const accountIds = accRows.map(r => r.id)
      const { rows: existingTasks } = await sql.query(
        `SELECT account_id FROM provisioning_queue
         WHERE task_type = 'new_account' AND account_id = ANY($1)`,
        [accountIds],
      )
      const tasked = new Set(existingTasks.map(t => t.account_id))
      const missing = accRows.filter(r => !tasked.has(r.id))
      if (missing.length > 0) {
        console.warn('[OrderComplete:multi] short-circuit found accounts but missing tasks — re-enqueuing', {
          ...logCtx, missingCount: missing.length,
        })
        const user = await getUserById(order.userId)
        for (const acc of missing) {
          const item = items[acc.cart_index]
          if (!item) continue
          const isInstant = item.billingStyle === 'instant'
          const slotStyle = isInstant ? 'street' : accountStyle
          await enqueueProvisioningTask({
            accountId: acc.id,
            userId: order.userId,
            taskType: 'new_account',
            payload: {
              accountSize: item.accountSize,
              billingStyle: item.billingStyle,
              accountStyle: slotStyle,
              isInstantFunded: isInstant,
              accountTypeLabel: isInstant ? 'funded' : 'evaluation',
              volumetricaUserId: user?.volumetricaUserId,
              volumetricaPassword: user?.volumetricaPassword,
              userEmail: user?.email,
              userName: user?.name,
              userSurname: user?.surname,
              userPhone: user?.phone,
              userCountry: user?.country,
              stripePaymentId: order.id,
            },
          }).catch(err => console.error('[OrderComplete:multi] short-circuit re-enqueue failed:', err))
        }
      }
    } catch (taskCheckErr: any) {
      console.warn('[OrderComplete:multi] provisioning-queue check failed:', taskCheckErr?.message)
    }
    return { accountIds: accRows.map(r => r.id), paymentId: payRows[0].id }
  }

  if (accRows.length > 0 && accRows.length < N) {
    console.error('[OrderComplete:multi] PARTIAL ACCOUNTS — admin reconciliation required', {
      ...logCtx, expected: N, actual: accRows.length,
    })
    throw new Error(`Partial completion for order ${order.id}: expected ${N} accounts, found ${accRows.length}`)
  }
  if (accRows.length === 0 && payRows[0]) {
    console.error('[OrderComplete:multi] PARTIAL — payment exists with no accounts', logCtx)
    throw new Error(`Partial completion for order ${order.id}: payment row exists with no accounts`)
  }

  const user = await getUserById(order.userId)
  if (!user) throw new Error(`User not found: ${order.userId}`)

  const productType = getProductType(items[0].accountSize, items[0].billingStyle as 'standard' | 'activation' | 'instant')
  const amountCents = Math.round(order.amountUsd * 100)
  const payment = await createPayment({
    userId: order.userId,
    oderId: order.id,
    whopPaymentId: order.id,
    whopMembershipId: order.id,
    amount: amountCents,
    currency: 'usd',
    status: 'succeeded',
    productType,
    affiliateCode: order.affiliateCode || undefined,
  })

  const accountIds = items.map(() => generateAccountId())
  const now = new Date().toISOString()
  const values: string[] = []
  const params: any[] = []
  let p = 0
  for (let i = 0; i < N; i++) {
    const it = items[i]
    const isInstant = it.billingStyle === 'instant'

    const slotStyle = isInstant ? 'street' : accountStyle

    const accountSize = volumetrica.getAccountConfig(it.accountSize, slotStyle).size
    values.push(
      `($${++p}, $${++p}, 'pending', $${++p}, $${++p}, 'provisioning', $${++p}, $${++p}, $${++p}, 'pending', $${++p}, $${++p}, $${++p}, $${++p})`,
    )
    params.push(
      accountIds[i],
      order.userId,

      isInstant ? 'funded' : 'evaluation',
      accountSize,

      order.id,
      it.billingStyle,
      slotStyle,

      i,
      N,
      now,
      now,
    )
  }
  await sql.query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, stripe_payment_id, billing_style, account_style, provisioning_status,
       cart_index, cart_total_count, created_at, updated_at
     ) VALUES ${values.join(', ')}`,
    params,
  )

  for (let i = 0; i < N; i++) {
    const it = items[i]
    const isInstant = it.billingStyle === 'instant'
    const slotStyle = isInstant ? 'street' : accountStyle
    await enqueueProvisioningTask({
      accountId: accountIds[i],
      userId: order.userId,
      taskType: 'new_account',
      payload: {
        accountSize: it.accountSize,
        billingStyle: it.billingStyle,
        accountStyle: slotStyle,
        isInstantFunded: isInstant,
        accountTypeLabel: isInstant ? 'funded' : 'evaluation',
        volumetricaUserId: user.volumetricaUserId,
        volumetricaPassword: user.volumetricaPassword,
        userEmail: user.email,
        userName: user.name,
        userSurname: user.surname,
        userPhone: user.phone,
        userCountry: user.country,
        stripePaymentId: order.id,
      },
    })
  }

  if (order.affiliateCode) {
    try {
      const affiliate = await getUserByAffiliateCode(order.affiliateCode)
      if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
        const commissionAmount = directCommissionCents(items, amountCents, affiliate, 'multi')
        const direct = await createCommission({
          affiliateUserId: affiliate.id,
          referredUserId: user.id,
          paymentId: payment.id,
          amount: commissionAmount,
        })

        await mintSponsorOverride(affiliate, user.id, amountCents, direct.id)
      }
    } catch (err: any) {
      console.error('[OrderComplete:multi] affiliate commission failed:', err?.message)
    }
  }

  await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount)

  if (order.couponId) {
    try {
      await incrementCouponUseCount(order.couponId)
    } catch (err: any) {
      console.error('[OrderComplete:multi] incrementCouponUseCount failed:', err?.message)
    }
  }

  try {
    const giveaway = await getActiveGiveaway()
    if (giveaway) {
      let eligible = true
      if (giveaway.requiredPromoCode) {
        const orderCode = await resolveOrderPromoCode({
          affiliateCode: order.affiliateCode ?? null,
          couponId: order.couponId ?? null,
        })
        eligible = orderCode === giveaway.requiredPromoCode
      }
      if (eligible) {
        await createGiveawayEntry({
          giveawayId: giveaway.id,
          userId: order.userId,
          paymentId: payment.id,
          orderId: order.id,
          amountDollars: order.amountUsd,
          utmSource: (order as any).utmSource ?? null,
          utmMedium: (order as any).utmMedium ?? null,
          utmCampaign: (order as any).utmCampaign ?? null,
        })
      }
    }
  } catch (err: any) {
    console.error('[OrderComplete:multi] giveaway entry creation failed:', err?.message)
  }

  await updateUser(order.userId, { platform: order.platform }).catch(() => {})
  try {
    await refreshUserBillingState(order.userId)
  } catch (err: any) {
    console.error('[OrderComplete:multi] refreshUserBillingState failed:', err?.message)
  }

  console.log('[OrderComplete] ◀ completeMultiAccountPurchase done', {
    ...logCtx,
    accountIds,
    paymentId: payment.id,
    durationMs: Date.now() - t0,
  })
  return { accountIds, paymentId: payment.id }
}

export async function repairPartialMultiCartPurchase(
  order: InstasettleOrder,
): Promise<{ healedAccountIds: string[]; alreadyExistedSlots: number[]; alreadyComplete: boolean }> {
  const t0 = Date.now()
  assertVolumetricaRepairOrderProvider(
    order.provider,
    `repairPartialMultiCartPurchase(${order.id})`,
    order.productId,
  )
  const items = Array.isArray(order.cartItems) ? order.cartItems : null
  if (!items || items.length === 0) {
    throw new Error(`Order ${order.id} has no cartItems — cannot repair multi-cart`)
  }
  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision`)
  }

  const N = items.length

  const accountStyle = volumetrica.normalizeAccountStyle(order.accountStyle)
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    cartSize: N,
  }
  console.log('[OrderRepair:multi] ▶ repairPartialMultiCartPurchase start', logCtx)

  const { rows: accRows } = await sql.query(
    `SELECT id, cart_index FROM accounts WHERE stripe_payment_id = $1 ORDER BY cart_index ASC`,
    [order.id],
  )
  const existingByIndex = new Map<number, string>(
    accRows.map(r => [r.cart_index as number, r.id as string]),
  )
  const alreadyExistedSlots: number[] = []
  const missingSlots: number[] = []
  for (let i = 0; i < N; i++) {
    if (existingByIndex.has(i)) {
      alreadyExistedSlots.push(i)
    } else {
      missingSlots.push(i)
    }
  }

  if (missingSlots.length === 0) {
    console.log('[OrderRepair:multi] ◀ nothing to heal — order already has all slots', {
      ...logCtx, healedCount: 0,
    })
    return {
      healedAccountIds: [],
      alreadyExistedSlots,
      alreadyComplete: true,
    }
  }

  const user = await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }

  const healedAccountIds: string[] = []
  for (const i of missingSlots) {
    const item = items[i]
    if (!item) continue
    const isInstant = item.billingStyle === 'instant'
    const accountTypeLabel = isInstant ? 'funded' : 'evaluation'

    const slotStyle = isInstant ? 'street' : accountStyle
    const accountConfig = volumetrica.getAccountConfig(item.accountSize, slotStyle)

    const pendingAccount = await createAccount({
      userId: order.userId,
      volumetricaAccountId: 'pending',
      accountType: accountTypeLabel,
      accountSize: accountConfig.size,
      status: 'provisioning',
      stripePaymentId: order.id,

      giveawayStatus: order.amountUsd === 0 ? 'confirmed' : undefined,
      billingStyle: item.billingStyle,
      accountStyle: slotStyle,
      provisioningStatus: 'pending',
      cartIndex: i,
      cartTotalCount: N,
    })

    await enqueueProvisioningTask({
      accountId: pendingAccount.id,
      userId: order.userId,
      taskType: 'new_account',
      payload: {
        accountSize: item.accountSize,
        billingStyle: item.billingStyle,
        accountStyle: slotStyle,
        isInstantFunded: isInstant,
        accountTypeLabel,
        volumetricaUserId: user.volumetricaUserId,
        volumetricaPassword: user.volumetricaPassword,
        userEmail: user.email,
        userName: user.name,
        userSurname: user.surname,
        userPhone: user.phone,
        userCountry: user.country,
        stripePaymentId: order.id,
      },
    })

    healedAccountIds.push(pendingAccount.id)
  }

  const totalAfter = alreadyExistedSlots.length + healedAccountIds.length
  if (order.status !== 'completed' && totalAfter === N) {
    await updateInstasettleOrderStatus(order.id, 'completed').catch(err =>
      console.warn('[OrderRepair:multi] status-flip failed:', err?.message),
    )
  }

  try {
    await refreshUserBillingState(order.userId)
  } catch (err: any) {
    console.error('[OrderRepair:multi] refreshUserBillingState failed:', err?.message)
  }

  console.log('[OrderRepair:multi] ◀ repairPartialMultiCartPurchase done', {
    ...logCtx,
    healedCount: healedAccountIds.length,
    healedAccountIds,
    alreadyExistedSlots,
    durationMs: Date.now() - t0,
  })

  return {
    healedAccountIds,
    alreadyExistedSlots,
    alreadyComplete: false,
  }
}

export async function completeTradeseaPurchase(
  order: InstasettleOrder,
  txHash?: string,
  cryptoAmount?: number,
): Promise<{ accountId: string; paymentId: string; batchId: string; externalAccountId: string }> {
  if (
    (order.provider || '').trim().toLowerCase() !== 'tradesea'
    || !order.productId.startsWith('tradesea:')
  ) {
    throw new Error(`Order ${order.id} is not canonically attributed to TradeSea`)
  }

  assertTradeseaReleaseCapability('new_eval_purchase')

  const t0 = Date.now()
  const logCtx = {
    orderId: order.id,
    userId: order.userId,
    billingStyle: order.billingStyle,
    accountSize: order.accountSize,
    provider: 'tradesea',
  }

  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision Tradesea account`)
  }

  console.log('[OrderComplete] ▶ completeTradeseaPurchase start', logCtx)

  const { rows: accRows } = await sql.query(
    `SELECT id, external_account_id, status FROM accounts
      WHERE stripe_payment_id = $1 AND provider = 'tradesea'
      ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  if (accRows[0] && payRows[0]) {
    if (order.status !== 'completed') {
      await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount).catch(err =>
        console.warn('[OrderComplete] tradesea late status-flip failed:', err?.message),
      )
    }

    console.log('[OrderComplete] ◀ tradesea already in-flight — short-circuit', {
      ...logCtx, accountId: accRows[0].id, paymentId: payRows[0].id,
    })
    return {
      accountId: accRows[0].id,
      paymentId: payRows[0].id,
      batchId: 'existing',
      externalAccountId: accRows[0].external_account_id ?? '',
    }
  }
  if (accRows[0] || payRows[0]) {
    console.error('[OrderComplete] PARTIAL COMPLETION (tradesea) — admin reconciliation required', {
      ...logCtx,
      hasAccount: !!accRows[0],
      hasPayment: !!payRows[0],
    })
    throw new Error(`Partial Tradesea completion for order ${order.id}: ${accRows[0] ? 'account' : 'payment'} exists, ${accRows[0] ? 'payment' : 'account'} missing`)
  }

  const user = await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }
  if (!user.name || !user.surname) {
    throw new Error('User missing name or surname — Rithmic add_user requires both (spec p.64+ position 4-5)')
  }

  const productType = getProductType(order.accountSize, order.billingStyle as 'standard' | 'activation' | 'instant')
  const amountCents = Math.round(order.amountUsd * 100)
  const payment = await createPayment({
    userId: order.userId,
    oderId: order.id,
    whopPaymentId: order.id,
    whopMembershipId: order.id,
    amount: amountCents,
    currency: 'usd',
    status: 'succeeded',
    productType,
    affiliateCode: order.affiliateCode || undefined,
    provider: 'tradesea',
  })

  if (order.affiliateCode) {
    try {
      const affiliate = await getUserByAffiliateCode(order.affiliateCode)
      if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {

        const commissionAmount = directCommissionCents(
          [{ accountSize: order.accountSize, billingStyle: order.billingStyle, accountStyle: order.accountStyle, paidUsd: order.amountUsd }],
          amountCents,
          affiliate,
          'tradesea',
        )
        const direct = await createCommission({
          affiliateUserId: affiliate.id,
          referredUserId: user.id,
          paymentId: payment.id,
          amount: commissionAmount,
        })
        console.log("[OrderComplete] tradesea affiliate commission: $ [lib/order-completion.ts:1284]")

        await mintSponsorOverride(affiliate, user.id, amountCents, direct.id)
      } else if (affiliate && affiliate.id === user.id) {
        console.warn(`[OrderComplete] Blocked tradesea self-referral commission for user ${user.id}`)
      }
    } catch (err) {
      console.error('[OrderComplete] tradesea affiliate commission failed:', err)
    }
  }

  const { grantTradeseaAccount, TradeseaGrantError } = await import('@/lib/rithmic/grant')
  const isInstantFunded = order.billingStyle === 'instant'
  const accountTypeLabel: 'evaluation' | 'funded' = isInstantFunded ? 'funded' : 'evaluation'

  const accountSizeNum = Number(order.accountSize)
  if (!Number.isFinite(accountSizeNum) || ![25_000, 50_000, 100_000, 150_000].includes(accountSizeNum)) {
    throw new Error(`Order ${order.id} has invalid accountSize=${order.accountSize}`)
  }
  const accountSizeTyped = accountSizeNum as 25_000 | 50_000 | 100_000 | 150_000
  const accountStyle = volumetrica.normalizeAccountStyle(order.accountStyle)

  let grantResult
  try {
    grantResult = await grantTradeseaAccount({
      releaseCapability: 'new_eval_purchase',
      user,
      accountSize: accountSizeTyped,
      accountType: accountTypeLabel,
      billingStyle: order.billingStyle as 'standard' | 'activation' | 'instant',
      accountStyle,
    })
  } catch (err: any) {
    const stage = err instanceof TradeseaGrantError ? err.stage : 'unknown'
    const dispatchOutcome =
      err instanceof TradeseaGrantError
        ? err.dispatchOutcome
        : 'unknown_outcome'
    console.error(`[OrderComplete] grantTradeseaAccount FAILED stage=${stage}`, {
      ...logCtx, dispatchOutcome, error: err?.message,
    })

    if (dispatchOutcome !== 'not_dispatched') {
      console.error(
        '[OrderComplete] Tradesea grant outcome requires reconciliation — automatic refund blocked',
        { ...logCtx, stage, dispatchOutcome },
      )
      throw new Error(
        `Rithmic grant requires reconciliation (${stage}/${dispatchOutcome}): ${err?.message || err}`,
      )
    }

    const parentTransId = order.authnetTransId
    if (parentTransId) {
      try {
        const refund = await refundTransaction({
          parentTransId,
          amount: order.amountUsd,
          refId: order.authnetRefId || undefined,
          description: 'Rithmic grant failed — auto-refund',
        })
        console.warn(`[OrderComplete] tradesea auto-refund SUCCESS parent=${parentTransId} refund=${refund.transId} amount=${order.amountUsd}`, { ...logCtx })
        await updateInstasettleOrderStatus(order.id, 'refunded').catch(e =>
          console.error('[OrderComplete] tradesea auto-refund: order status flip failed:', e?.message),
        )
        await updatePaymentStatus(payment.id, 'refunded').catch(e =>
          console.error('[OrderComplete] tradesea auto-refund: payment status flip failed:', e?.message),
        )

        try {
          const { sendTradeseaGrantFailureRefundEmail } = await import('@/lib/email')
          await sendTradeseaGrantFailureRefundEmail({
            to: user.email,
            name: user.name || 'there',
            accountSize: accountSizeTyped,
            amountUsd: order.amountUsd,
            refundTransId: refund.transId,
          })
        } catch (mailErr: any) {
          console.error("[OrderComplete] tradesea auto-refund email failed [lib/order-completion.ts:1363]")
        }
      } catch (refundErr: any) {
        console.error(`[OrderComplete] tradesea AUTO-REFUND FAILED — MANUAL INTERVENTION REQUIRED parent=${parentTransId} amount=${order.amountUsd}`, {
          ...logCtx, refundError: refundErr?.message,
        })
        await updatePaymentStatus(payment.id, 'refund_failed').catch(() => {})
      }
    } else {
      console.error(`[OrderComplete] tradesea grant failed but order has no authnetTransId — cannot auto-refund. Manual recovery required.`, { ...logCtx })
    }

    throw new Error(`Rithmic grant failed (${stage}): ${err?.message || err}`)
  }

  const pendingAccount = await createAccount({
    userId: order.userId,
    volumetricaAccountId: `tradesea:${grantResult.externalAccountId}`,
    accountType: accountTypeLabel,
    accountSize: accountSizeTyped,
    status: 'provisioning',
    stripePaymentId: order.id,
    billingStyle: order.billingStyle,

    accountStyle,
    provisioningStatus: 'pending',
    provider: 'tradesea',
    externalAccountId: grantResult.externalAccountId,
    externalUserId: grantResult.externalUserId,
  } as any)

  await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount)

  if (order.couponId) {
    try { await incrementCouponUseCount(order.couponId) } catch (err: any) {
      console.error('[OrderComplete] tradesea incrementCouponUseCount failed:', err?.message)
    }
  }

  await updateUser(order.userId, { platform: order.platform })

  try {
    const giveaway = await getActiveGiveaway()
    if (giveaway) {
      let eligible = true
      if (giveaway.requiredPromoCode) {
        const orderCode = await resolveOrderPromoCode({
          affiliateCode: order.affiliateCode ?? null,
          couponId: order.couponId ?? null,
        })
        eligible = orderCode === giveaway.requiredPromoCode
      }
      if (eligible) {
        await createGiveawayEntry({
          giveawayId: giveaway.id,
          userId: order.userId,
          paymentId: payment.id,
          orderId: order.id,
          amountDollars: order.amountUsd,
          utmSource: (order as any).utmSource ?? null,
          utmMedium: (order as any).utmMedium ?? null,
          utmCampaign: (order as any).utmCampaign ?? null,
        })
      }
    }
  } catch (err: any) {
    console.error('[OrderComplete] tradesea giveaway entry creation failed:', err?.message)
  }

  console.log('[OrderComplete] ◀ completeTradeseaPurchase done', {
    ...logCtx,
    accountId: pendingAccount.id,
    paymentId: payment.id,
    batchId: grantResult.batchId,
    externalAccountId: grantResult.externalAccountId,
    durationMs: Date.now() - t0,
  })

  return {
    accountId: pendingAccount.id,
    paymentId: payment.id,
    batchId: grantResult.batchId,
    externalAccountId: grantResult.externalAccountId,
  }
}

export async function completeWealthChartsPurchase(
  order: InstasettleOrder,
  txHash?: string,
  cryptoAmount?: number,
): Promise<{ accountIds: string[]; paymentId: string }> {
  const t0 = Date.now()
  if (!order.email) {
    throw new Error(`Order ${order.id} has no email — cannot provision WealthCharts account`)
  }
  const user = await getUserById(order.userId)
  if (!user) {
    throw new Error(`User not found: ${order.userId}`)
  }

  const items = (Array.isArray(order.cartItems) && order.cartItems.length > 0)
    ? order.cartItems
    : [{ accountSize: order.accountSize, billingStyle: order.billingStyle }]
  if (items.length > 5) {
    throw new Error(`Order ${order.id} has cart of ${items.length} items, max 5`)
  }
  const accountStyle = volumetrica.normalizeAccountStyle(order.accountStyle)
  const logCtx = { orderId: order.id, userId: order.userId, cartSize: items.length, provider: 'wealthcharts' }
  console.log('[OrderComplete] ▶ completeWealthChartsPurchase start', logCtx)

  const { rows: payRows } = await sql.query(
    `SELECT id FROM payments WHERE whop_payment_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [order.id],
  )
  let paymentId: string

  let paymentWasCreated = false
  if (payRows[0]) {
    paymentId = payRows[0].id
  } else {
    paymentWasCreated = true
    const productType = getProductType(order.accountSize, order.billingStyle as 'standard' | 'activation' | 'instant')
    const amountCents = Math.round(order.amountUsd * 100)
    const payment = await createPayment({
      userId: order.userId,
      oderId: order.id,
      whopPaymentId: order.id,
      whopMembershipId: order.id,
      amount: amountCents,
      currency: 'usd',
      status: 'succeeded',
      productType,
      affiliateCode: order.affiliateCode || undefined,
      provider: 'wealthcharts',
    })
    paymentId = payment.id

    if (order.affiliateCode) {
      try {
        const affiliate = await getUserByAffiliateCode(order.affiliateCode)
        if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
          const commissionAmount = directCommissionCents(items, amountCents, affiliate, 'wealthcharts')
          const direct = await createCommission({
            affiliateUserId: affiliate.id,
            referredUserId: user.id,
            paymentId: payment.id,
            amount: commissionAmount,
          })
          await mintSponsorOverride(affiliate, user.id, amountCents, direct.id)
        } else if (affiliate && affiliate.id === user.id) {
          console.warn(`[OrderComplete] Blocked self-referral commission for user ${user.id}`)
        }
      } catch (err) {
        console.error('[OrderComplete] wealthcharts affiliate commission failed:', err)
      }
    }
  }

  const { rows: existing } = await sql.query(
    `SELECT id, cart_index FROM accounts WHERE stripe_payment_id = $1 ORDER BY cart_index ASC`,
    [order.id],
  )
  const byIndex = new Map<number, string>(existing.map((r: any) => [Number(r.cart_index ?? 0), r.id as string]))
  const accountIds: string[] = []
  const { newWcAccountId } = await import('@/lib/wealthcharts')
  for (let i = 0; i < items.length; i++) {
    const already = byIndex.get(i)
    if (already) { accountIds.push(already); continue }
    const slot = items[i]
    const isInstantFunded = slot.billingStyle === 'instant'

    const slotStyle = isInstantFunded ? 'street' : accountStyle
    const accountTypeLabel: 'evaluation' | 'funded' = isInstantFunded ? 'funded' : 'evaluation'
    const sizeNum = sizeStringToNumber(slot.accountSize)

    const reuseVendorAccountId = newWcAccountId(accountTypeLabel, `${order.id}-${i}`)
    try {
      const res = await provisionWealthchartsAccount(user, {
        accountType: accountTypeLabel,
        accountSize: sizeNum,
        billingStyle: slot.billingStyle,
        accountStyle: slotStyle,

        requiresAgreement: accountTypeLabel === 'funded',

        giveawayStatus: order.amountUsd === 0 ? 'confirmed' : undefined,
        stripePaymentId: order.id,
        cartIndex: i,
        cartTotalCount: items.length,
        reuseVendorAccountId,
      })
      accountIds.push(res.account.id)
    } catch (err: any) {

      const vid = err?.vendorAccountId || reuseVendorAccountId
      console.error(`[OrderComplete] WealthCharts slot ${i} grant failed for order ${order.id} (vendorAccountId=${vid}, stage=${err?.stage ?? '?'}): ${err?.message ?? err}`)

      try {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({
          key: `wc-grant-failed:${order.id}:${i}`,
          title: 'WealthCharts grant FAILED after payment',
          body:
            'A paid WealthCharts order could not be provisioned. The trader has been charged and has '
            + 'NO account. The webhook re-throws (and /api/cron/wc-provisioning-recovery re-drives on a '
            + 'deterministic vendorAccountId), so this may self-heal — if it does not, grant or refund manually.',
          context: {
            orderId: order.id,
            userId: order.userId,
            slot: i,
            cartSize: items.length,
            stage: err?.stage ?? 'unknown',
            vendorAccountId: vid,
            error: String(err?.message ?? err).slice(0, 300),
          },
        })
      } catch (alertErr: any) {
        console.error('[OrderComplete] wealthcharts grant-failure ops-alert failed:', alertErr?.message)
      }
      throw err
    }
  }

  await updateInstasettleOrderStatus(order.id, 'completed', txHash, cryptoAmount)

  if (order.couponId && paymentWasCreated) {
    try { await incrementCouponUseCount(order.couponId) } catch (err: any) {
      console.error('[OrderComplete] wealthcharts incrementCouponUseCount failed:', err?.message)
    }
  }
  await updateUser(order.userId, { platform: order.platform })
  try {
    const giveaway = await getActiveGiveaway()
    if (giveaway) {
      let eligible = true
      if (giveaway.requiredPromoCode) {
        const orderCode = await resolveOrderPromoCode({
          affiliateCode: order.affiliateCode ?? null,
          couponId: order.couponId ?? null,
        })
        eligible = orderCode === giveaway.requiredPromoCode
      }
      if (eligible) {
        await createGiveawayEntry({
          giveawayId: giveaway.id,
          userId: order.userId,
          paymentId,
          orderId: order.id,
          amountDollars: order.amountUsd,
          utmSource: (order as any).utmSource ?? null,
          utmMedium: (order as any).utmMedium ?? null,
          utmCampaign: (order as any).utmCampaign ?? null,
        })
      }
    }
  } catch (err: any) {
    console.error('[OrderComplete] wealthcharts giveaway entry creation failed:', err?.message)
  }

  console.log('[OrderComplete] ◀ completeWealthChartsPurchase done', {
    ...logCtx, accountIds, paymentId, durationMs: Date.now() - t0,
  })
  return { accountIds, paymentId }
}

function sizeStringToNumber(size: string): 25000 | 50000 | 100000 | 150000 {
  const n = (parseInt(String(size), 10) || 50) * 1000
  if (n === 25000 || n === 50000 || n === 100000 || n === 150000) return n
  return 50000
}
