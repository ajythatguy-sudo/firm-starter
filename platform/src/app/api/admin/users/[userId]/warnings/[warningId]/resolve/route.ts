import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { resolveComplianceWarning, ensureSchema } from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: { userId: string; warningId: string } },
) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  const admin = auth.user

  await ensureSchema()

  let body: { reason?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const reason = (body.reason ?? '').trim()
  if (!reason) {
    return NextResponse.json(
      { error: 'A resolution reason is required so the audit trail captures WHY the warning was cleared.' },
      { status: 400 },
    )
  }

  const warningId = Number(params.warningId)
  if (!Number.isFinite(warningId)) {
    return NextResponse.json({ error: 'Invalid warning id' }, { status: 400 })
  }

  const resolved = await resolveComplianceWarning({
    warningId,
    resolvedBy: admin.email,
    reason,
  })

  if (!resolved) {
    return NextResponse.json(
      { error: 'Warning not found or already resolved' },
      { status: 404 },
    )
  }

  await logClaudeEvent({
    type: 'admin_approved',
    surface: 'compliance_warning_resolve',
    userId: params.userId,
    data: {
      warningId,
      warningType: resolved.warningType,
      resolvedBy: admin.email,
      reason: reason.slice(0, 500),
    },
  }).catch(() => {})

  return NextResponse.json({ warning: resolved })
}
