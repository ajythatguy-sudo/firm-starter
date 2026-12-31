import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ pending: [] })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ pending: [] })

  const conversationId = request.nextUrl.searchParams.get('conversationId')
  const safeConvo =
    conversationId && /^[a-zA-Z0-9_-]{8,64}$/.test(conversationId) ? conversationId : null

  try {
    await ensureSchema()
    const { rows } = await sql.query(
      `SELECT id, last_deployment_url, pending_verify_at
         FROM bug_reports
        WHERE pending_verify_at IS NOT NULL
          AND status IN ('open', 'open_iterating')
          AND surface IN ('chat', 'chat_widget')
          AND (chat_conversation_id = $1 OR user_id = $2)
        ORDER BY pending_verify_at DESC
        LIMIT 5`,
      [safeConvo, payload.userId],
    )
    return NextResponse.json({
      pending: rows.map(r => ({
        bugReportId: Number(r.id),
        deploymentUrl: r.last_deployment_url ?? null,
        pendingSince: r.pending_verify_at instanceof Date
          ? r.pending_verify_at.toISOString()
          : String(r.pending_verify_at ?? ''),

        prompt:
          "Heads up — a fix for the issue you reported just shipped. " +
          "Could you give it another try and reply 'fixed' if it's working, " +
          "or 'still broken' (with any new details)? " +
          "FAQ for common questions: https://example.com/#faq",
      })),
    })
  } catch (err: any) {
    console.error('[chat/pending] failed:', err?.message)
    return NextResponse.json({ pending: [] })
  }
}
