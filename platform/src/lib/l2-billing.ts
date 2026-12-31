import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import * as volumetrica from '@/lib/volumetrica'
import { chargeCustomerProfile, createCustomerProfileWithCard } from '@/lib/authnet'
import { screenChargeForFraud } from '@/lib/card-fraud-screen'
import type { User } from '@/lib/db'

export const L2_PRICE_USD = 50
export const L2_PERIOD_DAYS = 30

export function l2FeedIds(): number[] {
  return (process.env.L2_DATA_FEED_IDS || '4,5,6,7')
    .split(',')
    .map(id => parseInt(id.trim(), 10))
    .filter(id => Number.isFinite(id) && id >= 0)
}

type FeedRead = { kind: 'read'; feeds: number[] } | { kind: 'unreadable' }

function readCurrentFeeds(sub: any): FeedRead {
  for (const key of ['dxDataProducts', 'dataFeedProducts', 'DataFeedProducts'] as const) {
    const value = sub?.[key]
    if (Array.isArray(value)) {

      const feeds = value
        .map((f: unknown) => (typeof f === 'number' ? f : typeof f === 'string' ? Number(f) : NaN))
        .filter((f: number) => Number.isFinite(f))
      return { kind: 'read', feeds }
    }
  }
  return { kind: 'unreadable' }
}

export function generateL2RefId(): string {
  const hex = crypto.randomBytes(9).toString('hex')
  return `L2-${hex.slice(0, 17)}`
}

export async function activateL2Feeds(volumetricaUserId: string | null | undefined): Promise<{
  ok: boolean
  subscriptionId?: string
  dxAgreementSigned?: boolean
  dxAgreementLink?: string | null
  reason?: string
}> {
  if (!volumetricaUserId) {
    return { ok: false, reason: 'no-vol-user' }
  }

  const subResult = await volumetrica.getSubscription(volumetricaUserId)
  if (!subResult.success || !subResult.data) {
    return { ok: false, reason: `vol-get-failed: ${subResult.message || 'no-data'}` }
  }
  const sub: any = subResult.data
  const subscriptionId: string | undefined = sub.subscriptionId || sub.SubscriptionId || sub.id
  if (!subscriptionId) {
    return { ok: false, reason: 'no-subscription-id-in-vol-response' }
  }

  const read = readCurrentFeeds(sub)
  if (read.kind === 'unreadable') {
    return { ok: false, subscriptionId, reason: 'vol-feed-list-unreadable' }
  }
  const currentFeeds = read.feeds

  const merged = Array.from(new Set([...currentFeeds, ...l2FeedIds()]))

  const updateResult = await volumetrica.updateSubscription({
    subscriptionId,
    dataFeedProducts: merged,

    ...({ volumetricaPlatform: 2 } as any),
  })
  if (!updateResult.success) {
    return { ok: false, subscriptionId, reason: `vol-put-failed: ${updateResult.message || 'unknown'}` }
  }

  const verifyResult = await volumetrica.getSubscription(volumetricaUserId)
  const verifyData: any = verifyResult.success ? verifyResult.data : {}
  return {
    ok: true,
    subscriptionId,
    dxAgreementSigned: !!verifyData.dxAgreementSigned,
    dxAgreementLink: verifyData.dxAgreementLink || null,
  }
}

export async function deactivateL2Feeds(volumetricaUserId: string | null | undefined): Promise<{ ok: boolean; reason?: string }> {
  if (!volumetricaUserId) {
    return { ok: false, reason: 'no-vol-user' }
  }

  const subResult = await volumetrica.getSubscription(volumetricaUserId)
  if (!subResult.success || !subResult.data) {
    return { ok: false, reason: `vol-get-failed: ${subResult.message || 'no-data'}` }
  }
  const sub: any = subResult.data
  const subscriptionId: string | undefined = sub.subscriptionId || sub.SubscriptionId || sub.id
  if (!subscriptionId) {
    return { ok: false, reason: 'no-subscription-id-in-vol-response' }
  }

  const read = readCurrentFeeds(sub)
  if (read.kind === 'unreadable') {
    return { ok: false, reason: 'vol-feed-list-unreadable' }
  }
  const currentFeeds = read.feeds
  const l2 = new Set(l2FeedIds())
  const filtered = currentFeeds.filter(f => !l2.has(f))

  const desired = Array.from(new Set([...filtered, ...volumetrica.CME_GROUP_L1_DATA_FEEDS]))

  const alreadyDesired =
    currentFeeds.length === desired.length && desired.every(f => currentFeeds.includes(f))
  if (alreadyDesired && (sub.volumetricaPlatform === 1 || sub.volumetricaPlatform === '1')) {
    return { ok: true }
  }

  const updateResult = await volumetrica.updateSubscription({
    subscriptionId,
    dataFeedProducts: desired,
    ...({ volumetricaPlatform: 1 } as any),
  })
  if (!updateResult.success) {
    return { ok: false, reason: `vol-put-failed: ${updateResult.message || 'unknown'}` }
  }
  return { ok: true }
}

