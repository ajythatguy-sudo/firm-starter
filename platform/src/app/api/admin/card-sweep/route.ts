import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema } from '@/lib/db'
import { runCardSweepBatch, getCardClusters } from '@/lib/card-sweep'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const result = await runCardSweepBatch({
      cursor: typeof body?.cursor === 'string' ? body.cursor : null,
      limit: body?.limit,
    })
    return NextResponse.json(result)
  } catch (err: any) {
    console.error('[card-sweep] batch failed:', err?.message)
    return NextResponse.json({ error: 'Card sweep batch failed' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    await ensureSchema()
    const url = new URL(request.url)
    const minUsers = Number(url.searchParams.get('minUsers')) || undefined
    const clusters = await getCardClusters({ minUsers })
    return NextResponse.json({ clusters, count: clusters.length })
  } catch (err: any) {
    console.error('[card-sweep] cluster report failed:', err?.message)
    return NextResponse.json({ error: 'Cluster report failed' }, { status: 500 })
  }
}
