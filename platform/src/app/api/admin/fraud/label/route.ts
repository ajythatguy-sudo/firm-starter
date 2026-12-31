import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  ensureSchema,
  setFraudCaseLabel,
  getFraudCaseLabels,
  FRAUD_LABEL_VALUES,
  type FraudLabelValue,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error
    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const subjectType = body?.subjectType === 'user' ? 'user' : body?.subjectType === 'ring' ? 'ring' : null
    const subjectKey = typeof body?.subjectKey === 'string' ? body.subjectKey.trim().slice(0, 128) : ''
    const label = FRAUD_LABEL_VALUES.includes(body?.label) ? (body.label as FraudLabelValue) : null
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 2000) : null

    if (!subjectType || !subjectKey || !label) {
      return NextResponse.json(
        { error: `Body needs subjectType ('ring'|'user'), subjectKey, and label (${FRAUD_LABEL_VALUES.join('|')})` },
        { status: 400 },
      )
    }

    await setFraudCaseLabel({ subjectType, subjectKey, label, note, actorId: auth.adminId })
    console.warn(`[Admin/fraud-label] ${auth.adminId} labeled ${subjectType}:${subjectKey} = ${label}`)
    const labels = await getFraudCaseLabels([subjectKey])
    return NextResponse.json({ ok: true, label: labels[subjectKey] ?? null })
  } catch (error: any) {
    console.error('[Admin/fraud-label POST] error:', error?.message)
    return NextResponse.json({ error: 'Label failed' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error
    const raw = request.nextUrl.searchParams.get('subjectKeys') || ''
    const keys = raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 200)
    const labels = await getFraudCaseLabels(keys)
    return NextResponse.json({ ok: true, labels })
  } catch (error: any) {
    console.error('[Admin/fraud-label GET] error:', error?.message)
    return NextResponse.json({ error: 'Label fetch failed' }, { status: 500 })
  }
}
