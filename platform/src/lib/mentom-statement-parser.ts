export type ParseWarningSeverity = 'blocking' | 'warn'

export interface ParseWarning {
  code: string
  field: string

  line?: number
  severity: ParseWarningSeverity
}

export interface MentomFeeBreakdown {
  interchangeCents: number
  cardBrandCents: number
  authTxnCents: number
  otherCents: number
  totalFeesDueCents: number

  chargebackFeesCents: number
  prearbCents: number
  masReversalCents: number
}

export interface MentomChargebacks {

  principalNetCents: number

  count: number

  reversalsCents: number

  reversalsCount: number

  feesCents: number
}

export interface MentomReserve {
  fundedCents: number
  releasedCents: number

  balanceCents: number
}

export interface StatementReconciliationCheck {
  name: string
  ok: boolean
  detail: string
}

export interface ParsedMentomStatement {
  processor: 'mentom'

  period: string
  grossSalesCents: number
  salesCount: number
  creditsCents: number
  creditsCount: number
  netSalesCents: number
  discountDueCents: number
  discountPaidCents: number
  fees: MentomFeeBreakdown
  processorCostCents: number
  chargebacks: MentomChargebacks
  netDepositedCents: number
  amountDeductedCents: number
  adjustmentsCents: number
  reserve: MentomReserve

  effectiveFeeRate: number
  warnings: ParseWarning[]
  reconciliation: { ok: boolean; checks: StatementReconciliationCheck[] }
}

const CENT = 1

function isMoneyToken(t: string): boolean {
  return /^-?\d*\.\d{2}$/.test(t.replace(/,/g, ''))
}

function isIntToken(t: string): boolean {
  return /^\d+$/.test(t.replace(/,/g, ''))
}

export function moneyToCents(token: string): number | null {
  const t = (token || '').trim().replace(/,/g, '')
  if (!/^-?\d*\.\d{2}$/.test(t)) return null
  return Math.round(parseFloat(t) * 100)
}

function intOf(token: string): number {
  return parseInt((token || '').replace(/,/g, ''), 10) || 0
}

