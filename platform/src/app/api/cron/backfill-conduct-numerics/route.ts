import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  findPayoutsNeedingConductBackfill,
  setPayoutConductNumerics,
} from '@/lib/db'
import { analyzeConduct } from '@/lib/payout-conduct-checks'
import { normalizeTradeRow } from '@/lib/volumetrica'
import { ACCOUNT_RULES } from '@/lib/accountRules'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  const BATCH = 200
  let processed = 0
  let populated = 0
  let skipped = 0
  let errors = 0
  const errorSamples: string[] = []

  try {
    const rows = await findPayoutsNeedingConductBackfill(BATCH)

    const emptySymbolMap = new Map<number, string>()

    for (const row of rows) {
      processed++
      try {
        const snapshot = row.tradeDataSnapshot ?? {}
        const rawTrades: any[] = Array.isArray(snapshot.trades) ? snapshot.trades : []
        if (rawTrades.length === 0) {

          skipped++
          continue
        }

        const accountSize =
          (typeof row.accountSize === 'number' && row.accountSize > 0)
            ? row.accountSize
            : (Number(snapshot?.account?.startBalance) || 50000)
        const rule = (ACCOUNT_RULES as any)[accountSize] ?? ACCOUNT_RULES[50000]
        const drawdownLimit: number = rule?.maxDrawdown ?? 2000

        const trades = rawTrades.map(t => normalizeTradeRow(t, emptySymbolMap))
        const conduct = analyzeConduct(trades, drawdownLimit)
        const cf = conduct.flags

        const written = await setPayoutConductNumerics(row.id, {
          maxMaePct: cf?.excessive_single_trade_risk?.maxMaePctDd,
          hardDoublings: cf?.doubling_down?.hardDoublings,
          scheduledEventInstances: cf?.scheduled_event_pre_positioning?.instances,
          overTradingMaxDayTrades: cf?.over_trading?.maxTradesPerDay,
          profitConcentrationTop1Pct: cf?.profit_concentration?.top1Pct,
          botLikeInstantWins: cf?.bot_like_execution?.instantBigWins,
        })
        if (written) populated++
        else errors++
      } catch (err: any) {
        errors++
        if (errorSamples.length < 5) {
          errorSamples.push(`${row.id}: ${err?.message ?? 'unknown'}`)
        }
        console.error(`[cron/backfill-conduct] ${row.id}: ${err?.message}`)
      }
    }
  } catch (err: any) {
    console.error('[cron/backfill-conduct] outer failure:', err?.message)
    return NextResponse.json(
      { ok: false, error: err?.message, processed, populated, skipped, errors, errorSamples },
      { status: 200 },
    )
  }

  return NextResponse.json({
    ok: true,
    processed,
    populated,
    skipped,
    errors,
    errorSamples,
  })
}
