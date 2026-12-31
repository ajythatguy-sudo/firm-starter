import { sql } from '@vercel/postgres'

let columnsEnsured = false

export async function stampAdminReactivated(accountId: string): Promise<void> {
  if (!accountId) return
  try {
    if (!columnsEnsured) {

      await sql.query(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS admin_reactivated_at TIMESTAMPTZ`)
      await sql.query(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS inactivity_closed_at TIMESTAMPTZ`)
      columnsEnsured = true
    }
    await sql.query(`UPDATE accounts SET admin_reactivated_at = NOW(), inactivity_closed_at = NULL WHERE id = $1`, [accountId])
    console.log(`[admin-reactivation] stamped admin_reactivated_at for ${accountId} — fresh inactivity window starts now`)
  } catch (err: any) {
    console.error('[admin-reactivation] stamp failed (non-fatal):', err?.message)
  }
}
