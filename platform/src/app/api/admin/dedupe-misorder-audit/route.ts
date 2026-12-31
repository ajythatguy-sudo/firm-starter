import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'

export const dynamic = 'force-dynamic'

interface MisorderReport {
  evalAccountId: string
  userId: string
  userEmail: string | null
  userName: string | null
  keptAccount: {
    id: string
    volHeader: string | null
    volumetricaAccountId: string | null
    status: string
    tradeCount: number
    netPnl: number
    createdAt: string
  }
  liveCancelledAccount: {
    id: string
    volHeader: string | null
    volumetricaAccountId: string
    status: string
    tradeCount: number
    netPnl: number
    createdAt: string
    provisioningError: string | null
  }
  reason: string
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    await ensureSchema()

    const { rows: candidates } = await sql.query(`
      SELECT
        a.funded_eval_account_id AS eval_id,
        a.user_id,
        u.email,
        u.name,
        a.id AS cancelled_id,
        a.volumetrica_account_id AS cancelled_vol_id,
        a.vol_header AS cancelled_vol_header,
        a.status AS cancelled_status,
        a.created_at AS cancelled_created_at,
        a.provisioning_error,
        (SELECT COUNT(*) FROM trades t
          WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
        ) AS cancelled_trade_count,
        (SELECT COALESCE(SUM(net_pnl), 0) FROM trades t
          WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
        ) AS cancelled_net_pnl
      FROM accounts a
      LEFT JOIN users u ON u.id = a.user_id
      WHERE a.account_type = 'funded'
        AND a.status = 'cancelled'
        AND a.funded_eval_account_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM trades t
          WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
        )
      ORDER BY a.user_id, a.created_at ASC
    `)

    const reports: MisorderReport[] = []

    for (const row of candidates) {

      const { rows: survivors } = await sql.query(
        `SELECT id, vol_header, volumetrica_account_id, status, created_at,
                (SELECT COUNT(*) FROM trades t
                  WHERE t.account_id = accounts.id OR t.volumetrica_account_id = accounts.volumetrica_account_id
                ) AS trade_count,
                (SELECT COALESCE(SUM(net_pnl), 0) FROM trades t
                  WHERE t.account_id = accounts.id OR t.volumetrica_account_id = accounts.volumetrica_account_id
                ) AS net_pnl
         FROM accounts
         WHERE account_type = 'funded'
           AND funded_eval_account_id = $1
           AND status != 'cancelled'
         ORDER BY created_at ASC
         LIMIT 1`,
        [row.eval_id]
      )

      const kept = survivors[0]
      if (!kept) {

        reports.push({
          evalAccountId: row.eval_id,
          userId: row.user_id,
          userEmail: row.email || null,
          userName: row.name || null,
          keptAccount: {
            id: '(none — all funded for this eval are cancelled)',
            volHeader: null,
            volumetricaAccountId: null,
            status: 'cancelled',
            tradeCount: 0,
            netPnl: 0,
            createdAt: '',
          },
          liveCancelledAccount: {
            id: row.cancelled_id,
            volHeader: row.cancelled_vol_header || null,
            volumetricaAccountId: row.cancelled_vol_id,
            status: row.cancelled_status,
            tradeCount: Number(row.cancelled_trade_count || 0),
            netPnl: Number(row.cancelled_net_pnl || 0),
            createdAt: new Date(row.cancelled_created_at).toISOString(),
            provisioningError: row.provisioning_error || null,
          },
          reason: 'All funded rows for this eval are cancelled but the trader has actual trade history on this one',
        })
        continue
      }

      const keptIsDead = ['failed', 'disabled', 'breached', 'liquidated'].includes(kept.status)
      const keptHasNoTrades = Number(kept.trade_count || 0) === 0

      if (keptIsDead || (keptHasNoTrades && Number(row.cancelled_trade_count || 0) > 0)) {
        reports.push({
          evalAccountId: row.eval_id,
          userId: row.user_id,
          userEmail: row.email || null,
          userName: row.name || null,
          keptAccount: {
            id: kept.id,
            volHeader: kept.vol_header || null,
            volumetricaAccountId: kept.volumetrica_account_id || null,
            status: kept.status,
            tradeCount: Number(kept.trade_count || 0),
            netPnl: Number(kept.net_pnl || 0),
            createdAt: new Date(kept.created_at).toISOString(),
          },
          liveCancelledAccount: {
            id: row.cancelled_id,
            volHeader: row.cancelled_vol_header || null,
            volumetricaAccountId: row.cancelled_vol_id,
            status: row.cancelled_status,
            tradeCount: Number(row.cancelled_trade_count || 0),
            netPnl: Number(row.cancelled_net_pnl || 0),
            createdAt: new Date(row.cancelled_created_at).toISOString(),
            provisioningError: row.provisioning_error || null,
          },
          reason: keptIsDead
            ? `Kept funded is ${kept.status} (dead); cancelled sibling had ${row.cancelled_trade_count} trades`
            : `Kept funded has 0 trades; cancelled sibling had ${row.cancelled_trade_count} trades — trader was working on the cancelled one`,
        })
      }
    }

    return NextResponse.json({
      success: true,
      misorderedGroups: reports.length,
      reports,
    })
  } catch (error: any) {
    console.error('[DedupeMisorderAudit] Error:', error)
    return NextResponse.json({ error: error?.message || 'Internal error' }, { status: 500 })
  }
}
