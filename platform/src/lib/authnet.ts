import { recordChargeAttempt } from './charge-attempts'
import {
  isValidAuthnetSignatureKey,
  verifyAuthnetWebhookSignature,
} from './authnet-webhook-signature'
import { assertSalesEnabled } from './sales-shutdown'

function extractCardSignals(tx: any): { cardLast4: string; cardBrand: string; avsResult: string; cvvResult: string } {
  return {
    cardLast4: String(tx?.accountNumber ?? '').replace(/\D/g, '').slice(-4),
    cardBrand: tx?.accountType ?? '',
    avsResult: tx?.avsResultCode ?? '',
    cvvResult: tx?.cvvResultCode ?? '',
  }
}

const SANDBOX_API_URL = 'https://apitest.authorize.net/xml/v1/request.api'
const PRODUCTION_API_URL = 'https://api.authorize.net/xml/v1/request.api'

function isSandbox(): boolean {
  return process.env.AUTHNET_SANDBOX !== 'false'
}

function getMerchantAuth() {
  const name = process.env.AUTHNET_API_LOGIN_ID
  const transactionKey = process.env.AUTHNET_TRANSACTION_KEY
  if (!name || !transactionKey) {
    throw new Error('AUTHNET_API_LOGIN_ID and AUTHNET_TRANSACTION_KEY are required')
  }
  return { name, transactionKey }
}

function getApiUrl(): string {
  return isSandbox() ? SANDBOX_API_URL : PRODUCTION_API_URL
}

async function apiCall(body: Record<string, any>): Promise<any> {
  const url = getApiUrl()

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (netErr: any) {

    throw new Error(`Authorize.net network error: ${netErr?.message || 'unknown'}`)
  }

  const text = await res.text()
  const cleaned = text.replace(/^\uFEFF/, '')

  let data: any
  try {
    data = JSON.parse(cleaned)
  } catch {
    console.error('[AuthNet] Non-JSON response (status', res.status, '):', cleaned.slice(0, 200))
    throw new Error(`Authorize.net returned non-JSON response (status ${res.status}). The payment processor may be temporarily unavailable.`)
  }

  if (data.messages?.resultCode === 'Error') {
    const msg = data.messages?.message?.[0]?.text || 'Unknown Authorize.net error'
    const code = data.messages?.message?.[0]?.code || 'E00000'
    console.error('[AuthNet] API error:', code, msg)
    throw new Error(`Authorize.net: ${msg} (${code})`)
  }

  return data
}

interface ChargeParams {

  orderId: string
  amount: number
  description: string
  customerEmail: string
  dataDescriptor: string
  dataValue: string

  billTo?: {
    firstName?: string
    lastName?: string
    zip?: string
    country?: string
    state?: string
    city?: string
    address?: string
  }

  context?: { source?: string; userId?: string | null; cardholderName?: string | null }

  customerIP?: string | null
}

