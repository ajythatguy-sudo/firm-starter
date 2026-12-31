import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'

export interface ChargebackStage {
  responseDue: string | null
  chargebackDate: string | null
  transactionDate: string | null
  originalAmountCents: number
  amountCents: number
  caseType: string
  caseStatus: string
  caseNumber: string
  reasonCode: string
  reasonDesc: string
}

export interface ChargebackFamily {
  familyId: string
  cardholderMasked: string
  acquirerRef: string
  authCode: string
  originalAmountCents: number

  amountCents: number
  caseType: string
  caseStatus: string
  caseNumber: string
  reasonCode: string
  reasonDesc: string
  responseDueDate: string | null
  transactionDate: string | null
  chargebackDate: string | null
  period: string | null
  stages: ChargebackStage[]
}

export interface ParsedChargebacks {
  families: ChargebackFamily[]
  rowCount: number
  familyCount: number
  warnings: string[]
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"'
          i++
        } else inQuotes = false
      } else field += c
    } else if (c === '"') {
      inQuotes = true
    } else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export function csvMoneyToCents(token: string): number {
  const t = (token || '').trim().replace(/[$,]/g, '')
  if (!/^-?\d*\.?\d+$/.test(t)) return 0
  return Math.round(parseFloat(t) * 100)
}

export function csvDateToIso(token: string): string | null {
  const m = (token || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/)
  if (!m) return null
  const [, mo, da, yy] = m
  return `20${yy}-${mo.padStart(2, '0')}-${da.padStart(2, '0')}`
}

export function isLuhnValid(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false
  let sum = 0
  let dbl = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (dbl) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    dbl = !dbl
  }
  return sum % 10 === 0
}

export function looksLikeFullPan(value: string): boolean {

  const digits = (value || '').replace(/\D/g, '')
  return /^\d{12,19}$/.test(digits) && isLuhnValid(digits)
}

function splitReason(reason: string): { code: string; desc: string } {
  const idx = (reason || '').indexOf(' - ')
  if (idx === -1) return { code: '', desc: (reason || '').trim() }
  return { code: reason.slice(0, idx).trim(), desc: reason.slice(idx + 3).trim() }
}

const COL = {
  responseDue: 0,
  chargebackDate: 1,
  transactionDate: 2,
  originalAmount: 3,
  caseType: 4,
  amount: 6,
  cardholder: 7,
  acquirerRef: 8,
  reason: 9,
  caseNumber: 10,
  familyId: 12,
  authCode: 13,
  caseStatus: 14,
} as const

