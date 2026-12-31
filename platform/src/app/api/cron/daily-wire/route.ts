import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  getActiveAccountsForDailyWire,
  getCycleAnchorIso,
  type Account,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { ACCOUNT_RULES, PAYOUT_RULES, accountMaxPayoutGross, classifyAccountGeneration } from '@/lib/accountRules'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { chicagoParts, epochOf, sessionDateOf } from '@/lib/cme-sessions'
import { sendDailyWireEmail, type DailyWireCardInput } from '@/lib/email'
import { signDailyWireToken } from '@/lib/daily-wire-token'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://example.com'

function sizeLabel(size: number): string {
  if (size >= 1000) return `$${Math.round(size / 1000)}K`
  return `$${size.toLocaleString('en-US')}`
}

function wireSessionDate(now: number = Date.now()): string {
  return chicagoParts(now).date
}

function sessionDateLabel(sessionDt: string): string {
  const [y, m, d] = sessionDt.split('-').map(Number)
  return `${m}/${d}/${y}`
}

function tradeEpoch(t: any): number | null {
  const closedAt =
    t?.closedAt ?? t?.ClosedAt
    ?? t?.exitDate ?? t?.ExitDate
    ?? t?.closed_at
    ?? t?.exitTime ?? t?.ExitTime
    ?? t?.openedAt ?? t?.opened_at
    ?? null
  return closedAt == null ? null : epochOf(closedAt)
}

