import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getDailySpend } from '@/lib/cost-tracker'
import {
  countRecentEvents,
  listRecentEvents,
  type ClaudeEventType,
} from '@/lib/claude-events'
import { getPipelineSwitchState } from '@/lib/pipeline-switch'
import { loadBotConfig } from '@/lib/claude-config'

export const dynamic = 'force-dynamic'

const COUNT_TYPES: ClaudeEventType[] = [
  'classifier_run',
  'safety_filter_run',
  'faq_reply_sent',
  'email_autoreply_sent',
  'canned_reply_sent',
  'bug_intake',
  'fix_proposal_drafted',
  'pr_merged',
  'deploy_succeeded',
  'cap_blocked',
  'cooldown_blocked',
]

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const [switchState, spend, recentEvents, ...countRows] = await Promise.all([
    getPipelineSwitchState(),
    getDailySpend(),
    listRecentEvents({ limit: 50 }),
    ...COUNT_TYPES.map(t => countRecentEvents(t, 24)),
  ])

  const last24h: Record<string, number> = {}
  COUNT_TYPES.forEach((t, i) => {
    last24h[t] = (countRows[i] as number) ?? 0
  })

  let policy: {
    auto_fix_enabled: boolean
    auto_merge_after_approval: boolean
    mercury_send_enabled: boolean
    daily_usd_cap: number
    per_signature_cooldown_minutes: number
    max_iterations_per_bug: number
    models: Record<string, string>
  } | null = null
  try {
    const cfg = loadBotConfig()
    policy = {
      auto_fix_enabled: cfg.botPolicy.auto_fix_enabled,
      auto_merge_after_approval: cfg.botPolicy.auto_merge_after_approval,
      mercury_send_enabled: cfg.botPolicy.mercury_send_enabled,
      daily_usd_cap: cfg.costLimits.daily_usd_cap,
      per_signature_cooldown_minutes: cfg.costLimits.per_signature_cooldown_minutes,
      max_iterations_per_bug: cfg.costLimits.max_iterations_per_bug,
      models: cfg.costLimits.models,
    }
  } catch (err: any) {
    console.error('[pipeline/state] loadBotConfig failed:', err?.message)
  }

  const remainingCents = Math.max(
    0,
    spend.capCents - spend.committedCents - spend.reservedCents,
  )

  return NextResponse.json({
    switch: switchState,
    spend: {
      todayCents: spend.committedCents,
      reservedCents: spend.reservedCents,
      capCents: spend.capCents,
      remainingCents,
    },
    last24h,
    policy,
    recentEvents,
  })
}
