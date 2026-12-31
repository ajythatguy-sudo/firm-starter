import { describe, it, expect } from 'vitest'
import {
  composeBatch,
  addUser,
  addAccount,
  assignAccountToUser,
  equityRun,
  setRmsAccount,
  setRmsProduct,
  setUserExchangeEntitlements,
  setIbAutoLiquidate,
  setIbMultipleLiquidationCriteria,
  resetAutoLiquidateEodThresholdValue,
  type RithmicOp,
} from '@/lib/rithmic/composer'
import { getRmsRules, getSizeConfig, numericToSizeKey, RITHMIC_PRODUCT_CAPS, SIZE_CONFIGS } from '@/lib/rithmic/templates'

const IB = 'PilotFirm'
const NOW = new Date('2026-07-18T19:08:53Z')

function buildOps(opts: {
  style: 'track' | 'street'
  accountType: 'evaluation' | 'funded'
  size: 25_000 | 50_000 | 100_000 | 150_000
  billingStyle?: 'standard' | 'activation' | 'instant'
  createdAt?: Date
  userId: string
  accountId: string
  reuseUser?: boolean
}): RithmicOp[] {
  const sizeKey = numericToSizeKey(opts.size)
  const cfg = getSizeConfig(sizeKey)
  const rules = getRmsRules({
    sizeKey, accountType: opts.accountType, billingStyle: opts.billingStyle ?? 'standard',
    accountStyle: opts.style, createdAt: opts.createdAt ?? NOW,
  })
  const ops: RithmicOp[] = []
  if (!opts.reuseUser) {
    ops.push(addUser({
      ibId: IB, userId: opts.userId, firstName: 'Analyst', lastName: 'Example',
      password: 'Abcd2345wxyz', email: 'Analystexample.com',
      country: 'USA', state: 'New York', city: 'New York',
      postalCode: '10001', address1: '123 Main St',
      loginExpirationUtc: opts.accountType === 'funded' ? undefined : '2026-08-12 19:08:53',
    }))
    for (const ex of ['CME', 'CBOT', 'NYMEX', 'COMEX']) {
      ops.push(setUserExchangeEntitlements({ userId: opts.userId, exchange: ex, status: 'Enabled', marketDepth: 'Disabled' }))
    }
  }
  ops.push(
    addAccount({ ibId: IB, accountId: opts.accountId, accountName: `Eval $${opts.size / 1000}K (Regular)` }),
    assignAccountToUser({ ibId: IB, userId: opts.userId, accountId: opts.accountId, permission: 'Read/Write' }),
    equityRun({ operation: 'set', ibId: IB, accountId: opts.accountId, amount: cfg.size }),
    setRmsAccount({ ibId: IB, accountId: opts.accountId, ...rules.rms }),
  )
  for (const p of RITHMIC_PRODUCT_CAPS) {
    const cap = p.micro ? rules.contractCapMini * 10 : rules.contractCapMini
    ops.push(setRmsProduct({ ibId: IB, accountId: opts.accountId, productCode: p.code, exchange: p.exchange, buyLimit: cap, sellLimit: cap, maxOrderQuantity: cap }))
  }
  if (rules.drawdownMode === 'eod') {
    if (rules.ibAutoLiquidate) ops.push(setIbAutoLiquidate({ ibId: IB, accountId: opts.accountId, ...rules.ibAutoLiquidate }))
    for (const row of rules.criteriaRows ?? []) ops.push(setIbMultipleLiquidationCriteria({ ibId: IB, accountId: opts.accountId, ...row }))
    if (rules.eodFloorSeed !== undefined) ops.push(resetAutoLiquidateEodThresholdValue(IB, opts.accountId, rules.eodFloorSeed))
  }
  return ops
}

const KNOWN_OPS = new Set([
  'add_user', 'add_account', 'assign_account_to_user', 'remove_account_from_user',
  'modify_account', 'modify_user', 'set_user_status', 'equity_run',
  'reset_auto_liquidate_threshold_value', 'reset_auto_liquidate_eod_threshold_value',
  'set_rms_account', 'set_rms_product', 'set_user_exchange_entitlements',
  'set_ib_auto_liquidate', 'set_ib_multiple_liquidation_criteria',
])