export async function chargeWithNonce(params: ChargeParams): Promise<{
  transId: string
  responseCode: string
  authCode: string
  cardLast4: string
  cardBrand: string
  avsResult: string
  cvvResult: string
}> {

  assertSalesEnabled()

  const { orderId, amount, description, customerEmail, dataDescriptor, dataValue, billTo, customerIP } = params

  let billToBlock: Record<string, string> | undefined
  if (billTo) {
    const b: Record<string, string> = {}
    if (billTo.firstName) b.firstName = billTo.firstName
    if (billTo.lastName) b.lastName = billTo.lastName
    if (billTo.address) b.address = billTo.address
    if (billTo.city) b.city = billTo.city
    if (billTo.state) b.state = billTo.state
    if (billTo.zip) b.zip = billTo.zip
    if (billTo.country) b.country = billTo.country
    if (Object.keys(b).length > 0) billToBlock = b
  }

  let data: any
  try {
    data = await apiCall({
      createTransactionRequest: {
        merchantAuthentication: getMerchantAuth(),
        refId: orderId.slice(0, 20),
        transactionRequest: {
          transactionType: 'authCaptureTransaction',
          amount: amount.toFixed(2),
          payment: {
            opaqueData: {
              dataDescriptor,
              dataValue,
            },
          },
          order: {
            invoiceNumber: orderId.slice(0, 20),
            description: description.slice(0, 255),
          },
          customer: {
            email: customerEmail,
          },
          ...(billToBlock ? { billTo: billToBlock } : {}),

          ...(customerIP ? { customerIP } : {}),
        },
      },
    })
    if (!data?.transactionResponse) {
      throw new Error('No transaction response from Authorize.net')
    }
  } catch (err: any) {

    const rc = String(err?.message || '').match(/\((E\d+)\)\s*$/)?.[1] ?? null
    await recordChargeAttempt({
      source: params.context?.source, userId: params.context?.userId,
      email: customerEmail, amountCents: Math.round(amount * 100),
      authnetRefId: orderId.slice(0, 20), authnetTransId: null,
      outcome: 'error', responseCode: rc,
      declineReason: String(err?.message || 'Authnet envelope error'),
      cardholderName: params.context?.cardholderName,
    })
    throw err
  }

  const tx = data.transactionResponse

  if (tx.responseCode !== '1' && tx.responseCode !== 1) {
    const errMsg = tx.errors?.[0]?.errorText || tx.messages?.[0]?.description || 'Transaction declined'
    console.error('[AuthNet] Transaction declined:', tx.responseCode, errMsg)

    const declineErr: any = new Error(errMsg)
    declineErr.declineInfo = {
      responseCode: String(tx.responseCode ?? ''),
      reason: errMsg,
      avsResultCode: tx.avsResultCode ?? null,
      cvvResultCode: tx.cvvResultCode ?? null,
    }

    const dsig = extractCardSignals(tx)
    const rc = String(tx.responseCode ?? '')
    await recordChargeAttempt({
      source: params.context?.source, userId: params.context?.userId,
      email: customerEmail, amountCents: Math.round(amount * 100),
      authnetRefId: orderId.slice(0, 20), authnetTransId: tx.transId ?? null,
      outcome: rc === '4' ? 'held' : rc === '3' ? 'error' : 'declined',
      responseCode: rc, declineReason: errMsg,
      avsResult: dsig.avsResult, cvvResult: dsig.cvvResult,
      cardLast4: dsig.cardLast4, cardBrand: dsig.cardBrand,
      cardholderName: params.context?.cardholderName,
    })
    throw declineErr
  }

  console.log("[AuthNet] Transaction approved [lib/authnet.ts:199]")

  const sig = extractCardSignals(tx)
  await recordChargeAttempt({
    source: params.context?.source, userId: params.context?.userId,
    email: customerEmail, amountCents: Math.round(amount * 100),
    authnetRefId: orderId.slice(0, 20), authnetTransId: tx.transId ?? null,
    outcome: 'approved', responseCode: String(tx.responseCode),
    avsResult: sig.avsResult, cvvResult: sig.cvvResult,
    cardLast4: sig.cardLast4, cardBrand: sig.cardBrand,
    cardholderName: params.context?.cardholderName,
  })

  return {
    transId: tx.transId,
    responseCode: String(tx.responseCode),
    authCode: tx.authCode || '',
    cardLast4: sig.cardLast4,
    cardBrand: sig.cardBrand,
    avsResult: sig.avsResult,
    cvvResult: sig.cvvResult,
  }
}

export async function getTransactionDetails(transId: string): Promise<{
  transId: string
  refTransId?: string
  invoiceNumber?: string
  transactionType?: string
  amount: number
  status: string
  responseCode: number

  cardLast4?: string
}> {
  const data = await apiCall({
    getTransactionDetailsRequest: {
      merchantAuthentication: getMerchantAuth(),
      transId,
    },
  })

  const tx = data.transaction

  const maskedPan: string = tx?.payment?.creditCard?.cardNumber || ''
  const last4 = maskedPan.replace(/\D/g, '').slice(-4)
  return {
    transId: tx.transId,
    refTransId: tx.refTransId,
    invoiceNumber: tx.order?.invoiceNumber,
    transactionType: tx.transactionType,
    amount: parseFloat(tx.authAmount || tx.settleAmount || '0'),
    status: tx.transactionStatus,
    responseCode: parseInt(tx.responseCode || '0', 10),
    cardLast4: last4 || undefined,
  }
}

interface RefundParams {

  parentTransId: string

  amount: number

  refId?: string

  description?: string
}

