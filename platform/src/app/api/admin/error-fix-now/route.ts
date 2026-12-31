import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { proposeFixForError } from '@/lib/error-fix-agent'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  try {

    const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rl) return rl

    const auth = await authorize(request)
    if (!auth.ok) return NextResponse.json({ error: auth.reason }, { status: auth.status })

    const body = await request.json().catch(() => null)
    const errorReportId = Number(body?.errorReportId)
    const bypassCooldown = !!body?.bypassCooldown
    if (!errorReportId || Number.isNaN(errorReportId)) {
      return NextResponse.json({ error: 'errorReportId is required' }, { status: 400 })
    }

    const result = await proposeFixForError(errorReportId, { bypassCooldown })
    if (!result.ok) {

      const status =
        result.reason === 'cap' ? 429 :
        result.reason === 'cooldown' ? 429 :
        result.reason === 'iteration_cap' ? 429 :
        result.reason === 'safety_floor' ? 400 :
        result.reason === 'unknown_error_report' ? 404 :
        result.reason === 'unknown_target_file' ? 404 :
        result.reason === 'no_api_key' ? 503 :
        result.reason === 'invalid_diff' ? 422 :
        result.reason === 'diff_too_big' ? 422 :
        result.reason === 'diff_apply_failed' ? 422 :
        result.reason === 'github_error' ? 502 :
        500
      return NextResponse.json({ ok: false, reason: result.reason, detail: result.detail }, { status })
    }

    return NextResponse.json({
      ok: true,
      proposalId: result.proposalId,
      prNumber: result.prNumber,
      prUrl: result.prUrl,
      iteration: result.iteration,
    })
  } catch (err: any) {
    console.error('[error-fix-now] error:', err?.message)
    return NextResponse.json({ error: err?.message || 'failed' }, { status: 500 })
  }
}

interface AuthOk { ok: true; viaAdmin: boolean; viaBot: boolean }
interface AuthFail { ok: false; reason: string; status: number }

async function authorize(request: NextRequest): Promise<AuthOk | AuthFail> {

  const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
  const authHeader = request.headers.get('authorization') ?? ''
  if (botSecret && authHeader.startsWith('Bearer ')) {
    const provided = authHeader.slice('Bearer '.length)
    const a = Buffer.from(provided)
    const b = Buffer.from(botSecret)
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { ok: true, viaAdmin: false, viaBot: true }
    }
    return { ok: false, reason: 'invalid bearer', status: 401 }
  }

  const token = request.cookies.get('token')?.value
  if (!token) return { ok: false, reason: 'not authenticated', status: 401 }
  const payload = verifyToken(token)
  if (!payload) return { ok: false, reason: 'invalid token', status: 401 }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { ok: false, reason: 'not authorized', status: 403 }
  return { ok: true, viaAdmin: true, viaBot: false }
}
