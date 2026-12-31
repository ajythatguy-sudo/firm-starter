import Whop from '@whop/sdk'
import crypto from 'crypto'
import { cachedAsync } from '@/lib/admin-cache'

let client: Whop | undefined

/** Delay setup until a provider method is requested. Never substitute a development key. */
function configuredClient(): Whop {
  if (client) return client
  const key = process.env.WHOP_API_KEY?.trim()
  if (!key) throw new Error('WHOP_API_KEY is not configured')
  client = new Whop({ apiKey: key })
  return client
}

export const whop = new Proxy({} as Whop, {
  get(_target, field) {
    const sdk = configuredClient()
    const member = Reflect.get(sdk, field)
    return typeof member === 'function' ? member.bind(sdk) : member
  },
})

export const ACTIVATION_FEE = 12900

export const PRODUCTS = {
  STANDARD_50K: {
    id: 'standard_50k',
    name: '$50K Standard',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 8700,
    accountSize: 50000,
    profitTarget: 2750,
    maxDrawdown: 2000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STANDARD_100K: {
    id: 'standard_100k',
    name: '$100K Standard',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 14700,
    accountSize: 100000,
    profitTarget: 5500,
    maxDrawdown: 3500,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },
  STANDARD_150K: {
    id: 'standard_150k',
    name: '$150K Standard',
    description: 'No activation fee - Auto-funded when you pass',
    priceMonthly: 19200,
    accountSize: 150000,
    profitTarget: 8250,
    maxDrawdown: 5000,
    accountType: 'evaluation' as const,
    billingStyle: 'standard' as const,
    activationFee: 0,
  },

  ACTIVATION_50K: {
    id: 'activation_50k',
    name: '$50K w/ Activation',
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
    name: '$100K w/ Activation',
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
    name: '$150K w/ Activation',
    description: 'Lower monthly fee + $129 activation when you pass',
    priceMonthly: 13700,
    accountSize: 150000,
    profitTarget: 8250,
    maxDrawdown: 5000,
    accountType: 'evaluation' as const,
    billingStyle: 'activation' as const,
    activationFee: ACTIVATION_FEE,
  },

  INSTANT_FUNDED_50K: {
    id: 'instant_50k',
    name: '$50K Instant Funded',
    description: 'Get funded immediately - skip the evaluation!',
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
    name: '$100K Instant Funded',
    description: 'Get funded immediately - skip the evaluation!',
    priceMonthly: 42700,
    accountSize: 100000,
    profitTarget: 0,
    maxDrawdown: 4000,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },
  INSTANT_FUNDED_150K: {
    id: 'instant_150k',
    name: '$150K Instant Funded',
    description: 'Get funded immediately - skip the evaluation!',
    priceMonthly: 52700,
    accountSize: 150000,
    profitTarget: 0,
    maxDrawdown: 5000,
    accountType: 'funded' as const,
    billingStyle: 'instant' as const,
    activationFee: 0,
  },
}

export function getWhopPlanId(
  billingStyle: 'standard' | 'activation' | 'instant',
  accountSize: string
): string {
  const map: Record<string, string | undefined> = {
    'standard_50k': process.env.WHOP_PLAN_STANDARD_50K,
    'standard_100k': process.env.WHOP_PLAN_STANDARD_100K,
    'standard_150k': process.env.WHOP_PLAN_STANDARD_150K,
    'activation_50k': process.env.WHOP_PLAN_ACTIVATION_50K,
    'activation_100k': process.env.WHOP_PLAN_ACTIVATION_100K,
    'activation_150k': process.env.WHOP_PLAN_ACTIVATION_150K,
    'instant_50k': process.env.WHOP_PLAN_INSTANT_50K,
    'instant_100k': process.env.WHOP_PLAN_INSTANT_100K,
    'instant_150k': process.env.WHOP_PLAN_INSTANT_150K,
  }
  const key = `${billingStyle}_${accountSize}`
  const planId = map[key]
  if (!planId) throw new Error(`No Whop plan ID configured for ${key}`)
  return planId
}

export function getProductBySize(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant' = 'standard'
) {
  if (billingStyle === 'instant') {
    if (sizeKey === '150k') return PRODUCTS.INSTANT_FUNDED_150K
    return sizeKey === '100k' ? PRODUCTS.INSTANT_FUNDED_100K : PRODUCTS.INSTANT_FUNDED_50K
  }
  if (billingStyle === 'activation') {
    if (sizeKey === '150k') return PRODUCTS.ACTIVATION_150K
    return sizeKey === '100k' ? PRODUCTS.ACTIVATION_100K : PRODUCTS.ACTIVATION_50K
  }
  if (sizeKey === '150k') return PRODUCTS.STANDARD_150K
  return sizeKey === '100k' ? PRODUCTS.STANDARD_100K : PRODUCTS.STANDARD_50K
}

export async function createCheckoutConfig(params: {
  planId: string
  userId: string
  customerEmail: string
  accountSize: string
  billingStyle: string
  affiliateCode?: string
  platform?: number
  redirectUrl: string
}): Promise<{ id: string; purchaseUrl: string; promoCode?: string }> {

  const whopPromoCode = params.affiliateCode
    ? (params.billingStyle === 'activation' ? `${params.affiliateCode}_ACT` : params.affiliateCode)
    : undefined

  console.log('[Whop] Creating checkout config for plan:', params.planId)
  const config = await whop.checkoutConfigurations.create({
    plan_id: params.planId,
    metadata: {
      userId: params.userId,
      accountSize: params.accountSize,
      billingStyle: params.billingStyle,
      affiliateCode: params.affiliateCode || '',
      platform: String(params.platform ?? 0),
    },
    redirect_url: params.redirectUrl,

    affiliate_code: params.affiliateCode || undefined,
  })

  let purchaseUrl = (config as any).purchase_url || config.purchase_url || ''
  console.log('[Whop] Checkout config created:', config.id, 'URL:', purchaseUrl || 'EMPTY')
  if (!purchaseUrl) {
    throw new Error(`Whop returned empty purchase_url for plan ${params.planId}`)
  }

  if (whopPromoCode && purchaseUrl) {
    const separator = purchaseUrl.includes('?') ? '&' : '?'
    purchaseUrl = `${purchaseUrl}${separator}d=${encodeURIComponent(whopPromoCode)}`
  }

  return { id: config.id, purchaseUrl, promoCode: whopPromoCode }
}

export async function createActivationCheckoutConfig(params: {
  userId: string
  evalAccountId: string
  activationInvoiceId: string
  redirectUrl: string
}): Promise<{ id: string; purchaseUrl: string }> {
  const planId = process.env.WHOP_PLAN_ACTIVATION_FEE
  if (!planId) throw new Error('WHOP_PLAN_ACTIVATION_FEE not configured')

  const config = await whop.checkoutConfigurations.create({
    plan_id: planId,
    metadata: {
      type: 'activation_fee',
      userId: params.userId,
      evalAccountId: params.evalAccountId,
      activationInvoiceId: params.activationInvoiceId,
    },
    redirect_url: params.redirectUrl,
  })
  return { id: config.id, purchaseUrl: (config as any).purchase_url || '' }
}

export async function cancelMembership(membershipId: string): Promise<void> {
  await whop.memberships.cancel(membershipId, {
    cancellation_mode: 'at_period_end',
  })
}

export async function uncancelMembership(membershipId: string): Promise<void> {
  await whop.memberships.uncancel(membershipId)
}

export async function getMembership(membershipId: string) {
  return whop.memberships.retrieve(membershipId)
}

export function verifyWebhook(body: string, headers: Record<string, string>): any {

  try {
    return whop.webhooks.unwrap(body, { headers })
  } catch (sdkErr) {
    console.warn('[Whop] SDK verification failed, trying manual:', (sdkErr as Error).message)
  }

  const secret = process.env.WHOP_WEBHOOK_SECRET
  if (!secret) throw new Error('WHOP_WEBHOOK_SECRET not configured')

  const msgId = headers['webhook-id']
  const timestamp = headers['webhook-timestamp']
  const signature = headers['webhook-signature']

  if (!msgId || !timestamp || !signature) {
    throw new Error(`Missing webhook headers: id=${!!msgId} ts=${!!timestamp} sig=${!!signature}`)
  }

  const signedContent = `${msgId}.${timestamp}.${body}`

  const secretCandidates: Buffer[] = []

  if (secret.startsWith('whsec_')) {
    secretCandidates.push(Buffer.from(secret.slice(6), 'base64'))
  }

  const stripped = secret.replace(/^ws_/, '')
  try { secretCandidates.push(Buffer.from(stripped, 'base64')) } catch {   }

  secretCandidates.push(Buffer.from(secret, 'utf-8'))

  if (stripped !== secret) {
    secretCandidates.push(Buffer.from(stripped, 'utf-8'))
  }

  const sigs = signature.split(' ')
  const sigValues = sigs.map(sig => sig.startsWith('v1,') ? sig.slice(3) : sig)

  for (const keyBytes of secretCandidates) {
    const expected = crypto.createHmac('sha256', keyBytes).update(signedContent).digest('base64')

    const matched = sigValues.some(sigValue => {
      if (sigValue.length !== expected.length) return false
      try {
        return crypto.timingSafeEqual(Buffer.from(sigValue), Buffer.from(expected))
      } catch {
        return false
      }
    })

    if (matched) {
      console.log('[Whop] Manual HMAC verification succeeded')
      return JSON.parse(body)
    }
  }

  console.error("[Whop] Manual HMAC verification failed - tried [lib/whop.ts:298]")
  console.error('[Whop] Got signatures:', sigValues.join(' | '))
  throw new Error('Webhook signature verification failed')
}

export async function createAffiliatePromoCode(affiliateCode: string): Promise<boolean> {
  const companyId = process.env.WHOP_COMPANY_ID!

  const standardPlanIds = [
    process.env.WHOP_PLAN_STANDARD_50K,
    process.env.WHOP_PLAN_STANDARD_100K,
    process.env.WHOP_PLAN_STANDARD_150K,
    process.env.WHOP_PLAN_INSTANT_50K,
    process.env.WHOP_PLAN_INSTANT_100K,
    process.env.WHOP_PLAN_INSTANT_150K,
  ].filter(Boolean) as string[]

  const activationPlanIds = [
    process.env.WHOP_PLAN_ACTIVATION_50K,
    process.env.WHOP_PLAN_ACTIVATION_100K,
    process.env.WHOP_PLAN_ACTIVATION_150K,
  ].filter(Boolean) as string[]

  try {

    await createSingleWhopPromo(affiliateCode, 10, companyId, standardPlanIds)

    await createSingleWhopPromo(`${affiliateCode}_ACT`, 35, companyId, activationPlanIds)
    return true
  } catch (error: any) {
    console.error('[Whop] Failed to create affiliate promo codes:', error)
    return false
  }
}

export async function getWhopRevenue(): Promise<{ total: number; count: number }> {

  if (!process.env.WHOP_API_KEY) return { total: 0, count: 0 }
  return cachedAsync('whop-revenue', 6 * 60 * 60 * 1000, async () => {
    let total = 0
    let count = 0
    const companyId = process.env.WHOP_COMPANY_ID

    for await (const payment of whop.payments.list({
      company_id: companyId,
      statuses: ['paid'],
    })) {

      const amount = payment.amount_after_fees ?? payment.usd_total ?? payment.total ?? 0
      total += Math.round(amount * 100)
      count++
    }

    return { total, count }
  })
}

async function createSingleWhopPromo(
  code: string,
  percentOff: number,
  companyId: string,
  planIds: string[],
): Promise<void> {
  try {
    await whop.promoCodes.create({
      code,
      company_id: companyId,
      promo_type: 'percentage',
      amount_off: percentOff,
      base_currency: 'usd',
      new_users_only: true,
      unlimited_stock: true,
      promo_duration_months: 1,
      plan_ids: planIds.length > 0 ? planIds : undefined,
    } as any)
  } catch (error: any) {
    if (error?.message?.includes('already') || error?.status === 409) {
      console.log(`[Whop] Promo code ${code} already exists`)
      return
    }
    throw error
  }
}
