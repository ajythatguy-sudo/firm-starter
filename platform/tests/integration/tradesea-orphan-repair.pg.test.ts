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

const configuredUrl =
  process.env.TRADESEA_ORPHAN_REPAIR_TEST_PG_URL
  ?? process.env.PAYOUT_RACE_TEST_PG_URL

function isDisposableLocal(url: string): boolean {
  try {
    const parsed = new URL(url)
    const database = decodeURIComponent(
      parsed.pathname.replace(/^\//, ''),
    )
    return (
      (parsed.hostname === 'localhost'
        || parsed.hostname === '127.0.0.1')
      && /_ci$/.test(database)
    )
  } catch {
    return false
  }
}

const enabled = !!configuredUrl && isDisposableLocal(configuredUrl)
if (configuredUrl && !enabled) {
  throw new Error(
    'TradeSea orphan PG tests require localhost/127.0.0.1 and a '
    + 'bootstrap database whose name ends in _ci',
  )
}

const isolatedDatabaseName =
  `tradesea_orphan_${process.pid}_`
  + `${randomBytes(4).toString('hex')}_ci`
if (!/^[a-z0-9_]+_ci$/.test(isolatedDatabaseName)) {
  throw new Error('generated PostgreSQL test database name is unsafe')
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
      application_name: 'tradesea_orphan_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 10,
      application_name: 'tradesea_orphan_integration',
    })
  : null

if (enabled) {
  const query = (text: string, values?: unknown[]) =>
    applicationPool!.query(text, values)
  const taggedSql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = strings[0] ?? ''
      for (let index = 0; index < values.length; index++) {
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
const PREFIX = 'it-orphan-'
const USER_ID = `${PREFIX}user`

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) throw new Error('PostgreSQL integration disabled')
  return applicationPool.query(text, values)
}

async function createIsolatedDatabase(): Promise<void> {
  if (!bootstrapPool) return
  const existing = await bootstrapPool.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [isolatedDatabaseName],
  )
  if (existing.rows.length > 0) {
    throw new Error(`refusing to reuse ${isolatedDatabaseName}`)
  }
  await bootstrapPool.query(`CREATE DATABASE "${isolatedDatabaseName}"`)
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

async function cleanFixtures(): Promise<void> {
  await query('DROP INDEX IF EXISTS it_orphan_forced_collision')
  await query(
    `DELETE FROM accounts
      WHERE id LIKE $1
         OR user_id LIKE $1
         OR funded_eval_account_id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    'DELETE FROM users WHERE id LIKE $1 OR email LIKE $1',
    [`${PREFIX}%`],
  )
}

async function seedUser(): Promise<void> {
  await query(
    `INSERT INTO users (
       id, email, password_hash, name, surname, created_at, updated_at
     )
     VALUES ($1, $2, 'x', 'Orphan', 'Test', NOW(), NOW())`,
    [USER_ID, `${PREFIX}user@example.test`],
  )
}

async function seedEval(
  id: string,
  vendorId: string,
  status: 'passed' | 'upgraded' = 'passed',
): Promise<void> {
  await query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, billing_style, account_style, provisioning_status, provider,
       external_account_id, external_user_id, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, 'evaluation', 50000, $4, 'standard', 'track',
       'completed', 'volumetrica', NULL, NULL, NOW(), NOW()
     )`,
    [id, USER_ID, vendorId, status],
  )
}

function repairInput(parentEvalId: string, parentVendorId: string) {
  return {
    userId: USER_ID,
    parentEvalId,
    orphanVolumetricaAccountId: `${PREFIX}orphan-vol`,
    accountSize: 50_000,
    expectedParentStatus: 'passed',
    expectedParentProvider: 'volumetrica',
    expectedParentVolumetricaAccountId: parentVendorId,
    expectedParentExternalAccountId: null,
    expectedParentExternalUserId: null,
  }
}

const describePg = enabled ? describe : describe.skip

