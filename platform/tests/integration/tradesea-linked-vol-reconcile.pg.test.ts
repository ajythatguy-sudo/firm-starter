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
import { PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'

const lifecycleMocks = vi.hoisted(() => ({
  ensureActive: vi.fn(),
  ensureInactive: vi.fn(),
}))

vi.doMock('@/lib/vol-subscription-lifecycle', () => ({
  ensureExactVolumetricaSubscriptionActive: lifecycleMocks.ensureActive,
  ensureExactVolumetricaSubscriptionInactive: lifecycleMocks.ensureInactive,
}))

const configuredUrl =
  process.env.TRADESEA_LINKED_VOL_TEST_PG_URL
  ?? process.env.PAYOUT_RACE_TEST_PG_URL

function isDisposableLocal(url: string): boolean {
  try {
    const parsed = new URL(url)
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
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
    'Linked Vol PG tests require localhost/127.0.0.1 and a bootstrap '
    + 'database whose name ends in _ci',
  )
}

const isolatedDatabaseName =
  `tradesea_linked_vol_${process.pid}_`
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
      application_name: 'tradesea_linked_vol_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 10,
      application_name: 'tradesea_linked_vol_integration',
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
const PREFIX = 'it-linked-vol-'
const USER_ID = `${PREFIX}user`
const OTHER_USER_ID = `${PREFIX}other-user`
const OWNER_VOL_ID = `${PREFIX}owner-vendor`
let providerProofContractActivatedAt: string | null = null

function triggerAdmissiblePayoutSnapshot(): Record<string, unknown> {
  if (!providerProofContractActivatedAt) {
    throw new Error('provider proof-contract fixture is not initialized')
  }
  return {
    provider: 'volumetrica',
    evidenceContractVersion: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    proofContractActivatedAt: providerProofContractActivatedAt,
    siblingAccountUniverse: {},
    payoutPaymentTerms: {},
  }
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
  const table = await query(
    `SELECT to_regclass('public.payout_requests') AS active,
            to_regclass('public.payout_requests_unavailable') AS unavailable`,
  )
  if (!table.rows[0]?.active && table.rows[0]?.unavailable) {
    await query(
      'ALTER TABLE payout_requests_unavailable RENAME TO payout_requests',
    )
  }
  await query(
    `DELETE FROM payout_requests
      WHERE id LIKE $1 OR account_id LIKE $1 OR user_id LIKE $1`,
    [`${PREFIX}%`],
  )
  await query(
    `DELETE FROM instasettle_orders
      WHERE id LIKE $1 OR user_id LIKE $1 OR email LIKE $1`,
    [`${PREFIX}%`],
  )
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

async function seedUsers(): Promise<void> {
  await query(
    `INSERT INTO users (
       id, email, password_hash, name, surname, volumetrica_user_id,
       kyc_status, kyc_provider, kyc_provider_id,
       created_at, updated_at
     )
     VALUES
       ($1, $2, 'x', 'Linked', 'Vol', $3,
        'approved', 'idenfy', $7, NOW(), NOW()),
       ($4, $5, 'x', 'Other', 'Owner', $6,
        'approved', 'idenfy', $8, NOW(), NOW())`,
    [
      USER_ID,
      `${PREFIX}user@example.test`,
      OWNER_VOL_ID,
      OTHER_USER_ID,
      `${PREFIX}other@example.test`,
      `${PREFIX}other-owner-vendor`,
      `${PREFIX}idenfy-user`,
      `${PREFIX}idenfy-other-user`,
    ],
  )
}

interface SeedAccount {
  id: string
  vendorId: string
  provider?: string | null
  userId?: string
  accountType?: string
  accountSize?: number
  status?: string
  externalAccountId?: string | null
  externalUserId?: string | null
  fundedEvalAccountId?: string | null
}

async function seedAccount(input: SeedAccount): Promise<void> {
  await query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, billing_style, account_style, funded_eval_account_id,
       provisioning_status, provider, external_account_id, external_user_id,
       split_basis_at, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, 'standard', 'track', $7,
       'completed', $8, $9, $10, NOW(), NOW(), NOW()
     )`,
    [
      input.id,
      input.userId ?? USER_ID,
      input.vendorId,
      input.accountType ?? 'evaluation',
      input.accountSize ?? 50_000,
      input.status ?? 'active',
      input.fundedEvalAccountId ?? null,
      input.provider === undefined ? 'volumetrica' : input.provider,
      input.externalAccountId ?? null,
      input.externalUserId ?? null,
    ],
  )
}

function identity(account: import('@/lib/db').Account) {
  return {
    accountId: account.id,
    expectedUserId: account.userId,
    expectedType: account.accountType,
    expectedSize: account.accountSize,
    expectedStatus: account.status,
    expectedProvider: account.provider ?? null,
    expectedVolumetricaAccountId: account.volumetricaAccountId,
    expectedExternalAccountId: account.externalAccountId ?? null,
    expectedExternalUserId: account.externalUserId ?? null,
    expectedFundedEvalAccountId: account.fundedEvalAccountId ?? null,
    expectedBillingStyle: account.billingStyle ?? null,
    expectedAccountStyle: account.accountStyle ?? null,
    expectedSplitBasisAt: account.splitBasisAt ?? null,
    expectedCursorAt: account.volAccountReconcileAt ?? null,
  }
}

async function selectOne(id: string) {
  const selected = await db.getLinkedAccountsForVolReconcile(500)
  const row = selected.find(account => account.id === id)
  if (!row) throw new Error(`selector did not return ${id}`)
  return row
}

async function admit(id: string) {
  const selected = await selectOne(id)
  const claimed = await db.claimLinkedVolReconcileVisitStrict(
    identity(selected),
  )
  if (!claimed) throw new Error(`visit claim did not return ${id}`)
  return claimed
}

function failureIdentity(account: import('@/lib/db').Account) {
  return {
    ...identity(account),
    expectedOwnerVolumetricaUserId: OWNER_VOL_ID,
  }
}

const describePg = enabled ? describe : describe.skip

describePg('linked Vol exact claims on PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    db = await import('@/lib/db')
    await db.ensureSchemaStrict()
    providerProofContractActivatedAt =
      await db.getPayoutProviderProofContractActivatedAt()
  }, 120_000)

  beforeEach(async () => {
    vi.clearAllMocks()
    lifecycleMocks.ensureActive.mockResolvedValue({
      changed: true,
      created: false,
    })
    lifecycleMocks.ensureInactive.mockResolvedValue({
      changed: true,
      absent: false,
    })
    await cleanFixtures()
    await seedUsers()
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

  it('selects only clean explicit and legacy Vol rows', async () => {
    await seedAccount({
      id: `${PREFIX}clean-explicit`,
      vendorId: `${PREFIX}vendor-explicit`,
    })
    await seedAccount({
      id: `${PREFIX}clean-legacy`,
      vendorId: `${PREFIX}vendor-legacy`,
      provider: null,
    })
    await seedAccount({
      id: `${PREFIX}tradesea-explicit`,
      vendorId: `${PREFIX}vendor-ts`,
      provider: 'tradesea',
      externalAccountId: 'TS-1',
      externalUserId: 'TS-U1',
    })
    await seedAccount({
      id: `${PREFIX}tradesea-sentinel`,
      vendorId: ' TradeSea : TS-2 ',
      provider: null,
      externalAccountId: 'TS-2',
    })
    await seedAccount({
      id: `${PREFIX}wealthcharts-sentinel`,
      vendorId: 'wealthcharts:WC-1',
      provider: null,
      externalAccountId: 'WC-1',
    })
    await seedAccount({
      id: `${PREFIX}external-user`,
      vendorId: `${PREFIX}vendor-external-user`,
      externalUserId: 'FOREIGN-U1',
    })
    await seedAccount({
      id: `${PREFIX}pending`,
      vendorId: `pending_deduped_${PREFIX}pending`,
    })
    await seedAccount({
      id: `${PREFIX}duplicate-clean`,
      vendorId: `${PREFIX}duplicate-vendor`,
    })
    await seedAccount({
      id: `${PREFIX}duplicate-spaced`,
      vendorId: ` ${PREFIX}duplicate-vendor `,
    })

    const selected = await db.getLinkedAccountsForVolReconcile(500)

    expect(selected.map(row => row.id).sort()).toEqual([
      `${PREFIX}clean-explicit`,
      `${PREFIX}clean-legacy`,
    ])
  })

  it('makes the cursor admission claim a single exact winner', async () => {
    const id = `${PREFIX}visit-race`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-visit-race` })
    const selected = await selectOne(id)
    const expected = identity(selected)

    const visits = await Promise.all([
      db.claimLinkedVolReconcileVisitStrict(expected),
      db.claimLinkedVolReconcileVisitStrict(expected),
    ])

    expect(visits.filter(Boolean)).toHaveLength(1)
    const persisted = await query(
      'SELECT vol_account_reconcile_at FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.vol_account_reconcile_at).toBeTruthy()
  })

  it('advances a pre-seeded same-millisecond cursor for one winner only', async () => {
    const id = `${PREFIX}visit-same-millisecond`
    await seedAccount({
      id,
      vendorId: `${PREFIX}vendor-visit-same-millisecond`,
    })
    const seeded = await query(
      `UPDATE accounts
          SET vol_account_reconcile_at =
                date_trunc('milliseconds', clock_timestamp())
        WHERE id = $1
      RETURNING vol_account_reconcile_at`,
      [id],
    )
    const selected = await selectOne(id)
    const expected = identity(selected)

    const visits = await Promise.all([
      db.claimLinkedVolReconcileVisitStrict(expected),
      db.claimLinkedVolReconcileVisitStrict(expected),
    ])

    expect(visits.filter(Boolean)).toHaveLength(1)
    const persisted = await query(
      'SELECT vol_account_reconcile_at FROM accounts WHERE id = $1',
      [id],
    )
    expect(
      new Date(persisted.rows[0].vol_account_reconcile_at).getTime(),
    ).toBeGreaterThan(
      new Date(seeded.rows[0].vol_account_reconcile_at).getTime(),
    )
  })

  it('does not stamp a candidate reattributed after selection', async () => {
    const id = `${PREFIX}visit-provider-drift`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-provider-drift` })
    const selected = await selectOne(id)
    await query(
      `UPDATE accounts
          SET provider = 'tradesea',
              external_account_id = 'TS-DRIFT',
              external_user_id = 'TS-U-DRIFT'
        WHERE id = $1`,
      [id],
    )

    const claimed = await db.claimLinkedVolReconcileVisitStrict(
      identity(selected),
    )

    expect(claimed).toBeNull()
    const persisted = await query(
      'SELECT vol_account_reconcile_at FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.vol_account_reconcile_at).toBeNull()
  })

  it('claims one exact failure and atomically counts processing payouts', async () => {
    const id = `${PREFIX}failure-clean`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-failure-clean` })
    const admitted = await admit(id)
    await query(
      `UPDATE users
          SET kyc_status = 'approved',
              kyc_provider = 'idenfy',
              kyc_provider_id = $2
        WHERE id = $1`,
      [USER_ID, `${PREFIX}kyc-processing`],
    )
    await query(
      `INSERT INTO payout_requests (
         id, user_id, account_id, amount, status, payment_method,
         payment_details, trade_data_snapshot, created_at, updated_at
       )
       VALUES (
         $1, $2, $3, 1000, 'processing', 'wise', '{}', $4::jsonb,
         NOW(), NOW()
       )`,
      [
        `${PREFIX}payout-processing`,
        USER_ID,
        id,
        JSON.stringify(triggerAdmissiblePayoutSnapshot()),
      ],
    )

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed).toMatchObject({
      account: {
        id,
        status: 'failed',
        provider: 'volumetrica',
      },
      inFlightPayoutCount: 1,
    })
    const retry = await query(
      `SELECT subscription_expires_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(retry.rows[0]?.subscription_expires_at).toBeTruthy()
    expect(
      new Date(retry.rows[0].subscription_expires_at).getTime(),
    ).toBeLessThan(Date.now())
  })

  it('makes an existing future expiry immediately due when failure refresh is pending', async () => {
    const id = `${PREFIX}failure-future-billing-retry`
    await seedAccount({
      id,
      vendorId: `${PREFIX}vendor-future-billing-retry`,
    })
    await query(
      `UPDATE users
          SET subscription_expires_at = NOW() + INTERVAL '20 days'
        WHERE id = $1`,
      [USER_ID],
    )
    const admitted = await admit(id)

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed?.account.status).toBe('failed')
    const owner = await query(
      'SELECT subscription_expires_at FROM users WHERE id = $1',
      [USER_ID],
    )
    expect(
      new Date(owner.rows[0].subscription_expires_at).getTime(),
    ).toBeLessThan(Date.now())
  })

  it('does not fail the account when exact owner retry-arm identity changed', async () => {
    const id = `${PREFIX}failure-owner-arm-drift`
    await seedAccount({
      id,
      vendorId: `${PREFIX}vendor-owner-arm-drift`,
    })
    const admitted = await admit(id)
    await query(
      `UPDATE users
          SET volumetrica_user_id = $2
        WHERE id = $1`,
      [USER_ID, `${PREFIX}owner-vendor-drifted`],
    )

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed).toBeNull()
    const persisted = await query(
      `SELECT account.status, owner.subscription_expires_at
         FROM accounts AS account
         JOIN users AS owner ON owner.id = account.user_id
        WHERE account.id = $1`,
      [id],
    )
    expect(persisted.rows[0]?.status).toBe('active')
    expect(persisted.rows[0]?.subscription_expires_at).toBeNull()
  })

  it('supports a clean legacy NULL-provider failure claim', async () => {
    const id = `${PREFIX}failure-legacy`
    await seedAccount({
      id,
      vendorId: `${PREFIX}vendor-failure-legacy`,
      provider: null,
    })
    const admitted = await admit(id)

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed?.account).toMatchObject({
      id,
      status: 'failed',
      provider: null,
    })
  })

  it('serializes concurrent identical failure claims to one winner', async () => {
    const id = `${PREFIX}failure-race`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-failure-race` })
    const admitted = await admit(id)
    const expected = failureIdentity(admitted)

    const claims = await Promise.all([
      db.claimExactLinkedVolFailureTransitionStrict(expected),
      db.claimExactLinkedVolFailureTransitionStrict(expected),
    ])

    expect(claims.filter(Boolean)).toHaveLength(1)
    const persisted = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.status).toBe('failed')
  })

  it('rearms a failure visit when the owner billing lock is busy', async () => {
    const id = `${PREFIX}failure-lock-rearm`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-failure-lock-rearm` })
    const admitted = await admit(id)
    const expected = failureIdentity(admitted)
    const lockHolder = await applicationPool!.connect()
    let transactionOpen = false

    try {
      await lockHolder.query('BEGIN')
      transactionOpen = true
      await lockHolder.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(
                  pg_catalog.hashtextextended(
                    'exact-vol-billing:' || $1::text,
                    0
                  )
                )`,
        [OWNER_VOL_ID],
      )

      await expect(
        db.claimExactLinkedVolFailureTransitionStrict(expected),
      ).resolves.toBeNull()
      await expect(
        db.rearmExactLinkedVolReconcileVisitStrict(expected),
      ).resolves.toBe(true)

      const rearmed = await query(
        `SELECT status, vol_account_reconcile_at
           FROM accounts
          WHERE id = $1`,
        [id],
      )
      expect(rearmed.rows[0]).toMatchObject({
        status: 'active',
        vol_account_reconcile_at: null,
      })

      await lockHolder.query('COMMIT')
      transactionOpen = false
    } finally {
      if (transactionOpen) {
        await lockHolder.query('ROLLBACK')
      }
      lockHolder.release()
    }

    const selectedAgain = await selectOne(id)
    expect(selectedAgain.volAccountReconcileAt).toBeNull()
    const admittedAgain = await db.claimLinkedVolReconcileVisitStrict(
      identity(selectedAgain),
    )
    expect(admittedAgain?.volAccountReconcileAt).toBeTruthy()
    await expect(
      db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admittedAgain!),
      ),
    ).resolves.toMatchObject({
      account: {
        id,
        status: 'failed',
      },
    })
  })

  it.each([
    ['provider', "provider = 'tradesea'"],
    ['vendor ID', "volumetrica_account_id = 'drifted-vendor-id'"],
    ['external account', "external_account_id = 'FOREIGN-A'"],
    ['external user', "external_user_id = 'FOREIGN-U'"],
    ['owner', `user_id = '${OTHER_USER_ID}'`],
    ['type', "account_type = 'funded'"],
    ['size', 'account_size = 25000'],
    ['status', "status = 'cancelled'"],
    ['lineage', `funded_eval_account_id = '${PREFIX}parent-drift'`],
  ])('refuses a failure after %s drift', async (_label, mutation) => {
    const id = `${PREFIX}failure-drift-${String(_label).replace(/\s/g, '-')}`
    await seedAccount({ id, vendorId: `${id}-vendor` })
    const admitted = await admit(id)
    await query(`UPDATE accounts SET ${mutation} WHERE id = $1`, [id])

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed).toBeNull()
    const persisted = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.status).not.toBe('failed')
  })

  it('refuses a failure when a whitespace-equivalent vendor owner appears', async () => {
    const id = `${PREFIX}failure-duplicate`
    const vendorId = `${PREFIX}vendor-failure-duplicate`
    await seedAccount({ id, vendorId })
    const admitted = await admit(id)
    await seedAccount({
      id: `${PREFIX}failure-duplicate-other`,
      vendorId: ` ${vendorId} `,
    })

    const claimed =
      await db.claimExactLinkedVolFailureTransitionStrict(
        failureIdentity(admitted),
      )

    expect(claimed).toBeNull()
    const persisted = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.status).toBe('active')
    const owner = await query(
      'SELECT subscription_expires_at FROM users WHERE id = $1',
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_expires_at).toBeNull()
  })

  it('rolls back the failure mutation when payout evidence is unreadable', async () => {
    const id = `${PREFIX}failure-payout-error`
    await seedAccount({ id, vendorId: `${PREFIX}vendor-payout-error` })
    const admitted = await admit(id)
    await query(
      'ALTER TABLE payout_requests RENAME TO payout_requests_unavailable',
    )
    try {
      await expect(
        db.claimExactLinkedVolFailureTransitionStrict(
          failureIdentity(admitted),
        ),
      ).rejects.toThrow(/payout_requests/)
    } finally {
      await query(
        'ALTER TABLE payout_requests_unavailable RENAME TO payout_requests',
      )
    }

    const persisted = await query(
      'SELECT status FROM accounts WHERE id = $1',
      [id],
    )
    expect(persisted.rows[0]?.status).toBe('active')
  })

  it('ignores live TradeSea inventory when expiring an old failed Vol seat', async () => {
    await seedAccount({
      id: `${PREFIX}billing-vol-old`,
      vendorId: `${PREFIX}billing-vol-old-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-vol-old`],
    )
    await seedAccount({
      id: `${PREFIX}billing-ts-live`,
      vendorId: 'tradesea:TS-BILLING-LIVE',
      provider: 'tradesea',
      externalAccountId: 'TS-BILLING-LIVE',
      externalUserId: 'TS-USER-LIVE',
      accountType: 'funded',
      status: 'active',
    })

    const refreshed =
      await db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      )

    expect(refreshed).toMatchObject({
      status: 'expired',
      deactivated: true,
      reactivated: false,
    })
    expect(lifecycleMocks.ensureInactive).toHaveBeenCalledWith(OWNER_VOL_ID)
    const owner = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_status).toBe('expired')
    expect(owner.rows[0]?.subscription_expires_at).toBeTruthy()
    expect(owner.rows[0]?.volumetrica_deactivated_at).toBeTruthy()

    lifecycleMocks.ensureInactive.mockClear()
    lifecycleMocks.ensureActive.mockClear()
    const generic = await db.refreshUserBillingState(USER_ID)

    expect(generic.status).toBe('expired')
    expect(generic.expiresAt).not.toBeNull()
    expect(lifecycleMocks.ensureActive).not.toHaveBeenCalled()
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('keeps a recent paid Vol order active while ignoring TradeSea orders', async () => {
    await seedAccount({
      id: `${PREFIX}billing-order-old`,
      vendorId: `${PREFIX}billing-order-old-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-order-old`],
    )
    await query(
      `INSERT INTO instasettle_orders (
         id, user_id, email, nonce, amount_usd, product_id, account_size,
         billing_style, address_in, status, payment_method,
         authnet_trans_id, provider, created_at, updated_at
       )
       VALUES
         ($1, $3, $4, 'nonce-vol', 100, '50k', '50k', 'standard',
          'address', 'completed', 'card', 'txn-vol', 'volumetrica',
          NOW(), NOW()),
         ($2, $3, $4, 'nonce-ts', 100, 'tradesea:50k', '50k',
          'standard', 'address', 'completed', 'card', 'txn-ts',
          'tradesea', NOW(), NOW())`,
      [
        `${PREFIX}order-vol-recent`,
        `${PREFIX}order-ts-recent`,
        USER_ID,
        `${PREFIX}user@example.test`,
      ],
    )

    const refreshed =
      await db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      )

    expect(refreshed.status).toBe('active')
    expect(refreshed.expiresAt?.getTime()).toBeGreaterThan(Date.now())
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('re-proves a legacy deactivation marker against the vendor', async () => {
    await seedAccount({
      id: `${PREFIX}billing-legacy-marker`,
      vendorId: `${PREFIX}billing-legacy-marker-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-legacy-marker`],
    )
    await query(
      `UPDATE users
          SET subscription_status = 'expired',
              subscription_expires_at = NOW() - INTERVAL '2 months',
              volumetrica_deactivated_at = NOW() - INTERVAL '1 month'
        WHERE id = $1`,
      [USER_ID],
    )

    const refreshed =
      await db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
        { verifyVendorState: 'inactive' },
      )

    expect(refreshed).toMatchObject({
      status: 'expired',
      deactivated: true,
    })
    expect(lifecycleMocks.ensureInactive).toHaveBeenCalledTimes(1)
    expect(lifecycleMocks.ensureInactive).toHaveBeenCalledWith(OWNER_VOL_ID)
  })

  it('does not lift an active owner hold during inactive-only verification', async () => {
    await seedAccount({
      id: `${PREFIX}billing-active-hold`,
      vendorId: `${PREFIX}billing-active-hold-vendor`,
      status: 'active',
      accountType: 'funded',
    })

    const refreshed =
      await db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
        { verifyVendorState: 'inactive' },
      )

    expect(refreshed.status).toBe('active')
    expect(lifecycleMocks.ensureActive).not.toHaveBeenCalled()
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('durably retries an unconfirmed post-inventory activation', async () => {
    await seedAccount({
      id: `${PREFIX}billing-active-retry`,
      vendorId: `${PREFIX}billing-active-retry-vendor`,
      status: 'active',
      accountType: 'funded',
    })
    lifecycleMocks.ensureActive
      .mockRejectedValueOnce(new Error('activation result unconfirmed'))
      .mockResolvedValueOnce({ changed: true, created: false })

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
        { verifyVendorState: 'active' },
      ),
    ).rejects.toThrow(/activation result unconfirmed/)

    const armed = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(armed.rows[0]?.subscription_status).toBe('active')
    expect(
      new Date(armed.rows[0]?.subscription_expires_at).getTime(),
    ).toBeLessThan(Date.now())
    expect(armed.rows[0]?.volumetrica_deactivated_at).toBeNull()

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
        { verifyVendorState: 'active' },
      ),
    ).resolves.toMatchObject({
      status: 'active',
      deactivated: false,
      reactivated: true,
    })
    expect(lifecycleMocks.ensureActive).toHaveBeenCalledTimes(2)
    const repaired = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(repaired.rows[0]?.subscription_status).toBe('active')
    expect(repaired.rows[0]?.subscription_expires_at).toBeNull()
    expect(repaired.rows[0]?.volumetrica_deactivated_at).toBeNull()
  })

  it.each([
    ['pending', {
      id: `${PREFIX}billing-pending`,
      vendorId: `pending_${PREFIX}billing-pending`,
    }],
    ['ambiguous', {
      id: `${PREFIX}billing-ambiguous`,
      vendorId: `${PREFIX}billing-ambiguous-vendor`,
      provider: 'future-provider',
    }],
  ])('blocks deactivation for %s maybe-Vol inventory', async (
    _label,
    unsafe,
  ) => {
    await seedAccount({
      id: `${PREFIX}billing-old-${_label}`,
      vendorId: `${PREFIX}billing-old-${_label}-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-old-${_label}`],
    )
    await seedAccount(unsafe)

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).rejects.toThrow(/billing inventory/)
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('blocks deactivation for a whitespace-equivalent duplicate Vol link', async () => {
    const vendorId = `${PREFIX}billing-duplicate-vendor`
    await seedAccount({
      id: `${PREFIX}billing-duplicate-owner`,
      vendorId,
      status: 'failed',
    })
    await seedAccount({
      id: `${PREFIX}billing-duplicate-other`,
      vendorId: ` ${vendorId} `,
      userId: OTHER_USER_ID,
    })

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).rejects.toThrow(/non-unique Volumetrica billing inventory/)
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('rejects a whitespace-equivalent duplicate Vol owner identity', async () => {
    await seedAccount({
      id: `${PREFIX}billing-duplicate-owner-id`,
      vendorId: `${PREFIX}billing-duplicate-owner-account`,
      status: 'failed',
    })
    await query(
      `UPDATE users
          SET volumetrica_user_id = $2
        WHERE id = $1`,
      [OTHER_USER_ID, ` ${OWNER_VOL_ID} `],
    )

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).rejects.toThrow(/owner identity changed/)
    expect(lifecycleMocks.ensureActive).not.toHaveBeenCalled()
    expect(lifecycleMocks.ensureInactive).not.toHaveBeenCalled()
  })

  it('persists retryable local expiry before a vendor failure', async () => {
    await seedAccount({
      id: `${PREFIX}billing-vendor-failure`,
      vendorId: `${PREFIX}billing-vendor-failure-id`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-vendor-failure`],
    )
    lifecycleMocks.ensureInactive.mockRejectedValue(
      new Error('vendor unavailable'),
    )

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).rejects.toThrow(/vendor unavailable/)
    const owner = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_status).toBe('expired')
    expect(owner.rows[0]?.subscription_expires_at).toBeTruthy()
    expect(owner.rows[0]?.volumetrica_deactivated_at).toBeNull()
  })

  it('compensates when new live Vol inventory appears during deactivation', async () => {
    await seedAccount({
      id: `${PREFIX}billing-race-old`,
      vendorId: `${PREFIX}billing-race-old-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-race-old`],
    )
    lifecycleMocks.ensureInactive.mockImplementationOnce(async () => {
      await seedAccount({
        id: `${PREFIX}billing-race-new`,
        vendorId: `${PREFIX}billing-race-new-vendor`,
        accountType: 'funded',
        status: 'active',
      })
      return { changed: true, absent: false }
    })

    const refreshed =
      await db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      )

    expect(refreshed).toMatchObject({
      status: 'active',
      expiresAt: null,
      reactivated: true,
      deactivated: false,
    })
    expect(lifecycleMocks.ensureActive).toHaveBeenCalledWith(OWNER_VOL_ID)
    const owner = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_status).toBe('active')
    expect(owner.rows[0]?.subscription_expires_at).toBeNull()
    expect(owner.rows[0]?.volumetrica_deactivated_at).toBeNull()
  })

  it('serializes concurrent strict refreshes and converges after the waiter runs', async () => {
    await seedAccount({
      id: `${PREFIX}billing-concurrent`,
      vendorId: `${PREFIX}billing-concurrent-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-concurrent`],
    )

    let releaseVendor!: () => void
    let enteredVendor!: () => void
    const vendorEntered = new Promise<void>(resolve => {
      enteredVendor = resolve
    })
    const vendorRelease = new Promise<void>(resolve => {
      releaseVendor = resolve
    })
    lifecycleMocks.ensureInactive.mockImplementationOnce(async () => {
      enteredVendor()
      await vendorRelease
      return { changed: true, absent: false }
    })

    const first = db.refreshExactVolumetricaBillingStateStrict(
      USER_ID,
      OWNER_VOL_ID,
    )
    await vendorEntered
    let secondSettled = false
    const second = db.refreshExactVolumetricaBillingStateStrict(
      USER_ID,
      OWNER_VOL_ID,
    ).finally(() => {
      secondSettled = true
    })

    await new Promise(resolve => setTimeout(resolve, 20))
    expect(secondSettled).toBe(false)
    releaseVendor()
    await expect(first).resolves.toMatchObject({
      status: 'expired',
      deactivated: true,
    })
    await expect(second).resolves.toMatchObject({
      status: 'expired',
      deactivated: true,
    })
    expect(lifecycleMocks.ensureInactive).toHaveBeenCalledTimes(1)
    expect(lifecycleMocks.ensureActive).not.toHaveBeenCalled()
    const owner = await query(
      `SELECT subscription_status, volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_status).toBe('expired')
    expect(owner.rows[0]?.volumetrica_deactivated_at).toBeTruthy()
  })

  it('lets a waiting purchase refresh repair inventory added during expiry alignment', async () => {
    await seedAccount({
      id: `${PREFIX}billing-wait-old`,
      vendorId: `${PREFIX}billing-wait-old-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-wait-old`],
    )

    let releaseVendor!: () => void
    let enteredVendor!: () => void
    const vendorEntered = new Promise<void>(resolve => {
      enteredVendor = resolve
    })
    const vendorRelease = new Promise<void>(resolve => {
      releaseVendor = resolve
    })
    lifecycleMocks.ensureInactive.mockImplementationOnce(async () => {
      enteredVendor()
      await vendorRelease
      return { changed: true, absent: false }
    })

    const expiry = db.refreshExactVolumetricaBillingStateStrict(
      USER_ID,
      OWNER_VOL_ID,
    )
    await vendorEntered
    await seedAccount({
      id: `${PREFIX}billing-wait-new`,
      vendorId: `${PREFIX}billing-wait-new-vendor`,
      accountType: 'funded',
      status: 'active',
    })
    let purchaseRefreshSettled = false
    const purchaseRefresh = db.refreshUserBillingState(USER_ID).finally(() => {
      purchaseRefreshSettled = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(purchaseRefreshSettled).toBe(false)

    releaseVendor()
    await expect(expiry).resolves.toMatchObject({
      status: 'active',
      deactivated: false,
    })
    await expect(purchaseRefresh).resolves.toMatchObject({
      status: 'active',
      expiresAt: null,
    })
    expect(lifecycleMocks.ensureActive).toHaveBeenCalled()
    const owner = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(owner.rows[0]?.subscription_status).toBe('active')
    expect(owner.rows[0]?.subscription_expires_at).toBeNull()
    expect(owner.rows[0]?.volumetrica_deactivated_at).toBeNull()
  })

  it('leaves an active+marker retry when compensation activation fails', async () => {
    await seedAccount({
      id: `${PREFIX}billing-compensate-fail-old`,
      vendorId: `${PREFIX}billing-compensate-fail-old-vendor`,
      status: 'failed',
    })
    await query(
      `UPDATE accounts
          SET created_at = NOW() - INTERVAL '3 months',
              updated_at = NOW() - INTERVAL '3 months'
        WHERE id = $1`,
      [`${PREFIX}billing-compensate-fail-old`],
    )
    lifecycleMocks.ensureInactive.mockImplementationOnce(async () => {
      await seedAccount({
        id: `${PREFIX}billing-compensate-fail-new`,
        vendorId: `${PREFIX}billing-compensate-fail-new-vendor`,
        accountType: 'funded',
        status: 'active',
      })
      return { changed: true, absent: false }
    })
    lifecycleMocks.ensureActive.mockRejectedValueOnce(
      new Error('reactivation unavailable'),
    )

    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).rejects.toThrow(/reactivation unavailable/)
    const retry = await query(
      `SELECT subscription_status, subscription_expires_at,
              volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(retry.rows[0]?.subscription_status).toBe('active')
    expect(retry.rows[0]?.subscription_expires_at).toBeNull()
    expect(retry.rows[0]?.volumetrica_deactivated_at).toBeTruthy()

    lifecycleMocks.ensureActive.mockResolvedValue({
      changed: true,
      created: false,
    })
    await expect(
      db.refreshExactVolumetricaBillingStateStrict(
        USER_ID,
        OWNER_VOL_ID,
      ),
    ).resolves.toMatchObject({
      status: 'active',
      reactivated: true,
      deactivated: false,
    })
    const repaired = await query(
      `SELECT volumetrica_deactivated_at
         FROM users
        WHERE id = $1`,
      [USER_ID],
    )
    expect(repaired.rows[0]?.volumetrica_deactivated_at).toBeNull()
  })
})