export async function startL2Subscription(params: {
  userId: string
  email: string
  dataDescriptor: string
  dataValue: string

  customerIP?: string | null
}): Promise<{
  customerProfileId: string
  paymentProfileId: string
  transId: string
  refId: string
}> {
  const { userId, email, dataDescriptor, dataValue, customerIP } = params

  const { customerProfileId, paymentProfileId } = await createCustomerProfileWithCard({
    merchantCustomerId: userId,
    email,
    dataDescriptor,
    dataValue,
    description: 'Pilot L2 market data',
  })

  const refId = generateL2RefId()
  const { transId, cardLast4, cardBrand, cvvResult } = await chargeCustomerProfile({
    customerProfileId,
    paymentProfileId,
    amount: L2_PRICE_USD,
    refId,
    description: 'Pilot L2 market data — initial',
    email,
    customerIP,
    context: { source: 'l2_initial', userId },
  })

  await screenChargeForFraud({ userId, email, cardLast4, cardBrand, cvvResult, source: 'l2_initial' }).catch(() => {})

  return { customerProfileId, paymentProfileId, transId, refId }
}

export async function chargeL2Renewal(user: User): Promise<{
  transId: string
  refId: string
}> {
  if (!user.l2AuthnetCustomerProfileId || !user.l2AuthnetPaymentProfileId) {
    throw new Error(`User ${user.id} is missing CIM profile IDs for L2 renewal`)
  }
  const refId = generateL2RefId()
  const { transId, cardLast4, cardBrand, cvvResult } = await chargeCustomerProfile({
    customerProfileId: user.l2AuthnetCustomerProfileId,
    paymentProfileId: user.l2AuthnetPaymentProfileId,
    amount: L2_PRICE_USD,
    refId,
    description: 'Pilot L2 market data — monthly renewal',
    email: user.email,
    context: { source: 'l2_renewal', userId: user.id },
  })

  await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4, cardBrand, cvvResult, source: 'l2_renewal' }).catch(() => {})
  return { transId, refId }
}

export async function recordL2Active(params: {
  userId: string
  customerProfileId?: string
  paymentProfileId?: string
  periodDays?: number
}): Promise<void> {
  const { userId, customerProfileId, paymentProfileId, periodDays } = params
  const days = periodDays ?? L2_PERIOD_DAYS

  if (customerProfileId && paymentProfileId) {
    await sql.query(
      `UPDATE users SET
         l2_data_active = TRUE,
         l2_data_canceled_at = NULL,
         l2_data_expires_at = NOW() + INTERVAL '${days} days',
         l2_authnet_customer_profile_id = $2,
         l2_authnet_payment_profile_id = $3,
         l2_renewal_failure_count = 0,
         updated_at = NOW()
       WHERE id = $1`,
      [userId, customerProfileId, paymentProfileId],
    )
  } else {

    await sql.query(
      `UPDATE users SET
         l2_data_expires_at = GREATEST(COALESCE(l2_data_expires_at, NOW()), NOW()) + INTERVAL '${days} days',
         l2_renewal_failure_count = 0,
         updated_at = NOW()
       WHERE id = $1`,
      [userId],
    )
  }
}

export async function incrementL2RenewalFailure(userId: string): Promise<number> {
  const { rows } = await sql.query(
    `UPDATE users
       SET l2_renewal_failure_count = COALESCE(l2_renewal_failure_count, 0) + 1,
           updated_at = NOW()
     WHERE id = $1
     RETURNING l2_renewal_failure_count`,
    [userId],
  )
  return Number(rows[0]?.l2_renewal_failure_count) || 0
}

export async function recordL2Canceled(userId: string): Promise<void> {
  await sql.query(
    `UPDATE users SET l2_data_canceled_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [userId],
  )
}

export async function deactivateL2ForUser(user: User): Promise<{ vol: { ok: boolean; reason?: string } }> {
  const vol = await deactivateL2Feeds(user.volumetricaUserId as string | null | undefined)
  await sql.query(
    `UPDATE users SET
       l2_data_active = FALSE,
       l2_data_expires_at = NULL,
       updated_at = NOW()
     WHERE id = $1`,
    [user.id],
  )
  return { vol }
}
