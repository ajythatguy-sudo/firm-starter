import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyBearerSecret } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {

  if (!verifyBearerSecret(request, process.env.DB_INIT_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {

    const tables = await sql.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `)

    const tableDetails: Record<string, any> = {}
    for (const row of tables.rows) {
      const cols = await sql.query(`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position
      `, [row.table_name])

      tableDetails[row.table_name] = {
        columns: cols.rows.map(c => ({
          name: c.column_name,
          type: c.data_type,
          nullable: c.is_nullable === 'YES',
          default: c.column_default,
        })),
        columnCount: cols.rows.length,
      }
    }

    const rowCounts: Record<string, number> = {}
    for (const row of tables.rows) {
      try {

        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.table_name)) {
          rowCounts[row.table_name] = -1
          continue
        }
        const count = await sql.query(`SELECT COUNT(*) as cnt FROM "${row.table_name}"`)
        rowCounts[row.table_name] = parseInt(count.rows[0].cnt)
      } catch {
        rowCounts[row.table_name] = -1
      }
    }

    const expected = [
      'users', 'accounts', 'payments', 'payout_requests', 'commissions',
      'daily_snapshots', 'activation_invoices', 'programs', 'rate_limits',
      'email_verification_codes', 'kyc_logs', 'webhook_logs'
    ]
    const existing = tables.rows.map((r: any) => r.table_name)
    const missing = expected.filter(t => !existing.includes(t))

    const criticalChecks: Record<string, string[]> = {
      users: ['id', 'email', 'password_hash', 'created_at', 'updated_at', 'email_verified', 'volumetrica_user_id', 'volumetrica_password', 'kyc_status'],
      accounts: ['id', 'user_id', 'volumetrica_account_id', 'account_type', 'account_size', 'status', 'created_at'],
      payments: ['id', 'user_id', 'amount', 'status', 'created_at'],
    }

    const missingColumns: Record<string, string[]> = {}
    for (const [table, cols] of Object.entries(criticalChecks)) {
      if (!tableDetails[table]) continue
      const existingCols = tableDetails[table].columns.map((c: any) => c.name)
      const miss = cols.filter(c => !existingCols.includes(c))
      if (miss.length > 0) missingColumns[table] = miss
    }

    return NextResponse.json({
      status: missing.length === 0 && Object.keys(missingColumns).length === 0 ? '✓ ALL GOOD' : '⚠ ISSUES FOUND',
      tableCount: existing.length,
      tables: existing,
      missingTables: missing.length > 0 ? missing : undefined,
      missingColumns: Object.keys(missingColumns).length > 0 ? missingColumns : undefined,
      rowCounts,
      details: tableDetails,
    })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
