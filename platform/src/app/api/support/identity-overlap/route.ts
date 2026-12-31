import { NextRequest } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserByEmail,
  getUserById,
  listKycDuplicateDocClusters,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

const MAX_PEERS_PER_INSTRUMENT = 40

const MAX_INSTRUMENTS = 25

const COLLISION_LIKELY_PEERS = 8

type Confidence = 'shared_instrument' | 'possible_collision'

interface SharedInstrument {

  label: string
  brand: string

  peerEmails: string[]
  peerCount: number
  peersTruncated: boolean

  subjectAttempts: number
  subjectApproved: number
  firstSeen: string | null
  lastSeen: string | null
  confidence: Confidence
  caveat: string
}

const COLLISION_CAVEAT =
  'Matched on the card\'s last four digits + brand, which is not a unique instrument id. '
  + 'Two unrelated cards of the same brand share a suffix roughly once in 10,000, so treat '
  + 'this as a lead to verify, never as proof of the same card.'

const RING_CAVEAT =
  'Same brand and same last four digits across these accounts. Still a suffix match, not a '
  + 'processor fingerprint — confirm against billing name / AVS before acting.'

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim().toLowerCase() || ''
  const userId = searchParams.get('userId')?.trim() || ''

  if (!email && !userId) {
    return supportJson({ error: 'Pass ?email= or ?userId=' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const target = email ? await getUserByEmail(email) : await getUserById(userId)
    if (!target) {
      await logSupportAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: role,
        action: 'support.identity_overlap',
        targetEmail: email || null,
        targetUserId: userId || null,
        result: 'failure',
        failureReason: 'not_found',
      })
      return supportJson({ error: 'No Pilot account found for that email or user id' }, { status: 404 })
    }

    const subjectEmail = String(target.email ?? '').toLowerCase()

    const mine = await sql.query(
      `SELECT card_last4,
              COALESCE(NULLIF(card_brand, ''), '(unknown)') AS brand,
              COUNT(*)::int AS attempts,
              COUNT(*) FILTER (WHERE outcome = 'approved')::int AS approved,
              MIN(created_at) AS first_seen,
              MAX(created_at) AS last_seen
         FROM charge_attempts
        WHERE card_last4 IS NOT NULL
          AND (LOWER(email) = $1 OR user_id = $2)
        GROUP BY card_last4, COALESCE(NULLIF(card_brand, ''), '(unknown)')
        ORDER BY MAX(created_at) DESC
        LIMIT $3`,
      [subjectEmail, target.id, MAX_INSTRUMENTS],
    )

    const instruments: SharedInstrument[] = []
    let instrumentsChecked = 0

    for (const row of mine.rows as any[]) {
      instrumentsChecked++
      const peers = await sql.query(
        `SELECT DISTINCT LOWER(email) AS email
           FROM charge_attempts
          WHERE card_last4 = $1
            AND COALESCE(NULLIF(card_brand, ''), '(unknown)') = $2
            AND email IS NOT NULL
            AND LOWER(email) <> $3
          ORDER BY LOWER(email)
          LIMIT $4`,
        [row.card_last4, row.brand, subjectEmail, MAX_PEERS_PER_INSTRUMENT + 1],
      )

      const peerEmails = (peers.rows as any[]).map(r => r.email).filter(Boolean)
      if (peerEmails.length === 0) continue

      const truncated = peerEmails.length > MAX_PEERS_PER_INSTRUMENT
      const shown = truncated ? peerEmails.slice(0, MAX_PEERS_PER_INSTRUMENT) : peerEmails
      const likelyCollision = peerEmails.length >= COLLISION_LIKELY_PEERS
        || row.brand === '(unknown)'

      instruments.push({

        label: `Card ${instruments.length + 1}`,
        brand: row.brand,
        peerEmails: shown,
        peerCount: peerEmails.length,
        peersTruncated: truncated,
        subjectAttempts: Number(row.attempts) || 0,
        subjectApproved: Number(row.approved) || 0,
        firstSeen: row.first_seen ? new Date(row.first_seen).toISOString() : null,
        lastSeen: row.last_seen ? new Date(row.last_seen).toISOString() : null,
        confidence: likelyCollision ? 'possible_collision' : 'shared_instrument',
        caveat: likelyCollision ? COLLISION_CAVEAT : RING_CAVEAT,
      })
    }

    let kycDuplicatePeers: string[] = []
    try {
      const clusters = await listKycDuplicateDocClusters()
      for (const cluster of clusters as any[]) {
        const emails: string[] = (cluster?.emails ?? []).map((e: any) => String(e ?? '').toLowerCase())
        const userIds: string[] = (cluster?.userIds ?? cluster?.user_ids ?? []).map((v: any) => String(v ?? ''))
        if (emails.includes(subjectEmail) || userIds.includes(target.id)) {
          for (const e of emails) {
            if (e && e !== subjectEmail && !kycDuplicatePeers.includes(e)) kycDuplicatePeers.push(e)
          }
        }
      }
    } catch (e: any) {
      console.error('[SupportIdentityOverlap] kyc cluster read failed:', e?.message || e)
    }

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.identity_overlap',
      targetUserId: target.id,
      targetEmail: target.email,
      result: 'success',
      detail: `instruments=${instrumentsChecked} shared=${instruments.length} kycDup=${kycDuplicatePeers.length}`,
    })

    return supportJson({
      ok: true,
      subject: { userId: target.id, email: target.email },

      instrumentsChecked,
      instrumentsShared: instruments.length,
      instruments,
      kycDuplicatePeers,
      kycDocOnFile: (target as any).kycDocHash != null,
    })
  } catch (error: any) {
    console.error('[SupportIdentityOverlap] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.identity_overlap',
      targetEmail: email || null,
      targetUserId: userId || null,
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Identity overlap lookup failed' }, { status: 500 })
  }
}
