import crypto from 'crypto'
import { PRODUCTS } from './stripe'

const API_KEY = process.env.INSTASETTLE_API_KEY || ''

const PAYMENT_THRESHOLD = 0.60

export interface WalletGenerationResult {
  addressIn: string
  polygonAddressIn: string
  callbackUrl: string
}

export async function generateWallet(callbackUrl: string): Promise<WalletGenerationResult> {
  const customDomain = process.env.INSTASETTLE_CUSTOM_DOMAIN || 'pay.instasettle.net'
  const payoutWallet = process.env.INSTASETTLE_PAYOUT_WALLET

  if (!payoutWallet) {
    throw new Error('INSTASETTLE_PAYOUT_WALLET is not configured')
  }

  const url = `https://${customDomain}/control/wallet.php?address=${encodeURIComponent(payoutWallet)}&callback=${encodeURIComponent(callbackUrl)}`

  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })

  if (!response.ok) {
    throw new Error(`InstaSettle wallet.php returned HTTP ${response.status}`)
  }

  const body = await response.json()

  if (!body || !body.address_in) {
    throw new Error('InstaSettle wallet.php response missing address_in')
  }

  return {
    addressIn: body.address_in,
    polygonAddressIn: body.polygon_address_in || '',
    callbackUrl: body.callback_url || callbackUrl,
  }
}

export function buildCheckoutUrl(params: {
  addressIn: string
  amountUsd: number
  email: string
  currency?: string
}): string {
  const customDomain = process.env.INSTASETTLE_CUSTOM_DOMAIN || 'pay.instasettle.net'

  return `https://${customDomain}/process-payment.php?address=${params.addressIn}&amount=${params.amountUsd.toFixed(2)}&provider=hosted&email=${encodeURIComponent(params.email)}&currency=${params.currency || 'USD'}`
}

export function verifyCallback(
  storedNonce: string,
  receivedNonce: string,
  valueCoin: number,
  expectedAmount: number
): { valid: boolean; reason?: string } {
  if (!storedNonce || !receivedNonce) {
    return { valid: false, reason: 'Invalid nonce' }
  }

  const a = Buffer.from(storedNonce)
  const b = Buffer.from(receivedNonce)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'Invalid nonce' }
  }

  const threshold = PAYMENT_THRESHOLD * expectedAmount
  if (valueCoin < threshold) {
    return {
      valid: false,
      reason: `Payment ${valueCoin} is below ${(PAYMENT_THRESHOLD * 100).toFixed(0)}% threshold (${threshold.toFixed(2)}) of expected ${expectedAmount}`,
    }
  }

  return { valid: true }
}

export async function logPaymentToDashboard(data: {
  orderId: string
  amountUsd: number
  amountCrypto: number
  status: string
  customerEmail: string
  walletAddress: string
  trackingAddress: string
  txHash: string
}) {
  if (!API_KEY) return

  try {
    await fetch('https://app.instasettle.net/api/webhook/payment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY,
      },
      body: JSON.stringify({
        order_id: data.orderId,
        amount_usd: data.amountUsd,
        amount_crypto: data.amountCrypto,
        currency: 'USD',
        status: data.status,
        customer_email: data.customerEmail,
        wallet_address: data.walletAddress,
        tracking_address: data.trackingAddress,
        tx_hash: data.txHash,
        provider: 'hosted',
      }),
      signal: AbortSignal.timeout(5000),
    })
  } catch (err) {
    console.error('[InstaSettle] Failed to log payment to dashboard:', err)
  }
}

export function getOneTimePrice(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant',
  hasAffiliate: boolean,
  customDiscountRate?: number | null
): number {
  const product = getProductBySize(sizeKey, billingStyle)
  let priceUsd = product.priceMonthly / 100

  if (hasAffiliate) {
    const discountRate = getEffectiveDiscountRate(billingStyle, customDiscountRate)
    priceUsd = Math.round(priceUsd * (1 - discountRate) * 100) / 100
  }

  return priceUsd
}

export function getEffectiveDiscountRate(
  billingStyle: 'standard' | 'activation' | 'instant',
  customDiscountRate?: number | null
): number {

  if (billingStyle === 'instant') return 0.10
  return customDiscountRate != null
    ? customDiscountRate
    : (billingStyle === 'activation' ? 0.35 : 0.10)
}

export const ACTIVATION_FEE_USD = 129

const PAYMENT_LINKS: Record<string, string> = {
  standard_50k: process.env.INSTASETTLE_LINK_STANDARD_50K || '',
  standard_100k: process.env.INSTASETTLE_LINK_STANDARD_100K || '',
  standard_150k: process.env.INSTASETTLE_LINK_STANDARD_150K || '',
  activation_50k: process.env.INSTASETTLE_LINK_ACTIVATION_50K || '',
  activation_100k: process.env.INSTASETTLE_LINK_ACTIVATION_100K || '',
  activation_150k: process.env.INSTASETTLE_LINK_ACTIVATION_150K || '',
  activation_fee: process.env.INSTASETTLE_LINK_ACTIVATION_FEE || '',
  instant_50k: process.env.INSTASETTLE_LINK_INSTANT_50K || '',
  instant_100k: process.env.INSTASETTLE_LINK_INSTANT_100K || '',
  instant_150k: process.env.INSTASETTLE_LINK_INSTANT_150K || '',
}

export function getPaymentLink(
  accountSize: string,
  billingStyle: 'standard' | 'activation' | 'instant'
): string {
  const key = `${billingStyle}_${accountSize}`
  const link = PAYMENT_LINKS[key]
  if (!link) throw new Error(`No payment link for ${key}`)
  return link
}

export function getActivationFeeLink(): string {
  if (!PAYMENT_LINKS.activation_fee) throw new Error('Activation fee link is not configured')
  return PAYMENT_LINKS.activation_fee
}

function getProductBySize(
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

export function getProductType(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant'
): string {
  if (billingStyle === 'instant') {
    return sizeKey === '150k' ? 'instant_funded_150k' : sizeKey === '100k' ? 'instant_funded_100k' : 'instant_funded_50k'
  }
  if (billingStyle === 'activation') {
    return sizeKey === '150k' ? 'activation_150k' : sizeKey === '100k' ? 'activation_100k' : 'activation_50k'
  }
  return sizeKey === '150k' ? 'standard_150k' : sizeKey === '100k' ? 'standard_100k' : 'standard_50k'
}

export function getProductName(
  sizeKey: string,
  billingStyle: 'standard' | 'activation' | 'instant'
): string {
  const product = getProductBySize(sizeKey, billingStyle)
  return product.name
}