function assertCompositeFileValid(csv: string, rowCount: number) {
  const lines = csv.split('\n')
  expect(lines.length).toBe(rowCount)
  expect(rowCount).toBeLessThanOrEqual(1000)
  for (const line of lines) {
    const cells = line.split(',')

    expect(KNOWN_OPS.has(cells[0])).toBe(true)

    expect(line.includes('\r')).toBe(false)
  }
}

describe('composite coperations FILE — the email test scenario (track eval)', () => {
  it('produces a valid composite file and the equity_run/set_rms_account exceptions byte-match 8.33', () => {

    const ops = [
      addUser({ ibId: IB, userId: 'PFMDemoOperator', firstName: 'Analyst', lastName: 'Example', password: 'Abcd2345wxyz', email: 'Analystexample.com', country: 'USA', state: 'New York', city: 'New York', postalCode: '10001', address1: '123 Main St', loginExpirationUtc: '2026-08-12 19:08:53' }),
      addAccount({ ibId: IB, accountId: 'red00000147', accountName: 'Eval $50K (Regular)' }),
      assignAccountToUser({ ibId: IB, userId: 'PFMDemoOperator', accountId: 'red00000147', permission: 'Read/Write' }),
      equityRun({ operation: 'set', ibId: IB, accountId: 'red00000147', amount: 50000 }),
      setRmsAccount({ ibId: IB, accountId: 'red00000147', ...getRmsRules({ sizeKey: '50k', accountType: 'evaluation', billingStyle: 'standard', accountStyle: 'track', createdAt: NOW }).rms }),
    ]
    const { csv, rowCount } = composeBatch(ops)
    console.log('\n===== EMAIL TEST FILE (PFM.*.csv) — track eval $50K =====\n' + csv + '\n')
    assertCompositeFileValid(csv, rowCount)

    const rows = Object.fromEntries(csv.split('\n').map(l => [l.split(',')[0], l.split(',')]))

    expect(csv.split('\n').map(l => l.split(',')[0])).toEqual([
      'add_account', 'add_user', 'assign_account_to_user', 'equity_run', 'set_rms_account',
    ])

    expect(rows['equity_run'].join(',')).toBe('equity_run,set,,PilotFirm,red00000147,50000')

    expect(rows['assign_account_to_user'].join(',')).toBe('assign_account_to_user,PilotFirm,PFMDemoOperator,red00000147,Read/Write')

    const rms = rows['set_rms_account']
    expect(rms[0]).toBe('set_rms_account')
    expect(rms[1]).toBe('PilotFirm')
    expect(rms[2]).toBe('red00000147')
    expect(rms[31]).toBe('Enabled')
    expect(rms[32]).toBe('Limited Trailing Minimum Account Balance')
    expect(rms[33]).toBe('2000')
    expect(rms[36]).toBe(String(50000 + 2750))
    expect(rms.length).toBe(43)

    expect(rows['add_account'][8]).toBe('Max Loss')
    expect(rows['add_account'][9]).toBe('Enabled')

    const au = rows['add_user']
    expect(au[32]).toBe('123 Main St')
    expect(au[34]).toBe('New York')
    expect(au[35]).toBe('USA')
    expect(au[36]).toBe('New York')
    expect(au[37]).toBe('10001')
  })
})

