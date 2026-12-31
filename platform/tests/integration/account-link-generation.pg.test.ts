import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { sql as vercelSql } from '@vercel/postgres'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES,
  APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
} from '@/lib/account-link-generation-schema'

const DEDICATED_URL_VAR = 'ACCOUNT_LINK_GENERATION_TEST_PG_URL'
const CI_BOOTSTRAP_URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const configuredUrl =
  process.env[DEDICATED_URL_VAR]
  ?? process.env[CI_BOOTSTRAP_URL_VAR]
const configuredUrlVar = process.env[DEDICATED_URL_VAR]
  ? DEDICATED_URL_VAR
  : CI_BOOTSTRAP_URL_VAR

function isDisposableLocal(url: string): boolean {
  try {
    const parsed = new URL(url)
    const databaseName = decodeURIComponent(
      parsed.pathname.replace(/^\//, ''),
    )
    return (
      (
        parsed.hostname === 'localhost'
        || parsed.hostname === '127.0.0.1'
      )
      && /_ci$/.test(databaseName)
    )
  } catch {
    return false
  }
}

const enabled =
  !!configuredUrl
  && isDisposableLocal(configuredUrl)

if (configuredUrl && !enabled) {
  throw new Error(
    `${configuredUrlVar} must point at localhost/127.0.0.1 with a `
    + 'database whose name ends in _ci. This suite creates and drops a '
    + 'disposable child database and refuses every other target.',
  )
}

const isolatedDatabaseName =
  `account_link_generation_${process.pid}_`
  + `${randomBytes(4).toString('hex')}_ci`
const leastPrivilegeRoleName =
  `account_link_dml_${process.pid}_${randomBytes(4).toString('hex')}`
const catalogTamperRoleName =
  `account_link_acl_tamper_${process.pid}_`
  + randomBytes(4).toString('hex')

if (!/^[a-z0-9_]+_ci$/.test(isolatedDatabaseName)) {
  throw new Error('generated PostgreSQL test database name is unsafe')
}
if (!/^[a-z0-9_]+$/.test(leastPrivilegeRoleName)) {
  throw new Error('generated PostgreSQL test role name is unsafe')
}
if (!/^[a-z0-9_]+$/.test(catalogTamperRoleName)) {
  throw new Error('generated PostgreSQL tamper role name is unsafe')
}

const isolatedUrl = enabled
  ? (() => {
      const parsed = new URL(configuredUrl!)
      parsed.pathname = `/${isolatedDatabaseName}`
      return parsed.toString()
    })()
  : null

const originalPostgresUrl = process.env.POSTGRES_URL
const originalNonPoolingUrl = process.env.POSTGRES_URL_NON_POOLING

const bootstrapPool = enabled
  ? new Pool({
      connectionString: configuredUrl,
      max: 2,
      application_name: 'account_link_generation_bootstrap',
    })
  : null

const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 16,
      application_name: 'account_link_generation_integration',
      options: '-c timezone=UTC',
    })
  : null

if (enabled) {

  const query = (text: string, values?: unknown[]) =>
    applicationPool!.query(text, values)
  const taggedSql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = strings[0] ?? ''
      for (let index = 0; index < values.length; index += 1) {
        text += `$${index + 1}${strings[index + 1] ?? ''}`
      }
      return query(text, values)
    },
    {
      query,
      connect: () => applicationPool!.connect(),
    },
  )
  vi.doMock('@vercel/postgres', () => ({
    sql: taggedSql,
    db: taggedSql,
  }))
  vi.doMock('@/lib/account-link-generation-install-policy', () => ({
    ACCOUNT_LINK_IDENTITY_INSTALL_CEILING: 'maintenance_approved',
  }))
  process.env.POSTGRES_URL = isolatedUrl!
  process.env.POSTGRES_URL_NON_POOLING = isolatedUrl!
}

let db: typeof import('@/lib/db')

const BEHAVIOR_PREFIX = 'it-alg-'
const LEGACY_PREFIX = 'legacy-alg-'
let fixtureOrdinal = 0

interface InitResult {
  success: boolean
  error?: string
}

interface FreshCatalogSnapshot {
  marker: Array<Record<string, unknown>>
  columns: Array<Record<string, unknown>>
  functions: Array<Record<string, unknown>>
  triggers: Array<Record<string, unknown>>
  indexes: Array<Record<string, unknown>>
  sequences: Array<Record<string, unknown>>
  allocationTable: string | null
}

interface AtomicFailureSnapshot {
  init: InitResult
  markerCount: number
  epochColumnCount: number
  allocationTable: string | null
  accountSequence: string | null
  ownerSequence: string | null
  weakIndexDefinition: string
}

interface LegacySnapshot {
  users: Array<Record<string, unknown>>
  accounts: Array<Record<string, unknown>>
  allocations: Array<Record<string, unknown>>
  markerCount: number
}

let freshCatalog: FreshCatalogSnapshot
let atomicFailure: AtomicFailureSnapshot
let legacySnapshot: LegacySnapshot

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) {
    throw new Error('PostgreSQL integration test is disabled')
  }
  return applicationPool.query(text, values)
}

async function createIsolatedDatabase(): Promise<void> {
  if (!bootstrapPool) return
  const existing = await bootstrapPool.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [isolatedDatabaseName],
  )
  if (existing.rows.length > 0) {
    throw new Error(
      `refusing to reuse unexpected test database ${isolatedDatabaseName}`,
    )
  }

  await bootstrapPool.query(
    `CREATE DATABASE "${isolatedDatabaseName}"
       WITH TEMPLATE template0
            ENCODING 'UTF8'
            LC_COLLATE 'C'
            LC_CTYPE 'C'`,
  )
}

async function waitForIsolatedDatabaseConnectionsToClose(): Promise<void> {
  if (!bootstrapPool) return
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const sessions = await bootstrapPool.query(
      `SELECT COUNT(*)::integer AS count
         FROM pg_stat_activity
        WHERE datname = $1`,
      [isolatedDatabaseName],
    )
    if (Number(sessions.rows[0]?.count ?? 0) === 0) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(
    `PostgreSQL clients did not disconnect from ${isolatedDatabaseName}`,
  )
}

async function dropIsolatedDatabase(): Promise<void> {
  if (!bootstrapPool) return
  await bootstrapPool.query(
    `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
      WHERE datname = $1
        AND pid <> pg_backend_pid()`,
    [isolatedDatabaseName],
  )
  await bootstrapPool.query(
    `DROP DATABASE IF EXISTS "${isolatedDatabaseName}"`,
  )
}

