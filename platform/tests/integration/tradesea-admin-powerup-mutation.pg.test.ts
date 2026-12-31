import { randomBytes } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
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

const DEDICATED_URL_VAR = 'TRADESEA_ADMIN_POWERUP_TEST_PG_URL'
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
    `${configuredUrlVar} must point at localhost/127.0.0.1 with a `
    + 'database whose name ends in _ci. This test creates and drops a '
    + 'disposable local database and refuses every other target.',
  )
}

const isolatedDatabaseName =
  `tradesea_admin_powerup_${process.pid}_`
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
      application_name: 'tradesea_admin_powerup_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 10,
      application_name: 'tradesea_admin_powerup_integration',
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
type MutationInput =
  import('@/lib/db').ExactAdminAccountPowerupMutationInput
type MutationIdentity =
  import('@/lib/db').ExactAdminAccountPowerupIdentity

const PREFIX = 'it-admin-powerup-'
const USER_ID = `${PREFIX}user`
const OTHER_USER_ID = `${PREFIX}other-user`
const LIFETIME_AUDIT_TRIGGER =
  'it_admin_powerup_fail_lifetime_audit_trigger'
const LIFETIME_AUDIT_TRIGGER_FUNCTION =
  'it_admin_powerup_fail_lifetime_audit'
const WEBHOOK_AUDIT_TRIGGER =
  'it_admin_powerup_fail_webhook_audit_trigger'
const WEBHOOK_AUDIT_TRIGGER_FUNCTION =
  'it_admin_powerup_fail_webhook_audit'

const UNRELATED_POWERUP = {
  purchasedAt: '2026-01-02T03:04:05.000Z',
  orderRef: `${PREFIX}unrelated-order`,
  marker: 'must-survive',
}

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

async function dropAuditFailureTriggers(): Promise<void> {
  await query(
    `DROP TRIGGER IF EXISTS ${LIFETIME_AUDIT_TRIGGER}
       ON admin_powerup_account_mutations`,
  )
  await query(
    `DROP FUNCTION IF EXISTS
       public.${LIFETIME_AUDIT_TRIGGER_FUNCTION}()`,
  )
  await query(
    `DROP TRIGGER IF EXISTS ${WEBHOOK_AUDIT_TRIGGER} ON webhook_logs`,
  )
  await query(
    `DROP FUNCTION IF EXISTS
       public.${WEBHOOK_AUDIT_TRIGGER_FUNCTION}()`,
  )
}

async function cleanFixtures(): Promise<void> {
  await dropAuditFailureTriggers()
  await query(
    `DELETE FROM webhook_logs
      WHERE entity_id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    `DELETE FROM admin_powerup_account_mutations
      WHERE account_id LIKE $1
         OR user_id LIKE $1
         OR admin_user_id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    `DELETE FROM accounts
      WHERE id LIKE $1 OR user_id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    `DELETE FROM users
      WHERE id LIKE $1 OR email LIKE $1`,
    [`${PREFIX}%`],
  )
}

async function seedUsers(): Promise<void> {
  await query(
    `INSERT INTO users (
       id, email, password_hash, name, surname, created_at, updated_at
     )
     VALUES
       ($1, $2, 'x', 'Admin', 'Powerup', NOW(), NOW()),
       ($3, $4, 'x', 'Other', 'Owner', NOW(), NOW())`,
    [
      USER_ID,
      `${PREFIX}user@example.test`,
      OTHER_USER_ID,
      `${PREFIX}other@example.test`,
    ],
  )
}

interface AccountFixture {
  id: string
  userId?: string
  volumetricaAccountId?: string
  provider?: string | null
  externalAccountId?: string | null
  externalUserId?: string | null
  powerups?: Record<string, Record<string, unknown>>
}

async function seedAccount(input: AccountFixture): Promise<void> {
  await query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, billing_style, account_style, provisioning_status, provider,
       external_account_id, external_user_id, powerups, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, 'evaluation', 50000, 'active', 'standard', 'track',
       'completed', $4, $5, $6, $7::jsonb, NOW(), NOW()
     )`,
    [
      input.id,
      input.userId ?? USER_ID,
      input.volumetricaAccountId ?? `${input.id}-vol`,
      input.provider === undefined ? 'volumetrica' : input.provider,
      input.externalAccountId ?? null,
      input.externalUserId ?? null,
      JSON.stringify(input.powerups ?? {}),
    ],
  )
}

