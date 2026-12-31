import { sql } from '@vercel/postgres'
import { categorizeTransaction, type PilotCategory } from '@/lib/mercury-categorize'
import {
  isMercuryReadConfigured,
  listTransactions,
  type MercuryTransaction,
} from '@/lib/mercury-read'

export interface MercuryCashFlowSnapshot {
  ok: boolean
  source: 'mirror' | 'live'
  verifiedAt: string | null
  latestTransactionAt: string | null
  unbucketedSentCount: number
  creditsUsd: number
  debitsUsd: number
  pendingCreditsUsd: number
  pendingDebitsUsd: number
  processorSettlementsUsd: number
  reserveReleasesUsd: number
  chargebackReversalsUsd: number
  cashbackUsd: number
  otherCreditsUsd: number
  adsUsd: number
  volumetricaUsd: number
  tradeseaUsd: number
  wcUsd: number
  payoutsUsd: number
  otherUsd: number
  netUsd: number
}

export function zeroMercuryCashFlow(source: 'mirror' | 'live' = 'mirror'): MercuryCashFlowSnapshot {
  return {
    ok: false,
    source,
    verifiedAt: null,
    latestTransactionAt: null,
    unbucketedSentCount: 0,
    creditsUsd: 0,
    debitsUsd: 0,
    pendingCreditsUsd: 0,
    pendingDebitsUsd: 0,
    processorSettlementsUsd: 0,
    reserveReleasesUsd: 0,
    chargebackReversalsUsd: 0,
    cashbackUsd: 0,
    otherCreditsUsd: 0,
    adsUsd: 0,
    volumetricaUsd: 0,
    tradeseaUsd: 0,
    wcUsd: 0,
    payoutsUsd: 0,
    otherUsd: 0,
    netUsd: 0,
  }
}

export interface MercuryCashFlowTransaction {
  id: string
  amount: number
  status?: string | null
  kind?: string | null
  counterpartyName?: string | null
  mercuryCategory?: string | null
  pilotCategory?: PilotCategory
  bankDescription?: string | null
  postedAt?: string | null
  createdAt?: string | null
}

const CARD_KINDS = new Set(['creditCardTransaction', 'debitCardTransaction'])
const INTERNAL_KINDS = new Set(['internalTransfer', 'treasuryTransfer'])
const INTERNAL_COUNTERPARTY = /^mercury\s+(credit\b|checking|savings)/i
const CREATED_AT_FETCH_PAD_MS = 31 * 86_400_000

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function effectiveCategory(tx: MercuryCashFlowTransaction): PilotCategory {
  let category = tx.pilotCategory !== undefined
    ? tx.pilotCategory
    : categorizeTransaction({
        amount: tx.amount,
        counterpartyName: tx.counterpartyName || undefined,
        mercuryCategory: tx.mercuryCategory || undefined,
        kind: tx.kind || undefined,
      })

  if (category === 'payouts' && CARD_KINDS.has(tx.kind || '')) category = 'other'
  return category
}

export function aggregateMercuryCashFlow(
  transactions: MercuryCashFlowTransaction[],
  opts?: {
    source?: 'mirror' | 'live'
    verifiedAt?: string | null
    start?: Date
    end?: Date
  },
): MercuryCashFlowSnapshot {
  const out = zeroMercuryCashFlow(opts?.source ?? 'mirror')
  out.ok = true
  out.verifiedAt = opts?.verifiedAt ?? null

  let latestMs = 0
  const startMs = opts?.start?.getTime() ?? Number.NEGATIVE_INFINITY
  const endMs = opts?.end?.getTime() ?? Number.POSITIVE_INFINITY

  for (const tx of transactions) {
    const amount = Number(tx.amount) || 0
    const status = String(tx.status || '').toLowerCase()
    const kind = String(tx.kind || '')
    const counterparty = String(tx.counterpartyName || '')

    if (INTERNAL_KINDS.has(kind) || INTERNAL_COUNTERPARTY.test(counterparty)) continue
    const createdMs = tx.createdAt ? new Date(tx.createdAt).getTime() : Number.NaN
    const postedMs = tx.postedAt ? new Date(tx.postedAt).getTime() : Number.NaN

    let eventMs: number
    if (status === 'sent') {
      if (!Number.isFinite(postedMs)) {
        if (!Number.isFinite(createdMs) || (createdMs >= startMs && createdMs < endMs)) {
          out.unbucketedSentCount++
        }
        continue
      }
      eventMs = postedMs
    } else if (status === 'pending') {
      if (!Number.isFinite(createdMs)) continue
      eventMs = createdMs
    } else {
      continue
    }
    if (eventMs < startMs || eventMs >= endMs) continue
    if (eventMs > latestMs) latestMs = eventMs

    if (status === 'pending') {
      if (amount > 0) out.pendingCreditsUsd += amount
      else if (amount < 0) out.pendingDebitsUsd += -amount
      continue
    }
    if (amount === 0) continue

    if (amount > 0) {
      out.creditsUsd += amount
      const desc = String(tx.bankDescription || '').toUpperCase()
      if (desc.includes('CR CD DEP')) out.processorSettlementsUsd += amount
      else if (desc.includes('RSRV RLSD')) out.reserveReleasesUsd += amount
      else if (desc.includes('CR CD CHBK')) out.chargebackReversalsUsd += amount
      else if (/cashback/i.test(counterparty)) out.cashbackUsd += amount
      else out.otherCreditsUsd += amount
      continue
    }

    const debit = -amount
    out.debitsUsd += debit
    const category = effectiveCategory(tx)
    if (category === 'ads') out.adsUsd += debit
    else if (category === 'volumetrica') out.volumetricaUsd += debit
    else if (category === 'tradesea') out.tradeseaUsd += debit
    else if (category === 'wealthcharts') out.wcUsd += debit
    else if (category === 'payouts') out.payoutsUsd += debit
    else out.otherUsd += debit
  }

  out.latestTransactionAt = latestMs > 0 ? new Date(latestMs).toISOString() : null
  out.creditsUsd = round2(out.creditsUsd)
  out.debitsUsd = round2(out.debitsUsd)
  out.pendingCreditsUsd = round2(out.pendingCreditsUsd)
  out.pendingDebitsUsd = round2(out.pendingDebitsUsd)
  out.processorSettlementsUsd = round2(out.processorSettlementsUsd)
  out.reserveReleasesUsd = round2(out.reserveReleasesUsd)
  out.chargebackReversalsUsd = round2(out.chargebackReversalsUsd)
  out.cashbackUsd = round2(out.cashbackUsd)
  out.otherCreditsUsd = round2(out.otherCreditsUsd)
  out.adsUsd = round2(out.adsUsd)
  out.volumetricaUsd = round2(out.volumetricaUsd)
  out.tradeseaUsd = round2(out.tradeseaUsd)
  out.wcUsd = round2(out.wcUsd)
  out.payoutsUsd = round2(out.payoutsUsd)
  out.otherUsd = round2(out.otherUsd)
  out.netUsd = round2(out.creditsUsd - out.debitsUsd)
  out.ok = out.unbucketedSentCount === 0
  return out
}

