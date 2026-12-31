import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

const MATCH_MODES = ['word', 'substring', 'regex'] as const
type MatchMode = typeof MATCH_MODES[number]

const KEYWORD_MAX = 200
const NOTICE_MAX = 1000

interface RuleRow {
  id: number
  keyword: string
  match_mode: MatchMode
  notice_text: string | null
  enabled: boolean
  hit_count: number
  last_hit_at: string | null
  created_by: string | null
  created_at: string
}

interface HitRow {
  id: number
  rule_id: number
  keyword: string
  match_mode: MatchMode | null
  matched_text: string | null
  message_text: string
  discord_user_id: string | null
  discord_username: string | null
  channel_id: string | null
  channel_name: string | null
  message_id: string | null
  action: string | null
  deleted: boolean
  created_at: string
}

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 } as const
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 } as const
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return { error: 'Admin only', status: 403 } as const
  return { user } as const
}

function regexKeywordError(pattern: string): string | null {
  try {

    new RegExp(pattern, 'i')
  } catch (err: any) {
    return `Invalid regex: ${err?.message ?? 'does not compile'}`
  }
  if (/[(\[][^)\]]*[+*][^)\]]*[)\]]\s*[+*{]/.test(pattern) || /[+*]\s*[+*]/.test(pattern)) {
    return 'This regex has nested/adjacent unbounded quantifiers (e.g. (a+)+) that can hang the bot. Simplify it or use “word”/“substring” mode.'
  }
  return null
}

const HITS_DEFAULT_LIMIT = 50
const HITS_MAX_LIMIT = 200

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const hitsFor = Number(request.nextUrl.searchParams.get('hits'))
    if (hitsFor) {
      if (!Number.isInteger(hitsFor) || hitsFor < 1) {
        return NextResponse.json({ error: 'hits must be a positive integer rule id' }, { status: 400 })
      }
      const rawLimit = Number(request.nextUrl.searchParams.get('limit'))
      const limit = Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.floor(rawLimit), HITS_MAX_LIMIT)
        : HITS_DEFAULT_LIMIT
      const { rows } = await sql.query(
        `SELECT id, rule_id, keyword, match_mode, matched_text, message_text,
                discord_user_id, discord_username, channel_id, channel_name,
                message_id, action, deleted, created_at
           FROM chat_moderation_hits
          WHERE rule_id = $1
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [hitsFor, limit],
      )
      return NextResponse.json({ hits: rows as HitRow[] })
    }

    const { rows } = await sql.query(
      `SELECT id, keyword, match_mode, notice_text, enabled,
              hit_count, last_hit_at, created_by, created_at
       FROM chat_moderation_rules
       ORDER BY enabled DESC, id DESC`,
    )
    return NextResponse.json({ rules: rows as RuleRow[] })
  } catch (err: any) {
    console.error('[chat-moderation GET]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const body = await request.json() as Partial<RuleRow>
    const keyword = String(body.keyword ?? '').trim()
    if (!keyword) {
      return NextResponse.json({ error: 'keyword is required' }, { status: 400 })
    }
    if (keyword.length > KEYWORD_MAX) {
      return NextResponse.json({ error: `keyword must be ${KEYWORD_MAX} characters or fewer` }, { status: 400 })
    }
    const matchMode = (body.match_mode ?? 'word') as MatchMode
    if (!MATCH_MODES.includes(matchMode)) {
      return NextResponse.json({ error: `match_mode must be one of ${MATCH_MODES.join(', ')}` }, { status: 400 })
    }
    if (matchMode === 'regex') {
      const re = regexKeywordError(keyword)
      if (re) return NextResponse.json({ error: re }, { status: 400 })
    }

    const { rows } = await sql.query(
      `INSERT INTO chat_moderation_rules
         (keyword, match_mode, notice_text, enabled, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        keyword,
        matchMode,
        body.notice_text ? String(body.notice_text).slice(0, NOTICE_MAX) : null,
        body.enabled !== false,
        (auth.user.email ?? '').slice(0, 120) || null,
      ],
    )
    return NextResponse.json({ ok: true, id: Number(rows[0].id) })
  } catch (err: any) {
    console.error('[chat-moderation POST]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    const body = await request.json() as Partial<RuleRow>

    if (body.match_mode !== undefined && !MATCH_MODES.includes(body.match_mode as MatchMode)) {
      return NextResponse.json({ error: `match_mode must be one of ${MATCH_MODES.join(', ')}` }, { status: 400 })
    }

    let newKeyword: string | undefined
    if (body.keyword !== undefined) {
      newKeyword = String(body.keyword).trim()
      if (!newKeyword) return NextResponse.json({ error: 'keyword cannot be blank' }, { status: 400 })
      if (newKeyword.length > KEYWORD_MAX) {
        return NextResponse.json({ error: `keyword must be ${KEYWORD_MAX} characters or fewer` }, { status: 400 })
      }
    }

    const needsExisting =
      (body.keyword !== undefined && body.match_mode === undefined) ||
      (body.match_mode === 'regex' && body.keyword === undefined)
    let existing: { keyword: string; match_mode: MatchMode } | null = null
    if (needsExisting) {
      const { rows } = await sql.query(
        `SELECT keyword, match_mode FROM chat_moderation_rules WHERE id = $1`,
        [id],
      )
      if (rows.length === 0) return NextResponse.json({ error: 'rule not found' }, { status: 404 })
      existing = { keyword: String(rows[0].keyword), match_mode: rows[0].match_mode as MatchMode }
    }
    const effectiveMode = (body.match_mode ?? existing?.match_mode) as MatchMode | undefined
    if (effectiveMode === 'regex') {
      const patternToCheck = newKeyword ?? existing?.keyword ?? ''
      const re = regexKeywordError(patternToCheck)
      if (re) return NextResponse.json({ error: re }, { status: 400 })
    }

    const sets: string[] = []
    const params: unknown[] = []
    const push = (frag: string, val: unknown) => { params.push(val); sets.push(`${frag} = $${params.length}`) }

    if (newKeyword !== undefined) push('keyword', newKeyword)
    if (body.match_mode !== undefined) push('match_mode', body.match_mode)
    if (body.notice_text !== undefined) {
      push('notice_text', body.notice_text ? String(body.notice_text).slice(0, NOTICE_MAX) : null)
    }
    if (body.enabled !== undefined) push('enabled', !!body.enabled)

    if (sets.length === 0) {
      return NextResponse.json({ error: 'no fields to update' }, { status: 400 })
    }
    sets.push(`updated_at = NOW()`)
    params.push(id)
    await sql.query(
      `UPDATE chat_moderation_rules SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params,
    )
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[chat-moderation PATCH]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await ensureSchema()
    const auth = await requireAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const id = Number(request.nextUrl.searchParams.get('id'))
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

    await sql.query(`DELETE FROM chat_moderation_rules WHERE id = $1`, [id])
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[chat-moderation DELETE]', err)
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 })
  }
}
