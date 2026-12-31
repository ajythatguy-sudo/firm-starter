import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByEmail,
  createPasswordlessUser,
  setPendingAccountGrant,
  createAuthToken,
  logWebhook,
} from '@/lib/db'
import { provisionAccountForUser, GrantAccountError } from '@/lib/grant-account'
import { sendEarlySubmitCompEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

const COMP_MARKER = 'comp:eval-50k'

interface AffectedRow {
  payout_id: string
  user_id: string
  user_email: string
  user_name: string
  user_surname: string
  amount: string | number
  trading_days: number
  winning_days: number
  created_at: string
  admin_notes: string | null
}

async function findAffected(): Promise<AffectedRow[]> {
  const { rows } = await sql<AffectedRow>`
    SELECT pr.id            AS payout_id,
           pr.user_id       AS user_id,
           u.email          AS user_email,
           COALESCE(u.name, '')     AS user_name,
           COALESCE(u.surname, '')  AS user_surname,
           pr.amount        AS amount,
           pr.trading_days  AS trading_days,
           pr.winning_days  AS winning_days,
           pr.created_at    AS created_at,
           pr.admin_notes   AS admin_notes
    FROM payout_requests pr
    JOIN users u ON u.id = pr.user_id
    WHERE pr.status = 'rejected'
      AND pr.created_at >= NOW() - INTERVAL '14 days'
      AND pr.trading_days < 8
    ORDER BY pr.created_at DESC
  `
  return rows
}

interface UserGroup {
  email: string
  name: string
  surname: string
  payoutCount: number
  alreadyComped: boolean
  payouts: Array<{
    id: string
    tradingDays: number
    winningDays: number
    amount: number
    createdAt: string
  }>
}

function groupByEmail(rows: AffectedRow[]): UserGroup[] {
  const byEmail = new Map<string, AffectedRow[]>()
  for (const r of rows) {
    const key = r.user_email.toLowerCase()
    if (!byEmail.has(key)) byEmail.set(key, [])
    byEmail.get(key)!.push(r)
  }
  const groups: UserGroup[] = []
  Array.from(byEmail.entries()).forEach(([email, userRows]) => {
    const alreadyComped = userRows.some((r: AffectedRow) => (r.admin_notes ?? '').includes(`[${COMP_MARKER}:`))
    groups.push({
      email,
      name: userRows[0].user_name,
      surname: userRows[0].user_surname,
      payoutCount: userRows.length,
      alreadyComped,
      payouts: userRows.map((r: AffectedRow) => ({
        id: r.payout_id,
        tradingDays: r.trading_days,
        winningDays: r.winning_days,
        amount: Number(r.amount),
        createdAt: r.created_at,
      })),
    })
  })
  return groups.sort((a, b) => Number(a.alreadyComped) - Number(b.alreadyComped))
}

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const rows = await findAffected()
  const groups = groupByEmail(rows)
  return NextResponse.json({
    windowDays: 14,
    totalRejections: rows.length,
    uniqueUsers: groups.length,
    pendingComp: groups.filter(g => !g.alreadyComped).length,
    alreadyComped: groups.filter(g => g.alreadyComped).length,
    groups,
  })
}

interface CompResult {
  email: string
  ok: boolean
  status: 'comped' | 'already_comped' | 'grant_failed' | 'email_failed' | 'no_rows_found'
  detail?: string
  accountId?: string
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const body = await request.json()
  const emails: string[] = Array.isArray(body?.emails)
    ? body.emails.map((e: any) => String(e).toLowerCase().trim()).filter(Boolean)
    : []

  const reason: string | null =
    typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
  const relatedOrderId: string | null =
    typeof body?.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null

  if (emails.length === 0) {
    return NextResponse.json({ error: '`emails` array required' }, { status: 400 })
  }

  const compDate = new Date().toISOString().slice(0, 10)
  const compNote = `[${COMP_MARKER}:${compDate}]`

  const rows = await findAffected()
  const groups = groupByEmail(rows)
  const targetGroups = groups.filter(g => emails.includes(g.email.toLowerCase()))

  const results: CompResult[] = []