async function captureFreshCatalog(): Promise<FreshCatalogSnapshot> {
  await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)

  const marker = await query(
    `SELECT migration_key, applied_at::text
       FROM public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  const columns = await query(
    `SELECT relation.relname AS relation_name,
            attribute.attname AS column_name,
            pg_catalog.format_type(
              attribute.atttypid,
              attribute.atttypmod
            ) AS type_name,
            attribute.attnotnull AS not_null,
            pg_catalog.pg_get_expr(
              default_row.adbin,
              default_row.adrelid
            ) AS default_expression
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation
         ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
       LEFT JOIN pg_catalog.pg_attrdef AS default_row
         ON default_row.adrelid = attribute.attrelid
        AND default_row.adnum = attribute.attnum
      WHERE namespace.nspname = 'public'
        AND (
          (
            relation.relname = 'accounts'
            AND attribute.attname IN (
              'account_identity_incarnation',
              'account_link_generation'
            )
          )
          OR (
            relation.relname = 'users'
            AND attribute.attname IN (
              'volumetrica_identity_incarnation',
              'volumetrica_identity_generation'
            )
          )
        )
        AND attribute.attnum > 0
        AND attribute.attisdropped IS FALSE
      ORDER BY relation.relname, attribute.attname`,
  )
  const functions = await query(
    `SELECT procedure.proname AS function_name,
            procedure.oid::text AS object_oid,
            procedure.proconfig,
            procedure.prosecdef AS security_definer,
            (
              SELECT COUNT(*)::integer
                FROM pg_catalog.aclexplode(
                       COALESCE(
                         procedure.proacl,
                         pg_catalog.acldefault(
                           'f',
                           procedure.proowner
                         )
                       )
                     ) AS privilege
               WHERE privilege.grantee = 0
                 AND privilege.privilege_type = 'EXECUTE'
            ) AS public_execute_privileges
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = 'public'
        AND procedure.proname = ANY($1::text[])
      ORDER BY procedure.proname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions]],
  )
  const triggers = await query(
    `SELECT trigger_row.tgname AS trigger_name,
            trigger_row.oid::text AS object_oid,
            trigger_row.tgenabled
       FROM pg_catalog.pg_trigger AS trigger_row
      WHERE trigger_row.tgname = ANY($1::text[])
        AND trigger_row.tgisinternal IS FALSE
      ORDER BY trigger_row.tgname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers]],
  )
  const indexes = await query(
    `SELECT index_relation.relname AS index_name,
            index_relation.oid::text AS object_oid,
            index_row.indisunique,
            index_row.indisvalid,
            index_row.indisready,
            index_row.indislive
       FROM pg_catalog.pg_class AS index_relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = index_relation.relnamespace
       JOIN pg_catalog.pg_index AS index_row
         ON index_row.indexrelid = index_relation.oid
      WHERE namespace.nspname = 'public'
        AND index_relation.relname = ANY($1::text[])
      ORDER BY index_relation.relname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes]],
  )
  const sequences = await query(
    `SELECT sequence_relation.relname AS sequence_name,
            sequence_relation.oid::text AS object_oid,
            sequence_row.seqtypid::pg_catalog.regtype::text AS type_name,
            sequence_row.seqstart::text,
            sequence_row.seqincrement::text,
            sequence_row.seqmax::text,
            sequence_row.seqmin::text,
            sequence_row.seqcache::text,
            sequence_row.seqcycle,
            (
              SELECT COUNT(*)::integer
                FROM pg_catalog.aclexplode(
                       COALESCE(
                         sequence_relation.relacl,
                         pg_catalog.acldefault(
                           'S',
                           sequence_relation.relowner
                         )
                       )
                     ) AS privilege
               WHERE privilege.grantee = 0
            ) AS public_privileges,
            (
              SELECT COUNT(*)::integer
                FROM pg_catalog.pg_depend AS dependency
               WHERE dependency.classid =
                     'pg_catalog.pg_class'::pg_catalog.regclass
                 AND dependency.objid = sequence_relation.oid
                 AND dependency.objsubid = 0
                 AND dependency.refclassid =
                     'pg_catalog.pg_class'::pg_catalog.regclass
                 AND dependency.deptype IN ('a', 'i')
            ) AS ownership_dependencies
       FROM pg_catalog.pg_class AS sequence_relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = sequence_relation.relnamespace
       JOIN pg_catalog.pg_sequence AS sequence_row
         ON sequence_row.seqrelid = sequence_relation.oid
      WHERE namespace.nspname = 'public'
        AND sequence_relation.relname = ANY($1::text[])
      ORDER BY sequence_relation.relname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences]],
  )
  const allocationTable = await query(
    `SELECT pg_catalog.to_regclass(
              'public.provider_identity_incarnation_allocations'
            )::text AS relation_name`,
  )

  return {
    marker: marker.rows,
    columns: columns.rows,
    functions: functions.rows,
    triggers: triggers.rows,
    indexes: indexes.rows,
    sequences: sequences.rows,
    allocationTable:
      (allocationTable.rows[0]?.relation_name as string | null) ?? null,
  }
}

async function uninstallIdentityFoundation(): Promise<void> {
  await query(`
    DROP TRIGGER trg_accounts_00_allocate_identity
      ON public.accounts;
    DROP TRIGGER trg_accounts_00_reject_identity_authority_update
      ON public.accounts;
    DROP TRIGGER trg_accounts_10_advance_link_generation
      ON public.accounts;
    DROP TRIGGER trg_users_00_allocate_volumetrica_identity
      ON public.users;
    DROP TRIGGER
      trg_users_00_reject_volumetrica_identity_authority_update
      ON public.users;
    DROP TRIGGER
      trg_users_10_advance_volumetrica_identity_generation
      ON public.users;
    DROP TRIGGER
      trg_provider_identity_allocations_00_append_only
      ON public.provider_identity_incarnation_allocations;
    DROP TRIGGER
      trg_provider_identity_allocations_00_reject_truncate
      ON public.provider_identity_incarnation_allocations;

    DROP FUNCTION public.allocate_account_identity_incarnation();
    DROP FUNCTION public.reject_account_identity_authority_update();
    DROP FUNCTION public.advance_account_link_generation();
    DROP FUNCTION
      public.allocate_user_volumetrica_identity_incarnation();
    DROP FUNCTION
      public.reject_user_volumetrica_identity_authority_update();
    DROP FUNCTION
      public.advance_user_volumetrica_identity_generation();
    DROP FUNCTION
      public.reject_provider_identity_allocation_mutation();

    DROP INDEX public.uq_accounts_account_identity_incarnation;
    DROP INDEX public.uq_users_volumetrica_identity_incarnation;
    DROP INDEX
      public.idx_accounts_normalized_volumetrica_account_id;
    DROP INDEX
      public.idx_users_normalized_volumetrica_user_id;

    ALTER TABLE public.accounts
      DROP CONSTRAINT ck_accounts_identity_incarnation_positive,
      DROP CONSTRAINT ck_accounts_link_generation_nonnegative,
      DROP COLUMN account_identity_incarnation,
      DROP COLUMN account_link_generation;
    ALTER TABLE public.users
      DROP CONSTRAINT
        ck_users_volumetrica_identity_incarnation_positive,
      DROP CONSTRAINT
        ck_users_volumetrica_identity_generation_nonnegative,
      DROP COLUMN volumetrica_identity_incarnation,
      DROP COLUMN volumetrica_identity_generation;

    DROP TABLE public.provider_identity_incarnation_allocations;
    DROP SEQUENCE public.account_identity_incarnation_seq;
    DROP SEQUENCE public.volumetrica_identity_incarnation_seq;

    DELETE FROM public.app_schema_migrations
     WHERE migration_key =
           '${ACCOUNT_LINK_IDENTITY_MIGRATION_KEY}';
  `)
}

async function seedLegacyRows(): Promise<void> {
  await query(
    `INSERT INTO public.users (
       id, email, password_hash, name, surname,
       volumetrica_user_id, created_at, updated_at
     )
     VALUES
       ($1, $2, 'x', 'Legacy', 'One', $3, NOW(), NOW()),
       ($4, $5, 'x', 'Legacy', 'Two', $6, NOW(), NOW())`,
    [
      `${LEGACY_PREFIX}user-1`,
      `${LEGACY_PREFIX}user-1@example.test`,
      'LegacyOwner',
      `${LEGACY_PREFIX}user-2`,
      `${LEGACY_PREFIX}user-2@example.test`,
      ' legacyowner ',
    ],
  )
  await query(
    `INSERT INTO public.accounts (
       id, user_id, volumetrica_account_id, account_type,
       account_size, status, provider, created_at, updated_at
     )
     VALUES
       ($1, $2, $3, 'evaluation', 50000, 'active',
        'volumetrica', NOW(), NOW()),
       ($4, $5, $6, 'evaluation', 50000, 'active',
        'volumetrica', NOW(), NOW())`,
    [
      `${LEGACY_PREFIX}account-1`,
      `${LEGACY_PREFIX}user-1`,
      'LegacyAccount',
      `${LEGACY_PREFIX}account-2`,
      `${LEGACY_PREFIX}user-2`,
      ' legacyaccount ',
    ],
  )
}

async function captureAtomicFailure(
  init: InitResult,
): Promise<AtomicFailureSnapshot> {
  const marker = await query(
    `SELECT COUNT(*)::integer AS count
       FROM public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  const columns = await query(
    `SELECT COUNT(*)::integer AS count
       FROM pg_catalog.pg_attribute AS attribute
      WHERE attribute.attrelid IN (
              'public.accounts'::pg_catalog.regclass,
              'public.users'::pg_catalog.regclass
            )
        AND attribute.attname IN (
              'account_identity_incarnation',
              'account_link_generation',
              'volumetrica_identity_incarnation',
              'volumetrica_identity_generation'
            )
        AND attribute.attnum > 0
        AND attribute.attisdropped IS FALSE`,
  )
  const relations = await query(
    `SELECT
       pg_catalog.to_regclass(
         'public.provider_identity_incarnation_allocations'
       )::text AS allocation_table,
       pg_catalog.to_regclass(
         'public.account_identity_incarnation_seq'
       )::text AS account_sequence,
       pg_catalog.to_regclass(
         'public.volumetrica_identity_incarnation_seq'
       )::text AS owner_sequence,
       pg_catalog.pg_get_indexdef(
         'public.idx_accounts_normalized_volumetrica_account_id'
           ::pg_catalog.regclass
       ) AS weak_index_definition`,
  )
  return {
    init,
    markerCount: Number(marker.rows[0]?.count ?? -1),
    epochColumnCount: Number(columns.rows[0]?.count ?? -1),
    allocationTable:
      (relations.rows[0]?.allocation_table as string | null) ?? null,
    accountSequence:
      (relations.rows[0]?.account_sequence as string | null) ?? null,
    ownerSequence:
      (relations.rows[0]?.owner_sequence as string | null) ?? null,
    weakIndexDefinition: String(
      relations.rows[0]?.weak_index_definition ?? '',
    ),
  }
}

