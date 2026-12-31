import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

const ALLOWED_PAGE_SIZES = [25, 50, 100]

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await ensureSchema()

    const sp = request.nextUrl.searchParams
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1)
    let pageSize = parseInt(sp.get('pageSize') || '25', 10) || 25
    if (!ALLOWED_PAGE_SIZES.includes(pageSize)) pageSize = 25
    const q = (sp.get('q') || '').trim()
    const offset = (page - 1) * pageSize

    const where = q
      ? `WHERE (
           u.email ILIKE $1 OR u.name ILIKE $1 OR u.surname ILIKE $1
           OR a.vol_header ILIKE $1 OR a.volumetrica_account_id ILIKE $1
           OR ag.signature_name ILIKE $1 OR ag.order_number ILIKE $1
         )`
      : ''
    const likeParam = `%${q}%`

    const countSql = `SELECT COUNT(*)::int AS n
      FROM account_agreements ag
      LEFT JOIN users u    ON u.id = ag.user_id
      LEFT JOIN accounts a ON a.id = ag.account_id
      ${where}`
    const countRes = await sql.query(countSql, q ? [likeParam] : [])
    const filteredTotal = countRes.rows[0]?.n || 0

    const listSql = `SELECT
         ag.id, ag.account_id, ag.order_number, ag.account_size, ag.account_type,
         ag.provider, ag.agreement_version, ag.signature_name,
         ag.signature_matched_holder, ag.account_holder_name, ag.accepted_at, ag.ip_address,
         u.email AS user_email, u.name AS user_name, u.surname AS user_surname,
         a.vol_header AS account_vol_header, a.status AS account_status,
         a.volumetrica_account_id AS volumetrica_account_id
       FROM account_agreements ag
       LEFT JOIN users u    ON u.id = ag.user_id
       LEFT JOIN accounts a ON a.id = ag.account_id
       ${where}
       ORDER BY ag.accepted_at DESC
       LIMIT ${q ? '$2' : '$1'} OFFSET ${q ? '$3' : '$2'}`
    const listParams = q ? [likeParam, pageSize, offset] : [pageSize, offset]
    const result = await sql.query(listSql, listParams)

    const agreements = result.rows.map(row => ({
      id: row.id,
      accountId: row.account_id,
      orderNumber: row.order_number,
      accountSize: row.account_size,
      accountType: row.account_type,
      provider: row.provider,
      agreementVersion: row.agreement_version,
      signatureName: row.signature_name,
      signatureMatchedHolder: row.signature_matched_holder,
      accountHolderName: row.account_holder_name,
      acceptedAt: row.accepted_at,
      ipAddress: row.ip_address,
      userEmail: row.user_email,
      userName: [row.user_name, row.user_surname].filter(Boolean).join(' ').trim() || null,
      accountVolHeader: row.account_vol_header,
      accountStatus: row.account_status,
      volumetricaAccountId: row.volumetrica_account_id,
    }))

    const summaryRes = await sql.query(
      `SELECT
         COUNT(*)::int                                                 AS total,
         COUNT(*) FILTER (WHERE account_type = 'funded')::int          AS funded,
         COUNT(*) FILTER (WHERE account_type = 'evaluation')::int      AS evaluation,
         COUNT(*) FILTER (WHERE signature_matched_holder = FALSE)::int AS unmatched
       FROM account_agreements`
    )
    const s = summaryRes.rows[0] || {}

    return NextResponse.json({
      agreements,
      summary: {
        total: s.total || 0,
        funded: s.funded || 0,
        evaluation: s.evaluation || 0,
        unmatched: s.unmatched || 0,
      },
      pagination: {
        page,
        pageSize,
        filteredTotal,
        totalPages: Math.max(1, Math.ceil(filteredTotal / pageSize)),
      },
    })
  } catch (error: any) {
    console.error('[admin agreements] GET error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to load agreements' }, { status: 500 })
  }
}
