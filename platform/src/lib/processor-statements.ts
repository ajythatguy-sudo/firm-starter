import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'
import type { ParsedMentomStatement } from '@/lib/mentom-statement-parser'

export interface StatementRecord {
  id: string
  processor: string
  period: string
  status: 'preview' | 'confirmed'
  grossSalesCents: number
  salesCount: number
  creditsCents: number
  creditsCount: number
  netSalesCents: number
  discountDueCents: number
  interchangeCents: number
  cardBrandFeesCents: number
  authTxnFeesCents: number
  chargebackFeesCents: number
  prearbFeesCents: number
  masReversalCents: number
  otherFeesCents: number
  totalFeesDueCents: number
  processorCostCents: number
  chargebacksCents: number
  chargebacksCount: number
  reversalsCents: number
  reversalsCount: number
  discountPaidCents: number
  netDepositedCents: number
  amountDeductedCents: number
  adjustmentsCents: number
  reserveFundedCents: number
  reserveReleasedCents: number
  reserveBalanceCents: number
  reserveForfeitedCents: number
  effectiveFeeRate: number
  reconciles: boolean
  sourceFilename: string | null
  warnings: ParsedMentomStatement['warnings']
  confirmedBy: string | null
  confirmedAt: string | null
  importedAt: string | null
}

export interface StatementFinancials {
  period: string

  cardRevenueCents: number

  processorCostCents: number

  chargebackLossCents: number
  chargebackCount: number

  chargebackFeesCents: number
  reserveBalanceCents: number
  reserveForfeitedCents: number
  effectiveFeeRate: number
}

function statementId(processor: string, period: string): string {
  return `${processor}_${period}`
}

export function statementReconciles(parsed: ParsedMentomStatement): boolean {
  const blocking = parsed.warnings.some((w) => w.severity === 'blocking')
  return parsed.reconciliation.ok && !blocking
}

function mapRow(r: any): StatementRecord {
  return {
    id: r.id,
    processor: r.processor,
    period: r.period,
    status: r.status,
    grossSalesCents: Number(r.gross_sales_cents),
    salesCount: Number(r.sales_count),
    creditsCents: Number(r.credits_cents),
    creditsCount: Number(r.credits_count),
    netSalesCents: Number(r.net_sales_cents),
    discountDueCents: Number(r.discount_due_cents),
    interchangeCents: Number(r.interchange_cents),
    cardBrandFeesCents: Number(r.card_brand_fees_cents),
    authTxnFeesCents: Number(r.auth_txn_fees_cents),
    chargebackFeesCents: Number(r.chargeback_fees_cents),
    prearbFeesCents: Number(r.prearb_fees_cents),
    masReversalCents: Number(r.mas_reversal_cents),
    otherFeesCents: Number(r.other_fees_cents),
    totalFeesDueCents: Number(r.total_fees_due_cents),
    processorCostCents: Number(r.processor_cost_cents),
    chargebacksCents: Number(r.chargebacks_cents),
    chargebacksCount: Number(r.chargebacks_count),
    reversalsCents: Number(r.reversals_cents),
    reversalsCount: Number(r.reversals_count),
    discountPaidCents: Number(r.discount_paid_cents),
    netDepositedCents: Number(r.net_deposited_cents),
    amountDeductedCents: Number(r.amount_deducted_cents),
    adjustmentsCents: Number(r.adjustments_cents),
    reserveFundedCents: Number(r.reserve_funded_cents),
    reserveReleasedCents: Number(r.reserve_released_cents),
    reserveBalanceCents: Number(r.reserve_balance_cents),
    reserveForfeitedCents: Number(r.reserve_forfeited_cents),
    effectiveFeeRate: Number(r.effective_fee_rate),
    reconciles: Boolean(r.reconciles),
    sourceFilename: r.source_filename || null,
    warnings: Array.isArray(r.warnings_json) ? r.warnings_json : [],
    confirmedBy: r.confirmed_by || null,
    confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
    importedAt: r.imported_at ? new Date(r.imported_at).toISOString() : null,
  }
}

