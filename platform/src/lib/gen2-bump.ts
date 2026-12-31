import { sql } from '@vercel/postgres'
import { GAS_MAE_30_EFFECTIVE_ISO } from '@/lib/accountRules'

export const GEN2_COHORT_EMAILS: string[] = (process.env.GEN2_COHORT_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)

export const GEN2_BUMP_EXCLUDE_EMAILS = new Set<string>((process.env.GEN2_BUMP_EXCLUDE_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean))

const LIVE_STATUSES = new Set(['active', 'passed', 'awaiting_agreement'])

export type Gen2Bucket =
  | 'BUMP_READY'
  | 'BUMP_AFTER_CYCLE'
  | 'BLOCKED_UNSIGNED'
  | 'EXCLUDED'

export interface Gen2PlanRow {
  email: string
  accountId: string
  size: number
  status: string
  basis: string | null
  signedVersion: string | null
  openPayouts: number
  bucket: Gen2Bucket
}

function ge32(v: string | null | undefined): boolean {
  return v != null && String(v) >= '3.2'
}

export async function getGen2BumpPlan(): Promise<Gen2PlanRow[]> {
  const emails = GEN2_COHORT_EMAILS.map((e) => e.toLowerCase())
  const { rows } = await sql.query<{
    email: string; account_id: string; account_size: number; status: string;
    basis: string | null; signed_version: string | null; open_payouts: string;
  }>(
    `SELECT u.email, a.id account_id, a.account_size, a.status,
        COALESCE(a.split_basis_at, a.created_at) basis,
        (SELECT MAX(aa.agreement_version) FROM account_agreements aa WHERE aa.account_id = a.id) signed_version,
        (SELECT COUNT(*) FROM payout_requests pr WHERE pr.account_id = a.id
           AND pr.status NOT IN ('paid','rejected','denied','cancelled','declined')) open_payouts
     FROM users u
     JOIN accounts a ON a.user_id = u.id
     WHERE LOWER(u.email) = ANY($1)
       AND a.account_type = 'funded' AND a.account_style = 'track'
       AND COALESCE(a.split_basis_at, a.created_at) < $2`,
    [emails, GAS_MAE_30_EFFECTIVE_ISO],
  )
  return rows
    .filter((r) => LIVE_STATUSES.has(r.status))
    .map((r) => {
      const email = r.email.toLowerCase()
      const signed = ge32(r.signed_version)
      const openPayouts = Number(r.open_payouts) || 0
      const bucket: Gen2Bucket = GEN2_BUMP_EXCLUDE_EMAILS.has(email)
        ? 'EXCLUDED'
        : !signed
          ? 'BLOCKED_UNSIGNED'
          : openPayouts > 0
            ? 'BUMP_AFTER_CYCLE'
            : 'BUMP_READY'
      return {
        email, accountId: r.account_id, size: r.account_size, status: r.status,
        basis: r.basis, signedVersion: r.signed_version, openPayouts, bucket,
      }
    })
}

export interface BumpResult {
  accountId: string
  bumped: boolean
  reason: string
  oldBasis?: string | null
  newBasis?: string
}

export async function bumpAccountToGen3(
  accountId: string,
  opts: { execute?: boolean } = {},
): Promise<BumpResult> {
  const { rows } = await sql.query<{
    id: string; email: string; status: string; account_type: string;
    account_style: string; basis: string | null; signed_version: string | null;
    open_payouts: string;
  }>(
    `SELECT a.id, LOWER(u.email) email, a.status, a.account_type, a.account_style,
        COALESCE(a.split_basis_at, a.created_at) basis,
        (SELECT MAX(aa.agreement_version) FROM account_agreements aa WHERE aa.account_id = a.id) signed_version,
        (SELECT COUNT(*) FROM payout_requests pr WHERE pr.account_id = a.id
           AND pr.status NOT IN ('paid','rejected','denied','cancelled','declined')) open_payouts
     FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.id = $1`,
    [accountId],
  )
  const a = rows[0]
  if (!a) return { accountId, bumped: false, reason: 'account not found' }
  const gen3Ms = new Date(GAS_MAE_30_EFFECTIVE_ISO).getTime()

  if (!GEN2_COHORT_EMAILS.map((e) => e.toLowerCase()).includes(a.email))
    return { accountId, bumped: false, reason: 'outside the configured cohort' }
  if (GEN2_BUMP_EXCLUDE_EMAILS.has(a.email))
    return { accountId, bumped: false, reason: 'excluded (frozen chargeback)' }
  if (a.account_type !== 'funded' || a.account_style !== 'track')
    return { accountId, bumped: false, reason: 'not a Gas funded account' }
  if (!LIVE_STATUSES.has(a.status))
    return { accountId, bumped: false, reason: `status '${a.status}' not live` }
  if (!ge32(a.signed_version))
    return { accountId, bumped: false, reason: 'not signed 3.2+' }
  if (Number(a.open_payouts) > 0)
    return { accountId, bumped: false, reason: 'cycle not complete (open payout)' }
  if (!a.basis || new Date(a.basis).getTime() >= gen3Ms)
    return { accountId, bumped: false, reason: 'already Gen-3 (idempotent no-op)' }

  if (!opts.execute) {
    return { accountId, bumped: false, reason: 'dry-run (would bump)', oldBasis: a.basis, newBasis: GAS_MAE_30_EFFECTIVE_ISO }
  }

  await sql.query(`
    CREATE TABLE IF NOT EXISTS gen2_bump_log (
      id SERIAL PRIMARY KEY,
      account_id VARCHAR(50) NOT NULL,
      email VARCHAR(255),
      old_basis TIMESTAMPTZ,
      new_basis TIMESTAMPTZ NOT NULL,
      bumped_at TIMESTAMPTZ DEFAULT NOW()
    )`)
  await sql.query(
    `INSERT INTO gen2_bump_log (account_id, email, old_basis, new_basis) VALUES ($1,$2,$3,$4)`,
    [accountId, a.email, a.basis, GAS_MAE_30_EFFECTIVE_ISO],
  )

  await sql.query(`UPDATE accounts SET split_basis_at = $2, updated_at = NOW() WHERE id = $1`, [
    accountId, GAS_MAE_30_EFFECTIVE_ISO,
  ])

  return { accountId, bumped: true, reason: 'bumped to Gen-3', oldBasis: a.basis, newBasis: GAS_MAE_30_EFFECTIVE_ISO }
}
