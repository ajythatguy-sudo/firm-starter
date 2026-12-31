import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema, getLatestWealthchartsSnapshot } from '@/lib/db'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()
    const sp = request.nextUrl.searchParams
    const status = sp.get('status')?.split(',').filter(Boolean) || []
    const accountType = sp.get('accountType')
    const billingStyle = sp.get('billingStyle')
    const emailQ = (sp.get('email') || '').trim().toLowerCase()
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '200', 10), 1), 500)

    const conds: string[] = [`a.provider = 'wealthcharts'`, `a.external_account_id IS NOT NULL`]
    const params: any[] = []
    let p = 1
    if (status.length > 0) { conds.push(`a.status = ANY($${p}::text[])`); params.push(status); p++ }
    if (accountType) { conds.push(`a.account_type = $${p}`); params.push(accountType); p++ }
    if (billingStyle) { conds.push(`a.billing_style = $${p}`); params.push(billingStyle); p++ }
    if (emailQ) { conds.push(`LOWER(u.email) LIKE $${p}`); params.push(`%${emailQ}%`); p++ }
    params.push(limit)

    const { rows } = await sql.query(
      `SELECT a.id, a.user_id, a.external_account_id, a.external_user_id,
              a.account_type, a.account_size, a.status, a.billing_style, a.account_style,
              a.created_at, a.failed_at, a.reset_eligible_until,
              u.email, u.name, u.surname
       FROM accounts a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE ${conds.join(' AND ')}
       ORDER BY a.created_at DESC
       LIMIT $${p}`,
      params,
    )

    const result = await Promise.all(
      rows.map(async (r: any) => {
        const snap = r.external_account_id
          ? await getLatestWealthchartsSnapshot(r.external_account_id).catch(() => null)
          : null
        return {
          id: r.id,
          externalAccountId: r.external_account_id,
          externalUserId: r.external_user_id,
          accountType: r.account_type,
          accountSize: Number(r.account_size),
          billingStyle: r.billing_style,
          accountStyle: r.account_style,
          status: r.status,
          createdAt: r.created_at,
          failedAt: r.failed_at,
          resetEligibleUntil: r.reset_eligible_until,
          owner: { id: r.user_id, email: r.email, name: r.name, surname: r.surname },
          snapshot: snap
            ? {
                balance: snap.balance,
                equity: snap.equity,
                wcStatus: snap.wcStatus,
                dataAsOf: snap.balanceSource === 'provider' ? snap.balanceObservedAt : null,
                balanceDataAsOf: snap.balanceSource === 'provider' ? snap.balanceObservedAt : null,
                balanceSource: snap.balanceSource,
                statusDataAsOf: snap.statusSource === 'provider' ? snap.statusObservedAt : null,
                statusSource: snap.statusSource,
                drawdownFloor: snap.liquidationThreshold,
                drawdownFloorDataAsOf: snap.liquidationThresholdSource === 'provider'
                  ? snap.liquidationThresholdObservedAt
                  : null,
                drawdownFloorSource: snap.liquidationThresholdSource,
                anyDataAsOf: snap.anyObservedAt,
              }
            : null,
        }
      }),
    )

    return NextResponse.json({ ok: true, count: result.length, accounts: result })
  } catch (err: any) {
    console.error('[api/admin/wealthcharts/accounts] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
