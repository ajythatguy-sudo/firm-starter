import { describe, expect, it } from 'vitest'

import { payoutConductMetricForPersistence } from '@/lib/payout-ai-pipeline'

describe('payout conduct metric persistence', () => {
  it('persists a verified MAE or event count, including a real zero', () => {
    expect(payoutConductMetricForPersistence(
      { dataComplete: true, maxMaePctDd: 42.5 },
      'maxMaePctDd',
    )).toBe(42.5)
    expect(payoutConductMetricForPersistence(
      { dataComplete: true, instances: 0 },
      'instances',
    )).toBe(0)
  })

  it('writes explicit null for incomplete new-provider evidence', () => {
    expect(payoutConductMetricForPersistence(
      { dataComplete: false, maxMaePctDd: 0 },
      'maxMaePctDd',
    )).toBeNull()
    expect(payoutConductMetricForPersistence(
      { dataComplete: false, instances: 0 },
      'instances',
    )).toBeNull()
  })

  it('leaves legacy reports without completeness metadata untouched', () => {
    expect(payoutConductMetricForPersistence(
      { maxMaePctDd: 31 },
      'maxMaePctDd',
    )).toBeUndefined()
    expect(payoutConductMetricForPersistence(undefined, 'instances')).toBeUndefined()
  })

  it('clears malformed metrics that claim complete evidence instead of retaining stale data', () => {
    expect(payoutConductMetricForPersistence(
      { dataComplete: true, maxMaePctDd: Number.NaN },
      'maxMaePctDd',
    )).toBeNull()
    expect(payoutConductMetricForPersistence(
      { dataComplete: true, instances: '2' },
      'instances',
    )).toBeNull()
  })
})