async function buildCardForAccount(account: Account, wireSessionDt: string): Promise<DailyWireCardInput | null> {
  const size = Number(account.accountSize) || 50000
  const rule = (ACCOUNT_RULES as any)[size] ?? ACCOUNT_RULES[50000]
  const trailDistance: number = rule.maxDrawdown
  const profitTargetDollars: number = rule.profitTarget
  const startingBalance = size
  const isFunded = account.accountType === 'funded'

  let currentBalance = startingBalance
  let peakBalance = startingBalance
  let todayPnl = 0
  let daysTraded = 0
  let winningDays = 0

  let trailingFloorOverride: number | null = null
  let cardAccountStyle: string | null = null
  let cardBillingStyle: string | null = null

  const isTradesea = (account as any).provider === 'tradesea'

  const isWealthcharts = (account as any).provider === 'wealthcharts'
  if (isWealthcharts && (account as any).externalAccountId) {
    try {
      const { getLatestWealthchartsSnapshot } = await import('@/lib/db')
      const { wealthchartsProvider } = await import('@/lib/account-providers/wealthcharts')
      const snap = await getLatestWealthchartsSnapshot((account as any).externalAccountId)

      const ageHours = snap?.balanceSource === 'provider' && snap.balanceObservedAt
        ? (Date.now() - new Date(snap.balanceObservedAt).getTime()) / (60 * 60 * 1000)
        : Infinity
      if (!snap || ageHours > 24) {
        console.warn(`[daily-wire] wealthcharts snapshot stale or missing for ${(account as any).externalAccountId} (ageHours=${Number.isFinite(ageHours) ? ageHours.toFixed(1) : 'n/a'}) — skipping card`)
        return null
      }
      if (snap?.balance != null) {
        currentBalance = Number(snap.balance)
        if (currentBalance > peakBalance) peakBalance = currentBalance
      }
      if (snap?.peakBalance != null && Number(snap.peakBalance) > peakBalance) {
        peakBalance = Number(snap.peakBalance)
      }
      if (snap?.dailyPnl != null) todayPnl = Number(snap.dailyPnl)

      const wcAnchor = await getCycleAnchorIso(account).catch(() => null)
      const wcCycleStartUtc =
        (wcAnchor && wcAnchor !== account.createdAt ? wcAnchor : null) || undefined
      const stats = await wealthchartsProvider
        .getAccountStats(account, { cycleStartUtc: wcCycleStartUtc || undefined })
        .catch(() => null)
      if (stats?.stats) {
        daysTraded = Number(stats.stats.tradingDays) || 0
        winningDays = Number(stats.stats.winningDays) || 0

        if (typeof stats.stats.balance === 'number') {
          currentBalance = stats.stats.balance
          if (currentBalance > peakBalance) peakBalance = currentBalance
        }
        if (typeof stats.stats.trailingDrawdownPeak === 'number' && stats.stats.trailingDrawdownPeak > peakBalance) {
          peakBalance = stats.stats.trailingDrawdownPeak
        }
        if (typeof stats.stats.dailyNetPL === 'number') todayPnl = stats.stats.dailyNetPL
        if (typeof stats.stats.trailingDrawdownFloor === 'number') trailingFloorOverride = stats.stats.trailingDrawdownFloor

        cardAccountStyle = account.accountStyle ?? null
        cardBillingStyle = (account as any).billingStyle ?? null
      }
    } catch (e: any) {
      console.warn(`[daily-wire] wealthcharts snapshot/stats fetch failed for ${(account as any).externalAccountId}:`, e?.message)
    }
  } else if (isTradesea && (account as any).externalAccountId) {
    try {
      const { getLatestTradeseaSnapshot } = await import('@/lib/db')
      const snap = await getLatestTradeseaSnapshot((account as any).externalAccountId)

      const ageHours = snap?.balanceObservedAt
        ? (Date.now() - new Date(snap.balanceObservedAt).getTime()) / (60 * 60 * 1000)
        : Infinity
      if (!snap || ageHours > 24) {
        console.warn(`[daily-wire] tradesea snapshot stale or missing for ${(account as any).externalAccountId} (ageHours=${Number.isFinite(ageHours) ? ageHours.toFixed(1) : 'n/a'}) — skipping card`)
        return null
      }
      if (snap?.balance != null) {
        currentBalance = Number(snap.balance)
        if (currentBalance > peakBalance) peakBalance = currentBalance
      }
      if (snap?.peakBalance != null && Number(snap.peakBalance) > peakBalance) {
        peakBalance = Number(snap.peakBalance)
      }
      if (snap?.dailyPnl != null) todayPnl = Number(snap.dailyPnl)

      const { tradeseaProvider } = await import('@/lib/account-providers/tradesea')
      const tsStats = await tradeseaProvider.getAccountStats(account).catch(() => null)
      if (typeof tsStats?.stats?.trailingDrawdownFloor === 'number') {
        trailingFloorOverride = tsStats.stats.trailingDrawdownFloor

        cardAccountStyle = account.accountStyle ?? null
        cardBillingStyle = (account as any).billingStyle ?? null
      }
    } catch (e: any) {
      console.warn(`[daily-wire] tradesea snapshot fetch failed for ${(account as any).externalAccountId}:`, e?.message)
    }
  } else {
    try {
      const live = await volumetrica.getAccount(account.volumetricaAccountId)
      if (live.success && live.data) {
        const b = (live.data as any).balance
        if (typeof b === 'number') {
          currentBalance = b
          if (b > peakBalance) peakBalance = b
        }
        const dpl = (live.data as any).dailyNetPL ?? (live.data as any).dailyPL
        if (typeof dpl === 'number') todayPnl = dpl
      }
    } catch (e: any) {
      console.warn(`[daily-wire] live fetch failed for ${account.volumetricaAccountId}:`, e?.message)
    }

    try {
      const snaps = await volumetrica.getAccountDailySnapshots(account.volumetricaAccountId)
      if (snaps.success && Array.isArray(snaps.data) && snaps.data.length > 0) {
        const counts = volumetrica.countTradingAndWinningDays(
          snaps.data as any,
          rule.minWinningDayPnl,
        )
        daysTraded = counts.tradingDays
        winningDays = counts.winningDays
        for (const s of snaps.data as any[]) {
          const bal = Number(s?.balance ?? s?.Balance ?? 0)
          if (bal > peakBalance) peakBalance = bal
        }
      }
    } catch (e: any) {
      console.warn(`[daily-wire] snapshots fetch failed for ${account.volumetricaAccountId}:`, e?.message)
    }
  }

  if (isFunded && !isWealthcharts) {
    try {

      const anchor = (await getCycleAnchorIso(account).catch(() => null))
        || account.createdAt
        || null
      const cycleStartDt = anchor ? new Date(anchor).toISOString().slice(0, 10) : undefined
      const cycleStartIso = anchor || undefined
      const dayCount = await computeCycleDayCount({
        accountId: account.id,
        volAccountId: account.volumetricaAccountId || null,
        cycleStartDt,
        cycleStartIso,
        winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
      })
      daysTraded = dayCount.tradingDays
      winningDays = dayCount.winningDays

      let allTrades: any[] = dayCount.trades
      const volId = account.volumetricaAccountId
      const localCoversWireSession = allTrades.some((t: any) => {
        const ep = tradeEpoch(t)
        return ep != null && sessionDateOf(ep).sessionDate === wireSessionDt
      })
      if (!localCoversWireSession && !isTradesea && volId && volId !== 'pending') {
        try {
          const endIso = new Date().toISOString()
          const startIso = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString()
          const live = await volumetrica.getHistoricalTrades(volId, startIso, endIso)
          if (live?.success && Array.isArray(live.data) && live.data.length > 0) {
            const symbolMap = await volumetrica.getSymbolMap().catch(() => new Map<number, string>())
            const topUp = live.data
              .map((t: any) => volumetrica.normalizeTradeRow(t, symbolMap))
              .filter((t: any) => {
                const ep = tradeEpoch(t)
                return ep != null && sessionDateOf(ep).sessionDate === wireSessionDt
              })
            if (topUp.length > 0) {
              console.log(`[daily-wire] session top-up for ${volId}: local trades missed ${topUp.length} trade(s) in wire session ${wireSessionDt} (sync lag)`)
              allTrades = [...allTrades, ...topUp]
            }
          }
        } catch (e: any) {
          console.warn(`[daily-wire] session top-up fetch failed for ${volId}:`, e?.message)
        }
      }

      const recount = volumetrica.countWinningDaysFromTrades(
        allTrades,
        PAYOUT_RULES.MIN_WINNING_DAY_PNL,
        cycleStartDt,
        cycleStartIso,
      )
      daysTraded = recount.tradingDays
      winningDays = recount.winningDays
      const sessionPnl = recount.dailyTotals[wireSessionDt]
      if (sessionPnl != null) todayPnl = Math.round(sessionPnl * 100) / 100
    } catch (e: any) {

      console.warn(`[daily-wire] cycle day-count failed for ${account.volumetricaAccountId}:`, e?.message)
    }
  }

  if (currentBalance === startingBalance && todayPnl === 0 && daysTraded === 0) {
    return null
  }

  const netProfit = currentBalance - startingBalance

  const acctPayoutCap = isFunded
    ? accountMaxPayoutGross(size, account.splitBasisAt ?? account.createdAt, classifyAccountGeneration(account))
    : PAYOUT_RULES.MAX_PAYOUT
  const payoutEligible = Math.max(0, Math.min(netProfit, acctPayoutCap))

  return {
    kind: isFunded ? 'funded' : 'evaluation',
    accountNumber: account.volHeader || account.volumetricaAccountId,
    sizeLabel: sizeLabel(size),
    balance: currentBalance,
    startingBalance,
    profitTargetDollars,
    profitTargetBalance: startingBalance + profitTargetDollars,
    todayPnl,
    peakBalance,

    trailingFloor: trailingFloorOverride ?? (peakBalance - trailDistance),
    accountStyle: cardAccountStyle,
    billingStyle: cardBillingStyle,
    daysTraded,
    ...(isFunded
      ? {
          winningDays,
          minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
          minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
          payoutEligible,
          payoutMax: acctPayoutCap,
        }
      : {}),
  }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()
    const rows = await getActiveAccountsForDailyWire()

    const byUser = new Map<string, { email: string; name: string; accounts: Account[] }>()
    for (const row of rows) {
      const bucket = byUser.get(row.userId)
      if (bucket) {
        bucket.accounts.push(row.account)
      } else {
        byUser.set(row.userId, {
          email: row.email,
          name: row.name,
          accounts: [row.account],
        })
      }
    }

    const wireSessionDt = wireSessionDate()
    const dateLabel = sessionDateLabel(wireSessionDt)
    let sent = 0
    let skipped = 0
    let failed = 0

    for (const [userId, bundle] of Array.from(byUser.entries())) {
      try {
        const cards: DailyWireCardInput[] = []
        for (const acc of bundle.accounts) {
          const card = await buildCardForAccount(acc, wireSessionDt)
          if (card) cards.push(card)
        }
        if (!cards.length) {
          skipped++
          continue
        }
        const unsubscribeUrl = `${APP_URL}/api/unsubscribe/daily-wire?token=${encodeURIComponent(signDailyWireToken(userId))}`
        await sendDailyWireEmail({
          to: bundle.email,
          name: bundle.name,
          dateLabel,
          cards,
          unsubscribeUrl,
        })
        sent++
      } catch (e: any) {
        failed++
        console.error(`[daily-wire] send failed for user ${userId}:`, e?.message)
      }
    }

    return NextResponse.json({
      ok: true,
      recipients: byUser.size,
      accounts: rows.length,
      sent,
      skipped,
      failed,
    })
  } catch (err: any) {
    console.error('[daily-wire] fatal:', err)

    return NextResponse.json({ ok: false, error: err?.message ?? 'daily-wire failed' })
  }
}
