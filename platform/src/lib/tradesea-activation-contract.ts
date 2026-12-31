import {
  getAccountByIdStrict,
  getActivationInvoiceByEvalAccountStrict,
  getActivationInvoiceByIdStrict,
  getActivationPaymentByOrderIdStrict,
  getInstasettleOrderByIdStrict,
  getUserByIdStrict,
  type Account,
  type ActivationInvoiceRow,
  type ActivationPaymentProofRow,
  type User,
} from '@/lib/db'
import { isActivationBilling } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { isExactTradeseaFundedAccount } from '@/lib/tradesea-grant-identity'

const TRADESEA_ACTIVATION_DISPATCH_STATUSES = new Set([
  'passed',
  'pending_activation',
  'awaiting_activation',
])

const TRADESEA_ACTIVATION_REPLAY_STATUSES = new Set([
  'passed',
  'pending_activation',
  'awaiting_activation',
  'upgraded',
])

const TRADESEA_ACCOUNT_SIZES = new Set([
  50_000,
  100_000,
  150_000,
])

export type TradeseaActivationAccountSize =
  | 50_000
  | 100_000
  | 150_000

export type TradeseaActivationContractPhase =
  | 'dispatch'
  | 'replay'
  | 'acknowledgement'

export interface TradeseaActivationEvidence {
  invoiceId: string
  orderId: string
  paymentId: string
}

export type TradeseaActivationEvidenceState =
  | {
      kind: 'absent'
    }
  | {
      kind: 'complete'
      evidence: TradeseaActivationEvidence
    }
  | {
      kind: 'partial'
    }

export function classifyTradeseaActivationEvidence(
  payload: unknown,
): TradeseaActivationEvidenceState {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { kind: 'absent' }
  }
  const candidate = payload as Record<string, unknown>
  const raw = [
    candidate.activationInvoiceId,
    candidate.activationOrderId,
    candidate.activationPaymentId,
  ]
  const allAbsent = raw.every(value => value == null)
  if (allAbsent) return { kind: 'absent' }

  const canonical = raw.map(value =>
    typeof value === 'string' ? value.trim() : '',
  )
  if (canonical.every(value => value.length > 0)) {
    return {
      kind: 'complete',
      evidence: {
        invoiceId: canonical[0],
        orderId: canonical[1],
        paymentId: canonical[2],
      },
    }
  }
  return { kind: 'partial' }
}

export interface TradeseaActivationContract {
  evalAccount: Account
  owner: User
  invoice: ActivationInvoiceRow
  payment: ActivationPaymentProofRow | null
  evalAccountId: string
  userId: string
  accountSize: TradeseaActivationAccountSize
  accountStyle: 'track' | 'street'
  billingStyle: 'activation'
  externalUserId: string
}

export interface LoadTradeseaActivationContractInput {
  evalAccountId: string
  expectedUserId: string
  expectedInvoiceId?: string | null
  expectedOrderId?: string | null
  expectedPaymentId?: string | null
  expectedFundedAccountId?: string | null
  expectedAmountCents?: number | null
  phase?: TradeseaActivationContractPhase
  requirePaymentEvidence: boolean
}

export class TradeseaActivationContractError extends Error {
  readonly code:
    | 'account_missing'
    | 'owner_mismatch'
    | 'provider_mismatch'
    | 'account_type_mismatch'
    | 'billing_mismatch'
    | 'status_mismatch'
    | 'size_mismatch'
    | 'style_mismatch'
    | 'owner_missing'
    | 'credentials_missing'
    | 'external_user_mismatch'
    | 'external_account_missing'
    | 'invoice_missing'
    | 'invoice_mismatch'
    | 'invoice_state_mismatch'
    | 'payment_missing'
    | 'payment_mismatch'

  constructor(
    code: TradeseaActivationContractError['code'],
    message: string,
  ) {
    super(message)
    this.name = 'TradeseaActivationContractError'
    this.code = code
  }
}

function canonicalRequiredId(value: string, label: string): string {
  const canonical = value.trim()
  if (!canonical) {
    throw new TradeseaActivationContractError(
      'invoice_mismatch',
      `${label} is required for a TradeSea activation contract`,
    )
  }
  return canonical
}

function canonicalAccountStyle(
  value: string | null | undefined,
): 'track' | 'street' {
  if (value == null || value.trim() === '') return 'track'
  const canonical = value.trim().toLowerCase()
  if (canonical === 'track' || canonical === 'street') return canonical
  throw new TradeseaActivationContractError(
    'style_mismatch',
    `TradeSea activation account style is invalid: ${value}`,
  )
}