export async function refundTransaction(params: RefundParams): Promise<{
  transId: string
  responseCode: string
}> {
  if (!/^[1-9][0-9]{0,19}$/.test(params.parentTransId)) {
    throw new Error(
      'Authorize.net refund parent transaction ID is invalid',
    )
  }
  const refundAmount = Number.isFinite(params.amount)
    ? params.amount.toFixed(2)
    : ''
  if (
    !Number.isFinite(params.amount)
    || params.amount <= 0
    || !/^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(refundAmount)
    || Number(refundAmount) !== params.amount
  ) {
    throw new Error(
      'Authorize.net refund amount must be a positive exact-cent USD value',
    )
  }
  if (
    params.refId !== undefined
    && (
      params.refId.length === 0
      || params.refId.length > 20
      || params.refId.trim() !== params.refId
    )
  ) {
    throw new Error(
      'Authorize.net refund refId must be between 1 and 20 characters',
    )
  }
  const refundRefId = params.refId
  const refundDescription = params.description?.slice(0, 255)

  const details = await getTransactionDetails(params.parentTransId)
  if (!details.cardLast4) {
    throw new Error(
      `Cannot refund transId ${params.parentTransId}: original card last 4 unavailable from getTransactionDetails (non-card transaction or masked-PAN missing).`,
    )
  }

  const data = await apiCall({
    createTransactionRequest: {
      merchantAuthentication: getMerchantAuth(),
      refId: refundRefId,
      transactionRequest: {
        transactionType: 'refundTransaction',
        amount: refundAmount,
        currencyCode: 'USD',
        payment: {
          creditCard: {
            cardNumber: details.cardLast4,

            expirationDate: 'XXXX',
          },
        },
        refTransId: params.parentTransId,
        ...(refundRefId || refundDescription
          ? {
              order: {
                ...(refundRefId
                  ? { invoiceNumber: refundRefId }
                  : {}),
                ...(refundDescription
                  ? { description: refundDescription }
                  : {}),
              },
            }
          : {}),
      },
    },
  })

  const tx = data.transactionResponse
  if (!tx) {
    throw new Error('No transaction response from Authorize.net refund call')
  }

  if (tx.responseCode !== '1' && tx.responseCode !== 1) {
    const errMsg = tx.errors?.[0]?.errorText || tx.messages?.[0]?.description || 'Refund declined'
    const errCode = tx.errors?.[0]?.errorCode || tx.messages?.[0]?.code || tx.responseCode
    throw new Error(`Authnet refund declined (code ${errCode}): ${errMsg}`)
  }

  console.log('[AuthNet] Refund approved:', tx.transId, 'parent:', params.parentTransId, 'amount:', params.amount)
  return {
    transId: tx.transId,
    responseCode: String(tx.responseCode),
  }
}

interface CreateCustomerProfileParams {
  merchantCustomerId: string
  email: string
  dataDescriptor: string
  dataValue: string
  description?: string
}

export async function createCustomerProfileWithCard(params: CreateCustomerProfileParams): Promise<{
  customerProfileId: string
  paymentProfileId: string
}> {
  const { merchantCustomerId, email, dataDescriptor, dataValue, description } = params

  let response: any
  try {
    response = await apiCall({
      createCustomerProfileRequest: {
        merchantAuthentication: getMerchantAuth(),
        profile: {
          merchantCustomerId: merchantCustomerId.slice(0, 20),
          description: (description || 'Pilot L2 subscription').slice(0, 255),
          email,
          paymentProfiles: {
            customerType: 'individual',
            payment: { opaqueData: { dataDescriptor, dataValue } },
          },
        },
      },
    })
  } catch (err: any) {

    const msg = String(err?.message || '')
    if (!msg.includes('E00039')) throw err

    const existing = await apiCall({
      getCustomerProfileRequest: {
        merchantAuthentication: getMerchantAuth(),
        merchantCustomerId: merchantCustomerId.slice(0, 20),
      },
    })
    const existingCustomerProfileId = existing?.profile?.customerProfileId
    if (!existingCustomerProfileId) {
      throw new Error('Authorize.net: duplicate customer but profileId lookup failed')
    }
    const addResp = await apiCall({
      createCustomerPaymentProfileRequest: {
        merchantAuthentication: getMerchantAuth(),
        customerProfileId: existingCustomerProfileId,
        paymentProfile: {
          customerType: 'individual',
          payment: { opaqueData: { dataDescriptor, dataValue } },
        },
      },
    })
    return {
      customerProfileId: String(existingCustomerProfileId),
      paymentProfileId: String(addResp.customerPaymentProfileId),
    }
  }

  const customerProfileId = String(response.customerProfileId)
  const paymentProfileId = String(response.customerPaymentProfileIdList?.[0])
  if (!customerProfileId || !paymentProfileId || paymentProfileId === 'undefined') {
    throw new Error('Authorize.net: missing profile IDs in create response')
  }
  return { customerProfileId, paymentProfileId }
}

