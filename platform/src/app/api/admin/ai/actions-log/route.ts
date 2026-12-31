import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { listRecentEvents, type ClaudeEventType } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

const VALID_TYPES: ClaudeEventType[] = [
  'classifier_run', 'safety_filter_run', 'faq_reply_sent', 'email_autoreply_sent',
  'canned_reply_sent', 'bug_intake', 'fix_proposal_drafted', 'fix_proposal_rejected',
  'admin_dm_posted', 'admin_approved', 'admin_rejected', 'pr_merged', 'deploy_succeeded',
  'verify_loop_sent', 'verify_loop_replied', 'cap_blocked', 'cooldown_blocked', 'bot_canary',
]

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const { searchParams } = new URL(request.url)
  const limit = Math.min(500, Math.max(1, parseInt(searchParams.get('limit') || '200')))
  const offset = Math.max(0, parseInt(searchParams.get('offset') || '0'))
  const typeParam = searchParams.get('type') as ClaudeEventType | null
  const type = typeParam && VALID_TYPES.includes(typeParam) ? typeParam : undefined
  const surface = searchParams.get('surface') ?? undefined

  const events = await listRecentEvents({ limit, offset, type, surface })
  return NextResponse.json({ events })
}
