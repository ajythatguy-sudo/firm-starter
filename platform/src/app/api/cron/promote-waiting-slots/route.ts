import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, getUsersWithWaitingSlots, promoteWaitingSlotsForUser } from '@/lib/db'
import { enableAccount } from '@/lib/volumetrica'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()
    const userIds = await getUsersWithWaitingSlots()
    let totalPromoted = 0
    const details: Record<string, string[]> = {}

    for (const userId of userIds) {
      try {
        const promoted = await promoteWaitingSlotsForUser(userId)
        if (promoted.length > 0) {
          totalPromoted += promoted.length
          details[userId] = promoted.map(p => p.id)

          for (const acc of promoted) {
            const provider = resolveStoredAccountProvider(acc)
            if (
              provider.kind === 'resolved'
              && provider.provider === 'volumetrica'
              && acc.volumetricaAccountId
            ) {
              try {
                const en = await enableAccount(acc.volumetricaAccountId)
                if (!en.success) {
                  console.error(`[Cron promote-waiting-slots] Vol enable FAILED for promoted ${acc.id} (vol ${acc.volumetricaAccountId}): ${en.message} — will retry next run`)
                }
              } catch (volErr: any) {
                console.error(`[Cron promote-waiting-slots] Vol enable threw for promoted ${acc.id}:`, volErr?.message || volErr)
              }
            }
          }
          console.log(`[Cron promote-waiting-slots] promoted ${promoted.length} for user ${userId}: ${promoted.map(p => p.id).join(', ')}`)
        }
      } catch (e: any) {
        console.error('[Cron promote-waiting-slots] user', userId, 'failed:', e?.message || e)
      }
    }

    return NextResponse.json({
      ok: true,
      usersScanned: userIds.length,
      totalPromoted,
      details: totalPromoted > 0 ? details : undefined,
    })
  } catch (error: any) {
    console.error('[Cron promote-waiting-slots] Error:', error?.message || error)

    return NextResponse.json({ error: 'promote-waiting-slots failed', detail: error?.message }, { status: 200 })
  }
}