export async function upsertStatementDraft(
  parsed: ParsedMentomStatement,
  meta: { sourceFilename?: string | null; importedBy?: string | null },
): Promise<StatementRecord> {
  await ensureSchema()
  const id = statementId(parsed.processor, parsed.period)
  const reconciles = statementReconciles(parsed)
  const { rows } = await sql.query(
    `INSERT INTO processor_statements (
       id, processor, period, status,
       gross_sales_cents, sales_count, credits_cents, credits_count, net_sales_cents,
       discount_due_cents, interchange_cents, card_brand_fees_cents, auth_txn_fees_cents,
       chargeback_fees_cents, prearb_fees_cents, mas_reversal_cents, other_fees_cents,
       total_fees_due_cents, processor_cost_cents,
       chargebacks_cents, chargebacks_count, reversals_cents, reversals_count,
       discount_paid_cents, net_deposited_cents, amount_deducted_cents, adjustments_cents,
       reserve_funded_cents, reserve_released_cents, reserve_balance_cents,
       effective_fee_rate, reconciles, source_filename, parsed_json, warnings_json,
       imported_by, imported_at, updated_at
     ) VALUES (
       $1,$2,$3,'preview',
       $4,$5,$6,$7,$8,
       $9,$10,$11,$12,
       $13,$14,$15,$16,
       $17,$18,
       $19,$20,$21,$22,
       $23,$24,$25,$26,
       $27,$28,$29,
       $30,$31,$32,$33::jsonb,$34::jsonb,
       $35, NOW(), NOW()
     )
     ON CONFLICT (processor, period) DO UPDATE SET
       status = 'preview',
       gross_sales_cents = EXCLUDED.gross_sales_cents,
       sales_count = EXCLUDED.sales_count,
       credits_cents = EXCLUDED.credits_cents,
       credits_count = EXCLUDED.credits_count,
       net_sales_cents = EXCLUDED.net_sales_cents,
       discount_due_cents = EXCLUDED.discount_due_cents,
       interchange_cents = EXCLUDED.interchange_cents,
       card_brand_fees_cents = EXCLUDED.card_brand_fees_cents,
       auth_txn_fees_cents = EXCLUDED.auth_txn_fees_cents,
       chargeback_fees_cents = EXCLUDED.chargeback_fees_cents,
       prearb_fees_cents = EXCLUDED.prearb_fees_cents,
       mas_reversal_cents = EXCLUDED.mas_reversal_cents,
       other_fees_cents = EXCLUDED.other_fees_cents,
       total_fees_due_cents = EXCLUDED.total_fees_due_cents,
       processor_cost_cents = EXCLUDED.processor_cost_cents,
       chargebacks_cents = EXCLUDED.chargebacks_cents,
       chargebacks_count = EXCLUDED.chargebacks_count,
       reversals_cents = EXCLUDED.reversals_cents,
       reversals_count = EXCLUDED.reversals_count,
       discount_paid_cents = EXCLUDED.discount_paid_cents,
       net_deposited_cents = EXCLUDED.net_deposited_cents,
       amount_deducted_cents = EXCLUDED.amount_deducted_cents,
       adjustments_cents = EXCLUDED.adjustments_cents,
       reserve_funded_cents = EXCLUDED.reserve_funded_cents,
       reserve_released_cents = EXCLUDED.reserve_released_cents,
       reserve_balance_cents = EXCLUDED.reserve_balance_cents,
       effective_fee_rate = EXCLUDED.effective_fee_rate,
       reconciles = EXCLUDED.reconciles,
       source_filename = EXCLUDED.source_filename,
       parsed_json = EXCLUDED.parsed_json,
       warnings_json = EXCLUDED.warnings_json,
       confirmed_by = NULL,
       confirmed_at = NULL,
       updated_at = NOW()
     RETURNING *`,
    [
      id, parsed.processor, parsed.period,
      parsed.grossSalesCents, parsed.salesCount, parsed.creditsCents, parsed.creditsCount, parsed.netSalesCents,
      parsed.discountDueCents, parsed.fees.interchangeCents, parsed.fees.cardBrandCents, parsed.fees.authTxnCents,
      parsed.fees.chargebackFeesCents, parsed.fees.prearbCents, parsed.fees.masReversalCents, parsed.fees.otherCents,
      parsed.fees.totalFeesDueCents, parsed.processorCostCents,
      parsed.chargebacks.principalNetCents, parsed.chargebacks.count, parsed.chargebacks.reversalsCents, parsed.chargebacks.reversalsCount,
      parsed.discountPaidCents, parsed.netDepositedCents, parsed.amountDeductedCents, parsed.adjustmentsCents,
      parsed.reserve.fundedCents, parsed.reserve.releasedCents, parsed.reserve.balanceCents,
      parsed.effectiveFeeRate, reconciles, meta.sourceFilename ?? null, JSON.stringify(parsed), JSON.stringify(parsed.warnings),
      meta.importedBy ?? null,
    ],
  )
  return mapRow(rows[0])
}

