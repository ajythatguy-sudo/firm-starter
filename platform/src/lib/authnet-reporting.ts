const SANDBOX_API_URL = 'https://apitest.authorize.net/xml/v1/request.api'
const PRODUCTION_API_URL = 'https://api.authorize.net/xml/v1/request.api'
const AUTHNET_TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/

function isSandbox(): boolean {
  return process.env.AUTHNET_SANDBOX !== 'false'
}

function getApiUrl(): string {
  return isSandbox() ? SANDBOX_API_URL : PRODUCTION_API_URL
}

export function isAuthnetReportingConfigured(): boolean {
  return Boolean(process.env.AUTHNET_API_LOGIN_ID && process.env.AUTHNET_TRANSACTION_KEY)
}

async function reportingApiCall(body: Record<string, any>): Promise<any> {
  let res: Response
  try {
    res = await fetch(getApiUrl(), {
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
    console.error('[AuthnetReporting] Non-JSON response (status', res.status, '):', cleaned.slice(0, 200))
    throw new Error(`Authorize.net returned non-JSON response (status ${res.status})`)
  }

  if (!res.ok) {
    throw new Error(
      `Authorize.net returned HTTP ${res.status}`,
    )
  }

  if (data.messages?.resultCode === 'Error') {
    const msg = data.messages?.message?.[0]?.text || 'Unknown Authorize.net error'
    const code = data.messages?.message?.[0]?.code || 'E00000'
    throw new Error(`Authorize.net: ${msg} (${code})`)
  }
  if (data.messages?.resultCode !== 'Ok') {
    throw new Error(
      'Authorize.net response is missing an Ok result code',
    )
  }

  return data
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
  )
}

export async function getAuthnetTransactionDetailsResponse(
  transId: string,
): Promise<{
  messages: unknown
  transaction: Record<string, unknown>
}> {
  if (!AUTHNET_TRANSACTION_ID_RE.test(transId)) {
    throw new Error('Authorize.net transaction ID is invalid')
  }

  const name = process.env.AUTHNET_API_LOGIN_ID
  const transactionKey = process.env.AUTHNET_TRANSACTION_KEY
  if (!name || !transactionKey) {
    throw new Error(
      'AUTHNET_API_LOGIN_ID and AUTHNET_TRANSACTION_KEY are required',
    )
  }

  const data = await reportingApiCall({
    getTransactionDetailsRequest: {
      merchantAuthentication: { name, transactionKey },
      transId,
    },
  })

  if (!isRecord(data) || !isRecord(data.transaction)) {
    throw new Error(
      'Authorize.net transaction-details response is malformed',
    )
  }

  return {
    messages: data.messages,
    transaction: data.transaction,
  }
}

export interface SettledBatchDay {
  batchId: string

  settlementDateUtc: string
  settlementState: string
  chargeUsd: number
  chargeCount: number
  refundUsd: number
  refundCount: number
  declineCount: number
  voidCount: number

  chargebackUsd: number
  chargebackCount: number

  netSettledUsd: number
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export async function getSettledBatches(first: Date, last: Date): Promise<SettledBatchDay[]> {
  const name = process.env.AUTHNET_API_LOGIN_ID
  const transactionKey = process.env.AUTHNET_TRANSACTION_KEY
  if (!name || !transactionKey) {
    throw new Error('AUTHNET_API_LOGIN_ID and AUTHNET_TRANSACTION_KEY are required')
  }

  const data = await reportingApiCall({
    getSettledBatchListRequest: {
      merchantAuthentication: { name, transactionKey },
      includeStatistics: 'true',
      firstSettlementDate: first.toISOString(),
      lastSettlementDate: last.toISOString(),
    },
  })

  const batches: any[] = Array.isArray(data.batchList) ? data.batchList : []

  return batches.map((b: any): SettledBatchDay => {

    const s = b.statistics?.statistic ?? b.statistics ?? []
    const arr: any[] = Array.isArray(s) ? s : [s]

    let chargeUsd = 0
    let chargeCount = 0
    let refundUsd = 0
    let refundCount = 0
    let declineCount = 0
    let voidCount = 0
    let chargebackUsd = 0
    let chargebackCount = 0

    for (const row of arr) {
      chargeUsd += num(row?.chargeAmount)
      chargeCount += num(row?.chargeCount)
      refundUsd += num(row?.refundAmount)
      refundCount += num(row?.refundCount)
      declineCount += num(row?.declineCount)
      voidCount += num(row?.voidCount)
      chargebackUsd += num(row?.chargebackAmount)
      chargebackCount += num(row?.chargebackCount)
    }

    return {
      batchId: String(b.batchId ?? ''),
      settlementDateUtc: String(b.settlementTimeUTC ?? '').slice(0, 10),
      settlementState: String(b.settlementState ?? ''),
      chargeUsd: round2(chargeUsd),
      chargeCount,
      refundUsd: round2(refundUsd),
      refundCount,
      declineCount,
      voidCount,
      chargebackUsd: round2(chargebackUsd),
      chargebackCount,
      netSettledUsd: round2(chargeUsd - refundUsd),
    }
  })
}
