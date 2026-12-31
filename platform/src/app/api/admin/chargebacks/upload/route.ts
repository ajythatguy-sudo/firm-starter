import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { parseChargebacksCsv, upsertChargebacks } from '@/lib/chargebacks'
import { matchAndFlagChargebacks } from '@/lib/chargeback-match'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    let csv = ''
    const contentType = request.headers.get('content-type') || ''
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      const file = form.get('file')
      if (file && typeof file !== 'string') {
        csv = await (file as File).text()
      }
    } else {
      const body = await request.json().catch(() => ({}))
      csv = typeof body.csv === 'string' ? body.csv : ''
    }
    if (!csv.trim()) {
      return NextResponse.json({ error: 'No CSV provided' }, { status: 400 })
    }
    const parsed = parseChargebacksCsv(csv)
    if (parsed.familyCount === 0) {
      return NextResponse.json(
        { error: 'No chargeback rows found — is this the Mentom chargebacks export?', warnings: parsed.warnings },
        { status: 422 },
      )
    }
    const { upserted } = await upsertChargebacks(parsed.families)

    let match: { matched: number; ambiguous: number; unmatched: number; usersFlagged: number } | null = null
    try {
      const actor = auth.user?.email || 'admin'
      const r = await matchAndFlagChargebacks({ apply: true, actor, onlyUnmatched: true })
      match = {
        matched: r.matched,
        ambiguous: r.ambiguous,
        unmatched: r.unmatched,
        usersFlagged: r.usersFlagged,
      }
    } catch (e: any) {
      console.error('[chargebacks/upload] match+flag failed (import still saved):', e?.message)
    }

    return NextResponse.json({
      rowCount: parsed.rowCount,
      familyCount: parsed.familyCount,
      upserted,
      match,
      warnings: parsed.warnings,
    })
  } catch (err: any) {

    console.error('[chargebacks/upload] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to import chargebacks' }, { status: 500 })
  }
}