async function captureLegacySnapshot(): Promise<LegacySnapshot> {
  await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
  const users = await query(
    `SELECT id, volumetrica_user_id,
            volumetrica_identity_incarnation::text,
            volumetrica_identity_generation::text
       FROM public.users
      WHERE id LIKE $1
      ORDER BY id`,
    [`${LEGACY_PREFIX}%`],
  )
  const accounts = await query(
    `SELECT id, user_id, provider, volumetrica_account_id,
            external_account_id, external_user_id,
            account_identity_incarnation::text,
            account_link_generation::text
       FROM public.accounts
      WHERE id LIKE $1
      ORDER BY id`,
    [`${LEGACY_PREFIX}%`],
  )
  const allocations = await query(
    `SELECT identity_kind, logical_id, incarnation::text
       FROM public.provider_identity_incarnation_allocations
      WHERE logical_id LIKE $1
      ORDER BY identity_kind, logical_id`,
    [`${LEGACY_PREFIX}%`],
  )
  const marker = await query(
    `SELECT COUNT(*)::integer AS count
       FROM public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  return {
    users: users.rows,
    accounts: accounts.rows,
    allocations: allocations.rows,
    markerCount: Number(marker.rows[0]?.count ?? -1),
  }
}

async function captureFoundationState() {
  const marker = await query(
    `SELECT migration_key, applied_at::text
       FROM public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  const objects = await query(
    `SELECT object_kind, object_name, object_oid
       FROM (
         SELECT 'function'::text AS object_kind,
                procedure.proname::text AS object_name,
                procedure.oid::text AS object_oid
           FROM pg_catalog.pg_proc AS procedure
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = procedure.pronamespace
          WHERE namespace.nspname = 'public'
            AND procedure.proname = ANY($1::text[])
         UNION ALL
         SELECT 'trigger',
                trigger_row.tgname,
                trigger_row.oid::text
           FROM pg_catalog.pg_trigger AS trigger_row
          WHERE trigger_row.tgname = ANY($2::text[])
            AND trigger_row.tgisinternal IS FALSE
         UNION ALL
         SELECT 'index',
                index_relation.relname,
                index_relation.oid::text
           FROM pg_catalog.pg_class AS index_relation
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = index_relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND index_relation.relname = ANY($3::text[])
         UNION ALL
         SELECT 'sequence',
                sequence_relation.relname,
                sequence_relation.oid::text
           FROM pg_catalog.pg_class AS sequence_relation
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = sequence_relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND sequence_relation.relname = ANY($4::text[])
         UNION ALL
         SELECT 'table',
                relation.relname,
                relation.oid::text
           FROM pg_catalog.pg_class AS relation
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND relation.relname =
                  'provider_identity_incarnation_allocations'
       ) AS installed
      ORDER BY object_kind, object_name`,
    [
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences],
    ],
  )
  const sequences = await query(
    `SELECT 'account'::text AS identity_kind,
            last_value::text, is_called
       FROM public.account_identity_incarnation_seq
     UNION ALL
     SELECT 'volumetrica_owner',
            last_value::text, is_called
       FROM public.volumetrica_identity_incarnation_seq
      ORDER BY identity_kind`,
  )
  const epochs = await query(
    `SELECT 'account'::text AS identity_kind,
            id, volumetrica_account_id AS raw_identity,
            account_identity_incarnation::text AS incarnation,
            account_link_generation::text AS generation
       FROM public.accounts
      WHERE id LIKE $1
     UNION ALL
     SELECT 'volumetrica_owner',
            id, volumetrica_user_id,
            volumetrica_identity_incarnation::text,
            volumetrica_identity_generation::text
       FROM public.users
      WHERE id LIKE $1
      ORDER BY identity_kind, id`,
    [`${LEGACY_PREFIX}%`],
  )
  return {
    marker: marker.rows,
    objects: objects.rows,
    sequences: sequences.rows,
    epochs: epochs.rows,
  }
}

function fixtureToken(label: string): string {
  fixtureOrdinal += 1
  return `${label}-${fixtureOrdinal}`
}

interface InsertUserOptions {
  id?: string
  email?: string
  volumetricaUserId?: string | null
  suppliedIncarnation?: string
  suppliedGeneration?: string
}

async function insertUser(
  options: InsertUserOptions = {},
): Promise<Record<string, any>> {
  const token = fixtureToken('u')
  const id = options.id ?? `${BEHAVIOR_PREFIX}${token}`
  const email =
    options.email
    ?? `${id.replace(/[^a-z0-9]/gi, '-')}@example.test`
  const volumetricaUserId =
    options.volumetricaUserId === undefined
      ? `owner-${token}`
      : options.volumetricaUserId

  const result = options.suppliedIncarnation === undefined
    ? await query(
        `INSERT INTO public.users (
           id, email, password_hash, name, surname,
           volumetrica_user_id, created_at, updated_at
         )
         VALUES ($1, $2, 'x', 'Identity', 'Test', $3, NOW(), NOW())
         RETURNING *`,
        [id, email, volumetricaUserId],
      )
    : await query(
        `INSERT INTO public.users (
           id, email, password_hash, name, surname,
           volumetrica_user_id,
           volumetrica_identity_incarnation,
           volumetrica_identity_generation,
           created_at, updated_at
         )
         VALUES (
           $1, $2, 'x', 'Identity', 'Test', $3,
           $4::bigint, $5::bigint, NOW(), NOW()
         )
         RETURNING *`,
        [
          id,
          email,
          volumetricaUserId,
          options.suppliedIncarnation,
          options.suppliedGeneration ?? '0',
        ],
      )
  return result.rows[0]
}

interface InsertAccountOptions {
  id?: string
  userId: string
  volumetricaAccountId?: string
  provider?: string | null
  externalAccountId?: string | null
  externalUserId?: string | null
  suppliedIncarnation?: string
  suppliedGeneration?: string
}

async function insertAccount(
  options: InsertAccountOptions,
): Promise<Record<string, any>> {
  const token = fixtureToken('a')
  const id = options.id ?? `${BEHAVIOR_PREFIX}${token}`
  const volumetricaAccountId =
    options.volumetricaAccountId ?? `account-${token}`
  const provider =
    options.provider === undefined ? 'volumetrica' : options.provider
  const externalAccountId = options.externalAccountId ?? null
  const externalUserId = options.externalUserId ?? null

  const result = options.suppliedIncarnation === undefined
    ? await query(
        `INSERT INTO public.accounts (
           id, user_id, volumetrica_account_id, account_type,
           account_size, status, provider, external_account_id,
           external_user_id, created_at, updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000, 'active',
           $4, $5, $6, NOW(), NOW()
         )
         RETURNING *`,
        [
          id,
          options.userId,
          volumetricaAccountId,
          provider,
          externalAccountId,
          externalUserId,
        ],
      )
    : await query(
        `INSERT INTO public.accounts (
           id, user_id, volumetrica_account_id, account_type,
           account_size, status, provider, external_account_id,
           external_user_id, account_identity_incarnation,
           account_link_generation, created_at, updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000, 'active',
           $4, $5, $6, $7::bigint, $8::bigint, NOW(), NOW()
         )
         RETURNING *`,
        [
          id,
          options.userId,
          volumetricaAccountId,
          provider,
          externalAccountId,
          externalUserId,
          options.suppliedIncarnation,
          options.suppliedGeneration ?? '0',
        ],
      )
  return result.rows[0]
}

async function readAccount(id: string): Promise<Record<string, any>> {
  const result = await query(
    `SELECT *,
            account_identity_incarnation::text AS incarnation_text,
            account_link_generation::text AS generation_text
       FROM public.accounts
      WHERE id = $1`,
    [id],
  )
  if (!result.rows[0]) throw new Error(`missing account ${id}`)
  return result.rows[0]
}

async function readUser(id: string): Promise<Record<string, any>> {
  const result = await query(
    `SELECT *,
            volumetrica_identity_incarnation::text AS incarnation_text,
            volumetrica_identity_generation::text AS generation_text
       FROM public.users
      WHERE id = $1`,
    [id],
  )
  if (!result.rows[0]) throw new Error(`missing user ${id}`)
  return result.rows[0]
}

async function expectPgError(
  promise: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<any> {
  const error = await promise.then(
    () => null,
    failure => failure,
  )
  expect(error).toBeTruthy()
  expect(error).toMatchObject({ code })
  if (constraint) {
    expect(error).toMatchObject({ constraint })
  }
  return error
}

async function cleanBehaviorFixtures(): Promise<void> {
  await query(
    `DELETE FROM public.accounts
      WHERE id LIKE $1`,
    [`${BEHAVIOR_PREFIX}%`],
  )
  await query(
    `DELETE FROM public.users
      WHERE id LIKE $1
         OR email LIKE $1`,
    [`${BEHAVIOR_PREFIX}%`],
  )
}

async function dropGeneratedRole(roleName: string): Promise<void> {
  if (!/^[a-z0-9_]+$/.test(roleName)) {
    throw new Error('refusing to drop an unsafe PostgreSQL role name')
  }
  const installed = await query(
    `SELECT 1
       FROM pg_catalog.pg_roles
      WHERE rolname = $1`,
    [roleName],
  )
  if (installed.rowCount === 0) return
  await query(`DROP OWNED BY "${roleName}"`)
  await query(`DROP ROLE "${roleName}"`)
}

async function waitForBlockedStatement(
  marker: string,
): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const blocked = await query(
      `SELECT 1
         FROM pg_catalog.pg_stat_activity
        WHERE datname = pg_catalog.current_database()
          AND application_name =
                'account_link_generation_integration'
          AND state = 'active'
          AND query LIKE $1
          AND pg_catalog.cardinality(
                pg_catalog.pg_blocking_pids(pid)
              ) > 0
        LIMIT 1`,
      [`%${marker}%`],
    )
    if (blocked.rows.length === 1) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`${marker} did not reach the expected row lock`)
}

async function expectCatalogTamperRejected(
  corruptionSql: string,
  assertionsSql = ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
): Promise<void> {
  const client = await applicationPool!.connect()
  let transactionOpen = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    await client.query(corruptionSql)
    await expect(
      client.query(assertionsSql),
    ).rejects.toMatchObject({ code: '55000' })
  } finally {
    if (transactionOpen) {
      await client.query('ROLLBACK').catch(() => {})
    }
    client.release()
  }
  await query(assertionsSql)
}

const PROTECTED_RELATION_CATALOG_CASES = [
  {
    relationName: 'accounts',
    assertionsSql: ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  },
  {
    relationName: 'users',
    assertionsSql: ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  },
  {
    relationName: 'provider_identity_incarnation_allocations',
    assertionsSql: ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  },
  {
    relationName: 'app_schema_migrations',
    assertionsSql: APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
  },
] as const

