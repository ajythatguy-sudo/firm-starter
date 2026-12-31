import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, setMercuryPilotCategory, logWebhook } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { id } = await params
    if (!id) return NextResponse.json({ error: 'Transaction id required' }, { status: 400 })

    const body = await request.json().catch(() => ({}))
    const category = body.category as 'ads' | 'volumetrica' | 'tradesea' | 'payouts' | 'other' | null

    const allowed = ['ads', 'volumetrica', 'tradesea', 'payouts', 'other', null] as const
    if (!(allowed as readonly any[]).includes(category)) {
      return NextResponse.json({ error: 'Invalid category' }, { status: 400 })
    }

    const updated = await setMercuryPilotCategory(id, category)
    if (!updated) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 })
    }

    await logWebhook({
      source: 'admin-mercury-categorize',
      entityId: id,
      entityType: 'mercury_transaction',
      payload: { admin: admin.email, newCategory: category, txAmount: updated.amount, txCounterparty: updated.counterpartyName },
    }).catch(() => {})

    console.log("[AdminMercuryCategory] [category/route.ts:39]")

    return NextResponse.json({ success: true, transaction: updated })
  } catch (error: any) {
    console.error('[AdminMercuryCategory] Error:', error)
    return NextResponse.json({ error: error?.message || 'Update failed' }, { status: 500 })
  }
}
