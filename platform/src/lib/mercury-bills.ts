import { categorizeTransaction, type PilotCategory } from '@/lib/mercury-categorize'

export type MercuryBillStatus =
  | 'paid_this_cycle'
  | 'paid_and_pending'
  | 'pending_this_cycle'
  | 'not_yet_billed'
  | 'new'
  | 'stopped'

export interface MercuryBillTransaction {
  id: string
  amount: number
  status?: string | null
  kind?: string | null
  counterpartyName?: string | null
  mercuryCategory?: string | null
  bankDescription?: string | null
  externalMemo?: string | null
  note?: string | null
  postedAt?: string | null
  createdAt?: string | null
  pilotCategory?: PilotCategory
}

export interface MercuryBillVendor {
  vendorKey: string
  vendor: string
  category: string
  monthsSeen: number
  avgMonthlyUsd: number
  lastChargeAt: string | null
  lastChargeUsd: number | null
  mtdUsd: number
  prevMonthUsd: number
  pendingUsd: number
  status: MercuryBillStatus
  pending: boolean
}

export interface MercuryBillsSnapshot {
  monthlyRunRateUsd: number
  vendors: MercuryBillVendor[]
  oneOffsThisCycle: Array<{ date: string; vendor: string; amountUsd: number; memo: string | null }>
  wireFeesMtdUsd: number
  latestTransactionAt: string | null
  unbucketedSentCount: number
}

const CARD_KINDS = new Set(['creditCardTransaction', 'debitCardTransaction'])
const INTERNAL_KINDS = new Set(['internalTransfer', 'treasuryTransfer'])
const INTERNAL_COUNTERPARTY = /^mercury\s+(credit\b|checking|savings)/i
const KNOWN_SUBSCRIPTION_PATTERNS =
  /anthropic|vercel|resend|fly\.io|cloudflare|idenfy|polygon|embroker|google workspace|authnet|mentom|devexperts|tradium/i

const PT_MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
})

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function pacificMonth(date: Date): string {
  const parts = PT_MONTH_FORMAT.formatToParts(date)
  const year = parts.find(part => part.type === 'year')?.value
  const month = parts.find(part => part.type === 'month')?.value
  if (!year || !month) throw new Error('Unable to resolve Pacific calendar month')
  return `${year}-${month}`
}

