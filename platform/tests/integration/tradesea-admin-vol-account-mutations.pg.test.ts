import { randomBytes } from 'node:crypto'
import { Pool, types as pgTypes } from 'pg'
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

const DEDICATED_URL_VAR =
  'TRADESEA_ADMIN_VOL_ACCOUNT_MUTATION_TEST_PG_URL'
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
  `tradesea_admin_vol_mutation_${process.pid}_`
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
const originalTimestampParser = pgTypes.getTypeParser(1114, 'text')
if (enabled) {

  pgTypes.setTypeParser(1114, 'text', value =>
    new Date(`${value.replace(' ', 'T')}Z`))
}
const bootstrapPool = enabled
  ? new Pool({
      connectionString: configuredUrl,
      max: 2,
      application_name: 'tradesea_admin_vol_mutation_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 12,
      application_name: 'tradesea_admin_vol_mutation_integration',
      options: '-c timezone=UTC',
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
let destructive:
  typeof import('@/lib/admin-account-destructive-operations')
type Account = import('@/lib/db').Account
type FrozenIdentity =
  import('@/lib/admin-legacy-account-admission').FrozenAdminAccountIdentity
type PrepareInput =
  import('@/lib/admin-account-destructive-operations')
    .PrepareExactAdminAccountOperationInput
type PrepareResult =
  import('@/lib/admin-account-destructive-operations')
    .PrepareExactAdminAccountOperationResult

const PREFIX = 'it-admin-vol-op-'
const USER_ID = `${PREFIX}user`
const OTHER_USER_ID = `${PREFIX}other-user`
const ADMIN_ID = `${PREFIX}admin`
const ADMIN_EMAIL = 'admin-vol-operation@example.test'
const ORIGINAL_PROVISIONING_ERROR = `${PREFIX}original-state`
const CREATED_AT = '2026-07-01T01:02:03.456Z'
const CANCEL_DISPOSITION =
  'Cancelled by the exact Volumetrica admin operation'
const DELETE_DISPOSITION =
  'Vendor deletion recorded; local evidence retained as a tombstone'
const LIFETIME_AUDIT_TRIGGER =
  'it_admin_vol_op_fail_lifetime_audit_trigger'
const LIFETIME_AUDIT_TRIGGER_FUNCTION =
  'it_admin_vol_op_fail_lifetime_audit'
const WEBHOOK_AUDIT_TRIGGER =
  'it_admin_vol_op_fail_webhook_audit_trigger'
const WEBHOOK_AUDIT_TRIGGER_FUNCTION =
  'it_admin_vol_op_fail_webhook_audit'

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) throw new Error('PostgreSQL integration disabled')
  return applicationPool.query(text, values)
}

async function waitForFinalizerRowLock(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const waiting = await query(
      `SELECT 1
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name =
                'tradesea_admin_vol_mutation_integration'
          AND wait_event_type = 'Lock'
          AND query LIKE '%FROM accounts AS candidate%'
        LIMIT 1`,
    )
    if (waiting.rows.length === 1) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('finalizer did not reach the expected account-row lock')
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
       ON admin_account_destructive_operations`,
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
    `DELETE FROM trades
      WHERE account_id LIKE $1
         OR id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    `DELETE FROM admin_account_destructive_operations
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
       ($1, $2, 'x', 'Admin', 'Mutation', NOW(), NOW()),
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
  accountType?: 'evaluation' | 'funded'
  accountSize?: number
  status?: string
  billingStyle?: string | null
  accountStyle?: string | null
  fundedEvalAccountId?: string | null
  provisioningError?: string | null
  cycleStartedAt?: string | null
  splitBasisAt?: string | null
}

async function seedAccount(input: AccountFixture): Promise<Account> {
  await query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, billing_style, account_style, funded_eval_account_id,
       provisioning_status, provisioning_error, provider,
       external_account_id, external_user_id, cycle_started_at,
       split_basis_at, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9,
       'completed', $10, $11,
       $12, $13, $14,
       $15, $16::timestamptz, $16::timestamptz
     )`,
    [
      input.id,
      input.userId ?? USER_ID,
      input.volumetricaAccountId ?? `${input.id}-vol`,
      input.accountType ?? 'evaluation',
      input.accountSize ?? 50_000,
      input.status ?? 'active',
      input.billingStyle === undefined
        ? 'standard'
        : input.billingStyle,
      input.accountStyle === undefined ? 'track' : input.accountStyle,
      input.fundedEvalAccountId ?? null,
      input.provisioningError === undefined
        ? ORIGINAL_PROVISIONING_ERROR
        : input.provisioningError,
      input.provider === undefined ? 'volumetrica' : input.provider,
      input.externalAccountId ?? null,
      input.externalUserId ?? null,
      input.cycleStartedAt ?? null,
      input.splitBasisAt ?? null,
      CREATED_AT,
    ],
  )
  return loadAccount(input.id)
}

async function seedTrade(
  account: Account,
  suffix = 'trade',
): Promise<string> {
  const tradeId = `${PREFIX}${suffix}`
  await query(
    `INSERT INTO trades (
       id, account_id, volumetrica_account_id, symbol, side, quantity,
       entry_price, exit_price, pnl, commission, net_pnl,
       opened_at, closed_at, webhook_payload, created_at
     )
     VALUES (
       $1, $2, $3, 'ES', 'long', 1,
       5000, 5010, 500, 5, 495,
       '2026-07-02T01:00:00Z', '2026-07-02T01:05:00Z',
       $4::jsonb, NOW()
     )`,
    [
      tradeId,
      account.id,
      account.volumetricaAccountId,
      JSON.stringify({ fixture: tradeId }),
    ],
  )
  return tradeId
}

async function loadAccount(accountId: string): Promise<Account> {
  const account = await db.getAccountByIdStrict(accountId)
  if (!account) throw new Error(`missing account fixture ${accountId}`)
  return account
}

