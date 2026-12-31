import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import {
  getPipelineSwitchState,
  setPipelineEnabled,
} from '@/lib/pipeline-switch'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  let body: { enabled?: unknown; reason?: unknown; confirmToken?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 })
  }

  if (typeof body.enabled !== 'boolean') {
    return NextResponse.json({ error: 'enabled must be boolean' }, { status: 400 })
  }
  const expected = body.enabled ? 'ENABLE' : 'KILL'
  if (body.confirmToken !== expected) {
    return NextResponse.json(
      { error: `confirmToken must be "${expected}"` },
      { status: 400 },
    )
  }
  const reason = typeof body.reason === 'string' && body.reason.trim()
    ? body.reason.trim().slice(0, 500)
    : undefined

  await setPipelineEnabled(body.enabled, user.id, reason)
  await logClaudeEvent({
    type: 'cap_blocked',
    surface: 'admin',
    userId: user.id,
    data: {
      action: 'pipeline_toggle',
      enabled: body.enabled,
      reason: reason ?? null,
    },
  })

  const state = await getPipelineSwitchState()
  return NextResponse.json({ switch: state })
}
