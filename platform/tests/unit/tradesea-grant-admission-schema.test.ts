import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  TRADESEA_ACTIVE_GRANT_ARBITER_SQL,
  TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL,
  TRADESEA_ACTIVE_GRANT_INDEX_SQL,
  TRADESEA_ACTIVE_GRANT_MIGRATION_KEY,
  TRADESEA_ACTIVE_GRANT_PREDICATE_SQL,
  TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_INDEX_DEFINITION,
  TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_KEY,
  TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE,
  TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL,
  TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME,
  TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL,
  TRADESEA_FUNDED_EVAL_GRANT_MIGRATION_KEY,
  TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL,
  TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL,
  TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME,
  TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL,
  TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_MIGRATION_KEY,
  TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_SQL,
  TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_MIGRATION_KEY,
  TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL,
  TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL,
  TRADESEA_GRANT_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL,
  TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY,
  TRADESEA_GRANT_SHAPE_INSTALL_SQL,
  TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY,
  TRADESEA_GRANT_SHAPE_VALIDATE_SQL,
  TRADESEA_UNRESOLVED_GRANT_STATUSES,
} from '@/lib/tradesea-grant-admission-schema'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

describe('TradeSea grant-admission database arbiter', () => {
  it('uses one exact unresolved predicate for the index and conflict target', () => {
    expect(TRADESEA_UNRESOLVED_GRANT_STATUSES).toEqual([
      'pending',
      'submitted',
      'completing',
      'unknown_outcome',
      'needs_review',
    ])
    expect(TRADESEA_ACTIVE_GRANT_INDEX_SQL).toContain(
      `WHERE ${TRADESEA_ACTIVE_GRANT_PREDICATE_SQL}`,
    )
    expect(TRADESEA_ACTIVE_GRANT_ARBITER_SQL).toContain(
      `WHERE ${TRADESEA_ACTIVE_GRANT_PREDICATE_SQL}`,
    )
    expect(TRADESEA_ACTIVE_GRANT_ARBITER_SQL).toContain('DO NOTHING')
  })

  it('fails migration closed on duplicate, malformed, or unattributed active grants', () => {
    for (const token of [
      'HAVING PG_CATALOG.COUNT(*) > 1',
      'queue.status IS NULL',
      'queue.user_id IS NULL',
      'duplicate unresolved grants',
      'unattributed or malformed grant rows',
      "ERRCODE = '55000'",
    ]) {
      expect(TRADESEA_ACTIVE_GRANT_INDEX_SQL).toContain(token)
    }
    expect(TRADESEA_ACTIVE_GRANT_INDEX_SQL).toContain(
      'do not delete or terminalize a batch without evidence',
    )
  })

  it('asserts the full public index identity instead of trusting its name', () => {
    for (const token of [
      "PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')",
      'uq_rithmic_batch_active_grant_user',
      "index_relation.relkind = 'i'",
      "index_relation.relpersistence = 'p'",
      "access_method.amname = 'btree'",
      'installed.indisunique IS TRUE',
      'installed.indnullsnotdistinct IS FALSE',
      'installed.indisvalid IS TRUE',
      'installed.indisready IS TRUE',
      'installed.indislive IS TRUE',
      'installed.indnkeyatts = 1',
      'installed.indnatts = 1',
      'installed.indkey::text = key_attribute.attnum::text',
      'installed.indexprs IS NULL',
      'PG_CATALOG.PG_GET_EXPR',
      'PG_CATALOG.PG_GET_INDEXDEF',
    ]) {
      expect(TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL).toContain(token)
    }
  })

  it('guards every grant row shape and certifies the exact check constraint', () => {
    for (const token of [
      'ck_rithmic_batch_grant_shape',
      "op_type::text <> 'grant_account'::text",
      'user_id IS NOT NULL',
      'status IS NOT NULL',
      'NOT VALID',
    ]) {
      expect(TRADESEA_GRANT_SHAPE_INSTALL_SQL).toContain(token)
    }
    expect(TRADESEA_GRANT_SHAPE_VALIDATE_SQL).toContain(
      'VALIDATE CONSTRAINT ck_rithmic_batch_grant_shape',
    )
    for (const token of [
      "installed.contype = 'c'",
      'installed.convalidated IS TRUE',
      'installed.conkey = ARRAY[',
      'installed.conbin IS NOT NULL',
      'PG_CATALOG.PG_GET_EXPR',
      'PG_CATALOG.PG_GET_CONSTRAINTDEF',
    ]) {
      expect(TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL).toContain(token)
    }
    expect(TRADESEA_GRANT_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL)
      .not.toContain('installed.convalidated IS TRUE')
  })

  it('guards automatic funded conversions with a separately validated exact CHECK', () => {
    expect(TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME).toBe(
      'ck_rithmic_batch_funded_eval_shape',
    )
    for (const token of [
      TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME,
      "op_type::text <> 'grant_account'::text",
      "payload_json ->> 'releaseCapability'::text",
      "'activation_purchase'::text",
      "'funded_auto_grant'::text",
      "payload_json ->> 'accountType'::text",
      ") = 'funded'::text",
      "BTRIM(payload_json ->> 'evalAccountId'::text)",
      'IS NOT NULL',
      'NOT VALID',
    ]) {
      expect(TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_SQL).toContain(token)
    }
    expect(TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL).toContain(
      `VALIDATE CONSTRAINT ${TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME}`,
    )
    expect(TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL).toContain(
      'found malformed automatic conversions',
    )
    expect(TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL).toContain(
      "ERRCODE = '55000'",
    )

    for (const token of [
      TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME,
      "installed.contype = 'c'",
      'installed.convalidated IS TRUE',
      'installed.conkey = ARRAY[',
      'op_type_attribute.attnum',
      'payload_attribute.attnum',
      'installed.conbin IS NOT NULL',
      'PG_CATALOG.PG_GET_EXPR',
      'PG_CATALOG.PG_GET_CONSTRAINTDEF',
    ]) {
      expect(TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL)
        .toContain(token)
    }
    expect(TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL)
      .not.toContain('installed.convalidated IS TRUE')
  })

  it('keeps a broad lifetime UNIQUE arbiter for every nonfailed grant lineage', () => {
    expect(TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME).toBe(
      'uq_rithmic_batch_funded_eval_lineage',
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL).toContain(
      "op_type::text = 'grant_account'::text",
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL).toContain(
      "status::text <> 'failed'::text",
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL).toContain(
      "NULLIF(BTRIM(payload_json ->> 'evalAccountId'::text), ''::text) IS NOT NULL",
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL)
      .not.toContain('accountType')
    expect(TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL)
      .not.toContain('releaseCapability')

    for (const token of [
      `CREATE UNIQUE INDEX IF NOT EXISTS\n    ${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}`,
      "BTRIM(payload_json ->> 'evalAccountId'::text)",
      `WHERE ${TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL}`,
      'HAVING PG_CATALOG.COUNT(*) > 1',
      'duplicate conversion lineages',
      "ERRCODE = '55000'",
      'only a definitive failed batch may release a lineage',
    ]) {
      expect(TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL).toContain(token)
    }
    expect(TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_KEY).toBe(
      "btrim(payload_json ->> 'evalAccountId'::text)",
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE).toContain(
      "((status)::text <> 'failed'::text)",
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE)
      .not.toContain('accountType')
    expect(TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_INDEX_DEFINITION).toContain(
      `CREATE UNIQUE INDEX ${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}`,
    )

    for (const token of [
      `public.${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}`,
      "index_relation.relkind = 'i'",
      "index_relation.relpersistence = 'p'",
      "access_method.amname = 'btree'",
      'installed.indisunique IS TRUE',
      'installed.indnullsnotdistinct IS FALSE',
      'installed.indisvalid IS TRUE',
      'installed.indisready IS TRUE',
      'installed.indislive IS TRUE',
      'installed.indnkeyatts = 1',
      'installed.indnatts = 1',
      "installed.indkey::text = '0'",
      'installed.indexprs IS NOT NULL',
      'installed.indpred IS NOT NULL',
      'PG_CATALOG.PG_GET_INDEXDEF',
      'PG_CATALOG.PG_GET_EXPR',
    ]) {
      expect(TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL)
        .toContain(token)
    }
  })

  it('uses separate shape, arbiter, and lineage migrations before runtime recertification', () => {
    const db = read('src/lib/db.ts')
    const migrationsTable = db.indexOf(
      "await safeExec('app_schema_migrations'",
    )
    const shapeInstall = db.indexOf(
      "'tradesea_grant_shape_install_v1'",
    )
    const shapeValidate = db.indexOf(
      "'tradesea_grant_shape_validate_v1'",
    )
    const indexMigration = db.indexOf(
      "'tradesea_active_grant_owner_v1'",
    )
    const fundedShapeInstall = db.indexOf(
      "'tradesea_funded_eval_shape_install_v1'",
    )
    const fundedShapeValidate = db.indexOf(
      "'tradesea_funded_eval_shape_validate_v1'",
    )
    const fundedLineageIndex = db.indexOf(
      "'tradesea_funded_eval_grant_lineage_v1'",
    )
    const shapeRuntimeAssertion = db.indexOf(
      "'tradesea_grant_shape_catalog'",
    )
    const indexRuntimeAssertion = db.indexOf(
      "'tradesea_active_grant_owner_catalog'",
    )
    const fundedShapeRuntimeAssertion = db.indexOf(
      "'tradesea_funded_eval_shape_catalog'",
    )
    const fundedLineageRuntimeAssertion = db.indexOf(
      "'tradesea_funded_eval_grant_lineage_catalog'",
    )

    expect(TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-grant-shape-install-v1',
    )
    expect(TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-grant-shape-validate-v1',
    )
    expect(TRADESEA_ACTIVE_GRANT_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-active-grant-owner-v1',
    )
    expect(TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-funded-eval-shape-install-v1',
    )
    expect(TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-funded-eval-shape-validate-v1',
    )
    expect(TRADESEA_FUNDED_EVAL_GRANT_MIGRATION_KEY).toBe(
      '2026-07-31-tradesea-funded-eval-grant-lineage-v1',
    )
    expect(migrationsTable).toBeGreaterThan(-1)
    expect(shapeInstall).toBeGreaterThan(migrationsTable)
    expect(shapeValidate).toBeGreaterThan(shapeInstall)
    expect(indexMigration).toBeGreaterThan(shapeValidate)
    expect(fundedShapeInstall).toBeGreaterThan(indexMigration)
    expect(fundedShapeValidate).toBeGreaterThan(fundedShapeInstall)
    expect(fundedLineageIndex).toBeGreaterThan(fundedShapeValidate)
    expect(shapeRuntimeAssertion).toBeGreaterThan(fundedLineageIndex)
    expect(indexRuntimeAssertion).toBeGreaterThan(shapeRuntimeAssertion)
    expect(fundedShapeRuntimeAssertion).toBeGreaterThan(indexRuntimeAssertion)
    expect(fundedLineageRuntimeAssertion)
      .toBeGreaterThan(fundedShapeRuntimeAssertion)
    expect(db.slice(shapeInstall, shapeValidate)).toContain(
      'runSchemaMigrationOnce(',
    )
    expect(db.slice(shapeValidate, indexMigration)).toContain(
      'runSchemaMigrationOnce(',
    )
    expect(db.slice(indexMigration, shapeRuntimeAssertion)).toContain(
      'runSchemaMigrationOnce(',
    )
    expect(db.slice(indexMigration, shapeRuntimeAssertion)).toContain(
      'TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL',
    )
    expect(db.slice(fundedShapeInstall, fundedShapeValidate)).toContain(
      'TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL',
    )
    expect(db.slice(fundedShapeValidate, fundedLineageIndex)).toContain(
      'TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL',
    )
    expect(db.slice(fundedLineageIndex, shapeRuntimeAssertion)).toContain(
      'TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL',
    )
  })

  it('keeps grant_account out of the generic batch insertion type and runtime', () => {
    const db = read('src/lib/db.ts')
    const helperStart = db.indexOf(
      'export async function createRithmicBatch(input:',
    )
    const helperEnd = db.indexOf(
      'export type RithmicGrantBatchAdmissionDisposition',
      helperStart,
    )
    const helper = db.slice(helperStart, helperEnd)

    expect(db).toContain(
      "export type RithmicNonGrantBatchOp =\n  Exclude<RithmicBatchOp, 'grant_account'>",
    )
    expect(helper).toContain('opType: RithmicNonGrantBatchOp')
    expect(helper).toContain(
      "if ((input.opType as RithmicBatchOp) === 'grant_account')",
    )
    expect(helper.indexOf("=== 'grant_account'"))
      .toBeLessThan(helper.indexOf('await ensureSchema()'))
  })
})
