import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Pool } from 'pg'
import { sql as vercelSql } from '@vercel/postgres'
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest'

import {
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_SCHEMA_SQL,
  APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
} from '@/lib/account-link-generation-schema'
import {
  ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS,
  captureAccountLinkIdentityRehearsalSnapshot,
  compareAccountLinkIdentityRehearsalSnapshots,
  type AccountLinkIdentityRehearsalSnapshot,
  type AccountLinkIdentityRehearsalSource,
} from '../../scripts/tradesea/account-link-identity-rehearsal-snapshot'

const DEDICATED_URL_VAR =
  'ACCOUNT_LINK_IDENTITY_REHEARSAL_TEST_PG_URL'
const CI_URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const configuredUrl =
  process.env[DEDICATED_URL_VAR]
  ?? process.env[CI_URL_VAR]
const configuredUrlVar = process.env[DEDICATED_URL_VAR]
  ? DEDICATED_URL_VAR
  : CI_URL_VAR

function resolveDisposableLocalBootstrap(
  value: string | undefined,
): string | null {
  if (!value) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${configuredUrlVar} must be a valid PostgreSQL URL`)
  }
  const database = decodeURIComponent(
    parsed.pathname.replace(/^\/+/, ''),
  )
  const port = Number.parseInt(parsed.port, 10)
  if (
    (
      parsed.protocol !== 'postgres:'
      && parsed.protocol !== 'postgresql:'
    )
    || parsed.hostname !== '127.0.0.1'
    || parsed.search.length > 0
    || parsed.hash.length > 0
    || !/^[0-9]{1,5}$/.test(parsed.port)
    || port < 1
    || port > 65_535
    || !parsed.username
    || !/^[a-zA-Z0-9_]+_ci$/.test(database)
  ) {
    throw new Error(
      `${configuredUrlVar} must use a literal 127.0.0.1 host, explicit `
      + 'port, no URL parameters/fragment, and a database ending in _ci',
    )
  }
  return parsed.toString()
}

const bootstrapUrl = resolveDisposableLocalBootstrap(configuredUrl)
const enabled = bootstrapUrl != null

const suffix = `${process.pid}_${randomBytes(4).toString('hex')}`
const rehearsalDatabase =
  `alg_observer_${suffix}_identity_rehearsal`
const ownerRole = `alg_observer_owner_${suffix}`
const ownerPassword = randomBytes(24).toString('hex')
const observerRole = `alg_observer_reader_${suffix}`
const observerPassword = randomBytes(24).toString('hex')

if (!/^[a-z0-9_]+$/.test(rehearsalDatabase)) {
  throw new Error('generated rehearsal database name is unsafe')
}
if (!/^[a-z0-9_]+$/.test(ownerRole)) {
  throw new Error('generated rehearsal role name is unsafe')
}
if (!/^[a-z0-9_]+$/.test(observerRole)) {
  throw new Error('generated observer role name is unsafe')
}

const roleUrl = (
  role: string,
  password: string,
): string | null => enabled
  ? (() => {
      const parsed = new URL(bootstrapUrl!)
      parsed.username = role
      parsed.password = password
      parsed.pathname = `/${rehearsalDatabase}`
      return parsed.toString()
    })()
  : null

const ownerUrl = roleUrl(ownerRole, ownerPassword)
const observerUrl = roleUrl(observerRole, observerPassword)

const bootstrapPool = enabled
  ? new Pool({
      connectionString: bootstrapUrl,
      max: 1,
      application_name: 'alg_rehearsal_test_bootstrap',
    })
  : null

const source: AccountLinkIdentityRehearsalSource = {
  commitSha: 'a'.repeat(40),
  treeSha: 'b'.repeat(40),
  clean: true,
  comingSoonVerified: true,
  publicCeiling: 'coming_soon',
  permitPosture: 'coming_soon',
  permitCount: 0,
  installCeiling: 'disabled',
  sourceDigestsSha256: Object.fromEntries(
    ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS.map(
      pathname => [pathname, 'c'.repeat(64)],
    ),
  ),
}

let identify: AccountLinkIdentityRehearsalSnapshot
let preflight: AccountLinkIdentityRehearsalSnapshot
let postflight: AccountLinkIdentityRehearsalSnapshot
let concurrentSessionError = ''
let readOnlyMutationCode = ''
let privilegeMutationCode = ''
let tamperedPostflightError = ''
let wrongKindCollisionError = ''
let constraintCollisionError = ''
let primaryIndexCollisionError = ''
let cliIdentify: AccountLinkIdentityRehearsalSnapshot
let cliPreflight: AccountLinkIdentityRehearsalSnapshot
let cliPostflight: AccountLinkIdentityRehearsalSnapshot
let cliComparison: Record<string, unknown>
const cliEvidenceDirectory = enabled
  ? mkdtempSync(
      path.join(tmpdir(), 'account-link-identity-rehearsal-cli-'),
    )
  : null
const cliPreflightPath = cliEvidenceDirectory
  ? path.join(cliEvidenceDirectory, 'preflight.json')
  : null
const cliPostflightPath = cliEvidenceDirectory
  ? path.join(cliEvidenceDirectory, 'postflight.json')
  : null

function runObserverCli(
  args: string[],
): Record<string, unknown> {
  if (!observerUrl) {
    throw new Error('rehearsal PostgreSQL test is disabled')
  }
  const executable = path.resolve('node_modules/.bin/tsx')
  const stdout = execFileSync(
    executable,
    [
      'scripts/tradesea/account-link-identity-rehearsal-observer.ts',
      ...args,
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ACCOUNT_LINK_IDENTITY_REHEARSAL_PG_URL: observerUrl,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  return JSON.parse(stdout) as Record<string, unknown>
}

async function withOwnerPool<T>(
  fn: (pool: Pool) => Promise<T>,
): Promise<T> {
  if (!ownerUrl) {
    throw new Error('rehearsal PostgreSQL test is disabled')
  }
  const pool = new Pool({
    connectionString: ownerUrl,
    max: 2,
    application_name: 'alg_rehearsal_test_owner',
  })
  try {
    return await fn(pool)
  } finally {
    await pool.end()
  }
}

async function withObserverPool<T>(
  fn: (pool: Pool) => Promise<T>,
): Promise<T> {
  if (!observerUrl) {
    throw new Error('rehearsal PostgreSQL test is disabled')
  }
  const pool = new Pool({
    connectionString: observerUrl,
    max: 2,
    application_name: 'alg_rehearsal_test_observer',
  })
  try {
    return await fn(pool)
  } finally {
    await pool.end()
  }
}

async function capture(
  phase: 'identify' | 'preflight' | 'postflight',
  expectedTargetFingerprint?: string,
  preflightWalLsn?: string,
  preflightArtifactSha256?: string,
): Promise<AccountLinkIdentityRehearsalSnapshot> {
  return withObserverPool(async pool => {
    const client = await pool.connect()
    try {
      return await captureAccountLinkIdentityRehearsalSnapshot(
        client,
        {
          phase,
          rehearsalId: 'alg-rehearsal-integration-0001',
          expectedDatabase: rehearsalDatabase,
          expectedTargetFingerprint,
          preflightWalLsn,
          preflightArtifactSha256,
          source,
        },
      )
    } finally {
      client.release(true)
    }
  })
}

async function createRehearsalDatabase(): Promise<void> {
  if (!bootstrapPool) return
  const existing = await bootstrapPool.query(
    `SELECT 1
       FROM pg_catalog.pg_database
      WHERE datname = $1`,
    [rehearsalDatabase],
  )
  if (existing.rowCount !== 0) {
    throw new Error('refusing to reuse rehearsal database')
  }
  await bootstrapPool.query(
    `CREATE ROLE "${ownerRole}"
       LOGIN
       NOSUPERUSER
       NOCREATEDB
       NOCREATEROLE
       NOREPLICATION
       NOBYPASSRLS
       PASSWORD '${ownerPassword}'`,
  )
  await bootstrapPool.query(
    `CREATE ROLE "${observerRole}"
       LOGIN
       NOSUPERUSER
       NOCREATEDB
       NOCREATEROLE
       NOREPLICATION
       NOBYPASSRLS
       PASSWORD '${observerPassword}'`,
  )
  await bootstrapPool.query(
    `GRANT pg_monitor, pg_read_all_data TO "${observerRole}"`,
  )
  await bootstrapPool.query(
    `CREATE DATABASE "${rehearsalDatabase}"
       WITH OWNER "${ownerRole}"
            TEMPLATE template0
            ENCODING 'UTF8'
            LC_COLLATE 'C'
            LC_CTYPE 'C'`,
  )
  await bootstrapPool.query(
    `REVOKE TEMPORARY
       ON DATABASE "${rehearsalDatabase}"
       FROM PUBLIC`,
  )
}

async function createPriorMainFixture(): Promise<void> {
  await withOwnerPool(async pool => {
    await pool.query(`
      REVOKE CREATE ON SCHEMA public FROM PUBLIC;

      CREATE TABLE public.users (
        id pg_catalog.text PRIMARY KEY,
        volumetrica_user_id pg_catalog.varchar(255)
      );

      CREATE TABLE public.accounts (
        id pg_catalog.text PRIMARY KEY,
        user_id pg_catalog.text,
        provider pg_catalog.text,
        volumetrica_account_id pg_catalog.varchar(255),
        external_account_id pg_catalog.text,
        external_user_id pg_catalog.text
      );

      CREATE TABLE public.app_schema_migrations (
        migration_key pg_catalog.varchar(160) PRIMARY KEY,
        applied_at pg_catalog.timestamptz NOT NULL DEFAULT NOW()
      );

      INSERT INTO public.users (id, volumetrica_user_id)
      VALUES
        ('user-1', ' duplicate-owner '),
        ('user-2', 'DUPLICATE-OWNER'),
        ('user-3', NULL);

      INSERT INTO public.accounts (
        id,
        user_id,
        provider,
        volumetrica_account_id,
        external_account_id,
        external_user_id
      )
      VALUES
        (
          'account-1',
          'user-1',
          'volumetrica',
          'vol-account-1',
          NULL,
          NULL
        ),
        (
          'account-2',
          'user-2',
          'tradesea',
          NULL,
          'rithmic-account-2',
          'rithmic-owner-2'
        ),
        (
          'account-3',
          'user-3',
          NULL,
          NULL,
          NULL,
          NULL
        );
    `)
  })
}

async function installThroughSeparateHarness(): Promise<void> {
  await withOwnerPool(async pool => {
    const client = await pool.connect()
    let transactionOpen = false
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      transactionOpen = true
      await client.query('SET LOCAL search_path = pg_catalog, pg_temp')
      await client.query(`SET LOCAL lock_timeout = '10s'`)
      await client.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(
           pg_catalog.hashtextextended($1::pg_catalog.text, 0)
         )`,
        ['app-schema-migration:global:v1'],
      )
      await client.query(APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL)
      await client.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(
           pg_catalog.hashtextextended($1::pg_catalog.text, 0)
         )`,
        [`app-schema-migration:${ACCOUNT_LINK_IDENTITY_MIGRATION_KEY}`],
      )
      await client.query(ACCOUNT_LINK_IDENTITY_SCHEMA_SQL)
      await client.query(
        `INSERT INTO public.app_schema_migrations (migration_key)
         VALUES ($1)`,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      )
      await client.query('COMMIT')
      transactionOpen = false
    } catch (error) {
      if (transactionOpen) await client.query('ROLLBACK')
      throw error
    } finally {
      client.release(true)
    }
  })
}

async function waitForConnectionsToClose(): Promise<void> {
  if (!bootstrapPool) return
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const result = await bootstrapPool.query(
      `SELECT pg_catalog.count(*)::pg_catalog.int4 AS count
         FROM pg_catalog.pg_stat_activity
        WHERE datname = $1`,
      [rehearsalDatabase],
    )
    if (Number(result.rows[0]?.count ?? -1) === 0) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('rehearsal database connections did not close')
}

async function dropRehearsalDatabase(): Promise<void> {
  if (!bootstrapPool) return
  await bootstrapPool.query(
    `SELECT pg_catalog.pg_terminate_backend(pid)
       FROM pg_catalog.pg_stat_activity
      WHERE datname = $1
        AND pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()`,
    [rehearsalDatabase],
  )
  await bootstrapPool.query(`DROP DATABASE "${rehearsalDatabase}"`)
  await bootstrapPool.query(`DROP ROLE "${observerRole}"`)
  await bootstrapPool.query(`DROP ROLE "${ownerRole}"`)
}

const describePg = enabled ? describe.sequential : describe.skip

describePg('account-link rehearsal observer on real PostgreSQL', () => {
  beforeAll(async () => {
    await createRehearsalDatabase()
    await createPriorMainFixture()

    identify = await capture('identify')

    await withOwnerPool(async pool => {
      await pool.query(`
        CREATE VIEW public.provider_identity_incarnation_allocations
        AS SELECT 1::pg_catalog.int4 AS placeholder
      `)
    })
    try {
      await capture(
        'preflight',
        identify.target.targetFingerprintSha256,
      )
    } catch (error) {
      wrongKindCollisionError =
        error instanceof Error ? error.message : String(error)
    }
    await withOwnerPool(async pool => {
      await pool.query(
        `DROP VIEW public.provider_identity_incarnation_allocations`,
      )
    })
    await withOwnerPool(async pool => {
      await pool.query(`
        ALTER TABLE public.accounts
          ADD CONSTRAINT ck_accounts_identity_incarnation_positive
          CHECK (TRUE) NOT VALID
      `)
    })
    try {
      await capture(
        'preflight',
        identify.target.targetFingerprintSha256,
      )
    } catch (error) {
      constraintCollisionError =
        error instanceof Error ? error.message : String(error)
    }
    await withOwnerPool(async pool => {
      await pool.query(`
        ALTER TABLE public.accounts
          DROP CONSTRAINT ck_accounts_identity_incarnation_positive
      `)
    })
    await withOwnerPool(async pool => {
      await pool.query(`
        CREATE INDEX provider_identity_incarnation_allocations_pkey
        ON public.accounts (id)
      `)
    })
    try {
      await capture(
        'preflight',
        identify.target.targetFingerprintSha256,
      )
    } catch (error) {
      primaryIndexCollisionError =
        error instanceof Error ? error.message : String(error)
    }
    await withOwnerPool(async pool => {
      await pool.query(
        `DROP INDEX public.provider_identity_incarnation_allocations_pkey`,
      )
    })

    const sourceSha = execFileSync(
      'git',
      ['rev-parse', 'HEAD'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim()
    cliIdentify = runObserverCli([
      '--phase=identify',
      '--rehearsal-id=alg-rehearsal-cli-integration-0001',
      `--expected-database=${rehearsalDatabase}`,
      `--expected-source-sha=${sourceSha}`,
    ]) as unknown as AccountLinkIdentityRehearsalSnapshot
    cliPreflight = runObserverCli([
      '--phase=preflight',
      '--rehearsal-id=alg-rehearsal-cli-integration-0001',
      `--expected-database=${rehearsalDatabase}`,
      `--expected-source-sha=${sourceSha}`,
      '--expected-target-fingerprint='
        + cliIdentify.target.targetFingerprintSha256,
    ]) as unknown as AccountLinkIdentityRehearsalSnapshot
    writeFileSync(
      cliPreflightPath!,
      `${JSON.stringify(cliPreflight, null, 2)}\n`,
      { mode: 0o600 },
    )

    await withOwnerPool(async pool => {
      const heldClient = await pool.connect()
      try {
        await heldClient.query('BEGIN READ ONLY')
        try {
          await capture(
            'preflight',
            identify.target.targetFingerprintSha256,
          )
        } catch (error) {
          concurrentSessionError =
            error instanceof Error ? error.message : String(error)
        }
        await heldClient.query('ROLLBACK')
      } finally {
        heldClient.release(true)
      }
    })

    preflight = await capture(
      'preflight',
      identify.target.targetFingerprintSha256,
    )

    await withObserverPool(async pool => {
      const client = await pool.connect()
      try {
        await client.query(
          'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        )
        try {
          await client.query(
            `INSERT INTO public.app_schema_migrations (
               migration_key
             )
             VALUES ('observer-must-not-write')`,
          )
        } catch (error) {
          readOnlyMutationCode = String(
            (error as { code?: unknown }).code ?? '',
          )
        }
        await client.query('ROLLBACK')
      } finally {
        client.release(true)
      }
    })
    await withObserverPool(async pool => {
      try {
        await pool.query(
          `INSERT INTO public.app_schema_migrations (
             migration_key
           )
           VALUES ('observer-must-not-write-without-transaction')`,
        )
      } catch (error) {
        privilegeMutationCode = String(
          (error as { code?: unknown }).code ?? '',
        )
      }
    })

    await installThroughSeparateHarness()
    cliPostflight = runObserverCli([
      '--phase=postflight',
      '--rehearsal-id=alg-rehearsal-cli-integration-0001',
      `--expected-database=${rehearsalDatabase}`,
      `--expected-source-sha=${sourceSha}`,
      '--expected-target-fingerprint='
        + cliIdentify.target.targetFingerprintSha256,
      `--preflight=${cliPreflightPath}`,
    ]) as unknown as AccountLinkIdentityRehearsalSnapshot
    writeFileSync(
      cliPostflightPath!,
      `${JSON.stringify(cliPostflight, null, 2)}\n`,
      { mode: 0o600 },
    )
    cliComparison = runObserverCli([
      '--phase=verify-evidence',
      '--rehearsal-id=alg-rehearsal-cli-integration-0001',
      `--expected-source-sha=${sourceSha}`,
      `--preflight=${cliPreflightPath}`,
      `--postflight=${cliPostflightPath}`,
    ])
    postflight = await capture(
      'postflight',
      identify.target.targetFingerprintSha256,
      preflight.operations!.walLsn,
      '9'.repeat(64),
    )

    await withOwnerPool(async pool => {
      await pool.query(
        `ALTER TABLE public.accounts
           DISABLE TRIGGER trg_accounts_10_advance_link_generation`,
      )
    })
    try {
      await capture(
        'postflight',
        identify.target.targetFingerprintSha256,
        preflight.operations!.walLsn,
        '9'.repeat(64),
      )
    } catch (error) {
      tamperedPostflightError =
        error instanceof Error ? error.message : String(error)
    }
    await withOwnerPool(async pool => {
      await pool.query(
        `ALTER TABLE public.accounts
           ENABLE ALWAYS TRIGGER
             trg_accounts_10_advance_link_generation`,
      )
    })
  }, 120_000)

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    if (!enabled) return
    await waitForConnectionsToClose()
    await dropRehearsalDatabase()
    await bootstrapPool!.end()
    if (cliEvidenceDirectory) {
      rmSync(cliEvidenceDirectory, {
        recursive: true,
        force: false,
      })
    }
  })

  it('identifies the exact clone and a read-only non-owner role', () => {
    expect(identify).toMatchObject({
      phase: 'identify',
      target: {
        database: rehearsalDatabase,
        serverEncoding: 'UTF8',
        transactionReadOnly: true,
        inRecovery: false,
        role: {
          login: true,
          superuser: false,
          createDatabase: false,
          createRole: false,
          replication: false,
          bypassRls: false,
          pgMonitor: true,
          pgReadAllData: true,
          databaseOwner: false,
          ownsProtectedRelation: false,
          databaseCreate: false,
          databaseTemporary: false,
          publicSchemaCreate: false,
          protectedRelationWrite: false,
          protectedSequenceWrite: false,
          directMemberships: ['pg_monitor', 'pg_read_all_data'],
        },
      },
    })
    expect(JSON.stringify(identify)).not.toContain(ownerPassword)
    expect(JSON.stringify(identify)).not.toContain(observerPassword)
    expect(identify.target.serverAddressSha256).toMatch(
      /^[a-f0-9]{64}$/,
    )
  })

  it('refuses a reserved name even when its relation kind is wrong', () => {
    expect(wrongKindCollisionError).toMatch(
      /preflight found reserved reservedClassObjects/,
    )
  })

  it('refuses planned base-table constraint-name collisions', () => {
    expect(constraintCollisionError).toMatch(
      /preflight found reserved constraints/,
    )
  })

  it('refuses the planned allocation primary-index name', () => {
    expect(primaryIndexCollisionError).toMatch(
      /preflight found reserved reservedClassObjects/,
    )
  })

  it('refuses evidence while any other clone session exists', () => {
    expect(concurrentSessionError).toMatch(
      /maintenance drain is not clean: otherSessions=1/,
    )
  })

  it('proves PostgreSQL itself rejects observer writes', () => {
    expect(readOnlyMutationCode).toBe('25006')
    expect(privilegeMutationCode).toBe('42501')
  })

  it('runs the exact CLI and verifies its artifact hash chain', () => {
    expect(cliIdentify.phase).toBe('identify')
    expect(cliPreflight).toMatchObject({
      phase: 'preflight',
      markerCount: '0',
    })
    expect(cliPostflight).toMatchObject({
      phase: 'postflight',
      markerCount: '1',
      preflightArtifactSha256:
        cliComparison.preflightArtifactSha256,
    })
    expect(cliComparison).toMatchObject({
      decision:
        'evidence_complete_not_production_activation_authority',
      rehearsalId: 'alg-rehearsal-cli-integration-0001',
      preflightSourceSha: cliPreflight.source.commitSha,
      postflightSourceSha: cliPreflight.source.commitSha,
    })
    expect(cliComparison.preflightArtifactSha256).toMatch(
      /^[a-f0-9]{64}$/,
    )
    expect(cliComparison.postflightArtifactSha256).toMatch(
      /^[a-f0-9]{64}$/,
    )
  })

  it('records exact markerless preflight without PII', () => {
    expect(preflight).toMatchObject({
      phase: 'preflight',
      markerCount: '0',
      footprint: {
        columns: [],
        relations: [],
        sequences: [],
        functions: [],
        triggers: [],
        indexes: [],
      },
      data: {
        accountRows: '3',
        userRows: '3',
        normalizedAccountDuplicateGroups: '0',
        normalizedOwnerDuplicateGroups: '1',
        normalizedOwnerLargestGroup: '2',
      },
    })
    const encoded = JSON.stringify(preflight)
    expect(encoded).not.toContain('duplicate-owner')
    expect(encoded).not.toContain('vol-account-1')
    expect(encoded).not.toContain('rithmic-account-2')
  })

  it('certifies postflight and exact non-authorizing transition', () => {
    expect(postflight).toMatchObject({
      phase: 'postflight',
      markerCount: '1',
      preflightArtifactSha256: '9'.repeat(64),
      catalogAssertionsPassed: true,
      epochs: {
        accountRows: '3',
        accountNullIncarnations: '0',
        accountNonzeroGenerations: '0',
        accountDistinctIncarnations: '3',
        accountAllocationRows: '3',
        userRows: '3',
        userNullIncarnations: '0',
        userNonzeroGenerations: '0',
        userDistinctIncarnations: '3',
        ownerAllocationRows: '3',
      },
    })
    expect(compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      postflight,
    )).toMatchObject({
      decision:
        'evidence_complete_not_production_activation_authority',
      rehearsalId: 'alg-rehearsal-integration-0001',
      accountRows: '3',
      userRows: '3',
    })
  })

  it('fails closed after committed catalog tamper', () => {
    expect(tamperedPostflightError).toMatch(
      /account-link identity triggers are invalid/,
    )
  })
})
