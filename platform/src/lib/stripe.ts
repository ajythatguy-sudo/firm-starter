import Stripe from 'stripe'
import { cachedAsync } from '@/lib/admin-cache'

let client: Stripe | undefined

/** Delay setup until a provider method is requested. Never substitute a development key. */
function configuredClient(): Stripe {
  if (client) return client
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  if (!key) throw new Error('STRIPE_SECRET_KEY is not configured')
  client = new Stripe(key, { apiVersion: '2023-10-16' })
  return client
}

export const stripe = new Proxy({} as Stripe, {
  get(_target, field) {
    const sdk = configuredClient()
    const member = Reflect.get(sdk, field)
    return typeof member === 'function' ? member.bind(sdk) : member
  },
})

export const ACTIVATION_FEE = 12900

export const RESET_DISCOUNT_RATE = 0.40
export const RESET_WINDOW_HOURS = 72

export const FUNDED_RESET_DISCOUNT_RATE = 0.10

export const FUNDED_RESET_PRICE_USD = 399

export const PRODUCTS = {

  STANDARD_25K: {
    id: 'standard_25k',
    style: 'track' as const,
    name: '$25K Gas',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 9900,
    accountSize: 25000,
    profitTarget: 1375,
    maxDrawdown: 1000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STANDARD_50K: {
    id: 'standard_50k',
    style: 'track' as const,
    name: '$50K Gas',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 11900,
    accountSize: 50000,
    profitTarget: 2750,
    maxDrawdown: 2000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STANDARD_100K: {
    id: 'standard_100k',
    style: 'track' as const,
    name: '$100K Gas',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 23800,
    accountSize: 100000,
    profitTarget: 5500,
    maxDrawdown: 3500,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STANDARD_150K: {
    id: 'standard_150k',
    style: 'track' as const,
    name: '$150K Gas',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 29800,
    accountSize: 150000,
    profitTarget: 8250,
    maxDrawdown: 5000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },

  ACTIVATION_50K: {
    id: 'activation_50k',
    style: 'track' as const,
    name: '$50K Gas w/ Activation',
    description: 'Lower monthly fee + $129 activation when you pass',
    priceMonthly: 4700,
    accountSize: 50000,
    profitTarget: 2750,
    maxDrawdown: 2000,
    accountType: 'evaluation' as const,
    billingStyle: 'activation' as const,
    activationFee: ACTIVATION_FEE,
  },
  ACTIVATION_100K: {
    id: 'activation_100k',
    style: 'track' as const,
    name: '$100K Gas w/ Activation',
    description: 'Lower monthly fee + $129 activation when you pass',
    priceMonthly: 9700,
    accountSize: 100000,
    profitTarget: 5500,
    maxDrawdown: 3500,
    accountType: 'evaluation' as const,
    billingStyle: 'activation' as const,
    activationFee: ACTIVATION_FEE,
  },
  ACTIVATION_150K: {
    id: 'activation_150k',
    style: 'track' as const,
    name: '$150K Gas w/ Activation',
    description: 'Lower monthly fee + $129 activation when you pass',
    priceMonthly: 13700,
    accountSize: 150000,
    profitTarget: 8250,
    maxDrawdown: 5000,
    accountType: 'evaluation' as const,
    billingStyle: 'activation' as const,
    activationFee: ACTIVATION_FEE,
  },

  INSTANT_FUNDED_25K: {
    id: 'instant_25k',
    style: 'street' as const,
    name: '$25K Diesel',
    description: 'Get funded immediately - skip the evaluation! (Electric rules)',
    priceMonthly: 19700,
    accountSize: 25000,
    profitTarget: 0,
    maxDrawdown: 1000,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },
  INSTANT_FUNDED_50K: {
    id: 'instant_50k',
    style: 'street' as const,
    name: '$50K Diesel',
    description: 'Get funded immediately - skip the evaluation! (Electric rules)',
    priceMonthly: 32700,
    accountSize: 50000,
    profitTarget: 0,
    maxDrawdown: 2000,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },
  INSTANT_FUNDED_100K: {
    id: 'instant_100k',
    style: 'street' as const,
    name: '$100K Diesel',
    description: 'Get funded immediately - skip the evaluation! (Electric rules)',
    priceMonthly: 42700,
    accountSize: 100000,
    profitTarget: 0,
    maxDrawdown: 3500,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },
  INSTANT_FUNDED_150K: {
    id: 'instant_150k',
    style: 'street' as const,
    name: '$150K Diesel',
    description: 'Get funded immediately - skip the evaluation! (Electric rules)',
    priceMonthly: 52700,
    accountSize: 150000,
    profitTarget: 0,
    maxDrawdown: 5000,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },

  STREET_25K: {
    id: 'street_25k',
    style: 'street' as const,
    name: '$25K Electric',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 7900,
    accountSize: 25000,
    profitTarget: 1375,
    maxDrawdown: 1000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STREET_50K: {
    id: 'street_50k',
    style: 'street' as const,
    name: '$50K Electric',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 9500,
    accountSize: 50000,
    profitTarget: 2750,
    maxDrawdown: 2000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STREET_100K: {
    id: 'street_100k',
    style: 'street' as const,
    name: '$100K Electric',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 19000,
    accountSize: 100000,
    profitTarget: 5500,
    maxDrawdown: 3500,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STREET_150K: {
    id: 'street_150k',
    style: 'street' as const,
    name: '$150K Electric',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 23800,
    accountSize: 150000,
    profitTarget: 8250,
    maxDrawdown: 5000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
}

export function getResetPriceUsd(
  accountSize: number,
  billingStyle: 'standard' | 'activation' | 'instant' | string | null | undefined,
  accountType?: 'evaluation' | 'funded' | string | null,
  accountStyle?: 'track' | 'street' | string | null,
): number | null {
  if (accountType === 'funded') {

    const fundedSizeKey =
      accountSize >= 150_000 ? '150k'
      : accountSize >= 100_000 ? '100k'
      : accountSize >= 50_000 ? '50k'
      : '25k'
    const diesel = getProductBySize(fundedSizeKey, 'instant')
    const reset = (diesel.priceMonthly / 100) * (1 - FUNDED_RESET_DISCOUNT_RATE)
    return Math.round(reset * 100) / 100
  }

  const style = (billingStyle || 'standard') as 'standard' | 'activation' | 'instant'
  if (style !== 'standard' && style !== 'activation') return null
  const sizeKey =
    accountSize >= 150_000 ? '150k'
    : accountSize >= 100_000 ? '100k'
    : accountSize >= 50_000 ? '50k'
    : '25k'

  const acctStyle: 'track' | 'street' = accountStyle === 'street' ? 'street' : 'track'
  const product = getProductBySize(sizeKey, style, acctStyle)
  const fullPriceUsd = product.priceMonthly / 100
  const reset = fullPriceUsd * (1 - RESET_DISCOUNT_RATE)
  return Math.round(reset * 100) / 100
}

function getProductBySize(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant' = 'standard',
  style: 'track' | 'street' = 'track'
) {

  if (billingStyle === 'instant') {
    if (sizeKey === '150k') return PRODUCTS.INSTANT_FUNDED_150K
    if (sizeKey === '100k') return PRODUCTS.INSTANT_FUNDED_100K
    if (sizeKey === '25k') return PRODUCTS.INSTANT_FUNDED_25K
    return PRODUCTS.INSTANT_FUNDED_50K
  }

  if (style === 'street') {

    if (sizeKey === '150k') return PRODUCTS.STREET_150K
    if (sizeKey === '100k') return PRODUCTS.STREET_100K
    if (sizeKey === '25k') return PRODUCTS.STREET_25K
    return PRODUCTS.STREET_50K
  }

  if (billingStyle === 'activation') {

    if (sizeKey === '150k') return PRODUCTS.ACTIVATION_150K
    return sizeKey === '100k' ? PRODUCTS.ACTIVATION_100K : PRODUCTS.ACTIVATION_50K
  }

  if (sizeKey === '150k') return PRODUCTS.STANDARD_150K
  if (sizeKey === '100k') return PRODUCTS.STANDARD_100K
  if (sizeKey === '25k') return PRODUCTS.STANDARD_25K
  return PRODUCTS.STANDARD_50K
}

export function getProductDisplayName(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant' = 'standard',
  style: 'track' | 'street' = 'track',
): string {
  return getProductBySize(sizeKey, billingStyle, style).name
}

export async function createEmbeddedCheckoutSession(params: {
  customerId?: string
  customerEmail: string
  userId: string
  returnUrl: string
  affiliateCode?: string
  couponId?: string
  priceId?: string
  accountSize?: string
  billingStyle?: 'standard' | 'activation' | 'instant'
  platform?: number
}) {
  const product = getProductBySize(params.accountSize || '50k', params.billingStyle || 'standard')

  const isInstant = params.billingStyle === 'instant'

  const description = params.affiliateCode
    ? `${product.description} | Ref: ${params.affiliateCode}`
    : product.description

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = params.priceId
    ? [{ price: params.priceId, quantity: 1 }]
    : [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: product.name,
              description,
            },
            unit_amount: product.priceMonthly,
            ...(isInstant ? {} : { recurring: { interval: 'month' } }),
          },
          quantity: 1,
        },
      ]

  const sessionConfig: Stripe.Checkout.SessionCreateParams = {
    customer: params.customerId,
    customer_email: params.customerId ? undefined : params.customerEmail,
    mode: isInstant ? 'payment' : 'subscription',
    payment_method_types: ['card'],
    line_items: lineItems,
    ui_mode: 'embedded',
    return_url: `${params.returnUrl}?session_id={CHECKOUT_SESSION_ID}`,
    metadata: {
      userId: params.userId,
      productId: product.id,
      accountSize: params.accountSize || '50k',
      billingStyle: params.billingStyle || 'standard',
      affiliateCode: params.affiliateCode || '',
      accountType: product.accountType,
      platform: String(params.platform ?? 0),
    },

    ...(isInstant
      ? { payment_intent_data: { description: `${product.name}${params.affiliateCode ? ` | Ref: ${params.affiliateCode}` : ''}` } }
      : { subscription_data: { description: `${product.name}${params.affiliateCode ? ` | Ref: ${params.affiliateCode}` : ''}` } }
    ),
  }

  if (params.couponId) {
    sessionConfig.discounts = [{ coupon: params.couponId }]
  }

  const session = await stripe.checkout.sessions.create(sessionConfig)
  return session
}

export async function getOrCreateAffiliateCoupon(billingStyle?: string): Promise<string> {
  const isActivation = billingStyle === 'activation'
  const couponId = isActivation ? 'AFFILIATE_35' : 'AFFILIATE_10'
  const percentOff = isActivation ? 35 : 10

  try {
    await stripe.coupons.retrieve(couponId)
    return couponId
  } catch {
    const coupon = await stripe.coupons.create({
      id: couponId,
      percent_off: percentOff,
      duration: 'forever',
      name: `Affiliate Referral Discount - ${percentOff}% Off`,
    })
    return coupon.id
  }
}

export async function createAffiliatePromotionCode(affiliateCode: string): Promise<boolean> {
  try {

    const couponId = await getOrCreateAffiliateCoupon()

    try {
      const existingCodes = await stripe.promotionCodes.list({
        code: affiliateCode,
        limit: 1,
      })

      if (existingCodes.data.length > 0) {

        return true
      }
    } catch (error) {

    }

    await stripe.promotionCodes.create({
      code: affiliateCode,
      coupon: couponId,
      active: true,
      max_redemptions: undefined,
      metadata: {
        type: 'affiliate_referral',
        affiliateCode: affiliateCode,
      },
    })

    return true
  } catch (error) {
    console.error('Failed to create Stripe promotion code:', error)
    return false
  }
}

export async function createL2DataCheckoutSession(params: {
  customerId: string
  customerEmail: string
  userId: string
  returnUrl: string
}) {
  const priceId = process.env.STRIPE_L2_PRICE_ID

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = priceId
    ? [{ price: priceId, quantity: 1 }]
    : [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: 'Level 2 Market Data',
              description: 'Full depth-of-market data for all CME Group exchanges',
            },
            unit_amount: 5000,
            recurring: { interval: 'month' },
          },
          quantity: 1,
        },
      ]

  const session = await stripe.checkout.sessions.create({
    customer: params.customerId,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: lineItems,
    ui_mode: 'embedded',
    return_url: `${params.returnUrl}?session_id={CHECKOUT_SESSION_ID}&type=l2_data`,
    metadata: {
      type: 'l2_data',
      userId: params.userId,
    },
    subscription_data: {
      description: 'Level 2 Market Data - Depth of Market',
    },
  })
  return session
}

export async function getCheckoutSession(sessionId: string) {
  return stripe.checkout.sessions.retrieve(sessionId)
}

export async function createCustomer(email: string, name: string, userId: string) {
  return stripe.customers.create({
    email,
    name,
    metadata: { userId },
  })
}

export async function createBillingPortalSession(customerId: string, returnUrl: string) {
  return stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
  })
}

