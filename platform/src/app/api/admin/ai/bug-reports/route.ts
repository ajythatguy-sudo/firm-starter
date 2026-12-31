import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const { searchParams } = new URL(request.url)
  const status = searchParams.get('status')
  const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '100')))

  const conds: string[] = []
  const params: unknown[] = []
  if (status && status !== 'all') {
    conds.push(`b.status = $${params.length + 1}`)
    params.push(status)
  }
  params.push(limit)

  try {
    const { rows } = await sql.query(
      `SELECT
         b.id, b.surface, b.discord_user_id, b.discord_channel_id,
         b.user_id, b.sender_email, b.email_thread_id,
         b.symptom_description, b.linked_error_signature, b.link_confidence,
         b.iterations_attempted, b.last_dm_sent_at, b.last_user_reply_at,
         b.status, b.created_at, b.closed_at,
         e.id AS error_report_id, e.error_class, e.message AS error_message, e.file_path,
         e.iteration AS error_iteration, e.count AS error_count,
         (SELECT COUNT(*)::int FROM error_fix_proposals p
           WHERE p.error_report_id = e.id AND p.status IN ('pending', 'approved', 'awaiting_ci')) AS active_proposals
       FROM bug_reports b
       LEFT JOIN error_reports e ON e.signature = b.linked_error_signature
       ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
       ORDER BY b.created_at DESC
       LIMIT $${params.length}`,
      params,
    )
    return NextResponse.json({
      bugReports: rows.map((r: any) => ({
        id: Number(r.id),
        surface: r.surface,
        discordUserId: r.discord_user_id,
        discordChannelId: r.discord_channel_id,
        userId: r.user_id,
        senderEmail: r.sender_email,
        emailThreadId: r.email_thread_id,
        symptomDescription: r.symptom_description,
        linkedErrorSignature: r.linked_error_signature,
        linkConfidence: r.link_confidence ? Number(r.link_confidence) : null,
        iterationsAttempted: r.iterations_attempted,
        lastDmSentAt: r.last_dm_sent_at?.toISOString?.() ?? null,
        lastUserReplyAt: r.last_user_reply_at?.toISOString?.() ?? null,
        status: r.status,
        createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
        closedAt: r.closed_at?.toISOString?.() ?? null,
        linkedError: r.error_report_id
          ? {
              id: Number(r.error_report_id),
              errorClass: r.error_class,
              message: r.error_message,
              filePath: r.file_path,
              iteration: r.error_iteration,
              count: r.error_count,
              activeProposals: r.active_proposals ?? 0,
            }
          : null,
      })),
    })
  } catch (err: any) {
    console.error('[ai/bug-reports] failed:', err?.message)
    return NextResponse.json({ bugReports: [], error: err?.message })
  }
}
