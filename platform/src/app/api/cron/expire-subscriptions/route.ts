import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import {
  ensureBillingColumns,
  refreshExactVolumetricaBillingStateStrict,
} from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(request: NextRequest) {

  if (!process.env.CRON_SECRET) {
    console.error('[Cron expire-subscriptions] CRON_SECRET not configured — refusing to run')
    return NextResponse.json({ error: 'Cron secret not configured' }, { status: 500 })
  }
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureBillingColumns()

    const { rows } = await sql`
      SELECT id, email, volumetrica_user_id, subscription_status,
             subscription_expires_at, volumetrica_deactivated_at
      FROM users
      WHERE NULLIF(BTRIM(volumetrica_user_id), '') IS NOT NULL
        AND volumetrica_user_id = BTRIM(volumetrica_user_id)
        AND LOWER(volumetrica_user_id) NOT LIKE 'pending%'
        AND LOWER(volumetrica_user_id)
              !~ '^(tradesea|wealthcharts)[[:space:]]*:'
        AND (
          SELECT COUNT(*)
            FROM users AS owner_peer
           WHERE BTRIM(owner_peer.volumetrica_user_id) =
                 BTRIM(users.volumetrica_user_id)
        ) = 1
        AND (
          (
            volumetrica_deactivated_at IS NULL
            AND subscription_expires_at IS NOT NULL
            AND subscription_expires_at < NOW()
          )
          OR (
            volumetrica_deactivated_at IS NOT NULL
            AND (
              subscription_status = 'active'
              OR updated_at < NOW() - INTERVAL '6 hours'
            )
          )
        )
      ORDER BY
        CASE
          WHEN (
            volumetrica_deactivated_at IS NULL
            AND subscription_expires_at < NOW()
          )
          OR (
            volumetrica_deactivated_at IS NOT NULL
            AND subscription_status = 'active'
          )
            THEN 0
          ELSE 1
        END,
        updated_at ASC
      LIMIT 150
    `

    if (rows.length === 0) {
      return NextResponse.json({ expired: 0, message: 'No expired subscriptions' })
    }

    let deactivated = 0
    let stillActive = 0
    let failed = 0

    for (const user of rows) {
      try {
        const refreshed =
          await refreshExactVolumetricaBillingStateStrict(
            user.id,
            user.volumetrica_user_id,
            {

              verifyVendorState:
                user.subscription_status === 'active'
                  ? 'active'
                  : 'inactive',
            },
          )
        if (refreshed.status === 'active') {
          stillActive++
          console.log("Application diagnostic [expire-subscriptions/route.ts:95]"
          )
          continue
        }
        if (!refreshed.deactivated) {
          throw new Error(
            'strict expired state did not prove vendor deactivation',
          )
        }
        console.log("[ExpireSub] Strictly deactivated Volumetrica for [expire-subscriptions/route.ts:106]"
        )
        deactivated++
      } catch (err: any) {
        failed++
        console.error("[ExpireSub] Failed to expire [expire-subscriptions/route.ts:112]")
      }
    }

    return NextResponse.json({
      expired: deactivated,
      stillActive,
      failed,
      total: rows.length,
      message: `Deactivated ${deactivated} expired subscriptions (${stillActive} recovered, ${failed} failed)`,
    })
  } catch (error: any) {
    console.error('[ExpireSub] Cron error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
