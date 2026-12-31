import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  listAwarenessFlaggedUsers,
  listPurchaseBlockedUsers,
  listCaseFrozenUsers,
  listKycDuplicateDocClusters,
  getFraudCaseLabels,
} from '@/lib/db'
import { getCardClusters } from '@/lib/card-sweep'
import { getChargebacks } from '@/lib/chargebacks'
import { getSharedDestinationRings } from '@/lib/payout-identity-overlap'
import { toSupportFraudRingDto, type SupportFraudRingDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const MAX_RINGS_PER_TYPE = 100

const lower = (v: unknown) => String(v ?? '').trim().toLowerCase()

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  try {
    await ensureSchema()

    const flagged = new Map<string, { userId: string; name: string }>()
    const blocked = new Map<string, { userId: string; name: string }>()
    const frozen = new Map<string, { userId: string; name: string }>()
    const chargebackEmails = new Set<string>()

    await Promise.all([
      listAwarenessFlaggedUsers()
        .then(rows => rows.forEach((r: any) => flagged.set(lower(r.email), { userId: r.userId, name: r.name })))
        .catch(e => console.error('[SupportFraud] flagged failed:', e?.message || e)),
      listPurchaseBlockedUsers()
        .then(rows => rows.forEach((r: any) => blocked.set(lower(r.email), { userId: r.userId, name: r.name })))
        .catch(e => console.error('[SupportFraud] blocked failed:', e?.message || e)),
      listCaseFrozenUsers()
        .then(rows => rows.forEach((r: any) => frozen.set(lower(r.email), { userId: r.userId, name: r.name })))
        .catch(e => console.error('[SupportFraud] frozen failed:', e?.message || e)),
      getChargebacks({})
        .then(({ rows }) => rows.forEach(r => { if (r.matchedEmail) chargebackEmails.add(lower(r.matchedEmail)) }))
        .catch(e => console.error('[SupportFraud] chargebacks failed:', e?.message || e)),
    ])

    const memberOf = (email: string, userId?: string | null, name?: string | null) => {
      const key = lower(email)
      const known = flagged.get(key) || blocked.get(key) || frozen.get(key)
      return {
        userId: String(userId || known?.userId || ''),
        email: key,
        name: name || known?.name || null,
        awarenessFlagged: flagged.has(key),
        purchaseBlocked: blocked.has(key),
        caseFrozen: frozen.has(key),
        chargebackLinked: chargebackEmails.has(key),
      }
    }

    const rings: SupportFraudRingDto[] = []
    let degraded = false

    try {
      const raw = await getSharedDestinationRings()

      const labels = await getFraudCaseLabels(raw.map(r => r.fingerprint)).catch(() => ({} as Record<string, any>))
      raw.slice(0, MAX_RINGS_PER_TYPE).forEach((r, i) => {
        rings.push(toSupportFraudRingDto({
          ringId: `payout-${i}`,
          ringType: 'payout_destination',
          members: r.members.map(m => memberOf(m.email, m.userId, m.name)),
          reviewStatus: labels[r.fingerprint]?.label ?? null,
        }))
      })
    } catch (e: any) {
      degraded = true
      console.error('[SupportFraud] payout rings failed:', e?.message || e)
    }

    try {
      const clusters = await getCardClusters({ minUsers: 2 })
      clusters.slice(0, MAX_RINGS_PER_TYPE).forEach((c, i) => {
        rings.push(toSupportFraudRingDto({
          ringId: `card-${i}`,
          ringType: 'card',
          members: (c.emails ?? []).map(email => memberOf(email)),
          reviewStatus: null,
        }))
      })
    } catch (e: any) {
      degraded = true
      console.error('[SupportFraud] card rings failed:', e?.message || e)
    }

    try {
      const clusters = await listKycDuplicateDocClusters()
      clusters.slice(0, MAX_RINGS_PER_TYPE).forEach((c: any, i: number) => {
        rings.push(toSupportFraudRingDto({
          ringId: `kyc-${i}`,
          ringType: 'kyc_document',
          members: (c.users ?? []).map((u: any) => memberOf(u.email, u.userId)),
          reviewStatus: null,
        }))
      })
    } catch (e: any) {
      degraded = true
      console.error('[SupportFraud] kyc clusters failed:', e?.message || e)
    }

    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.fraud_rings_view',
      result: 'success',
      detail: `rings=${rings.length}`,
    })

    return supportJson({
      ok: true,
      rings,

      summary: {
        totalRings: rings.length,
        payoutDestinationRings: rings.filter(r => r.ringType === 'payout_destination').length,
        cardRings: rings.filter(r => r.ringType === 'card').length,
        kycDocumentRings: rings.filter(r => r.ringType === 'kyc_document').length,
      },

      degraded,
    })
  } catch (error: any) {
    console.error('[SupportFraud] load failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.fraud_rings_view',
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to load fraud rings' }, { status: 500 })
  }
}
