import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import {
  ensureSchema,
  getLatestTradeseaSnapshot,
  getTradeseaTradeDays,
  listRithmicBatchesForAccount,
  getUserById,
} from '@/lib/db'
import { sql } from '@vercel/postgres'
import { safeRithmicErrorSummary } from '@/lib/rithmic/evidence-safety'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()
    const accountId = params.id
    const { rows } = await sql.query(`SELECT * FROM accounts WHERE id = $1`, [accountId])
    const account = rows[0]
    if (!account) {
      return NextResponse.json({ ok: false, error: 'Account not found' }, { status: 404 })
    }
    if (account.provider !== 'tradesea') {
      return NextResponse.json({ ok: false, error: 'Not a Tradesea-backed account' }, { status: 400 })
    }

    const externalId = account.external_account_id
    const [snapshot, days, batches, owner, fillRows] = await Promise.all([
      externalId ? getLatestTradeseaSnapshot(externalId) : Promise.resolve(null),
      externalId ? getTradeseaTradeDays(externalId) : Promise.resolve([]),
      listRithmicBatchesForAccount(accountId),
      getUserById(account.user_id),
      externalId
        ? sql.query(
            `SELECT fill_id, fill_time, symbol, exchange, side, quantity, price,
                    gross_pnl, net_pnl, commission, is_closing
             FROM tradesea_fills
             WHERE external_account_id = $1
             ORDER BY fill_time DESC
             LIMIT 50`,
            [externalId],
          )
        : Promise.resolve({ rows: [] as any[] }),
    ])

    return NextResponse.json({
      ok: true,
      account: {
        id: account.id,
        externalAccountId: account.external_account_id,
        externalUserId: account.external_user_id,
        accountType: account.account_type,
        accountSize: Number(account.account_size),
        billingStyle: account.billing_style,
        status: account.status,
        provider: account.provider,
        createdAt: account.created_at,
        failedAt: account.failed_at,
        resetEligibleUntil: account.reset_eligible_until,
        tradingDaysOverride: account.trading_days_override,
        winningDaysOverride: account.winning_days_override,
      },
      owner: owner
        ? {
            id: owner.id,
            email: owner.email,
            name: owner.name,
            surname: owner.surname,
            rithmicUserId: owner.rithmicUserId ?? null,
          }
        : null,
      snapshot,
      tradeDays: days,
      fills: fillRows.rows.map((r: any) => ({
        fillId: r.fill_id,
        fillTime: r.fill_time,
        symbol: r.symbol,
        exchange: r.exchange,
        side: r.side,
        quantity: r.quantity != null ? Number(r.quantity) : null,
        price: r.price != null ? Number(r.price) : null,
        grossPnl: r.gross_pnl != null ? Number(r.gross_pnl) : null,
        netPnl: r.net_pnl != null ? Number(r.net_pnl) : null,
        commission: r.commission != null ? Number(r.commission) : null,
        isClosing: r.is_closing,
      })),
      auditLog: batches.map((b) => ({
        id: b.id,
        opType: b.opType,
        status: b.status,
        attempts: b.attempts,
        submittedFilename: b.submittedFilename,
        createdAt: b.createdAt,
        submittedAt: b.submittedAt,
        completedAt: b.completedAt,
        failedAt: b.failedAt,
        lastError: safeRithmicErrorSummary(b.lastError),
      })),
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/accounts/[id]] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