function freezeIdentity(account: Account): FrozenIdentity {
  return {
    accountId: account.id,
    expectedUserId: account.userId,
    expectedProvider: account.provider ?? null,
    expectedVolumetricaAccountId:
      account.volumetricaAccountId ?? null,
    expectedExternalAccountId: account.externalAccountId ?? null,
    expectedExternalUserId: account.externalUserId ?? null,
  }
}

function operationInput(
  account: Account,
  operation: 'cancel' | 'delete',
  overrides: Partial<PrepareInput> = {},
): PrepareInput {
  return {
    operation,
    account,
    identity: freezeIdentity(account),
    resolvedProvider: 'volumetrica',
    vendorAccountId: account.volumetricaAccountId,
    adminId: ADMIN_ID,
    adminEmail: ADMIN_EMAIL,
    reason: `${PREFIX}${operation}-reason`,
    force: false,
    vendorAction: operation === 'cancel' ? 'disable' : 'delete',
    localDispositionNote: operation === 'cancel'
      ? CANCEL_DISPOSITION
      : DELETE_DISPOSITION,
    ...overrides,
  }
}

function operationIdFrom(result: PrepareResult): string {
  if (result.kind !== 'prepared' && result.kind !== 'resume') {
    throw new Error(`expected prepared operation, received ${result.kind}`)
  }
  return result.operation.id
}

async function readOperation(operationId: string) {
  const selected = await query(
    `SELECT id, account_id, user_id, provider, operation,
            admin_user_id, admin_email, reason, force_requested,
            force_confirmed_by, force_confirmed_email, force_confirmed_at,
            vendor_override_confirmed_by,
            vendor_override_confirmed_email,
            vendor_override_confirmed_at,
            vendor_target, vendor_action, vendor_outcome,
            vendor_status_code, vendor_message, vendor_recorded_at,
            local_outcome, failure_code, trade_count,
            account_state_before, account_state_after,
            local_disposition_note, prepared_at, finalized_at, created_at
       FROM admin_account_destructive_operations
      WHERE id = $1`,
    [operationId],
  )
  if (!selected.rows[0]) {
    throw new Error(`missing destructive operation ${operationId}`)
  }
  return selected.rows[0]
}

async function readOperationsForAccount(accountId: string) {
  const selected = await query(
    `SELECT *
       FROM admin_account_destructive_operations
      WHERE account_id = $1
      ORDER BY created_at, id`,
    [accountId],
  )
  return selected.rows
}

async function readAdminAudits(accountId: string) {
  const selected = await query(
    `SELECT id, source, entity_id, entity_type, status_before, status_after,
            payload, processed, created_at
       FROM webhook_logs
      WHERE entity_id = $1
        AND source IN (
          'admin-cancel-account',
          'admin-delete-tombstone'
        )
      ORDER BY created_at, id`,
    [accountId],
  )
  return selected.rows
}

async function readRawAccount(accountId: string) {
  const selected = await query(
    `SELECT id, user_id, provider, volumetrica_account_id,
            external_account_id, external_user_id, account_type,
            account_size, status, billing_style, account_style,
            funded_eval_account_id, provisioning_error, cycle_started_at,
            split_basis_at, created_at, updated_at
       FROM accounts
      WHERE id = $1`,
    [accountId],
  )
  if (!selected.rows[0]) {
    throw new Error(`missing raw account ${accountId}`)
  }
  return selected.rows[0]
}

type AuditFailureTarget = 'lifetime' | 'webhook'

async function installAuditFailureTrigger(
  target: AuditFailureTarget,
): Promise<string> {
  const lifetime = target === 'lifetime'
  const trigger = lifetime
    ? LIFETIME_AUDIT_TRIGGER
    : WEBHOOK_AUDIT_TRIGGER
  const triggerFunction = lifetime
    ? LIFETIME_AUDIT_TRIGGER_FUNCTION
    : WEBHOOK_AUDIT_TRIGGER_FUNCTION
  const errorMessage =
    `forced ${target} admin Vol operation audit failure`

  if (lifetime) {
    await query(
      `CREATE FUNCTION public.${triggerFunction}()
       RETURNS trigger
       LANGUAGE plpgsql
       AS $function$
       BEGIN
         IF NEW.account_id LIKE '${PREFIX}%'
            AND OLD.local_outcome = 'pending'
            AND NEW.local_outcome = 'applied' THEN
           RAISE EXCEPTION '${errorMessage}';
         END IF;
         RETURN NEW;
       END
       $function$`,
    )
    await query(
      `CREATE TRIGGER ${trigger}
       BEFORE UPDATE ON admin_account_destructive_operations
       FOR EACH ROW
       EXECUTE FUNCTION public.${triggerFunction}()`,
    )
  } else {
    await query(
      `CREATE FUNCTION public.${triggerFunction}()
       RETURNS trigger
       LANGUAGE plpgsql
       AS $function$
       BEGIN
         IF NEW.entity_id LIKE '${PREFIX}%'
            AND NEW.source IN (
              'admin-cancel-account',
              'admin-delete-tombstone'
            ) THEN
           RAISE EXCEPTION '${errorMessage}';
         END IF;
         RETURN NEW;
       END
       $function$`,
    )
    await query(
      `CREATE TRIGGER ${trigger}
       BEFORE INSERT ON webhook_logs
       FOR EACH ROW
       EXECUTE FUNCTION public.${triggerFunction}()`,
    )
  }
  return errorMessage
}

const describePg = enabled ? describe : describe.skip

