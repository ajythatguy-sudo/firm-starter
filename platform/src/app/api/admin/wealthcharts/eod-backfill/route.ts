import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, listAccountsByProvider, clearWealthchartsBlowupLatch } from '@/lib/db'
import * as wc from '@/lib/wealthcharts'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const LIVE_STATUSES = new Set(['active', 'awaiting_agreement'])

const RESTORE_EQUITY_IDS = new Set<string>((process.env.WC_RESTORE_EQUITY_IDS || '').split(',').map(x => x.trim()).filter(Boolean))

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  await ensureSchema()

  const accounts = (await listAccountsByProvider('wealthcharts')).filter(
    (a) =>
      a.accountType === 'evaluation' &&
      a.accountStyle === 'street' &&
      LIVE_STATUSES.has(a.status || '') &&
      !!a.externalAccountId,
  )

  const results: Array<Record<string, unknown>> = []
  for (const a of accounts) {
    const size = Number(a.accountSize) || 0
    const entry: Record<string, unknown> = {
      id: a.id,
      wcId: a.externalAccountId,
      size,
      status: a.status,
      restoreEquity: RESTORE_EQUITY_IDS.has(a.id),
    }
    try {
      if (size <= 0) throw new Error(`bad accountSize ${a.accountSize}`)
      const risk = wc.wcAccountRiskFields(size, 'street', 'evaluation')
      entry.risk = {
        eodTrailingStatus: risk.eodTrailingStatus,
        endOfDayTrailingValue: risk.endOfDayTrailingValue,
        autoLiquidateValue: risk.autoLiquidateValue,
        targetBalance: risk.targetBalance,
      }
      if (!dry) {
        if (entry.restoreEquity) {
          const eq = await wc.wcEquityRunSet(a.externalAccountId!, size)
          entry.equityRun = eq.success ? 'ok' : `FAIL ${eq.status}: ${eq.message ?? ''}`
          if (eq.success) {
            await clearWealthchartsBlowupLatch(a.externalAccountId!, { resetBalance: size })
            entry.latchCleared = true
          }
        }
        const mod = await wc.modifyWcAccount(a.externalAccountId!, risk)
        entry.flip = mod.success ? 'ok' : `FAIL ${mod.status}: ${mod.message ?? ''}`
      }
    } catch (err: any) {
      entry.error = err?.message ?? String(err)
    }
    results.push(entry)
  }

  const failed = results.filter((r) => r.error || String(r.flip ?? '').startsWith('FAIL') || String(r.equityRun ?? '').startsWith('FAIL'))
  return NextResponse.json({ dry, count: results.length, failedCount: failed.length, results })
}
