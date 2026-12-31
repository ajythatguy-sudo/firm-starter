import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { confirmStatement } from '@/lib/processor-statements'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { period: string } }) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const result = await confirmStatement(params.period, auth.user.id)
    if (!result.ok) {
      const status = result.reason === 'not_found' ? 404 : 409
      return NextResponse.json({ ok: false, reason: result.reason, record: result.record ?? null }, { status })
    }
    return NextResponse.json({ ok: true, record: result.record })
  } catch (err: any) {
    console.error('[processor-statements/confirm] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to confirm statement' }, { status: 500 })
  }
}
