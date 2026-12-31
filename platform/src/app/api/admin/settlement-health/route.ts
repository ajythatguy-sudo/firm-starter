import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { isMercuryReadConfigured, listTransactions } from '@/lib/mercury-read'
import {
  getSettledBatches,
  isAuthnetReportingConfigured,
  type SettledBatchDay,
} from '@/lib/authnet-reporting'

export const dynamic = 'force-dynamic'

const BASELINE_RATE_PCT = 5.1

const DAY_MS = 86_400_000

function isoDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * DAY_MS)
}

function prevBusinessDay(dateUtc: string): string {
  let d = new Date(`${dateUtc}T00:00:00Z`)
  do {
    d = addDays(d, -1)
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return isoDateUtc(d)
}

function nextBusinessDay(dateUtc: string): string {
  let d = new Date(`${dateUtc}T00:00:00Z`)
  do {
    d = addDays(d, 1)
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return isoDateUtc(d)
}

function expectedDepositDay(settlementDateUtc: string): string {
  const dow = new Date(`${settlementDateUtc}T00:00:00Z`).getUTCDay()
  const isWeekend = dow === 0 || dow === 6
  return isWeekend
    ? nextBusinessDay(nextBusinessDay(settlementDateUtc))
    : nextBusinessDay(settlementDateUtc)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

interface MercuryRow {
  amount: string | number
  posted_at: string
  bank_desc: string | null
}

async function getLiveMentomRows(start: Date, end: Date): Promise<MercuryRow[]> {
  if (!isMercuryReadConfigured()) throw new Error('Mercury Read API is not configured')

  const rows: MercuryRow[] = []
  const seen = new Set<string>()
  const limit = 500
  let missingPostedAt = 0
  const fetchStart = addDays(start, -31)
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
      if (String(tx.status || '').toLowerCase() !== 'sent') continue
      if (!/mentom/i.test(String(tx.counterpartyName || ''))) continue
      if (!tx.postedAt) {
        missingPostedAt++
        continue
      }
      const postedMs = Date.parse(tx.postedAt)
      if (!Number.isFinite(postedMs) || postedMs < start.getTime() || postedMs >= end.getTime()) continue
      rows.push({
        amount: Number(tx.amount) || 0,
        posted_at: tx.postedAt,
        bank_desc: typeof tx.bankDescription === 'string' ? tx.bankDescription : null,
      })
    }
    if (response.transactions.length < limit) break
    if (page === 19) throw new Error('Mercury settlement-health pagination exceeded 10,000 rows')
  }
  if (missingPostedAt > 0) {
    throw new Error(`${missingPostedAt} sent Mentom transaction(s) lacked postedAt`)
  }
  return rows
}

type MentomKind = 'deposit' | 'chargeback' | 'reserve_release' | 'monthly_fee' | 'unknown'

function classifyDescriptor(desc: string | null): MentomKind {
  const d = desc ?? ''
  if (d.includes('CR CD DEP')) return 'deposit'
  if (d.includes('CR CD CHBK')) return 'chargeback'
  if (d.includes('RSRV RLSD')) return 'reserve_release'
  if (d.includes('MTHLY FEES')) return 'monthly_fee'
  return 'unknown'
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const now = new Date()

    const [batches, mercuryRows] = await Promise.all([

      isAuthnetReportingConfigured()
        ? getSettledBatches(addDays(now, -16), now).catch((err: any) => {
            console.error('[Settlement Health] Authnet batch pull failed:', err?.message)
            return null
          })
        : Promise.resolve(null),

      getLiveMentomRows(addDays(now, -45), now)
        .catch((err: any) => {
          console.error('[Settlement Health] live Mercury read failed:', err?.message)
          return null
        }),
    ])

    let authnet: {
      ok: boolean
      days: Array<{
        date: string
        settledNetUsd: number
        chargeUsd: number
        chargeCount: number
        refundUsd: number
        refundCount: number
        declineCount: number
      }>
      last7: { settledNetUsd: number; chargeCount: number; declineCount: number; declineRatePct: number }
      yesterday: { date: string; settledNetUsd: number; declineCount: number } | null
    } | null = null

    const dayMap = new Map<string, { settledNetUsd: number; chargeUsd: number; chargeCount: number; refundUsd: number; refundCount: number; declineCount: number }>()

    if (batches !== null) {

      for (const b of batches as SettledBatchDay[]) {
        if (!b.settlementDateUtc) continue

        if (b.settlementState !== 'settledSuccessfully') continue
        const day = dayMap.get(b.settlementDateUtc) ?? {
          settledNetUsd: 0,
          chargeUsd: 0,
          chargeCount: 0,
          refundUsd: 0,
          refundCount: 0,
          declineCount: 0,
        }
        day.settledNetUsd += b.netSettledUsd
        day.chargeUsd += b.chargeUsd
        day.chargeCount += b.chargeCount
        day.refundUsd += b.refundUsd
        day.refundCount += b.refundCount
        day.declineCount += b.declineCount
        dayMap.set(b.settlementDateUtc, day)
      }

      const days = Array.from(dayMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, d]) => ({
          date,
          settledNetUsd: round2(d.settledNetUsd),
          chargeUsd: round2(d.chargeUsd),
          chargeCount: d.chargeCount,
          refundUsd: round2(d.refundUsd),
          refundCount: d.refundCount,
          declineCount: d.declineCount,
        }))

      const last7Cutoff = isoDateUtc(addDays(now, -7))
      let l7Net = 0
      let l7Charges = 0
      let l7Declines = 0
      for (const d of days) {
        if (d.date > last7Cutoff) {
          l7Net += d.settledNetUsd
          l7Charges += d.chargeCount
          l7Declines += d.declineCount
        }
      }
      const denom = l7Declines + l7Charges
      const last7 = {
        settledNetUsd: round2(l7Net),
        chargeCount: l7Charges,
        declineCount: l7Declines,
        declineRatePct: denom > 0 ? round1((l7Declines / denom) * 100) : 0,
      }

      const yDate = isoDateUtc(addDays(now, -1))
      const yDay = dayMap.get(yDate)
      const yesterday = yDay
        ? { date: yDate, settledNetUsd: round2(yDay.settledNetUsd), declineCount: yDay.declineCount }
        : null

      authnet = { ok: true, days, last7, yesterday }
    }

    let mercury: {
      ok: boolean
      cycleToDate: {
        depositsUsd: number
        chargebacksUsd: number
        chargebackCount: number
        chargebackReversalsUsd: number
        reserveReleasedUsd: number
        feesUsd: number
      }
      last7DepositsUsd: number
      lastDepositAt: string | null
      unknownDescriptorCount: number
    } | null = null

    const depositsByDay = new Map<string, number>()
    let lastDepositAtMs: number | null = null

    if (mercuryRows !== null) {

      const cycleStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
      const last7Start = addDays(now, -7)

      let depositsUsd = 0
      let chargebacksUsd = 0
      let chargebackCount = 0
      let chargebackReversalsUsd = 0
      let reserveReleasedUsd = 0
      let feesUsd = 0
      let last7DepositsUsd = 0
      let unknownDescriptorCount = 0

      for (const row of mercuryRows) {
        const amount = Number(row.amount) || 0
        const txAt = new Date(row.posted_at)
        const kind = classifyDescriptor(row.bank_desc)

        if (kind === 'unknown') {
          unknownDescriptorCount++
          continue
        }

        if (kind === 'deposit' && amount > 0) {

          const day = isoDateUtc(txAt)
          depositsByDay.set(day, (depositsByDay.get(day) ?? 0) + amount)
          if (lastDepositAtMs === null || txAt.getTime() > lastDepositAtMs) {
            lastDepositAtMs = txAt.getTime()
          }
          if (txAt >= last7Start) last7DepositsUsd += amount
        }

        if (txAt < cycleStart) continue

        if (kind === 'deposit' && amount > 0) depositsUsd += amount
        else if (kind === 'chargeback' && amount < 0) {
          chargebacksUsd += -amount
          chargebackCount++
        } else if (kind === 'chargeback' && amount > 0) chargebackReversalsUsd += amount
        else if (kind === 'reserve_release' && amount > 0) reserveReleasedUsd += amount
        else if (kind === 'monthly_fee' && amount < 0) feesUsd += -amount
      }

      mercury = {
        ok: true,
        cycleToDate: {
          depositsUsd: round2(depositsUsd),
          chargebacksUsd: round2(chargebacksUsd),
          chargebackCount,
          chargebackReversalsUsd: round2(chargebackReversalsUsd),
          reserveReleasedUsd: round2(reserveReleasedUsd),
          feesUsd: round2(feesUsd),
        },
        last7DepositsUsd: round2(last7DepositsUsd),
        lastDepositAt: lastDepositAtMs !== null ? new Date(lastDepositAtMs).toISOString() : null,
        unknownDescriptorCount,
      }
    }

    let impliedDeductionRatePct: number | null = null
    let rateQualityIssue: 'insufficient_pairs' | 'out_of_range' | null = null
    if (authnet !== null && mercury !== null) {
      const cutoff14 = isoDateUtc(addDays(now, -14))
      let matchedPairs = 0
      let matchedDepositsUsd = 0
      let matchedSettledUsd = 0

      const batchDays = Array.from(dayMap.keys()).sort()
      const earliestBatchDay = batchDays[0] ?? null
      const depositDays = Array.from(depositsByDay.keys()).sort()

      for (let i = 1; i < depositDays.length; i++) {
        const depositDate = depositDays[i]
        if (depositDate < cutoff14) continue
        const winStart = prevBusinessDay(depositDays[i - 1])
        const winEnd = prevBusinessDay(depositDate)

        if (earliestBatchDay === null || winStart < earliestBatchDay) continue
        let settled = 0
        let found = false
        for (const day of batchDays) {
          if (day > winStart && day <= winEnd) {
            settled += dayMap.get(day)!.settledNetUsd
            found = true
          }
        }
        if (!found) continue
        matchedPairs++
        matchedDepositsUsd += depositsByDay.get(depositDate) ?? 0
        matchedSettledUsd += settled
      }
      if (matchedPairs >= 4 && matchedSettledUsd > 0) {
        const candidate = round2((1 - matchedDepositsUsd / matchedSettledUsd) * 100)

        if (candidate >= 0 && candidate <= 25) impliedDeductionRatePct = candidate
        else rateQualityIssue = 'out_of_range'
      } else {
        rateQualityIssue = 'insufficient_pairs'
      }
    }

    const rateAlert = rateQualityIssue === 'out_of_range'
      || (impliedDeductionRatePct !== null && impliedDeductionRatePct > BASELINE_RATE_PCT + 2)

    let inFlightGrossUsd: number | null = null
    let inFlightExpectedNetUsd: number | null = null
    if (batches !== null && mercury !== null && mercury.lastDepositAt !== null) {
      const lastDepositDate = isoDateUtc(new Date(mercury.lastDepositAt))
      let gross = 0
      for (const b of batches as SettledBatchDay[]) {
        if (!b.settlementDateUtc) continue
        if (b.settlementState !== 'settledSuccessfully') continue
        if (expectedDepositDay(b.settlementDateUtc) > lastDepositDate) gross += b.netSettledUsd
      }
      inFlightGrossUsd = round2(gross)

      inFlightExpectedNetUsd = impliedDeductionRatePct === null
        ? null
        : round2(gross * (1 - impliedDeductionRatePct / 100))
    }

    return NextResponse.json({
      ok: Boolean(authnet?.ok) && Boolean(mercury?.ok),
      authnet,
      mercury,
      derived: {
        impliedDeductionRatePct,
        baselineRatePct: BASELINE_RATE_PCT,
        rateAlert,
        rateQualityIssue,
        inFlightGrossUsd,
        inFlightExpectedNetUsd,
      },
    })
  } catch (error) {
    console.error('[Settlement Health] Error:', error)

    return NextResponse.json({
      ok: false,
      authnet: null,
      mercury: null,
      derived: {
        impliedDeductionRatePct: null,
        baselineRatePct: BASELINE_RATE_PCT,
        rateAlert: false,
        rateQualityIssue: null,
        inFlightGrossUsd: null,
        inFlightExpectedNetUsd: null,
      },
    })
  }
}
