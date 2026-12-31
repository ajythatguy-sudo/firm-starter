import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountsByUserId, getCycleAnchorIso, getLatestTradeseaSnapshot, getLatestWealthchartsSnapshot, getProviderCycleStartBalance, getTradeseaFillsInWindow, getTradeseaTradeDaysWithCoverage, getWealthchartsFillsInWindow, getWealthchartsTradeDaysWithCoverage, TRADESEA_FILL_WINDOW_LIMIT, WC_FILL_WINDOW_LIMIT, type ProviderTradeDayCoverage } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { PAYOUT_RULES, PROFIT_REQUEST_RULE, accountMaxPayoutGross, classifyGeneration, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { maybeGetTradeseaEligibility, maybeGetWealthchartsEligibility } from '@/lib/account-providers'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { summarizeProviderCyclePnl } from '@/lib/payout-provider-evidence'
import { getTradeseaReleaseDecision, TRADESEA_PAYOUT_DISABLED } from '@/lib/tradesea-release-policy'
import { isDemoAccount, buildDemoEligibility } from '@/lib/demo-data'

export const dynamic = 'force-dynamic'

const TRADESEA_FILL_READ_LIMIT = TRADESEA_FILL_WINDOW_LIMIT
const WC_DISPLAY_FILL_READ_LIMIT = Math.min(5_000, WC_FILL_WINDOW_LIMIT)
const WC_DISPLAY_FILL_PROBE_ROWS = Math.min(WC_DISPLAY_FILL_READ_LIMIT + 1, WC_FILL_WINDOW_LIMIT)

function summarizeCycleProfitUsd(fills: ReadonlyArray<{ netPnl?: number | null }>): number | null {
  const cyclePnl = summarizeProviderCyclePnl(fills)
  if (!cyclePnl.complete || cyclePnl.totalNetPnlCents == null) return null
  return cyclePnl.totalNetPnlCents / 100
}

async function readCycleFillProfit(opts: {
  provider: 'tradesea' | 'wealthcharts'
  externalAccountId: string | null | undefined
  cycleAnchorIso: string | null | undefined
}): Promise<number | null> {
  if (!opts.externalAccountId || !opts.cycleAnchorIso) return null
  const endIso = new Date().toISOString()
  try {
    if (opts.provider === 'wealthcharts') {

      const fills = await getWealthchartsFillsInWindow(
        opts.externalAccountId,
        opts.cycleAnchorIso,
        endIso,
        { maxRows: WC_DISPLAY_FILL_PROBE_ROWS },
      )

      if (fills.length >= WC_DISPLAY_FILL_PROBE_ROWS) return null
      return summarizeCycleProfitUsd(fills)
    }

    const fills = await getTradeseaFillsInWindow(opts.externalAccountId, opts.cycleAnchorIso, endIso)
    if (fills.length >= TRADESEA_FILL_READ_LIMIT) return null
    return summarizeCycleProfitUsd(fills)
  } catch (err: any) {
    console.error(`[Eligibility] ${opts.provider} cycle fill read failed:`, err?.message || err)
    return null
  }
}

async function readProviderDayCoverage(opts: {
  provider: 'tradesea' | 'wealthcharts'
  externalAccountId: string | null | undefined
  cycleAnchorIso: string | null | undefined
}): Promise<ProviderTradeDayCoverage> {
  const unproven = (
    reason: ProviderTradeDayCoverage['reason'],
  ): ProviderTradeDayCoverage => ({
    provider: opts.provider,
    complete: false,
    reason,
    windowStartIso: opts.cycleAnchorIso ?? null,
    observedThroughIso: null,
    provenSinceIso: null,
    fillWindowAtEnforcementCap: false,

    fillRowsObserved: null,
  })
  if (!opts.externalAccountId) return unproven('no_external_account_id')
  const readerOpts = opts.cycleAnchorIso ? { sinceUtc: opts.cycleAnchorIso } : undefined
  try {
    const result = opts.provider === 'wealthcharts'
      ? await getWealthchartsTradeDaysWithCoverage(opts.externalAccountId, readerOpts)
      : await getTradeseaTradeDaysWithCoverage(opts.externalAccountId, readerOpts)
    return result.coverage ?? unproven('coverage_probe_failed')
  } catch (err: any) {
    console.error(`[Eligibility] ${opts.provider} day-coverage probe failed:`, err?.message || err)
    return unproven('coverage_probe_failed')
  }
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

    const accountId = request.nextUrl.searchParams.get('accountId')
    if (!accountId) {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }

    const accounts = await getAccountsByUserId(payload.userId)
    const account = accounts.find(a =>
      a.id === accountId
      || a.volumetricaAccountId === accountId
      || a.externalAccountId === accountId,
    )
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const generation = classifyGeneration({
      accountStyle: account.accountStyle,
      splitBasisAt: account.splitBasisAt ?? account.createdAt,
      legacyMigrationBonus: account.powerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
    })

    if (isDemoAccount(account.volumetricaAccountId)) {
      return NextResponse.json(buildDemoEligibility(account))
    }

    const splitBasis = account.splitBasisAt ?? account.createdAt
    const accountCapGrossUsd = accountMaxPayoutGross(account.accountSize, splitBasis, generation)

    const tradeseaCycleAnchor = await getCycleAnchorIso(account)
    const tradeseaEligibility = await maybeGetTradeseaEligibility(account, {
      cycleStartUtc: tradeseaCycleAnchor || undefined,
    })
    if (tradeseaEligibility) {

      const tsRelease = getTradeseaReleaseDecision('payout_request')

      const tsSnap = await getLatestTradeseaSnapshot(account.externalAccountId || '')
      const tsCycleStart = await getProviderCycleStartBalance({
        accountId: account.id,
        provider: 'tradesea',
        externalAccountId: account.externalAccountId ?? null,
        accountSize: account.accountSize,
      })
      const tsProfit = tsSnap?.balance != null
        ? Math.max(0, Number(tsSnap.balance) - tsCycleStart.startBalance)
        : null

      const tsFillProfit = await readCycleFillProfit({
        provider: 'tradesea',
        externalAccountId: account.externalAccountId,
        cycleAnchorIso: tradeseaCycleAnchor,
      })

      const tsDayCoverage = await readProviderDayCoverage({
        provider: 'tradesea',
        externalAccountId: account.externalAccountId,
        cycleAnchorIso: tradeseaCycleAnchor,
      })

      const tsRule50 = true
      const tsConservativeProfit = tsProfit == null || tsFillProfit == null
        ? null
        : Math.max(0, Math.min(tsProfit, tsFillProfit))
      const tsComputedMax = !tsRelease.allowed || tsConservativeProfit == null
        ? null
        : Math.min(
            accountCapGrossUsd,
            Math.floor(tsRule50 ? tsConservativeProfit * PROFIT_REQUEST_RULE.PCT : tsConservativeProfit),
          )

      const tsTradingDaysRaw = tradeseaEligibility.days.length
      const tsWinningDaysRaw = tradeseaEligibility.days.filter(d => d.isWinningDay).length
      const tsOverrideApplied = tradeseaEligibility.tradingDays !== tsTradingDaysRaw
        || tradeseaEligibility.winningDays !== tsWinningDaysRaw

      return NextResponse.json({
        tradingDays: tradeseaEligibility.tradingDays,
        winningDays: tradeseaEligibility.winningDays,
        tradingDaysRaw: tsTradingDaysRaw,
        winningDaysRaw: tsWinningDaysRaw,
        overrideApplied: tsOverrideApplied,

        dayCountCoverage: tsDayCoverage,
        minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
        minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
        eligible: tsRelease.allowed
          && tsTradingDaysRaw >= PAYOUT_RULES.MIN_TRADING_DAYS
          && tsWinningDaysRaw >= PAYOUT_RULES.MIN_WINNING_DAYS,
        days: tradeseaEligibility.days,
        accumulatedProfit: tsProfit,
        accumulatedProfitFills: tsFillProfit,
        profitBasis: 'min(snapshot_cycle_balance, request_bounded_cycle_fills)',
        computedMaxPayout: tsComputedMax,
        accountCapGrossUsd,
        rule50Applies: tsRule50,

        openPositionCount: tsSnap?.openPositionCount ?? null,
        openPositionsVerifiable: tsSnap?.openPositionCount != null,
        payoutGateReason: tsRelease.allowed ? null : TRADESEA_PAYOUT_DISABLED.error,
        payoutGateCode: tsRelease.allowed ? null : TRADESEA_PAYOUT_DISABLED.code,
        provider: 'tradesea',
      })
    }

    const wcEligibility = await maybeGetWealthchartsEligibility(account, {
      cycleStartUtc: tradeseaCycleAnchor || undefined,
    })
    if (wcEligibility) {

      const wcSnap = await getLatestWealthchartsSnapshot(account.externalAccountId || '')
      const wcCycleStart = await getProviderCycleStartBalance({
        accountId: account.id,
        provider: 'wealthcharts',
        externalAccountId: account.externalAccountId ?? null,
        accountSize: account.accountSize,
      })

      const wcSnapUsable = wcSnap?.balance != null
        && (!wcCycleStart.balanceValidFromIso
          || (wcSnap.balanceSource === 'provider'
            && wcSnap.balanceObservedAt != null
            && new Date(wcSnap.balanceObservedAt).getTime()
              >= new Date(wcCycleStart.balanceValidFromIso).getTime()))
      const wcProfit = wcSnapUsable
        ? Math.max(0, Number(wcSnap!.balance) - wcCycleStart.startBalance)
        : null

      const wcFillProfit = await readCycleFillProfit({
        provider: 'wealthcharts',
        externalAccountId: account.externalAccountId,
        cycleAnchorIso: tradeseaCycleAnchor,
      })

      const wcDayCoverage = await readProviderDayCoverage({
        provider: 'wealthcharts',
        externalAccountId: account.externalAccountId,
        cycleAnchorIso: tradeseaCycleAnchor,
      })

      const wcRule50 = true
      const wcConservativeProfit = wcProfit == null || wcFillProfit == null
        ? null
        : Math.max(0, Math.min(wcProfit, wcFillProfit))
      const wcComputedMax = wcConservativeProfit == null
        ? null
        : Math.min(
            accountCapGrossUsd,
            Math.floor(wcRule50 ? wcConservativeProfit * PROFIT_REQUEST_RULE.PCT : wcConservativeProfit),
          )

      const wcTradingDaysRaw = wcEligibility.days.length
      const wcWinningDaysRaw = wcEligibility.days.filter(d => d.isWinningDay).length
      const wcOverrideApplied = wcEligibility.tradingDays !== wcTradingDaysRaw
        || wcEligibility.winningDays !== wcWinningDaysRaw

      return NextResponse.json({
        tradingDays: wcEligibility.tradingDays,
        winningDays: wcEligibility.winningDays,
        tradingDaysRaw: wcTradingDaysRaw,
        winningDaysRaw: wcWinningDaysRaw,
        overrideApplied: wcOverrideApplied,

        dayCountCoverage: wcDayCoverage,
        minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
        minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
        eligible: wcTradingDaysRaw >= PAYOUT_RULES.MIN_TRADING_DAYS
          && wcWinningDaysRaw >= PAYOUT_RULES.MIN_WINNING_DAYS,
        days: wcEligibility.days,
        accumulatedProfit: wcProfit,
        accumulatedProfitFills: wcFillProfit,
        profitBasis: 'min(snapshot_cycle_balance, request_bounded_cycle_fills)',
        computedMaxPayout: wcComputedMax,
        accountCapGrossUsd,
        rule50Applies: wcRule50,

        openPositionCount: wcSnap?.openPositionCount ?? null,
        openPositionsVerifiable: wcSnap?.openPositionCount != null,
        provider: 'wealthcharts',
      })
    }

    if (!account.volumetricaAccountId) {
      return NextResponse.json({
        tradingDays: 0,
        winningDays: 0,
        minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
        minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
        eligible: false,
        provider: 'volumetrica',
        error: 'Account not provisioned yet',
      })
    }

    const cycleStartIso = (await getCycleAnchorIso(account)) || account.createdAt || undefined
    const startDt = cycleStartIso
      ? new Date(cycleStartIso).toISOString().split('T')[0]
      : undefined

    const dayCount = await computeCycleDayCount({
      accountId: account.id,
      volAccountId: account.volumetricaAccountId,
      cycleStartDt: startDt,
      cycleStartIso,
      winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
    })

    const [accountResult, snapshotsResult] = await Promise.all([
      volumetrica.getAccount(account.volumetricaAccountId).catch(() => ({ success: false as const, data: undefined })),
      volumetrica.getAccountDailySnapshots(account.volumetricaAccountId, startDt).catch(() => ({ success: false as const, data: undefined })),
    ])
    const snapCounts = snapshotsResult.success && Array.isArray(snapshotsResult.data)
      ? volumetrica.countTradingAndWinningDays(snapshotsResult.data, PAYOUT_RULES.MIN_WINNING_DAY_PNL, startDt)
      : { tradingDays: 0, winningDays: 0 }

    const tradingDaysRaw = dayCount.tradingDays
    const winningDaysRaw = dayCount.winningDays
    let tradingDays = tradingDaysRaw
    let winningDays = winningDaysRaw

    if (typeof account.tradingDaysOverride === 'number') tradingDays = Math.max(tradingDays, account.tradingDaysOverride)
    if (typeof account.winningDaysOverride === 'number') winningDays = Math.max(winningDays, account.winningDaysOverride)
    const overrideApplied = tradingDays !== tradingDaysRaw || winningDays !== winningDaysRaw

    console.log(
      `[Eligibility] account=${account.volumetricaAccountId} ` +
      `dayCount source=${dayCount.source} trades=${dayCount.tradeCount} ` +
      `TD=${dayCount.tradingDays} WD=${dayCount.winningDays} ` +
      `(diag snapTD=${snapCounts.tradingDays} snapWD=${snapCounts.winningDays} ` +
      `volTD=${(accountResult?.data as any)?.tradingDays ?? 'n/a'} ` +
      `volWD=${(accountResult?.data as any)?.winningDays ?? 'n/a'}) ` +
      `overrideTD=${account.tradingDaysOverride ?? '(none)'} overrideWD=${account.winningDaysOverride ?? '(none)'} ` +
      `display TD=${tradingDays} WD=${winningDays} ` +
      `gate TD=${tradingDaysRaw} WD=${winningDaysRaw} ` +
      `cycleStart=${startDt || '(none)'}`
    )

    const eligible = tradingDaysRaw >= PAYOUT_RULES.MIN_TRADING_DAYS && winningDaysRaw >= PAYOUT_RULES.MIN_WINNING_DAYS

    const volPositionsVerifiable = accountResult?.success === true
      && (accountResult.data as any)?.positionsFieldPresent === true
      && Array.isArray((accountResult.data as any)?.positions)
    const rawPositions = volPositionsVerifiable
      ? (accountResult!.data as any).positions as any[]
      : null
    const positionQuantityMalformed = rawPositions != null && rawPositions.some((p: any) => {
      const rawQuantity = p?.quantity ?? p?.Quantity
      return rawQuantity == null
        || (typeof rawQuantity === 'string' && rawQuantity.trim() === '')
        || !Number.isFinite(Number(rawQuantity))
    })
    const openPositionsVerifiable = rawPositions != null && !positionQuantityMalformed
    const openPositionCount = openPositionsVerifiable
      ? rawPositions!.filter((p: any) => {
          const q = Number(p?.quantity ?? p?.Quantity ?? 0)
          return Number.isFinite(q) && q !== 0
        }).length
      : null

    const volBalance = (accountResult?.data as any)?.balance ?? (accountResult?.data as any)?.Balance ?? null
    const initialBalance = (account as any).initialBalance ?? account.accountSize ?? null
    const accumulatedProfit = (volBalance != null && initialBalance != null)
      ? Math.max(0, Number(volBalance) - Number(initialBalance))
      : null

    const rule50Applies = true
    const computedMaxPayout = accumulatedProfit == null
      ? null
      : Math.min(
          accountCapGrossUsd,
          Math.floor(rule50Applies ? accumulatedProfit * PROFIT_REQUEST_RULE.PCT : accumulatedProfit),
        )

    return NextResponse.json({
      tradingDays,
      winningDays,
      tradingDaysRaw,
      winningDaysRaw,
      overrideApplied,
      accumulatedProfit,
      accumulatedProfitFills: null,
      profitBasis: 'vol_balance_minus_initial',
      computedMaxPayout,
      accountCapGrossUsd,
      rule50Applies,
      openPositionCount,
      openPositionsVerifiable,

      sessionWinningDays: snapCounts.winningDays,
      tradeAggWinningDays: dayCount.winningDays,
      tradeAggTradingDays: dayCount.tradingDays,
      tradeAggVetoApplied: false,
      minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
      minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
      eligible,
      provider: 'volumetrica',
    })
  } catch (error: any) {
    console.error('[Payout Eligibility] Error:', error)
    return NextResponse.json({ error: 'Failed to check eligibility' }, { status: 500 })
  }
}