describePg('exact Vol admin account mutations on PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    db = await import('@/lib/db')
    await db.ensureSchemaStrict()
    destructive =
      await import('@/lib/admin-account-destructive-operations')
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
    pgTypes.setTypeParser(1114, 'text', originalTimestampParser)
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL
    else process.env.POSTGRES_URL = originalPostgresUrl
    if (originalNonPoolingUrl === undefined) {
      delete process.env.POSTGRES_URL_NON_POOLING
    } else {
      process.env.POSTGRES_URL_NON_POOLING = originalNonPoolingUrl
    }
  })

  it('cancels the exact account and commits lifetime and webhook evidence', async () => {
    const accountId = `${PREFIX}cancel-happy`
    const account = await seedAccount({ id: accountId })
    const input = operationInput(account, 'cancel')

    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(input)
    expect(prepared).toMatchObject({
      kind: 'prepared',
      operation: {
        accountId,
        operation: 'cancel',
        vendorTarget: account.volumetricaAccountId,
        vendorAction: 'disable',
        vendorOutcome: 'pending',
        localOutcome: 'pending',
        forceRequested: false,
      },
    })
    const operationId = operationIdFrom(prepared)

    const vendorResult =
      destructive.classifyAdminAccountVendorResult('cancel', {
        success: true,
        statusCode: 200,
        message: 'Volumetrica account disabled',
      })
    const recorded =
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: vendorResult,
      })
    expect(recorded).toMatchObject({
      id: operationId,
      vendorOutcome: 'succeeded',
      vendorStatusCode: 200,
      vendorMessage: 'Volumetrica account disabled',
      localOutcome: 'pending',
    })

    const finalized =
      await destructive.finalizeExactAdminAccountOperationStrict(
        operationId,
      )
    expect(finalized).toEqual({
      kind: 'applied',
      operationId,
      replay: false,
      account: {
        id: accountId,
        userId: USER_ID,
        status: 'cancelled',
        provider: 'volumetrica',
        volumetricaAccountId: account.volumetricaAccountId,
        externalAccountId: null,
        externalUserId: null,
        provisioningError: CANCEL_DISPOSITION,
      },
    })

    const raw = await readRawAccount(accountId)
    expect(raw).toMatchObject({
      id: accountId,
      user_id: USER_ID,
      provider: 'volumetrica',
      volumetrica_account_id: account.volumetricaAccountId,
      external_account_id: null,
      external_user_id: null,
      status: 'cancelled',
      provisioning_error: CANCEL_DISPOSITION,
    })

    const lifetime = await readOperation(operationId)
    expect(lifetime).toMatchObject({
      id: operationId,
      account_id: accountId,
      user_id: USER_ID,
      provider: 'volumetrica',
      operation: 'cancel',
      admin_user_id: ADMIN_ID,
      admin_email: ADMIN_EMAIL,
      reason: `${PREFIX}cancel-reason`,
      force_requested: false,
      vendor_target: account.volumetricaAccountId,
      vendor_action: 'disable',
      vendor_outcome: 'succeeded',
      vendor_status_code: 200,
      vendor_message: 'Volumetrica account disabled',
      local_outcome: 'applied',
      failure_code: null,
      trade_count: 0,
      local_disposition_note: CANCEL_DISPOSITION,
      account_state_before: {
        id: accountId,
        userId: USER_ID,
        provider: 'volumetrica',
        volumetricaAccountId: account.volumetricaAccountId,
        externalAccountId: null,
        externalUserId: null,
        status: 'active',
        accountType: 'evaluation',
        accountSize: 50_000,
        billingStyle: 'standard',
        accountStyle: 'track',
        fundedEvalAccountId: null,
        provisioningError: ORIGINAL_PROVISIONING_ERROR,
        cycleStartedAt: null,
        splitBasisAt: null,
        createdAt: CREATED_AT,
      },
      account_state_after: {
        id: accountId,
        status: 'cancelled',
        provisioningError: CANCEL_DISPOSITION,
      },
    })
    expect(lifetime.vendor_recorded_at).not.toBeNull()
    expect(lifetime.finalized_at).not.toBeNull()

    const audits = await readAdminAudits(accountId)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      id: operationId,
      source: 'admin-cancel-account',
      entity_id: accountId,
      entity_type: 'account',
      status_before: 'active',
      status_after: 'cancelled',
      processed: true,
      payload: {
        operationId,
        operation: 'cancel',
        provider: 'volumetrica',
        vendorTarget: account.volumetricaAccountId,
        vendorAction: 'disable',
        vendorOutcome: 'succeeded',
        vendorStatusCode: 200,
        vendorMessage: 'Volumetrica account disabled',
        forced: false,
        admin: ADMIN_EMAIL,
        adminId: ADMIN_ID,
        reason: `${PREFIX}cancel-reason`,
        accountType: 'evaluation',
        accountSize: 50_000,
        tradeCount: 0,
        disposition: CANCEL_DISPOSITION,
      },
    })

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      operationId,
      replay: true,
    })
    expect(await readAdminAudits(accountId)).toHaveLength(1)
  })

  it('matches and cancels a clean legacy NULL-provider Vol account', async () => {
    const accountId = `${PREFIX}legacy-null`
    const account = await seedAccount({
      id: accountId,
      provider: null,
    })
    expect(account.provider).toBeNull()

    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel'),
      )
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'succeeded',
        statusCode: 204,
        message: 'disabled',
      },
    })

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      replay: false,
      account: {
        id: accountId,
        provider: null,
        status: 'cancelled',
      },
    })

    const raw = await readRawAccount(accountId)
    const lifetime = await readOperation(operationId)
    const audits = await readAdminAudits(accountId)
    expect(raw.provider).toBeNull()
    expect(raw.status).toBe('cancelled')
    expect(lifetime.provider).toBe('volumetrica')
    expect(lifetime.account_state_before.provider).toBeNull()
    expect(lifetime.account_state_after.provider).toBeNull()
    expect(audits).toHaveLength(1)
    expect(audits[0].payload.provider).toBe('volumetrica')
  })

  it('requires force before cancelling a traded active funded account', async () => {
    const accountId = `${PREFIX}force-guard`
    const account = await seedAccount({
      id: accountId,
      accountType: 'funded',
      status: 'active',
      fundedEvalAccountId: `${PREFIX}force-eval`,
    })
    const tradeId = await seedTrade(account, 'force-trade')

    const guarded =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel'),
      )
    expect(guarded).toEqual({
      kind: 'requires_force',
      tradeCount: 1,
    })
    expect(await readOperationsForAccount(accountId)).toHaveLength(0)
    expect((await readRawAccount(accountId)).status).toBe('active')

    const forced =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel', { force: true }),
      )
    const operationId = operationIdFrom(forced)
    expect(forced).toMatchObject({
      kind: 'prepared',
      operation: {
        forceRequested: true,
        vendorOutcome: 'pending',
      },
    })
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'succeeded',
        statusCode: 200,
        message: 'disabled after force confirmation',
      },
    })
    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      replay: false,
      account: { id: accountId, status: 'cancelled' },
    })

    const lifetime = await readOperation(operationId)
    expect(lifetime).toMatchObject({
      force_requested: true,
      force_confirmed_by: ADMIN_ID,
      force_confirmed_email: ADMIN_EMAIL,
      vendor_override_confirmed_by: null,
      vendor_override_confirmed_email: null,
      trade_count: 1,
      local_outcome: 'applied',
    })
    expect(lifetime.force_confirmed_at).not.toBeNull()
    expect(lifetime.vendor_override_confirmed_at).toBeNull()
    const preservedTrade = await query(
      'SELECT id FROM trades WHERE id = $1 AND account_id = $2',
      [tradeId, accountId],
    )
    expect(preservedTrade.rows).toHaveLength(1)
  })

  it('requires a post-outcome confirmation before overriding an ambiguous disable', async () => {
    const accountId = `${PREFIX}ambiguous-force`
    const account = await seedAccount({
      id: accountId,
      accountType: 'funded',
      status: 'active',
      fundedEvalAccountId: `${PREFIX}ambiguous-force-eval`,
    })
    await seedTrade(account, 'ambiguous-force-trade')

    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel', { force: true }),
      )
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'ambiguous',
        statusCode: 503,
        message: 'vendor may have disabled the account',
      },
    })

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'requires_force',
      operationId,
      reason: 'vendor_ambiguous',
      vendorOutcome: 'ambiguous',
    })
    expect((await readRawAccount(accountId)).status).toBe('active')
    let lifetime = await readOperation(operationId)
    expect(lifetime).toMatchObject({
      force_requested: true,
      vendor_override_confirmed_by: null,
      vendor_override_confirmed_email: null,
      vendor_override_confirmed_at: null,
      vendor_outcome: 'ambiguous',
      local_outcome: 'pending',
    })

    const resumed =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel', { force: true }),
      )
    expect(resumed).toMatchObject({
      kind: 'resume',
      operation: {
        id: operationId,
        vendorOutcome: 'ambiguous',
        forceRequested: true,
        vendorOutcomeOverrideConfirmed: true,
      },
    })
    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      operationId,
      account: { id: accountId, status: 'cancelled' },
    })
    lifetime = await readOperation(operationId)
    expect(lifetime).toMatchObject({
      vendor_override_confirmed_by: ADMIN_ID,
      vendor_override_confirmed_email: ADMIN_EMAIL,
      vendor_outcome: 'ambiguous',
      local_outcome: 'applied',
    })
    expect(lifetime.vendor_override_confirmed_at).not.toBeNull()
  })

  it('never overrides a conclusive disable rejection from an initial forced request', async () => {
    const accountId = `${PREFIX}forced-rejection`
    const account = await seedAccount({
      id: accountId,
      accountType: 'funded',
      status: 'active',
      fundedEvalAccountId: `${PREFIX}forced-rejection-eval`,
    })
    await seedTrade(account, 'forced-rejection-trade')

    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel', { force: true }),
      )
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'failed',
        statusCode: 409,
        message: 'vendor refused disable',
      },
    })

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toEqual({
      kind: 'vendor_rejected',
      operationId,
      vendorOutcome: 'failed',
    })
    expect((await readRawAccount(accountId)).status).toBe('active')
    await expect(readOperation(operationId)).resolves.toMatchObject({
      force_requested: true,
      vendor_outcome: 'failed',
      local_outcome: 'rejected',
      failure_code: 'vendor_disable_rejected',
    })
  })

  it('rejects a normalized duplicate Vol target without creating authority', async () => {
    const accountId = `${PREFIX}duplicate-owner`
    const vendorTarget = `${PREFIX}DUPLICATE-VOL`
    const account = await seedAccount({
      id: accountId,
      volumetricaAccountId: vendorTarget,
    })
    await seedAccount({
      id: `${PREFIX}duplicate-other`,
      userId: OTHER_USER_ID,
      volumetricaAccountId: ` ${vendorTarget.toLowerCase()} `,
    })

    const result =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel'),
      )

    expect(result).toEqual({
      kind: 'identity_conflict',
      code: 'vendor_target_ambiguous',
    })
    expect(await readOperationsForAccount(accountId)).toHaveLength(0)
    expect((await readRawAccount(accountId)).status).toBe('active')
    expect(await readAdminAudits(accountId)).toHaveLength(0)
  })

  it('serializes two prepares to one durable operation', async () => {
    const accountId = `${PREFIX}two-prepares`
    const account = await seedAccount({ id: accountId })
    const input = operationInput(account, 'cancel')

    const results = await Promise.all([
      destructive.prepareExactAdminAccountOperationStrict(input),
      destructive.prepareExactAdminAccountOperationStrict(input),
    ])

    expect(results.map(result => result.kind).sort()).toEqual([
      'operation_in_progress',
      'prepared',
    ])
    const prepared = results.find(result => result.kind === 'prepared')
    const inProgress = results.find(
      result => result.kind === 'operation_in_progress',
    )
    if (!prepared || prepared.kind !== 'prepared') {
      throw new Error('concurrent prepare did not produce an owner')
    }
    if (!inProgress || inProgress.kind !== 'operation_in_progress') {
      throw new Error('concurrent prepare did not observe the owner')
    }
    expect(inProgress.operationId).toBe(prepared.operation.id)
    const rows = await readOperationsForAccount(accountId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: prepared.operation.id,
      vendor_outcome: 'pending',
      local_outcome: 'pending',
    })
  })

  it('persists one vendor result and resumes without another vendor call', async () => {
    const accountId = `${PREFIX}vendor-resume`
    const account = await seedAccount({ id: accountId })
    const input = operationInput(account, 'cancel')
    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(input)
    const operationId = operationIdFrom(prepared)
    const vendorResult = {
      outcome: 'succeeded' as const,
      statusCode: 202,
      message: 'accepted and disabled',
    }

    const firstRecord =
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: vendorResult,
      })
    const idempotentRecord =
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: vendorResult,
      })
    expect(idempotentRecord).toEqual(firstRecord)

    const resumed =
      await destructive.prepareExactAdminAccountOperationStrict(input)
    expect(resumed).toMatchObject({
      kind: 'resume',
      operation: {
        id: operationId,
        vendorOutcome: 'succeeded',
        vendorStatusCode: 202,
        vendorMessage: 'accepted and disabled',
        localOutcome: 'pending',
      },
    })
    await expect(
      destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: {
          outcome: 'failed',
          statusCode: 409,
          message: 'conflicting replay',
        },
      }),
    ).rejects.toThrow('admin_account_vendor_outcome_already_recorded')

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      replay: false,
      account: { id: accountId, status: 'cancelled' },
    })
    expect(await readAdminAudits(accountId)).toHaveLength(1)
  })

  it.each([
    {
      label: 'successful delete',
      suffix: 'delete-success',
      response: {
        success: true,
        statusCode: 204,
        message: 'deleted',
      },
      expectedVendorOutcome: 'succeeded',
    },
    {
      label: 'vendor 404',
      suffix: 'delete-absent',
      response: {
        success: false,
        statusCode: 404,
        message: 'already gone',
      },
      expectedVendorOutcome: 'already_absent',
    },
  ])(
    'turns $label into a tombstone while preserving child evidence',
    async ({ suffix, response, expectedVendorOutcome }) => {
      const accountId = `${PREFIX}${suffix}`
      const account = await seedAccount({
        id: accountId,
        accountType: 'funded',
        status: 'disabled',
        fundedEvalAccountId: `${PREFIX}${suffix}-eval`,
      })
      const tradeId = await seedTrade(account, `${suffix}-trade`)
      const prepared =
        await destructive.prepareExactAdminAccountOperationStrict(
          operationInput(account, 'delete', { force: true }),
        )
      const operationId = operationIdFrom(prepared)
      const vendorResult =
        destructive.classifyAdminAccountVendorResult('delete', response)
      expect(vendorResult.outcome).toBe(expectedVendorOutcome)
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: vendorResult,
      })

      await expect(
        destructive.finalizeExactAdminAccountOperationStrict(operationId),
      ).resolves.toMatchObject({
        kind: 'applied',
        replay: false,
        account: {
          id: accountId,
          status: 'cancelled',
          provisioningError: DELETE_DISPOSITION,
        },
      })

      const raw = await readRawAccount(accountId)
      expect(raw).toMatchObject({
        id: accountId,
        status: 'cancelled',
        provisioning_error: DELETE_DISPOSITION,
      })
      const preservedTrade = await query(
        `SELECT id, account_id, volumetrica_account_id, webhook_payload
           FROM trades
          WHERE id = $1`,
        [tradeId],
      )
      expect(preservedTrade.rows).toHaveLength(1)
      expect(preservedTrade.rows[0]).toMatchObject({
        id: tradeId,
        account_id: accountId,
        volumetrica_account_id: account.volumetricaAccountId,
        webhook_payload: { fixture: tradeId },
      })

      const lifetime = await readOperation(operationId)
      expect(lifetime).toMatchObject({
        operation: 'delete',
        vendor_action: 'delete',
        vendor_outcome: expectedVendorOutcome,
        local_outcome: 'applied',
        trade_count: 1,
        account_state_before: {
          id: accountId,
          status: 'disabled',
        },
        account_state_after: {
          id: accountId,
          status: 'cancelled',
        },
      })
      const audits = await readAdminAudits(accountId)
      expect(audits).toHaveLength(1)
      expect(audits[0]).toMatchObject({
        id: operationId,
        source: 'admin-delete-tombstone',
        status_before: 'disabled',
        status_after: 'cancelled',
        payload: {
          operation: 'delete',
          vendorOutcome: expectedVendorOutcome,
          forced: true,
          tradeCount: 1,
          disposition: DELETE_DISPOSITION,
        },
      })
    },
  )

  it.each([
    {
      label: 'conclusive 4xx',
      suffix: 'delete-4xx',
      response: {
        success: false,
        statusCode: 422,
        message: 'delete refused',
      },
      thrown: false,
      expectedVendorOutcome: 'failed',
      expectedLocalOutcome: 'rejected',
      expectedFailureCode: 'vendor_delete_rejected',
      expectedFinalKind: 'vendor_rejected',
    },
    {
      label: 'ambiguous 5xx',
      suffix: 'delete-5xx',
      response: {
        success: false,
        statusCode: 503,
        message: 'upstream unavailable after request',
      },
      thrown: false,
      expectedVendorOutcome: 'ambiguous',
      expectedLocalOutcome: 'needs_review',
      expectedFailureCode: 'vendor_delete_ambiguous',
      expectedFinalKind: 'needs_review',
    },
    {
      label: 'ambiguous HTTP timeout',
      suffix: 'delete-408',
      response: {
        success: false,
        statusCode: 408,
        message: 'request timed out after upstream dispatch',
      },
      thrown: false,
      expectedVendorOutcome: 'ambiguous',
      expectedLocalOutcome: 'needs_review',
      expectedFailureCode: 'vendor_delete_ambiguous',
      expectedFinalKind: 'needs_review',
    },
    {
      label: 'ambiguous thrown error',
      suffix: 'delete-throw',
      response: null,
      thrown: true,
      expectedVendorOutcome: 'ambiguous',
      expectedLocalOutcome: 'needs_review',
      expectedFailureCode: 'vendor_delete_ambiguous',
      expectedFinalKind: 'needs_review',
    },
  ])(
    'retains the local account and emits no projection after $label',
    async ({
      suffix,
      response,
      thrown,
      expectedVendorOutcome,
      expectedLocalOutcome,
      expectedFailureCode,
      expectedFinalKind,
    }) => {
      const accountId = `${PREFIX}${suffix}`
      const account = await seedAccount({
        id: accountId,
        status: 'disabled',
      })
      const prepared =
        await destructive.prepareExactAdminAccountOperationStrict(
          operationInput(account, 'delete'),
        )
      const operationId = operationIdFrom(prepared)
      const vendorResult = thrown
        ? destructive.classifyAdminAccountVendorError(
            new Error('socket ended after delete submission'),
          )
        : destructive.classifyAdminAccountVendorResult(
            'delete',
            response,
          )
      expect(vendorResult.outcome).toBe(expectedVendorOutcome)
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: vendorResult,
      })

      const finalized =
        await destructive.finalizeExactAdminAccountOperationStrict(
          operationId,
        )
      expect(finalized.kind).toBe(expectedFinalKind)

      const raw = await readRawAccount(accountId)
      expect(raw).toMatchObject({
        id: accountId,
        status: 'disabled',
        provisioning_error: ORIGINAL_PROVISIONING_ERROR,
      })
      const lifetime = await readOperation(operationId)
      expect(lifetime).toMatchObject({
        vendor_outcome: expectedVendorOutcome,
        local_outcome: expectedLocalOutcome,
        failure_code: expectedFailureCode,
        account_state_after: null,
      })
      expect(lifetime.finalized_at).not.toBeNull()
      expect(await readAdminAudits(accountId)).toHaveLength(0)
    },
  )

  it('records post-vendor conflict when the local account is deleted', async () => {
    const accountId = `${PREFIX}drift-deleted`
    const account = await seedAccount({ id: accountId })
    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel'),
      )
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'succeeded',
        statusCode: 200,
        message: 'vendor mutation committed',
      },
    })
    await query('DELETE FROM accounts WHERE id = $1', [accountId])

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toEqual({
      kind: 'identity_conflict',
      operationId,
      afterVendor: true,
    })
    const remaining = await query(
      'SELECT 1 FROM accounts WHERE id = $1',
      [accountId],
    )
    expect(remaining.rows).toHaveLength(0)
    await expect(readOperation(operationId)).resolves.toMatchObject({
      vendor_outcome: 'succeeded',
      local_outcome: 'conflict_after_vendor',
      failure_code: 'account_identity_changed_before_local_tombstone',
      account_state_after: null,
    })
    expect(await readAdminAudits(accountId)).toHaveLength(0)
  })

  it('rechecks a trade inserted after vendor success and force-resumes without another vendor result', async () => {
    const accountId = `${PREFIX}trade-after-vendor`
    const account = await seedAccount({
      id: accountId,
      accountType: 'funded',
      status: 'active',
      fundedEvalAccountId: `${PREFIX}trade-after-vendor-eval`,
    })
    const input = operationInput(account, 'cancel')
    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(input)
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'succeeded',
        statusCode: 200,
        message: 'vendor disabled before late trade evidence',
      },
    })
    await seedTrade(account, 'late-trade')

    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toEqual({
      kind: 'requires_force',
      operationId,
      reason: 'trade_guard',
      tradeCount: 1,
      vendorOutcome: 'succeeded',
    })
    expect((await readRawAccount(accountId)).status).toBe('active')
    await expect(readOperation(operationId)).resolves.toMatchObject({
      vendor_outcome: 'succeeded',
      local_outcome: 'pending',
      trade_count: 1,
      force_requested: false,
    })

    const resumed =
      await destructive.prepareExactAdminAccountOperationStrict({
        ...input,
        force: true,
      })
    expect(resumed).toMatchObject({
      kind: 'resume',
      operation: {
        id: operationId,
        vendorOutcome: 'succeeded',
        forceRequested: true,
        vendorOutcomeOverrideConfirmed: false,
      },
    })
    await expect(
      destructive.finalizeExactAdminAccountOperationStrict(operationId),
    ).resolves.toMatchObject({
      kind: 'applied',
      operationId,
      account: { id: accountId, status: 'cancelled' },
    })
    await expect(readOperation(operationId)).resolves.toMatchObject({
      vendor_outcome: 'succeeded',
      local_outcome: 'applied',
      force_requested: true,
      force_confirmed_by: ADMIN_ID,
      force_confirmed_email: ADMIN_EMAIL,
      vendor_override_confirmed_at: null,
    })
  })

  it('allows only one open claim for concurrent normalized vendor targets', async () => {
    const target = `${PREFIX}CONCURRENT-TARGET`
    const state = JSON.stringify({ fixture: 'normalized-target-race' })
    const insert = (
      id: string,
      accountId: string,
      vendorTarget: string,
    ) => query(
      `INSERT INTO admin_account_destructive_operations (
         id, account_id, user_id, provider, operation,
         admin_user_id, admin_email, reason, force_requested,
         vendor_target, vendor_action, vendor_outcome, local_outcome,
         account_state_before, local_disposition_note
       )
       VALUES (
         $1, $2, $3, 'volumetrica', 'cancel',
         $4, $5, 'normalized target race', FALSE,
         $6, 'disable', 'pending', 'pending',
         $7::jsonb, 'race fixture'
       )`,
      [
        id,
        accountId,
        USER_ID,
        ADMIN_ID,
        ADMIN_EMAIL,
        vendorTarget,
        state,
      ],
    )
    const results = await Promise.allSettled([
      insert(
        `${PREFIX}target-race-op-a`,
        `${PREFIX}target-race-account-a`,
        target,
      ),
      insert(
        `${PREFIX}target-race-op-b`,
        `${PREFIX}target-race-account-b`,
        target.toLowerCase(),
      ),
    ])

    expect(results.filter(result => result.status === 'fulfilled'))
      .toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    expect((rejected as PromiseRejectedResult).reason?.code).toBe('23505')
    const open = await query(
      `SELECT id
         FROM admin_account_destructive_operations
        WHERE LOWER(BTRIM(vendor_target)) = LOWER(BTRIM($1))
          AND local_outcome = 'pending'`,
      [target],
    )
    expect(open.rows).toHaveLength(1)
  })

  it('waits behind a held TradeSea reattribution and preserves the winning row', async () => {
    const accountId = `${PREFIX}held-tradesea-flip`
    const account = await seedAccount({ id: accountId })
    const prepared =
      await destructive.prepareExactAdminAccountOperationStrict(
        operationInput(account, 'cancel'),
      )
    const operationId = operationIdFrom(prepared)
    await destructive.recordAdminAccountVendorOutcomeStrict({
      operationId,
      result: {
        outcome: 'succeeded',
        statusCode: 200,
        message: 'vendor disable committed',
      },
    })

    const driftClient = await applicationPool!.connect()
    let transactionOpen = false
    try {
      await driftClient.query('BEGIN')
      transactionOpen = true
      await driftClient.query(
        `UPDATE accounts
            SET provider = 'tradesea',
                volumetrica_account_id = $2,
                external_account_id = $3,
                external_user_id = $4,
                updated_at = NOW()
          WHERE id = $1`,
        [
          accountId,
          `tradesea:${PREFIX}held-red0001`,
          `${PREFIX}held-red0001`,
          `${PREFIX}held-rithmic-user`,
        ],
      )
      const finalizing =
        destructive.finalizeExactAdminAccountOperationStrict(operationId)
      await waitForFinalizerRowLock()
      await driftClient.query('COMMIT')
      transactionOpen = false

      await expect(finalizing).resolves.toEqual({
        kind: 'identity_conflict',
        operationId,
        afterVendor: true,
      })
    } finally {
      if (transactionOpen) await driftClient.query('ROLLBACK')
      driftClient.release()
    }

    expect(await readRawAccount(accountId)).toMatchObject({
      id: accountId,
      provider: 'tradesea',
      volumetrica_account_id:
        `tradesea:${PREFIX}held-red0001`,
      external_account_id: `${PREFIX}held-red0001`,
      external_user_id: `${PREFIX}held-rithmic-user`,
      status: 'active',
      provisioning_error: ORIGINAL_PROVISIONING_ERROR,
    })
    await expect(readOperation(operationId)).resolves.toMatchObject({
      vendor_outcome: 'succeeded',
      local_outcome: 'conflict_after_vendor',
      failure_code: 'account_identity_changed_before_local_tombstone',
    })
    expect(await readAdminAudits(accountId)).toHaveLength(0)
  })

  it.each([
    {
      label: 'owner',
      suffix: 'drift-owner',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET user_id = $2, updated_at = NOW()
            WHERE id = $1`,
          [accountId, OTHER_USER_ID],
        )
      },
      expected: {
        user_id: OTHER_USER_ID,
        status: 'active',
      },
    },
    {
      label: 'provider and external identity',
      suffix: 'drift-provider',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET provider = 'tradesea',
                  volumetrica_account_id = $2,
                  external_account_id = $3,
                  external_user_id = $4,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            accountId,
            `tradesea:${PREFIX}red0001`,
            `${PREFIX}red0001`,
            `${PREFIX}rithmic-user`,
          ],
        )
      },
      expected: {
        provider: 'tradesea',
        status: 'active',
        volumetrica_account_id: `tradesea:${PREFIX}red0001`,
        external_account_id: `${PREFIX}red0001`,
        external_user_id: `${PREFIX}rithmic-user`,
      },
    },
    {
      label: 'external account ID',
      suffix: 'drift-external-account',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET external_account_id = $2, updated_at = NOW()
            WHERE id = $1`,
          [accountId, `${PREFIX}foreign-account`],
        )
      },
      expected: {
        external_account_id: `${PREFIX}foreign-account`,
        status: 'active',
      },
    },
    {
      label: 'external user ID',
      suffix: 'drift-external-user',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET external_user_id = $2, updated_at = NOW()
            WHERE id = $1`,
          [accountId, `${PREFIX}foreign-user`],
        )
      },
      expected: {
        external_user_id: `${PREFIX}foreign-user`,
        status: 'active',
      },
    },
    {
      label: 'status',
      suffix: 'drift-status',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET status = 'failed', updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        status: 'failed',
      },
    },
    {
      label: 'account type',
      suffix: 'drift-type',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET account_type = 'funded', updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        account_type: 'funded',
        status: 'active',
      },
    },
    {
      label: 'account size',
      suffix: 'drift-size',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET account_size = 100000, updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        account_size: 100_000,
        status: 'active',
      },
    },
    {
      label: 'billing style',
      suffix: 'drift-billing',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET billing_style = 'activation', updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        billing_style: 'activation',
        status: 'active',
      },
    },
    {
      label: 'account style',
      suffix: 'drift-style',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET account_style = 'street', updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        account_style: 'street',
        status: 'active',
      },
    },
    {
      label: 'funded lineage',
      suffix: 'drift-lineage',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET funded_eval_account_id = $2, updated_at = NOW()
            WHERE id = $1`,
          [accountId, `${PREFIX}other-eval`],
        )
      },
      expected: {
        funded_eval_account_id: `${PREFIX}other-eval`,
        status: 'active',
      },
    },
    {
      label: 'provisioning disposition',
      suffix: 'drift-provisioning',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET provisioning_error = 'concurrent repair',
                  updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        provisioning_error: 'concurrent repair',
        status: 'active',
      },
    },
    {
      label: 'cycle anchor',
      suffix: 'drift-cycle',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET cycle_started_at = '2026-07-15T00:00:00.000Z',
                  updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        status: 'active',
      },
    },
    {
      label: 'split basis',
      suffix: 'drift-split',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET split_basis_at = '2026-07-16T00:00:00.000Z',
                  updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        status: 'active',
      },
    },
    {
      label: 'creation identity',
      suffix: 'drift-created',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET created_at = created_at + INTERVAL '1 second',
                  updated_at = NOW()
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        status: 'active',
      },
    },
    {
      label: 'row version',
      suffix: 'drift-updated',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET updated_at = updated_at + INTERVAL '1 second'
            WHERE id = $1`,
          [accountId],
        )
      },
      expected: {
        status: 'active',
      },
    },
    {
      label: 'vendor identity',
      suffix: 'drift-identity',
      mutate: async (accountId: string) => {
        await query(
          `UPDATE accounts
              SET volumetrica_account_id = $2, updated_at = NOW()
            WHERE id = $1`,
          [accountId, `${PREFIX}replacement-vol`],
        )
      },
      expected: {
        status: 'active',
        volumetrica_account_id: `${PREFIX}replacement-vol`,
      },
    },
  ])(
    'durably records a conflict when $label drifts after vendor success',
    async ({ suffix, mutate, expected }) => {
      const accountId = `${PREFIX}${suffix}`
      const account = await seedAccount({ id: accountId })
      const prepared =
        await destructive.prepareExactAdminAccountOperationStrict(
          operationInput(account, 'cancel'),
        )
      const operationId = operationIdFrom(prepared)
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: {
          outcome: 'succeeded',
          statusCode: 200,
          message: 'vendor mutation committed',
        },
      })
      await mutate(accountId)

      const finalized =
        await destructive.finalizeExactAdminAccountOperationStrict(
          operationId,
        )
      expect(finalized).toEqual({
        kind: 'identity_conflict',
        operationId,
        afterVendor: true,
      })
      expect(await readRawAccount(accountId)).toMatchObject({
        id: accountId,
        provisioning_error: ORIGINAL_PROVISIONING_ERROR,
        ...expected,
      })
      const lifetime = await readOperation(operationId)
      expect(lifetime).toMatchObject({
        vendor_outcome: 'succeeded',
        local_outcome: 'conflict_after_vendor',
        failure_code: 'account_identity_changed_before_local_tombstone',
        account_state_after: null,
      })
      expect(lifetime.finalized_at).not.toBeNull()
      expect(await readAdminAudits(accountId)).toHaveLength(0)

      await expect(
        destructive.finalizeExactAdminAccountOperationStrict(operationId),
      ).resolves.toEqual({
        kind: 'needs_review',
        operationId,
        code: 'conflict_after_vendor',
        vendorOutcome: 'succeeded',
      })
    },
  )

  it.each([
    ['lifetime', 'lifetime' as const],
    ['webhook', 'webhook' as const],
  ])(
    'rolls back the local tombstone when the %s write fails but retains the vendor outcome',
    async (_label, target) => {
      const accountId = `${PREFIX}rollback-${target}`
      const account = await seedAccount({ id: accountId })
      const prepared =
        await destructive.prepareExactAdminAccountOperationStrict(
          operationInput(account, 'cancel'),
        )
      const operationId = operationIdFrom(prepared)
      await destructive.recordAdminAccountVendorOutcomeStrict({
        operationId,
        result: {
          outcome: 'succeeded',
          statusCode: 200,
          message: 'vendor result must survive rollback',
        },
      })
      const errorMessage = await installAuditFailureTrigger(target)

      await expect(
        destructive.finalizeExactAdminAccountOperationStrict(operationId),
      ).rejects.toThrow(errorMessage)

      expect(await readRawAccount(accountId)).toMatchObject({
        id: accountId,
        status: 'active',
        provisioning_error: ORIGINAL_PROVISIONING_ERROR,
      })
      const survived = await readOperation(operationId)
      expect(survived).toMatchObject({
        vendor_outcome: 'succeeded',
        vendor_status_code: 200,
        vendor_message: 'vendor result must survive rollback',
        local_outcome: 'pending',
        failure_code: null,
        account_state_after: null,
        finalized_at: null,
      })
      expect(survived.vendor_recorded_at).not.toBeNull()
      expect(await readAdminAudits(accountId)).toHaveLength(0)

      await dropAuditFailureTriggers()
      await expect(
        destructive.finalizeExactAdminAccountOperationStrict(operationId),
      ).resolves.toMatchObject({
        kind: 'applied',
        replay: false,
        account: { id: accountId, status: 'cancelled' },
      })
      expect((await readOperation(operationId)).local_outcome)
        .toBe('applied')
      expect(await readAdminAudits(accountId)).toHaveLength(1)
    },
  )
})