const INHERITANCE_TAMPER_CASES =
  PROTECTED_RELATION_CATALOG_CASES.flatMap(testCase => [
    {
      label: `${testCase.relationName} as inheritance parent`,
      assertionsSql: testCase.assertionsSql,
      corruptionSql: `
        CREATE TABLE public.account_link_catalog_tamper_child ()
          INHERITS (public.${testCase.relationName})
      `,
    },
    {
      label: `${testCase.relationName} as inheritance child`,
      assertionsSql: testCase.assertionsSql,
      corruptionSql: `
        CREATE TABLE public.account_link_catalog_tamper_parent ();
        ALTER TABLE public.${testCase.relationName}
          INHERIT public.account_link_catalog_tamper_parent
      `,
    },
  ])

const REWRITE_RULE_TAMPER_CASES =
  PROTECTED_RELATION_CATALOG_CASES.map(testCase => ({
    label: testCase.relationName,
    assertionsSql: testCase.assertionsSql,
    corruptionSql: `
      CREATE RULE account_link_catalog_tamper_rule
        AS ON UPDATE TO public.${testCase.relationName}
        DO ALSO NOTHING
    `,
  }))

const SEQUENCE_ACL_TAMPER_CASES =
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences.flatMap(sequenceName =>
    ['USAGE', 'SELECT', 'UPDATE'].map(privilege => ({
      label:
        `${privilege} on sequence ${sequenceName} to named role`,
      corruptionSql: `
        GRANT ${privilege}
          ON SEQUENCE public.${sequenceName}
          TO "${catalogTamperRoleName}"
      `,
    })))

const FUNCTION_ACL_TAMPER_CASES =
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions.map(functionName => ({
    label: `EXECUTE on function ${functionName} to named role`,
    corruptionSql: `
      GRANT EXECUTE
        ON FUNCTION public.${functionName}()
        TO "${catalogTamperRoleName}"
    `,
  }))

const LEDGER_TABLE_ACL_TAMPER_CASES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
].map(privilege => ({
  label: `${privilege} on allocation ledger to named role`,
  corruptionSql: `
    GRANT ${privilege}
      ON TABLE public.provider_identity_incarnation_allocations
      TO "${catalogTamperRoleName}"
  `,
}))

const LEDGER_COLUMN_ACL_TAMPER_CASES = [
  {
    privilege: 'SELECT',
    columns: 'identity_kind',
  },
  {
    privilege: 'INSERT',
    columns: 'identity_kind, logical_id, incarnation',
  },
  {
    privilege: 'UPDATE',
    columns: 'logical_id',
  },
  {
    privilege: 'REFERENCES',
    columns: 'incarnation',
  },
].map(({ privilege, columns }) => ({
  label:
    `${privilege} (${columns}) on allocation ledger to named role`,
  corruptionSql: `
    GRANT ${privilege} (${columns})
      ON TABLE public.provider_identity_incarnation_allocations
      TO "${catalogTamperRoleName}"
  `,
}))

const MARKER_ACL_TAMPER_CASES = [
  {
    label: 'SELECT on migration marker to named role',
    corruptionSql: `
      GRANT SELECT
        ON TABLE public.app_schema_migrations
        TO "${catalogTamperRoleName}"
    `,
  },
  {
    label: 'INSERT on migration marker to named role',
    corruptionSql: `
      GRANT INSERT
        ON TABLE public.app_schema_migrations
        TO "${catalogTamperRoleName}"
    `,
  },
  {
    label: 'UPDATE (migration_key) on migration marker to named role',
    corruptionSql: `
      GRANT UPDATE (migration_key)
        ON TABLE public.app_schema_migrations
        TO "${catalogTamperRoleName}"
    `,
  },
].map(testCase => ({
  ...testCase,
  assertionsSql: APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
}))

const PUBLIC_ACL_TAMPER_CASES = [
  {
    label: 'USAGE on account sequence to PUBLIC',
    corruptionSql: `
      GRANT USAGE
        ON SEQUENCE public.account_identity_incarnation_seq
        TO PUBLIC
    `,
  },
  {
    label: 'EXECUTE on account allocator to PUBLIC',
    corruptionSql: `
      GRANT EXECUTE
        ON FUNCTION public.allocate_account_identity_incarnation()
        TO PUBLIC
    `,
  },
  {
    label: 'INSERT on allocation ledger to PUBLIC',
    corruptionSql: `
      GRANT INSERT
        ON TABLE public.provider_identity_incarnation_allocations
        TO PUBLIC
    `,
  },
]

const ACL_TAMPER_CASES = [
  ...SEQUENCE_ACL_TAMPER_CASES,
  ...FUNCTION_ACL_TAMPER_CASES,
  ...LEDGER_TABLE_ACL_TAMPER_CASES,
  ...LEDGER_COLUMN_ACL_TAMPER_CASES,
  ...MARKER_ACL_TAMPER_CASES,
  ...PUBLIC_ACL_TAMPER_CASES,
]

const describePg = enabled ? describe.sequential : describe.skip