function assertInvoiceShape(
  invoice: ActivationInvoiceRow,
  input: {
    evalAccountId: string
    userId: string
    expectedInvoiceId?: string | null
    expectedOrderId?: string | null
    expectedAmountCents?: number | null
    requirePaymentEvidence: boolean
    phase: TradeseaActivationContractPhase
  },
): void {
  if (
    invoice.evalAccountId !== input.evalAccountId
    || invoice.userId !== input.userId
    || (
      input.expectedInvoiceId
      && invoice.id !== input.expectedInvoiceId.trim()
    )
  ) {
    throw new TradeseaActivationContractError(
      'invoice_mismatch',
      `activation invoice ${invoice.id} does not belong to eval ${input.evalAccountId}`,
    )
  }
  if (input.phase === 'dispatch' && invoice.fundedAccountId) {
    throw new TradeseaActivationContractError(
      'invoice_mismatch',
      `activation invoice ${invoice.id} is already bound to funded account ${invoice.fundedAccountId}`,
    )
  }

  if (
    !Number.isInteger(invoice.amount)
    || invoice.amount <= 0
    || (
      input.expectedAmountCents != null
      && invoice.amount !== input.expectedAmountCents
    )
  ) {
    throw new TradeseaActivationContractError(
      'invoice_mismatch',
      `activation invoice ${invoice.id} has an unexpected amount`,
    )
  }

  const invoiceStatus = invoice.status.trim().toLowerCase()
  if (invoiceStatus !== 'pending' && invoiceStatus !== 'paid') {
    throw new TradeseaActivationContractError(
      'invoice_state_mismatch',
      `activation invoice ${invoice.id} is ${invoice.status}`,
    )
  }

  const invoiceOrderId = invoice.stripePaymentIntentId?.trim() || null
  const expectedOrderId = input.expectedOrderId?.trim() || null
  if (
    invoiceOrderId
    && expectedOrderId
    && invoiceOrderId !== expectedOrderId
  ) {
    throw new TradeseaActivationContractError(
      'invoice_mismatch',
      `activation invoice ${invoice.id} belongs to another order`,
    )
  }

  if (
    input.requirePaymentEvidence
    && (
      invoiceStatus !== 'paid'
      || !invoiceOrderId
      || !invoice.paidAt
    )
  ) {
    throw new TradeseaActivationContractError(
      'invoice_state_mismatch',
      `activation invoice ${invoice.id} has no durable paid evidence`,
    )
  }
}

function assertPaymentShape(
  payment: ActivationPaymentProofRow | null,
  invoice: ActivationInvoiceRow,
  userId: string,
  expectedPaymentId?: string | null,
  phase: TradeseaActivationContractPhase = 'dispatch',
): asserts payment is ActivationPaymentProofRow {
  const orderId = invoice.stripePaymentIntentId?.trim() || ''
  if (!payment) {
    throw new TradeseaActivationContractError(
      'payment_missing',
      `activation invoice ${invoice.id} has no successful payment proof`,
    )
  }
  if (
    (
      expectedPaymentId
      && payment.id !== expectedPaymentId.trim()
    )
    ||
    payment.orderId !== orderId
    || payment.whopPaymentId !== orderId
    || payment.userId !== userId
    || payment.amount !== invoice.amount
    || payment.currency.trim().toLowerCase() !== 'usd'
    || payment.status.trim().toLowerCase() !== 'succeeded'
    || payment.paymentType.trim().toLowerCase() !== 'activation_fee'
    || payment.provider.trim().toLowerCase() !== 'tradesea'
    || (phase === 'dispatch' && payment.accountId !== null)
  ) {
    throw new TradeseaActivationContractError(
      'payment_mismatch',
      `activation payment ${payment.id} does not exactly match invoice ${invoice.id}`,
    )
  }
}

