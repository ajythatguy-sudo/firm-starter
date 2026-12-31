import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { sql as vercelSql } from '@vercel/postgres'
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES,
  ACCOUNT_LINK_IDENTITY_SCHEMA_SQL,
} from '@/lib/account-link-generation-schema'
import {
  ACCOUNT_LINK_IDENTITY_INSTALL_CEILING,
} from '@/lib/account-link-generation-install-policy'

const DEDICATED_URL_VAR = 'ACCOUNT_LINK_DORMANT_TEST_PG_URL'
const SHARED_URL_VAR = 'ACCOUNT_LINK_GENERATION_TEST_PG_URL'
const CI_BOOTSTRAP_URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const configuredUrl =
  process.env[DEDICATED_URL_VAR]
  ?? process.env[SHARED_URL_VAR]
  ?? process.env[CI_BOOTSTRAP_URL_VAR]
const configuredUrlVar = process.env[DEDICATED_URL_VAR]
  ? DEDICATED_URL_VAR
  : process.env[SHARED_URL_VAR]
    ? SHARED_URL_VAR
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
    + 'database whose name ends in _ci. This suite refuses every other '
    + 'target.',
  )
}

const isolatedDatabaseName =
  `account_link_dormant_${process.pid}_`
  + `${randomBytes(4).toString('hex')}_ci`
const dormantAclRoleName =
  `account_link_dormant_acl_${process.pid}_`
  + randomBytes(4).toString('hex')

if (!/^[a-z0-9_]+_ci$/.test(isolatedDatabaseName)) {
  throw new Error('generated PostgreSQL test database name is unsafe')
}
if (!/^[a-z0-9_]+$/.test(dormantAclRoleName)) {
  throw new Error('generated PostgreSQL test role name is unsafe')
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

const plausibleActivationFlags = {
  ACCOUNT_LINK_IDENTITY_INSTALL_CEILING: 'maintenance_approved',
  ACCOUNT_LINK_IDENTITY_INSTALL_APPROVED: 'true',
  ACCOUNT_LINK_IDENTITY_INSTALL_ENABLED: 'true',
  ACCOUNT_LINK_IDENTITY_MAINTENANCE_APPROVED: 'true',
  ENABLE_ACCOUNT_LINK_IDENTITY_FOUNDATION: 'true',
} as const

const originalActivationFlags = Object.fromEntries(
  Object.keys(plausibleActivationFlags).map(name => [
    name,
    process.env[name],
  ]),
)

const bootstrapPool = enabled
  ? new Pool({
      connectionString: configuredUrl,
      max: 2,
      application_name: 'account_link_dormant_bootstrap',
    })
  : null

const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 12,
      application_name: 'account_link_dormant_integration',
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
  process.env.POSTGRES_URL = isolatedUrl!
  process.env.POSTGRES_URL_NON_POOLING = isolatedUrl!
}

let db: typeof import('@/lib/db')

interface IdentityInventory {
  markerCount: number
  columns: Array<Record<string, unknown>>
  allocationTable: string | null
  accountSequence: string | null
  ownerSequence: string | null
  functions: string[]
  triggers: string[]
  indexes: string[]
}

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) {
    throw new Error('PostgreSQL integration test is disabled')
  }
  return applicationPool.query(text, values)
}

async function createIsolatedDatabase(): Promise<void> {
  if (!bootstrapPool) return
  const existing = await bootstrapPool.query(
    'SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1',
    [isolatedDatabaseName],
  )
  if (existing.rowCount !== 0) {
    throw new Error(
      `refusing to reuse unexpected test database ${isolatedDatabaseName}`,
    )
  }
  await bootstrapPool.query(`CREATE DATABASE "${isolatedDatabaseName}"`)
}

