import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema, getActiveGiveaway } from '@/lib/db'
import { listSubmissionsForAdmin, moderateSubmission } from '@/lib/giveaway-submissions'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin access required', status: 403 as const }
  return { user }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  let giveawayId = request.nextUrl.searchParams.get('giveawayId') || ''
  if (!giveawayId) {
    const g = await getActiveGiveaway()
    giveawayId = g?.id || ''
  }
  if (!giveawayId) return NextResponse.json({ submissions: [], giveawayId: null })
  const status = request.nextUrl.searchParams.get('status') as any
  const submissions = await listSubmissionsForAdmin(giveawayId, status || undefined)
  return NextResponse.json({ giveawayId, submissions })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const submissionId = typeof body.submissionId === 'string' ? body.submissionId : ''
  if (!submissionId) return NextResponse.json({ error: 'submissionId required' }, { status: 400 })
  const updated = await moderateSubmission({
    submissionId,
    status: body.status,
    score: body.score,
    featured: body.featured,
    notes: body.notes,
    moderatedBy: auth.user!.email || 'admin',
  })
  if (!updated) return NextResponse.json({ error: 'Submission not found' }, { status: 404 })
  return NextResponse.json({ success: true, submission: updated })
}