export function parseMentomStatementText(text: string): ParsedMentomStatement {
  const rawLines = (text || '').split(/\r?\n/)

  const lines: Array<{ t: string; ln: number }> = []
  rawLines.forEach((r, i) => {
    for (const cell of r.split('\t')) {
      const t = cell.trim()
      if (t.length > 0) lines.push({ t, ln: i + 1 })
    }
  })
  const L = lines.map((x) => x.t)

  const warnings: ParseWarning[] = []
  const warn = (code: string, field: string, severity: ParseWarningSeverity, line?: number) =>
    warnings.push({ code, field, severity, line })

  const idxExact = (label: string, from = 0): number => {
    for (let i = from; i < L.length; i++) if (L[i] === label) return i
    return -1
  }
  const idxIncludes = (sub: string, from = 0): number => {
    for (let i = from; i < L.length; i++) if (L[i].includes(sub)) return i
    return -1
  }

  const tokensAfter = (idx: number, n: number): string[] =>
    idx < 0 ? [] : L.slice(idx + 1, idx + 1 + n)

  const firstMoneyAfter = (idx: number, span = 6): number | null => {
    if (idx < 0) return null
    for (let i = idx + 1; i <= idx + span && i < L.length; i++) {
      const c = moneyToCents(L[i])
      if (c !== null) return c
    }
    return null
  }

  const nthMoneyAfter = (idx: number, nth: number, span = 6): number | null => {
    if (idx < 0) return null
    let seen = 0
    for (let i = idx + 1; i <= idx + span && i < L.length; i++) {
      const c = moneyToCents(L[i])
      if (c !== null) {
        seen++
        if (seen === nth) return c
      }
    }
    return null
  }

  let period = ''
  const pmIdx = idxExact('Processing Month:')
  if (pmIdx >= 0) {
    const mmYy = (L[pmIdx + 1] || '').trim()
    const m = mmYy.match(/^(\d{2})-(\d{2})$/)
    if (m) period = `20${m[2]}-${m[1]}`
  }
  if (!period) warn('PERIOD_MISSING', 'period', 'blocking', lines[pmIdx]?.ln)

  const starIdx = idxExact('**')
  const ps = tokensAfter(starIdx, 7)
  const salesCount = intOf(ps[0])
  const grossSalesCents = moneyToCents(ps[1] ?? '') ?? 0
  const creditsCount = intOf(ps[2])
  const creditsCents = moneyToCents(ps[3] ?? '') ?? 0
  const planNetSalesCents = moneyToCents(ps[4] ?? '') ?? 0
  const planDiscountDueCents = moneyToCents(ps[6] ?? '') ?? 0
  if (starIdx < 0) warn('PLAN_SUMMARY_MISSING', 'grossSales', 'blocking')

  const depIdx = idxExact('Deposit Totals')
  const dep = tokensAfter(depIdx, 5)
  const discountPaidCents = moneyToCents(dep[3] ?? '') ?? 0
  const netDepositedCents = moneyToCents(dep[4] ?? '') ?? 0
  if (depIdx < 0) warn('DEPOSIT_TOTALS_MISSING', 'netDeposited', 'blocking')

  const adjIdx = idxExact('Adjustment Totals')
  const adjustmentsCents = adjIdx >= 0 ? (moneyToCents(tokensAfter(adjIdx, 5)[1] ?? '') ?? 0) : 0

  let cbPrincipalC = 0
  let cbCountC = 0
  let cbReversalsB = 0
  let cbCountB = 0
  const cbStart = idxExact('Chargebacks')
  const cbTotalsIdx = idxExact('Chargeback Totals')
  if (cbStart >= 0 && cbTotalsIdx > cbStart) {
    for (let i = cbStart + 1; i < cbTotalsIdx; i++) {
      if (L[i] === 'C' || L[i] === 'B') {

        const amt = firstMoneyAfter(i, 5)
        if (amt !== null) {
          if (L[i] === 'C') {
            cbPrincipalC += amt
            cbCountC++
          } else {
            cbReversalsB += amt
            cbCountB++
          }
        }
      }
    }
  }

  let cbPrincipalNetCents = 0
  let cbFeesCents = 0
  let cbBlockCount = 0
  if (cbTotalsIdx >= 0) {
    const ct = tokensAfter(cbTotalsIdx, 5)
    cbBlockCount = intOf(ct[0])
    cbPrincipalNetCents = moneyToCents(ct[1] ?? '') ?? 0
    cbFeesCents = moneyToCents(ct[3] ?? '') ?? 0
  }

  if (cbStart >= 0 && cbTotalsIdx < 0) {
    warn('CHARGEBACK_TOTALS_MISSING', 'chargebacks', 'blocking', lines[cbStart]?.ln)
  }

  if (cbStart >= 0 && cbTotalsIdx >= 0 && cbCountC + cbCountB === 0) {
    warn('CHARGEBACK_ROWS_MISSING', 'chargebacks', 'blocking', lines[cbStart]?.ln)
  }

  let reserveFundedCents = 0
  let reserveReleasedCents = 0
  let reserveBalanceCents = 0
  const reserveHdr = idxExact('Reserve Funding - Summary')
  if (reserveHdr >= 0) {
    const rTotals = idxExact('Totals', reserveHdr)
    if (rTotals >= 0) {
      const rv = tokensAfter(rTotals, 3)
      reserveFundedCents = moneyToCents(rv[0] ?? '') ?? 0
      reserveReleasedCents = moneyToCents(rv[1] ?? '') ?? 0
      reserveBalanceCents = moneyToCents(rv[2] ?? '') ?? 0
    }
  }

  const interchangeCents = firstMoneyAfter(idxExact('Total Interchange Fees')) ?? 0
  const cardBrandCents = firstMoneyAfter(idxIncludes('Total Card Brand Fees')) ?? 0
  const authTxnCents = firstMoneyAfter(idxIncludes('Total Transaction & Authorization Fees')) ?? 0
  const otherFeesCents = firstMoneyAfter(idxIncludes('Total Other Fees')) ?? 0
  const totalFeesDueCents = firstMoneyAfter(idxIncludes('Total Fees Due')) ?? 0
  const discountDueCents = (firstMoneyAfter(idxExact('Discount Due')) ?? planDiscountDueCents) || 0
  const amountDeductedCents = firstMoneyAfter(idxExact('Amount Deducted')) ?? 0

  const prearbIdx = idxIncludes('Pre-Arbitration Fee')
  const prearbCents = prearbIdx >= 0 ? (nthMoneyAfter(prearbIdx, 2) ?? 0) : 0
  const masIdx = idxIncludes('MAS Reversal')
  const masReversalCents = masIdx >= 0 ? (nthMoneyAfter(masIdx, 2) ?? 0) : 0

  const netFeesDueIdx = idxExact('Net Fees Due')
  const netDiscountDueIdx = idxExact('Net Discount Due')
  const netFeesDueCents = firstMoneyAfter(netFeesDueIdx) ?? 0
  const netDiscountDueCents = firstMoneyAfter(netDiscountDueIdx) ?? 0

  const netSalesCents = grossSalesCents - creditsCents
  const processorCostCents = discountDueCents + totalFeesDueCents
  const rateNumerator = discountDueCents + interchangeCents + cardBrandCents + (authTxnCents - cbFeesCents)
  const effectiveFeeRate = grossSalesCents > 0 ? rateNumerator / grossSalesCents : 0

  const checks: StatementReconciliationCheck[] = []
  const near = (a: number, b: number, tol = CENT) => Math.abs(a - b) <= tol

  const feeSum = interchangeCents + cardBrandCents + authTxnCents + otherFeesCents
  checks.push({
    name: 'fee_buckets_sum_to_total',
    ok: near(feeSum, totalFeesDueCents),
    detail: `interchange+cardBrand+auth+other=${feeSum} vs totalFeesDue=${totalFeesDueCents}`,
  })

  checks.push({
    name: 'net_deposited_identity',
    ok: near(netDepositedCents, grossSalesCents - creditsCents - discountPaidCents),
    detail: `settled=${netDepositedCents} vs gross-credits-discountPaid=${grossSalesCents - creditsCents - discountPaidCents}`,
  })

  if (cbTotalsIdx >= 0) {
    checks.push({
      name: 'chargeback_rows_net_to_total',
      ok: near(cbPrincipalC - cbReversalsB, cbPrincipalNetCents),
      detail: `sum(C)-sum(B)=${cbPrincipalC - cbReversalsB} vs ChargebackTotals=${cbPrincipalNetCents}`,
    })
    checks.push({
      name: 'chargeback_block_count',
      ok: cbBlockCount === cbCountC + cbCountB,
      detail: `blockCount=${cbBlockCount} vs C+B=${cbCountC + cbCountB}`,
    })
  }

  checks.push({
    name: 'plan_summary_net_sales',
    ok: near(planNetSalesCents, netSalesCents),
    detail: `planNet=${planNetSalesCents} vs gross-credits=${netSalesCents}`,
  })

  if (netFeesDueIdx >= 0 || netDiscountDueIdx >= 0) {
    checks.push({
      name: 'amount_deducted_identity',
      ok: near(amountDeductedCents, netFeesDueCents + netDiscountDueCents),
      detail: `amountDeducted=${amountDeductedCents} vs netFeesDue+netDiscountDue=${netFeesDueCents + netDiscountDueCents}`,
    })
  }

  for (const c of checks) {
    if (!c.ok) warn(`RECON_FAIL:${c.name}`, c.name, 'blocking')
  }

  const KNOWN_TOTALS = new Set(['Deposit Totals', 'Chargeback Totals', 'Adjustment Totals', 'Totals'])
  for (let i = 0; i < L.length; i++) {
    if (/(^|\s)Totals$/.test(L[i]) && !KNOWN_TOTALS.has(L[i])) {
      const v = firstMoneyAfter(i, 3)
      if (v && v !== 0) warn('UNRECOGNIZED_TOTALS_BLOCK', L[i], 'blocking', lines[i]?.ln)
    }
  }

  if (grossSalesCents <= 0) warn('GROSS_ZERO', 'grossSales', 'blocking')
  if (totalFeesDueCents <= 0) warn('TOTAL_FEES_ZERO', 'totalFeesDue', 'blocking')

  const reconciliationOk = checks.every((c) => c.ok)

  return {
    processor: 'mentom',
    period,
    grossSalesCents,
    salesCount,
    creditsCents,
    creditsCount,
    netSalesCents,
    discountDueCents,
    discountPaidCents,
    fees: {
      interchangeCents,
      cardBrandCents,
      authTxnCents,
      otherCents: otherFeesCents,
      totalFeesDueCents,
      chargebackFeesCents: cbFeesCents,
      prearbCents,
      masReversalCents,
    },
    processorCostCents,
    chargebacks: {
      principalNetCents: cbPrincipalNetCents,
      count: cbCountC,
      reversalsCents: cbReversalsB,
      reversalsCount: cbCountB,
      feesCents: cbFeesCents,
    },
    netDepositedCents,
    amountDeductedCents,
    adjustmentsCents,
    reserve: {
      fundedCents: reserveFundedCents,
      releasedCents: reserveReleasedCents,
      balanceCents: reserveBalanceCents,
    },
    effectiveFeeRate,
    warnings,
    reconciliation: { ok: reconciliationOk, checks },
  }
}
