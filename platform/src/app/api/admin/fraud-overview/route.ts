import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  ensureSchema,
  listAwarenessFlaggedUsers,
  listPurchaseBlockedUsers,
  listCaseFrozenUsers,
  listFraudSignalOrders,
  listKycDuplicateDocClusters,
  listUnrevertedCaseFreezeActions,
  getFraudCaseLabels,
} from '@/lib/db'
import { getCardClusters } from '@/lib/card-sweep'
import { getChargebacks } from '@/lib/chargebacks'
import { getChargeBreakerStatus } from '@/lib/charge-budget'
import { getSharedDestinationRings } from '@/lib/payout-identity-overlap'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

const CASE_FROZEN_ACTION_FANOUT = 100

const CB_CLOSED_RE = /resolved|closed|won/i

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()

    let flaggedUsers: Array<{ userId: string; email: string; name: string; reason: string | null; at: string | null }> = []
    try {
      flaggedUsers = await listAwarenessFlaggedUsers()
    } catch (e: any) {
      console.error('[fraud-overview] flaggedUsers failed:', e?.message || e)
      flaggedUsers = []
    }

    let blockedUsers: Array<{ userId: string; email: string; name: string; at: string | null; by: string | null }> = []
    try {
      blockedUsers = await listPurchaseBlockedUsers()
    } catch (e: any) {
      console.error('[fraud-overview] blockedUsers failed:', e?.message || e)
      blockedUsers = []
    }

    let caseFrozen: Array<{
      userId: string; email: string; name: string; frozenAt: string | null; reason: string | null; openActions: number
    }> = []
    try {
      const frozen = (await listCaseFrozenUsers()).slice(0, CASE_FROZEN_ACTION_FANOUT)
      caseFrozen = await Promise.all(
        frozen.map(async (u) => {
          let openActions = 0
          try {
            openActions = (await listUnrevertedCaseFreezeActions(u.userId)).length
          } catch (e: any) {
            console.error(`[fraud-overview] openActions failed for ${u.userId}:`, e?.message || e)
            openActions = 0
          }
          return { ...u, openActions }
        }),
      )
    } catch (e: any) {
      console.error('[fraud-overview] caseFrozen failed:', e?.message || e)
      caseFrozen = []
    }

    let fraudOrders: Array<{
      orderId: string; userId: string; email: string; status: string; amountUsd: number; clearedAt: string | null
    }> = []
    try {
      fraudOrders = await listFraudSignalOrders()
    } catch (e: any) {
      console.error('[fraud-overview] fraudOrders failed:', e?.message || e)
      fraudOrders = []
    }

    let cardRings: Array<{ last4: string; brands: string[]; userCount: number; emails: string[]; userIds: string[] }> = []
    try {
      const clusters = await getCardClusters({ minUsers: 2 })
      cardRings = clusters.map((c) => ({
        last4: c.cardLast4,
        brands: c.brands ?? [],
        userCount: c.distinctEmails,
        emails: c.emails ?? [],
        userIds: c.userIds ?? [],
      }))
    } catch (e: any) {
      console.error('[fraud-overview] cardRings failed:', e?.message || e)
      cardRings = []
    }

    let kycDupClusters: Array<{
      docHash: string; last4: string | null; userCount: number; users: Array<{ userId: string; email: string }>
    }> = []
    try {
      kycDupClusters = await listKycDuplicateDocClusters()
    } catch (e: any) {
      console.error('[fraud-overview] kycDupClusters failed:', e?.message || e)
      kycDupClusters = []
    }

    let chargebacks: Array<{
      familyId: string; caseStatus: string; reasonDesc: string; amountUsd: number
      transactionDate: string | null; responseDueDate: string | null
    }> = []
    let openChargebacks = 0
    try {
      const { rows } = await getChargebacks({})
      chargebacks = rows.map((r) => ({
        familyId: r.familyId,
        caseStatus: r.caseStatus,
        reasonDesc: r.reasonDesc,
        amountUsd: Number(r.amountCents) / 100,
        transactionDate: r.transactionDate,
        responseDueDate: r.responseDueDate,
      }))
      openChargebacks = chargebacks.filter((c) => !CB_CLOSED_RE.test(c.caseStatus || '')).length
    } catch (e: any) {
      console.error('[fraud-overview] chargebacks failed:', e?.message || e)
      chargebacks = []
      openChargebacks = 0
    }

    let breaker: { mode: 'off' | 'monitor' | 'enforce'; tripped: boolean; declineCount: number; ceiling: number; windowMs: number }
    try {
      breaker = await getChargeBreakerStatus()
    } catch (e: any) {
      console.error('[fraud-overview] breaker failed:', e?.message || e)
      breaker = { mode: 'off', tripped: false, declineCount: 0, ceiling: 0, windowMs: 0 }
    }

    let payoutRailRings: Array<any> = []
    try {
      const rings = await getSharedDestinationRings()
      const labels = await getFraudCaseLabels(rings.map(r => r.fingerprint))
      payoutRailRings = rings.map(r => ({ ...r, label: labels[r.fingerprint] ?? null }))
    } catch (e: any) {
      console.error('[fraud-overview] payoutRailRings failed:', e?.message || e)
      payoutRailRings = []
    }

    return NextResponse.json({
      ok: true,
      summary: {
        flaggedUsers: flaggedUsers.length,
        purchaseBlocked: blockedUsers.length,
        caseFrozen: caseFrozen.length,
        fraudOrders: fraudOrders.length,
        openChargebacks,
        cardRings: cardRings.length,
        kycDupClusters: kycDupClusters.length,
        payoutRailRings: payoutRailRings.length,
        breakerTripped: breaker.tripped,
      },
      flaggedUsers,
      blockedUsers,
      caseFrozen,
      fraudOrders,
      cardRings,
      kycDupClusters,
      payoutRailRings,
      chargebacks,
      breaker,
    })
  } catch (error: any) {
    console.error('[fraud-overview] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to load fraud overview' }, { status: 500 })
  }
}
