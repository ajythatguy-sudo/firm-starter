import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSubscription: vi.fn(),
  createSubscription: vi.fn(),
  activateSubscription: vi.fn(),
  confirmSubscription: vi.fn(),
  deactivateSubscription: vi.fn(),
}))

vi.mock('@/lib/volumetrica', () => ({
  getSubscription: mocks.getSubscription,
  createSubscription: mocks.createSubscription,
  activateSubscription: mocks.activateSubscription,
  confirmSubscription: mocks.confirmSubscription,
  deactivateSubscription: mocks.deactivateSubscription,
}))

import {
  ensureExactVolumetricaSubscriptionActive,
  ensureExactVolumetricaSubscriptionInactive,
} from '@/lib/vol-subscription-lifecycle'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.activateSubscription.mockImplementation(
    async (subscriptionId: string) => ({
      success: true,
      data: { subscriptionId, userId: 'vol-user', status: 1 },
    }),
  )
  mocks.confirmSubscription.mockResolvedValue({ success: true })
  mocks.deactivateSubscription.mockImplementation(
    async (subscriptionId: string) => ({
      success: true,
      data: { subscriptionId, userId: 'vol-user', status: 0 },
    }),
  )
  mocks.createSubscription.mockResolvedValue({
    success: true,
    data: { subscriptionId: 'sub-created', userId: 'vol-user' },
  })
})

describe('strict Volumetrica subscription activation', () => {
  it('creates only after a conclusive 404 and activates the new seat', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: false,
      statusCode: 404,
      message: 'not found',
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).resolves.toEqual({ changed: true, created: true })

    expect(mocks.createSubscription).toHaveBeenCalledWith({
      userId: 'vol-user',
      platform: 0,
      dataFeedProducts: [0, 1, 2, 3],
    })
    expect(mocks.activateSubscription).toHaveBeenCalledWith('sub-created')
  })

  it.each([
    { success: false, statusCode: 500, message: 'outage' },
    { success: false, message: 'network failure' },
    { success: true },
    { success: true, data: {} },
    {
      success: true,
      data: { subscriptionId: 'sub-1', status: 1 },
    },
    {
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'different-vol-user',
        status: 1,
      },
    },
    {
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status: '1' },
    },
  ])('rejects non-authoritative reads without creating %#', async (response) => {
    mocks.getSubscription.mockResolvedValue(response)

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).rejects.toThrow(/strict Volumetrica/)
    expect(mocks.createSubscription).not.toHaveBeenCalled()
  })

  it('rejects a created subscription bound to a different owner', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: false,
      statusCode: 404,
    })
    mocks.createSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-created',
        userId: 'different-vol-user',
      },
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).rejects.toThrow(/invalid identity/)
    expect(mocks.activateSubscription).not.toHaveBeenCalled()
  })

  it.each([1, 2])('accepts usable status %s without a write', async (status) => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status },
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).resolves.toEqual({ changed: false, created: false })
    expect(mocks.activateSubscription).not.toHaveBeenCalled()
    expect(mocks.confirmSubscription).not.toHaveBeenCalled()
  })

  it.each([0, 3])('activates recoverable status %s', async (status) => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status },
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).resolves.toEqual({ changed: true, created: false })
    expect(mocks.activateSubscription).toHaveBeenCalledWith('sub-1')
  })

  it('rejects activation success without exact active result evidence', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'vol-user',
        status: 0,
      },
    })
    mocks.activateSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'vol-user',
        status: 4,
      },
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).rejects.toThrow(/unconfirmed identity\/status/)
  })

  it('never clears the admin-owned PropfirmOnHold review gate', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'vol-user',
        status: 4,
        confirmationId: 'confirm-1',
      },
    })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).rejects.toThrow(/admin professional review/)
    expect(mocks.activateSubscription).not.toHaveBeenCalled()
    expect(mocks.confirmSubscription).not.toHaveBeenCalled()
  })

  it.each([
    { subscriptionId: 'sub-1', userId: 'vol-user', status: 4 },
    { subscriptionId: 'sub-1', userId: 'vol-user', status: 5 },
  ])('fails closed for unrecoverable status evidence %#', async (data) => {
    mocks.getSubscription.mockResolvedValue({ success: true, data })

    await expect(
      ensureExactVolumetricaSubscriptionActive('vol-user'),
    ).rejects.toThrow(/strict Volumetrica/)
    expect(mocks.activateSubscription).not.toHaveBeenCalled()
    expect(mocks.confirmSubscription).not.toHaveBeenCalled()
  })
})

describe('strict Volumetrica subscription deactivation', () => {
  it('accepts only a conclusive 404 as an absent seat', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: false,
      statusCode: 404,
    })

    await expect(
      ensureExactVolumetricaSubscriptionInactive('vol-user'),
    ).resolves.toEqual({ changed: false, absent: true })
    expect(mocks.deactivateSubscription).not.toHaveBeenCalled()
  })

  it.each([0, 3, 4])(
    'accepts conclusive inactive status %s without a write',
    async (status) => {
      mocks.getSubscription.mockResolvedValue({
        success: true,
        data: { subscriptionId: 'sub-1', userId: 'vol-user', status },
      })

      await expect(
        ensureExactVolumetricaSubscriptionInactive('vol-user'),
      ).resolves.toEqual({ changed: false, absent: false })
      expect(mocks.deactivateSubscription).not.toHaveBeenCalled()
    },
  )

  it.each([1, 2])('deactivates active/scheduled status %s', async (status) => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status },
    })

    await expect(
      ensureExactVolumetricaSubscriptionInactive('vol-user'),
    ).resolves.toEqual({ changed: true, absent: false })
    expect(mocks.deactivateSubscription).toHaveBeenCalledWith('sub-1')
  })

  it('rejects deactivation success without exact inactive result evidence', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'vol-user',
        status: 1,
      },
    })
    mocks.deactivateSubscription.mockResolvedValue({
      success: true,
      data: {
        subscriptionId: 'sub-1',
        userId: 'vol-user',
        status: 1,
      },
    })

    await expect(
      ensureExactVolumetricaSubscriptionInactive('vol-user'),
    ).rejects.toThrow(/unconfirmed identity\/status/)
  })

  it.each([
    { success: false, statusCode: 503, message: 'outage' },
    { success: true, data: null },
    {
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status: 5 },
    },
  ])('refuses ambiguous/unrecoverable evidence %#', async (response) => {
    mocks.getSubscription.mockResolvedValue(response)

    await expect(
      ensureExactVolumetricaSubscriptionInactive('vol-user'),
    ).rejects.toThrow(/strict Volumetrica/)
    expect(mocks.deactivateSubscription).not.toHaveBeenCalled()
  })

  it('propagates a vendor deactivation refusal', async () => {
    mocks.getSubscription.mockResolvedValue({
      success: true,
      data: { subscriptionId: 'sub-1', userId: 'vol-user', status: 1 },
    })
    mocks.deactivateSubscription.mockResolvedValue({
      success: false,
      message: 'refused',
    })

    await expect(
      ensureExactVolumetricaSubscriptionInactive('vol-user'),
    ).rejects.toThrow(/deactivation failed/)
  })
})
