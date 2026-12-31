import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { matchKnownFix, summarizeMatch } from '@/lib/known-fixes'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const rl = await rateLimit(request, RateLimitPresets.API_GENERAL)
  if (rl) return rl

  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }
  const message = String(body?.message ?? '').slice(0, 4000)
  if (!message) return NextResponse.json({ error: 'message is required' }, { status: 400 })

  const match = matchKnownFix({
    message,
    stack: body?.stack ? String(body.stack).slice(0, 8000) : null,
    filePath: body?.filePath ? String(body.filePath).slice(0, 500) : null,
    signature: body?.signature ? String(body.signature).slice(0, 200) : null,
  })

  if (!match) {
    return NextResponse.json({ matched: false })
  }

  return NextResponse.json({
    matched: true,
    fix: {
      id: match.fix.id,
      name: match.fix.name,
      description: match.fix.description,
      action: match.fix.action,
      matchedSubstrings: match.matchedSubstrings,
      matchedFilePath: match.matchedFilePath,
      matchedSignature: match.matchedSignature,
    },
    summary: summarizeMatch(match),
  })
}
