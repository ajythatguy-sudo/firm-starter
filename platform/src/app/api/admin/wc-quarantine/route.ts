import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getWcStreamQuarantineRow,
  listWcStreamQuarantineRows,
  resolveWcStreamQuarantineRow,
  upsertWcFillFromQuarantine,
} from '@/lib/db'
import { parseQuarantinedWcOrderFill } from '@/lib/wc-quarantine-resolve'

export const dynamic = 'force-dynamic'

const MIN_NOTE_LENGTH = 10

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  }
  const payload = verifyToken(token)
  if (!payload) {
    return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  }
  const user = await getUserById(payload.userId)
  if (!user || !user.isAdmin) {
    return { error: NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 }) }
  }
  return { user }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    const url = new URL(request.url)
    const rows = await listWcStreamQuarantineRows({
      unresolvedOnly: url.searchParams.get('resolved') !== '1',
      externalAccountId: url.searchParams.get('account'),
      limit: Number(url.searchParams.get('limit') ?? 200),
    })
    return NextResponse.json({ rows })
  } catch (error: any) {
    console.error('[WcQuarantine] GET failed:', error?.message)
    return NextResponse.json({ error: 'Failed to list quarantine rows' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const redisMessageId = String(body?.redisMessageId ?? '').trim()
    const resolution = String(body?.resolution ?? '').trim()
    const note = String(body?.note ?? '').trim()

    if (!redisMessageId) {
      return NextResponse.json({ error: 'redisMessageId is required' }, { status: 400 })
    }
    if (resolution !== 'reingest' && resolution !== 'dismiss') {
      return NextResponse.json({ error: "resolution must be 'reingest' or 'dismiss'" }, { status: 400 })
    }
    if (note.length < MIN_NOTE_LENGTH) {
      return NextResponse.json({
        error: `note is required (min ${MIN_NOTE_LENGTH} chars) — it is the permanent audit record for this resolution.`,
      }, { status: 400 })
    }

    const row = await getWcStreamQuarantineRow(redisMessageId)
    if (!row) {
      return NextResponse.json({ error: 'Quarantine row not found' }, { status: 404 })
    }
    if (row.resolvedAt != null) {
      return NextResponse.json({ error: `Already resolved (${row.resolution}) at ${row.resolvedAt}` }, { status: 409 })
    }

    if (resolution === 'reingest') {
      const parsed = parseQuarantinedWcOrderFill({
        redisMessageId,
        externalAccountId: row.externalAccountId ?? '',
        rawFields: row.rawFields,
      })
      if (!parsed.ok) {
        return NextResponse.json({
          error: 'Frame still does not parse into a trustworthy fill — not re-ingested.',
          parseReason: parsed.reason,
        }, { status: 422 })
      }
      await upsertWcFillFromQuarantine(parsed.fill)
    }

    const resolved = await resolveWcStreamQuarantineRow({
      redisMessageId,
      resolution: resolution === 'reingest' ? 'reingested' : 'dismissed',
      resolvedBy: auth.user.id,
      note,
    })
    if (!resolved) {
      return NextResponse.json({ error: 'Row was resolved concurrently — nothing changed' }, { status: 409 })
    }
    return NextResponse.json({ resolved })
  } catch (error: any) {
    console.error('[WcQuarantine] POST failed:', error?.message)
    return NextResponse.json({ error: 'Failed to resolve quarantine row' }, { status: 500 })
  }
}
