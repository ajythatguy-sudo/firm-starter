import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { getStatement, deleteStatement } from '@/lib/processor-statements'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: { period: string } }) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const record = await getStatement(params.period)
    if (!record) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ record })
  } catch (err: any) {
    console.error('[processor-statements/[period]] get failed:', err?.message)
    return NextResponse.json({ error: 'Failed to load statement' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: { period: string } }) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const ok = await deleteStatement(params.period)
    return NextResponse.json({ ok })
  } catch (err: any) {
    console.error('[processor-statements/[period]] delete failed:', err?.message)
    return NextResponse.json({ error: 'Failed to delete statement' }, { status: 500 })
  }
}
