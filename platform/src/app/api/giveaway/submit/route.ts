import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getActiveGiveaway } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { checkSubmissionEligibility, upsertSubmission, getUserSubmission } from '@/lib/giveaway-submissions'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  await ensureSchema()
  const giveaway = await getActiveGiveaway()
  if (!giveaway) return NextResponse.json({ giveaway: null, eligibility: { eligible: false }, submission: null })
  const [eligibility, submission] = await Promise.all([
    checkSubmissionEligibility(payload.userId),
    getUserSubmission(giveaway.id, payload.userId),
  ])
  return NextResponse.json({
    giveaway: { id: giveaway.id, title: giveaway.title },
    eligibility,
    submission,
  })
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

  const rl = await rateLimit(request, { maxRequests: 8, windowMs: 60_000, message: 'Too many submissions. Please wait a minute.' }, payload.userId)
  if (rl) return rl

  await ensureSchema()
  const giveaway = await getActiveGiveaway()
  if (!giveaway) return NextResponse.json({ error: 'No active giveaway.' }, { status: 400 })

  const eligibility = await checkSubmissionEligibility(payload.userId)
  if (!eligibility.eligible) {
    return NextResponse.json({ error: eligibility.message || 'Not eligible to enter.', reason: eligibility.reason }, { status: 403 })
  }

  const body = await request.json().catch(() => ({}))
  const result = await upsertSubmission({
    giveawayId: giveaway.id,
    userId: payload.userId,
    videoUrl: typeof body.videoUrl === 'string' ? body.videoUrl : '',
    title: typeof body.title === 'string' ? body.title : undefined,
    caption: typeof body.caption === 'string' ? body.caption : undefined,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
  return NextResponse.json({
    success: true,
    submission: result.submission,
    message: 'Submission received. Our team reviews entries before they appear in the showcase.',
  })
}