async function frozenIdentity(accountId: string): Promise<MutationIdentity> {
  const selected = await query(
    `SELECT id, user_id, provider, volumetrica_account_id,
            external_account_id, external_user_id
       FROM accounts
      WHERE id = $1`,
    [accountId],
  )
  const row = selected.rows[0]
  if (!row) throw new Error(`missing account fixture ${accountId}`)
  return {
    accountId: row.id,
    expectedUserId: row.user_id,
    expectedProvider: row.provider ?? null,
    expectedVolumetricaAccountId: row.volumetrica_account_id ?? null,
    expectedExternalAccountId: row.external_account_id ?? null,
    expectedExternalUserId: row.external_user_id ?? null,
  }
}

function mutationInput(
  identity: MutationIdentity,
  operation: 'grant' | 'revoke',
  overrides: Partial<MutationInput> = {},
): MutationInput {
  return {
    ...identity,
    operation,
    powerupType: 'mae',
    resolvedProvider: 'volumetrica',
    adminId: `${PREFIX}admin`,
    adminEmail: 'admin-powerup@example.test',
    reason: `${PREFIX}integration-reason`,
    powerupLabel: 'MAE',
    ruleKey: 'mae_rule',
    ...overrides,
  }
}

async function readPowerups(
  accountId: string,
): Promise<Record<string, Record<string, unknown>>> {
  const selected = await query(
    'SELECT powerups FROM accounts WHERE id = $1',
    [accountId],
  )
  if (!selected.rows[0]) {
    throw new Error(`missing account fixture ${accountId}`)
  }
  return selected.rows[0].powerups
}

async function readAudits(accountId: string) {
  const selected = await query(
    `SELECT id, source, entity_id, status_before, status_after, payload,
            processed, created_at
       FROM webhook_logs
      WHERE entity_id = $1
        AND source IN ('admin-powerup-grant', 'admin-powerup-revoke')
      ORDER BY created_at ASC, id ASC`,
    [accountId],
  )
  return selected.rows
}

async function readLifetimeAudits(accountId: string) {
  const selected = await query(
    `SELECT id, account_id, user_id, provider, operation, powerup_type,
            admin_user_id, admin_email, reason, was_present,
            account_identity, powerups_before, powerups_after, created_at
       FROM admin_powerup_account_mutations
      WHERE account_id = $1
      ORDER BY created_at ASC, id ASC`,
    [accountId],
  )
  return selected.rows
}

async function expectNoAudits(accountId: string): Promise<void> {
  expect(await readLifetimeAudits(accountId)).toHaveLength(0)
  expect(await readAudits(accountId)).toHaveLength(0)
}

type AuditFailureTarget = 'lifetime' | 'webhook'

async function installAuditFailureTrigger(
  target: AuditFailureTarget,
): Promise<string> {
  const lifetime = target === 'lifetime'
  const table = lifetime
    ? 'admin_powerup_account_mutations'
    : 'webhook_logs'
  const trigger = lifetime
    ? LIFETIME_AUDIT_TRIGGER
    : WEBHOOK_AUDIT_TRIGGER
  const triggerFunction = lifetime
    ? LIFETIME_AUDIT_TRIGGER_FUNCTION
    : WEBHOOK_AUDIT_TRIGGER_FUNCTION
  const accountColumn = lifetime ? 'account_id' : 'entity_id'
  const errorMessage =
    `forced ${target} admin powerup audit failure`
  await query(
    `CREATE FUNCTION public.${triggerFunction}()
     RETURNS trigger
     LANGUAGE plpgsql
     AS $function$
     BEGIN
       IF NEW.${accountColumn} LIKE '${PREFIX}%' THEN
         RAISE EXCEPTION '${errorMessage}';
       END IF;
       RETURN NEW;
     END
     $function$`,
  )
  await query(
    `CREATE TRIGGER ${trigger}
     BEFORE INSERT ON ${table}
     FOR EACH ROW
     EXECUTE FUNCTION public.${triggerFunction}()`,
  )
  return errorMessage
}

