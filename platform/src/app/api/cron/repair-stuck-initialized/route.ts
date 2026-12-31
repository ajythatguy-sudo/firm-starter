import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getUserById, updateAccount } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { getAccountConfig, numericToSizeKey } from '@/lib/volumetrica'
import { sendFundedAccountActivatedEmail } from '@/lib/email'
import { classifyGeneration, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const BATCH_LIMIT = 10

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  let claimed: any[] = []
  let enabled = 0
  let failed = 0
  const failures: Array<{ id: string; reason: string }> = []

  try {

    const { rows } = await sql.query(`
      UPDATE accounts
         SET status     = 'repairing',
             updated_at = NOW()
       WHERE id IN (
         SELECT a.id
           FROM accounts a
          WHERE a.account_type      = 'funded'
            AND a.status            = 'initialized'
            AND a.billing_style     IN ('standard', 'instant')
            AND COALESCE(LOWER(BTRIM(a.provider)), 'volumetrica') = 'volumetrica'
            AND a.external_account_id IS NULL
            AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'
            AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'
            AND a.funded_eval_account_id IS NOT NULL
            AND a.created_at        < NOW() - INTERVAL '30 minutes'
            AND a.created_at        > NOW() - INTERVAL '7 days'
            AND EXISTS (
              SELECT 1 FROM accounts e
               WHERE e.id     = a.funded_eval_account_id
                 AND e.status = 'upgraded'
            )
          ORDER BY a.created_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       RETURNING id, user_id, vol_header, volumetrica_account_id,
                 account_size, billing_style, account_style, funded_eval_account_id,
                 created_at, split_basis_at, powerups, provider, external_account_id
    `, [BATCH_LIMIT])
    claimed = rows
  } catch (err: any) {
    console.error('[repair-stuck-initialized] claim failed:', err?.message)
    return NextResponse.json({ ok: true, processed: 0, enabled: 0, failed: 0, claim_error: err?.message })
  }

  for (const row of claimed) {
    const provider = resolveStoredAccountProvider({
      provider: row.provider,
      volumetricaAccountId: row.volumetrica_account_id,
      externalAccountId: row.external_account_id,
    })
    if (
      provider.kind !== 'resolved'
      || provider.provider !== 'volumetrica'
    ) {
      failures.push({
        id: row.id,
        reason: provider.kind === 'invalid'
          ? `provider attribution invalid: ${provider.reason}`
          : `provider ${provider.provider} is not supported by Volumetrica repair`,
      })
      failed++
      await updateAccount(row.id, { status: 'initialized' as any }).catch(() => {})
      continue
    }

    const volUuid = String(row.volumetrica_account_id ?? '')
    if (!volUuid) {
      failures.push({ id: row.id, reason: 'missing volumetrica_account_id' })
      failed++
      await updateAccount(row.id, { status: 'initialized' as any }).catch(() => {})
      continue
    }

    try {

      const enableResult = await volumetrica.enableAccount(volUuid)
      if (!enableResult?.success) {
        const msg = (enableResult as any)?.message || 'enableAccount returned non-success'
        failures.push({ id: row.id, reason: msg })
        failed++
        await updateAccount(row.id, { status: 'initialized' as any }).catch(() => {})
        continue
      }

      const owner = await getUserById(row.user_id).catch(() => null)
      if (owner?.volumetricaUserId) {
        await volumetrica.reactivateUserSubscription(owner.volumetricaUserId)
          .catch(err => console.error('[repair-stuck-initialized] sub reactivation failed for', row.id, ':', err?.message))
      }

      await updateAccount(row.id, { status: 'active' as any })

      if (owner?.email) {
        const sizeKey = numericToSizeKey(Number(row.account_size) || 0)
        const config = getAccountConfig(sizeKey as keyof typeof getAccountConfig)
        const drawdown = (config as any)?.maxDrawdown ?? 0
        const genCreatedAt = row.created_at ? new Date(row.created_at).toISOString() : null
        const genSplitBasis = row.split_basis_at ? new Date(row.split_basis_at).toISOString() : null
        const rowPowerups = row.powerups as { profit_bonus?: { orderRef?: string } } | null | undefined
        const rowGeneration = classifyGeneration({
          accountStyle: row.account_style,
          splitBasisAt: genSplitBasis ?? genCreatedAt,
          legacyMigrationBonus: rowPowerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
        })
        await sendFundedAccountActivatedEmail(
          owner.email,
          owner.name || '',
          row.vol_header || row.id,
          Number(row.account_size) || 0,
          drawdown,
          {
            tradingEmail: owner.email,
            accountCreatedAt: genSplitBasis ?? genCreatedAt,
            fundedCreatedAt: genCreatedAt,
            accountStyle: row.account_style,
            billingStyle: row.billing_style,
            generation: rowGeneration,
          },
        ).catch(err => console.error("[repair-stuck-initialized] email failed for [repair-stuck-initialized/route.ts:139]"))
      }

      enabled++
      console.log('[repair-stuck-initialized] enabled', row.id, '(', row.vol_header, ')')
    } catch (err: any) {
      console.error('[repair-stuck-initialized] enable failed for', row.id, ':', err?.message)
      failures.push({ id: row.id, reason: err?.message ?? 'unknown' })
      failed++

      await updateAccount(row.id, { status: 'initialized' as any }).catch(() => {})
    }
  }

  return NextResponse.json({
    ok: true,
    processed: claimed.length,
    enabled,
    failed,
    failures: failures.slice(0, 5),
  })
}
