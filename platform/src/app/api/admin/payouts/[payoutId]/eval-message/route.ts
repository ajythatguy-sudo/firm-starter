import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPayoutRequestById, ensureSchema } from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const MAX_MESSAGE_LENGTH = 8000

export async function PATCH(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rl) return rl

    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    const body = await request.json().catch(() => null)
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    if (!message) {
      return NextResponse.json({ error: 'message (non-empty string) is required' }, { status: 400 })
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: `message exceeds ${MAX_MESSAGE_LENGTH} characters` }, { status: 413 })
    }

    const evalGeneration = Number.isFinite(Number(body?.evalGeneration))
      ? Number(body.evalGeneration)
      : null

    const payout = await getPayoutRequestById(params.payoutId)
    if (!payout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })

    const result = evalGeneration != null
      ? await sql.query(
          `UPDATE payout_requests SET ai_eval_message = $1, updated_at = NOW()
            WHERE id = $2 AND COALESCE(ai_eval_generation, 0) = $3`,
          [message, params.payoutId, evalGeneration],
        )
      : await sql.query(
          `UPDATE payout_requests SET ai_eval_message = $1, updated_at = NOW() WHERE id = $2`,
          [message, params.payoutId],
        )
    if (evalGeneration != null && result.rowCount === 0) {
      return NextResponse.json({
        error: 'The evaluation has been re-run since this report was opened — your edit was NOT saved. Close the modal, re-open the latest report, and edit that draft.',
      }, { status: 409 })
    }

    await logClaudeEvent({
      type: 'payout_eval_message_edited',
      surface: 'admin',
      userId: payout.userId,
      data: {
        payoutId: params.payoutId,
        editedByAdminId: admin.id,
        evalGeneration,
        messageLength: message.length,
      },
    }).catch(err => console.warn('[Admin Payouts] eval-message audit log failed:', err?.message))

    return NextResponse.json({ ok: true, message })
  } catch (error: any) {
    console.error('[Admin Payouts] eval-message PATCH error:', error)
    return NextResponse.json({ error: 'Failed to save message' }, { status: 500 })
  }
}
