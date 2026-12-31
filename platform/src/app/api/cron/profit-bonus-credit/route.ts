import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import crypto from 'crypto'
import {
  ensureSchema,
  claimProfitBonusCredit,
  markProfitBonusCredit,
  getRetryableProfitBonusCredits,
  getActiveSessionBoosts,
  markSessionBoostActive,
  markSessionBoostConsumed,
  getWealthchartsClosedFillsInWindow,
  type SessionBoostRow,
} from '@/lib/db'
import { getHistoricalTrades, getSymbolMap, normalizeTradeRow, updateAccountBalanceOnce } from '@/lib/volumetrica'
import { BOOST_PCT, boostCreditUsd } from '@/lib/session-boosts'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const ACTION_ADD = 0
const MAX_RETRY_ATTEMPTS = 5

type CreditOutcome = 'credited' | 'failed' | 'ambiguous'

async function creditOneVol(
  volAccountId: string,
  bonusUsd: number,
  accountId: string,
  tradeId: string,
  bonusCents: number,
): Promise<CreditOutcome> {
  let res: { success: boolean; statusCode?: number; message?: string }
  try {
    res = await updateAccountBalanceOnce(volAccountId, bonusUsd, ACTION_ADD)
  } catch (err: any) {
    console.error('[Cron Session Boost] CRITICAL AMBIGUOUS (threw) — manual reconcile. account', accountId, 'vol', volAccountId, 'trade', tradeId, 'bonusUsd', bonusUsd, ':', err?.message)
    await markProfitBonusCredit(accountId, tradeId, 'ambiguous', { error: `threw: ${err?.message}` }).catch(() => {})
    return 'ambiguous'
  }
  if (res.success) {
    await markProfitBonusCredit(accountId, tradeId, 'credited', { bonusCents }).catch(() => {})
    return 'credited'
  }
  const code = typeof res.statusCode === 'number' ? res.statusCode : 0
  if (code >= 400 && code < 500) {
    await markProfitBonusCredit(accountId, tradeId, 'failed', { error: `HTTP ${code}: ${res.message}` }).catch(() => {})
    return 'failed'
  }
  console.error('[Cron Session Boost] CRITICAL AMBIGUOUS — manual reconcile. account', accountId, 'vol', volAccountId, 'trade', tradeId, 'bonusUsd', bonusUsd, 'code', code || 'network', 'msg', res.message)
  await markProfitBonusCredit(accountId, tradeId, 'ambiguous', { error: `HTTP ${code || 'network'}: ${res.message}` }).catch(() => {})
  return 'ambiguous'
}

interface RunStats {
  tradesCredited: number
  totalCreditedUsd: number
  wcAccrued: number
  totalAccruedUsd: number
  failed: number
  ambiguous: number
}

async function processVolBoost(
  boost: SessionBoostRow,
  symbolMap: Map<number, string>,
  nowMs: number,
  stats: RunStats,
  errors: string[],
): Promise<void> {
  const volId = boost.volAccountId
  if (!volId) { errors.push(`${boost.id}: missing volAccountId`); return }

  const windowStartMs = Date.parse(boost.windowStart)
  const windowEndMs = Date.parse(boost.windowEnd)
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs)) {
    errors.push(`${boost.id}: bad window`); return
  }

  const fetchEndMs = Math.min(nowMs, windowEndMs)
  const startIso = boost.windowStart
  const endIso = new Date(fetchEndMs).toISOString()

  const retryRows = await getRetryableProfitBonusCredits(boost.accountId, MAX_RETRY_ATTEMPTS)
  for (const row of retryRows) {
    const r = await creditOneVol(volId, row.bonusCents / 100, boost.accountId, row.tradeId, row.bonusCents)
    if (r === 'credited') { stats.tradesCredited++; stats.totalCreditedUsd += row.bonusCents / 100 }
    else if (r === 'failed') stats.failed++
    else stats.ambiguous++
  }

  const res = await getHistoricalTrades(volId, startIso, endIso)
  if (!res.success || !res.data) { errors.push(`${volId}: trade fetch failed`); return }
  const trades = Array.isArray(res.data) ? res.data : []

  for (const raw of trades) {
    const t = normalizeTradeRow(raw, symbolMap)
    const tradeId = t.tradeId != null ? String(t.tradeId) : null
    if (!tradeId) continue
    const netPnl = typeof t.netPnl === 'number' ? t.netPnl : null
    if (netPnl == null) continue

    const closedAtMs = t.closedAt ? Date.parse(t.closedAt) : NaN
    if (!Number.isFinite(closedAtMs)) continue
    if (closedAtMs < windowStartMs || closedAtMs >= windowEndMs) continue

    const bonusUsd = boostCreditUsd(netPnl)
    if (bonusUsd <= 0) continue
    const bonusCents = Math.round(bonusUsd * 100)
    const tradeNetCents = Math.round(netPnl * 100)

    const id = `pbc_${crypto.randomBytes(12).toString('hex')}`
    const claimed = await claimProfitBonusCredit({
      id,
      accountId: boost.accountId,
      volAccountId: volId,
      tradeId,
      tradeNetProfitCents: tradeNetCents,
      bonusCents,
      bonusPct: BOOST_PCT,
      tradeClosedAt: new Date(closedAtMs).toISOString(),
      sessionBoostId: boost.id,
      sessionVariant: boost.sessionVariant,
      initialStatus: 'pending',
    })
    if (!claimed) continue

    const r = await creditOneVol(volId, bonusUsd, boost.accountId, tradeId, bonusCents)
    if (r === 'credited') { stats.tradesCredited++; stats.totalCreditedUsd += bonusUsd }
    else if (r === 'failed') stats.failed++
    else stats.ambiguous++
  }
}

