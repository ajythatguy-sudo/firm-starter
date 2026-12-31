import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { V4Account } from '@/components/dashboard-v4/demo'

const mocks = vi.hoisted(() => ({
  getLatestWealthchartsSnapshot: vi.fn(),
  getWealthchartsTradeDays: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getLatestWealthchartsSnapshot: mocks.getLatestWealthchartsSnapshot,
  getWealthchartsTradeDays: mocks.getWealthchartsTradeDays,
}))

import { wealthchartsProvider } from '@/lib/account-providers/wealthcharts'
import { buildCockpitFromReal } from '@/components/dashboard-v4/live/adapters'
import {
  classifyWcFieldFreshness,
  isWcProviderStreamMessageId,
  WC_FIELD_FRESHNESS_SELECT_SQL,
} from '@/lib/wc-field-freshness'
import { mapWcSnapshotLatestRow } from '@/lib/wc-snapshot-read-model'

const NOW = new Date('2026-08-13T12:00:00.000Z')

describe('WealthCharts stitched snapshot timestamps', () => {
  beforeEach(() => {
    mocks.getLatestWealthchartsSnapshot.mockReset()
    mocks.getWealthchartsTradeDays.mockReset().mockResolvedValue([])
  })

  it('does not expose malformed database timestamps as freshness evidence', () => {
    expect(mapWcSnapshotLatestRow({
      external_account_id: 'PILOT-FUNDED-invalid-time',
      any_observed_at: 'not-a-date',
    })).toBeNull()
  })

  it('keeps synthetic balance values but never presents them as provider freshness', async () => {
    const localSnapshot = mapWcSnapshotLatestRow({
      external_account_id: 'PILOT-FUNDED-local',
      any_observed_at: '2026-08-13T10:00:00.000Z',
      balance_observed_at: '2026-08-13T10:00:00.000Z',
      balance_redis_message_id: 'local-reset-clear:PILOT-FUNDED-local',
      status_observed_at: '2026-08-13T10:00:00.000Z',
      status_redis_message_id: 'seed:grant',
      balance: '100000.00',
      equity: '100000.00',
      peak_balance: '100000.00',
    })
    expect(localSnapshot).toMatchObject({
      balance: 100000,
      balanceSource: 'local',
      statusSource: 'seed',
      liquidationThresholdSource: 'unknown',
    })

    mocks.getLatestWealthchartsSnapshot.mockResolvedValue(localSnapshot)
    const stats = await wealthchartsProvider.getAccountStats({
      id: 'acct-local', externalAccountId: 'PILOT-FUNDED-local',
      accountType: 'funded', accountSize: 100000, accountStyle: 'street',
      billingStyle: 'instant', status: 'active', createdAt: '2026-08-01T00:00:00Z',
    } as any)
    expect(stats.meta).toMatchObject({
      dataAsOf: null,
      balanceDataAsOf: null,
      statusDataAsOf: null,
      drawdownFloorDataAsOf: null,
      drawdownFloorSource: 'calculated',
    })
  })

  it('keeps a rollback, balance, status, and stale threshold on their own clocks', async () => {
    const snapshot = mapWcSnapshotLatestRow({
      external_account_id: 'PILOT-FUNDED-island',

      any_observed_at: new Date('2026-08-11T08:00:00.000Z'),
      balance_observed_at: new Date('2026-08-06T06:35:39.727Z'),
      balance_redis_message_id: '1786000000000-0',
      status_observed_at: new Date('2026-08-11T08:00:00.000Z'),
      status_redis_message_id: '1786400000000-0',
      threshold_observed_at: new Date('2026-08-03T07:26:00.000Z'),
      threshold_redis_message_id: '1785700000000-0',
      wc_status: 'rollback',
      balance: '100000.00',
      equity: '100000.00',
      peak_balance: '101054.50',
      daily_pnl: null,
      open_position_count: 0,
      loss_limit: '3500.00',
      min_account_balance: null,
      max_min_account_balance: null,
      liquidation_threshold: '97293.00',
    })

    expect(snapshot).toMatchObject({
      observedAt: '2026-08-11T08:00:00.000Z',
      anyObservedAt: '2026-08-11T08:00:00.000Z',
      balanceObservedAt: '2026-08-06T06:35:39.727Z',
      balanceSource: 'provider',
      statusObservedAt: '2026-08-11T08:00:00.000Z',
      statusSource: 'provider',
      liquidationThresholdObservedAt: '2026-08-03T07:26:00.000Z',
      liquidationThresholdSource: 'provider',
      balance: 100000,
      liquidationThreshold: 97293,
    })

    mocks.getLatestWealthchartsSnapshot.mockResolvedValue(snapshot)
    const stats = await wealthchartsProvider.getAccountStats({
      id: 'acct-island',
      externalAccountId: 'PILOT-FUNDED-island',
      accountType: 'funded',
      accountSize: 100000,
      accountStyle: 'street',
      billingStyle: 'instant',
      status: 'active',
      createdAt: '2026-07-06T00:00:00.000Z',
    } as any)

    expect(stats.meta).toMatchObject({
      dataAsOf: '2026-08-06T06:35:39.727Z',
      balanceDataAsOf: '2026-08-06T06:35:39.727Z',
      statusDataAsOf: '2026-08-11T08:00:00.000Z',
      drawdownFloorDataAsOf: '2026-08-03T07:26:00.000Z',
      anyDataAsOf: '2026-08-11T08:00:00.000Z',
      drawdownFloorSource: 'provider',
    })
  })

  it('fails conservative across a rolling deploy with legacy WC metadata', () => {
    const account = {
      id: 'acct-wc-legacy-worker',
      volId: 'PILOT-FUNDED-legacy',
      label: 'Electric 100K — Funded',
      accountType: 'funded',
      accountSize: 100000,
      style: 'street',
      styleLabel: 'Electric',
      provider: 'wealthcharts',
      createdAt: '2026-07-06T00:00:00.000Z',
      status: 'active',
      uiStatus: 'funded',
    } satisfies V4Account
    const cockpit = buildCockpitFromReal(account, {
      stats: {
        stats: {
          balance: 100000,
          equity: 100000,
          initialBalance: 100000,
          trailingDrawdownFloor: 96500,
          trailingDrawdownBuffer: 3500,
          trailingDrawdownMax: 3500,
        },

        meta: { dataAsOf: '2026-08-11T08:00:00.000Z' },
      },
      trades: { trades: [] },
      snapshot: { snapshots: [] },
    })

    expect(cockpit.balanceDataAsOf).toBeNull()
    expect(cockpit.dataAsOf).toBeNull()
    expect(cockpit.drawdownFloorSource).toBe('calculated')
    expect(cockpit.drawdownFloorDataAsOf).toBeNull()
  })

  it('preserves current WC clocks and the Tradesea compatibility clock', () => {
    const wcAccount = {
      id: 'acct-wc-current', volId: 'WC-current', label: 'WC', accountType: 'funded',
      accountSize: 100000, style: 'street', styleLabel: 'Electric',
      provider: 'wealthcharts', createdAt: '2026-07-06T00:00:00.000Z',
      status: 'active', uiStatus: 'funded',
    } satisfies V4Account
    const stats = {
      balance: 100000, equity: 100000, initialBalance: 100000,
      trailingDrawdownFloor: 96500, trailingDrawdownBuffer: 3500,
      trailingDrawdownMax: 3500,
    }
    const currentWc = buildCockpitFromReal(wcAccount, {
      stats: {
        stats,
        meta: {
          dataAsOf: '2026-08-06T06:35:39.727Z',
          balanceDataAsOf: '2026-08-06T06:35:39.727Z',
          drawdownFloorDataAsOf: '2026-08-03T07:26:00.000Z',
          drawdownFloorSource: 'provider',
        },
      },
      trades: { trades: [] }, snapshot: { snapshots: [] },
    })
    expect(currentWc).toMatchObject({
      balanceDataAsOf: '2026-08-06T06:35:39.727Z',
      drawdownFloorDataAsOf: '2026-08-03T07:26:00.000Z',
      drawdownFloorSource: 'provider',
    })

    const tradesea = buildCockpitFromReal({
      ...wcAccount,
      id: 'acct-ts',
      volId: 'TS-current',
      provider: 'tradesea',
    }, {
      stats: {
        stats,
        meta: { dataAsOf: '2026-08-13T11:00:00.000Z' },
      },
      trades: { trades: [] }, snapshot: { snapshots: [] },
    })
    expect(tradesea.dataAsOf).toBe('2026-08-13T11:00:00.000Z')
    expect(tradesea.balanceDataAsOf).toBe('2026-08-13T11:00:00.000Z')
  })
})

