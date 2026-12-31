import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { parseMentomStatementText } from '@/lib/mentom-statement-parser'
import { upsertStatementDraft, listStatements } from '@/lib/processor-statements'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const statements = await listStatements()
    return NextResponse.json({ statements })
  } catch (err: any) {
    console.error('[processor-statements] list failed:', err?.message)
    return NextResponse.json({ error: 'Failed to list statements' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    const body = await request.json().catch(() => ({}))
    const text = typeof body.text === 'string' ? body.text : ''
    if (!text.trim()) {
      return NextResponse.json({ error: 'No statement text provided' }, { status: 400 })
    }
    const parsed = parseMentomStatementText(text)
    if (!parsed.period) {
      return NextResponse.json({ error: 'Could not determine the statement period' }, { status: 422 })
    }
    const record = await upsertStatementDraft(parsed, {
      sourceFilename: typeof body.sourceFilename === 'string' ? body.sourceFilename : null,
      importedBy: auth.user.id,
    })
    return NextResponse.json({ record })
  } catch (err: any) {
    console.error('[processor-statements] save failed:', err?.message)
    return NextResponse.json({ error: 'Failed to save statement' }, { status: 500 })
  }
}
