import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema } from '@/lib/db'
import { getChargebacks } from '@/lib/chargebacks'
import { toSupportChargebackDto } from '@/lib/support-dto'

export const dynamic = 'force-dynamic'

const MAX_LIMIT = 200
const DEFAULT_LIMIT = 50

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  try {
    await ensureSchema()

    const { searchParams } = new URL(request.url)
    const email = searchParams.get('email')?.trim().toLowerCase() || ''
    const familyId = searchParams.get('familyId')?.trim() || ''
    const period = searchParams.get('period')?.trim() || ''
    const status = searchParams.get('status')?.trim() || ''
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || DEFAULT_LIMIT, 1), MAX_LIMIT)

    const periodFilter = /^\d{4}-\d{2}$/.test(period) ? period : undefined

    const { rows } = await getChargebacks({
      period: periodFilter,
      status: status || undefined,
    })

    const statusSource = status
      ? await getChargebacks({ period: periodFilter }).then(r => r.rows).catch(() => rows)
      : rows

    const matched = rows.filter(r => {
      if (email && String(r.matchedEmail ?? '').toLowerCase() !== email) return false
      if (familyId && String(r.familyId ?? '') !== familyId) return false
      return true
    })

    const cases = matched.slice(0, limit).map(toSupportChargebackDto)

    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.chargebacks_view',
      result: 'success',
      targetEmail: email || null,
      detail: `familyId=${familyId || '-'} period=${periodFilter || '-'} returned=${cases.length}`,
    })

    return supportJson({
      ok: true,
      cases,
      count: cases.length,
      truncated: matched.length > cases.length,
      availableStatuses: Array.from(new Set(statusSource.map(r => r.caseStatus).filter(Boolean))).sort(),
    })
  } catch (error: any) {
    console.error('[SupportChargebacks] load failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.chargebacks_view',
      result: 'failure',
      failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to load chargebacks' }, { status: 500 })
  }
}
