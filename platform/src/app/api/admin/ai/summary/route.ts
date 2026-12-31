import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getDailySpend } from '@/lib/cost-tracker'
import { countRecentEvents } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const [spend, classifierRuns, fixProposals, deploys, openBugs, pendingProposals, canary] = await Promise.all([
    getDailySpend().catch(() => ({ reservedCents: 0, committedCents: 0, capCents: 0 })),
    countRecentEvents('classifier_run', 24),
    countRecentEvents('fix_proposal_drafted', 24),
    countRecentEvents('deploy_succeeded', 24),
    countOpenBugReports(),
    countPendingProposals(),
    readCanary(),
  ])

  return NextResponse.json({
    spend: {
      todayCents: spend.committedCents,
      reservedCents: spend.reservedCents,
      capCents: spend.capCents,
      remainingCents: Math.max(0, spend.capCents - spend.committedCents - spend.reservedCents),
    },
    last24h: {
      classifierRuns,
      fixProposals,
      deploys,
    },
    queue: {
      openBugs,
      pendingProposals,
    },
    canary,
  })
}

async function countOpenBugReports(): Promise<number> {
  try {
    const { rows } = await sql.query(`SELECT COUNT(*)::int AS n FROM bug_reports WHERE status = 'open'`)
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

async function countPendingProposals(): Promise<number> {
  try {
    const { rows } = await sql.query(`SELECT COUNT(*)::int AS n FROM error_fix_proposals WHERE status = 'pending'`)
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

async function readCanary(): Promise<{ healthy: boolean; ageSeconds: number | null; lastPingAt: string | null; consecutiveFailures: number }> {
  try {
    const { rows } = await sql.query(`SELECT last_ping_at, discord_ok, db_ok, consecutive_failures FROM bot_canary WHERE id = 1`)
    if (rows.length === 0) {
      return { healthy: false, ageSeconds: null, lastPingAt: null, consecutiveFailures: 0 }
    }
    const r = rows[0]
    const lastPing = new Date(r.last_ping_at)
    const ageSeconds = Math.floor((Date.now() - lastPing.getTime()) / 1000)
    return {
      healthy: r.discord_ok && r.db_ok && ageSeconds < 900,
      ageSeconds,
      lastPingAt: lastPing.toISOString(),
      consecutiveFailures: r.consecutive_failures ?? 0,
    }
  } catch {
    return { healthy: false, ageSeconds: null, lastPingAt: null, consecutiveFailures: 0 }
  }
}
