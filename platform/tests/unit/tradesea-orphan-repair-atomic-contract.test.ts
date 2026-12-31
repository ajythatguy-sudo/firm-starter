import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const dbSource = fs.readFileSync(
  path.join(process.cwd(), 'src/lib/db.ts'),
  'utf8',
)

function exportedFunction(name: string): string {
  const start = dbSource.indexOf(`export async function ${name}`)
  if (start === -1) throw new Error(`Missing exported function ${name}`)
  const next = dbSource.indexOf('\nexport async function ', start + 1)
  return dbSource.slice(start, next === -1 ? dbSource.length : next)
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

describe('atomic Volumetrica orphan repair SQL contract', () => {
  const repair = exportedFunction(
    'repairVolumetricaOrphanAccountAtomic',
  )
  const repairCompact = compact(repair)

  it('requires the strict schema and one current globally unspent candidate', () => {
    expect(repair).toContain('await ensureSchemaStrict()')
    expect(repairCompact).toContain(
      'WITH current_candidates AS MATERIALIZED',
    )
    expect(repairCompact).toContain(
      "parent.status IN ('passed', 'upgraded')",
    )
    expect(repairCompact).toContain(
      "NULLIF( BTRIM(existing_funded.funded_eval_account_id), '' ) = parent.id",
    )
    expect(repairCompact).toContain(
      '(SELECT COUNT(*) FROM current_candidates) = 1',
    )
    expect(repairCompact).not.toContain(
      "existing_funded.account_type = 'funded'",
    )
  })

  it('freezes every parent identity signal and rejects non-Vol shapes', () => {
    for (const predicate of [
      'parent.user_id = $2',
      "parent.account_type = 'evaluation'",
      'parent.account_size = $3',
      'parent.status = $4',
      'parent.provider IS NOT DISTINCT FROM $5::text',
      'parent.volumetrica_account_id IS NOT DISTINCT FROM $6::text',
      'parent.external_account_id IS NOT DISTINCT FROM $7::text',
      'parent.external_user_id IS NOT DISTINCT FROM $8::text',
    ]) {
      expect(repairCompact).toContain(predicate)
    }
    expect(repairCompact).toContain(
      "LOWER(BTRIM(parent.provider)) = 'volumetrica'",
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM(parent.volumetrica_account_id)) NOT LIKE 'pending%'",
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM(parent.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM(parent.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
    )
  })

  it('updates and inserts in one statement with an explicit provider', () => {
    expect(repairCompact).toContain(
      "UPDATE accounts AS parent SET status = 'upgraded'",
    )
    expect(repairCompact).toContain('INSERT INTO accounts')
    expect(repairCompact).toContain(
      "claimed_parent.id, 'completed', NULL, 0, 1, 'volumetrica', NULL, NULL",
    )
    expect(repairCompact).toContain(
      'BTRIM(occupied_vendor_id.volumetrica_account_id) = BTRIM($11::text)',
    )
    expect(repairCompact).toContain(
      '$11::text = BTRIM($11::text)',
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM($11::text)) NOT LIKE 'pending%'",
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM($11::text)) !~ '^(tradesea|wealthcharts)[[:space:]]*:'",
    )
    expect(repair).not.toContain('ON CONFLICT DO NOTHING')
  })

  it('distinguishes applied, exact replay, and conflicting occupancy', () => {
    expect(repair).toContain("kind: 'applied'")
    expect(repair).toContain("kind: 'already_applied'")
    expect(repair).toContain("kind: 'conflict'")
    expect(repair).toContain("error?.code !== '23505'")
    expect(repairCompact).toContain(
      'SELECT COUNT(*) FROM accounts AS vendor_owner',
    )
    expect(repairCompact).toContain(
      'SELECT COUNT(*) FROM accounts AS lineage_owner',
    )
    expect(repairCompact).toContain(
      "funded.provider = 'volumetrica'",
    )
    expect(repairCompact).not.toContain(
      "lineage_owner.account_type = 'funded'",
    )
  })

  it('rejects unsafe target IDs before the database and fences them in SQL', () => {
    expect(repairCompact).toContain(
      'canonicalOrphanVolumetricaAccountId !== orphanVolumetricaAccountId',
    )
    expect(repairCompact).toContain(
      ".toLowerCase() .startsWith('pending')",
    )
    expect(repair).toContain('/^(tradesea|wealthcharts)\\s*:/i')
    expect(repair.indexOf('await ensureSchemaStrict()')).toBeGreaterThan(
      repair.indexOf('unsafe Volumetrica account ID'),
    )
    expect(repairCompact).toContain(
      '$4::text = BTRIM($4::text)',
    )
    expect(repairCompact).toContain(
      "LOWER(BTRIM($4::text)) NOT LIKE 'pending%'",
    )
  })
})