describePg('atomic Volumetrica orphan adoption on PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    db = await import('@/lib/db')
    await db.ensureSchemaStrict()
  }, 120_000)

  beforeEach(async () => {
    await cleanFixtures()
    await seedUser()
  })

  afterEach(async () => {
    await cleanFixtures()
  })

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    if (applicationPool) await applicationPool.end()
    await dropIsolatedDatabase()
    if (bootstrapPool) await bootstrapPool.end()
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL
    else process.env.POSTGRES_URL = originalPostgresUrl
    if (originalNonPoolingUrl === undefined) {
      delete process.env.POSTGRES_URL_NON_POOLING
    } else {
      process.env.POSTGRES_URL_NON_POOLING = originalNonPoolingUrl
    }
  })

  it('upgrades one exact parent and inserts an explicit Vol funded row', async () => {
    const parentId = `${PREFIX}eval-clean`
    const parentVendorId = `${PREFIX}eval-vol-clean`
    await seedEval(parentId, parentVendorId)

    const result = await db.repairVolumetricaOrphanAccountAtomic(
      repairInput(parentId, parentVendorId),
    )

    expect(result.kind).toBe('applied')
    const state = await query(
      `SELECT id, account_type, status, provider, external_account_id,
              external_user_id, funded_eval_account_id
         FROM accounts
        WHERE user_id = $1
        ORDER BY account_type, id`,
      [USER_ID],
    )
    expect(state.rows).toHaveLength(2)
    expect(state.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: parentId,
        account_type: 'evaluation',
        status: 'upgraded',
        provider: 'volumetrica',
      }),
      expect.objectContaining({
        account_type: 'funded',
        status: 'active',
        provider: 'volumetrica',
        external_account_id: null,
        external_user_id: null,
        funded_eval_account_id: parentId,
      }),
    ]))
  })

  it('does nothing when a second unspent candidate exists', async () => {
    const parentId = `${PREFIX}eval-one`
    const parentVendorId = `${PREFIX}eval-vol-one`
    await seedEval(parentId, parentVendorId)
    await seedEval(`${PREFIX}eval-two`, `${PREFIX}eval-vol-two`)

    const result = await db.repairVolumetricaOrphanAccountAtomic(
      repairInput(parentId, parentVendorId),
    )

    expect(result).toMatchObject({ kind: 'conflict' })
    const state = await query(
      `SELECT account_type, status
         FROM accounts
        WHERE user_id = $1`,
      [USER_ID],
    )
    expect(state.rows).toHaveLength(2)
    expect(state.rows.every(row =>
      row.account_type === 'evaluation' && row.status === 'passed',
    )).toBe(true)
  })

  it('does nothing when any wrong-type row already owns the lineage', async () => {
    const parentId = `${PREFIX}eval-wrong-type-child`
    const parentVendorId = `${PREFIX}eval-vol-wrong-type-child`
    await seedEval(parentId, parentVendorId)
    await query(
      `INSERT INTO accounts (
         id, user_id, volumetrica_account_id, account_type, account_size,
         status, billing_style, account_style, funded_eval_account_id,
         provisioning_status, provider, created_at, updated_at
       )
       VALUES (
         $1, $2, $3, 'evaluation', 25000, 'active', 'standard', 'track',
         $4, 'completed', 'volumetrica', NOW(), NOW()
       )`,
      [
        `${PREFIX}wrong-type-child`,
        USER_ID,
        `${PREFIX}wrong-type-child-vol`,
        parentId,
      ],
    )

    const result = await db.repairVolumetricaOrphanAccountAtomic(
      repairInput(parentId, parentVendorId),
    )

    expect(result).toMatchObject({ kind: 'conflict' })
    const parent = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [parentId],
    )
    expect(parent.rows[0]?.status).toBe('passed')
    const target = await query(
      `SELECT COUNT(*)::int AS count
         FROM accounts
        WHERE volumetrica_account_id = $1`,
      [`${PREFIX}orphan-vol`],
    )
    expect(target.rows[0]?.count).toBe(0)
  })

  it('rejects unsafe target vendor IDs without changing the parent', async () => {
    const parentId = `${PREFIX}eval-unsafe-target`
    const parentVendorId = `${PREFIX}eval-vol-unsafe-target`
    await seedEval(parentId, parentVendorId)

    for (const unsafeId of [
      '',
      'pending-repair',
      'tradesea:RED-UNSAFE',
      'wealthcharts:WC-UNSAFE',
      ` ${PREFIX}untrimmed `,
    ]) {
      const result = await db.repairVolumetricaOrphanAccountAtomic({
        ...repairInput(parentId, parentVendorId),
        orphanVolumetricaAccountId: unsafeId,
      })
      expect(result).toMatchObject({
        kind: 'conflict',
        reason: expect.stringContaining(
          'orphan_vendor_identity_conflict',
        ),
      })
    }

    const parent = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [parentId],
    )
    expect(parent.rows[0]?.status).toBe('passed')
    const rows = await query(
      `SELECT COUNT(*)::int AS count
         FROM accounts
        WHERE funded_eval_account_id = $1`,
      [parentId],
    )
    expect(rows.rows[0]?.count).toBe(0)
  })

  it('rolls back the parent upgrade when the funded INSERT violates a unique index', async () => {
    const parentId = `${PREFIX}eval-rollback`
    const parentVendorId = `${PREFIX}eval-vol-rollback`
    await seedEval(parentId, parentVendorId)
    await query(
      `INSERT INTO accounts (
         id, user_id, volumetrica_account_id, account_type, account_size,
         status, billing_style, account_style, provisioning_status, provider,
         created_at, updated_at
       )
       VALUES (
         $1, $2, $3, 'funded', 25000, 'active', 'standard', 'track',
         'completed', 'volumetrica', NOW(), NOW()
       )`,
      [
        `${PREFIX}unrelated-funded`,
        USER_ID,
        `${PREFIX}unrelated-vol`,
      ],
    )
    await query(
      `CREATE UNIQUE INDEX it_orphan_forced_collision
         ON accounts ((1))
        WHERE account_type = 'funded'
          AND provider = 'volumetrica'`,
    )

    const result = await db.repairVolumetricaOrphanAccountAtomic(
      repairInput(parentId, parentVendorId),
    )

    expect(result).toMatchObject({ kind: 'conflict' })
    const parent = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [parentId],
    )
    expect(parent.rows[0]?.status).toBe('passed')
    const target = await query(
      `SELECT COUNT(*)::int AS count
         FROM accounts
        WHERE volumetrica_account_id = $1`,
      [`${PREFIX}orphan-vol`],
    )
    expect(target.rows[0]?.count).toBe(0)
  })

  it('serializes identical concurrent repairs into one row and one replay', async () => {
    const parentId = `${PREFIX}eval-race`
    const parentVendorId = `${PREFIX}eval-vol-race`
    await seedEval(parentId, parentVendorId)
    const input = repairInput(parentId, parentVendorId)

    const results = await Promise.all([
      db.repairVolumetricaOrphanAccountAtomic(input),
      db.repairVolumetricaOrphanAccountAtomic(input),
    ])

    expect(results.map(result => result.kind).sort()).toEqual([
      'already_applied',
      'applied',
    ])
    const rows = await query(
      `SELECT COUNT(*)::int AS count
         FROM accounts
        WHERE account_type = 'funded'
          AND funded_eval_account_id = $1`,
      [parentId],
    )
    expect(rows.rows[0]?.count).toBe(1)
  })
})