describePg('account-link identity generations on real PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    db = await import('@/lib/db')

    const freshInit = await db.initDatabase()
    if (!freshInit.success) {
      throw new Error(`fresh initDatabase failed: ${freshInit.error}`)
    }
    freshCatalog = await captureFreshCatalog()

    await uninstallIdentityFoundation()
    await seedLegacyRows()

    await query(
      `CREATE INDEX idx_accounts_normalized_volumetrica_account_id
         ON public.accounts USING btree (id)`,
    )
    const expectedFailure = await db.initDatabase()
    atomicFailure = await captureAtomicFailure(expectedFailure)
    await query(
      `DROP INDEX public.idx_accounts_normalized_volumetrica_account_id`,
    )

    const legacyInit = await db.initDatabase()
    if (!legacyInit.success) {
      throw new Error(`legacy initDatabase failed: ${legacyInit.error}`)
    }
    legacySnapshot = await captureLegacySnapshot()

    await dropGeneratedRole(catalogTamperRoleName)
    await query(`
      CREATE ROLE "${catalogTamperRoleName}"
        NOLOGIN
        NOSUPERUSER
        NOCREATEDB
        NOCREATEROLE
        NOINHERIT
        NOREPLICATION
        NOBYPASSRLS
    `)
  }, 240_000)

  beforeEach(async () => {
    await cleanBehaviorFixtures()
  })

  afterEach(async () => {
    await cleanBehaviorFixtures()
  })

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    if (applicationPool) {
      await cleanBehaviorFixtures().catch(() => {})
      await dropGeneratedRole(leastPrivilegeRoleName).catch(() => {})
      await dropGeneratedRole(catalogTamperRoleName).catch(() => {})
      await applicationPool.end().catch(() => {})
    }
    await waitForIsolatedDatabaseConnectionsToClose().catch(() => {})
    await dropIsolatedDatabase().catch(() => {})
    await bootstrapPool?.end().catch(() => {})
    if (originalPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL
    } else {
      process.env.POSTGRES_URL = originalPostgresUrl
    }
    if (originalNonPoolingUrl === undefined) {
      delete process.env.POSTGRES_URL_NON_POOLING
    } else {
      process.env.POSTGRES_URL_NON_POOLING = originalNonPoolingUrl
    }
  }, 30_000)

  it('installs the exact fresh catalog and one durable marker', () => {
    expect(freshCatalog.marker).toHaveLength(1)
    expect(freshCatalog.marker[0]?.migration_key).toBe(
      ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
    )
    expect(freshCatalog.columns).toEqual([
      {
        relation_name: 'accounts',
        column_name: 'account_identity_incarnation',
        type_name: 'bigint',
        not_null: true,
        default_expression: null,
      },
      {
        relation_name: 'accounts',
        column_name: 'account_link_generation',
        type_name: 'bigint',
        not_null: true,
        default_expression: '0',
      },
      {
        relation_name: 'users',
        column_name: 'volumetrica_identity_generation',
        type_name: 'bigint',
        not_null: true,
        default_expression: '0',
      },
      {
        relation_name: 'users',
        column_name: 'volumetrica_identity_incarnation',
        type_name: 'bigint',
        not_null: true,
        default_expression: null,
      },
    ])
    expect(
      freshCatalog.functions.map(row => row.function_name),
    ).toEqual(
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions].sort(),
    )
    expect(
      freshCatalog.functions.map(row => ({
        name: row.function_name,
        securityDefiner: row.security_definer,
        publicExecutePrivileges: row.public_execute_privileges,
        config: row.proconfig,
      })),
    ).toEqual(
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions]
        .sort()
        .map(name => ({
          name,
          securityDefiner:
            name === 'allocate_account_identity_incarnation'
            || name
              === 'allocate_user_volumetrica_identity_incarnation',
          publicExecutePrivileges: 0,
          config: ['search_path=pg_catalog, pg_temp'],
        })),
    )
    expect(
      freshCatalog.triggers.map(row => row.trigger_name),
    ).toEqual(
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers].sort(),
    )
    expect(
      freshCatalog.triggers.every(row => row.tgenabled === 'A'),
    ).toBe(true)
    expect(
      freshCatalog.indexes.map(row => ({
        name: row.index_name,
        unique: row.indisunique,
        valid: row.indisvalid,
        ready: row.indisready,
        live: row.indislive,
      })),
    ).toEqual([
      {
        name: 'idx_accounts_normalized_volumetrica_account_id',
        unique: false,
        valid: true,
        ready: true,
        live: true,
      },
      {
        name: 'idx_users_normalized_volumetrica_user_id',
        unique: false,
        valid: true,
        ready: true,
        live: true,
      },
      {
        name: 'uq_accounts_account_identity_incarnation',
        unique: true,
        valid: true,
        ready: true,
        live: true,
      },
      {
        name: 'uq_users_volumetrica_identity_incarnation',
        unique: true,
        valid: true,
        ready: true,
        live: true,
      },
    ])
    expect(freshCatalog.sequences).toEqual([
      expect.objectContaining({
        sequence_name: 'account_identity_incarnation_seq',
        type_name: 'bigint',
        seqstart: '1',
        seqincrement: '1',
        seqmax: '9223372036854775807',
        seqmin: '1',
        seqcache: '1',
        seqcycle: false,
        public_privileges: 0,
        ownership_dependencies: 0,
      }),
      expect.objectContaining({
        sequence_name: 'volumetrica_identity_incarnation_seq',
        type_name: 'bigint',
        seqstart: '1',
        seqincrement: '1',
        seqmax: '9223372036854775807',
        seqmin: '1',
        seqcache: '1',
        seqcycle: false,
        public_privileges: 0,
        ownership_dependencies: 0,
      }),
    ])
    expect(freshCatalog.allocationTable).toBe(
      'provider_identity_incarnation_allocations',
    )
  })

  it('rolls a markerless migration back over a weak same-name index', () => {
    expect(atomicFailure.init.success).toBe(false)
    expect(atomicFailure.init.error).toMatch(
      /account_link_identity_generation_(foundation|catalog)/,
    )
    expect(atomicFailure.markerCount).toBe(0)
    expect(atomicFailure.epochColumnCount).toBe(0)
    expect(atomicFailure.allocationTable).toBeNull()
    expect(atomicFailure.accountSequence).toBeNull()
    expect(atomicFailure.ownerSequence).toBeNull()
    expect(atomicFailure.weakIndexDefinition).toContain(
      'USING btree (id)',
    )
  })

  it('backfills legacy rows without normalizing raw identity', () => {
    expect(legacySnapshot.markerCount).toBe(1)
    expect(
      legacySnapshot.users.map(row => row.volumetrica_user_id),
    ).toEqual(['LegacyOwner', ' legacyowner '])
    expect(
      legacySnapshot.accounts.map(row => row.volumetrica_account_id),
    ).toEqual(['LegacyAccount', ' legacyaccount '])
    expect(
      legacySnapshot.users.map(
        row => row.volumetrica_identity_generation,
      ),
    ).toEqual(['0', '0'])
    expect(
      legacySnapshot.accounts.map(
        row => row.account_link_generation,
      ),
    ).toEqual(['0', '0'])

    const userIncarnations = legacySnapshot.users.map(
      row => String(row.volumetrica_identity_incarnation),
    )
    const accountIncarnations = legacySnapshot.accounts.map(
      row => String(row.account_identity_incarnation),
    )
    expect(new Set(userIncarnations)).toHaveLength(2)
    expect(new Set(accountIncarnations)).toHaveLength(2)
    expect(
      [...userIncarnations, ...accountIncarnations].every(
        value => BigInt(value) > 0n,
      ),
    ).toBe(true)
    expect(legacySnapshot.allocations).toHaveLength(4)
    expect(
      legacySnapshot.allocations.map(row => row.identity_kind),
    ).toEqual([
      'account',
      'account',
      'volumetrica_owner',
      'volumetrica_owner',
    ])
  })

  it('preserves marker, objects, epochs, and sequence state on rerun', async () => {
    const before = await captureFoundationState()
    await expect(db.initDatabase()).resolves.toMatchObject({
      success: true,
    })
    await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
    expect(await captureFoundationState()).toEqual(before)
  }, 60_000)

  it('coerces caller-supplied insert epochs and records allocations', async () => {
    const user = await insertUser({
      suppliedIncarnation: '777777',
      suppliedGeneration: '888888',
    })
    expect(user.volumetrica_identity_incarnation).not.toBe('777777')
    expect(String(user.volumetrica_identity_generation)).toBe('0')

    const account = await insertAccount({
      userId: user.id,
      suppliedIncarnation: '777777',
      suppliedGeneration: '888888',
    })
    expect(account.account_identity_incarnation).not.toBe('777777')
    expect(String(account.account_link_generation)).toBe('0')

    const allocations = await query(
      `SELECT identity_kind, logical_id, incarnation::text
         FROM public.provider_identity_incarnation_allocations
        WHERE logical_id IN ($1, $2)
        ORDER BY identity_kind`,
      [user.id, account.id],
    )
    expect(allocations.rows).toEqual([
      {
        identity_kind: 'account',
        logical_id: account.id,
        incarnation: String(account.account_identity_incarnation),
      },
      {
        identity_kind: 'volumetrica_owner',
        logical_id: user.id,
        incarnation: String(user.volumetrica_identity_incarnation),
      },
    ])
  })

  it('allocates for a table-only DML role without exposing sequence or ledger authority', async () => {
    const userId = `${BEHAVIOR_PREFIX}least-privilege-user`
    const accountId = `${BEHAVIOR_PREFIX}least-privilege-account`
    const client = await applicationPool!.connect()
    let roleSelected = false

    await dropGeneratedRole(leastPrivilegeRoleName)
    await query(`
      CREATE ROLE "${leastPrivilegeRoleName}"
        NOLOGIN
        NOSUPERUSER
        NOCREATEDB
        NOCREATEROLE
        NOINHERIT
        NOREPLICATION
        NOBYPASSRLS
    `)
    try {
      await query(
        `GRANT USAGE ON SCHEMA public
           TO "${leastPrivilegeRoleName}";
         GRANT INSERT, UPDATE ON TABLE
           public.users,
           public.accounts
           TO "${leastPrivilegeRoleName}"`,
      )

      await client.query(`SET ROLE "${leastPrivilegeRoleName}"`)
      roleSelected = true

      await expectPgError(
        client.query(
          `SELECT pg_catalog.nextval(
                    'public.account_identity_incarnation_seq'
                      ::pg_catalog.regclass
                  )`,
        ),
        '42501',
      )
      await expectPgError(
        client.query(
          `SELECT 1
             FROM public.provider_identity_incarnation_allocations
            LIMIT 1`,
        ),
        '42501',
      )

      await client.query(
        `INSERT INTO public.users (
           id, email, password_hash, name, surname,
           volumetrica_user_id, created_at, updated_at
         )
         VALUES (
           $1, $2, 'x', 'Least', 'Privilege',
           $3, NOW(), NOW()
         )`,
        [
          userId,
          `${BEHAVIOR_PREFIX}least-privilege@example.test`,
          `${BEHAVIOR_PREFIX}least-privilege-owner`,
        ],
      )
      await client.query(
        `INSERT INTO public.accounts (
           id, user_id, volumetrica_account_id, account_type,
           account_size, status, provider, created_at, updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000, 'active',
           'volumetrica', NOW(), NOW()
         )`,
        [
          accountId,
          userId,
          `${BEHAVIOR_PREFIX}least-privilege-vendor`,
        ],
      )
    } finally {
      if (roleSelected) {
        await client.query('RESET ROLE').catch(() => {})
      }
      client.release()
    }

    try {
      const installed = await query(
        `SELECT account.account_identity_incarnation::text
                  AS account_incarnation,
                account.account_link_generation::text
                  AS account_generation,
                app_user.volumetrica_identity_incarnation::text
                  AS owner_incarnation,
                app_user.volumetrica_identity_generation::text
                  AS owner_generation
           FROM public.accounts AS account
           JOIN public.users AS app_user
             ON app_user.id = account.user_id
          WHERE account.id = $1`,
        [accountId],
      )
      expect(installed.rows).toHaveLength(1)
      expect(BigInt(installed.rows[0]?.account_incarnation))
        .toBeGreaterThan(0n)
      expect(BigInt(installed.rows[0]?.owner_incarnation))
        .toBeGreaterThan(0n)
      expect(installed.rows[0]).toMatchObject({
        account_generation: '0',
        owner_generation: '0',
      })

      const allocations = await query(
        `SELECT identity_kind, logical_id
           FROM public.provider_identity_incarnation_allocations
          WHERE logical_id IN ($1, $2)
          ORDER BY identity_kind`,
        [userId, accountId],
      )
      expect(allocations.rows).toEqual([
        { identity_kind: 'account', logical_id: accountId },
        { identity_kind: 'volumetrica_owner', logical_id: userId },
      ])
    } finally {
      await dropGeneratedRole(leastPrivilegeRoleName)
    }
  })

  it('rejects every caller-owned account epoch write', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })
    const incarnation = String(account.account_identity_incarnation)

    await expectPgError(
      query(
        `UPDATE public.accounts
            SET account_identity_incarnation = $2::bigint
          WHERE id = $1`,
        [account.id, (BigInt(incarnation) + 100n).toString()],
      ),
      '55000',
    )
    await expectPgError(
      query(
        `UPDATE public.accounts
            SET account_link_generation = 1
          WHERE id = $1`,
        [account.id],
      ),
      '55000',
    )

    await query(
      `UPDATE public.accounts
          SET provider = 'wealthcharts'
        WHERE id = $1`,
      [account.id],
    )
    for (const expression of [
      '2',
      '0',
      'account_link_generation',
    ]) {
      await expectPgError(
        query(
          `UPDATE public.accounts
              SET account_link_generation = ${expression}
            WHERE id = $1`,
          [account.id],
        ),
        '55000',
      )
    }
    const after = await readAccount(account.id)
    expect(after.incarnation_text).toBe(incarnation)
    expect(after.generation_text).toBe('1')
    expect(after.provider).toBe('wealthcharts')
  })

  it('rejects every caller-owned Volumetrica-owner epoch write', async () => {
    const user = await insertUser()
    const incarnation = String(user.volumetrica_identity_incarnation)

    await expectPgError(
      query(
        `UPDATE public.users
            SET volumetrica_identity_incarnation = $2::bigint
          WHERE id = $1`,
        [user.id, (BigInt(incarnation) + 100n).toString()],
      ),
      '55000',
    )
    await expectPgError(
      query(
        `UPDATE public.users
            SET volumetrica_identity_generation = 1
          WHERE id = $1`,
        [user.id],
      ),
      '55000',
    )

    await query(
      `UPDATE public.users
          SET volumetrica_user_id = $2
        WHERE id = $1`,
      [user.id, `${user.volumetrica_user_id}-changed`],
    )
    for (const expression of [
      '2',
      '0',
      'volumetrica_identity_generation',
    ]) {
      await expectPgError(
        query(
          `UPDATE public.users
              SET volumetrica_identity_generation = ${expression}
            WHERE id = $1`,
          [user.id],
        ),
        '55000',
      )
    }
    const after = await readUser(user.id)
    expect(after.incarnation_text).toBe(incarnation)
    expect(after.generation_text).toBe('1')
  })

  it.each([
    'user_id',
    'provider',
    'volumetrica_account_id',
    'external_account_id',
    'external_user_id',
  ] as const)(
    'advances once when account tuple field %s changes',
    async column => {
      const owner = await insertUser()
      const replacementOwner = await insertUser()
      const account = await insertAccount({
        userId: owner.id,
        externalAccountId:
          `${BEHAVIOR_PREFIX}external-${fixtureToken('old')}`,
        externalUserId:
          `${BEHAVIOR_PREFIX}external-user-${fixtureToken('old')}`,
      })
      const incarnation = String(account.account_identity_incarnation)
      const replacement = {
        user_id: replacementOwner.id,
        provider: 'wealthcharts',
        volumetrica_account_id:
          `${BEHAVIOR_PREFIX}vol-${fixtureToken('new')}`,
        external_account_id:
          `${BEHAVIOR_PREFIX}external-${fixtureToken('new')}`,
        external_user_id:
          `${BEHAVIOR_PREFIX}external-user-${fixtureToken('new')}`,
      }[column]

      const changed = await query(
        `UPDATE public.accounts
            SET ${column} = $2
          WHERE id = $1
        RETURNING *,
                  account_identity_incarnation::text
                    AS incarnation_text,
                  account_link_generation::text
                    AS generation_text`,
        [account.id, replacement],
      )
      expect(changed.rows).toHaveLength(1)
      expect(changed.rows[0]?.[column]).toBe(replacement)
      expect(changed.rows[0]?.incarnation_text).toBe(incarnation)
      expect(changed.rows[0]?.generation_text).toBe('1')
    },
  )

  it('advances only once when all five account tuple fields change', async () => {
    const owner = await insertUser()
    const replacementOwner = await insertUser()
    const account = await insertAccount({ userId: owner.id })
    const changed = await query(
      `UPDATE public.accounts
          SET user_id = $2,
              provider = 'wealthcharts',
              volumetrica_account_id = $3,
              external_account_id = $4,
              external_user_id = $5
        WHERE id = $1
      RETURNING account_link_generation::text AS generation`,
      [
        account.id,
        replacementOwner.id,
        `${BEHAVIOR_PREFIX}multi-vol-${fixtureToken('v')}`,
        `${BEHAVIOR_PREFIX}multi-external-${fixtureToken('e')}`,
        `${BEHAVIOR_PREFIX}multi-user-${fixtureToken('u')}`,
      ],
    )
    expect(changed.rows).toEqual([{ generation: '1' }])
  })

  it('treats raw case and whitespace changes as identity changes', async () => {
    const user = await insertUser({
      volumetricaUserId: 'RawOwnerCase',
    })
    const account = await insertAccount({
      userId: user.id,
      volumetricaAccountId: 'RawAccountCase',
    })

    const accountCase = await query(
      `UPDATE public.accounts
          SET volumetrica_account_id = 'rawaccountcase'
        WHERE id = $1
      RETURNING volumetrica_account_id,
                account_link_generation::text AS generation`,
      [account.id],
    )
    expect(accountCase.rows[0]).toMatchObject({
      volumetrica_account_id: 'rawaccountcase',
      generation: '1',
    })
    const accountSpace = await query(
      `UPDATE public.accounts
          SET volumetrica_account_id = ' rawaccountcase '
        WHERE id = $1
      RETURNING volumetrica_account_id,
                account_link_generation::text AS generation`,
      [account.id],
    )
    expect(accountSpace.rows[0]).toMatchObject({
      volumetrica_account_id: ' rawaccountcase ',
      generation: '2',
    })

    const ownerCase = await query(
      `UPDATE public.users
          SET volumetrica_user_id = 'rawownercase'
        WHERE id = $1
      RETURNING volumetrica_user_id,
                volumetrica_identity_generation::text AS generation`,
      [user.id],
    )
    expect(ownerCase.rows[0]).toMatchObject({
      volumetrica_user_id: 'rawownercase',
      generation: '1',
    })
    const ownerSpace = await query(
      `UPDATE public.users
          SET volumetrica_user_id = ' rawownercase '
        WHERE id = $1
      RETURNING volumetrica_user_id,
                volumetrica_identity_generation::text AS generation`,
      [user.id],
    )
    expect(ownerSpace.rows[0]).toMatchObject({
      volumetrica_user_id: ' rawownercase ',
      generation: '2',
    })
  })

  it('does not advance on same-value or unrelated writes', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })

    await query(
      `UPDATE public.accounts
          SET user_id = user_id,
              provider = provider,
              volumetrica_account_id = volumetrica_account_id,
              external_account_id = external_account_id,
              external_user_id = external_user_id,
              status = 'paused',
              updated_at = NOW()
        WHERE id = $1`,
      [account.id],
    )
    await query(
      `UPDATE public.users
          SET volumetrica_user_id = volumetrica_user_id,
              rithmic_user_id = 'PFMUnrelated',
              rithmic_password = 'unrelated-password',
              volumetrica_password = 'unrelated-vol-password',
              name = 'Unrelated',
              updated_at = NOW()
        WHERE id = $1`,
      [user.id],
    )

    expect((await readAccount(account.id)).generation_text).toBe('0')
    expect((await readUser(user.id)).generation_text).toBe('0')
  })

  it('advances owner identity without cascading account identity', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })
    await query(
      `UPDATE public.users
          SET volumetrica_user_id = $2
        WHERE id = $1`,
      [user.id, `${user.volumetrica_user_id}-next`],
    )
    expect((await readUser(user.id)).generation_text).toBe('1')
    expect((await readAccount(account.id)).generation_text).toBe('0')
  })

  it('rolls generated epochs back with transactions and unique failures', async () => {
    const owner = await insertUser()
    const account = await insertAccount({
      userId: owner.id,
      externalAccountId:
        `${BEHAVIOR_PREFIX}rollback-external-${fixtureToken('a')}`,
    })
    const client = await applicationPool!.connect()
    let transactionOpen = false
    try {
      await client.query('BEGIN')
      transactionOpen = true
      const changed = await client.query(
        `UPDATE public.accounts
            SET provider = 'wealthcharts'
          WHERE id = $1
        RETURNING account_link_generation::text AS generation`,
        [account.id],
      )
      expect(changed.rows).toEqual([{ generation: '1' }])
      await client.query('ROLLBACK')
      transactionOpen = false
    } finally {
      if (transactionOpen) {
        await client.query('ROLLBACK').catch(() => {})
      }
      client.release()
    }
    expect(await readAccount(account.id)).toMatchObject({
      provider: 'volumetrica',
      generation_text: '0',
    })

    const blocker = await insertAccount({
      userId: owner.id,
      externalAccountId:
        `${BEHAVIOR_PREFIX}unique-external-${fixtureToken('b')}`,
    })
    await expectPgError(
      query(
        `UPDATE public.accounts
            SET provider = 'wealthcharts',
                external_account_id = $2
          WHERE id = $1`,
        [account.id, blocker.external_account_id],
      ),
      '23505',
      'idx_accounts_external_account_id_uniq',
    )
    expect(await readAccount(account.id)).toMatchObject({
      provider: 'volumetrica',
      generation_text: '0',
    })

    const otherOwner = await insertUser()
    await expectPgError(
      query(
        `UPDATE public.users
            SET volumetrica_user_id = $2,
                email = $3
          WHERE id = $1`,
        [
          owner.id,
          `${owner.volumetrica_user_id}-unique-failure`,
          otherOwner.email,
        ],
      ),
      '23505',
    )
    expect((await readUser(owner.id)).generation_text).toBe('0')
  })

  it('serializes concurrent account changes to generations one and two', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })
    const holder = await applicationPool!.connect()
    const waiter = await applicationPool!.connect()
    let holderOpen = false
    let waiterPromise: Promise<any> | undefined
    try {
      await holder.query('BEGIN')
      holderOpen = true
      const first = await holder.query(
        `/* account_link_generation_serialized_holder */
         UPDATE public.accounts
            SET provider = 'wealthcharts'
          WHERE id = $1
        RETURNING account_link_generation::text AS generation`,
        [account.id],
      )
      expect(first.rows).toEqual([{ generation: '1' }])

      waiterPromise = waiter.query(
        `/* account_link_generation_serialized_waiter */
         UPDATE public.accounts
            SET external_user_id = $2
          WHERE id = $1
        RETURNING account_link_generation::text AS generation`,
        [account.id, `${BEHAVIOR_PREFIX}serialized-user`],
      )
      await waitForBlockedStatement(
        'account_link_generation_serialized_waiter',
      )
      await holder.query('COMMIT')
      holderOpen = false

      const second = await waiterPromise
      expect(second.rows).toEqual([{ generation: '2' }])
    } finally {
      if (holderOpen) {
        await holder.query('ROLLBACK').catch(() => {})
      }
      if (waiterPromise) await waiterPromise.catch(() => {})
      holder.release()
      waiter.release()
    }
    expect(await readAccount(account.id)).toMatchObject({
      provider: 'wealthcharts',
      external_user_id: `${BEHAVIOR_PREFIX}serialized-user`,
      generation_text: '2',
    })
  }, 30_000)

  it('admits exactly one concurrent incarnation-and-generation CAS', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })
    const incarnation = String(account.account_identity_incarnation)
    const candidates = [
      `${BEHAVIOR_PREFIX}cas-a-${fixtureToken('v')}`,
      `${BEHAVIOR_PREFIX}cas-b-${fixtureToken('v')}`,
    ]
    const results = await Promise.all(candidates.map(candidate =>
      query(
        `UPDATE public.accounts
            SET volumetrica_account_id = $4
          WHERE id = $1
            AND account_identity_incarnation = $2::bigint
            AND account_link_generation = $3::bigint
        RETURNING volumetrica_account_id,
                  account_link_generation::text AS generation`,
        [account.id, incarnation, '0', candidate],
      ),
    ))
    expect(results.reduce(
      (count, result) => count + (result.rowCount ?? 0),
      0,
    )).toBe(1)
    const final = await readAccount(account.id)
    expect(candidates).toContain(final.volumetrica_account_id)
    expect(final.generation_text).toBe('1')
  })

  it('closes account and owner delete/reinsert ABA with the ledger', async () => {
    const owner = await insertUser()
    const account = await insertAccount({ userId: owner.id })
    const oldAccountIncarnation =
      String(account.account_identity_incarnation)
    const oldOwnerIncarnation =
      String(owner.volumetrica_identity_incarnation)

    await query(
      `DELETE FROM public.accounts WHERE id = $1`,
      [account.id],
    )
    const replacementAccount = await insertAccount({
      id: account.id,
      userId: owner.id,
      volumetricaAccountId: account.volumetrica_account_id,
      provider: account.provider,
      suppliedIncarnation: oldAccountIncarnation,
      suppliedGeneration: '0',
    })
    const newAccountIncarnation =
      String(replacementAccount.account_identity_incarnation)
    expect(newAccountIncarnation).not.toBe(oldAccountIncarnation)
    expect(BigInt(newAccountIncarnation)).toBeGreaterThan(
      BigInt(oldAccountIncarnation),
    )
    const staleAccountCas = await query(
      `UPDATE public.accounts
          SET volumetrica_account_id = $4
        WHERE id = $1
          AND account_identity_incarnation = $2::bigint
          AND account_link_generation = $3::bigint
      RETURNING id`,
      [
        account.id,
        oldAccountIncarnation,
        '0',
        `${BEHAVIOR_PREFIX}stale-account-target`,
      ],
    )
    expect(staleAccountCas.rowCount).toBe(0)

    const accountAllocations = await query(
      `SELECT incarnation::text
         FROM public.provider_identity_incarnation_allocations
        WHERE identity_kind = 'account'
          AND logical_id = $1
        ORDER BY incarnation`,
      [account.id],
    )
    expect(accountAllocations.rows.map(row => row.incarnation)).toEqual([
      oldAccountIncarnation,
      newAccountIncarnation,
    ])

    const standaloneOwner = await insertUser()
    const standaloneOldIncarnation =
      String(standaloneOwner.volumetrica_identity_incarnation)
    await query(
      `DELETE FROM public.users WHERE id = $1`,
      [standaloneOwner.id],
    )
    const replacementOwner = await insertUser({
      id: standaloneOwner.id,
      email: standaloneOwner.email,
      volumetricaUserId: standaloneOwner.volumetrica_user_id,
      suppliedIncarnation: standaloneOldIncarnation,
      suppliedGeneration: '0',
    })
    const standaloneNewIncarnation =
      String(replacementOwner.volumetrica_identity_incarnation)
    expect(standaloneNewIncarnation).not.toBe(
      standaloneOldIncarnation,
    )
    expect(BigInt(standaloneNewIncarnation)).toBeGreaterThan(
      BigInt(standaloneOldIncarnation),
    )
    const staleOwnerCas = await query(
      `UPDATE public.users
          SET volumetrica_user_id = $4
        WHERE id = $1
          AND volumetrica_identity_incarnation = $2::bigint
          AND volumetrica_identity_generation = $3::bigint
      RETURNING id`,
      [
        standaloneOwner.id,
        standaloneOldIncarnation,
        '0',
        `${BEHAVIOR_PREFIX}stale-owner-target`,
      ],
    )
    expect(staleOwnerCas.rowCount).toBe(0)

    const ownerAllocations = await query(
      `SELECT incarnation::text
         FROM public.provider_identity_incarnation_allocations
        WHERE identity_kind = 'volumetrica_owner'
          AND logical_id = $1
        ORDER BY incarnation`,
      [standaloneOwner.id],
    )
    expect(ownerAllocations.rows.map(row => row.incarnation)).toEqual([
      standaloneOldIncarnation,
      standaloneNewIncarnation,
    ])
    expect(oldOwnerIncarnation).toBeTruthy()
  })

  it('keeps normalized historical duplicates visible and raw', async () => {
    const ownerIds = ['NormOwner', 'normowner', ' normowner ']
    const accountIds = ['NormAccount', 'normaccount', ' normaccount ']
    const users: Array<Record<string, any>> = []
    for (const rawOwnerId of ownerIds) {
      users.push(await insertUser({
        volumetricaUserId: rawOwnerId,
      }))
    }
    for (let index = 0; index < accountIds.length; index += 1) {
      await insertAccount({
        userId: users[index].id,
        volumetricaAccountId: accountIds[index],
      })
    }

    const ownerMatches = await query(
      `SELECT volumetrica_user_id
         FROM public.users
        WHERE (
          pg_catalog.lower(
            pg_catalog.btrim(volumetrica_user_id::text)
            COLLATE pg_catalog."C"
          )
        ) = ('normowner'::text COLLATE pg_catalog."C")
        ORDER BY volumetrica_user_id`,
    )
    const accountMatches = await query(
      `SELECT volumetrica_account_id
         FROM public.accounts
        WHERE (
          pg_catalog.lower(
            pg_catalog.btrim(volumetrica_account_id::text)
            COLLATE pg_catalog."C"
          )
        ) = ('normaccount'::text COLLATE pg_catalog."C")
        ORDER BY volumetrica_account_id`,
    )
    expect(ownerMatches.rows.map(row => row.volumetrica_user_id).sort())
      .toEqual([...ownerIds].sort())
    expect(
      accountMatches.rows.map(row => row.volumetrica_account_id).sort(),
    ).toEqual([...accountIds].sort())

    await expect(db.initDatabase()).resolves.toMatchObject({
      success: true,
    })
    const after = await query(
      `SELECT volumetrica_account_id
         FROM public.accounts
        WHERE id LIKE $1
        ORDER BY volumetrica_account_id`,
      [`${BEHAVIOR_PREFIX}%`],
    )
    expect(after.rows.map(row => row.volumetrica_account_id).sort())
      .toEqual([...accountIds].sort())
  }, 60_000)

  it('uses the normalized account index for the canonical lookup shape', async () => {
    const owner = await insertUser()
    const vendorTarget =
      `${BEHAVIOR_PREFIX}normalized-plan-${fixtureToken('target')}`
    await insertAccount({
      userId: owner.id,
      volumetricaAccountId: ` ${vendorTarget.toUpperCase()} `,
    })

    const client = await applicationPool!.connect()
    let transactionOpen = false
    try {
      await client.query('BEGIN')
      transactionOpen = true
      await client.query('SET LOCAL enable_seqscan = off')
      const explained = await client.query(
        `EXPLAIN (FORMAT JSON, COSTS OFF)
         SELECT id
          FROM public.accounts
          WHERE (
                  LOWER(
                    BTRIM(volumetrica_account_id::text)
                    COLLATE "C"
                  )
                ) = (
                  LOWER(BTRIM($1::text) COLLATE "C")
                )
            AND NULLIF(
                  BTRIM(volumetrica_account_id::text),
                  ''
                ) IS NOT NULL`,
        [vendorTarget],
      )
      const plan = explained.rows[0]?.['QUERY PLAN']
      expect(JSON.stringify(plan)).toContain(
        '"Index Name":"idx_accounts_normalized_volumetrica_account_id"',
      )
      await client.query('ROLLBACK')
      transactionOpen = false
    } finally {
      if (transactionOpen) {
        await client.query('ROLLBACK').catch(() => {})
      }
      client.release()
    }
  })

  it('makes committed allocation history append-only', async () => {
    const user = await insertUser()
    const account = await insertAccount({ userId: user.id })
    const incarnation = String(account.account_identity_incarnation)

    await expectPgError(
      query(
        `UPDATE public.provider_identity_incarnation_allocations
            SET logical_id = logical_id
          WHERE identity_kind = 'account'
            AND incarnation = $1::bigint`,
        [incarnation],
      ),
      '55000',
    )
    await expectPgError(
      query(
        `DELETE FROM public.provider_identity_incarnation_allocations
          WHERE identity_kind = 'account'
            AND incarnation = $1::bigint`,
        [incarnation],
      ),
      '55000',
    )
    await expectPgError(
      query(
        `TRUNCATE TABLE
           public.provider_identity_incarnation_allocations`,
      ),
      '55000',
    )
    const retained = await query(
      `SELECT logical_id
         FROM public.provider_identity_incarnation_allocations
        WHERE identity_kind = 'account'
          AND incarnation = $1::bigint`,
      [incarnation],
    )
    expect(retained.rows).toEqual([{ logical_id: account.id }])
  })

  it.each(INHERITANCE_TAMPER_CASES)(
    'rejects $label',
    async ({ assertionsSql, corruptionSql }) => {
      await expectCatalogTamperRejected(
        corruptionSql,
        assertionsSql,
      )
    },
  )

  it.each(REWRITE_RULE_TAMPER_CASES)(
    'rejects a user rewrite rule on $label',
    async ({ assertionsSql, corruptionSql }) => {
      await expectCatalogTamperRejected(
        corruptionSql,
        assertionsSql,
      )
    },
  )

  it.each(ACL_TAMPER_CASES)(
    'rejects non-owner ACL tamper: $label',
    async ({
      corruptionSql,
      assertionsSql = ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
    }) => {
      await expectCatalogTamperRejected(corruptionSql, assertionsSql)
    },
  )

  it('rejects an unexpected migration-marker column', async () => {
    await expectCatalogTamperRejected(
      `
        ALTER TABLE public.app_schema_migrations
          ADD COLUMN forged_authority pg_catalog.text
      `,
      APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
    )
  })

  it('rejects a migration-marker column hidden behind a same-name domain', async () => {
    await expectCatalogTamperRejected(
      `
        CREATE DOMAIN public.timestamptz
          AS pg_catalog.timestamptz
          CHECK (VALUE < '2100-01-01T00:00:00Z'::pg_catalog.timestamptz);
        ALTER TABLE public.app_schema_migrations
          ALTER COLUMN applied_at
          TYPE public.timestamptz
          USING applied_at::public.timestamptz
      `,
      APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
    )
  })

  it('rejects extra migration-marker constraints and indexes', async () => {
    await expectCatalogTamperRejected(
      `
        ALTER TABLE public.app_schema_migrations
          ADD CONSTRAINT app_schema_migrations_forged_check
          CHECK (
            pg_catalog.octet_length(
              migration_key::pg_catalog.text
            ) > 0
          )
          NOT VALID
      `,
      APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
    )
    await expectCatalogTamperRejected(
      `
        CREATE INDEX app_schema_migrations_forged_index
          ON public.app_schema_migrations
          USING btree (applied_at)
      `,
      APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
    )
  })

  it('matches migration markers byte-exactly under hostile collation', async () => {
    const client = await applicationPool!.connect()
    let transactionOpen = false
    try {
      await client.query('BEGIN')
      transactionOpen = true
      await client.query(`
        CREATE COLLATION public.account_link_test_case_insensitive (
          provider = icu,
          locale = 'und-u-ks-level2',
          deterministic = false
        )
      `)
      await client.query(
        `DELETE FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      )
      await client.query(`
        ALTER TABLE public.app_schema_migrations
          ALTER COLUMN migration_key
          TYPE pg_catalog.varchar(160)
          COLLATE public.account_link_test_case_insensitive
          USING migration_key::pg_catalog.varchar(160)
      `)
      await client.query(
        `INSERT INTO public.app_schema_migrations (migration_key)
         VALUES ($1)`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY.toUpperCase()],
      )

      const ambientMatch = await client.query(
        `SELECT pg_catalog.count(*)::pg_catalog.int4 AS count
           FROM ONLY public.app_schema_migrations
          WHERE migration_key = $1::pg_catalog.text`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      )
      expect(ambientMatch.rows).toEqual([{ count: 1 }])

      const byteExactMatch = await client.query(
        `SELECT pg_catalog.count(*)::pg_catalog.int4 AS count
           FROM ONLY public.app_schema_migrations
          WHERE pg_catalog.convert_to(
                  migration_key::pg_catalog.text,
                  'UTF8'
                )
                OPERATOR(pg_catalog.=)
                pg_catalog.convert_to(
                  $1::pg_catalog.text,
                  'UTF8'
                )`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      )
      expect(byteExactMatch.rows).toEqual([{ count: 0 }])
      await expect(
        client.query(APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL),
      ).rejects.toMatchObject({ code: '55000' })
    } finally {
      if (transactionOpen) {
        await client.query('ROLLBACK').catch(() => {})
      }
      client.release()
    }
    await query(APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL)
  }, 60_000)

  it('rejects column, function, trigger, index, sequence, and ledger tamper', async () => {
    await expectCatalogTamperRejected(`
      ALTER TABLE public.accounts
        ALTER COLUMN account_link_generation DROP NOT NULL
    `)
    await expectCatalogTamperRejected(`
      ALTER FUNCTION public.advance_account_link_generation()
        RESET search_path
    `)
    await expectCatalogTamperRejected(`
      CREATE OR REPLACE FUNCTION
        public.advance_account_link_generation()
      RETURNS pg_catalog.trigger
      LANGUAGE plpgsql
      VOLATILE
      SECURITY INVOKER
      SET search_path = pg_catalog, pg_temp
      AS $tampered$
      BEGIN
        RETURN NEW;
      END
      $tampered$
    `)
    await expectCatalogTamperRejected(`
      CREATE OR REPLACE FUNCTION
        public.enforce_kyc_reset_payout_rail_guard()
      RETURNS pg_catalog.trigger
      LANGUAGE plpgsql
      VOLATILE
      SECURITY INVOKER
      SET search_path = pg_catalog, public, pg_temp
      AS $tampered_kyc_guard$
      BEGIN
        PERFORM pg_catalog.pg_advisory_xact_lock(0);
        IF FALSE THEN
          RAISE EXCEPTION 'ck_kyc_reset_payout_rail_guard';
        END IF;
        NEW.volumetrica_identity_generation :=
          COALESCE(NEW.volumetrica_identity_generation, 0) + 1;
        RETURN NEW;
      END
      $tampered_kyc_guard$
    `)
    await expectCatalogTamperRejected(`
      ALTER TABLE public.accounts
        DISABLE TRIGGER trg_accounts_10_advance_link_generation
    `)
    await expectCatalogTamperRejected(`
      DROP INDEX public.idx_accounts_normalized_volumetrica_account_id;
      CREATE INDEX idx_accounts_normalized_volumetrica_account_id
        ON public.accounts USING btree (id)
    `)
    await expectCatalogTamperRejected(`
      ALTER SEQUENCE public.account_identity_incarnation_seq
        INCREMENT BY 2
    `)
    await expectCatalogTamperRejected(`
      ALTER TABLE public.provider_identity_incarnation_allocations
        ADD COLUMN forged pg_catalog.text
    `)
  }, 60_000)

  it('does not trust a marker after committed trigger tamper', async () => {
    try {
      await query(
        `ALTER TABLE public.users
           DISABLE TRIGGER
             trg_users_10_advance_volumetrica_identity_generation`,
      )
      const result = await db.initDatabase()
      expect(result.success).toBe(false)
      expect(result.error).toMatch(
        /account_link_identity_preflight_catalog/,
      )
      const marker = await query(
        `SELECT COUNT(*)::integer AS count
           FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      )
      expect(marker.rows[0]?.count).toBe(1)
    } finally {
      await query(
        `ALTER TABLE public.users
           ENABLE ALWAYS TRIGGER
             trg_users_10_advance_volumetrica_identity_generation`,
      )
    }
    await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
  }, 60_000)

  it('detects a sequence rewind and lets the ledger refuse reuse', async () => {
    const user = await insertUser()
    await insertAccount({ userId: user.id })

    const original = await query(
      `SELECT last_value::text, is_called
         FROM public.account_identity_incarnation_seq`,
    )
    const highWaterResult = await query(
      `SELECT MAX(incarnation)::text AS high_water
         FROM public.provider_identity_incarnation_allocations
        WHERE identity_kind = 'account'`,
    )
    const originalLast = BigInt(original.rows[0]?.last_value)
    const highWater = BigInt(highWaterResult.rows[0]?.high_water)
    let currentLast = highWater
    try {
      await query(
        `SELECT pg_catalog.setval(
                  'public.account_identity_incarnation_seq'
                    ::pg_catalog.regclass,
                  $1::bigint,
                  FALSE
                )`,
        [highWater.toString()],
      )
      await expect(
        query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL),
      ).rejects.toMatchObject({ code: '55000' })

      await expectPgError(
        insertAccount({
          userId: user.id,
          id: `${BEHAVIOR_PREFIX}rewind-account`,
          volumetricaAccountId:
            `${BEHAVIOR_PREFIX}rewind-vol`,
        }),
        '23505',
        'provider_identity_incarnation_allocations_pkey',
      )
      const current = await query(
        `SELECT last_value::text
           FROM public.account_identity_incarnation_seq`,
      )
      currentLast = BigInt(current.rows[0]?.last_value)
    } finally {
      const safeLast = [originalLast, highWater, currentLast].reduce(
        (highest, candidate) =>
          candidate > highest ? candidate : highest,
      )
      await query(
        `SELECT pg_catalog.setval(
                  'public.account_identity_incarnation_seq'
                    ::pg_catalog.regclass,
                  $1::bigint,
                  TRUE
                )`,
        [safeLast.toString()],
      )
    }
    await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
    const absent = await query(
      `SELECT 1
         FROM public.accounts
        WHERE id = $1`,
      [`${BEHAVIOR_PREFIX}rewind-account`],
    )
    expect(absent.rows).toHaveLength(0)
  })
})
