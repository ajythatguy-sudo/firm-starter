import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  assertVendorCapability: vi.fn(),
  encryptPassword: vi.fn(),
  withSftpSession: vi.fn(),
  putAndRename: vi.fn(),
  dispatchFile: vi.fn(),
  hasInFlightGrantForUser: vi.fn(),
  nextAccountSequence: vi.fn(),
  admitGrantBatch: vi.fn(),
  createOutgoingFile: vi.fn(),
  markBatchSubmitted: vi.fn(),
  markBatchFailed: vi.fn(),
  markBatchUnknown: vi.fn(),
  markOutgoingAck: vi.fn(),
  markGrantNotDispatched: vi.fn(),
  updateUser: vi.fn(),
  loadActivationContract: vi.fn(),
  assertActivationInput: vi.fn(),
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: mocks.assertVendorCapability,
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  encryptRithmicPasswordRequired: mocks.encryptPassword,
}))

vi.mock('@/lib/rithmic/sftp', () => ({
  RithmicSftpDispatchError: class RithmicSftpDispatchError extends Error {
    outcome = 'unknown_outcome' as const
  },
  isRithmicConfigured: vi.fn(() => true),
  makeBatchFilename: vi.fn((tag: string) => `PFM.fixture.${tag}.csv`),
  SFTP_FOLDERS: {
    COPERATIONS: 'RithmicTest/coperations',
  },
  withSftpSession: mocks.withSftpSession,
  putAndRename: mocks.putAndRename,
  dispatchRithmicFile: mocks.dispatchFile,
}))

vi.mock('@/lib/db', () => ({
  hasInFlightGrantForUser: mocks.hasInFlightGrantForUser,
  nextRithmicAccountSequence: mocks.nextAccountSequence,
  createRithmicGrantBatchUnderCaseAuthority: mocks.admitGrantBatch,
  createRithmicOutgoingFile: mocks.createOutgoingFile,
  markRithmicBatchSubmitted: mocks.markBatchSubmitted,
  markRithmicBatchFailed: mocks.markBatchFailed,
  markRithmicBatchUnknownOutcome: mocks.markBatchUnknown,
  markRithmicOutgoingAck: mocks.markOutgoingAck,
  markRithmicGrantNotDispatchedStrict:
    mocks.markGrantNotDispatched,
  updateUser: mocks.updateUser,
  findUserIdByRithmicUserId: vi.fn(),
}))
vi.mock('@/lib/tradesea-activation-contract', () => ({
  loadTradeseaActivationContract:
    mocks.loadActivationContract,
  assertTradeseaActivationGrantInput:
    mocks.assertActivationInput,
}))

import { grantTradeseaAccount } from '@/lib/rithmic/grant'

const originalIbId = process.env.RITHMIC_IB_ID
const plaintextPassword = 'KnownSecret12'
const encryptedPassword = 'enc:v1:fixture-ciphertext'
const user = {
  id: 'user-1',
  email: 'trader@example.test',
  name: 'Trade',
  surname: 'Sea',
  country: 'US',
  state: 'California',
  city: 'Los Angeles',
  postalCode: '90001',
  address: '100 Test Street',
  rithmicUserId: 'PFMTradeSea',
  rithmicPassword: plaintextPassword,
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RITHMIC_IB_ID = 'fixture-ib'
  mocks.hasInFlightGrantForUser.mockResolvedValue(false)
  mocks.nextAccountSequence.mockResolvedValue(42)
  mocks.encryptPassword.mockReturnValue(encryptedPassword)
  mocks.admitGrantBatch.mockResolvedValue({
    disposition: 'created',
    batch: { id: 'batch-fixture' },
  })
  mocks.createOutgoingFile.mockResolvedValue(undefined)
  mocks.markBatchSubmitted.mockResolvedValue(true)
  mocks.markBatchFailed.mockResolvedValue(undefined)
  mocks.markBatchUnknown.mockResolvedValue(true)
  mocks.markOutgoingAck.mockResolvedValue(undefined)
  mocks.markGrantNotDispatched.mockResolvedValue(undefined)
  mocks.updateUser.mockResolvedValue(user)
  mocks.withSftpSession.mockImplementation(
    async (_capability: string, fn: (client: object) => Promise<unknown>) =>
      fn({ admitted: true }),
  )
  mocks.putAndRename.mockResolvedValue({
    inFlightPath: 'RithmicTest/in_flight/fixture.csv',
    finalPath: 'RithmicTest/coperations/fixture.csv',
  })
  mocks.dispatchFile.mockResolvedValue({
    inFlightPath: 'RithmicTest/in_flight/fixture.csv',
    finalPath: 'RithmicTest/coperations/fixture.csv',
  })
  mocks.loadActivationContract.mockResolvedValue({
    evalAccountId: 'eval-1',
    userId: user.id,
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'activation',
    externalUserId: user.rithmicUserId,
    owner: user,
    invoice: { id: 'invoice-1', amount: 12_900 },
    payment: { id: 'payment-1' },
  })
})