async function processWcBoost(
  boost: SessionBoostRow,
  nowMs: number,
  stats: RunStats,
  errors: string[],
): Promise<void> {
  const ext = boost.externalAccountId
  if (!ext) { errors.push(`${boost.id}: missing externalAccountId`); return }

  const windowEndMs = Date.parse(boost.windowEnd)
  const fetchEndMs = Math.min(nowMs, windowEndMs)
  const fills = await getWealthchartsClosedFillsInWindow(
    ext, boost.windowStart, new Date(fetchEndMs).toISOString(),
  )

  for (const f of fills) {

    const tradeId = f.fillId || f.redisMessageId
    if (!tradeId) continue
    const netPnl = typeof f.netPnl === 'number' ? f.netPnl : null
    if (netPnl == null) continue

    const bonusUsd = boostCreditUsd(netPnl)
    if (bonusUsd <= 0) continue
    const bonusCents = Math.round(bonusUsd * 100)
    const tradeNetCents = Math.round(netPnl * 100)

    const id = `pbc_${crypto.randomBytes(12).toString('hex')}`
    const claimed = await claimProfitBonusCredit({
      id,
      accountId: boost.accountId,
      volAccountId: ext,
      tradeId: String(tradeId),
      tradeNetProfitCents: tradeNetCents,
      bonusCents,
      bonusPct: BOOST_PCT,
      tradeClosedAt: f.fillTime,
      sessionBoostId: boost.id,
      sessionVariant: boost.sessionVariant,
      initialStatus: 'accrued_wc',
    })
    if (!claimed) continue
    stats.wcAccrued++
    stats.totalAccruedUsd += bonusUsd
  }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()

    if (process.env.POWERUPS_PROFIT_BONUS_ENABLED !== 'true') {
      return NextResponse.json({ skipped: 'POWERUPS_PROFIT_BONUS_ENABLED off' })
    }

    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()

    const boosts = await getActiveSessionBoosts(nowIso)
    if (boosts.length === 0) {
      return NextResponse.json({ enabled: true, boostsProcessed: 0, tradesCredited: 0 })
    }

    const providerByBoostId = new Map(
      boosts.map((boost) => [
        boost.id,
        resolveStoredAccountProvider({
          provider: boost.provider,
          volumetricaAccountId: boost.volAccountId,
          externalAccountId: boost.externalAccountId,
        }),
      ]),
    )
    const hasVolumetricaBoost = boosts.some((boost) => {
      const provider = providerByBoostId.get(boost.id)
      return (
        provider?.kind === 'resolved'
        && provider.provider === 'volumetrica'
      )
    })
    const symbolMap = hasVolumetricaBoost
      ? await getSymbolMap()
      : new Map<number, string>()
    const stats: RunStats = {
      tradesCredited: 0, totalCreditedUsd: 0, wcAccrued: 0, totalAccruedUsd: 0, failed: 0, ambiguous: 0,
    }
    const errors: string[] = []
    let consumed = 0

    for (const boost of boosts) {
      try {
        const provider = providerByBoostId.get(boost.id)
        if (
          !provider
          || provider.kind !== 'resolved'
        ) {
          errors.push(
            `${boost.id}: invalid provider attribution ${
              provider?.kind === 'invalid' ? provider.reason : 'missing'
            }`,
          )
          continue
        }
        if (provider.provider === 'tradesea') {
          errors.push(`${boost.id}: unsupported provider tradesea`)
          continue
        }

        await markSessionBoostActive(boost.id, nowIso).catch(() => {})

        if (provider.provider === 'wealthcharts') {
          await processWcBoost(boost, nowMs, stats, errors)
        } else {
          await processVolBoost(boost, symbolMap, nowMs, stats, errors)
        }

        if (nowMs >= Date.parse(boost.windowEnd)) {
          await markSessionBoostConsumed(boost.id, nowIso)
          consumed++
        }
      } catch (err: any) {

        errors.push(`${boost.id}: ${err?.message || err}`)
      }
    }

    return NextResponse.json({
      enabled: true,
      boostsProcessed: boosts.length,
      consumed,
      tradesCredited: stats.tradesCredited,
      totalCreditedUsd: Math.round(stats.totalCreditedUsd * 100) / 100,
      wcAccrued: stats.wcAccrued,
      totalAccruedUsd: Math.round(stats.totalAccruedUsd * 100) / 100,
      failed: stats.failed,
      ambiguous: stats.ambiguous,
      errors: errors.length ? errors.slice(0, 10) : undefined,
    })
  } catch (error: any) {
    console.error('[Cron Session Boost] Error:', error?.message || error)

    return NextResponse.json({ error: 'profit-bonus-credit failed', detail: error?.message }, { status: 200 })
  }
}
