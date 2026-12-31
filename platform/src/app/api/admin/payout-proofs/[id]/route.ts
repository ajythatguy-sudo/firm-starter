import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, hidePayoutProof, unhidePayoutProof, getPayoutProofById } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  let body: { hidden?: boolean; reason?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }

  const existing = await getPayoutProofById(params.id)
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (body.hidden === true) {
    const ok = await hidePayoutProof(params.id, body.reason || '(no reason given)', admin.id)
    return NextResponse.json({ ok, hidden: true })
  }
  if (body.hidden === false) {
    const ok = await unhidePayoutProof(params.id)
    return NextResponse.json({ ok, hidden: false })
  }
  return NextResponse.json({ error: '`hidden` (boolean) is required' }, { status: 400 })
}
