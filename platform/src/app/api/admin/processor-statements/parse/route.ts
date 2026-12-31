import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { extractPdfText } from '@/lib/pdf-extract'
import { parseMentomStatementText } from '@/lib/mentom-statement-parser'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response

  try {
    const contentType = request.headers.get('content-type') || ''
    let text = ''
    let sourceFilename: string | null = null

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      const file = form.get('file')
      if (!file || typeof file === 'string') {
        return NextResponse.json({ error: 'No PDF file provided' }, { status: 400 })
      }
      sourceFilename = (file as File).name || null
      const buf = Buffer.from(await (file as File).arrayBuffer())
      text = await extractPdfText(buf)
    } else {
      const body = await request.json().catch(() => ({}))
      text = typeof body.text === 'string' ? body.text : ''
      sourceFilename = typeof body.sourceFilename === 'string' ? body.sourceFilename : null
    }

    if (!text.trim()) {
      return NextResponse.json({ error: 'Could not extract any text from the statement' }, { status: 422 })
    }

    const parsed = parseMentomStatementText(text)

    return NextResponse.json({ parsed, sourceFilename, text })
  } catch (err: any) {

    console.error('[processor-statements/parse] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to parse statement' }, { status: 500 })
  }
}
