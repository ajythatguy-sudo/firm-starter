import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { getUserById, getUserByEmail, ensureSchema } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    await ensureSchema()

    const { searchParams } = new URL(request.url)
    const emailParam = searchParams.get('email')?.trim().toLowerCase()
    const userIdParam = searchParams.get('userId')?.trim()

    if (!emailParam && !userIdParam) {
      return NextResponse.json({ error: 'email or userId query param required' }, { status: 400 })
    }

    const user = emailParam ? await getUserByEmail(emailParam) : await getUserById(userIdParam!)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const { rows: funded } = await sql.query(
      `SELECT id, volumetrica_account_id, vol_header, account_size, status, billing_style,
              funded_eval_account_id, provisioning_error, created_at, updated_at
       FROM accounts
       WHERE user_id = $1
         AND account_type = 'funded'
       ORDER BY created_at ASC`,
      [user.id]
    )

    const groups = new Map<string, any[]>()
    for (const row of funded) {
      const key = row.funded_eval_account_id || '(standalone)'
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(row)
    }

    const groupReports: any[] = []
    for (const [evalKey, accounts] of Array.from(groups)) {
      let evalInfo: any = null
      if (evalKey !== '(standalone)') {
        const { rows: evalRows } = await sql.query(
          `SELECT id, volumetrica_account_id, vol_header, status, account_size, billing_style, created_at, updated_at
           FROM accounts
           WHERE id = $1
           LIMIT 1`,
          [evalKey]
        )
        evalInfo = evalRows[0] || null
      }

      const enrichedAccounts: any[] = []
      for (const a of accounts) {
        const { rows: tradeRows } = await sql.query(
          `SELECT COUNT(*) as cnt,
                  MIN(closed_at) as first_trade,
                  MAX(closed_at) as last_trade,
                  COALESCE(SUM(net_pnl), 0) as total_net_pnl
           FROM trades
           WHERE account_id = $1 OR volumetrica_account_id = $2`,
          [a.id, a.volumetrica_account_id]
        )
        const tradeStats = tradeRows[0] || {}
        enrichedAccounts.push({
          id: a.id,
          volumetricaAccountId: a.volumetrica_account_id,
          volHeader: a.vol_header || null,
          accountSize: a.account_size,
          status: a.status,
          billingStyle: a.billing_style,
          provisioningError: a.provisioning_error,
          createdAt: new Date(a.created_at).toISOString(),
          updatedAt: new Date(a.updated_at).toISOString(),
          tradeCount: Number(tradeStats.cnt || 0),
          firstTradeAt: tradeStats.first_trade ? new Date(tradeStats.first_trade).toISOString() : null,
          lastTradeAt: tradeStats.last_trade ? new Date(tradeStats.last_trade).toISOString() : null,
          totalNetPnl: Number(tradeStats.total_net_pnl || 0),
        })
      }

      let raceWindowSeconds: number | null = null
      if (accounts.length > 1) {
        const earliest = new Date(accounts[0].created_at).getTime()
        const latest = new Date(accounts[accounts.length - 1].created_at).getTime()
        raceWindowSeconds = Math.round((latest - earliest) / 1000)
      }

      groupReports.push({
        evalKey: evalKey === '(standalone)' ? null : evalKey,
        isDuplicateGroup: accounts.length > 1,
        raceWindowSeconds,
        evalAccount: evalInfo
          ? {
              id: evalInfo.id,
              volumetricaAccountId: evalInfo.volumetrica_account_id,
              volHeader: evalInfo.vol_header || null,
              accountSize: evalInfo.account_size,
              status: evalInfo.status,
              billingStyle: evalInfo.billing_style,
              createdAt: new Date(evalInfo.created_at).toISOString(),
              updatedAt: new Date(evalInfo.updated_at).toISOString(),
            }
          : null,
        accounts: enrichedAccounts,
      })
    }

    let dedupeEvents: any[] = []
    try {
      const evalIds = funded
        .map(f => f.funded_eval_account_id)
        .filter((id): id is string => Boolean(id))
      if (evalIds.length > 0) {
        const { rows: logRows } = await sql.query(
          `SELECT id, entity_id, source, payload, created_at
           FROM webhook_logs
           WHERE source IN ('admin-dedupe-funded', 'auto-activate', 'process-provisioning', 'admin-activate', 'admin-vol')
             AND entity_id = ANY($1::text[])
           ORDER BY created_at DESC
           LIMIT 50`,
          [evalIds]
        )
        dedupeEvents = logRows.map((r: any) => ({
          id: r.id,
          source: r.source,
          entityId: r.entity_id,
          payload: r.payload,
          createdAt: new Date(r.created_at).toISOString(),
        }))
      }
    } catch (err) {
      console.error('[DedupeForensics] webhook_logs query failed:', err)
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        volumetricaUserId: user.volumetricaUserId,
      },
      summary: {
        totalFundedRows: funded.length,
        duplicateGroups: groupReports.filter(g => g.isDuplicateGroup).length,
        cancelledRows: funded.filter(f => f.status === 'cancelled').length,
      },
      groups: groupReports,
      dedupeEvents,
    })
  } catch (error: any) {
    console.error('[DedupeForensics] Error:', error)
    return NextResponse.json({ error: error?.message || 'Internal error' }, { status: 500 })
  }
}