async function waitForBlockedPowerupMutation(): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const blocked = await query(
      `SELECT 1
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = 'tradesea_admin_powerup_integration'
          AND state = 'active'
          AND query LIKE $1
          AND CARDINALITY(pg_blocking_pids(pid)) > 0
        LIMIT 1`,
      [`%COALESCE(powerups, '{}'::jsonb) AS powerups%`],
    )
    if (blocked.rows.length > 0) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('admin power-up helper did not reach the account-row lock')
}

const describePg = enabled ? describe : describe.skip

describePg('exact admin power-up mutation on PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    db = await import('@/lib/db')
    await db.ensureSchemaStrict()
  }, 120_000)

  beforeEach(async () => {
    await cleanFixtures()
    await seedUsers()
  })

  afterEach(async () => {
    await cleanFixtures()
  })

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    if (applicationPool) await applicationPool.end()

    await waitForIsolatedDatabaseConnectionsToClose()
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

  it('grants and regrants from locked state while preserving unrelated keys and chaining audits', async () => {
    const accountId = `${PREFIX}grant-regrant`
    const initialPowerups = {
      profit_bonus: UNRELATED_POWERUP,
    }
    await seedAccount({ id: accountId, powerups: initialPowerups })
    const identity = await frozenIdentity(accountId)

    const granted =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'grant', { noOp: false }),
      )

    expect(granted).not.toBeNull()
    expect(granted?.wasPresent).toBe(false)
    expect(granted?.beforePowerups).toEqual(initialPowerups)
    expect(granted?.powerups.profit_bonus).toEqual(UNRELATED_POWERUP)
    expect(granted?.powerups.mae).toEqual({
      purchasedAt: expect.any(String),
      orderRef: 'admin-grant',
      grantedBy: `${PREFIX}admin`,
    })
    expect(
      Number.isNaN(Date.parse(String(granted?.powerups.mae.purchasedAt))),
    ).toBe(false)

    const regranted =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'grant', { noOp: true }),
      )

    expect(regranted).not.toBeNull()
    expect(regranted?.wasPresent).toBe(true)
    expect(regranted?.beforePowerups).toEqual(granted?.powerups)
    expect(regranted?.powerups.profit_bonus).toEqual(UNRELATED_POWERUP)
    expect(await readPowerups(accountId)).toEqual(regranted?.powerups)

    const lifetimeAudits = await readLifetimeAudits(accountId)
    const audits = await readAudits(accountId)
    expect(lifetimeAudits).toHaveLength(2)
    expect(audits).toHaveLength(2)
    expect(lifetimeAudits.map(row => row.id)).toEqual(
      audits.map(row => row.id),
    )
    expect(lifetimeAudits.every(row => row.id.startsWith('apm_')))
      .toBe(true)
    expect(lifetimeAudits.map(row => ({
      accountId: row.account_id,
      userId: row.user_id,
      provider: row.provider,
      operation: row.operation,
      powerupType: row.powerup_type,
      adminUserId: row.admin_user_id,
      adminEmail: row.admin_email,
      reason: row.reason,
      wasPresent: row.was_present,
    }))).toEqual([
      {
        accountId,
        userId: USER_ID,
        provider: 'volumetrica',
        operation: 'grant',
        powerupType: 'mae',
        adminUserId: `${PREFIX}admin`,
        adminEmail: 'admin-powerup@example.test',
        reason: `${PREFIX}integration-reason`,
        wasPresent: false,
      },
      {
        accountId,
        userId: USER_ID,
        provider: 'volumetrica',
        operation: 'grant',
        powerupType: 'mae',
        adminUserId: `${PREFIX}admin`,
        adminEmail: 'admin-powerup@example.test',
        reason: `${PREFIX}integration-reason`,
        wasPresent: true,
      },
    ])
    expect(lifetimeAudits[0].account_identity).toEqual({
      userId: USER_ID,
      provider: 'volumetrica',
      volumetricaAccountId: `${accountId}-vol`,
      externalAccountId: null,
      externalUserId: null,
    })
    expect(lifetimeAudits[0].powerups_before).toEqual(initialPowerups)
    expect(lifetimeAudits[0].powerups_after).toEqual(granted?.powerups)
    expect(lifetimeAudits[1].powerups_before).toEqual(granted?.powerups)
    expect(lifetimeAudits[1].powerups_after).toEqual(regranted?.powerups)
    expect(lifetimeAudits.map(row =>
      new Date(row.created_at).toISOString(),
    )).toEqual(audits.map(row =>
      new Date(row.created_at).toISOString(),
    ))
    expect(audits.map(row => ({
      source: row.source,
      statusBefore: row.status_before,
      statusAfter: row.status_after,
      processed: row.processed,
      alreadyOwned: row.payload.alreadyOwned,
      noOp: row.payload.noOp,
    }))).toEqual([
      {
        source: 'admin-powerup-grant',
        statusBefore: 'absent:mae',
        statusAfter: 'granted:mae',
        processed: true,
        alreadyOwned: false,
        noOp: false,
      },
      {
        source: 'admin-powerup-grant',
        statusBefore: 'owned:mae',
        statusAfter: 'granted:mae',
        processed: true,
        alreadyOwned: true,
        noOp: true,
      },
    ])
    expect(audits[0].payload).toMatchObject({
      admin: 'admin-powerup@example.test',
      adminId: `${PREFIX}admin`,
      mode: 'direct',
      operation: 'grant',
      provider: 'volumetrica',
      powerupType: 'mae',
      reason: `${PREFIX}integration-reason`,
      userId: USER_ID,
    })
    expect(
      new Date(audits[0].created_at).getTime(),
    ).toBeLessThanOrEqual(new Date(audits[1].created_at).getTime())
  })

  it('revokes present and absent keys using the state read under lock', async () => {
    const accountId = `${PREFIX}revoke-present-absent`
    const ownedMae = {
      purchasedAt: '2026-02-03T04:05:06.000Z',
      orderRef: `${PREFIX}mae-order`,
    }
    await seedAccount({
      id: accountId,
      powerups: {
        mae: ownedMae,
        profit_bonus: UNRELATED_POWERUP,
      },
    })
    const identity = await frozenIdentity(accountId)

    const revoked =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'revoke'),
      )
    expect(revoked?.wasPresent).toBe(true)
    expect(revoked?.beforePowerups).toEqual({
      mae: ownedMae,
      profit_bonus: UNRELATED_POWERUP,
    })
    expect(revoked?.powerups).toEqual({
      profit_bonus: UNRELATED_POWERUP,
    })

    const absent =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'revoke'),
      )
    expect(absent?.wasPresent).toBe(false)
    expect(absent?.beforePowerups).toEqual({
      profit_bonus: UNRELATED_POWERUP,
    })
    expect(absent?.powerups).toEqual({
      profit_bonus: UNRELATED_POWERUP,
    })
    expect(await readPowerups(accountId)).toEqual({
      profit_bonus: UNRELATED_POWERUP,
    })

    const lifetimeAudits = await readLifetimeAudits(accountId)
    const audits = await readAudits(accountId)
    expect(lifetimeAudits.map(row => ({
      operation: row.operation,
      wasPresent: row.was_present,
      before: row.powerups_before,
      after: row.powerups_after,
    }))).toEqual([
      {
        operation: 'revoke',
        wasPresent: true,
        before: {
          mae: ownedMae,
          profit_bonus: UNRELATED_POWERUP,
        },
        after: {
          profit_bonus: UNRELATED_POWERUP,
        },
      },
      {
        operation: 'revoke',
        wasPresent: false,
        before: {
          profit_bonus: UNRELATED_POWERUP,
        },
        after: {
          profit_bonus: UNRELATED_POWERUP,
        },
      },
    ])
    expect(lifetimeAudits.map(row => row.id)).toEqual(
      audits.map(row => row.id),
    )
    expect(audits.map(row => ({
      source: row.source,
      statusBefore: row.status_before,
      statusAfter: row.status_after,
      wasPresent: row.payload.wasPresent,
    }))).toEqual([
      {
        source: 'admin-powerup-revoke',
        statusBefore: 'owned:mae',
        statusAfter: 'revoked:mae',
        wasPresent: true,
      },
      {
        source: 'admin-powerup-revoke',
        statusBefore: 'absent:mae',
        statusAfter: 'revoked:mae',
        wasPresent: false,
      },
    ])
  })

  it.each([
    ['raw provider', "provider = 'Volumetrica'"],
    ['Vol ID', `volumetrica_account_id = '${PREFIX}drifted-vol'`],
    ['external account', "external_account_id = 'DRIFTED-ACCOUNT'"],
    ['external user', "external_user_id = 'DRIFTED-USER'"],
    ['owner', `user_id = '${OTHER_USER_ID}'`],
  ])('returns null without a mutation or audit after %s drift', async (
    label,
    mutation,
  ) => {
    const suffix = label.toLowerCase().replace(/\s+/g, '-')
    const accountId = `${PREFIX}drift-${suffix}`
    const originalPowerups = {
      mae: {
        purchasedAt: '2026-03-04T05:06:07.000Z',
        orderRef: `${PREFIX}original-mae`,
        marker: 'must-not-be-overwritten',
      },
      profit_bonus: UNRELATED_POWERUP,
    }
    await seedAccount({ id: accountId, powerups: originalPowerups })
    const identity = await frozenIdentity(accountId)
    await query(`UPDATE accounts SET ${mutation} WHERE id = $1`, [accountId])

    const result =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'grant'),
      )

    expect(result).toBeNull()
    expect(await readPowerups(accountId)).toEqual(originalPowerups)
    await expectNoAudits(accountId)
  })

  it('matches and mutates a clean legacy NULL-provider Vol account exactly', async () => {
    const accountId = `${PREFIX}legacy-null-provider`
    await seedAccount({
      id: accountId,
      provider: null,
      powerups: { profit_bonus: UNRELATED_POWERUP },
    })
    const identity = await frozenIdentity(accountId)
    expect(identity.expectedProvider).toBeNull()

    const result =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'grant'),
      )

    expect(result).toMatchObject({
      account: {
        id: accountId,
        userId: USER_ID,
        provider: null,
        externalAccountId: null,
        externalUserId: null,
      },
      wasPresent: false,
    })
    expect(result?.powerups.profit_bonus).toEqual(UNRELATED_POWERUP)
    expect(result?.powerups.mae).toMatchObject({
      orderRef: 'admin-grant',
      grantedBy: `${PREFIX}admin`,
    })
    const lifetimeAudits = await readLifetimeAudits(accountId)
    const audits = await readAudits(accountId)
    expect(lifetimeAudits).toHaveLength(1)
    expect(audits).toHaveLength(1)
    expect(lifetimeAudits[0]).toMatchObject({
      id: audits[0].id,
      account_id: accountId,
      provider: 'volumetrica',
      operation: 'grant',
      was_present: false,
      account_identity: {
        userId: USER_ID,
        provider: null,
        volumetricaAccountId: `${accountId}-vol`,
        externalAccountId: null,
        externalUserId: null,
      },
    })
    expect(audits[0].payload).toMatchObject({
      provider: 'volumetrica',
      volumetricaAccountId: `${accountId}-vol`,
      externalAccountId: null,
      externalUserId: null,
    })
  })

  it('returns null when a held Vol row flips to TradeSea while the helper waits', async () => {
    const accountId = `${PREFIX}held-flip`
    const initialPowerups = {
      profit_bonus: UNRELATED_POWERUP,
    }
    await seedAccount({ id: accountId, powerups: initialPowerups })
    const identity = await frozenIdentity(accountId)
    const lockHolder: PoolClient = await applicationPool!.connect()
    let transactionOpen = false
    let interleaveError: unknown
    let mutationOutcome:
      | Promise<
          | {
              ok: true
              value: Awaited<
                ReturnType<
                  typeof db.mutateExactAdminAccountPowerupStrict
                >
              >
            }
          | { ok: false; error: unknown }
        >
      | null = null

    try {
      await lockHolder.query('BEGIN')
      transactionOpen = true
      await lockHolder.query(
        `SELECT id
           FROM accounts
          WHERE id = $1
          FOR UPDATE`,
        [accountId],
      )
      mutationOutcome =
        db.mutateExactAdminAccountPowerupStrict(
          mutationInput(identity, 'grant'),
        ).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        )
      await waitForBlockedPowerupMutation()
      await lockHolder.query(
        `UPDATE accounts
            SET provider = 'tradesea',
                volumetrica_account_id = $2,
                external_account_id = $3,
                external_user_id = $4,
                updated_at = NOW()
          WHERE id = $1`,
        [
          accountId,
          `tradesea:${PREFIX}held-flip-external`,
          `${PREFIX}held-flip-external`,
          `${PREFIX}held-flip-user`,
        ],
      )
      await lockHolder.query('COMMIT')
      transactionOpen = false
    } catch (error) {
      interleaveError = error
    } finally {
      if (transactionOpen) {
        await lockHolder.query('ROLLBACK').catch(() => {})
      }
      lockHolder.release()
    }

    if (interleaveError) {
      if (mutationOutcome) await mutationOutcome
      throw interleaveError
    }
    if (!mutationOutcome) throw new Error('mutation helper was not started')
    const outcome = await mutationOutcome
    if (!outcome.ok) throw outcome.error

    expect(outcome.value).toBeNull()
    const persisted = await query(
      `SELECT provider, volumetrica_account_id, external_account_id,
              external_user_id, powerups
         FROM accounts
        WHERE id = $1`,
      [accountId],
    )
    expect(persisted.rows[0]).toMatchObject({
      provider: 'tradesea',
      volumetrica_account_id:
        `tradesea:${PREFIX}held-flip-external`,
      external_account_id: `${PREFIX}held-flip-external`,
      external_user_id: `${PREFIX}held-flip-user`,
      powerups: initialPowerups,
    })
    await expectNoAudits(accountId)
  }, 20_000)

  it('returns null without an audit when the frozen account was deleted', async () => {
    const accountId = `${PREFIX}deleted`
    await seedAccount({
      id: accountId,
      powerups: { profit_bonus: UNRELATED_POWERUP },
    })
    const identity = await frozenIdentity(accountId)
    await query('DELETE FROM accounts WHERE id = $1', [accountId])

    const result =
      await db.mutateExactAdminAccountPowerupStrict(
        mutationInput(identity, 'grant'),
      )

    expect(result).toBeNull()
    await expectNoAudits(accountId)
  })

  it.each([
    ['lifetime authority', 'lifetime'],
    ['webhook projection', 'webhook'],
  ] as const)(
    'rolls back every audit and the power-up when the %s INSERT fails',
    async (_label, target: AuditFailureTarget) => {
      const accountId = `${PREFIX}audit-failure-${target}`
      const initialPowerups = {
        profit_bonus: UNRELATED_POWERUP,
      }
      await seedAccount({ id: accountId, powerups: initialPowerups })
      const identity = await frozenIdentity(accountId)
      const errorMessage = await installAuditFailureTrigger(target)

      try {
        await expect(
          db.mutateExactAdminAccountPowerupStrict(
            mutationInput(identity, 'grant'),
          ),
        ).rejects.toThrow(errorMessage)
      } finally {
        await dropAuditFailureTriggers()
      }

      expect(await readPowerups(accountId)).toEqual(initialPowerups)
      await expectNoAudits(accountId)
    },
  )
})