export async function chargeCustomerProfile(params: {
  customerProfileId: string
  paymentProfileId: string
  amount: number
  refId: string
  description: string
  email: string

  customerIP?: string | null
  context?: { source?: string; userId?: string | null; cardholderName?: string | null }
}): Promise<{ transId: string; responseCode: string; authCode: string; cardLast4: string; cardBrand: string; avsResult: string; cvvResult: string }> {

  assertSalesEnabled()

  const { customerProfileId, paymentProfileId, amount, refId, description, email, customerIP } = params

  let data: any
  try {
    data = await apiCall({
      createTransactionRequest: {
        merchantAuthentication: getMerchantAuth(),
        refId: refId.slice(0, 20),
        transactionRequest: {
          transactionType: 'authCaptureTransaction',
          amount: amount.toFixed(2),
          profile: {
            customerProfileId,
            paymentProfile: { paymentProfileId },
          },
          order: {
            invoiceNumber: refId.slice(0, 20),
            description: description.slice(0, 255),
          },
          customer: { email },

          ...(customerIP ? { customerIP } : {}),
        },
      },
    })
    if (!data?.transactionResponse) {
      throw new Error('Authorize.net: no transaction response on CIM charge')
    }
  } catch (err: any) {

    const rc = String(err?.message || '').match(/\((E\d+)\)\s*$/)?.[1] ?? null
    await recordChargeAttempt({
      source: params.context?.source, userId: params.context?.userId,
      email, amountCents: Math.round(amount * 100),
      authnetRefId: refId.slice(0, 20), authnetTransId: null,
      outcome: 'error', responseCode: rc,
      declineReason: String(err?.message || 'Authnet envelope error'),
      cardholderName: params.context?.cardholderName,
    })
    throw err
  }

  const tx = data.transactionResponse

  if (tx.responseCode !== '1' && tx.responseCode !== 1) {
    const errMsg = tx.errors?.[0]?.errorText || tx.messages?.[0]?.description || 'Transaction declined'
    console.error('[AuthNet CIM] declined:', tx.responseCode, errMsg, 'refId=', refId)
    const dsig = extractCardSignals(tx)
    const rc = String(tx.responseCode ?? '')
    await recordChargeAttempt({
      source: params.context?.source, userId: params.context?.userId,
      email, amountCents: Math.round(amount * 100),
      authnetRefId: refId.slice(0, 20), authnetTransId: tx.transId ?? null,
      outcome: rc === '4' ? 'held' : rc === '3' ? 'error' : 'declined',
      responseCode: rc, declineReason: errMsg,
      avsResult: dsig.avsResult, cvvResult: dsig.cvvResult,
      cardLast4: dsig.cardLast4, cardBrand: dsig.cardBrand,
      cardholderName: params.context?.cardholderName,
    })

    const declineErr: any = new Error(errMsg)
    declineErr.declineInfo = {
      responseCode: rc,
      reason: errMsg,
      avsResultCode: tx.avsResultCode ?? null,
      cvvResultCode: tx.cvvResultCode ?? null,
    }
    throw declineErr
  }

  console.log('[AuthNet CIM] charge approved:', tx.transId, 'refId=', refId, 'amount=', amount)
  const sig = extractCardSignals(tx)
  await recordChargeAttempt({
    source: params.context?.source, userId: params.context?.userId,
    email, amountCents: Math.round(amount * 100),
    authnetRefId: refId.slice(0, 20), authnetTransId: tx.transId ?? null,
    outcome: 'approved', responseCode: String(tx.responseCode),
    avsResult: sig.avsResult, cvvResult: sig.cvvResult,
    cardLast4: sig.cardLast4, cardBrand: sig.cardBrand,
    cardholderName: params.context?.cardholderName,
  })
  return {
    transId: tx.transId,
    responseCode: String(tx.responseCode),
    authCode: tx.authCode || '',
    cardLast4: sig.cardLast4,
    cardBrand: sig.cardBrand,
    avsResult: sig.avsResult,
    cvvResult: sig.cvvResult,
  }
}

export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  signatureHeader: string,
): boolean {
  const signatureKey = process.env.AUTHNET_SIGNATURE_KEY
  if (!signatureKey) {
    console.error('[AuthNet] AUTHNET_SIGNATURE_KEY not configured — cannot verify webhook')
    return false
  }
  if (!isValidAuthnetSignatureKey(signatureKey)) {
    console.error(
      '[AuthNet] AUTHNET_SIGNATURE_KEY must be exactly 128 hexadecimal characters',
    )
    return false
  }
  return verifyAuthnetWebhookSignature({
    rawBody,
    signatureHeader,
    signatureKey,
  })
}
