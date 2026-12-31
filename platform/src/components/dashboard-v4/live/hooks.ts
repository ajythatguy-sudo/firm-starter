'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useRef, useState, useCallback } from 'react'
import { useIsLive } from './V4Mode'
import {
  buildV4Cockpit,
  v4Stats,
  v4Calendar,
  v4Trades,
  v4DayTrades,
  v4RuleCheck,
  type V4Account,
  type V4Stats,
  type V4TradeRow,
  type V4RuleCheck,
  type DemoCalendar,
} from '../demo'
import {
  buildCockpitFromReal,
  buildStatsFromReal,
  mapCalendar,
  mapTradeRows,
  mapDayTrades,
  type V4CockpitLive,
} from './adapters'
import * as F from './fetchers'

export interface AsyncState<T> {
  data: T | null
  loading: boolean
  error: string | null

  demo?: boolean
  reload: () => void
}

function useAsync<T>(
  fn: (ctx: { poll: boolean }) => Promise<T>,
  deps: any[],
  enabled = true,
  pollMs?: number,
  accepts?: (res: T) => boolean,
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState<boolean>(enabled)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const mounted = useRef(true)

  const fnRef = useRef(fn)
  fnRef.current = fn

  const acceptsRef = useRef(accepts)
  acceptsRef.current = accepts

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fn({ poll: false })
      .then((res) => {
        if (!cancelled && mounted.current) {

          if (acceptsRef.current && !acceptsRef.current(res)) {
            setLoading(false)
            return
          }
          setData(res)
          setLoading(false)
        }
      })
      .catch((e: any) => {
        if (!cancelled && mounted.current) {
          setError(e?.message || 'Failed to load')
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }

  }, [...deps, tick, enabled])

  useEffect(() => {
    if (!enabled || !pollMs || pollMs <= 0) return
    if (typeof document === 'undefined') return
    let timer: ReturnType<typeof setInterval> | null = null

    let cancelled = false
    const refresh = () => {
      fnRef.current({ poll: true })
        .then((res) => {
          if (cancelled || !mounted.current) return
          if (acceptsRef.current && !acceptsRef.current(res)) return
          setData(res)
        })
        .catch(() => {

        })
    }
    const start = () => {
      if (timer) return
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') refresh()
      }, pollMs)
    }
    const stop = () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refresh()
        start()
      } else {
        stop()
      }
    }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }

  }, [...deps, enabled, pollMs])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data, loading, error, reload }
}

export function useVisibleTicker(intervalMs = 60_000): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!intervalMs || intervalMs <= 0) return
    if (typeof document === 'undefined') return
    let timer: ReturnType<typeof setInterval> | null = null
    const bump = () => setTick((t) => t + 1)
    const start = () => {
      if (timer) return
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') bump()
      }, intervalMs)
    }
    const stop = () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        bump()
        start()
      } else {
        stop()
      }
    }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [intervalMs])
  return tick
}

const isBreached = (a: V4Account) => a.uiStatus === 'breached'

const COCKPIT_POLL_MS = 30_000

const SNAPSHOT_PING_MIN_INTERVAL_MS = 5 * 60_000
const lastSnapshotPingAt = new Map<string, number>()
function pingSnapshotThrottled(volId: string): void {
  const now = Date.now()
  const last = lastSnapshotPingAt.get(volId) ?? 0
  if (now - last < SNAPSHOT_PING_MIN_INTERVAL_MS) return
  lastSnapshotPingAt.set(volId, now)
  F.pingSnapshot()
}

export function useV4Cockpit(account: V4Account): AsyncState<V4CockpitLive> {
  const live = useIsLive()
  return useAsync<V4CockpitLive>(
    async ({ poll }) => {
      if (!live) return buildV4Cockpit(account)
      const [stats, trades, snapshot] = await Promise.all([
        F.getStats(account.volId).catch(() => null),
        F.getTrades(account.volId).catch(() => ({ trades: [] })),
        F.getSnapshot(account.volId).catch(() => ({ snapshots: [], statistics: [] })),
      ])

      if (poll && stats == null) {
        throw new Error('Account stats unavailable — keeping the last verified figures')
      }

      pingSnapshotThrottled(account.volId)
      return buildCockpitFromReal(account, { stats, trades, snapshot })
    },
    [account.id, account.volId],
    true,

    live ? COCKPIT_POLL_MS : undefined,

    (res) => res.account.id === account.id,
  )
}

export type V4StatsView = V4Stats & {

  statsDegraded?: boolean
}

