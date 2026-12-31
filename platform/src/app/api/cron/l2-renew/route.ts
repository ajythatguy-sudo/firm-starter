import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  getL2RenewalDueUsers,
  getL2ExpiredUsers,
  createPayment,
} from '@/lib/db'
import {
  chargeL2Renewal,
  recordL2Active,
  deactivateL2ForUser,
  incrementL2RenewalFailure,
  L2_PRICE_USD,
} from '@/lib/l2-billing'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const MAX_RENEWAL_FAILURES_BEFORE_CUTOFF = 4

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  let renewed = 0
  let renewalFailed = 0
  let renewalTotalUsd = 0
  let expired = 0
  let expirySkipped = 0
  const errors: Array<{ userId: string; phase: 'renew' | 'expire'; reason: string }> = []

  if (SALES_DISABLED) {
    console.warn('[L2-Renew] sales shutdown active — renewal charges skipped')
  } else {
    try {
      const dueUsers = await getL2RenewalDueUsers(2)
      for (const user of dueUsers) {
        try {
          const { transId, refId } = await chargeL2Renewal(user)
          await recordL2Active({ userId: user.id })
          renewed++
          renewalTotalUsd += 50

          await createPayment({
            oderId: refId,
            userId: user.id,
            amount: Math.round(L2_PRICE_USD * 100),
            currency: 'usd',
            status: 'succeeded',
            paymentType: 'l2_subscription',
          }).catch(err => console.error(`[L2-Renew] createPayment (non-fatal) for ${user.id}:`, err?.message))
          console.log("[L2-Renew] charged user [l2-renew/route.ts:56]")
        } catch (chargeErr: any) {
          renewalFailed++
          const reason = chargeErr?.message || 'unknown'
          errors.push({ userId: user.id, phase: 'renew', reason })
          console.error("[L2-Renew] charge failed for user [l2-renew/route.ts:61]")

          try {
            const newCount = await incrementL2RenewalFailure(user.id)
            if (newCount >= MAX_RENEWAL_FAILURES_BEFORE_CUTOFF) {
              console.warn("[L2-Renew] hard cutoff for user [l2-renew/route.ts:66]")
              const { vol } = await deactivateL2ForUser(user)
              expired++
              if (!vol.ok) {
                expirySkipped++
                errors.push({ userId: user.id, phase: 'expire', reason: `hard_cutoff_vol_failed: ${vol.reason}` })
              }
            }
          } catch (failureCountErr: any) {
            console.error(`[L2-Renew] failure-counter increment failed for ${user.id}:`, failureCountErr?.message)
          }
        }
      }
    } catch (phaseErr: any) {
      console.error('[L2-Renew] phase 1 outer error:', phaseErr?.message || phaseErr)
    }
  }

  try {
    const lapsed = await getL2ExpiredUsers()
    for (const user of lapsed) {
      try {
        const { vol } = await deactivateL2ForUser(user)
        if (vol.ok) {
          expired++
          console.log("[L2-Renew] deactivated lapsed user [l2-renew/route.ts:91]")
        } else {

          expirySkipped++
          errors.push({ userId: user.id, phase: 'expire', reason: vol.reason || 'vol-failed' })
          console.error(`[L2-Renew] vol deactivation failed for user ${user.id}: ${vol.reason}`)
        }
      } catch (deactErr: any) {
        expirySkipped++
        errors.push({ userId: user.id, phase: 'expire', reason: deactErr?.message || 'unknown' })
        console.error(`[L2-Renew] expire failed for user ${user.id}: ${deactErr?.message}`)
      }
    }
  } catch (phaseErr: any) {
    console.error('[L2-Renew] phase 2 outer error:', phaseErr?.message || phaseErr)
  }

  console.log(`[L2-Renew] summary — renewed ${renewed} ($${renewalTotalUsd}) · failed ${renewalFailed} · expired ${expired} · expire-skipped ${expirySkipped}`)

  return NextResponse.json({
    ok: true,
    renewed,
    renewalFailed,
    renewalTotalUsd,
    expired,
    expirySkipped,
    errors: errors.slice(0, 20),
  })
}