afterAll(() => {
  if (originalIbId === undefined) delete process.env.RITHMIC_IB_ID
  else process.env.RITHMIC_IB_ID = originalIbId
})

describe('TradeSea grant capability and credential binding', () => {
  it('persists encrypted recovery credentials and carries one exact capability to SFTP', async () => {
    const result = await grantTradeseaAccount({
      releaseCapability: 'admin_expansive_write',
      user: user as any,
      accountSize: 50_000,
      accountType: 'evaluation',
      billingStyle: 'standard',
      accountStyle: 'track',
    })

    expect(result.externalAccountId).toBe('red00000042')
    expect(mocks.assertVendorCapability).toHaveBeenCalledWith(
      'admin_expansive_write',
    )
    expect(mocks.assertVendorCapability.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.hasInFlightGrantForUser.mock.invocationCallOrder[0])

    const batchIntent = mocks.admitGrantBatch.mock.calls[0][0]
    expect(batchIntent.payloadJson).toMatchObject({
      releaseCapability: 'admin_expansive_write',
      encryptedPassword,
      externalAccountId: 'red00000042',
    })
    expect(JSON.stringify(batchIntent)).not.toContain(plaintextPassword)

    expect(mocks.dispatchFile).toHaveBeenCalledWith(
      'admin_expansive_write',
      expect.any(String),
      expect.any(String),
    )
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })

  it('does not create an intent or touch SFTP when credential encryption is unavailable', async () => {
    mocks.encryptPassword.mockImplementation(() => {
      throw new Error('missing key')
    })

    await expect(grantTradeseaAccount({
      releaseCapability: 'funded_auto_grant',
      user: user as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'standard',
      accountStyle: 'track',
      evalAccountId: 'eval-1',
    })).rejects.toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'precondition',
    })

    expect(mocks.admitGrantBatch).not.toHaveBeenCalled()
    expect(mocks.createOutgoingFile).not.toHaveBeenCalled()
    expect(mocks.withSftpSession).not.toHaveBeenCalled()
    expect(mocks.putAndRename).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
  })

  it('rejects an automatic funded conversion without its originating eval', async () => {
    await expect(grantTradeseaAccount({
      releaseCapability: 'funded_auto_grant',
      user: user as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'standard',
      accountStyle: 'track',
    })).rejects.toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'precondition',
      message: expect.stringContaining('originating TradeSea eval'),
    })

    expect(mocks.hasInFlightGrantForUser).not.toHaveBeenCalled()
    expect(mocks.admitGrantBatch).not.toHaveBeenCalled()
    expect(mocks.withSftpSession).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
  })

  it('requires automatic funded conversions to reuse complete existing credentials', async () => {
    await expect(grantTradeseaAccount({
      releaseCapability: 'activation_purchase',
      user: {
        ...user,
        rithmicUserId: undefined,
        rithmicPassword: undefined,
      } as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'activation',
      accountStyle: 'track',
      evalAccountId: 'eval-1',
    })).rejects.toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'precondition',
      message: expect.stringContaining('complete Rithmic credentials'),
    })

    expect(mocks.hasInFlightGrantForUser).not.toHaveBeenCalled()
    expect(mocks.admitGrantBatch).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
  })

  it('does not require add_user-only address fields when reusing a funded trader', async () => {
    const existingTrader = {
      ...user,
      city: undefined,
      postalCode: undefined,
      address: undefined,
      phone: undefined,
    }

    await expect(grantTradeseaAccount({
      releaseCapability: 'funded_auto_grant',
      user: existingTrader as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'standard',
      accountStyle: 'track',
      evalAccountId: 'eval-1',
    })).resolves.toMatchObject({
      externalUserId: user.rithmicUserId,
      externalAccountId: 'red00000042',
    })

    expect(mocks.dispatchFile).toHaveBeenCalledOnce()
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })

  it('rechecks exact activation evidence after outbox admission and before SFTP', async () => {
    mocks.loadActivationContract
      .mockResolvedValueOnce({
        evalAccountId: 'eval-1',
        userId: user.id,
        accountSize: 50_000,
        accountStyle: 'track',
        billingStyle: 'activation',
        externalUserId: user.rithmicUserId,
        owner: user,
        invoice: { id: 'invoice-1', amount: 12_900 },
        payment: { id: 'payment-1' },
      })
      .mockRejectedValueOnce(new Error('payment was refunded'))

    await expect(grantTradeseaAccount({
      releaseCapability: 'activation_purchase',
      user: user as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'activation',
      accountStyle: 'track',
      evalAccountId: 'eval-1',
      activationEvidence: {
        invoiceId: 'invoice-1',
        orderId: 'order-1',
        paymentId: 'payment-1',
      },
    })).rejects.toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'precondition',
      dispatchOutcome: 'not_dispatched',
    })

    expect(mocks.admitGrantBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        payloadJson: expect.objectContaining({
          activationInvoiceId: 'invoice-1',
          activationOrderId: 'order-1',
          activationPaymentId: 'payment-1',
        }),
      }),
    )
    expect(mocks.createOutgoingFile).toHaveBeenCalledOnce()
    expect(mocks.markGrantNotDispatched).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: expect.any(String),
        error: expect.stringContaining('payment was refunded'),
      }),
    )
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
  })

  it('propagates conflict evidence without exposing its payload to generic error serialization', async () => {
    const conflictingBatch = {
      id: 'batch-existing',
      userId: user.id,
      status: 'completed',
      payloadJson: {
        encryptedPassword: encryptedPassword,
        email: user.email,
      },
    }
    mocks.admitGrantBatch.mockResolvedValue({
      disposition: 'concurrent',
      batch: conflictingBatch,
    })

    const error = await grantTradeseaAccount({
      releaseCapability: 'funded_auto_grant',
      user: user as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'standard',
      accountStyle: 'track',
      evalAccountId: 'eval-1',
    }).then(
      () => null,
      caught => caught,
    )

    expect(error).toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'concurrent',
      conflictingBatch,
    })
    expect(Object.keys(error)).not.toContain('conflictingBatch')
    expect(JSON.stringify(error)).not.toContain(encryptedPassword)
    expect(mocks.createOutgoingFile).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
  })

  it('fails closed before the outbox or SFTP when atomic case authority blocks admission', async () => {
    mocks.admitGrantBatch.mockResolvedValue({
      disposition: 'authority_blocked',
      batch: null,
    })

    await expect(grantTradeseaAccount({
      releaseCapability: 'admin_expansive_write',
      user: user as any,
      accountSize: 50_000,
      accountType: 'evaluation',
      billingStyle: 'standard',
      accountStyle: 'track',
    })).rejects.toMatchObject({
      name: 'TradeseaGrantError',
      stage: 'authority',
    })

    expect(mocks.createOutgoingFile).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
    expect(mocks.markBatchSubmitted).not.toHaveBeenCalled()
  })
})
