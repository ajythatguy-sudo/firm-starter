import { NextRequest, NextResponse } from 'next/server'
import { resolveAffiliateAdminPerms } from '@/lib/affiliate-admin'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, updateUser, isPromoCodeTaken, logWebhook } from '@/lib/db'
import { provisionAccountForUser, GrantAccountError } from '@/lib/grant-account'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const gate = await requireAdmin(request)
    if ('error' in gate) return gate.error

    const { rows } = await sql.query(`
      SELECT r.id, r.user_id, r.request_type, r.account_size, r.account_style,
             r.status, r.note, r.quantity, r.granted_count, r.granted_account_ids,
             r.granted_account_id, r.created_at, r.decided_at, r.decided_by,
             u.email, u.name, u.affiliate_code,
             COALESCE(ref.signups, 0)::int AS stat_signups,
             COALESCE(ref.revenue_cents, 0)::bigint AS stat_revenue_cents,
             COALESCE(comm.pending_cents, 0)::bigint AS stat_comm_pending_cents,
             COALESCE(comm.paid_cents, 0)::bigint AS stat_comm_paid_cents,
             COALESCE(grants.total_granted, 0)::int AS stat_prior_grants
      FROM affiliate_account_requests r
      JOIN users u ON u.id = r.user_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS signups,
               (SELECT SUM(p.amount) FROM payments p
                 JOIN users ru2 ON ru2.id = p.user_id
                WHERE UPPER(ru2.referred_by) = UPPER(u.affiliate_code) AND p.status = 'succeeded') AS revenue_cents
          FROM users ru WHERE UPPER(ru.referred_by) = UPPER(u.affiliate_code)
      ) ref ON u.affiliate_code IS NOT NULL
      LEFT JOIN LATERAL (
        SELECT SUM(c.amount) FILTER (WHERE c.status IN ('pending','approved')) AS pending_cents,
               SUM(c.amount) FILTER (WHERE c.status = 'paid') AS paid_cents
          FROM commissions c WHERE c.affiliate_user_id = u.id
      ) comm ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(COALESCE(r2.granted_count, CASE WHEN r2.status = 'granted' THEN COALESCE(r2.quantity, 1) ELSE 0 END)) AS total_granted
          FROM affiliate_account_requests r2
         WHERE r2.user_id = u.id AND r2.request_type <> 'code_change'
      ) grants ON TRUE
      ORDER BY (r.status IN ('pending','partial')) DESC, r.created_at DESC
      LIMIT 200`)
    return NextResponse.json({ requests: rows })
  } catch (err: any) {

    if (String(err?.message || '').includes('affiliate_account_requests')) {
      return NextResponse.json({ requests: [] })
    }
    console.error('[admin/affiliate-requests] GET failed:', err?.message)
    return NextResponse.json({ error: 'Failed to load requests' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()
    const gate = await requireAdmin(request)
    if ('error' in gate) return gate.error
    const admin = gate.user

    const body = await request.json().catch(() => ({} as any))
    const requestId = Number(body.requestId)
    const action = typeof body.action === 'string' ? body.action : ''
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : null

    const reason: string | null =
      typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
    const relatedOrderId: string | null =
      typeof body.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null
    if (!Number.isFinite(requestId) || (action !== 'approve' && action !== 'deny')) {
      return NextResponse.json({ error: 'requestId and action (approve|deny) are required' }, { status: 400 })
    }

    {
      const typed = await sql.query(`SELECT request_type FROM affiliate_account_requests WHERE id = $1`, [requestId])
      const rt = typed.rows[0]?.request_type
      if (!rt) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
      const resolved = resolveAffiliateAdminPerms(admin)
      const needed = rt === 'code_change' ? 'code_changes' as const : 'grant_accounts' as const
      if (!resolved.perms[needed]) {
        return NextResponse.json({ error: 'You do not have permission for this action.' }, { status: 403 })
      }
    }

    if (action === 'deny') {
      const { rows } = await sql.query(
        `UPDATE affiliate_account_requests
         SET status = 'denied', note = COALESCE($3, note), decided_by = $2, decided_at = NOW()
         WHERE id = $1 AND status = 'pending'
         RETURNING id`,
        [requestId, admin.id, note],
      )
      if (rows.length === 0) return NextResponse.json({ error: 'Request is not pending' }, { status: 409 })
      return NextResponse.json({ ok: true, status: 'denied' })
    }

    const claim = await sql.query(
      `UPDATE affiliate_account_requests
       SET status = 'processing', decided_by = $2, decided_at = NOW()
       WHERE id = $1 AND (
         status IN ('pending', 'partial')
         OR (status = 'processing' AND decided_at < NOW() - INTERVAL '10 minutes')
       )
       RETURNING id, user_id, request_type, account_size, account_style,
                 quantity, granted_count, granted_account_ids`,
      [requestId, admin.id],
    )
    const req = claim.rows[0]
    if (!req) return NextResponse.json({ error: 'Request is not pending (or another admin is processing it)' }, { status: 409 })

    const requester = await getUserById(req.user_id)
    if (!requester) {
      await sql.query(`UPDATE affiliate_account_requests SET status='pending', note='approve failed: requester not found' WHERE id=$1`, [requestId])
      return NextResponse.json({ error: 'Requester not found' }, { status: 404 })
    }

    if (req.request_type === 'code_change') {
      const noteRow = await sql.query(`SELECT note FROM affiliate_account_requests WHERE id = $1`, [requestId])
      const desired = String(noteRow.rows[0]?.note || '').replace(/^code_request:/, '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (desired.length < 3 || desired.length > 20) {
        await sql.query(`UPDATE affiliate_account_requests SET status='denied', note='invalid requested code' WHERE id=$1`, [requestId])
        return NextResponse.json({ error: 'Requested code is invalid - request denied.' }, { status: 400 })
      }
      const stillTaken = await isPromoCodeTaken(desired)
      if (stillTaken.taken) {
        await sql.query(`UPDATE affiliate_account_requests SET status='pending', note=$2 WHERE id=$1`,
          [requestId, `code_request:${desired}`])
        return NextResponse.json(
          { error: `"${desired}" is still in use (${stillTaken.as}). Free it first, then approve again.` },
          { status: 409 },
        )
      }
      const oldCode = String(requester.affiliateCode || '').toUpperCase()
      await updateUser(requester.id, { affiliateCode: desired })
      const remap = oldCode
        ? await sql.query(`UPDATE users SET referred_by = $1 WHERE UPPER(referred_by) = $2`, [desired, oldCode])
        : { rowCount: 0 }
      await sql.query(
        `UPDATE affiliate_account_requests SET status='granted', note=$2 WHERE id=$1`,
        [requestId, `code_request:${desired} (approved; was ${oldCode || 'none'}; remapped ${remap.rowCount ?? 0} referrals)`],
      )
      console.log("[admin/affiliate-requests] CODE CHANGE approved for [affiliate-requests/route.ts:148]")
      return NextResponse.json({ ok: true, status: 'granted', code: desired })
    }

    const quantity = Math.max(1, Math.min(5, Number(req.quantity) || 1))
    let grantedCount = Number(req.granted_count) || 0
    const initialGrantedCount = grantedCount
    const grantedIds: string[] = String(req.granted_account_ids || '')
      .split(',').map((x: string) => x.trim()).filter(Boolean)
    let failDetail: string | null = null

    for (let i = grantedCount; i < quantity; i++) {
      try {
        const result = await provisionAccountForUser(requester, {
          accountType: 'evaluation',
          accountSize: Number(req.account_size) as 25000 | 50000 | 100000 | 150000,
          billingStyle: 'standard',
          accountStyle: req.account_style === 'street' ? 'street' : 'track',
        })
        grantedCount += 1
        grantedIds.push(result.account.id)
        await sql.query(
          `UPDATE affiliate_account_requests
           SET granted_count = $2, granted_account_ids = $3, granted_account_id = COALESCE(granted_account_id, $4)
           WHERE id = $1`,
          [requestId, grantedCount, grantedIds.join(','), result.account.id],
        )
      } catch (err: any) {
        failDetail = err instanceof GrantAccountError ? err.message : (err?.message || 'grant failed')
        break
      }
    }

    if (grantedCount > initialGrantedCount) {
      await logWebhook({
        source: 'admin-account-grant',
        entityId: requester.id,
        entityType: 'user',
        statusBefore: `granted:${initialGrantedCount}/${quantity}`,
        statusAfter: `granted:${grantedCount}/${quantity}`,
        payload: {
          admin: admin.email,
          adminId: admin.id,
          tool: 'affiliate-requests',
          provider: 'volumetrica',
          targetEmail: requester.email,
          requestId,
          requestType: req.request_type,
          accountType: 'evaluation',
          accountSize: Number(req.account_size),
          accountStyle: req.account_style === 'street' ? 'street' : 'track',
          billingStyle: 'standard',
          accountIds: grantedIds.slice(initialGrantedCount),
          note,
          reason,
          relatedOrderId,
        },
        processed: true,
      }).catch(() => {})
    }

    if (grantedCount >= quantity) {
      await sql.query(
        `UPDATE affiliate_account_requests SET status = 'granted', note = COALESCE($2, note) WHERE id = $1`,
        [requestId, note],
      )
      console.log("[admin/affiliate-requests] GRANTED request [affiliate-requests/route.ts:214]")
      return NextResponse.json({ ok: true, status: 'granted', grantedCount, accountIds: grantedIds })
    }

    const partialNote = `granted ${grantedCount}/${quantity}; last error: ${String(failDetail).slice(0, 300)}`
    await sql.query(
      `UPDATE affiliate_account_requests SET status = $2, note = $3 WHERE id = $1`,
      [requestId, grantedCount > 0 ? 'partial' : 'pending', partialNote],
    )
    console.error(`[admin/affiliate-requests] request ${requestId} ${grantedCount}/${quantity} granted; failed:`, failDetail)
    return NextResponse.json(
      { error: `Granted ${grantedCount}/${quantity}. Last grant failed: ${failDetail}. Approve again to grant the remainder.`, grantedCount },
      { status: 502 },
    )
  } catch (err: any) {
    console.error('[admin/affiliate-requests] POST failed:', err?.message)
    return NextResponse.json({ error: 'Action failed' }, { status: 500 })
  }
}

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const user = await getUserById(payload.userId)

  if (!user?.isAdmin) {
    const scoped = user?.isAffiliateAdmin && (user?.affiliateAdminPerms as any)?.view_requests !== false
    if (!scoped) return { error: NextResponse.json({ error: 'Admin only' }, { status: 403 }) }
  }
  return { user }
}