export function parseChargebacksCsv(csvText: string): ParsedChargebacks {
  const warnings: string[] = []
  const rows = parseCsvRows(csvText)
  const headerIdx = rows.findIndex((r) => (r[0] || '').trim() === 'Response Due')
  if (headerIdx === -1) {
    return { families: [], rowCount: 0, familyCount: 0, warnings: ['header row "Response Due" not found'] }
  }
  const dataRows = rows.slice(headerIdx + 1).filter((r) => (r[COL.familyId] || '').trim().length > 0)

  const byFamily = new Map<string, ChargebackStage[]>()
  const families = new Map<string, { cardholder: string; acquirerRef: string; authCode: string }>()

  for (const r of dataRows) {
    const familyId = (r[COL.familyId] || '').trim()
    const cardholderRaw = (r[COL.cardholder] || '').trim()
    if (looksLikeFullPan(cardholderRaw)) {

      warnings.push(`family ${familyId}: cardholder field rejected (looks like a full PAN)`)
    }
    const reason = splitReason(r[COL.reason] || '')
    const stage: ChargebackStage = {
      responseDue: csvDateToIso(r[COL.responseDue] || ''),
      chargebackDate: csvDateToIso(r[COL.chargebackDate] || ''),
      transactionDate: csvDateToIso(r[COL.transactionDate] || ''),
      originalAmountCents: csvMoneyToCents(r[COL.originalAmount] || ''),
      amountCents: csvMoneyToCents(r[COL.amount] || ''),
      caseType: (r[COL.caseType] || '').trim(),
      caseStatus: (r[COL.caseStatus] || '').trim(),
      caseNumber: (r[COL.caseNumber] || '').trim(),
      reasonCode: reason.code,
      reasonDesc: reason.desc,
    }
    if (!byFamily.has(familyId)) byFamily.set(familyId, [])
    byFamily.get(familyId)!.push(stage)
    if (!families.has(familyId)) {
      families.set(familyId, {
        cardholder: looksLikeFullPan(cardholderRaw) ? '' : cardholderRaw,
        acquirerRef: (r[COL.acquirerRef] || '').trim(),
        authCode: (r[COL.authCode] || '').trim(),
      })
    }
  }

  const result: ChargebackFamily[] = []

  for (const [familyId, stages] of Array.from(byFamily.entries())) {

    const sorted = [...stages].sort((a, b) => {
      const ad = a.chargebackDate || ''
      const bd = b.chargebackDate || ''
      if (ad !== bd) return ad < bd ? 1 : -1
      return (a.responseDue || '') < (b.responseDue || '') ? 1 : -1
    })
    const latest = sorted[0]
    const meta = families.get(familyId)!
    const period = latest.chargebackDate ? latest.chargebackDate.slice(0, 7) : null
    result.push({
      familyId,
      cardholderMasked: meta.cardholder,
      acquirerRef: meta.acquirerRef,
      authCode: meta.authCode,
      originalAmountCents: latest.originalAmountCents,
      amountCents: latest.amountCents,
      caseType: latest.caseType,
      caseStatus: latest.caseStatus,
      caseNumber: latest.caseNumber,
      reasonCode: latest.reasonCode,
      reasonDesc: latest.reasonDesc,
      responseDueDate: latest.responseDue,
      transactionDate: latest.transactionDate,
      chargebackDate: latest.chargebackDate,
      period,
      stages: sorted,
    })
  }

  return { families: result, rowCount: dataRows.length, familyCount: result.length, warnings }
}

export async function upsertChargebacks(families: ChargebackFamily[]): Promise<{ upserted: number }> {
  await ensureSchema()
  let upserted = 0
  for (const f of families) {
    if (looksLikeFullPan(f.cardholderMasked)) continue
    const id = `mentom_cb_${f.familyId}`
    await sql.query(
      `INSERT INTO chargebacks (
         id, family_id, case_number, acquirer_ref, auth_code, cardholder_masked,
         original_amount_cents, amount_cents, reason_code, reason_desc,
         case_type, case_status, transaction_date, chargeback_date, response_due_date,
         period, stages_json, first_seen_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb, NOW(), NOW()
       )
       ON CONFLICT (family_id) DO UPDATE SET
         case_number = EXCLUDED.case_number,
         acquirer_ref = EXCLUDED.acquirer_ref,
         auth_code = EXCLUDED.auth_code,
         cardholder_masked = EXCLUDED.cardholder_masked,
         original_amount_cents = EXCLUDED.original_amount_cents,
         amount_cents = EXCLUDED.amount_cents,
         reason_code = EXCLUDED.reason_code,
         reason_desc = EXCLUDED.reason_desc,
         case_type = EXCLUDED.case_type,
         case_status = EXCLUDED.case_status,
         transaction_date = EXCLUDED.transaction_date,
         chargeback_date = EXCLUDED.chargeback_date,
         response_due_date = EXCLUDED.response_due_date,
         period = EXCLUDED.period,
         stages_json = EXCLUDED.stages_json,
         updated_at = NOW()`,
      [
        id, f.familyId, f.caseNumber || null, f.acquirerRef || null, f.authCode || null,
        f.cardholderMasked || null, f.originalAmountCents, f.amountCents, f.reasonCode || null,
        f.reasonDesc || null, f.caseType || null, f.caseStatus || null,
        f.transactionDate, f.chargebackDate, f.responseDueDate, f.period,
        JSON.stringify(f.stages),
      ],
    )
    upserted++
  }
  return { upserted }
}

export interface ChargebackRow extends ChargebackFamily {
  matchedOrderId: string | null
  matchedEmail: string | null

  matchedBlocked: boolean
}

