import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserByEmail,
  getAccountsByUserId,
  getLastPaidPayoutDate,
  getLastRequestedPayoutDate,
  getSnapshotsByAccount,
  getLatestTradeseaSnapshot,
  getTradeseaSnapshotHistory,
  getLatestWealthchartsSnapshot,
  getWealthchartsThresholdFrames,
} from '@/lib/db'
import { isTradesea, isWealthcharts } from '@/lib/account-providers'
import { wealthchartsDisplayMaxLoss } from '@/lib/support-account-snapshot'
import { streetAccountUsesEodDrawdown } from '@/lib/accountRules'
import {
  assessWealthchartsFloor,
  assessTrailingFloor,
  assessVolumetricaLiveFloor,
  defaultMaxLossForSize,
  type DrawdownFloorAssessment,
  type DrawdownFloorKind,
} from '@/lib/support-drawdown'
import { getAccount as getVolumetricaAccount } from '@/lib/volumetrica'
import { toSupportDrawdownDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const MAX_ACCOUNTS = 10

const MAX_FRAMES = 2000

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim().toLowerCase() || ''
  const accountIdParam = searchParams.get('accountId')?.trim() || ''
  const scope = searchParams.get('scope') === 'cycle' ? 'cycle' : 'lifetime'

  if (!email) {
    return supportJson({ error: 'Pass ?email=trader@example.com' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const target = await getUserByEmail(email)
    if (!target) {
      return supportJson({ error: `No Pilot account found for ${email}` }, { status: 404 })
    }

    const allAccounts = await getAccountsByUserId(target.id)
    let accounts = allAccounts
    if (accountIdParam) {

      accounts = accounts.filter(a =>
        a.id === accountIdParam
        || a.volumetricaAccountId === accountIdParam
        || a.externalAccountId === accountIdParam)
      if (accounts.length === 0) {
        return supportJson({ error: `No account matching ${accountIdParam} on ${email}` }, { status: 404 })
      }
    }
    const matched = accounts.length
    accounts = accounts.slice(0, MAX_ACCOUNTS)
    const truncatedAccounts = matched > accounts.length

    const results = []
    for (const acc of accounts) {

      let cycleStartIso: string | null = null
      if (scope === 'cycle') {
        const lastRequested = await getLastRequestedPayoutDate(acc.id).catch(() => null)
        const lastPaid = await getLastPaidPayoutDate(acc.id).catch(() => null)
        cycleStartIso = lastRequested || lastPaid || acc.createdAt || null
      }

      const startingBalance = Number(acc.accountSize) || 0

      const isEod = streetAccountUsesEodDrawdown(
        acc.accountStyle === 'street' ? 'street' : 'track',
        { billingStyle: acc.billingStyle, createdAt: acc.createdAt },
      )
      const derivedFloorKind: DrawdownFloorKind = isEod ? 'eod_trailing' : 'trailing_intraday'

      let assessment: DrawdownFloorAssessment

      if (isWealthcharts(acc)) {
        const externalId = acc.externalAccountId || ''
        const latest = externalId ? await getLatestWealthchartsSnapshot(externalId).catch(() => null) : null
        const { frames, truncated } = externalId
          ? await getWealthchartsThresholdFrames(externalId, {
              sinceUtc: cycleStartIso,
              limit: MAX_FRAMES,
            }).catch(() => ({ frames: [], truncated: false }))
          : { frames: [], truncated: false }
        assessment = assessWealthchartsFloor({
          frames,
          truncated,

          maxLoss: wealthchartsDisplayMaxLoss(latest?.lossLimit),
          providerStatus: latest?.wcStatus ?? null,
        })
      } else if (isTradesea(acc)) {
        const externalId = acc.externalAccountId || ''
        const latest = externalId ? await getLatestTradeseaSnapshot(externalId).catch(() => null) : null
        const history = externalId
          ? await getTradeseaSnapshotHistory(externalId, cycleStartIso ?? undefined).catch(() => [])
          : []

        const tradeseaLossLimit = latest?.lossLimit
        const tradeseaMaxLoss =
          typeof tradeseaLossLimit === 'number'
          && Number.isFinite(tradeseaLossLimit)
          && tradeseaLossLimit > 0
            ? tradeseaLossLimit
            : defaultMaxLossForSize(startingBalance)
        assessment = assessTrailingFloor({
          samples: history.map(h => ({
            at: h.date,
            balance: h.balance,
            equity: h.equity,

            peakBalance: h.highWaterMark,
          })),
          truncated: false,
          maxLoss: tradeseaMaxLoss,
          startingBalance,
          floorKind: derivedFloorKind,

          providerStatus: null,
          source: 'tradesea_daily_snapshots',
        })
      } else {

        const snapshots = await getSnapshotsByAccount(acc.id, 400).catch(() => [])
        const inScope = cycleStartIso
          ? snapshots.filter(s => String(s.date) >= String(cycleStartIso).slice(0, 10))
          : snapshots
        assessment = assessTrailingFloor({

          samples: [...inScope]
            .sort((a, b) => String(a.date).localeCompare(String(b.date)))
            .map(s => ({
              at: s.date,
              balance: s.balance,
              equity: s.equity,
              peakBalance: s.highWaterMark,
            })),
          truncated: snapshots.length >= 400,
          maxLoss: defaultMaxLossForSize(startingBalance),
          startingBalance,
          floorKind: derivedFloorKind,

          providerStatus: null,
          source: 'volumetrica_daily_snapshots',
        })

        if (assessment.verdict === 'unverifiable' && acc.volumetricaAccountId) {

          const live = await getVolumetricaAccount(acc.volumetricaAccountId).catch(() => null)
          const raw = live?.success ? (live.data as any)?._raw : null
          const snap = raw?.snapshot
          if (snap) {
            assessment = assessVolumetricaLiveFloor({
              observedAt: String(snap.updateUtc || ''),
              balance: snap.balance ?? null,
              equity: snap.equity ?? null,
              stopDrawdownBalance: snap.stopDrawdownBalance ?? null,
              maxLoss: defaultMaxLossForSize(startingBalance),

              providerStatus: raw?.reason ?? null,
            })
          }
        }
      }

      results.push(toSupportDrawdownDto(acc, assessment, cycleStartIso))
    }

    const breachedCount = results.filter(r => r.verdict === 'breached').length

    const unverifiableCount = results.filter(r => r.verdict === 'unverifiable').length

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.drawdown_check',
      targetUserId: target.id,
      targetEmail: target.email,
      targetAccountId: accountIdParam || null,
      result: 'success',
      detail: `scope=${scope} accounts=${results.length} breached=${breachedCount} unverifiable=${unverifiableCount}`,
    })

    return supportJson({
      ok: true,
      email: target.email,
      scope,
      accountsExamined: results.length,
      accountsMatched: matched,
      truncated: truncatedAccounts,
      breachedCount,
      unverifiableCount,
      accounts: results,
      note: 'A sample at or below the floor PROVES a breach. The absence of one does NOT prove the account stayed above it — every provider enforces against live equity between our samples, so an intraday dip that recovered is invisible here. `unverifiableCount` is NOT part of `breachedCount`: an unverifiable row means we hold no usable data and established nothing either way — never quote it to a trader as a clean account. Read each row\'s `limitation` before quoting it. WealthCharts rows use WC\'s own published liquidation line; Volumetrica rows fall back to Vol\'s published line (stopDrawdownBalance) when we hold no local snapshots; Tradesea and snapshot-backed Volumetrica rows use a locally derived trailing floor (running peak − max loss) over DAILY samples.',
    })
  } catch (error: any) {
    console.error('[SupportDrawdownCheck] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.drawdown_check',
      targetEmail: email,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Drawdown check failed' }, { status: 500 })
  }
}
