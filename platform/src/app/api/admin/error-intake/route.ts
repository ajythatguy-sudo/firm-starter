import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import { signatureForError } from '@/lib/bug-report-linker'
import { logClaudeEvent } from '@/lib/claude-events'
import { maybeEmailAboutError } from '@/lib/error-alert'

export const dynamic = 'force-dynamic'

const ERROR_INTAKE_SECRET = process.env.ERROR_INTAKE_SECRET

interface DrainEntry {
  level?: string
  message?: string
  source?: string
  type?: string
  function?: string

  requestPath?: string

}

export async function POST(request: NextRequest) {

  const authHeader = request.headers.get('authorization') ?? ''
  if (!ERROR_INTAKE_SECRET) {

    console.warn('[error-intake] ERROR_INTAKE_SECRET not configured — rejecting')
    return NextResponse.json({ ok: true, ignored: 'unconfigured' })
  }
  const expected = `Bearer ${ERROR_INTAKE_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b)
  if (!valid) {
    return NextResponse.json({ ok: true, ignored: 'unauthorized' })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' })
  }
  const entries: DrainEntry[] = Array.isArray(body)
    ? (body as DrainEntry[])
    : [body as DrainEntry]

  let processed = 0
  let skipped = 0

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') { skipped++; continue }
    if (entry.level && !['error', 'fatal'].includes(entry.level.toLowerCase())) {
      skipped++; continue
    }
    const message = String(entry.message ?? '').trim()
    if (!message) { skipped++; continue }

    try {
      const parsed = parseErrorMessage(message)
      const signature = signatureForError(parsed)

      await sql.query(
        `INSERT INTO error_reports (signature, error_class, message, file_path, line, stack)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (signature) DO UPDATE SET
           count = error_reports.count + 1,
           last_seen = NOW(),
           message = COALESCE(EXCLUDED.message, error_reports.message),
           stack   = COALESCE(EXCLUDED.stack,   error_reports.stack)`,
        [
          signature,
          parsed.errorClass,
          parsed.message,
          parsed.filePath,
          parsed.line,
          parsed.stack,
        ],
      )

      const { rows } = await sql.query(
        `SELECT id, count FROM error_reports WHERE signature = $1`,
        [signature],
      )
      const errorReportId = rows[0]?.id as number | undefined

      const count = Number(rows[0]?.count) || 1
      const firstSeen = count === 1

      if (firstSeen || count % 100 === 0) {
        await logClaudeEvent({
          type: 'bug_intake',
          surface: 'logdrain',
          errorReportId: errorReportId ?? null,
          data: {
            signature: signature.slice(0, 12),
            errorClass: parsed.errorClass,
            filePath: parsed.filePath,
            line: parsed.line,
            messageSnippet: parsed.message.slice(0, 200),
            firstSeen,
            count,
          },
        })
      }

      void maybeEmailAboutError({
        errorReportId: errorReportId ?? null,
        signature,
        errorClass: parsed.errorClass,
        message: parsed.message,
        filePath: parsed.filePath,
        line: parsed.line,
        stack: parsed.stack,
        count: Number(rows[0]?.count) || 1,
        firstSeen,
      })

      processed++
    } catch (err: any) {

      console.warn('[error-intake] entry processing failed:', err?.message)
      skipped++
    }
  }

  return NextResponse.json({ ok: true, processed, skipped })
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    endpoint: '/api/admin/error-intake',
    method: 'POST',
    auth: 'Bearer <ERROR_INTAKE_SECRET>',
    configured: !!ERROR_INTAKE_SECRET,
  })
}

const RE_ERROR_CLASS = /^([A-Z][a-zA-Z]+(?:Error|Exception)):\s*/
const RE_STACK_FRAME = /at\s+(?:\S+\s+\()?(.+?):(\d+)(?::\d+)?\)?$/m

function parseErrorMessage(raw: string): {
  errorClass: string | null
  message: string
  filePath: string | null
  line: number | null
  stack: string
} {

  const firstLine = raw.split('\n', 1)[0] ?? ''
  const classMatch = firstLine.match(RE_ERROR_CLASS)
  const errorClass = classMatch ? classMatch[1] : null
  const message = errorClass ? firstLine.slice(classMatch![0].length) : firstLine

  const lines = raw.split('\n').slice(1)
  let filePath: string | null = null
  let line: number | null = null
  for (const l of lines) {
    const m = l.match(RE_STACK_FRAME)
    if (!m) continue
    const path = m[1].trim()
    if (path.includes('node_modules/')) continue
    filePath = path.replace(/^.*?(src\/)/, '$1')
    line = parseInt(m[2], 10) || null
    if (filePath.startsWith('src/')) break
  }

  if (!filePath) {
    for (const l of lines) {
      const m = l.match(RE_STACK_FRAME)
      if (m) {
        filePath = m[1].trim().replace(/^.*?(src\/)/, '$1')
        line = parseInt(m[2], 10) || null
        break
      }
    }
  }

  return {
    errorClass,
    message: message.slice(0, 1000),
    filePath: filePath?.slice(0, 500) ?? null,
    line,
    stack: raw.slice(0, 4000),
  }
}
