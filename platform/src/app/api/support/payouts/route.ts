import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema, getPayoutRequestsWithUsers } from '@/lib/db'
import { computeIdentityOverlaps } from '@/lib/payout-identity-overlap'
import { toSupportPayoutDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const KNOWN_STATUSES = new Set([
  'pending', 'pending_review', 'approved', 'awaiting_kyc',
  'processing', 'rejected', 'cancelled', 'denied', 'paid',
])

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  try {
    await ensureSchema()

    const { searchParams } = new URL(request.url)
    const statusFilter = searchParams.get('status')?.trim().toLowerCase() || ''
    const search = searchParams.get('search')?.trim().toLowerCase() || ''
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 100, 1), 200)

    const rows = await getPayoutRequestsWithUsers()

    let overlaps: Record<string, any> = {}
    try {
      overlaps = await computeIdentityOverlaps()
    } catch (error: any) {

      console.error('[SupportPayouts] overlap compute failed:', error?.message || error)
    }

    const filtered = (rows as any[]).filter(row => {
      if (statusFilter && KNOWN_STATUSES.has(statusFilter) && String(row?.status ?? '').toLowerCase() !== statusFilter) {
        return false
      }
      if (search) {
        const haystack = [row?.userEmail, row?.userName, row?.id, row?.volHeader, row?.accountId]
          .filter(Boolean).join(' ').toLowerCase()
        if (!haystack.includes(search)) return false
      }
      return true
    })

    const payouts = filtered
      .slice(0, limit)
      .map(row => toSupportPayoutDto(row, overlaps[row?.id] ?? null))

    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.payouts_view',
      result: 'success',
      detail: `status=${statusFilter || 'any'} returned=${payouts.length}`,
    })

    return supportJson({
      ok: true,
      payouts,
      returned: payouts.length,

      truncated: filtered.length > payouts.length,
    })
  } catch (error: any) {
    console.error('[SupportPayouts] load failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.payouts_view',
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to load payouts' }, { status: 500 })
  }
}
