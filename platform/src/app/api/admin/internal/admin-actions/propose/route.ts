import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createAdminActionProposal, type AdminActionType } from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'
export const maxDuration = 10

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

function verifyBearer(authHeader: string): boolean {
  if (!DISCORD_BOT_INTERNAL_SECRET) return false
  const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

const ALLOWED_ACTIONS: AdminActionType[] = [
  'reset_trading_days',
  'reset_onboarding_agreement',
  'set_professional_status',
]

function validateParams(actionType: AdminActionType, params: any): string | null {
  if (typeof params !== 'object' || params === null) return 'params must be an object'
  switch (actionType) {
    case 'reset_trading_days':
      if (!params.account_id || typeof params.account_id !== 'string') return 'account_id required'
      if (!params.reason || typeof params.reason !== 'string') return 'reason required'
      return null
    case 'reset_onboarding_agreement':
      if (!params.user_id || typeof params.user_id !== 'string') return 'user_id required'
      if (!params.reason || typeof params.reason !== 'string') return 'reason required'
      return null
    case 'set_professional_status':
      if (!params.user_id || typeof params.user_id !== 'string') return 'user_id required'
      if (typeof params.is_professional !== 'boolean') return 'is_professional (boolean) required'
      if (!params.reason || typeof params.reason !== 'string') return 'reason required'
      return null
    default:
      return `unknown actionType: ${actionType}`
  }
}

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Internal secret not configured' }, { status: 503 })
  }
  if (!verifyBearer(request.headers.get('authorization') ?? '')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: any
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const actionType = body.actionType
  if (!ALLOWED_ACTIONS.includes(actionType)) {
    return NextResponse.json({ error: `actionType must be one of ${ALLOWED_ACTIONS.join(', ')}` }, { status: 400 })
  }
  const paramErr = validateParams(actionType, body.params)
  if (paramErr) return NextResponse.json({ error: paramErr }, { status: 400 })
  if (!body.proposedByDiscordId || typeof body.proposedByDiscordId !== 'string') {
    return NextResponse.json({ error: 'proposedByDiscordId required' }, { status: 400 })
  }

  try {
    const proposal = await createAdminActionProposal({
      actionType,
      params: body.params,
      targetUserId: body.targetUserId ?? null,
      targetAccountId: body.targetAccountId ?? null,
      targetSummary: body.targetSummary ?? null,
      proposedByDiscordId: body.proposedByDiscordId,
      proposedMessageId: body.proposedMessageId ?? null,
      proposedChannelId: body.proposedChannelId ?? null,
    })
    await logClaudeEvent({
      type: 'admin_action_proposed',
      surface: 'discord',
      discordUserId: body.proposedByDiscordId,
      userId: proposal.targetUserId,
      data: { proposalId: proposal.id, actionType, params: body.params },
    })
    return NextResponse.json({ ok: true, proposalId: proposal.id })
  } catch (err: any) {
    console.error('[admin/internal/admin-actions/propose]', err)
    return NextResponse.json({ error: err?.message || 'unknown' }, { status: 500 })
  }
}
