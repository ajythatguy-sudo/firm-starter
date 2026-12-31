import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, listGiveaways, createGiveaway, updateGiveaway, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return { error: 'Admin only', status: 403 as const }
  return { admin }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const giveaways = await listGiveaways()
  return NextResponse.json({ giveaways })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  if (!body.slug || !body.title || !body.endsAt) {
    return NextResponse.json({ error: 'slug, title, endsAt required' }, { status: 400 })
  }
  const giveaway = await createGiveaway({
    slug: body.slug,
    title: body.title,
    description: body.description,
    prizeLabel: body.prizeLabel,
    heroImageUrl: body.heroImageUrl,
    videoUrl: body.videoUrl,
    requiredPromoCode: body.requiredPromoCode,
    startsAt: body.startsAt,
    endsAt: body.endsAt,
  })
  if (!giveaway) return NextResponse.json({ error: 'Failed to create' }, { status: 500 })
  return NextResponse.json({ giveaway })
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  if (!body.id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  const giveaway = await updateGiveaway(body.id, body)
  if (!giveaway) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ giveaway })
}