async function waitForIsolatedDatabaseConnectionsToClose(): Promise<void> {
  if (!bootstrapPool) return
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const sessions = await bootstrapPool.query(
      `SELECT COUNT(*)::integer AS count
         FROM pg_catalog.pg_stat_activity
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
    `SELECT pg_catalog.pg_terminate_backend(pid)
       FROM pg_catalog.pg_stat_activity
      WHERE datname = $1
        AND pid <> pg_catalog.pg_backend_pid()`,
    [isolatedDatabaseName],
  )
  await bootstrapPool.query(
    `DROP DATABASE IF EXISTS "${isolatedDatabaseName}"`,
  )
}

async function dropGeneratedRole(): Promise<void> {
  const installed = await query(
    `SELECT 1
       FROM pg_catalog.pg_roles
      WHERE rolname = $1`,
    [dormantAclRoleName],
  )
  if (installed.rowCount === 0) return
  await query(`DROP OWNED BY "${dormantAclRoleName}"`)
  await query(`DROP ROLE "${dormantAclRoleName}"`)
}

function restoreActivationFlags(): void {
  for (const name of Object.keys(plausibleActivationFlags)) {
    const original = originalActivationFlags[name]
    if (original === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = original
    }
  }
}

async function captureIdentityInventory(): Promise<IdentityInventory> {
  const marker = await query(
    `SELECT COUNT(*)::integer AS count
       FROM ONLY public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  const columns = await query(
    `SELECT relation.relname AS relation_name,
            attribute.attname AS column_name
       FROM pg_catalog.pg_attribute AS attribute
       JOIN pg_catalog.pg_class AS relation
         ON relation.oid = attribute.attrelid
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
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
       )::text AS owner_sequence`,
  )
  const functions = await query(
    `SELECT procedure.proname AS object_name
       FROM pg_catalog.pg_proc AS procedure
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = 'public'
        AND procedure.proname = ANY($1::text[])
      ORDER BY procedure.proname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions]],
  )
  const triggers = await query(
    `SELECT trigger_row.tgname AS object_name
       FROM pg_catalog.pg_trigger AS trigger_row
      WHERE trigger_row.tgname = ANY($1::text[])
        AND trigger_row.tgisinternal IS FALSE
      ORDER BY trigger_row.tgname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers]],
  )
  const indexes = await query(
    `SELECT relation.relname AS object_name
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_namespace AS namespace
         ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = ANY($1::text[])
        AND relation.relkind = 'i'
      ORDER BY relation.relname`,
    [[...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes]],
  )

  return {
    markerCount: Number(marker.rows[0]?.count ?? -1),
    columns: columns.rows,
    allocationTable:
      (relations.rows[0]?.allocation_table as string | null) ?? null,
    accountSequence:
      (relations.rows[0]?.account_sequence as string | null) ?? null,
    ownerSequence:
      (relations.rows[0]?.owner_sequence as string | null) ?? null,
    functions: functions.rows.map(row => String(row.object_name)),
    triggers: triggers.rows.map(row => String(row.object_name)),
    indexes: indexes.rows.map(row => String(row.object_name)),
  }
}

function expectFoundationAbsent(inventory: IdentityInventory): void {
  expect(inventory).toEqual({
    markerCount: 0,
    columns: [],
    allocationTable: null,
    accountSequence: null,
    ownerSequence: null,
    functions: [],
    triggers: [],
    indexes: [],
  })
}

async function captureReservedSequence() {
  const result = await query(
    `SELECT relation.oid::text AS object_oid,
            sequence.seqstart::text,
            sequence.seqincrement::text,
            sequence.seqmax::text,
            sequence.seqmin::text,
            sequence.seqcache::text,
            sequence.seqcycle,
            state.last_value::text,
            state.is_called
       FROM pg_catalog.pg_class AS relation
       JOIN pg_catalog.pg_sequence AS sequence
         ON sequence.seqrelid = relation.oid
       CROSS JOIN public.account_identity_incarnation_seq AS state
      WHERE relation.oid =
            'public.account_identity_incarnation_seq'
              ::pg_catalog.regclass`,
  )
  return result.rows[0]
}

async function installCanonicalFoundation(): Promise<void> {
  const client = await applicationPool!.connect()
  let transactionOpen = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    await client.query(ACCOUNT_LINK_IDENTITY_SCHEMA_SQL)
    await client.query(
      `INSERT INTO public.app_schema_migrations (migration_key)
       VALUES ($1)`,
      [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
    )
    await client.query('COMMIT')
    transactionOpen = false
  } finally {
    if (transactionOpen) {
      await client.query('ROLLBACK').catch(() => {})
    }
    client.release()
  }
}