  for (const g of targetGroups) {
    if (g.alreadyComped) {
      results.push({ email: g.email, ok: true, status: 'already_comped' })
      continue
    }

    let accountId: string | undefined
    let setPwdToken: string | null = null
    let targetUserId: string | undefined

    try {
      const user = await getUserByEmail(g.email)
      targetUserId = user?.id
      if (!user) {

        const placeholder = await createPasswordlessUser({
          email: g.email,
          name: g.name,
          surname: g.surname,
        })
        targetUserId = placeholder.id
        await setPendingAccountGrant(placeholder.id, {
          accountType: 'evaluation',
          accountSize: 50000,
          billingStyle: 'standard',
          grantedByEmail: `admin-tool:comp-rejected:${admin.email}`,
          grantedAt: new Date().toISOString(),
        })
        setPwdToken = await createAuthToken({
          userId: placeholder.id,
          source: 'welcome_email',
          expiresInSeconds: 7 * 24 * 60 * 60,
          requestedBy: `admin-tool:comp-rejected:${admin.email}`,
        })
      } else if (!user.name || !user.surname) {

        await setPendingAccountGrant(user.id, {
          accountType: 'evaluation',
          accountSize: 50000,
          billingStyle: 'standard',
          grantedByEmail: `admin-tool:comp-rejected:${admin.email}`,
          grantedAt: new Date().toISOString(),
        })
        setPwdToken = await createAuthToken({
          userId: user.id,
          source: 'welcome_email',
          expiresInSeconds: 7 * 24 * 60 * 60,
          requestedBy: `admin-tool:comp-rejected:${admin.email}`,
        })
      } else {

        const result = await provisionAccountForUser(user, {
          accountType: 'evaluation',
          accountSize: 50000,
          billingStyle: 'standard',
        })
        accountId = result.account?.id
      }
    } catch (err: any) {
      const detail = err instanceof GrantAccountError ? err.message : (err?.message ?? 'unknown')
      results.push({ email: g.email, ok: false, status: 'grant_failed', detail })
      console.error("[comp-rejected] grant failed for [comp-rejected-traders/route.ts:219]")
      continue
    }

    await logWebhook({
      source: 'admin-account-grant',
      entityId: accountId ?? targetUserId,
      entityType: accountId ? 'account' : 'user',
      statusBefore: 'none',
      statusAfter: accountId ? 'granted' : 'queued',
      payload: {
        admin: admin.email,
        adminId: admin.id,
        tool: 'comp-rejected-traders',
        provider: 'volumetrica',
        targetEmail: g.email,
        targetUserId,
        accountType: 'evaluation',
        accountSize: 50000,
        billingStyle: 'standard',
        deferred: !accountId,
        accountId,
        rejectedPayoutIds: g.payouts.map(p => p.id),
        reason,
        relatedOrderId,
      },
      processed: true,
    }).catch(() => {})

    let emailSent = true
    let emailError: string | undefined
    try {
      await sendEarlySubmitCompEmail({
        to: g.email,
        name: g.name,
        setPasswordToken: setPwdToken,
      })
    } catch (err: any) {
      emailSent = false
      emailError = err?.message ?? 'unknown email error'
      console.error("[comp-rejected] email failed for [comp-rejected-traders/route.ts:259]")
    }

    const userRows = rows.filter(r => r.user_email.toLowerCase() === g.email.toLowerCase())
    if (userRows.length === 0) {
      results.push({ email: g.email, ok: false, status: 'no_rows_found' })
      continue
    }
    for (const r of userRows) {
      const newNotes = ((r.admin_notes ?? '').trim() + ' ' + compNote).trim()
      await sql`
        UPDATE payout_requests
        SET admin_notes = ${newNotes}
        WHERE id = ${r.payout_id}
      `
    }

    console.log("[comp-rejected] comped [comp-rejected-traders/route.ts:276]")
    results.push({
      email: g.email,
      ok: true,
      status: emailSent ? 'comped' : 'email_failed',
      detail: emailSent ? undefined : emailError,
      accountId,
    })
  }

  return NextResponse.json({
    requested: emails.length,
    processed: results.length,
    comped: results.filter(r => r.status === 'comped').length,
    alreadyComped: results.filter(r => r.status === 'already_comped').length,
    grantFailed: results.filter(r => r.status === 'grant_failed').length,
    emailFailed: results.filter(r => r.status === 'email_failed').length,
    results,
  })
}
