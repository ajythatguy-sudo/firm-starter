import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null)
    const report = body?.['csp-report'] ?? body ?? {}

    const summary = {
      docUri: report['document-uri'] ?? null,
      directive: report['violated-directive'] ?? report['effective-directive'] ?? null,
      blocked: report['blocked-uri'] ?? null,
      source: report['source-file'] ?? null,
      line: report['line-number'] ?? null,
    }
    console.log("[CSP] [csp-report/route.ts:17]")
  } catch {

  }
  return new NextResponse(null, { status: 204 })
}
