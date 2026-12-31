import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  getTradeseaResetVoidNoEffectCatalogAssertionsSql,
  TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL,
  TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
  TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
  TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY,
  TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL,
} from '@/lib/tradesea-reset-void-no-effect-schema'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

function sourceBetween(
  source: string,
  startToken: string,
  endToken: string,
): string {
  const start = source.indexOf(startToken)
  const end = source.indexOf(endToken, start + startToken.length)
  if (start < 0 || end < 0) {
    throw new Error(
      `Could not isolate source between ${startToken} and ${endToken}`,
    )
  }
  return source.slice(start, end)
}

function migrationArray(
  source: string,
  startToken: string,
  endToken: string,
): string {
  const migration = sourceBetween(source, startToken, endToken)
  const runner = migration.indexOf('runSchemaMigrationOnce(')
  const start = migration.indexOf('[', runner)
  const end = migration.indexOf("].join('\\n')", start)
  if (runner < 0 || start < 0 || end < 0) {
    throw new Error(`Could not isolate migration array for ${startToken}`)
  }
  return migration.slice(start, end)
}

describe('TradeSea B3A search-path hardening contract', () => {
  it('keeps the frozen install assertion distinct from hardened and runtime assertions', () => {
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL,
    ).toContain('OR installed.proconfig IS NOT NULL')
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL,
    ).not.toContain('SET LOCAL search_path')
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL,
    ).not.toContain(TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY)

    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
    ).toContain(
      'SET LOCAL search_path = pg_catalog, public, pg_temp;',
    )
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
    ).toContain(
      "ARRAY[\n               'search_path=pg_catalog, public, pg_temp'\n             ]::TEXT[]",
    )
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
    ).not.toContain('installed.proconfig IS NOT NULL')
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
    ).not.toContain(TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY)

    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain(
      'SET LOCAL search_path = pg_catalog, public, pg_temp;',
    )
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain('CASE')
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain(
      'FROM public.app_schema_migrations',
    )
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain(TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY)
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain(
      "'search_path=pg_catalog, public, pg_temp'",
    )
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).toContain('ELSE NULL::TEXT[]')
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    ).not.toContain('installed.proconfig IS NOT NULL')
  })

  it('pins exactly the nine frozen B3A functions to the safe path', () => {
    const expectedFunctions = [
      'enforce_tradesea_reset_refund_attempt_admission',
      'enforce_tradesea_reset_refund_attempt_history',
      'enforce_tradesea_reset_refund_chain',
      'enforce_trs_settled_parent_materialization',
      'enforce_trs_void_refusal_materialization',
      'reject_trs_void_no_effect_mutation',
      'stamp_trs_settled_parent_observation',
      'stamp_trs_void_no_effect_probe',
      'stamp_trs_void_refusal_observation',
    ]
    const statements = [
      ...TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL.matchAll(
        /ALTER FUNCTION\s+public\.([a-z0-9_]+)\(\)\s+SET search_path = pg_catalog, public, pg_temp;/g,
      ),
    ]

    expect(TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY)
      .toBe('2026-07-31-tradesea-reset-void-no-effect-search-path-v1')
    expect(statements.map((match) => match[1])).toEqual(expectedFunctions)
    expect(new Set(statements.map((match) => match[1])).size).toBe(9)
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL
        .match(/ALTER FUNCTION/g),
    ).toHaveLength(9)
    expect(
      TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL
        .match(/SET search_path = pg_catalog, public, pg_temp;/g),
    ).toHaveLength(9)
  })

  it('runs hardening after B3B2a and asserts the post-migration runtime contract', () => {
    const db = read('src/lib/db.ts')
    const orderedTokens = [
      "'tradesea_reset_void_no_effect_stage4b_b3a_v1'",
      "'tradesea_reset_refund_work_stage4b_b3b2a_v1'",
      "'tradesea_reset_refund_work_catalog_assertions'",
      "'tradesea_reset_void_no_effect_search_path_v1'",
      "'tradesea_reset_void_no_effect_runtime_catalog_assertions'",
    ]
    const positions = orderedTokens.map((token) => db.indexOf(token))

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))

    const hardening = sourceBetween(
      db,
      "'tradesea_reset_void_no_effect_search_path_v1'",
      "'tradesea_reset_void_no_effect_runtime_catalog_assertions'",
    )
    const hardeningOrder = [
      'TRADESEA_RESET_REFUND_WORK_MIGRATION_KEY',
      'TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL',
      'TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL',
      'TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL',
      'TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL',
    ].map((token) => hardening.indexOf(token))

    expect(hardening).toContain(
      "'SET LOCAL search_path = pg_catalog, public, pg_temp;'",
    )
    expect(hardeningOrder.every((position) => position >= 0)).toBe(true)
    expect(hardeningOrder).toEqual(
      [...hardeningOrder].sort((a, b) => a - b),
    )

    const runtime = sourceBetween(
      db,
      "'tradesea_reset_void_no_effect_runtime_catalog_assertions'",
      "'tradesea_reset_processor_evidence_catalog_assertions'",
    )
    expect(runtime).toContain(
      'TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL',
    )
  })

  it('does not rewrite the frozen B3A or B3B2a migration arrays', () => {
    const db = read('src/lib/db.ts')
    const b3a = migrationArray(
      db,
      "'tradesea_reset_void_no_effect_stage4b_b3a_v1'",
      "'tradesea_reset_void_no_effect_catalog_assertions'",
    )
    const b3b2a = migrationArray(
      db,
      "'tradesea_reset_refund_work_stage4b_b3b2a_v1'",
      "'tradesea_reset_refund_work_catalog_assertions'",
    )

    expect(b3b2a).toContain(
      'TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL',
    )
    expect(b3b2a).toContain(
      'TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL',
    )

    for (const frozenMigration of [b3a, b3b2a]) {
      expect(frozenMigration).not.toContain(
        'TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL',
      )
      expect(frozenMigration).not.toContain(
        'TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL',
      )
      expect(frozenMigration).not.toContain(
        'TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL',
      )
      expect(frozenMigration).not.toContain('SET LOCAL search_path')
    }
  })

  it('returns the marker-aware runtime assertion from the public getter', () => {
    const assertions =
      getTradeseaResetVoidNoEffectCatalogAssertionsSql()

    expect(assertions).toBe(
      TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL,
    )
    expect(assertions).not.toBe(
      TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL,
    )
    expect(assertions).not.toBe(
      TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL,
    )
    expect(assertions).toContain(
      TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY,
    )
  })
})
