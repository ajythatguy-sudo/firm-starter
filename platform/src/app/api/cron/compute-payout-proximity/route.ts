import { NextRequest, NextResponse } from 'next/server'
import { verifyBearerSecret } from '@/lib/cron-auth'
import {
  ensureSchema,
  getActiveAccountsForProximity,
  upsertPayoutProximity,
  type PayoutProximityUpsert,
} from '@/lib/db'
import { computeProximity } from '@/lib/payout-proximity'
import * as volumetrica from '@/lib/volumetrica'
import { VOL_STATUS } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyBearerSecret(request, process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()
    const accounts = await getActiveAccountsForProximity()
    const volumetricaAccountIds = new Set(
      accounts.flatMap(({ account }) => {
        const provider = resolveStoredAccountProvider(account)
        return provider.kind === 'resolved'
          && provider.provider === 'volumetrica'
          ? [account.id]
          : []
      }),
    )

    const CONCURRENCY = 20
    const results: PayoutProximityUpsert[] = []
    let errored = 0
    for (let i = 0; i < accounts.length; i += CONCURRENCY) {
      const batch = accounts.slice(i, i + CONCURRENCY)
      const settled = await Promise.allSettled(
        batch.map(({ account }) =>
          computeProximity(
            {
              id: account.id,
              userId: account.userId,
              volumetricaAccountId: account.volumetricaAccountId,
              accountType: account.accountType,
              accountSize: account.accountSize,
              cycleStartedAt: (account as any).cycleStartedAt ?? null,
              createdAt: account.createdAt,
              tradingDaysOverride: (account as any).tradingDaysOverride ?? null,
              winningDaysOverride: (account as any).winningDaysOverride ?? null,
            },
            { skipVolLive: true },
          ),
        ),
      )
      for (const s of settled) {
        if (s.status === 'fulfilled') {
          const r = s.value
          results.push({
            accountId: r.accountId, userId: r.userId, accountType: r.accountType,
            accountSize: r.accountSize, volAccountId: r.volAccountId, goal: r.goal,
            tradingDays: r.tradingDays, winningDays: r.winningDays, cycleProfitCents: r.cycleProfitCents,
            profitTargetCents: r.profitTargetCents, daysToGo: r.daysToGo, amountToGoCents: r.amountToGoCents,
            pace: r.pace, estEligibleDate: r.estEligibleDate, eligibleNow: r.eligibleNow,
            flags: r.flags, countSource: r.countSource,
          })
        } else {
          errored++
        }
      }
    }

    const toCheck = results.filter(r =>
      volumetricaAccountIds.has(r.accountId)
      && r.volAccountId
      && r.volAccountId !== 'pending' && (
        r.eligibleNow ||
        (r.goal === 'funded_payout' && r.daysToGo != null && r.daysToGo <= 2) ||
        (r.goal === 'eval_pass' && r.profitTargetCents > 0 && r.cycleProfitCents / r.profitTargetCents >= 0.9)
      ),
    )
    let volChecked = 0
    let volFailedFound = 0
    for (let i = 0; i < toCheck.length; i += CONCURRENCY) {
      const batch = toCheck.slice(i, i + CONCURRENCY)
      await Promise.allSettled(
        batch.map(async r => {
          try {
            const acct: any = await volumetrica.getAccount(r.volAccountId as string)
            const st = Number(acct?.data?.status ?? acct?.status)
            volChecked++
            if (st === VOL_STATUS.CHALLENGE_FAILED || st === VOL_STATUS.DISABLED || st === VOL_STATUS.EXPIRED) {
              if (!r.flags.includes('vol_failed')) r.flags.push('vol_failed')
              volFailedFound++
            }
          } catch {

          }
        }),
      )
    }

    const upserted = await upsertPayoutProximity(results)
    return NextResponse.json({
      ok: true,
      scanned: accounts.length,
      computed: results.length,
      upserted,
      errored,
      eligibleNow: results.filter(r => r.eligibleNow).length,
      volChecked,
      volFailedFound,
    })
  } catch (error: any) {

    console.error('[compute-payout-proximity] failed:', error?.message)
    return NextResponse.json({ ok: false, error: error?.message ?? 'unknown' })
  }
}