function addMonths(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1 + delta, 1))
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`
}

export function mercuryBillsWindowStart(now: Date): Date {
  const oldest = addMonths(pacificMonth(now), -4)
  const [year, month] = oldest.split('-').map(Number)

  return new Date(Date.UTC(year, month - 1, 1) - 31 * 86_400_000)
}

function monthDistance(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split('-').map(Number)
  const [toYear, toMonth] = to.split('-').map(Number)
  return (toYear - fromYear) * 12 + (toMonth - fromMonth)
}

function effectiveCategory(tx: MercuryBillTransaction): PilotCategory {
  let category = tx.pilotCategory !== undefined
    ? tx.pilotCategory
    : categorizeTransaction({
        amount: tx.amount,
        counterpartyName: tx.counterpartyName || undefined,
        mercuryCategory: tx.mercuryCategory || undefined,
        kind: tx.kind || undefined,
      })
  if (category === 'payouts' && CARD_KINDS.has(String(tx.kind || ''))) category = 'other'
  return category
}

function vendorKey(name: string): string {
  return (name.trim().replace(/\s*\d+$/, '').toLowerCase() || 'unknown')
}

interface VendorAccumulator {
  vendorKey: string
  vendor: string
  category: string
  latestSeenMs: number
  sentByMonth: Map<string, number>
  lastChargeAt: string | null
  lastChargeMs: number
  lastChargeUsd: number | null
  pendingUsd: number
  pendingMonths: Set<string>
}

export function aggregateMercuryBills(
  transactions: MercuryBillTransaction[],
  now: Date = new Date(),
): MercuryBillsSnapshot {
  const currentMonth = pacificMonth(now)
  const oldestMonth = addMonths(currentMonth, -4)
  const prevMonth = addMonths(currentMonth, -1)
  const prev2Month = addMonths(currentMonth, -2)
  const vendors = new Map<string, VendorAccumulator>()
  const postedCurrent: Array<{ vendorKey: string; date: string; vendor: string; amountUsd: number; memo: string | null }> = []
  let wireFeesMtdUsd = 0
  let latestTransactionMs = 0
  let unbucketedSentCount = 0

  for (const tx of transactions) {
    const amount = Number(tx.amount) || 0
    if (amount >= 0) continue
    const status = String(tx.status || '').toLowerCase()
    if (status !== 'sent' && status !== 'pending') continue

    const eventRaw = status === 'sent' ? tx.postedAt : tx.createdAt
    if (!eventRaw) {
      if (status === 'sent') unbucketedSentCount++
      continue
    }
    const eventAt = new Date(eventRaw)
    const eventMs = eventAt.getTime()
    if (!Number.isFinite(eventMs)) {
      if (status === 'sent') unbucketedSentCount++
      continue
    }
    const month = pacificMonth(eventAt)
    if (month < oldestMonth || month > currentMonth) continue
    latestTransactionMs = Math.max(latestTransactionMs, eventMs)

    const kind = String(tx.kind || '')
    const counterparty = String(tx.counterpartyName || 'Unknown')
    if (INTERNAL_KINDS.has(kind) || INTERNAL_COUNTERPARTY.test(counterparty)) continue

    const debit = -amount
    if (kind === 'wireFee' && status === 'sent' && month === currentMonth) {
      wireFeesMtdUsd += debit
    }

    if (kind === 'wireFee') continue

    const category = effectiveCategory(tx)
    if (category === 'payouts' || category === 'ads') continue
    if (/^wise(?:\s|$)/i.test(counterparty)) continue
    if (
      /mentom/i.test(counterparty)
      && /CR CD CHBK/i.test(String(tx.bankDescription || ''))
    ) continue

    const key = vendorKey(counterparty)
    let vendor = vendors.get(key)
    if (!vendor) {
      vendor = {
        vendorKey: key,
        vendor: counterparty,
        category: category === 'volumetrica' || category === 'tradesea' || category === 'wealthcharts'
          ? 'Trading platform'
          : String(tx.mercuryCategory || 'Other'),
        latestSeenMs: eventMs,
        sentByMonth: new Map(),
        lastChargeAt: null,
        lastChargeMs: 0,
        lastChargeUsd: null,
        pendingUsd: 0,
        pendingMonths: new Set(),
      }
      vendors.set(key, vendor)
    } else if (eventMs >= vendor.latestSeenMs) {
      vendor.vendor = counterparty
      vendor.category = category === 'volumetrica' || category === 'tradesea' || category === 'wealthcharts'
        ? 'Trading platform'
        : String(tx.mercuryCategory || 'Other')
      vendor.latestSeenMs = eventMs
    }

    if (status === 'pending') {
      vendor.pendingUsd += debit
      vendor.pendingMonths.add(month)
      continue
    }

    vendor.sentByMonth.set(month, (vendor.sentByMonth.get(month) || 0) + debit)
    if (eventMs >= vendor.lastChargeMs) {
      vendor.lastChargeMs = eventMs
      vendor.lastChargeAt = eventAt.toISOString()
      vendor.lastChargeUsd = debit
    }
    if (month === currentMonth) {
      postedCurrent.push({
        vendorKey: key,
        date: eventAt.toISOString(),
        vendor: counterparty,
        amountUsd: debit,
        memo: tx.externalMemo || tx.note || tx.bankDescription || null,
      })
    }
  }

  const nowMs = now.getTime()
  const fortyFiveDaysMs = 45 * 86_400_000
  const shaped = Array.from(vendors.values()).map(vendor => {
    const completeMonths = Array.from(vendor.sentByMonth.entries())
      .filter(([month]) => month < currentMonth)
    const monthsSeen = completeMonths.length
    const firstCompleteMonth = completeMonths
      .map(([month]) => month)
      .sort()[0]
    const elapsedCompleteMonths = firstCompleteMonth
      ? Math.max(1, monthDistance(firstCompleteMonth, prevMonth) + 1)
      : 0
    const avgMonthlyUsd = monthsSeen > 0
      ? completeMonths.reduce((sum, [, total]) => sum + total, 0) / elapsedCompleteMonths
      : 0
    const mtdUsd = vendor.sentByMonth.get(currentMonth) || 0
    const prevMonthUsd = vendor.sentByMonth.get(prevMonth) || 0
    const prev2MonthUsd = vendor.sentByMonth.get(prev2Month) || 0
    const pendingThisMonth = vendor.pendingMonths.has(currentMonth)

    let status: MercuryBillStatus
    if (mtdUsd > 0 && pendingThisMonth) status = 'paid_and_pending'
    else if (mtdUsd > 0) status = 'paid_this_cycle'
    else if (pendingThisMonth) status = 'pending_this_cycle'
    else if (
      (prevMonthUsd > 0 && prev2MonthUsd > 0)
      || (monthsSeen >= 2 && vendor.lastChargeMs > 0 && nowMs - vendor.lastChargeMs <= fortyFiveDaysMs)
    ) status = 'not_yet_billed'
    else if (
      (monthsSeen >= 2 || KNOWN_SUBSCRIPTION_PATTERNS.test(vendor.vendor))
      && (vendor.lastChargeMs === 0 || nowMs - vendor.lastChargeMs > fortyFiveDaysMs)
    ) status = 'stopped'
    else status = 'new'

    return {
      vendorKey: vendor.vendorKey,
      vendor: vendor.vendor,
      category: vendor.category,
      monthsSeen,
      avgMonthlyUsd: round2(avgMonthlyUsd),
      lastChargeAt: vendor.lastChargeAt,
      lastChargeUsd: vendor.lastChargeUsd === null ? null : round2(vendor.lastChargeUsd),
      mtdUsd: round2(mtdUsd),
      prevMonthUsd: round2(prevMonthUsd),
      pendingUsd: round2(vendor.pendingUsd),
      status,
      pending: pendingThisMonth,
    }
  })

  const recurring = shaped
    .filter(vendor => vendor.monthsSeen >= 2 || KNOWN_SUBSCRIPTION_PATTERNS.test(vendor.vendor))
    .sort((a, b) => (b.mtdUsd + b.avgMonthlyUsd) - (a.mtdUsd + a.avgMonthlyUsd))
  const recurringKeys = new Set(recurring.map(vendor => vendor.vendorKey))
  const monthlyRunRateUsd = recurring.reduce(
    (sum, vendor) => vendor.status === 'stopped'
      ? sum
      : sum + (vendor.monthsSeen >= 2 ? vendor.avgMonthlyUsd : (vendor.lastChargeUsd || 0)),
    0,
  )

  return {
    monthlyRunRateUsd: round2(monthlyRunRateUsd),
    vendors: recurring,
    oneOffsThisCycle: postedCurrent
      .filter(item => !recurringKeys.has(item.vendorKey))
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(({ vendorKey: _vendorKey, ...item }) => ({ ...item, amountUsd: round2(item.amountUsd) })),
    wireFeesMtdUsd: round2(wireFeesMtdUsd),
    latestTransactionAt: latestTransactionMs > 0 ? new Date(latestTransactionMs).toISOString() : null,
    unbucketedSentCount,
  }
}
