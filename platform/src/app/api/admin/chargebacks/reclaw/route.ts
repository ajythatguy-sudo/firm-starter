import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/require-admin'
import { ensureSchema, getPaymentByOrderId, clawbackCommission } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    await ensureSchema()

    const { rows: cbRows } = await sql.query(
      `SELECT family_id, case_number, matched_order_id
         FROM chargebacks
        WHERE matched_order_id IS NOT NULL
        ORDER BY family_id`,
    )

    let processed = 0
    let clawedBack = 0
    let alreadyClawed = 0
    let noPaymentRow = 0
    let noCommission = 0
    let errors = 0
    const missedPaid: Array<{
      familyId: string
      caseNumber: string
      orderId: string
      commissionId: string
      affiliateUserId: string | null
      amount: number
      commissionType: 'direct' | 'override'
    }> = []

    for (const cb of cbRows) {
      processed++
      const orderId = cb.matched_order_id as string
      try {
        const pay = await getPaymentByOrderId(orderId)
        if (!pay) {

          noPaymentRow++
          console.warn(`[chargebacks/reclaw] order ${orderId} (case ${cb.case_number || cb.family_id}) — no payment row found, cannot claw back commission`)
          continue
        }
        const res = await clawbackCommission(pay.id, `Chargeback reclaw (Mentom case ${cb.case_number || cb.family_id})`)
        for (const m of res.missedPaid) {
          missedPaid.push({
            familyId: cb.family_id,
            caseNumber: cb.case_number || '',
            orderId,
            commissionId: m.commissionId,
            affiliateUserId: m.affiliateUserId,
            amount: m.amount,
            commissionType: m.commissionType,
          })
        }
        if (res.clawedBack > 0 || res.overridesClawedBack > 0) {
          clawedBack++
        } else if (res.alreadyClawedBack > 0) {
          alreadyClawed++
        } else if (res.missedPaid.length === 0) {

          noCommission++
        }
      } catch (e: any) {
        errors++
        console.error(`[chargebacks/reclaw] clawback failed for order ${orderId}:`, e?.message)
      }
    }

    return NextResponse.json({
      processed,
      clawedBack,
      alreadyClawed,
      noPaymentRow,
      noCommission,
      errors,
      missedPaid,
    })
  } catch (err: any) {
    console.error('[chargebacks/reclaw] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to run historical clawback' }, { status: 500 })
  }
}
