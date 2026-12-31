import { describe, it, expect, beforeEach } from 'vitest'
import {
  composeBatch,
  addAccount,
  setRmsAccount,
  setIbAutoLiquidate,
  setIbMultipleLiquidationCriteria,
  resetAutoLiquidateThresholdValue,
  resetAutoLiquidateEodThresholdValue,
  modifyUser,
  equityRun,
} from '@/lib/rithmic/composer'
import { getRmsRules, SIZE_CONFIGS } from '@/lib/rithmic/templates'

function csvOf(op: ReturnType<typeof setRmsAccount>): string {
  return composeBatch([op]).csv
}

beforeEach(() => {
  delete process.env.RITHMIC_FCM_ID
})

describe('composer wire format (guide byte-match)', () => {
  it('set_ib_multiple_liquidation_criteria matches the p.136 examples (trailing ",," preserved)', () => {
    expect(csvOf(setIbMultipleLiquidationCriteria({
      ibId: 'Rithmic-IB', accountId: 'pnaikfil3', enabled: false,
      criteria: 'Minimum Account Balance', threshold: 10000,
    }))).toBe('set_ib_multiple_liquidation_criteria,Rithmic-IB,pnaikfil3,Disabled,Minimum Account Balance,10000,,')
  })

  it('set_ib_auto_liquidate emits the pp.131-132 table layout (dummy threshold under MSC, flag lock at pos 11)', () => {

    expect(csvOf(setIbAutoLiquidate({
      ibId: 'Demo-IB', accountId: 'TestAccount',
      criteria: 'Multiple Simultaneous Criteria', threshold: 999,
      ibAutoLiquidateFlagLock: 'Enabled',
    }))).toBe('set_ib_auto_liquidate,Demo-IB,TestAccount,Enabled,Multiple Simultaneous Criteria,999,,,,,Enabled')
  })

  it('reset_auto_liquidate_eod_threshold_value matches the p.148 example (5 cells, FCM at pos 2)', () => {
    expect(csvOf(resetAutoLiquidateEodThresholdValue('Demo-IB', 'account1', 5013, 'Rithmic-FCM')))
      .toBe('reset_auto_liquidate_eod_threshold_value,Rithmic-FCM,Demo-IB,account1,5013')
  })

  it('reset_auto_liquidate_threshold_value carries the FCM slot (p.124 layout — the old 4-cell emitter shifted every field)', () => {

    expect(csvOf(resetAutoLiquidateThresholdValue('Demo-IB', 'account1', 5013)))
      .toBe('reset_auto_liquidate_threshold_value,,Demo-IB,account1,5013')
    expect(csvOf(resetAutoLiquidateThresholdValue('Demo-IB', 'account1', 5013, 'Rithmic-FCM')))
      .toBe('reset_auto_liquidate_threshold_value,Rithmic-FCM,Demo-IB,account1,5013')
  })

  it('add_account Liquidating Only lands at spec position 302 (was off-by-one at 303 = Ignore-Open-P&L)', () => {
    const cells = csvOf(addAccount({
      ibId: 'Demo-IB', accountId: 'acct1', accountName: 'Eval', liquidatingOnly: true,
    })).split(',')

    expect(cells[301]).toBe('Enabled')
    expect(cells[302] ?? '').toBe('')
  })

  it('modify_user clears Login Expiration via an EMPTY pos 8 and carries the required identity block', () => {
    const cells = csvOf(modifyUser({
      ibId: 'Demo-IB', userId: 'PFMTrader1', firstName: 'Analyst', lastName: 'Example',
      email: 't@example.com', country: 'USA', state: 'New York',
    })).split(',')
    expect(cells[1]).toBe('Demo-IB')
    expect(cells[2]).toBe('PFMTrader1')
    expect(cells[3]).toBe('Analyst')
    expect(cells[4]).toBe('Example')
    expect(cells[5]).toBe('t@example.com')
    expect(cells[6]).toBe('1')
    expect(cells[7]).toBe('')
    expect(cells[31]).toBe('USA')
    expect(cells[32]).toBe('New York')

    expect(cells.length).toBe(78)
    expect(cells[76]).toBe('30')
    expect(cells[77]).toBe('1')
  })

  it('setRmsAccount defaults: equity trailing (Ignore Open P&L Disabled) + NO pre-trade loss limit', () => {
    const cells = csvOf(setRmsAccount({ ibId: 'Demo-IB', accountId: 'acct1' })).split(',')
    expect(cells[29]).toBe('Disabled')
    expect(cells[31]).toBe('Enabled')
    expect(cells[34]).toBe('Disabled')
  })

  it('composeBatch orders an Electric grant composite per the p.149-150 processing order', () => {
    const csv = composeBatch([
      resetAutoLiquidateEodThresholdValue('IB', 'a1', 24000),
      setIbMultipleLiquidationCriteria({ ibId: 'IB', accountId: 'a1', enabled: true, criteria: 'Limited End of Day Drawdown', threshold: 1000, maxMinAccountBalance: 26375 }),
      setIbAutoLiquidate({ ibId: 'IB', accountId: 'a1', criteria: 'Multiple Simultaneous Criteria', threshold: 1000 }),
      setRmsAccount({ ibId: 'IB', accountId: 'a1' }),
      equityRun({ operation: 'set', ibId: 'IB', accountId: 'a1', amount: 25000 }),
      addAccount({ ibId: 'IB', accountId: 'a1', accountName: 'Eval' }),
    ]).csv
    const order = csv.split('\n').map(l => l.split(',')[0])
    expect(order).toEqual([
      'add_account',
      'equity_run',
      'set_rms_account',
      'set_ib_auto_liquidate',
      'set_ib_multiple_liquidation_criteria',
      'reset_auto_liquidate_eod_threshold_value',
    ])
  })
})

