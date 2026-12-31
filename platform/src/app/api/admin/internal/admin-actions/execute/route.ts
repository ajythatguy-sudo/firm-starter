import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import {
  getAdminActionProposalById,
  updateAdminActionProposalStatus,
  setAccountDayOverrides,
  resetUserOnboardingAgreement,
  setUserProfessionalStatus,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

function verifyBearer(authHeader: string): boolean {
  if (!DISCORD_BOT_INTERNAL_SECRET) return false
  const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ ok: false, error: 'Internal secret not configured' }, { status: 503 })
  }
  if (!verifyBearer(request.headers.get('authorization') ?? '')) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  let body: { proposalId?: number; decidedByDiscordId?: string; cancel?: boolean }
  try { body = await request.json() } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
  }
  if (!body.proposalId || !body.decidedByDiscordId) {
    return NextResponse.json({ ok: false, error: 'proposalId + decidedByDiscordId required' }, { status: 400 })
  }

  const proposal = await getAdminActionProposalById(Number(body.proposalId))
  if (!proposal) {
    return NextResponse.json({ ok: false, error: 'Proposal not found' }, { status: 404 })
  }

  if (body.cancel) {
    if (proposal.status !== 'pending') {
      return NextResponse.json({
        ok: false,
        error: `Proposal already ${proposal.status}`,
        proposal,
      }, { status: 409 })
    }
    await updateAdminActionProposalStatus(proposal.id, 'canceled', {
      decidedByDiscordId: body.decidedByDiscordId,
    })
    await logClaudeEvent({
      type: 'admin_action_canceled',
      surface: 'discord',
      discordUserId: body.decidedByDiscordId,
      userId: proposal.targetUserId,
      data: {
        proposalId: proposal.id,
        actionType: proposal.actionType,
        params: proposal.params,
      },
    })
    return NextResponse.json({ ok: true, status: 'canceled' })
  }

  if (proposal.status !== 'pending') {
    return NextResponse.json({
      ok: false,
      error: `Proposal already ${proposal.status}`,
      proposal,
    }, { status: 409 })
  }

  await updateAdminActionProposalStatus(proposal.id, 'confirmed', {
    decidedByDiscordId: body.decidedByDiscordId,
  })

  let result: { ok: boolean; detail?: any; error?: string } = { ok: false }
  try {
    switch (proposal.actionType) {
      case 'reset_trading_days': {
        const accountId = proposal.targetAccountId || proposal.params?.account_id
        if (!accountId) throw new Error('account_id missing from proposal params')
        const updated = await setAccountDayOverrides(accountId, null, null)
        result = {
          ok: !!updated,
          detail: { accountId, fields_cleared: ['trading_days_override', 'winning_days_override'] },
        }
        if (!updated) result.error = 'Account not found'
        break
      }
      case 'reset_onboarding_agreement': {
        const userId = proposal.targetUserId || proposal.params?.user_id
        if (!userId) throw new Error('user_id missing from proposal params')
        const r = await resetUserOnboardingAgreement(userId)
        result = { ok: r.ok, detail: { userId, fields_cleared: r.fields_cleared } }
        break
      }
      case 'set_professional_status': {
        const userId = proposal.targetUserId || proposal.params?.user_id
        const isPro = !!proposal.params?.is_professional
        if (!userId) throw new Error('user_id missing from proposal params')
        const r = await setUserProfessionalStatus(userId, isPro)
        result = { ok: r.ok, detail: { userId, is_professional: isPro } }
        break
      }
      default:
        throw new Error(`Unknown action_type: ${proposal.actionType}`)
    }
  } catch (err: any) {
    result = { ok: false, error: err?.message || 'unknown' }
  }

  const finalStatus = result.ok ? 'executed' : 'failed'
  await updateAdminActionProposalStatus(proposal.id, finalStatus, { result })
  await logClaudeEvent({
    type: result.ok ? 'admin_action_executed' : 'admin_action_failed',
    surface: 'discord',
    discordUserId: body.decidedByDiscordId,
    userId: proposal.targetUserId,
    data: {
      proposalId: proposal.id,
      actionType: proposal.actionType,
      params: proposal.params,
      result,
    },
  })

  return NextResponse.json({
    ok: result.ok,
    status: finalStatus,
    result,
    proposal: { ...proposal, status: finalStatus },
  })
}