export async function loadTradeseaActivationContract(
  input: LoadTradeseaActivationContractInput,
): Promise<TradeseaActivationContract> {
  const evalAccountId = canonicalRequiredId(
    input.evalAccountId,
    'evalAccountId',
  )
  const expectedUserId = canonicalRequiredId(
    input.expectedUserId,
    'expectedUserId',
  )
  const phase = input.phase ?? 'dispatch'

  const evalAccount = await getAccountByIdStrict(evalAccountId)
  if (!evalAccount) {
    throw new TradeseaActivationContractError(
      'account_missing',
      `TradeSea activation eval ${evalAccountId} was not found`,
    )
  }
  if (evalAccount.id !== evalAccountId || evalAccount.userId !== expectedUserId) {
    throw new TradeseaActivationContractError(
      'owner_mismatch',
      `TradeSea activation eval ${evalAccountId} owner does not match`,
    )
  }

  const provider = resolveStoredAccountProvider(evalAccount)
  if (
    provider.kind !== 'resolved'
    || provider.provider !== 'tradesea'
  ) {
    throw new TradeseaActivationContractError(
      'provider_mismatch',
      `activation eval ${evalAccountId} is not unambiguously TradeSea`,
    )
  }
  if (evalAccount.accountType !== 'evaluation') {
    throw new TradeseaActivationContractError(
      'account_type_mismatch',
      `activation lineage ${evalAccountId} is not an evaluation account`,
    )
  }
  if (!isActivationBilling(evalAccount.billingStyle)) {
    throw new TradeseaActivationContractError(
      'billing_mismatch',
      `TradeSea eval ${evalAccountId} is not activation billed`,
    )
  }

  const evalStatus = evalAccount.status.trim().toLowerCase()
  const allowedStatuses =
    phase === 'dispatch'
      ? TRADESEA_ACTIVATION_DISPATCH_STATUSES
      : TRADESEA_ACTIVATION_REPLAY_STATUSES
  if (!allowedStatuses.has(evalStatus)) {
    throw new TradeseaActivationContractError(
      'status_mismatch',
      `TradeSea activation eval ${evalAccountId} is ${evalAccount.status}`,
    )
  }

  const accountSize = Number(evalAccount.accountSize)
  if (!TRADESEA_ACCOUNT_SIZES.has(accountSize)) {
    throw new TradeseaActivationContractError(
      'size_mismatch',
      `TradeSea activation eval ${evalAccountId} has unsupported size`,
    )
  }
  const accountStyle = canonicalAccountStyle(evalAccount.accountStyle)
  if (accountStyle !== 'track') {
    throw new TradeseaActivationContractError(
      'style_mismatch',
      `TradeSea activation eval ${evalAccountId} is not the Gas/Track product`,
    )
  }

  const owner = await getUserByIdStrict(expectedUserId)
  if (!owner) {
    throw new TradeseaActivationContractError(
      'owner_missing',
      `TradeSea activation owner ${expectedUserId} was not found`,
    )
  }
  const ownerExternalUserId = owner.rithmicUserId?.trim() || ''
  if (!ownerExternalUserId || !owner.rithmicPassword?.trim()) {
    throw new TradeseaActivationContractError(
      'credentials_missing',
      `TradeSea activation owner ${expectedUserId} has incomplete Rithmic credentials`,
    )
  }
  if (
    !evalAccount.externalUserId?.trim()
    || evalAccount.externalUserId.trim() !== ownerExternalUserId
  ) {
    throw new TradeseaActivationContractError(
      'external_user_mismatch',
      `TradeSea activation eval ${evalAccountId} has a different Rithmic owner`,
    )
  }
  if (
    !evalAccount.externalAccountId?.trim()
    || evalAccount.provisioningStatus !== 'completed'
  ) {
    throw new TradeseaActivationContractError(
      'external_account_missing',
      `TradeSea activation eval ${evalAccountId} is not durably provisioned`,
    )
  }

  const expectedInvoiceId = input.expectedInvoiceId?.trim() || null
  const invoice = expectedInvoiceId
    ? await getActivationInvoiceByIdStrict(expectedInvoiceId)
    : await getActivationInvoiceByEvalAccountStrict(evalAccountId)
  if (!invoice) {
    throw new TradeseaActivationContractError(
      'invoice_missing',
      `TradeSea activation eval ${evalAccountId} has no invoice`,
    )
  }
  assertInvoiceShape(invoice, {
    evalAccountId,
    userId: expectedUserId,
    expectedInvoiceId,
    expectedOrderId: input.expectedOrderId,
    expectedAmountCents: input.expectedAmountCents,
    requirePaymentEvidence: input.requirePaymentEvidence,
    phase,
  })

  const invoiceOrderId =
    invoice.stripePaymentIntentId?.trim()
    || input.expectedOrderId?.trim()
    || ''
  if (invoiceOrderId) {
    const order = await getInstasettleOrderByIdStrict(invoiceOrderId)
    const expectedProductId =
      `activation_fee:${evalAccountId}:${invoice.id}`
    if (
      !order
      || order.id !== invoiceOrderId
      || order.userId !== expectedUserId
      || order.productId !== expectedProductId
      || order.provider !== 'tradesea'
      || !isActivationBilling(order.billingStyle)
      || Math.round(order.amountUsd * 100) !== invoice.amount
      || order.paymentMethod !== 'card'
      || !order.authnetTransId?.trim()
      || Number(order.refundedAmount ?? 0) !== 0
      || order.refundedAt != null
      || !['pending', 'completed'].includes(
        order.status.trim().toLowerCase(),
      )
      || !order.email.trim()
    ) {
      throw new TradeseaActivationContractError(
        'payment_mismatch',
        `activation order ${invoiceOrderId} does not prove the captured TradeSea invoice ${invoice.id}`,
      )
    }
  } else if (input.requirePaymentEvidence) {
    throw new TradeseaActivationContractError(
      'payment_missing',
      `activation invoice ${invoice.id} has no exact captured order`,
    )
  }

  let payment: ActivationPaymentProofRow | null = null
  if (input.requirePaymentEvidence) {
    payment = await getActivationPaymentByOrderIdStrict(
      invoice.stripePaymentIntentId!.trim(),
    )
    assertPaymentShape(
      payment,
      invoice,
      expectedUserId,
      input.expectedPaymentId,
      phase,
    )

    const invoiceFundedAccountId =
      invoice.fundedAccountId?.trim() || null
    const paymentFundedAccountId =
      payment.accountId?.trim() || null
    if (
      (invoiceFundedAccountId == null)
      !== (paymentFundedAccountId == null)
      || (
        invoiceFundedAccountId
        && invoiceFundedAccountId !== paymentFundedAccountId
      )
    ) {
      throw new TradeseaActivationContractError(
        'payment_mismatch',
        `activation invoice ${invoice.id} and payment ${payment.id} have conflicting funded bindings`,
      )
    }
    const expectedFundedAccountId =
      input.expectedFundedAccountId?.trim() || null
    if (
      expectedFundedAccountId
      && (
        invoiceFundedAccountId !== expectedFundedAccountId
        || paymentFundedAccountId !== expectedFundedAccountId
      )
    ) {
      throw new TradeseaActivationContractError(
        'payment_mismatch',
        `activation evidence is not bound to funded account ${expectedFundedAccountId}`,
      )
    }
    if (invoiceFundedAccountId) {
      const boundFunded = await getAccountByIdStrict(
        invoiceFundedAccountId,
      )
      if (
        !boundFunded
        || !isExactTradeseaFundedAccount(boundFunded, {
          userId: expectedUserId,
          evalAccountId,
          accountSize:
            accountSize as TradeseaActivationAccountSize,
          billingStyle: 'activation',
          accountStyle,
          externalUserId: ownerExternalUserId,
        })
        || boundFunded.stripePaymentId !== invoiceOrderId
      ) {
        throw new TradeseaActivationContractError(
          'payment_mismatch',
          `activation funded binding ${invoiceFundedAccountId} does not match eval ${evalAccountId}`,
        )
      }
    }
  }

  return {
    evalAccount,
    owner,
    invoice,
    payment,
    evalAccountId,
    userId: expectedUserId,
    accountSize: accountSize as TradeseaActivationAccountSize,
    accountStyle,
    billingStyle: 'activation',
    externalUserId: ownerExternalUserId,
  }
}

export function assertTradeseaActivationGrantInput(
  contract: TradeseaActivationContract,
  input: {
    user: User
    accountSize: number
    accountType: string
    billingStyle: string
    accountStyle?: string | null
    evalAccountId?: string | null
  },
): void {
  if (
    input.user.id !== contract.userId
    || input.user.rithmicUserId?.trim() !== contract.externalUserId
    || input.user.rithmicPassword?.trim()
      !== contract.owner.rithmicPassword?.trim()
    || Number(input.accountSize) !== contract.accountSize
    || input.accountType !== 'funded'
    || input.billingStyle !== 'activation'
    || canonicalAccountStyle(input.accountStyle) !== contract.accountStyle
    || input.evalAccountId?.trim() !== contract.evalAccountId
  ) {
    throw new TradeseaActivationContractError(
      'payment_mismatch',
      `TradeSea activation grant input does not match eval ${contract.evalAccountId}`,
    )
  }
}
