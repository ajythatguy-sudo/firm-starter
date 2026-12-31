const TOKEN = process.env.MERCURY_READ_API_TOKEN || ''
const BASE_URL = 'https://api.mercury.com/api/v1'

export class MercuryReadError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public responseBody?: string,
  ) {
    super(message)
    this.name = 'MercuryReadError'
  }
}

export function isMercuryReadConfigured(): boolean {
  return !!TOKEN
}

export interface MercuryTransaction {
  id: string
  amount: number
  currency?: string
  status?: string
  kind?: string
  counterpartyId?: string
  counterpartyName?: string
  counterpartyNickname?: string
  mercuryCategory?: string
  externalMemo?: string
  note?: string
  postedAt?: string
  createdAt?: string
  estimatedDeliveryDate?: string
  dashboardLink?: string
  attachments?: any[]

  [key: string]: any
}

interface ListTransactionsResponse {
  transactions: MercuryTransaction[]
  total?: number
}

interface ListTransactionsParams {
  start?: string
  end?: string
  status?: 'pending' | 'sent' | 'cancelled' | 'failed'
  search?: string
  limit?: number
  offset?: number
  order?: 'asc' | 'desc'
}

async function mercuryFetch(path: string, query?: Record<string, string | string[] | undefined>): Promise<any> {
  if (!TOKEN) {
    throw new MercuryReadError('MERCURY_READ_API_TOKEN is not configured', 0)
  }

  const url = new URL(`${BASE_URL}${path}`)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue
      if (Array.isArray(value)) {
        for (const v of value) url.searchParams.append(key, v)
      } else {
        url.searchParams.set(key, value)
      }
    }
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${TOKEN}`,
      'Accept': 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  })

  const bodyText = await response.text()
  let body: any
  try {
    body = JSON.parse(bodyText)
  } catch {
    body = bodyText
  }

  if (!response.ok) {
    const msg = typeof body === 'object' ? (body?.message || body?.error || JSON.stringify(body)) : bodyText
    throw new MercuryReadError(
      `Mercury Read GET ${path} failed: ${msg}`,
      response.status,

      bodyText,
    )
  }

  return body
}

export interface MercuryAccount {
  id: string
  name?: string
  nickname?: string
  accountNumber?: string
  routingNumber?: string
  status?: string
  type?: string
  kind?: string
  availableBalance: number
  currentBalance: number
  createdAt?: string
  [key: string]: any
}

export async function listMercuryAccounts(): Promise<MercuryAccount[]> {
  const data = await mercuryFetch('/accounts')
  return Array.isArray(data?.accounts) ? data.accounts : []
}

export async function listTransactions(params: ListTransactionsParams = {}): Promise<ListTransactionsResponse> {
  const query: Record<string, string | string[] | undefined> = {
    start: params.start,
    end: params.end,
    status: params.status,
    search: params.search,
    limit: params.limit !== undefined ? String(params.limit) : undefined,
    offset: params.offset !== undefined ? String(params.offset) : undefined,
    order: params.order,
  }
  const data = await mercuryFetch('/transactions', query)
  return {
    transactions: Array.isArray(data?.transactions) ? data.transactions : [],
    total: typeof data?.total === 'number' ? data.total : undefined,
  }
}