async function captureCanonicalFoundationState() {
  await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
  const marker = await query(
    `SELECT migration_key, applied_at::text
       FROM ONLY public.app_schema_migrations
      WHERE migration_key = $1`,
    [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
  )
  const objects = await query(
    `SELECT object_kind, object_name, object_oid
       FROM (
         SELECT 'table'::text AS object_kind,
                relation.relname::text AS object_name,
                relation.oid::text AS object_oid
           FROM pg_catalog.pg_class AS relation
          WHERE relation.oid =
                'public.provider_identity_incarnation_allocations'
                  ::pg_catalog.regclass
         UNION ALL
         SELECT 'sequence',
                relation.relname,
                relation.oid::text
           FROM pg_catalog.pg_class AS relation
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND relation.relname = ANY($1::text[])
         UNION ALL
         SELECT 'function',
                procedure.proname,
                procedure.oid::text
           FROM pg_catalog.pg_proc AS procedure
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = procedure.pronamespace
          WHERE namespace.nspname = 'public'
            AND procedure.proname = ANY($2::text[])
         UNION ALL
         SELECT 'trigger',
                trigger_row.tgname,
                trigger_row.oid::text
           FROM pg_catalog.pg_trigger AS trigger_row
          WHERE trigger_row.tgname = ANY($3::text[])
            AND trigger_row.tgisinternal IS FALSE
         UNION ALL
         SELECT 'index',
                relation.relname,
                relation.oid::text
           FROM pg_catalog.pg_class AS relation
           JOIN pg_catalog.pg_namespace AS namespace
             ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND relation.relname = ANY($4::text[])
       ) AS installed
      ORDER BY object_kind, object_name`,
    [
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers],
      [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes],
    ],
  )
  const sequences = await query(
    `SELECT 'account'::text AS identity_kind,
            last_value::text,
            is_called
       FROM public.account_identity_incarnation_seq
     UNION ALL
     SELECT 'volumetrica_owner',
            last_value::text,
            is_called
       FROM public.volumetrica_identity_incarnation_seq
      ORDER BY identity_kind`,
  )
  const epochs = await query(
    `SELECT 'account'::text AS identity_kind,
            id,
            account_identity_incarnation::text AS incarnation,
            account_link_generation::text AS generation
       FROM ONLY public.accounts
     UNION ALL
     SELECT 'volumetrica_owner',
            id,
            volumetrica_identity_incarnation::text,
            volumetrica_identity_generation::text
       FROM ONLY public.users
      ORDER BY identity_kind, id`,
  )
  const allocations = await query(
    `SELECT identity_kind,
            logical_id,
            incarnation::text,
            allocated_at::text
       FROM ONLY public.provider_identity_incarnation_allocations
      ORDER BY identity_kind, incarnation`,
  )
  return {
    marker: marker.rows,
    objects: objects.rows,
    sequences: sequences.rows,
    epochs: epochs.rows,
    allocations: allocations.rows,
  }
}