export async function getChargebacks(filters?: {
  period?: string
  status?: string
}): Promise<{ rows: ChargebackRow[] }> {
  await ensureSchema()
  const clauses: string[] = []
  const params: any[] = []
  if (filters?.period) {
    params.push(filters.period)
    clauses.push(`period = $${params.length}`)
  }
  if (filters?.status) {
    params.push(filters.status)
    clauses.push(`case_status = $${params.length}`)
  }
  const where = clauses.length ? `WHERE ${clauses.map(c => `c.${c}`).join(' AND ')}` : ''

  const { rows } = await sql.query(
    `SELECT c.*, COALESCE(u.purchase_blocked, FALSE) AS matched_blocked
       FROM chargebacks c
       LEFT JOIN instasettle_orders o ON o.id = c.matched_order_id
       LEFT JOIN users u ON u.id = o.user_id
       ${where}
      ORDER BY c.chargeback_date DESC NULLS LAST, c.response_due_date ASC NULLS LAST`,
    params,
  )
  return {
    rows: rows.map((r: any) => ({
      familyId: r.family_id,
      cardholderMasked: r.cardholder_masked || '',
      acquirerRef: r.acquirer_ref || '',
      authCode: r.auth_code || '',
      originalAmountCents: Number(r.original_amount_cents),
      amountCents: Number(r.amount_cents),
      caseType: r.case_type || '',
      caseStatus: r.case_status || '',
      caseNumber: r.case_number || '',
      reasonCode: r.reason_code || '',
      reasonDesc: r.reason_desc || '',
      responseDueDate: r.response_due_date ? String(r.response_due_date).slice(0, 10) : null,
      transactionDate: r.transaction_date ? String(r.transaction_date).slice(0, 10) : null,
      chargebackDate: r.chargeback_date ? String(r.chargeback_date).slice(0, 10) : null,
      period: r.period || null,
      stages: Array.isArray(r.stages_json) ? r.stages_json : [],
      matchedOrderId: r.matched_order_id || null,
      matchedEmail: r.matched_email || null,
      matchedBlocked: r.matched_blocked === true,
    })),
  }
}

export interface DisputeDeadlineRow {
  familyId: string
  caseNumber: string
  caseStatus: string
  reasonCode: string
  reasonDesc: string
  originalAmountCents: number

  responseDueDate: string

  daysLeft: number
  matchedEmail: string | null
}

export async function getDisputesNeedingResponse(withinDays = 3): Promise<DisputeDeadlineRow[]> {
  await ensureSchema()

  const { rows } = await sql.query(
    `SELECT c.family_id, c.case_number, c.case_status, c.reason_code, c.reason_desc,
            c.original_amount_cents,
            to_char(c.response_due_date, 'YYYY-MM-DD') AS response_due_iso,
            (c.response_due_date - CURRENT_DATE) AS days_left,
            COALESCE(c.matched_email, u.email) AS matched_email
       FROM chargebacks c
       LEFT JOIN instasettle_orders o ON o.id = c.matched_order_id
       LEFT JOIN users u ON u.id = o.user_id
      WHERE c.response_due_date IS NOT NULL
        AND c.response_due_date <= CURRENT_DATE + $1::int
        AND COALESCE(c.case_status, '') NOT ILIKE 'response submitted'
        AND COALESCE(c.case_status, '') NOT ILIKE '%resolved%'
        AND COALESCE(c.case_type, '') NOT ILIKE '%resolved%'
      ORDER BY c.response_due_date ASC`,
    [withinDays],
  )
  return rows.map((r: any) => ({
    familyId: r.family_id,
    caseNumber: r.case_number || '',
    caseStatus: r.case_status || '',
    reasonCode: r.reason_code || '',
    reasonDesc: r.reason_desc || '',
    originalAmountCents: Number(r.original_amount_cents),
    responseDueDate: r.response_due_iso,
    daysLeft: Number(r.days_left),
    matchedEmail: r.matched_email || null,
  }))
}

export async function getProvisionalChargebackEstimate(period: string): Promise<{
  count: number
  principalCents: number
}> {
  await ensureSchema()
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(ABS(original_amount_cents)), 0)::bigint AS principal
         FROM chargebacks
        WHERE period = $1`,
      [period],
    )
    return { count: Number(rows[0]?.cnt) || 0, principalCents: Number(rows[0]?.principal) || 0 }
  } catch {
    return { count: 0, principalCents: 0 }
  }
}
