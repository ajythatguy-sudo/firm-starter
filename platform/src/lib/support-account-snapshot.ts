import {
  getSnapshotsByAccount,
  getLatestTradeseaSnapshot,
  getTradeseaSnapshotHistory,
  getLatestWealthchartsSnapshot,
  getWealthchartsThresholdFrames,
} from '@/lib/db'
import { isTradesea, isWealthcharts } from '@/lib/account-providers'
import { streetAccountUsesEodDrawdown } from '@/lib/accountRules'
import {
  assessWealthchartsFloor,
  assessTrailingFloor,
  defaultMaxLossForSize,
  type DrawdownFloorAssessment,
  type DrawdownFloorKind,
} from '@/lib/support-drawdown'

export const MAX_FRAMES = 2000

const MAX_DAILY_SNAPSHOTS = 400

export interface SupportAccountAssessment {
  assessment: DrawdownFloorAssessment

  currentBalance: number | null

  peakBalance: number | null

  providerStatus: string | null

  lastSampleAt: string | null

  usesEodDrawdown: boolean
}

function fin(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function resolveMaxLoss(value: unknown, startingBalance: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : defaultMaxLossForSize(startingBalance)
}

export function wealthchartsDisplayMaxLoss(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null
}

export async function assessAccountFloor(
  acc: any,
  cycleStartIso: string | null,
): Promise<SupportAccountAssessment> {
  const startingBalance = Number(acc.accountSize) || 0

  const usesEodDrawdown = streetAccountUsesEodDrawdown(
    acc.accountStyle === 'street' ? 'street' : 'track',
    { billingStyle: acc.billingStyle, createdAt: acc.createdAt },
  )
  const derivedFloorKind: DrawdownFloorKind = usesEodDrawdown ? 'eod_trailing' : 'trailing_intraday'

  if (isWealthcharts(acc)) {
    const externalId = acc.externalAccountId || ''
    const latest = externalId ? await getLatestWealthchartsSnapshot(externalId).catch(() => null) : null
    const { frames, truncated } = externalId
      ? await getWealthchartsThresholdFrames(externalId, {
          sinceUtc: cycleStartIso,
          limit: MAX_FRAMES,
        }).catch(() => ({ frames: [] as any[], truncated: false }))
      : { frames: [] as any[], truncated: false }

    const assessment = assessWealthchartsFloor({
      frames,
      truncated,

      maxLoss: wealthchartsDisplayMaxLoss(latest?.lossLimit),
      providerStatus: latest?.wcStatus ?? null,
    })

    const framesWithBalance = frames.filter((f: any) => fin(f?.balance) != null)
    const lastFrame = framesWithBalance[framesWithBalance.length - 1]
    const providerFrames = framesWithBalance.filter((f: any) =>
      /^[0-9]+-[0-9]+$/.test(String(f?.redisMessageId ?? '')))
    const lastProviderFrame = providerFrames[providerFrames.length - 1]
    return {
      assessment,
      currentBalance: fin(latest?.balance) ?? fin(lastFrame?.balance),
      peakBalance: fin(latest?.peakBalance)
        ?? (framesWithBalance.length
          ? Math.max(...framesWithBalance.map((f: any) => Number(f.balance)))
          : null),
      providerStatus: latest?.wcStatus ?? null,

      lastSampleAt: latest?.balanceSource === 'provider'
        ? latest.balanceObservedAt
        : lastProviderFrame?.observedAt ?? null,
      usesEodDrawdown,
    }
  }

  if (isTradesea(acc)) {
    const externalId = acc.externalAccountId || ''
    const latest = externalId ? await getLatestTradeseaSnapshot(externalId).catch(() => null) : null
    const history = externalId
      ? await getTradeseaSnapshotHistory(externalId, cycleStartIso ?? undefined).catch(() => [])
      : []

    const assessment = assessTrailingFloor({
      samples: history.map(h => ({
        at: h.date,
        balance: h.balance,
        equity: h.equity,

        peakBalance: h.highWaterMark,
      })),
      truncated: false,

      maxLoss: resolveMaxLoss(latest?.lossLimit, startingBalance),
      startingBalance,
      floorKind: derivedFloorKind,

      providerStatus: null,
      source: 'tradesea_daily_snapshots',
    })

    const last = history[history.length - 1]
    return {
      assessment,
      currentBalance: fin(latest?.balance) ?? fin(last?.balance),
      peakBalance: fin(latest?.peakBalance) ?? fin(last?.highWaterMark),

      providerStatus: latest?.rithmicStatus ?? null,
      lastSampleAt: latest?.dumpObservedAt ?? (last?.date ?? null),
      usesEodDrawdown,
    }
  }

  const snapshots = await getSnapshotsByAccount(acc.id, MAX_DAILY_SNAPSHOTS).catch(() => [])
  const inScope = cycleStartIso
    ? snapshots.filter(s => String(s.date) >= String(cycleStartIso).slice(0, 10))
    : snapshots

  const ordered = [...inScope].sort((a, b) => String(a.date).localeCompare(String(b.date)))

  const assessment = assessTrailingFloor({
    samples: ordered.map(s => ({
      at: s.date,
      balance: s.balance,
      equity: s.equity,
      peakBalance: s.highWaterMark,
    })),
    truncated: snapshots.length >= MAX_DAILY_SNAPSHOTS,
    maxLoss: defaultMaxLossForSize(startingBalance),
    startingBalance,
    floorKind: derivedFloorKind,

    providerStatus: null,
    source: 'volumetrica_daily_snapshots',
  })

  const last = ordered[ordered.length - 1]
  return {
    assessment,
    currentBalance: fin(last?.balance),
    peakBalance: ordered.length
      ? ordered.reduce<number | null>((peak, s) => {
          const hwm = fin(s.highWaterMark)
          const bal = fin(s.balance)
          const best = hwm != null && bal != null ? Math.max(hwm, bal) : (hwm ?? bal)
          if (best == null) return peak
          return peak == null ? best : Math.max(peak, best)
        }, null)
      : null,
    providerStatus: null,
    lastSampleAt: last?.date ?? null,
    usesEodDrawdown,
  }
}