describe('full production grant files stay valid + under the row cap', () => {
  for (const style of ['track', 'street'] as const) {
    for (const accountType of ['evaluation', 'funded'] as const) {
      it(`${style} ${accountType} $50K — valid composite, op-name first column on every row`, () => {
        const ops = buildOps({ style, accountType, size: 50_000, userId: 'PFMDemoOperator', accountId: 'red00000148' })
        const { csv, rowCount } = composeBatch(ops)
        assertCompositeFileValid(csv, rowCount)

        const opsSeen = new Set(csv.split('\n').map(l => l.split(',')[0]))
        if (style === 'street') {
          expect(opsSeen.has('set_ib_auto_liquidate')).toBe(true)
          expect(opsSeen.has('set_ib_multiple_liquidation_criteria')).toBe(true)
          expect(opsSeen.has('reset_auto_liquidate_eod_threshold_value')).toBe(true)
        } else {
          expect(opsSeen.has('set_ib_auto_liquidate')).toBe(false)
        }

        expect(rowCount).toBeGreaterThan(50)
        expect(rowCount).toBeLessThan(70)
      })
    }
  }

  const SIZES = [25_000, 50_000, 100_000, 150_000] as const
  const STYLES = ['track', 'street'] as const
  const TYPES = ['evaluation', 'funded'] as const
  const BILLINGS = ['standard', 'activation', 'instant'] as const
  for (const size of SIZES) for (const style of STYLES) for (const accountType of TYPES) for (const billingStyle of BILLINGS) {
    it(`grid: ${style}/${accountType}/${billingStyle}/$${size / 1000}K composes a valid, correctly-shaped file`, () => {
      const rules = getRmsRules({ sizeKey: numericToSizeKey(size), accountType, billingStyle, accountStyle: style, createdAt: NOW })
      const ops = buildOps({ style, accountType, size, billingStyle, userId: 'PFMDemoOperator', accountId: 'red00000200' })
      const { csv, rowCount } = composeBatch(ops)
      assertCompositeFileValid(csv, rowCount)
      const opsSeen = new Set(csv.split('\n').map(l => l.split(',')[0]))

      if (rules.drawdownMode === 'eod') {
        expect(opsSeen.has('set_ib_auto_liquidate')).toBe(true)
        expect(opsSeen.has('set_ib_multiple_liquidation_criteria')).toBe(true)
        expect(opsSeen.has('reset_auto_liquidate_eod_threshold_value')).toBe(true)
      } else {
        expect(opsSeen.has('set_ib_auto_liquidate')).toBe(false)
        expect(opsSeen.has('reset_auto_liquidate_eod_threshold_value')).toBe(false)
      }

      const rms = csv.split('\n').find(l => l.startsWith('set_rms_account'))!.split(',')
      const expectDD = accountType === 'funded' ? SIZE_CONFIGS[numericToSizeKey(size)].fundedMaxDrawdown : SIZE_CONFIGS[numericToSizeKey(size)].maxDrawdown
      expect(rms[33]).toBe(String(expectDD))

      expect(Number(rms[3])).toBeGreaterThan(rules.contractCapMini * 10)
      expect(Number(rms[4])).toBeGreaterThan(rules.contractCapMini * 10)
      expect(Number(rms[6])).toBeGreaterThan(rules.contractCapMini * 10)

      const eq = csv.split('\n').find(l => l.startsWith('equity_run'))!.split(',')
      expect(eq[5]).toBe(String(size))
    })
  }

  const eodTrio = (csv: string) => {
    const ops = new Set(csv.split('\n').map(l => l.split(',')[0]))
    return ops.has('set_ib_auto_liquidate') && ops.has('set_ib_multiple_liquidation_criteria') && ops.has('reset_auto_liquidate_eod_threshold_value')
  }
  it('PRODUCT Gas (track) funded → trailing, NO EOD trio', () => {
    const csv = composeBatch(buildOps({ style: 'track', accountType: 'funded', size: 100_000, billingStyle: 'standard', userId: 'PFMDemoOperator', accountId: 'redGAS00001' })).csv
    expect(eodTrio(csv)).toBe(false)
  })
  it('PRODUCT Electric (street, non-instant) funded → EOD trio present', () => {
    const csv = composeBatch(buildOps({ style: 'street', accountType: 'funded', size: 100_000, billingStyle: 'standard', userId: 'PFMDemoOperator', accountId: 'redELE00001' })).csv
    expect(eodTrio(csv)).toBe(true)
  })
  it('PRODUCT Diesel (street+instant, post-7/11) funded → trailing, NO EOD trio', () => {
    const csv = composeBatch(buildOps({ style: 'street', accountType: 'funded', size: 100_000, billingStyle: 'instant', createdAt: NOW, userId: 'PFMDemoOperator', accountId: 'redDSL00001' })).csv
    expect(eodTrio(csv)).toBe(false)
  })

  it('Electric eval $50K — print the full EOD composite for eyeball review', () => {
    const ops = buildOps({ style: 'street', accountType: 'evaluation', size: 50_000, userId: 'PFMDemoOperator', accountId: 'red00000149' })
    const { csv } = composeBatch(ops)
    const coreRows = csv.split('\n').filter(l => !l.startsWith('set_rms_product'))
    console.log('\n===== ELECTRIC EVAL $50K (EOD) — core rows (product rows elided) =====\n' + coreRows.join('\n') + '\n')
    expect(coreRows.some(l => l.startsWith('reset_auto_liquidate_eod_threshold_value,,PilotFirm,red00000149,48000'))).toBe(true)
  })
})