describe('WealthCharts activity-coupled floor freshness', () => {
  const base = {
    now: NOW,
    accountCreatedAt: '2026-07-01T00:00:00.000Z',
    anyProviderObservedAt: '2026-08-11T08:00:00.000Z',
    balanceObservedAt: '2026-08-06T06:35:39.727Z',
    statusObservedAt: '2026-08-11T08:00:00.000Z',
    thresholdObservedAt: null,
    tradingActivityObservedAt: null,
    balanceResetObservedAt: '2026-08-06T06:35:38.698Z',
    balanceResetAttemptObservedAt: null,
    thresholdResetObservedAt: '2026-08-06T06:35:38.698Z',
  } as const

  it('treats no threshold before the first post-reset trade as awaiting evidence, not a mismatch', () => {
    expect(classifyWcFieldFreshness(base)).toMatchObject({
      balanceState: 'idle',
      thresholdState: 'awaiting_activity_after_reset',
      needsAttention: false,
      reasons: [],
    })
  })

  it('does not claim a seed/null-lifecycle-only account has a fresh balance', () => {
    expect(classifyWcFieldFreshness({
      ...base,
      balanceObservedAt: null,
      balanceResetObservedAt: null,
    })).toMatchObject({
      balanceState: 'awaiting_activity',
      thresholdState: 'awaiting_activity_after_reset',
      needsAttention: false,
    })
  })

  it('does not make a risk-only floor reset demand an unrelated balance frame', () => {
    expect(classifyWcFieldFreshness({
      ...base,
      balanceObservedAt: '2026-08-01T10:00:00.000Z',
      balanceResetObservedAt: null,
    })).toMatchObject({
      balanceState: 'idle',
      thresholdState: 'awaiting_activity_after_reset',
      needsAttention: false,
    })
  })

  it('surfaces a long-lived ambiguous equity attempt without calling it confirmed', () => {
    expect(classifyWcFieldFreshness({
      ...base,
      balanceResetObservedAt: null,
      balanceResetAttemptObservedAt: '2026-08-12T08:00:00.000Z',
    })).toMatchObject({
      balanceState: 'unconfirmed_reset_attempt',
      needsAttention: true,
    })
  })

  it('flags a threshold still missing after real post-reset trading activity', () => {
    expect(classifyWcFieldFreshness({
      ...base,
      balanceObservedAt: '2026-08-12T14:04:20.000Z',
      tradingActivityObservedAt: '2026-08-12T14:04:18.000Z',
    })).toMatchObject({
      thresholdState: 'missing_after_activity',
      needsAttention: true,
    })
  })

  it('flags a pre-reset threshold only after post-reset activity, then clears on a later floor frame', () => {
    const stale = classifyWcFieldFreshness({
      ...base,
      thresholdObservedAt: '2026-08-03T07:26:00.000Z',
      balanceObservedAt: '2026-08-12T14:04:20.000Z',
      tradingActivityObservedAt: '2026-08-12T14:04:18.000Z',
    })
    expect(stale.thresholdState).toBe('predates_reset_after_activity')
    expect(stale.needsAttention).toBe(true)

    const refreshed = classifyWcFieldFreshness({
      ...base,
      thresholdObservedAt: '2026-08-12T14:04:19.537Z',
      balanceObservedAt: '2026-08-12T14:04:20.000Z',
      tradingActivityObservedAt: '2026-08-12T14:04:18.000Z',
    })
    expect(refreshed.thresholdState).toBe('fresh')
    expect(refreshed.needsAttention).toBe(false)
  })

  it('recognizes only canonical stream ids as provider observations', () => {
    expect(isWcProviderStreamMessageId('1786553058537-0')).toBe(true)
    expect(isWcProviderStreamMessageId('seed:grant')).toBe(false)
    expect(isWcProviderStreamMessageId('local-reset-clear:acct')).toBe(false)

    expect(WC_FIELD_FRESHNESS_SELECT_SQL.match(/redis_message_id ~ /g))
      .toHaveLength(6)
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain("redis_message_id ~ '^[0-9]+-[0-9]+$'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL.match(/AND balance IS NOT NULL/g))
      .toHaveLength(2)
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toMatch(
      /AND balance IS NOT NULL\s+AND raw_payload->'prop'->>'daily_calculated_threshold'/,
    )
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain('daily_calculated_threshold')
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain(
      "wc_equity_reset_status IN ('submitted', 'v2_submitted')",
    )
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain(
      "wc_equity_reset_status IN ('sending', 'v2_sending')",
    )
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain("wc_risk_reset_status = 'v2_confirmed'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain("attempt.state = 'v2_confirmed'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain("attempt.confirmation_requirement = 'required'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).not.toContain("wc_risk_reset_status = 'v2_sending'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).not.toContain("wc_risk_reset_status = 'v2_not_applicable'")
    expect(WC_FIELD_FRESHNESS_SELECT_SQL).toContain('wc_risk_reset_balance >= reset_account.account_size + 0.01')
  })
})