async function installLegacyWriterSentinel(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS
      public.account_link_legacy_writer_sentinel (
        observed_at pg_catalog.timestamptz NOT NULL
          DEFAULT pg_catalog.clock_timestamp(),
        command_tag pg_catalog.text NOT NULL
      );

    CREATE OR REPLACE FUNCTION
      public.capture_account_link_legacy_writer()
    RETURNS pg_catalog.event_trigger
    LANGUAGE plpgsql
    VOLATILE
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $capture_legacy_writer$
    BEGIN
      INSERT INTO public.account_link_legacy_writer_sentinel (
        command_tag
      )
      VALUES (TG_TAG);
    END
    $capture_legacy_writer$;

    DROP EVENT TRIGGER IF EXISTS
      account_link_legacy_writer_sentinel;
    CREATE EVENT TRIGGER account_link_legacy_writer_sentinel
      ON ddl_command_start
      WHEN TAG IN ('CREATE TABLE')
      EXECUTE FUNCTION
        public.capture_account_link_legacy_writer();
  `)
  await query(
    `DELETE FROM public.account_link_legacy_writer_sentinel`,
  )
}

async function captureSentinelRows() {
  const result = await query(
    `SELECT command_tag
       FROM public.account_link_legacy_writer_sentinel
      ORDER BY observed_at`,
  )
  return result.rows
}

const describePg = enabled ? describe.sequential : describe.skip

describePg('checked-in-disabled account-link foundation on real PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    for (
      const [name, value]
      of Object.entries(plausibleActivationFlags)
    ) {
      process.env[name] = value
    }
    db = await import('@/lib/db')
  }, 60_000)

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    restoreActivationFlags()
    if (applicationPool) {
      await dropGeneratedRole().catch(() => {})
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

  it('imports the actual checked-in disabled install policy', () => {
    expect(ACCOUNT_LINK_IDENTITY_INSTALL_CEILING).toBe('disabled')
  })

  it('keeps markerless fresh initialization free of identity DDL', async () => {
    await expect(db.initDatabase()).resolves.toMatchObject({
      success: true,
    })
    expectFoundationAbsent(await captureIdentityInventory())
  }, 120_000)

  it('rejects marker-table ACL drift before the first legacy writer', async () => {
    await installLegacyWriterSentinel()
    await dropGeneratedRole()
    await query(`
      CREATE ROLE "${dormantAclRoleName}"
        NOLOGIN
        NOSUPERUSER
        NOCREATEDB
        NOCREATEROLE
        NOINHERIT
        NOREPLICATION
        NOBYPASSRLS;
      GRANT SELECT
        ON TABLE public.app_schema_migrations
        TO "${dormantAclRoleName}";
      GRANT SELECT (migration_key)
        ON TABLE public.app_schema_migrations
        TO "${dormantAclRoleName}";
      GRANT SELECT
        ON TABLE public.app_schema_migrations
        TO PUBLIC;
    `)
    try {
      const drift = await query(
        `SELECT
           (
             SELECT COUNT(*)::integer
               FROM pg_catalog.pg_class AS relation
               CROSS JOIN LATERAL pg_catalog.aclexplode(
                 relation.relacl
               ) AS privilege
              WHERE relation.oid =
                    'public.app_schema_migrations'
                      ::pg_catalog.regclass
                AND privilege.grantee <> relation.relowner
           ) AS table_acl_count,
           (
             SELECT COUNT(*)::integer
               FROM pg_catalog.pg_attribute AS attribute
               CROSS JOIN LATERAL pg_catalog.aclexplode(
                 attribute.attacl
               ) AS privilege
              WHERE attribute.attrelid =
                    'public.app_schema_migrations'
                      ::pg_catalog.regclass
                AND attribute.attname = 'migration_key'
                AND privilege.grantee <> (
                  SELECT relation.relowner
                    FROM pg_catalog.pg_class AS relation
                   WHERE relation.oid = attribute.attrelid
                )
           ) AS column_acl_count`,
      )
      expect(Number(drift.rows[0]?.table_acl_count)).toBeGreaterThan(0)
      expect(Number(drift.rows[0]?.column_acl_count)).toBeGreaterThan(0)

      const before = await captureIdentityInventory()
      await query(
        `DELETE FROM public.account_link_legacy_writer_sentinel`,
      )
      const result = await db.initDatabase()
      expect(result.success).toBe(false)
      expect(result.error).toMatch(
        /account_link_identity_preflight_catalog/,
      )
      expect(await captureSentinelRows()).toEqual([])
      expect(await captureIdentityInventory()).toEqual(before)
      expectFoundationAbsent(before)
    } finally {
      await query(`
        REVOKE ALL PRIVILEGES (migration_key)
          ON TABLE public.app_schema_migrations
          FROM "${dormantAclRoleName}";
        REVOKE ALL PRIVILEGES
          ON TABLE public.app_schema_migrations
          FROM "${dormantAclRoleName}";
        REVOKE ALL PRIVILEGES
          ON TABLE public.app_schema_migrations
          FROM PUBLIC;
      `).catch(() => {})
      await dropGeneratedRole().catch(() => {})
    }
  }, 120_000)

  it('keeps legacy create APIs working with undefined mapped epochs', async () => {
    const passwordUser = await db.createUser({
      email: 'dormant-password@example.test',
      passwordHash: 'test-password-hash',
      name: 'Dormant',
      surname: 'Password',
      volumetricaUserId: 'DormantOwnerPassword',
    })
    const passwordlessUser = await db.createPasswordlessUser({
      email: 'dormant-passwordless@example.test',
      name: 'Dormant',
      surname: 'Passwordless',
      volumetricaUserId: 'DormantOwnerPasswordless',
    })
    const account = await db.createAccount({
      userId: passwordUser.id,
      volumetricaAccountId: 'DormantVendorAccount',
      accountType: 'evaluation',
      accountSize: 50000,
      status: 'active',
      cartIndex: 2,
      cartTotalCount: 4,
    })

    expect(passwordUser.volumetricaIdentityIncarnation).toBeUndefined()
    expect(passwordUser.volumetricaIdentityGeneration).toBeUndefined()
    expect(passwordlessUser.volumetricaIdentityIncarnation).toBeUndefined()
    expect(passwordlessUser.volumetricaIdentityGeneration).toBeUndefined()
    expect(account.accountIdentityIncarnation).toBeUndefined()
    expect(account.accountLinkGeneration).toBeUndefined()
    expect(account.cartIndex).toBe(2)
    expect(account.cartTotalCount).toBe(4)
    expectFoundationAbsent(await captureIdentityInventory())
  })

  it('cannot be activated by plausible runtime environment flags', async () => {
    const before = await captureIdentityInventory()
    try {
      for (
        const [name, value]
        of Object.entries(plausibleActivationFlags)
      ) {
        process.env[name] = value
      }
      expect(ACCOUNT_LINK_IDENTITY_INSTALL_CEILING).toBe('disabled')
      await expect(db.initDatabase()).resolves.toMatchObject({
        success: true,
      })
      expect(await captureIdentityInventory()).toEqual(before)
      expectFoundationAbsent(before)
    } finally {
      restoreActivationFlags()
    }
  }, 120_000)

  it('leaves a reserved partial planned object untouched', async () => {
    expectFoundationAbsent(await captureIdentityInventory())
    await query(`
      CREATE SEQUENCE public.account_identity_incarnation_seq
        AS pg_catalog.int8
        INCREMENT BY 17
        MINVALUE 5
        MAXVALUE 900000
        START WITH 424242
        CACHE 11
        CYCLE
        OWNED BY NONE
    `)
    try {
      const sequenceBefore = await captureReservedSequence()
      const inventoryBefore = await captureIdentityInventory()
      await expect(db.initDatabase()).resolves.toMatchObject({
        success: true,
      })
      expect(await captureReservedSequence()).toEqual(sequenceBefore)
      expect(await captureIdentityInventory()).toEqual(inventoryBefore)
      expect(inventoryBefore).toMatchObject({
        markerCount: 0,
        columns: [],
        allocationTable: null,
        accountSequence: 'account_identity_incarnation_seq',
        ownerSequence: null,
        functions: [],
        triggers: [],
        indexes: [],
      })
    } finally {
      await query(
        `DROP SEQUENCE public.account_identity_incarnation_seq`,
      ).catch(() => {})
    }
    expectFoundationAbsent(await captureIdentityInventory())
  }, 120_000)

  it('recertifies a canonical premasked foundation without drift', async () => {
    await installCanonicalFoundation()
    const before = await captureCanonicalFoundationState()
    await expect(db.initDatabase()).resolves.toMatchObject({
      success: true,
    })
    expect(await captureCanonicalFoundationState()).toEqual(before)
    expect(ACCOUNT_LINK_IDENTITY_INSTALL_CEILING).toBe('disabled')
  }, 120_000)

  it('rejects committed trigger tamper before the first legacy writer', async () => {
    await installLegacyWriterSentinel()
    await query(
      `ALTER TABLE public.accounts
         DISABLE TRIGGER trg_accounts_10_advance_link_generation`,
    )
    await query(
      `DELETE FROM public.account_link_legacy_writer_sentinel`,
    )
    try {
      const result = await db.initDatabase()
      expect(result.success).toBe(false)
      expect(result.error).toMatch(
        /account_link_identity_preflight_catalog/,
      )
      expect(await captureSentinelRows()).toEqual([])
    } finally {
      await query(
        `ALTER TABLE public.accounts
           ENABLE ALWAYS TRIGGER
             trg_accounts_10_advance_link_generation`,
      )
    }
    await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
  }, 120_000)

  it('rejects committed function tamper before the first legacy writer', async () => {
    await installLegacyWriterSentinel()
    const original = await query(
      `SELECT pg_catalog.pg_get_functiondef(
                'public.advance_account_link_generation()'
                  ::pg_catalog.regprocedure
              ) AS definition`,
    )
    const originalDefinition = String(
      original.rows[0]?.definition ?? '',
    )
    expect(originalDefinition).not.toBe('')

    await query(`
      CREATE OR REPLACE FUNCTION
        public.advance_account_link_generation()
      RETURNS pg_catalog.trigger
      LANGUAGE plpgsql
      VOLATILE
      SECURITY INVOKER
      SET search_path = pg_catalog, pg_temp
      AS $tampered_account_generation$
      BEGIN
        RETURN NEW;
      END
      $tampered_account_generation$
    `)
    await query(
      `DELETE FROM public.account_link_legacy_writer_sentinel`,
    )
    try {
      const result = await db.initDatabase()
      expect(result.success).toBe(false)
      expect(result.error).toMatch(
        /account_link_identity_preflight_catalog/,
      )
      expect(await captureSentinelRows()).toEqual([])
    } finally {
      await query(originalDefinition)
    }
    await query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)
  }, 120_000)
})