describe('getRmsRules — style × phase matrix', () => {
  const NOW = new Date('2026-07-16T12:00:00Z')

  it('Gas eval: Limited Trailing, equity-based, locks at size+target, no loss limit, 5-mini caps', () => {
    const r = getRmsRules({ sizeKey: '25k', accountType: 'evaluation', billingStyle: 'standard', accountStyle: 'track', createdAt: NOW })
    expect(r.drawdownMode).toBe('trailing')
    expect(r.rms.autoLiquidateCriteria).toBe('Limited Trailing Minimum Account Balance')
    expect(r.rms.autoLiquidateThreshold).toBe(1000)
    expect(r.rms.autoLiquidateMaxMinAccountBalance).toBe(25000 + 1375)
    expect(r.rms.ignoreOpenPnLWhenTrailing).toBe('Disabled')
    expect(r.rms.useAccountLossLimit).toBe('Disabled')
    expect(r.rms.autoLiquidate).toBe('Enabled')
    expect(r.contractCapMini).toBe(5)
    expect(r.criteriaRows).toBeUndefined()
    expect(r.eodFloorSeed).toBeUndefined()
  })

  it('Gas funded: plain Trailing (never locks), trails for life', () => {
    const r = getRmsRules({ sizeKey: '150k', accountType: 'funded', billingStyle: 'standard', accountStyle: 'track', createdAt: NOW })
    expect(r.drawdownMode).toBe('trailing')
    expect(r.rms.autoLiquidateCriteria).toBe('Trailing Minimum Account Balance')
    expect(r.rms.autoLiquidateThreshold).toBe(5000)
    expect(r.rms.autoLiquidateMaxMinAccountBalance).toBeUndefined()
    expect(r.contractCapMini).toBe(5)
  })

  it('Electric eval: EOD via MSC — Limited EOD row with lock, mandatory floor seed, IB pairing row', () => {
    const r = getRmsRules({ sizeKey: '50k', accountType: 'evaluation', billingStyle: 'standard', accountStyle: 'street', createdAt: NOW })
    expect(r.drawdownMode).toBe('eod')
    expect(r.rms.autoLiquidateCriteria).toBe('Multiple Simultaneous Criteria')
    expect(r.ibAutoLiquidate?.criteria).toBe('Multiple Simultaneous Criteria')
    expect(r.criteriaRows).toEqual([{
      enabled: true,
      criteria: 'Limited End of Day Drawdown',
      threshold: 2000,
      maxMinAccountBalance: 50000 + 2750,
    }])
    expect(r.eodFloorSeed).toBe(50000 - 2000)
  })

  it('Electric funded: EOD row without lock, seed at size − DD, 3-mini caps on 25/50K', () => {
    const r50 = getRmsRules({ sizeKey: '50k', accountType: 'funded', billingStyle: 'standard', accountStyle: 'street', createdAt: NOW })
    expect(r50.drawdownMode).toBe('eod')
    expect(r50.criteriaRows).toEqual([{ enabled: true, criteria: 'End of Day Drawdown', threshold: 2000 }])
    expect(r50.eodFloorSeed).toBe(48000)
    expect(r50.contractCapMini).toBe(3)
    const r100 = getRmsRules({ sizeKey: '100k', accountType: 'funded', billingStyle: 'standard', accountStyle: 'street', createdAt: NOW })
    expect(r100.contractCapMini).toBe(5)
  })

  it('Diesel funded (street+instant, post-7/11): TRAILING like Gas — not EOD', () => {
    const r = getRmsRules({ sizeKey: '100k', accountType: 'funded', billingStyle: 'instant', accountStyle: 'street', createdAt: NOW })
    expect(r.drawdownMode).toBe('trailing')
    expect(r.rms.autoLiquidateCriteria).toBe('Trailing Minimum Account Balance')
    expect(r.rms.autoLiquidateThreshold).toBe(3500)
  })

  it('Diesel grandfather: created before 2026-07-11 stays EOD', () => {
    const r = getRmsRules({ sizeKey: '100k', accountType: 'funded', billingStyle: 'instant', accountStyle: 'street', createdAt: new Date('2026-07-01T00:00:00Z') })
    expect(r.drawdownMode).toBe('eod')
  })

  it('style-less input falls back to track (Gas) — the pre-matrix behavior', () => {
    const r = getRmsRules({ sizeKey: '25k', accountType: 'evaluation', billingStyle: 'standard' })
    expect(r.drawdownMode).toBe('trailing')
    expect(r.rms.autoLiquidateCriteria).toBe('Limited Trailing Minimum Account Balance')
  })

  it('every matrix cell keeps the phantom loss limit OFF and the liquidator ON', () => {
    for (const sizeKey of ['25k', '50k', '100k', '150k'] as const) {
      for (const style of ['track', 'street'] as const) {
        for (const accountType of ['evaluation', 'funded'] as const) {
          const r = getRmsRules({ sizeKey, accountType, billingStyle: 'standard', accountStyle: style, createdAt: NOW })
          expect(r.rms.useAccountLossLimit).toBe('Disabled')
          expect(r.rms.autoLiquidate).toBe('Enabled')
          expect(r.rms.ignoreOpenPnLWhenTrailing).toBe('Disabled')
          expect(r.rms.liquidateOnlyOnAutoLiquidate).toBe('Enabled')

          const dd = accountType === 'funded' ? SIZE_CONFIGS[sizeKey].fundedMaxDrawdown : SIZE_CONFIGS[sizeKey].maxDrawdown
          expect(r.rms.autoLiquidateThreshold).toBe(dd)
        }
      }
    }
  })
})
