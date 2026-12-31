import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildTradeseaResetPlan } from '@/lib/tradesea-reset-plan'

const BASE = {
  ibId: 'PFMIB',
  externalAccountId: 'red00000147',
  accountSize: 50_000,
  accountType: 'evaluation' as const,
  billingStyle: 'standard' as const,
  accountStyle: 'track' as const,
  createdAt: '2026-07-20T12:00:00.000Z',
}

describe('canonical TradeSea reset plan', () => {
  beforeEach(() => {
    vi.stubEnv('RITHMIC_FCM_ID', 'PFMFCM')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('builds the complete Gas trailing reset recipe', () => {
    const plan = buildTradeseaResetPlan(BASE)

    expect(plan).toMatchObject({
      version: 1,
      sizeKey: '50k',
      startingBalance: 50_000,
      maxDrawdown: 2_000,
      drawdownMode: 'trailing',
      drawdownResetValue: 2_000,
    })
    expect(plan.ops.map(op => op.op)).toEqual([
      'modify_account',
      'set_peak_account_balance',
      'reset_auto_liquidate_threshold_value',
      'equity_run',
    ])
    expect(plan.ops[0]?.fields[6]).toBe('Active')
    expect(plan.ops[1]?.fields).toEqual([
      'PFMIB',
      'red00000147',
      50_000,
    ])
    expect(plan.ops[2]?.fields).toEqual([
      'PFMFCM',
      'PFMIB',
      'red00000147',
      2_000,
    ])
    expect(plan.ops[3]?.fields).toEqual([
      'set',
      '',
      'PFMIB',
      'red00000147',
      50_000,
      '',
    ])
    expect(plan.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('uses the absolute floor and EOD reset row for Electric', () => {
    const plan = buildTradeseaResetPlan({
      ...BASE,
      accountSize: 100_000,
      accountStyle: 'street',
    })

    expect(plan).toMatchObject({
      sizeKey: '100k',
      startingBalance: 100_000,
      maxDrawdown: 3_500,
      drawdownMode: 'eod',
      drawdownResetValue: 96_500,
    })
    expect(plan.ops.map(op => op.op)).toEqual([
      'modify_account',
      'set_peak_account_balance',
      'reset_auto_liquidate_eod_threshold_value',
      'equity_run',
    ])
    expect(plan.ops[2]?.fields).toEqual([
      'PFMFCM',
      'PFMIB',
      'red00000147',
      96_500,
    ])
  })

  it('preserves grandfathered Diesel EOD but makes post-cutover Diesel trailing', () => {
    const diesel = {
      ...BASE,
      accountSize: 100_000,
      accountType: 'funded' as const,
      billingStyle: 'instant' as const,
      accountStyle: 'street' as const,
    }
    const grandfathered = buildTradeseaResetPlan({
      ...diesel,
      createdAt: '2026-07-01T00:00:00.000Z',
    })
    const current = buildTradeseaResetPlan({
      ...diesel,
      createdAt: '2026-07-20T00:00:00.000Z',
    })

    expect(grandfathered.drawdownMode).toBe('eod')
    expect(grandfathered.ops[2]?.op)
      .toBe('reset_auto_liquidate_eod_threshold_value')
    expect(current.drawdownMode).toBe('trailing')
    expect(current.ops[2]?.op)
      .toBe('reset_auto_liquidate_threshold_value')
  })

  it('hashes the exact vendor recipe and refuses silent environment drift', () => {
    const first = buildTradeseaResetPlan(BASE)
    const repeated = buildTradeseaResetPlan({ ...BASE })
    expect(repeated.sha256).toBe(first.sha256)

    vi.stubEnv('RITHMIC_FCM_ID', 'DIFFERENTFCM')
    const changedWireRecipe = buildTradeseaResetPlan(BASE)
    expect(changedWireRecipe.sha256).not.toBe(first.sha256)
  })

  it('rejects rounded or malformed account snapshots', () => {
    expect(() => buildTradeseaResetPlan({
      ...BASE,
      accountSize: 75_000,
    })).toThrow('Unsupported TradeSea reset account size')
    expect(() => buildTradeseaResetPlan({
      ...BASE,
      createdAt: 'not-a-date',
    })).toThrow('valid account creation time')
  })
})
