import { sql } from '@vercel/postgres'
import { ensureSchema, setUserPurchaseBlock, getPaymentByOrderId, clawbackCommission } from '@/lib/db'
import { getTransactionDetails } from '@/lib/authnet'
import { lockUsersForReview } from '@/lib/fraud-lock'

const DATE_WINDOW_DAYS = 14

export type MatchStatus = 'matched' | 'ambiguous' | 'unmatched'

export interface ChargebackMatch {
  familyId: string
  caseNumber: string
  last4: string
  amountCents: number
  transactionDate: string | null
  chargebackDate: string | null
  caseStatus: string
  status: MatchStatus
  matchedOrderId: string | null
  matchedEmail: string | null
  matchedUserId: string | null
  candidateUserCount: number
  flagged: boolean
}

export interface MatchRunResult {
  applied: boolean
  totalFamilies: number
  matched: number
  ambiguous: number
  unmatched: number
  usersFlagged: number
  authnetLookups: number
  matches: ChargebackMatch[]
}

interface OrderRow {
  id: string
  transId: string
  amountCents: number
  createdMs: number
  userId: string | null
  email: string | null
}

function last4Of(masked: string | null): string {
  const d = (masked || '').replace(/\D/g, '')
  return d.length >= 4 ? d.slice(-4) : ''
}

export async function matchAndFlagChargebacks(opts: {
  apply: boolean
  actor: string
  onlyUnmatched?: boolean
}): Promise<MatchRunResult> {
  await ensureSchema()

  const { rows: cbRows } = await sql.query(
    `SELECT family_id, case_number, cardholder_masked, original_amount_cents,
            amount_cents, transaction_date, chargeback_date, case_status,
            matched_order_id, matched_email
       FROM chargebacks
      ${opts.onlyUnmatched ? 'WHERE matched_order_id IS NULL' : ''}`,
  )

  const { rows: ordRows } = await sql.query(
    `SELECT id, authnet_trans_id, amount_usd, created_at, user_id,
            COALESCE(email, guest_email) AS email
       FROM instasettle_orders
      WHERE status = 'completed' AND authnet_trans_id IS NOT NULL`,
  )
  const orders: OrderRow[] = ordRows.map((o: any) => ({
    id: o.id,
    transId: o.authnet_trans_id,
    amountCents: Math.round(Number(o.amount_usd) * 100),
    createdMs: new Date(o.created_at).getTime(),
    userId: o.user_id ?? null,
    email: o.email ?? null,
  }))

  const byAmount = new Map<number, OrderRow[]>()
  for (const o of orders) {
    if (!byAmount.has(o.amountCents)) byAmount.set(o.amountCents, [])
    byAmount.get(o.amountCents)!.push(o)
  }

  const cardCache = new Map<string, string | null>()
  let authnetLookups = 0
  async function cardLast4(transId: string): Promise<string | null> {
    if (cardCache.has(transId)) return cardCache.get(transId)!
    let val: string | null = null
    try {
      authnetLookups++
      val = (await getTransactionDetails(transId)).cardLast4 ?? null
    } catch {
      val = null
    }
    cardCache.set(transId, val)
    return val
  }

  const windowMs = DATE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const matches: ChargebackMatch[] = []
  let usersFlagged = 0

  const matchedUserIdsToLock = new Set<string>()

  for (const cb of cbRows) {
    const last4 = last4Of(cb.cardholder_masked)

    const amountCents = Math.abs(Number(cb.original_amount_cents) || Number(cb.amount_cents) || 0)
    const txDate = cb.transaction_date ? new Date(cb.transaction_date).getTime() : null

    const rec: ChargebackMatch = {
      familyId: cb.family_id,
      caseNumber: cb.case_number || '',
      last4,
      amountCents,
      transactionDate: cb.transaction_date ? String(cb.transaction_date).slice(0, 10) : null,
      chargebackDate: cb.chargeback_date ? String(cb.chargeback_date).slice(0, 10) : null,
      caseStatus: cb.case_status || '',
      status: 'unmatched',
      matchedOrderId: null,
      matchedEmail: null,
      matchedUserId: null,
      candidateUserCount: 0,
      flagged: false,
    }

    if (!last4 || !amountCents) {
      matches.push(rec)
      continue
    }

    const amountCandidates = (byAmount.get(amountCents) || []).filter(o =>
      txDate == null ? true : Math.abs(o.createdMs - txDate) <= windowMs,
    )
    const confirmed: OrderRow[] = []
    for (const o of amountCandidates) {
      const c = await cardLast4(o.transId)
      if (c && c === last4) confirmed.push(o)
    }

    const distinctUsers = new Set(confirmed.map(o => o.userId || `email:${o.email}`))
    rec.candidateUserCount = distinctUsers.size

    if (confirmed.length === 0) {
      rec.status = 'unmatched'
    } else if (distinctUsers.size > 1) {
      rec.status = 'ambiguous'
    } else {

      confirmed.sort((a, b) =>
        txDate == null ? 0 : Math.abs(a.createdMs - txDate) - Math.abs(b.createdMs - txDate),
      )
      const hit = confirmed[0]
      rec.status = 'matched'
      rec.matchedOrderId = hit.id
      rec.matchedEmail = hit.email
      rec.matchedUserId = hit.userId

      if (opts.apply) {
        await sql.query(
          `UPDATE chargebacks
              SET matched_order_id = $1, matched_email = $2, updated_at = NOW()
            WHERE family_id = $3`,
          [hit.id, hit.email, cb.family_id],
        )

        try {
          const pay = await getPaymentByOrderId(hit.id)
          if (pay) {
            await clawbackCommission(pay.id, `Chargeback (Mentom case ${rec.caseNumber || cb.family_id})`)
          } else {

            console.warn(`[chargeback] order ${hit.id} (case ${rec.caseNumber || cb.family_id}) — no payment row found, cannot claw back commission`)
          }
        } catch (e: any) {
          console.error('[chargeback] commission clawback failed for order', hit.id, ':', e?.message)
        }

        if (hit.userId) {
          await setUserPurchaseBlock(hit.userId, {
            reason: `Chargeback (Mentom case ${rec.caseNumber || cb.family_id}) — auto-flag ${opts.actor}`,
            blockedBy: opts.actor,
          })
          rec.flagged = true
          usersFlagged++

          matchedUserIdsToLock.add(hit.userId)
        }
      }
    }

    matches.push(rec)
  }

  if (opts.apply && matchedUserIdsToLock.size > 0) {
    try {
      await lockUsersForReview(Array.from(matchedUserIdsToLock), {
        reason: 'chargeback',
        actor: 'system:chargeback-import',
      })
    } catch (lockErr: any) {
      console.error('[chargeback] fraud auto-lock failed (non-fatal):', lockErr?.message)
    }
  }

  return {
    applied: opts.apply,
    totalFamilies: cbRows.length,
    matched: matches.filter(m => m.status === 'matched').length,
    ambiguous: matches.filter(m => m.status === 'ambiguous').length,
    unmatched: matches.filter(m => m.status === 'unmatched').length,
    usersFlagged,
    authnetLookups,
    matches,
  }
}
