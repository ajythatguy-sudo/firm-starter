import {
  activateSubscription,
  createSubscription,
  deactivateSubscription,
  getSubscription,
} from '@/lib/volumetrica'
import { isCanonicalVolBillingOwnerId } from '@/lib/vol-billing-inventory'

type SubscriptionRecord = {
  subscriptionId: string
  userId: string
  status: 0 | 1 | 2 | 3 | 4 | 5
}

type SubscriptionRead =
  | { kind: 'absent' }
  | { kind: 'present'; subscription: SubscriptionRecord }

function canonicalId(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    return null
  }
  return value
}

async function readSubscriptionStrict(
  volumetricaUserId: string,
): Promise<SubscriptionRead> {
  const response = await getSubscription(volumetricaUserId)
  if (!response.success) {
    if (response.statusCode === 404) return { kind: 'absent' }
    throw new Error(
      `strict Volumetrica subscription read failed: `
      + `${response.message || `HTTP ${response.statusCode ?? 'unknown'}`}`,
    )
  }
  if (!response.data || typeof response.data !== 'object') {
    throw new Error(
      'strict Volumetrica subscription read succeeded without data',
    )
  }

  const data = response.data as Record<string, unknown>
  const subscriptionId = canonicalId(
    data.subscriptionId ?? data.SubscriptionId ?? data.id,
  )
  const responseUserId = canonicalId(data.userId ?? data.UserId)
  const status = data.status ?? data.Status
  if (
    !subscriptionId
    || responseUserId !== volumetricaUserId
    || typeof status !== 'number'
    || !Number.isInteger(status)
    || status < 0
    || status > 5
  ) {
    throw new Error(
      'strict Volumetrica subscription response has invalid ID/status',
    )
  }
  return {
    kind: 'present',
    subscription: {
      subscriptionId,
      userId: responseUserId,
      status: status as SubscriptionRecord['status'],
    },
  }
}

function proveSubscriptionMutation(
  response: { data?: unknown },
  volumetricaUserId: string,
  expectedSubscriptionId: string,
  expectedState: 'active' | 'inactive',
): void {
  const data =
    response.data && typeof response.data === 'object'
      ? response.data as Record<string, unknown>
      : null
  const responseSubscriptionId = data
    ? canonicalId(data.subscriptionId ?? data.SubscriptionId ?? data.id)
    : null
  const responseUserId = data
    ? canonicalId(data.userId ?? data.UserId)
    : null
  const status = data ? data.status ?? data.Status : undefined
  const allowedStatuses = expectedState === 'active'
    ? [1, 2]
    : [0, 3, 4]
  if (
    responseSubscriptionId !== expectedSubscriptionId
    || responseUserId !== volumetricaUserId
    || typeof status !== 'number'
    || !Number.isInteger(status)
    || !allowedStatuses.includes(status)
  ) {
    throw new Error(
      `strict Volumetrica ${expectedState} mutation returned `
      + 'unconfirmed identity/status',
    )
  }
}

export async function ensureExactVolumetricaSubscriptionActive(
  volumetricaUserId: string,
): Promise<{ changed: boolean; created: boolean }> {
  if (!isCanonicalVolBillingOwnerId(volumetricaUserId)) {
    throw new Error('canonical Volumetrica user ID is required')
  }

  const current = await readSubscriptionStrict(volumetricaUserId)
  if (current.kind === 'absent') {
    const created = await createSubscription({
      userId: volumetricaUserId,
      platform: 0,
      dataFeedProducts: [0, 1, 2, 3],
    })
    if (!created.success || !created.data) {
      throw new Error(
        `strict Volumetrica subscription creation failed: `
        + `${created.message || 'vendor refusal'}`,
      )
    }
    const data = created.data as Record<string, unknown>
    const subscriptionId = canonicalId(
      data.subscriptionId ?? data.SubscriptionId ?? data.id,
    )
    const responseUserId = canonicalId(data.userId ?? data.UserId)
    if (!subscriptionId || responseUserId !== volumetricaUserId) {
      throw new Error(
        'strict Volumetrica subscription creation returned invalid identity',
      )
    }
    const activated = await activateSubscription(subscriptionId)
    if (!activated.success) {
      throw new Error(
        `strict Volumetrica subscription activation failed: `
        + `${activated.message || 'vendor refusal'}`,
      )
    }
    proveSubscriptionMutation(
      activated,
      volumetricaUserId,
      subscriptionId,
      'active',
    )
    return { changed: true, created: true }
  }

  const subscription = current.subscription
  if (subscription.status === 1 || subscription.status === 2) {
    return { changed: false, created: false }
  }
  if (subscription.status === 5) {
    throw new Error(
      'strict Volumetrica subscription is in vendor Error status',
    )
  }
  if (subscription.status === 4) {

    throw new Error(
      'strict Volumetrica subscription requires admin professional review',
    )
  }

  const activated = await activateSubscription(subscription.subscriptionId)
  if (!activated.success) {
    throw new Error(
      `strict Volumetrica subscription activation failed: `
      + `${activated.message || 'vendor refusal'}`,
    )
  }
  proveSubscriptionMutation(
    activated,
    volumetricaUserId,
    subscription.subscriptionId,
    'active',
  )
  return { changed: true, created: false }
}

export async function ensureExactVolumetricaSubscriptionInactive(
  volumetricaUserId: string,
): Promise<{ changed: boolean; absent: boolean }> {
  if (!isCanonicalVolBillingOwnerId(volumetricaUserId)) {
    throw new Error('canonical Volumetrica user ID is required')
  }

  const current = await readSubscriptionStrict(volumetricaUserId)
  if (current.kind === 'absent') {
    return { changed: false, absent: true }
  }

  const subscription = current.subscription
  if (
    subscription.status === 0
    || subscription.status === 3
    || subscription.status === 4
  ) {
    return { changed: false, absent: false }
  }
  if (subscription.status === 5) {
    throw new Error(
      'strict Volumetrica subscription is in vendor Error status',
    )
  }

  const deactivated = await deactivateSubscription(
    subscription.subscriptionId,
  )
  if (!deactivated.success) {
    throw new Error(
      `strict Volumetrica subscription deactivation failed: `
      + `${deactivated.message || 'vendor refusal'}`,
    )
  }
  proveSubscriptionMutation(
    deactivated,
    volumetricaUserId,
    subscription.subscriptionId,
    'inactive',
  )
  return { changed: true, absent: false }
}
