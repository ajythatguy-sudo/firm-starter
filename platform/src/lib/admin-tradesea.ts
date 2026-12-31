import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { ensureSchema, type Account } from '@/lib/db'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export interface ResolvedTradeseaAccount {
  account: Account
  ibId: string
}

export async function resolveTradeseaAccount(
  accountId: string,
): Promise<{ ok: true; data: ResolvedTradeseaAccount } | { ok: false; response: NextResponse }> {
  await ensureSchema()
  const ibId = process.env.RITHMIC_IB_ID || ''
  if (!ibId) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'RITHMIC_IB_ID not set' }, { status: 500 }) }
  }
  const { rows } = await sql.query(`SELECT * FROM accounts WHERE id = $1`, [accountId])
  if (rows.length === 0) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'Account not found' }, { status: 404 }) }
  }
  const row = rows[0]
  const providerResolution = resolveStoredAccountProvider({
    provider: row.provider,
    volumetricaAccountId: row.volumetrica_account_id,
    externalAccountId: row.external_account_id,
  })
  if (providerResolution.kind === 'invalid') {
    return {
      ok: false,
      response: NextResponse.json({
        ok: false,
        error: `Account provider attribution is invalid (${providerResolution.reason})`,
      }, { status: 409 }),
    }
  }
  if (providerResolution.provider !== 'tradesea') {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'Not a Tradesea-backed account' }, { status: 400 }) }
  }
  if (!row.external_account_id) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'Account has no external_account_id (provisioning incomplete)' }, { status: 409 }) }
  }

  const account = {
    id: row.id,
    userId: row.user_id,
    volumetricaAccountId: row.volumetrica_account_id,
    accountType: row.account_type,
    accountSize: Number(row.account_size),
    status: row.status,
    billingStyle: row.billing_style,
    provider: providerResolution.provider,
    externalAccountId: row.external_account_id,
    externalUserId: row.external_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } as Account
  return { ok: true, data: { account, ibId } }
}

export function badRequest(msg: string): NextResponse {
  return NextResponse.json({ ok: false, error: msg }, { status: 400 })
}