export function useV4Stats(account: V4Account): AsyncState<V4StatsView> {
  const live = useIsLive()
  return useAsync<V4StatsView>(
    async ({ poll }) => {
      if (!live) return v4Stats(account)

      const [snapshot, trades, stats] = await Promise.all([
        F.getSnapshot(account.volId).catch(() => ({ snapshots: [], statistics: [] })),
        F.getTrades(account.volId).catch(() => ({ trades: [] })),
        F.getStats(account.volId).catch(() => null),
      ])

      if (poll && stats == null) {
        throw new Error('Account stats unavailable — keeping the last verified figures')
      }

      return { ...buildStatsFromReal(account, { snapshot, trades, stats }), statsDegraded: stats == null }
    },
    [account.id, account.volId],
    true,
    live ? COCKPIT_POLL_MS : undefined,

  )
}

export function useV4RuleCheck(account: V4Account, enabled = true): AsyncState<V4RuleCheck> {
  const live = useIsLive()
  return useAsync<V4RuleCheck>(
    async () => {
      if (!live) return v4RuleCheck(account)
      const res = await F.getRuleCheck(account.id)
      if (!res?.ruleCheck) throw new Error('Rule check unavailable')
      return res.ruleCheck as V4RuleCheck
    },
    [account.id, account.volId],
    enabled,
  )
}

export function useV4Calendar(account: V4Account, month: string): AsyncState<DemoCalendar> {
  const live = useIsLive()
  return useAsync<DemoCalendar>(
    async () => {
      if (!live) return v4Calendar(account, month)
      const resp = await F.getCalendarMonth(account.volId, month)
      return mapCalendar(resp)
    },
    [account.id, account.volId, month],
  )
}

export function useV4Trades(account: V4Account, limit = 40): AsyncState<V4TradeRow[]> {
  const live = useIsLive()
  return useAsync<V4TradeRow[]>(
    async () => {
      if (isBreached(account)) return []
      if (!live) return v4Trades(account, limit)
      const resp = await F.getTrades(account.volId, Math.max(limit, 50))
      return mapTradeRows(resp, limit)
    },
    [account.id, account.volId, limit],
  )
}

export function useV4DayTrades(account: V4Account, date: string | null): AsyncState<V4TradeRow[]> {
  const live = useIsLive()
  return useAsync<V4TradeRow[]>(
    async () => {
      if (!date || isBreached(account)) return []
      if (!live) return v4DayTrades(account, date)
      const resp = await F.getCalendarNote(account.volId, date)
      return mapDayTrades(resp)
    },
    [account.id, account.volId, date],
    !!date,
  )
}

function useLiveOnly<T>(fetcher: () => Promise<T>, deps: any[]): AsyncState<T> {
  const live = useIsLive()
  const state = useAsync<T>(fetcher, deps, live)
  if (!live) return { data: null, loading: false, error: null, demo: true, reload: state.reload }
  return state
}

export function useLivePayouts(): AsyncState<any> {
  return useLiveOnly(() => F.getPayouts(), [])
}

export interface V4Credentials {
  email: string
  hasPassword: boolean
  loginUrl: string | null
}
export function useV4Credentials(): AsyncState<V4Credentials> {
  const live = useIsLive()
  return useAsync<V4Credentials>(
    async () => {
      if (!live) {

        return { email: BRAND.support, hasPassword: true, loginUrl: null }
      }
      const c = await F.getCredentials()
      return {
        email: c?.email ?? '',
        hasPassword: !!c?.hasPassword,
        loginUrl: c?.loginUrl ?? null,
      }
    },
    [live],
  )
}

export function useLiveEligibility(accountId: string | null): AsyncState<any> {
  const live = useIsLive()
  return useAsync<any>(
    () => F.getEligibility(accountId as string),
    [accountId],
    live && !!accountId,
  )
}

export function useLiveKyc(): AsyncState<any> {
  return useLiveOnly(() => F.getKycEligibility(), [])
}

export function useLiveAffiliate(): AsyncState<any> {
  return useLiveOnly(() => F.getAffiliate(), [])
}

export function useLivePowerups(): AsyncState<{ catalog: any; inventory: any }> {
  return useLiveOnly(
    async () => {
      const [catalog, inventory] = await Promise.all([F.getPowerupCatalog(), F.getInventory()])
      return { catalog, inventory }
    },
    [],
  )
}

export function useLiveCertificates(): AsyncState<any> {
  return useLiveOnly(() => F.getPayoutCertificates(), [])
}

export function useLiveProfile(): AsyncState<any> {
  return useLiveOnly(() => F.getMe(), [])
}

export function useLiveBilling(enabled: boolean): AsyncState<any> {
  const live = useIsLive()
  return useAsync<any>(() => F.getBillingPayments(), [], live && enabled)
}