export async function confirmStatement(
  period: string,
  adminId: string,
  processor = 'mentom',
): Promise<{ ok: boolean; reason?: string; record?: StatementRecord }> {
  await ensureSchema()
  const { rows } = await sql.query(
    `UPDATE processor_statements
        SET status = 'confirmed', confirmed_by = $1, confirmed_at = NOW(), updated_at = NOW()
      WHERE processor = $2 AND period = $3 AND reconciles = TRUE
      RETURNING *`,
    [adminId, processor, period],
  )
  if (rows.length === 0) {
    const existing = await getStatement(period, processor)
    if (!existing) return { ok: false, reason: 'not_found' }
    return { ok: false, reason: 'does_not_reconcile', record: existing }
  }
  return { ok: true, record: mapRow(rows[0]) }
}

export async function getStatement(period: string, processor = 'mentom'): Promise<StatementRecord | null> {
  await ensureSchema()
  const { rows } = await sql.query(
    `SELECT * FROM processor_statements WHERE processor = $1 AND period = $2`,
    [processor, period],
  )
  return rows.length ? mapRow(rows[0]) : null
}

export async function listStatements(): Promise<StatementRecord[]> {
  await ensureSchema()
  const { rows } = await sql.query(`SELECT * FROM processor_statements ORDER BY period DESC`)
  return rows.map(mapRow)
}

export async function deleteStatement(period: string, processor = 'mentom'): Promise<boolean> {
  await ensureSchema()
  const { rowCount } = await sql.query(
    `DELETE FROM processor_statements WHERE processor = $1 AND period = $2`,
    [processor, period],
  )
  return (rowCount ?? 0) > 0
}

export async function getConfirmedStatementFinancials(): Promise<Map<string, StatementFinancials>> {
  await ensureSchema()
  const map = new Map<string, StatementFinancials>()
  try {
    const { rows } = await sql.query(
      `SELECT period, net_sales_cents, processor_cost_cents, chargebacks_cents, chargebacks_count,
              chargeback_fees_cents, reserve_balance_cents, reserve_forfeited_cents, effective_fee_rate
         FROM processor_statements
        WHERE status = 'confirmed' AND processor = 'mentom'`,
    )
    for (const r of rows) {
      map.set(r.period, {
        period: r.period,
        cardRevenueCents: Number(r.net_sales_cents),
        processorCostCents: Number(r.processor_cost_cents),
        chargebackLossCents: Number(r.chargebacks_cents),
        chargebackCount: Number(r.chargebacks_count),
        chargebackFeesCents: Number(r.chargeback_fees_cents),
        reserveBalanceCents: Number(r.reserve_balance_cents),
        reserveForfeitedCents: Number(r.reserve_forfeited_cents),
        effectiveFeeRate: Number(r.effective_fee_rate),
      })
    }
  } catch {

  }
  return map
}

export async function getLatestConfirmedEffectiveRate(): Promise<number | null> {
  await ensureSchema()
  try {
    const { rows } = await sql.query(
      `SELECT effective_fee_rate FROM processor_statements
        WHERE status = 'confirmed' AND processor = 'mentom' AND effective_fee_rate > 0
        ORDER BY period DESC LIMIT 1`,
    )
    return rows.length ? Number(rows[0].effective_fee_rate) : null
  } catch {
    return null
  }
}
