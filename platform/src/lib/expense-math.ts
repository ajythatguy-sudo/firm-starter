import type { StatementFinancials } from '@/lib/processor-statements'

export const DEFAULT_EFFECTIVE_FEE_RATE = Number(process.env.DEFAULT_EFFECTIVE_FEE_RATE || 0)

export const FIXED_MONTHLY_FEES_USD = Number(process.env.FIXED_MONTHLY_FEES_USD || 0)

export const CHARGEBACK_FEE_USD = Number(process.env.CHARGEBACK_FEE_USD || 0)

export interface CycleCashInputs {
  volPaidUsd: number
  tradeseaPaidUsd: number

  wcPaidUsd?: number
  payoutsCashUsd: number
  adSpend: number
  otherOut: number
}

export interface CardMonth {
  cardRevenueUsd: number
  cryptoRevenueUsd: number
  processingFeesUsd: number
  chargebackLossUsd: number
  chargebackCount: number
  reserveBalanceUsd: number
  effectiveFeeRate: number
  feesSource: 'statement' | 'estimate'
}

export function statementCard(stmt: StatementFinancials, cryptoRevenueUsd: number): CardMonth {
  return {
    cardRevenueUsd: stmt.cardRevenueCents / 100,
    cryptoRevenueUsd: cryptoRevenueUsd,
    processingFeesUsd: stmt.processorCostCents / 100,
    chargebackLossUsd: stmt.chargebackLossCents / 100,
    chargebackCount: stmt.chargebackCount,
    reserveBalanceUsd: stmt.reserveBalanceCents / 100,
    effectiveFeeRate: stmt.effectiveFeeRate,
    feesSource: 'statement',
  }
}

export function estimateCard(params: {
  instasettleCardUsd: number
  paymentsCardUsd: number
  cryptoRevenueUsd: number
  rate: number
  provisionalCbCount: number
  provisionalCbLossUsd: number
}): CardMonth {
  const cardBase = params.instasettleCardUsd + params.paymentsCardUsd
  const processingFeesUsd =
    cardBase * params.rate + FIXED_MONTHLY_FEES_USD + params.provisionalCbCount * CHARGEBACK_FEE_USD
  return {
    cardRevenueUsd: cardBase,
    cryptoRevenueUsd: params.cryptoRevenueUsd,
    processingFeesUsd,
    chargebackLossUsd: params.provisionalCbLossUsd,
    chargebackCount: params.provisionalCbCount,
    reserveBalanceUsd: 0,
    effectiveFeeRate: params.rate,
    feesSource: 'estimate',
  }
}

export interface AssembledCycle {
  revenue: number
  totalMoneyOut: number
  realProfit: number
}

export function assembleCycle(cash: CycleCashInputs, card: CardMonth): AssembledCycle {
  const revenue = card.cardRevenueUsd + card.cryptoRevenueUsd
  const totalMoneyOut =
    cash.volPaidUsd +
    cash.tradeseaPaidUsd +
    (cash.wcPaidUsd ?? 0) +
    cash.payoutsCashUsd +
    cash.adSpend +
    cash.otherOut +
    card.processingFeesUsd +
    card.chargebackLossUsd
  const realProfit = revenue - totalMoneyOut
  return { revenue, totalMoneyOut, realProfit }
}

export interface LifetimeTotals {
  totalRevenue: number
  totalProcessingFeesUsd: number
  totalChargebackLossUsd: number
  totalMoneyOut: number
  totalRealProfit: number
}

export function sumLifetime(
  cycles: Array<{
    revenue: number
    totalMoneyOut: number
    processingFeesUsd: number
    chargebackLossUsd: number
  }>,
): LifetimeTotals {
  const totalRevenue = cycles.reduce((s, c) => s + c.revenue, 0)
  const totalMoneyOut = cycles.reduce((s, c) => s + c.totalMoneyOut, 0)
  return {
    totalRevenue,
    totalProcessingFeesUsd: cycles.reduce((s, c) => s + c.processingFeesUsd, 0),
    totalChargebackLossUsd: cycles.reduce((s, c) => s + c.chargebackLossUsd, 0),
    totalMoneyOut,
    totalRealProfit: totalRevenue - totalMoneyOut,
  }
}
