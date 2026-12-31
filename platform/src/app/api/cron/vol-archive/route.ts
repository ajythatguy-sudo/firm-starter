import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureVolArchiveSchema,
  pickVolArchiveCandidates,
  syncVolAccountArchive,
} from '@/lib/vol-archive'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const BATCH = 12
const BUDGET_MS = 240_000

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  try {
    await ensureVolArchiveSchema()
  } catch (err: any) {
    console.error('[cron/vol-archive] schema failed:', err?.message)
    return NextResponse.json({ ok: false, error: 'schema', detail: err?.message })
  }

  const results: Array<{ id: string; ok: boolean; t: number; e: number; s: number; err?: string }> = []
  let candidates: string[] = []
  try {
    candidates = await pickVolArchiveCandidates(BATCH)
  } catch (err: any) {
    console.error('[cron/vol-archive] candidate pick failed:', err?.message)
    return NextResponse.json({ ok: false, error: 'candidates', detail: err?.message })
  }

  for (const id of candidates) {
    if (Date.now() - startedAt > BUDGET_MS) break
    const r = await syncVolAccountArchive(id)
    results.push({ id, ok: r.ok, t: r.trades, e: r.executions, s: r.snapshots, err: r.error })
    if (!r.ok) console.warn(`[cron/vol-archive] ${id}: ${r.error}`)
  }

  const synced = results.filter(r => r.ok).length
  console.log(`[cron/vol-archive] synced ${synced}/${results.length} account(s), ` +
    `${results.reduce((n, r) => n + r.t, 0)} trades / ${results.reduce((n, r) => n + r.e, 0)} fills`)
  return NextResponse.json({ ok: true, attempted: results.length, synced, results })
}