export function constructWebhookEvent(payload: string | Buffer, signature: string) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET is not configured')
  }
  return stripe.webhooks.constructEvent(
    payload,
    signature,
    webhookSecret
  )
}

export async function createActivationCheckoutSession(params: {
  customerId: string
  customerEmail?: string
  amountCents: number
  accountId?: string
  evalAccountId?: string
  activationInvoiceId?: string
  userId: string
  successUrl?: string
  cancelUrl?: string
  returnUrl?: string
}) {

  if (!params.amountCents || params.amountCents < 100) {
    throw new Error(`Invalid activation fee: ${params.amountCents} cents`)
  }

  const successUrl = params.successUrl || params.returnUrl || ''
  const cancelUrl = params.cancelUrl || params.returnUrl || ''

  const session = await stripe.checkout.sessions.create({
    customer: params.customerId,
    payment_method_types: ['card'],
    line_items: [{
      price_data: {
        currency: 'usd',
        product_data: {
          name: 'Funded Account Activation Fee',
          description: `Activation fee for funded trading account`,
        },
        unit_amount: params.amountCents,
      },
      quantity: 1,
    }],
    mode: 'payment',
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: {
      type: 'activation_fee',
      accountId: params.accountId || params.evalAccountId || '',
      evalAccountId: params.evalAccountId || params.accountId || '',
      activationInvoiceId: params.activationInvoiceId || '',
      userId: params.userId,
    },
  })
  return session
}

export async function getStripeRevenue(): Promise<{ total: number; count: number }> {

  if (!process.env.STRIPE_SECRET_KEY) return { total: 0, count: 0 }
  return cachedAsync('stripe-revenue', 6 * 60 * 60 * 1000, async () => {
    let total = 0
    let count = 0
    let startingAfter: string | undefined

    while (true) {
      const params: Stripe.BalanceTransactionListParams = { type: 'charge', limit: 100 }
      if (startingAfter) params.starting_after = startingAfter
      const txns = await stripe.balanceTransactions.list(params)
      for (const txn of txns.data) {
        total += txn.net
        count++
      }
      if (!txns.has_more) break
      startingAfter = txns.data[txns.data.length - 1].id
    }

    return { total, count }
  })
}
