import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })

  try {
    const { rows } = await sql.query(
      `SELECT id, body, bug_report_id, proposal_id, created_at
       FROM ai_pipeline_toasts
       WHERE user_id = $1 AND delivered = FALSE
       ORDER BY created_at ASC
       LIMIT 5`,
      [payload.userId],
    )
    return NextResponse.json({
      toasts: rows.map((r: any) => ({
        id: Number(r.id),
        body: r.body,
        bugReportId: r.bug_report_id,
        proposalId: r.proposal_id,
        createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
      })),
    })
  } catch (err: any) {

    return NextResponse.json({ toasts: [] })
  }
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }
  const id = Number(body?.id)
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  try {

    await sql.query(
      `UPDATE ai_pipeline_toasts SET delivered = TRUE, delivered_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [id, payload.userId],
    )
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message })
  }
}