function fromMercuryApi(
  tx: MercuryTransaction,
  categoryOverride?: PilotCategory,
): MercuryCashFlowTransaction {
  return {
    id: String(tx.id),
    amount: Number(tx.amount) || 0,
    status: tx.status ?? null,
    kind: tx.kind ?? null,
    counterpartyName: tx.counterpartyName ?? null,
    mercuryCategory: tx.mercuryCategory ?? null,
    pilotCategory: categoryOverride,
    bankDescription: typeof tx.bankDescription === 'string' ? tx.bankDescription : null,
    postedAt: tx.postedAt ?? null,
    createdAt: tx.createdAt ?? null,
  }
}

export async function getLiveMercuryCashFlow(
  start: Date,
  end: Date,
  categoryOverrides: ReadonlyMap<string, PilotCategory> = new Map(),
): Promise<MercuryCashFlowSnapshot | null> {
  if (!isMercuryReadConfigured()) return null

  const all: MercuryTransaction[] = []
  const seen = new Set<string>()
  const limit = 500

  const fetchStart = new Date(start.getTime() - CREATED_AT_FETCH_PAD_MS)
  for (let offset = 0, page = 0; page < 20; offset += limit, page++) {
    const response = await listTransactions({

      start: fetchStart.toISOString(),
      end: end.toISOString(),
      limit,
      offset,
      order: 'asc',
    })
    for (const tx of response.transactions) {
      const id = String(tx.id)
      if (seen.has(id)) continue
      seen.add(id)
      all.push(tx)
    }
    if (response.transactions.length < limit) break
    if (page === 19) throw new Error('Mercury live cash-flow pagination exceeded 10,000 rows')
  }

  return aggregateMercuryCashFlow(
    all.map(tx => fromMercuryApi(tx, categoryOverrides.get(String(tx.id)))),
    { source: 'live', verifiedAt: new Date().toISOString(), start, end },
  )
}

export async function getMirrorMercuryCashFlow(
  start: Date,
  end: Date,
): Promise<MercuryCashFlowSnapshot> {
  const fetchStart = new Date(start.getTime() - CREATED_AT_FETCH_PAD_MS)
  const { rows } = await sql.query(
    `SELECT id, amount, status, kind, counterparty_name, mercury_category,
            raw->>'bankDescription' AS bank_description,
            posted_at, tx_created_at
       FROM mercury_transactions
      WHERE (tx_created_at >= $1 AND tx_created_at < $3)
         OR (posted_at >= $2 AND posted_at < $3)`,
    [fetchStart.toISOString(), start.toISOString(), end.toISOString()],
  )
  return aggregateMercuryCashFlow(rows.map((row: any) => ({
    id: String(row.id),
    amount: Number(row.amount) || 0,
    status: row.status ?? null,
    kind: row.kind ?? null,
    counterpartyName: row.counterparty_name ?? null,
    mercuryCategory: row.mercury_category ?? null,
    bankDescription: row.bank_description ?? null,
    postedAt: row.posted_at ? new Date(row.posted_at).toISOString() : null,
    createdAt: row.tx_created_at ? new Date(row.tx_created_at).toISOString() : null,
  })), { source: 'mirror', verifiedAt: null, start, end })
}
