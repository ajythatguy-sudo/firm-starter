import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const dbSource = fs.readFileSync(path.join(root, 'src/lib/db.ts'), 'utf8')
const serviceSource = fs.readFileSync(
  path.join(root, 'src/lib/admin-powerup-account-mutation.ts'),
  'utf8',
)
const grantSource = fs.readFileSync(
  path.join(root, 'src/app/api/admin/powerups/grant/route.ts'),
  'utf8',
)
const revokeSource = fs.readFileSync(
  path.join(root, 'src/app/api/admin/powerups/revoke/route.ts'),
  'utf8',
)
const providerSource = fs.readFileSync(
  path.join(root, 'src/lib/account-provider-attribution.ts'),
  'utf8',
)

function exportedFunction(name: string): string {
  const start = dbSource.indexOf(`export async function ${name}`)
  if (start === -1) throw new Error(`missing exported function ${name}`)
  const next = dbSource.indexOf('\nexport async function ', start + 1)
  return dbSource.slice(start, next === -1 ? dbSource.length : next)
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

describe('TradeSea direct admin power-up atomic contract', () => {
  const mutation = exportedFunction(
    'mutateExactAdminAccountPowerupStrict',
  )
  const mutationCompact = compact(mutation)

  it('locks and mutates one complete raw owner/provider identity', () => {
    expect(mutation).toContain('const client = await sql.connect()')
    expect(mutation).toContain("await client.query('BEGIN')")
    expect(mutation).toContain("SET LOCAL lock_timeout = '10s'")
    expect(mutation).toContain('FOR UPDATE')
    for (const predicate of [
      'id = $1',
      'user_id = $2',
      'provider IS NOT DISTINCT FROM $3::text',
      'volumetrica_account_id IS NOT DISTINCT FROM $4::text',
      'external_account_id IS NOT DISTINCT FROM $5::text',
      'external_user_id IS NOT DISTINCT FROM $6::text',
    ]) {
      expect(mutationCompact).toContain(predicate)
    }
    expect(mutation).toContain(
      "COALESCE(powerups, '{}'::jsonb) || $7::jsonb",
    )
    expect(mutation).toContain(
      "COALESCE(powerups, '{}'::jsonb) - $7",
    )
  })

  it('commits only with lifetime authority and the admin-feed projection', () => {
    const updateIndex = mutation.indexOf('UPDATE accounts')
    const lifetimeAuditIndex = mutation.indexOf(
      'INSERT INTO admin_powerup_account_mutations',
    )
    const feedAuditIndex = mutation.indexOf('INSERT INTO webhook_logs')
    const commitIndex = mutation.indexOf("await client.query('COMMIT')")
    expect(updateIndex).toBeGreaterThan(-1)
    expect(lifetimeAuditIndex).toBeGreaterThan(updateIndex)
    expect(feedAuditIndex).toBeGreaterThan(lifetimeAuditIndex)
    expect(commitIndex).toBeGreaterThan(feedAuditIndex)
    expect(mutation).toContain("await client.query('ROLLBACK')")
    expect(mutation).toContain('client.release(discardClient)')
    expect(mutation).not.toContain('logWebhook(')
    expect(dbSource).toContain(
      'CREATE TABLE IF NOT EXISTS admin_powerup_account_mutations',
    )
  })

  it('strictly admits provider and TradeSea capability before schema writes', () => {
    const readIndex = serviceSource.indexOf(
      'await getAccountByIdStrict(input.accountId)',
    )
    const resolveIndex = serviceSource.indexOf(
      'resolveStoredAccountProvider(account)',
    )
    const decisionIndex = serviceSource.indexOf(
      "getTradeseaReleaseDecision('admin_expansive_write')",
    )
    const schemaIndex = serviceSource.indexOf('await ensureSchemaStrict()')
    const mutationIndex = serviceSource.indexOf(
      'await mutateExactInDatabase(exactInput)',
    )
    expect(readIndex).toBeGreaterThan(-1)
    expect(resolveIndex).toBeGreaterThan(readIndex)
    expect(decisionIndex).toBeGreaterThan(resolveIndex)
    expect(schemaIndex).toBeGreaterThan(decisionIndex)
    expect(mutationIndex).toBeGreaterThan(schemaIndex)
    expect(serviceSource).toContain(
      "code: 'account_provider_attribution_invalid'",
    )
    expect(serviceSource).toContain(
      "code: 'account_provider_attribution_changed'",
    )
  })

  it('keeps inventory provider-neutral and removes racy direct helpers', () => {
    const inventoryIndex = grantSource.indexOf('if (userEmail) {')
    const directMutationIndex = grantSource.indexOf(
      'await mutateAdminAccountPowerupExact({',
    )
    expect(inventoryIndex).toBeGreaterThan(-1)
    expect(directMutationIndex).toBeGreaterThan(inventoryIndex)
    expect(grantSource.slice(inventoryIndex, directMutationIndex)).not
      .toContain('getTradeseaReleaseDecision(')
    expect(grantSource).not.toContain('getAccountPowerups')
    expect(grantSource).not.toContain('adminGrantPowerup')
    expect(revokeSource).not.toContain('getAccountPowerups')
    expect(revokeSource).not.toContain('releaseAccountPowerup')
    expect(revokeSource).toContain(
      'await mutateAdminAccountPowerupExact({',
    )
  })

  it('treats either provider-plane external identity as attribution', () => {
    expect(providerSource).toContain('externalUserId?: unknown')
    expect(providerSource).toContain(
      'hasExternalId(account.externalUserId)',
    )
  })
})
