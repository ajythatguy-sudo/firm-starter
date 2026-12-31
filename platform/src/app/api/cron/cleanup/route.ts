import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  cleanupExpiredRateLimits,
  cleanupStaleProvisioningLocks,
  cleanupExpiredPasswordResetTokens,
  cleanupOldStripeEvents,
  cleanupOldWhopEvents,
  cleanupOldWebhookLogs,
  cleanupOldPageVisits,
  cleanupOldBugIntakeEvents,
  flagStaleProvisioningAccounts,
} from '@/lib/db'
import { cleanupOldTradeseaLaunchEvents } from '@/lib/tradesea-launch-funnel-store'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {

  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const rateLimits = await cleanupExpiredRateLimits()
    const locks = await cleanupStaleProvisioningLocks(5)
    const tokens = await cleanupExpiredPasswordResetTokens()
    const events = await cleanupOldStripeEvents(30)
    const whopEvents = await cleanupOldWhopEvents(30)
    const webhookLogs = await cleanupOldWebhookLogs(7)
    const pageVisits = await cleanupOldPageVisits(90)

    const bugIntakeEvents = await cleanupOldBugIntakeEvents(30)
    const tradeseaLaunchEvents = await cleanupOldTradeseaLaunchEvents(180)
    const staleAccounts = await flagStaleProvisioningAccounts(2)

    const result = {
      cleaned: {
        rateLimits,
        provisioningLocks: locks,
        passwordResetTokens: tokens,
        stripeEvents: events,
        whopEvents,
        webhookLogs,
        pageVisits,
        bugIntakeEvents,
        tradeseaLaunchEvents,
        staleProvisioningAccounts: staleAccounts,
      },
    }

    console.log("[Cleanup] [cleanup/route.ts:52]")
    return NextResponse.json(result)
  } catch (error: any) {
    console.error('[Cleanup] Error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
