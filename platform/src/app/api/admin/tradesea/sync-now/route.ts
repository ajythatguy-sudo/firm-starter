import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { runRithmicSync } from '@/lib/rithmic/sync'

export const dynamic = 'force-dynamic'
export const maxDuration = 90

export async function POST(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    const result = await runRithmicSync()
    return NextResponse.json({ ok: true, ...result })
  } catch (err: any) {
    console.error('[api/admin/tradesea/sync-now] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
