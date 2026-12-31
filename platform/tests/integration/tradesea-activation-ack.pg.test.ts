import { randomBytes } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import { sql as vercelSql } from '@vercel/postgres'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const DEDICATED_URL_VAR = 'TRADESEA_ACTIVATION_ACK_TEST_PG_URL'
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
    const hostOk =
      parsed.hostname === 'localhost'
      || parsed.hostname === '127.0.0.1'
    const databaseName = decodeURIComponent(
      parsed.pathname.replace(/^\//, ''),
    )
    return hostOk && /_ci$/.test(databaseName)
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
    + 'database whose name ends in _ci. This test creates and drops a '
    + 'disposable local database and refuses every other target.',
  )
}

const isolatedDatabaseName =
  `tradesea_activation_ack_${process.pid}_`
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
const originalPostgresNonPoolingUrl =
  process.env.POSTGRES_URL_NON_POOLING

const bootstrapPool = enabled
  ? new Pool({
      connectionString: configuredUrl,
      max: 2,
      application_name: 'tradesea_activation_ack_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 20,
      application_name: 'tradesea_activation_ack_integration',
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

const PREFIX = 'it-tsack-'
const USER_ID = `${PREFIX}user`
const AMOUNT_CENTS = 12_900

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) throw new Error('PostgreSQL integration test disabled')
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

async function cleanFixtures(): Promise<void> {
  const like = `${PREFIX}%`

  await query(
    `DELETE FROM provisioning_queue
      WHERE id LIKE $1 OR account_id LIKE $1 OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM activation_invoices
      WHERE id LIKE $1 OR eval_account_id LIKE $1 OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM payments
      WHERE id LIKE $1
         OR order_id LIKE $1
         OR whop_payment_id LIKE $1
         OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM accounts
      WHERE id LIKE $1
         OR funded_eval_account_id LIKE $1
         OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM instasettle_orders
      WHERE id LIKE $1 OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM rithmic_batch_queue
      WHERE id LIKE $1 OR user_id LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM rithmic_outgoing_files
      WHERE id LIKE $1 OR filename LIKE $1`,
    [like],
  )
  await query(
    `DELETE FROM users WHERE id LIKE $1 OR email LIKE $1`,
    [like],
  )
}

async function seedUser(): Promise<void> {
  await query(
    `INSERT INTO users (
       id, email, password_hash, name, surname, created_at, updated_at
     )
     VALUES ($1, $2, 'x', 'TradeSea', 'Ack Test', NOW(), NOW())`,
    [USER_ID, `${PREFIX}user@example.test`],
  )
}

interface ActivationFixture {
  orderId: string
  invoiceId: string
  paymentId: string
  evalAccountId: string
  fundedAccountId: string
  externalAccountId: string
  externalUserId: string
}

async function seedActivationFixture(
  suffix: string,
  orderStatus: 'pending' | 'completed' = 'pending',
): Promise<ActivationFixture> {
  await seedUser()
  const orderId = `${PREFIX}order-${suffix}`
  const invoiceId = `${PREFIX}invoice-${suffix}`
  const evalAccountId = `${PREFIX}eval-${suffix}`
  const fundedAccountId = `${PREFIX}funded-${suffix}`
  const externalAccountId = `${PREFIX}external-${suffix}`
  const externalUserId = 'PFMTsAckUser'

  await query(
    `INSERT INTO accounts (
       id, user_id, volumetrica_account_id, account_type, account_size,
       status, stripe_payment_id, billing_style, account_style,
       funded_eval_account_id, provisioning_status, provider,
       external_account_id, external_user_id, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, 'funded', 50000,
       'provisioning', NULL, 'activation', 'track',
       $4, 'pending', 'tradesea',
       $5, $6, NOW(), NOW()
     )`,
    [
      fundedAccountId,
      USER_ID,
      `tradesea:${externalAccountId}`,
      evalAccountId,
      externalAccountId,
      externalUserId,
    ],
  )
  await query(
    `INSERT INTO instasettle_orders (
       id, user_id, email, nonce, amount_usd, product_id, account_size,
       billing_style, account_style, platform, address_in, status,
       payment_method, provider, authnet_trans_id, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, $4, 129.00, $5, '50000',
       'activation', 'track', 0, 'card_payment', $6,
       'card', 'tradesea', $7, NOW(), NOW()
     )`,
    [
      orderId,
      USER_ID,
      `${PREFIX}buyer-${suffix}@example.test`,
      `${PREFIX}nonce-${suffix}`,
      `activation_fee:${evalAccountId}:${invoiceId}`,
      orderStatus,
      `${PREFIX}authnet-${suffix}`,
    ],
  )
  await query(
    `INSERT INTO activation_invoices (
       id, user_id, eval_account_id, funded_account_id, token, amount,
       status, stripe_payment_intent_id, paid_at, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, NULL, $4, $5,
       'paid', $6, NOW(), NOW(), NOW()
     )`,
    [
      invoiceId,
      USER_ID,
      evalAccountId,
      `${PREFIX}token-${suffix}`,
      AMOUNT_CENTS,
      orderId,
    ],
  )
  const payment =
    await db.createTradeseaActivationPaymentForOrderStrict({
      orderId,
      userId: USER_ID,
      amountCents: AMOUNT_CENTS,
    })

  return {
    orderId,
    invoiceId,
    paymentId: payment.id,
    evalAccountId,
    fundedAccountId,
    externalAccountId,
    externalUserId,
  }
}

function bindInput(fixture: ActivationFixture) {
  return {
    ...fixture,
    userId: USER_ID,
    amountCents: AMOUNT_CENTS,
  }
}

function promotionInput(fixture: ActivationFixture) {
  return {
    ...bindInput(fixture),
    accountSize: 50_000,
    accountStyle: 'track' as const,
    externalAccountId: fixture.externalAccountId,
    externalUserId: fixture.externalUserId,
    expectedStatus: 'provisioning',
    nextStatus: 'active',
  }
}

async function readFinancialBindings(fixture: ActivationFixture) {
  const { rows } = await query(
    `SELECT
       (SELECT stripe_payment_id
          FROM accounts
         WHERE id = $1) AS account_order_id,
       (SELECT funded_account_id
          FROM activation_invoices
         WHERE id = $2) AS invoice_account_id,
       (SELECT account_id
          FROM payments
         WHERE id = $3) AS payment_account_id`,
    [
      fixture.fundedAccountId,
      fixture.invoiceId,
      fixture.paymentId,
    ],
  )
  return rows[0]
}

async function waitForBlockedFinancialBind(): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows } = await query(
      `SELECT 1
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = 'tradesea_activation_ack_integration'
          AND state = 'active'
          AND query LIKE '%WITH eligible AS MATERIALIZED%'
          AND CARDINALITY(pg_blocking_pids(pid)) > 0
        LIMIT 1`,
    )
    if (rows.length > 0) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('financial-lineage bind did not reach the order-row lock')
}

async function waitForBlockedActivationStatement(
  statementFragment: string,
  label: string,
): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows } = await query(
      `SELECT 1
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = 'tradesea_activation_ack_integration'
          AND state = 'active'
          AND query LIKE $1
          AND CARDINALITY(pg_blocking_pids(pid)) > 0
        LIMIT 1`,
      [`%${statementFragment}%`],
    )
    if (rows.length > 0) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`${label} did not reach the order-row lock`)
}

async function waitForBlockedPromotion(
  lockTarget: 'owner' | 'order',
): Promise<void> {
  const statementFragment = lockTarget === 'owner'
    ? '%WITH locked_owner AS MATERIALIZED%'
    : '%JOIN instasettle_orders AS activation_order%'
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows } = await query(
      `SELECT 1
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = 'tradesea_activation_ack_integration'
          AND state = 'active'
          AND query LIKE $1
          AND CARDINALITY(pg_blocking_pids(pid)) > 0
        LIMIT 1`,
      [statementFragment],
    )
    if (rows.length > 0) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(
    `activation promotion did not reach the ${lockTarget}-row lock`,
  )
}

interface GrantFixture {
  batchId: string
  outgoingId: string
  filename: string
}

async function seedLegacyActivationTask(
  fixture: ActivationFixture,
  suffix: string,
  evidencePatch: Record<string, unknown> = {},
): Promise<string> {
  const taskId = `${PREFIX}legacy-task-${suffix}`
  await query(
    `INSERT INTO provisioning_queue (
       id, account_id, user_id, task_type, payload, status, attempts,
       max_attempts, next_attempt_at, created_at, updated_at
     )
     VALUES (
       $1, $2, $3, 'activation_funded', $4::jsonb, 'processing', 0,
       5, NOW(), NOW(), NOW()
     )`,
    [
      taskId,
      fixture.evalAccountId,
      USER_ID,
      JSON.stringify({
        evalAccountId: fixture.evalAccountId,
        sizeKey: '50k',
        accountStyle: 'track',
        preservedLegacyField: `task-${suffix}`,
        ...evidencePatch,
      }),
    ],
  )
  return taskId
}

async function seedLegacyActivationBatch(
  fixture: ActivationFixture,
  suffix: string,
  status:
    | 'submitted'
    | 'completing'
    | 'completed'
    | 'failed' = 'completing',
  evidencePatch: Record<string, unknown> = {},
): Promise<string> {
  const batchId = `${PREFIX}legacy-batch-${suffix}`
  const filename = `${PREFIX}legacy-${suffix}.csv`
  await query(
    `INSERT INTO rithmic_batch_queue (
       id, op_type, account_id, user_id, payload_json, status,
       submitted_at, submitted_filename, created_at, updated_at, attempts
     )
     VALUES (
       $1, 'grant_account', NULL, $2, $3::jsonb, $4,
       NOW(), $5, NOW(), NOW(), 1
     )`,
    [
      batchId,
      USER_ID,
      JSON.stringify({
        releaseCapability: 'activation_purchase',
        externalUserId: fixture.externalUserId,
        externalAccountId: fixture.externalAccountId,
        filename,
        sizeKey: '50k',
        accountSize: 50_000,
        accountType: 'funded',
        billingStyle: 'activation',
        accountStyle: 'track',
        evalAccountId: fixture.evalAccountId,
        encryptedPassword: 'enc:v1:legacy-fixture',
        preservedLegacyField: `batch-${suffix}`,
        ...evidencePatch,
      }),
      status,
      filename,
    ],
  )
  return batchId
}

async function seedGrantFixture(
  suffix: string,
  ackState: 'in_flight' | 'submitted' = 'in_flight',
): Promise<GrantFixture> {
  await seedUser()
  const batchId = `${PREFIX}batch-${suffix}`
  const outgoingId = `${PREFIX}outgoing-${suffix}`
  const filename = `${PREFIX}grant-${suffix}.csv`
  await query(
    `INSERT INTO rithmic_batch_queue (
       id, op_type, account_id, user_id, payload_json, status,
       created_at, updated_at, attempts
     )
     VALUES (
       $1, 'grant_account', NULL, $2, $3::jsonb, 'pending',
       NOW(), NOW(), 0
     )`,
    [
      batchId,
      USER_ID,
      JSON.stringify({
        releaseCapability: 'admin_expansive_write',
        externalUserId: 'PFMTsAckUser',
        externalAccountId: `${PREFIX}grant-target-${suffix}`,
        filename,
      }),
    ],
  )
  await query(
    `INSERT INTO rithmic_outgoing_files (
       id, filename, sftp_path, row_count, ack_state, submitted_at
     )
     VALUES ($1, $2, $3, 3, $4, NOW())`,
    [
      outgoingId,
      filename,
      `RithmicTest/coperations/${filename}`,
      ackState,
    ],
  )
  return { batchId, outgoingId, filename }
}

describe.skipIf(!enabled)(
  'TradeSea activation acknowledgement DB primitives on real PostgreSQL',
  () => {
    beforeAll(async () => {
      await createIsolatedDatabase()
      db = await import('@/lib/db')
      const initialized = await db.initDatabase()
      if (!initialized.success) {
        throw new Error(`initDatabase failed: ${initialized.error}`)
      }
      await cleanFixtures()
    }, 180_000)

    afterEach(async () => {
      await cleanFixtures()
    }, 30_000)

    afterAll(async () => {

      try { vercelSql.on('error', () => {}) } catch {   }
      try {
        if (applicationPool) {
          await cleanFixtures().catch(() => {})
          await applicationPool.end()
        }

        await waitForIsolatedDatabaseConnectionsToClose()
        await dropIsolatedDatabase()
      } finally {
        if (bootstrapPool) await bootstrapPool.end()
        if (originalPostgresUrl == null) {
          delete process.env.POSTGRES_URL
        } else {
          process.env.POSTGRES_URL = originalPostgresUrl
        }
        if (originalPostgresNonPoolingUrl == null) {
          delete process.env.POSTGRES_URL_NON_POOLING
        } else {
          process.env.POSTGRES_URL_NON_POOLING =
            originalPostgresNonPoolingUrl
        }
      }
    }, 30_000)

    it(
      'concurrent activation-payment creation converges on one exact proof',
      async () => {
        await seedUser()
        const input = {
          orderId: `${PREFIX}payment-order`,
          userId: USER_ID,
          amountCents: AMOUNT_CENTS,
        }
        const proofs = await Promise.all(
          Array.from(
            { length: 8 },
            () => db.createTradeseaActivationPaymentForOrderStrict(input),
          ),
        )

        expect(new Set(proofs.map(proof => proof.id))).toHaveLength(1)
        expect(proofs).toEqual(
          proofs.map(() => expect.objectContaining({
            orderId: input.orderId,
            userId: USER_ID,
            amount: AMOUNT_CENTS,
            currency: 'usd',
            status: 'succeeded',
            paymentType: 'activation_fee',
            provider: 'tradesea',
            whopPaymentId: input.orderId,
          })),
        )
        const { rows } = await query(
          `SELECT COUNT(*)::int AS count,
                  MIN(id) AS id,
                  MIN(order_id) AS order_id,
                  MIN(amount)::int AS amount
             FROM payments
            WHERE whop_payment_id = $1`,
          [input.orderId],
        )
        expect(rows).toEqual([{
          count: 1,
          id: proofs[0].id,
          order_id: input.orderId,
          amount: AMOUNT_CENTS,
        }])
      },
      30_000,
    )

    it(
      'processor reversal projection is monotonic and durably blocks activation',
      async () => {
        const fixture = await seedActivationFixture('payment-reversal')

        await db.updatePaymentReversalStatusStrict(
          fixture.paymentId,
          'partially_refunded',
        )
        await expect(
          query(
            'SELECT status FROM payments WHERE id = $1',
            [fixture.paymentId],
          ),
        ).resolves.toMatchObject({
          rows: [{ status: 'partially_refunded' }],
        })

        await db.updatePaymentReversalStatusStrict(
          fixture.paymentId,
          'refunded',
        )
        await db.updatePaymentReversalStatusStrict(
          fixture.paymentId,
          'partially_refunded',
        )
        await expect(
          query(
            'SELECT status FROM payments WHERE id = $1',
            [fixture.paymentId],
          ),
        ).resolves.toMatchObject({
          rows: [{ status: 'refunded' }],
        })
      },
      30_000,
    )

    it(
      'processor reversal lookup requires one exact order payment identity',
      async () => {
        const fixture = await seedActivationFixture(
          'strict-reversal-lookup',
        )

        await expect(
          db.getPaymentForOrderReversalStrict({
            orderId: fixture.orderId,
            userId: USER_ID,
            amountCents: AMOUNT_CENTS,
            provider: 'tradesea',
          }),
        ).resolves.toMatchObject({
          id: fixture.paymentId,
          oderId: fixture.orderId,
          userId: USER_ID,
          amount: AMOUNT_CENTS,
          currency: 'usd',
        })

        for (const identity of [
          {
            userId: `${PREFIX}wrong-user`,
            amountCents: AMOUNT_CENTS,
            provider: 'tradesea',
          },
          {
            userId: USER_ID,
            amountCents: AMOUNT_CENTS + 1,
            provider: 'tradesea',
          },
          {
            userId: USER_ID,
            amountCents: AMOUNT_CENTS,
            provider: 'volumetrica',
          },
        ]) {
          await expect(
            db.getPaymentForOrderReversalStrict({
              orderId: fixture.orderId,
              ...identity,
            }),
          ).rejects.toThrow(
            'payment proof does not match its reversal identity',
          )
        }

        await query(
          `INSERT INTO payments (
             id, order_id, user_id, amount, currency, status,
             stripe_payment_intent_id, payment_type, provider,
             created_at, updated_at
           )
           VALUES (
             $1, NULL, $2, $3, 'usd', 'succeeded',
             $4, 'activation_fee', 'tradesea', NOW(), NOW()
           )`,
          [
            `${PREFIX}ambiguous-reversal-payment`,
            USER_ID,
            AMOUNT_CENTS,
            fixture.orderId,
          ],
        )

        await expect(
          db.getPaymentForOrderReversalStrict({
            orderId: fixture.orderId,
            userId: USER_ID,
            amountCents: AMOUNT_CENTS,
            provider: 'tradesea',
          }),
        ).rejects.toThrow('no unique payment proof for reversal')
      },
      30_000,
    )

    it(
      'concurrent legacy task and batch hydration converges on one exact payment triplet',
      async () => {
        const fixture = await seedActivationFixture('legacy-converge')
        const taskId = await seedLegacyActivationTask(
          fixture,
          'converge',
        )
        const batchId = await seedLegacyActivationBatch(
          fixture,
          'converge',
        )

        const [taskEvidence, batchEvidence] = await Promise.all([
          Promise.all(
            Array.from(
              { length: 8 },
              () =>
                db.hydrateLegacyTradeseaActivationTaskEvidenceStrict({
                  taskId,
                  evalAccountId: fixture.evalAccountId,
                  userId: USER_ID,
                }),
            ),
          ),
          Promise.all(
            Array.from(
              { length: 8 },
              () =>
                db.hydrateLegacyTradeseaActivationBatchEvidenceStrict({
                  batchId,
                  evalAccountId: fixture.evalAccountId,
                  userId: USER_ID,
                }),
            ),
          ),
        ])
        const expected = {
          invoiceId: fixture.invoiceId,
          orderId: fixture.orderId,
          paymentId: fixture.paymentId,
        }
        expect(taskEvidence).toEqual(taskEvidence.map(() => expected))
        expect(batchEvidence).toEqual(batchEvidence.map(() => expected))

        const { rows } = await query(
          `SELECT
             (SELECT payload
                FROM provisioning_queue
               WHERE id = $1) AS task_payload,
             (SELECT payload_json
                FROM rithmic_batch_queue
               WHERE id = $2) AS batch_payload`,
          [taskId, batchId],
        )
        expect(rows[0].task_payload).toMatchObject({
          evalAccountId: fixture.evalAccountId,
          preservedLegacyField: 'task-converge',
          activationInvoiceId: fixture.invoiceId,
          activationOrderId: fixture.orderId,
          activationPaymentId: fixture.paymentId,
        })
        expect(rows[0].batch_payload).toMatchObject({
          evalAccountId: fixture.evalAccountId,
          filename: `${PREFIX}legacy-converge.csv`,
          preservedLegacyField: 'batch-converge',
          activationInvoiceId: fixture.invoiceId,
          activationOrderId: fixture.orderId,
          activationPaymentId: fixture.paymentId,
        })
      },
      30_000,
    )

    it.each([
      'completing',
      'completed',
      'failed',
    ] as const)(
      'hydrates provenance on a legacy %s activation batch without changing lifecycle state',
      async (status) => {
        const fixture = await seedActivationFixture(
          `legacy-${status}`,
        )
        const batchId = await seedLegacyActivationBatch(
          fixture,
          status,
          status,
        )

        await expect(
          db.hydrateLegacyTradeseaActivationBatchEvidenceStrict({
            batchId,
            evalAccountId: fixture.evalAccountId,
            userId: USER_ID,
          }),
        ).resolves.toEqual({
          invoiceId: fixture.invoiceId,
          orderId: fixture.orderId,
          paymentId: fixture.paymentId,
        })

        const { rows } = await query(
          `SELECT status, payload_json
             FROM rithmic_batch_queue
            WHERE id = $1`,
          [batchId],
        )
        expect(rows[0].status).toBe(status)
        expect(rows[0].payload_json).toMatchObject({
          activationInvoiceId: fixture.invoiceId,
          activationOrderId: fixture.orderId,
          activationPaymentId: fixture.paymentId,
        })
      },
      30_000,
    )

    it(
      'hydrates a legacy task after poll already bound the exact funded lineage',
      async () => {
        const fixture = await seedActivationFixture(
          'legacy-task-after-bind',
        )
        const taskId = await seedLegacyActivationTask(
          fixture,
          'after-bind',
        )
        await db.bindTradeseaActivationFinancialLineageStrict(
          bindInput(fixture),
        )

        await expect(
          db.hydrateLegacyTradeseaActivationTaskEvidenceStrict({
            taskId,
            evalAccountId: fixture.evalAccountId,
            userId: USER_ID,
          }),
        ).resolves.toEqual({
          invoiceId: fixture.invoiceId,
          orderId: fixture.orderId,
          paymentId: fixture.paymentId,
        })

        const { rows } = await query(
          `SELECT payload
             FROM provisioning_queue
            WHERE id = $1`,
          [taskId],
        )
        expect(rows[0].payload).toMatchObject({
          activationInvoiceId: fixture.invoiceId,
          activationOrderId: fixture.orderId,
          activationPaymentId: fixture.paymentId,
          preservedLegacyField: 'task-after-bind',
        })
      },
      30_000,
    )

    it(
      'leaves partial or conflicting legacy evidence untouched',
      async () => {
        const fixture = await seedActivationFixture('legacy-partial')
        const taskId = await seedLegacyActivationTask(
          fixture,
          'partial',
          { activationInvoiceId: fixture.invoiceId },
        )
        const batchId = await seedLegacyActivationBatch(
          fixture,
          'conflict',
          'completing',
          {
            activationInvoiceId: 'other-invoice',
            activationOrderId: 'other-order',
            activationPaymentId: 'other-payment',
          },
        )

        await expect(
          db.hydrateLegacyTradeseaActivationTaskEvidenceStrict({
            taskId,
            evalAccountId: fixture.evalAccountId,
            userId: USER_ID,
          }),
        ).rejects.toThrow('no unique clean activation payment lineage')
        await expect(
          db.hydrateLegacyTradeseaActivationBatchEvidenceStrict({
            batchId,
            evalAccountId: fixture.evalAccountId,
            userId: USER_ID,
          }),
        ).rejects.toThrow('no unique clean activation payment lineage')

        const { rows } = await query(
          `SELECT
             (SELECT payload
                FROM provisioning_queue
               WHERE id = $1) AS task_payload,
             (SELECT payload_json
                FROM rithmic_batch_queue
               WHERE id = $2) AS batch_payload`,
          [taskId, batchId],
        )
        expect(rows[0].task_payload).toMatchObject({
          activationInvoiceId: fixture.invoiceId,
        })
        expect(rows[0].task_payload).not.toHaveProperty(
          'activationOrderId',
        )
        expect(rows[0].task_payload).not.toHaveProperty(
          'activationPaymentId',
        )
        expect(rows[0].batch_payload).toMatchObject({
          activationInvoiceId: 'other-invoice',
          activationOrderId: 'other-order',
          activationPaymentId: 'other-payment',
        })
      },
      30_000,
    )

    it(
      'refuses hydration after a refund wins the captured-order lock race',
      async () => {
        const fixture = await seedActivationFixture('legacy-refund-race')
        const taskId = await seedLegacyActivationTask(
          fixture,
          'refund-race',
        )
        const blocker = await applicationPool!.connect()
        await blocker.query('BEGIN')
        try {
          await blocker.query(
            `UPDATE instasettle_orders
                SET refunded_amount = 1,
                    refunded_at = NOW()
              WHERE id = $1`,
            [fixture.orderId],
          )
          const hydration =
            db.hydrateLegacyTradeseaActivationTaskEvidenceStrict({
              taskId,
              evalAccountId: fixture.evalAccountId,
              userId: USER_ID,
            })
          await waitForBlockedActivationStatement(
            'WITH locked_target AS MATERIALIZED',
            'legacy activation hydration',
          )
          await blocker.query('COMMIT')

          await expect(hydration).rejects.toThrow(
            'no unique clean activation payment lineage',
          )
        } catch (error) {
          await blocker.query('ROLLBACK').catch(() => {})
          throw error
        } finally {
          blocker.release()
        }

        const { rows } = await query(
          `SELECT payload
             FROM provisioning_queue
            WHERE id = $1`,
          [taskId],
        )
        expect(rows[0].payload).not.toHaveProperty(
          'activationInvoiceId',
        )
        expect(rows[0].payload).not.toHaveProperty(
          'activationOrderId',
        )
        expect(rows[0].payload).not.toHaveProperty(
          'activationPaymentId',
        )
      },
      30_000,
    )

    it(
      'concurrent exact activation-task calls hydrate one legacy task',
      async () => {
        await seedUser()
        const accountId = `${PREFIX}queue-eval-exact`
        const taskId = `${PREFIX}queue-legacy-exact`
        await query(
          `INSERT INTO provisioning_queue (
             id, account_id, user_id, task_type, payload, status, attempts,
             max_attempts, next_attempt_at, created_at, updated_at
           )
           VALUES (
             $1, $2, $3, 'activation_funded', $4::jsonb, 'pending', 0,
             5, NOW(), NOW(), NOW()
           )`,
          [
            taskId,
            accountId,
            USER_ID,
            JSON.stringify({
              evalAccountId: accountId,
              sizeKey: '50k',
              accountStyle: 'track',
            }),
          ],
        )
        const payload = {
          evalAccountId: accountId,
          sizeKey: '50k',
          accountStyle: 'track',
          activationInvoiceId: `${PREFIX}queue-invoice-exact`,
          activationOrderId: `${PREFIX}queue-order-exact`,
          activationPaymentId: `${PREFIX}queue-payment-exact`,
        }
        const ids = await Promise.all(
          Array.from(
            { length: 8 },
            () => db.enqueueTradeseaActivationTaskStrict({
              accountId,
              userId: USER_ID,
              payload,
            }),
          ),
        )

        expect(new Set(ids)).toEqual(new Set([taskId]))
        const { rows } = await query(
          `SELECT id, payload
             FROM provisioning_queue
            WHERE account_id = $1
              AND task_type = 'activation_funded'
              AND status IN ('pending', 'processing', 'in_progress')`,
          [accountId],
        )
        expect(rows).toEqual([{
          id: taskId,
          payload,
        }])
      },
      30_000,
    )

    it(
      'concurrent conflicting task hydration accepts one complete triplet only',
      async () => {
        await seedUser()
        const accountId = `${PREFIX}queue-eval-conflict`
        const taskId = `${PREFIX}queue-legacy-conflict`
        await query(
          `INSERT INTO provisioning_queue (
             id, account_id, user_id, task_type, payload, status, attempts,
             max_attempts, next_attempt_at, created_at, updated_at
           )
           VALUES (
             $1, $2, $3, 'activation_funded', $4::jsonb, 'pending', 0,
             5, NOW(), NOW(), NOW()
           )`,
          [
            taskId,
            accountId,
            USER_ID,
            JSON.stringify({ evalAccountId: accountId }),
          ],
        )
        const base = {
          evalAccountId: accountId,
          sizeKey: '50k',
          accountStyle: 'track',
        }
        const evidenceA = {
          activationInvoiceId: `${PREFIX}queue-invoice-a`,
          activationOrderId: `${PREFIX}queue-order-a`,
          activationPaymentId: `${PREFIX}queue-payment-a`,
        }
        const evidenceB = {
          activationInvoiceId: `${PREFIX}queue-invoice-b`,
          activationOrderId: `${PREFIX}queue-order-b`,
          activationPaymentId: `${PREFIX}queue-payment-b`,
        }
        const settled = await Promise.allSettled([
          db.enqueueTradeseaActivationTaskStrict({
            accountId,
            userId: USER_ID,
            payload: { ...base, ...evidenceA },
          }),
          db.enqueueTradeseaActivationTaskStrict({
            accountId,
            userId: USER_ID,
            payload: { ...base, ...evidenceB },
          }),
        ])

        const fulfilled = settled.filter(
          result => result.status === 'fulfilled',
        )
        const rejected = settled.filter(
          result => result.status === 'rejected',
        )
        expect(fulfilled).toHaveLength(1)
        expect(rejected).toHaveLength(1)
        expect((fulfilled[0] as PromiseFulfilledResult<string>).value)
          .toBe(taskId)
        expect(String(
          (rejected[0] as PromiseRejectedResult).reason?.message,
        )).toMatch(/conflicting payment evidence/i)

        const { rows } = await query(
          `SELECT payload
             FROM provisioning_queue
            WHERE id = $1`,
          [taskId],
        )
        const finalPayload = rows[0].payload
        const finalEvidence = {
          activationInvoiceId: finalPayload.activationInvoiceId,
          activationOrderId: finalPayload.activationOrderId,
          activationPaymentId: finalPayload.activationPaymentId,
        }
        expect([evidenceA, evidenceB]).toContainEqual(finalEvidence)
        expect(finalPayload).toMatchObject(base)
      },
      30_000,
    )

    it(
      'concurrent exact financial-lineage binds converge atomically',
      async () => {
        const fixture = await seedActivationFixture('bind-success')
        await expect(Promise.all([
          db.bindTradeseaActivationFinancialLineageStrict(
            bindInput(fixture),
          ),
          db.bindTradeseaActivationFinancialLineageStrict(
            bindInput(fixture),
          ),
        ])).resolves.toEqual([undefined, undefined])

        expect(await readFinancialBindings(fixture)).toEqual({
          account_order_id: fixture.orderId,
          invoice_account_id: fixture.fundedAccountId,
          payment_account_id: fixture.fundedAccountId,
        })
      },
      30_000,
    )

    it(
      'promotion is refused before binding and succeeds after exact binding',
      async () => {
        const fixture = await seedActivationFixture('promote-after-bind')

        await expect(
          db.activateTradeseaFinanciallyBoundAccountStrict(
            promotionInput(fixture),
          ),
        ).rejects.toThrow(/lost financial or case authority/i)
        await expect(
          query(
            `SELECT status, provisioning_status
               FROM accounts
              WHERE id = $1`,
            [fixture.fundedAccountId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'provisioning',
            provisioning_status: 'pending',
          }],
        })

        await db.bindTradeseaActivationFinancialLineageStrict(
          bindInput(fixture),
        )
        const activated =
          await db.activateTradeseaFinanciallyBoundAccountStrict(
            promotionInput(fixture),
          )
        expect(activated).toMatchObject({
          id: fixture.fundedAccountId,
          status: 'active',
          provisioningStatus: 'completed',
          stripePaymentId: fixture.orderId,
        })
        await expect(
          query(
            `SELECT status, provisioning_status, stripe_payment_id
               FROM accounts
              WHERE id = $1`,
            [fixture.fundedAccountId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'active',
            provisioning_status: 'completed',
            stripe_payment_id: fixture.orderId,
          }],
        })
      },
      30_000,
    )

    it(
      'a refund that wins the order mutex cannot mark the invoice paid',
      async () => {
        const fixture = await seedActivationFixture('invoice-refund-race')
        await query(
          `UPDATE activation_invoices
              SET status = 'pending',
                  stripe_payment_intent_id = NULL,
                  paid_at = NULL,
                  updated_at = NOW()
            WHERE id = $1`,
          [fixture.invoiceId],
        )
        const gate: PoolClient = await applicationPool!.connect()
        let gateOpen = false
        let invoiceSettlement:
          | Promise<
              { status: 'fulfilled' }
              | { status: 'rejected'; error: unknown }
            >
          | null = null
        try {
          await gate.query('BEGIN')
          gateOpen = true
          await gate.query(
            `SELECT id
               FROM instasettle_orders
              WHERE id = $1
              FOR UPDATE`,
            [fixture.orderId],
          )
          invoiceSettlement =
            db.markActivationInvoicePaidForOrderStrict({
              invoiceId: fixture.invoiceId,
              evalAccountId: fixture.evalAccountId,
              userId: USER_ID,
              orderId: fixture.orderId,
              amountCents: AMOUNT_CENTS,
              paidAt: new Date().toISOString(),
            }).then(
              () => ({ status: 'fulfilled' as const }),
              error => ({ status: 'rejected' as const, error }),
            )
          await waitForBlockedActivationStatement(
            'UPDATE activation_invoices AS invoice',
            'activation invoice acknowledgement',
          )
          await gate.query(
            `UPDATE instasettle_orders
                SET status = 'refunded',
                    refunded_amount = amount_usd,
                    refunded_at = NOW(),
                    updated_at = NOW()
              WHERE id = $1`,
            [fixture.orderId],
          )
          await gate.query('COMMIT')
          gateOpen = false
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => {})
          gate.release()
        }

        const result = await invoiceSettlement
        expect(result?.status).toBe('rejected')
        if (result?.status === 'rejected') {
          expect(String((result.error as Error)?.message))
            .toMatch(/could not be bound to order/i)
        }
        await expect(
          query(
            `SELECT status, stripe_payment_intent_id, paid_at
               FROM activation_invoices
              WHERE id = $1`,
            [fixture.invoiceId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'pending',
            stripe_payment_intent_id: null,
            paid_at: null,
          }],
        })
      },
      30_000,
    )

    it(
      'a refund that wins the order mutex cannot be resurrected by completion',
      async () => {
        const fixture = await seedActivationFixture('complete-refund-race')
        const gate: PoolClient = await applicationPool!.connect()
        let gateOpen = false
        let completionSettlement:
          | Promise<
              { status: 'fulfilled' }
              | { status: 'rejected'; error: unknown }
            >
          | null = null
        try {
          await gate.query('BEGIN')
          gateOpen = true
          await gate.query(
            `SELECT id
               FROM instasettle_orders
              WHERE id = $1
              FOR UPDATE`,
            [fixture.orderId],
          )
          completionSettlement =
            db.completeTradeseaActivationOrderStrict({
              invoiceId: fixture.invoiceId,
              orderId: fixture.orderId,
              paymentId: fixture.paymentId,
              evalAccountId: fixture.evalAccountId,
              userId: USER_ID,
              amountCents: AMOUNT_CENTS,
            }).then(
              () => ({ status: 'fulfilled' as const }),
              error => ({ status: 'rejected' as const, error }),
            )
          await waitForBlockedActivationStatement(
            'WITH eligible AS MATERIALIZED',
            'activation order completion',
          )
          await gate.query(
            `UPDATE instasettle_orders
                SET status = 'refunded',
                    refunded_amount = amount_usd,
                    refunded_at = NOW(),
                    updated_at = NOW()
              WHERE id = $1`,
            [fixture.orderId],
          )
          await gate.query('COMMIT')
          gateOpen = false
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => {})
          gate.release()
        }

        const result = await completionSettlement
        expect(result?.status).toBe('rejected')
        if (result?.status === 'rejected') {
          expect(String((result.error as Error)?.message))
            .toMatch(/lost captured no-refund authority/i)
        }
        await expect(
          query(
            `SELECT status,
                    refunded_amount::numeric::text AS refunded_amount
               FROM instasettle_orders
              WHERE id = $1`,
            [fixture.orderId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'refunded',
            refunded_amount: '129.00',
          }],
        })
      },
      30_000,
    )

    it(
      'a steady-state partial refund refuses financial-lineage binding',
      async () => {
        const fixture = await seedActivationFixture(
          'bind-partial-refund-steady',
        )
        await expect(db.recordOrderRefund({
          orderId: fixture.orderId,
          amount: 1,
          authnetRefundTransId: `${PREFIX}refund-bind-steady`,
          adminId: `${PREFIX}admin`,
          reason: 'partial-refund activation bind test',
        })).resolves.toEqual({
          refundedAmount: 1,
          fullyRefunded: false,
        })

        await expect(
          db.bindTradeseaActivationFinancialLineageStrict(
            bindInput(fixture),
          ),
        ).rejects.toThrow(/financial lineage refused/i)
        expect(await readFinancialBindings(fixture)).toEqual({
          account_order_id: null,
          invoice_account_id: null,
          payment_account_id: null,
        })
        const { rows } = await query(
          `SELECT status,
                  refunded_amount::numeric::text AS refunded_amount
             FROM instasettle_orders
            WHERE id = $1`,
          [fixture.orderId],
        )
        expect(rows).toEqual([{
          status: 'pending',
          refunded_amount: '1.00',
        }])
      },
      30_000,
    )

    it(
      'a steady-state partial refund refuses bound-account promotion',
      async () => {
        const fixture = await seedActivationFixture(
          'promote-partial-refund-steady',
        )
        await db.bindTradeseaActivationFinancialLineageStrict(
          bindInput(fixture),
        )
        await expect(db.recordOrderRefund({
          orderId: fixture.orderId,
          amount: 1,
          authnetRefundTransId: `${PREFIX}refund-promote-steady`,
          adminId: `${PREFIX}admin`,
          reason: 'partial-refund activation promotion test',
        })).resolves.toEqual({
          refundedAmount: 1,
          fullyRefunded: false,
        })

        await expect(
          db.activateTradeseaFinanciallyBoundAccountStrict(
            promotionInput(fixture),
          ),
        ).rejects.toThrow(/lost financial or case authority/i)
        await expect(
          query(
            `SELECT status, provisioning_status, stripe_payment_id
               FROM accounts
              WHERE id = $1`,
            [fixture.fundedAccountId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'provisioning',
            provisioning_status: 'pending',
            stripe_payment_id: fixture.orderId,
          }],
        })
      },
      30_000,
    )

    it(
      'a partial refund committed while bind waits is rechecked with no partial lineage',
      async () => {
        const fixture = await seedActivationFixture(
          'bind-partial-refund-race',
        )
        const gate: PoolClient = await applicationPool!.connect()
        let gateOpen = false
        let bindSettlement:
          | Promise<
              { status: 'fulfilled' }
              | { status: 'rejected'; error: unknown }
            >
          | null = null
        try {
          await gate.query('BEGIN')
          gateOpen = true
          await gate.query(
            `SELECT id
               FROM instasettle_orders
              WHERE id = $1
              FOR UPDATE`,
            [fixture.orderId],
          )
          bindSettlement =
            db.bindTradeseaActivationFinancialLineageStrict(
              bindInput(fixture),
            ).then(
              () => ({ status: 'fulfilled' as const }),
              error => ({ status: 'rejected' as const, error }),
            )
          await waitForBlockedFinancialBind()
          await gate.query(
            `UPDATE instasettle_orders
                SET refunded_amount = 1.00,
                    refunded_at = NOW(),
                    updated_at = NOW()
              WHERE id = $1`,
            [fixture.orderId],
          )
          await gate.query('COMMIT')
          gateOpen = false
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => {})
          gate.release()
        }

        const result = await bindSettlement
        expect(result?.status).toBe('rejected')
        if (result?.status === 'rejected') {
          expect(String((result.error as Error)?.message))
            .toMatch(/financial lineage refused/i)
        }
        expect(await readFinancialBindings(fixture)).toEqual({
          account_order_id: null,
          invoice_account_id: null,
          payment_account_id: null,
        })
        const { rows } = await query(
          `SELECT status, refunded_amount::numeric::text AS refunded_amount
             FROM instasettle_orders
            WHERE id = $1`,
          [fixture.orderId],
        )
        expect(rows).toEqual([{
          status: 'pending',
          refunded_amount: '1.00',
        }])
      },
      30_000,
    )

    it(
      'a partial refund committed while promotion waits keeps the bound account gated',
      async () => {
        const fixture = await seedActivationFixture(
          'promote-partial-refund-race',
        )
        await db.bindTradeseaActivationFinancialLineageStrict(
          bindInput(fixture),
        )
        const gate: PoolClient = await applicationPool!.connect()
        let gateOpen = false
        let promotionSettlement:
          | Promise<
              { status: 'fulfilled' }
              | { status: 'rejected'; error: unknown }
            >
          | null = null
        try {
          await gate.query('BEGIN')
          gateOpen = true
          await gate.query(
            `SELECT id
               FROM instasettle_orders
              WHERE id = $1
              FOR UPDATE`,
            [fixture.orderId],
          )
          promotionSettlement =
            db.activateTradeseaFinanciallyBoundAccountStrict(
              promotionInput(fixture),
            ).then(
              () => ({ status: 'fulfilled' as const }),
              error => ({ status: 'rejected' as const, error }),
            )
          await waitForBlockedPromotion('order')
          await gate.query(
            `UPDATE instasettle_orders
                SET refunded_amount = 1.00,
                    refunded_at = NOW(),
                    updated_at = NOW()
              WHERE id = $1`,
            [fixture.orderId],
          )
          await gate.query('COMMIT')
          gateOpen = false
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => {})
          gate.release()
        }

        const result = await promotionSettlement
        expect(result?.status).toBe('rejected')
        if (result?.status === 'rejected') {
          expect(String((result.error as Error)?.message))
            .toMatch(/lost financial or case authority/i)
        }
        await expect(
          query(
            `SELECT status, provisioning_status, stripe_payment_id
               FROM accounts
              WHERE id = $1`,
            [fixture.fundedAccountId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'provisioning',
            provisioning_status: 'pending',
            stripe_payment_id: fixture.orderId,
          }],
        })
        const { rows } = await query(
          `SELECT status,
                  refunded_amount::numeric::text AS refunded_amount
             FROM instasettle_orders
            WHERE id = $1`,
          [fixture.orderId],
        )
        expect(rows).toEqual([{
          status: 'pending',
          refunded_amount: '1.00',
        }])
      },
      30_000,
    )

    it(
      'a concurrent case freeze wins the owner mutex and blocks promotion',
      async () => {
        const fixture = await seedActivationFixture('promote-freeze-race')
        await db.bindTradeseaActivationFinancialLineageStrict(
          bindInput(fixture),
        )
        const gate: PoolClient = await applicationPool!.connect()
        let gateOpen = false
        let promotionSettlement:
          | Promise<
              { status: 'fulfilled' }
              | { status: 'rejected'; error: unknown }
            >
          | null = null
        try {
          await gate.query('BEGIN')
          gateOpen = true
          await gate.query(
            `SELECT id
               FROM users
              WHERE id = $1
              FOR UPDATE`,
            [USER_ID],
          )
          promotionSettlement =
            db.activateTradeseaFinanciallyBoundAccountStrict(
              promotionInput(fixture),
            ).then(
              () => ({ status: 'fulfilled' as const }),
              error => ({ status: 'rejected' as const, error }),
            )
          await waitForBlockedPromotion('owner')
          await gate.query(
            `UPDATE users
                SET case_frozen_at = NOW(),
                    case_unfreeze_token = NULL,
                    updated_at = NOW()
              WHERE id = $1`,
            [USER_ID],
          )
          await gate.query('COMMIT')
          gateOpen = false
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => {})
          gate.release()
        }

        const result = await promotionSettlement
        expect(result?.status).toBe('rejected')
        if (result?.status === 'rejected') {
          expect(String((result.error as Error)?.message))
            .toMatch(/lost financial or case authority/i)
        }
        await expect(
          query(
            `SELECT status, provisioning_status
               FROM accounts
              WHERE id = $1`,
            [fixture.fundedAccountId],
          ),
        ).resolves.toMatchObject({
          rows: [{
            status: 'provisioning',
            provisioning_status: 'pending',
          }],
        })
      },
      30_000,
    )

    it(
      'concurrent not-dispatched CAS changes the batch and file together once',
      async () => {
        const fixture = await seedGrantFixture('not-dispatched')
        const error = 'activation contract was refunded before SFTP'
        const settled = await Promise.allSettled([
          db.markRithmicGrantNotDispatchedStrict({
            batchId: fixture.batchId,
            filename: fixture.filename,
            error,
          }),
          db.markRithmicGrantNotDispatchedStrict({
            batchId: fixture.batchId,
            filename: fixture.filename,
            error,
          }),
        ])

        expect(settled.filter(result => result.status === 'fulfilled'))
          .toHaveLength(1)
        expect(settled.filter(result => result.status === 'rejected'))
          .toHaveLength(1)
        const { rows } = await query(
          `SELECT
             batch.status AS batch_status,
             batch.failed_at,
             batch.last_error AS batch_error,
             outgoing.ack_state,
             outgoing.last_polled_at,
             outgoing.last_error AS outgoing_error
           FROM rithmic_batch_queue AS batch
           JOIN rithmic_outgoing_files AS outgoing
             ON outgoing.id = $2
          WHERE batch.id = $1`,
          [fixture.batchId, fixture.outgoingId],
        )
        expect(rows).toEqual([{
          batch_status: 'failed',
          failed_at: expect.any(Date),
          batch_error: error,
          ack_state: 'not_dispatched',
          last_polled_at: expect.any(Date),
          outgoing_error: error,
        }])
      },
      30_000,
    )

    it(
      'not-dispatched refusal leaves both ledgers unchanged',
      async () => {
        const fixture = await seedGrantFixture(
          'not-dispatched-refused',
          'submitted',
        )
        await expect(
          db.markRithmicGrantNotDispatchedStrict({
            batchId: fixture.batchId,
            filename: fixture.filename,
            error: 'too late to call this not-dispatched',
          }),
        ).rejects.toThrow(/could not atomically record not-dispatched/i)

        const { rows } = await query(
          `SELECT
             batch.status AS batch_status,
             batch.failed_at,
             batch.last_error AS batch_error,
             outgoing.ack_state,
             outgoing.last_polled_at,
             outgoing.last_error AS outgoing_error
           FROM rithmic_batch_queue AS batch
           JOIN rithmic_outgoing_files AS outgoing
             ON outgoing.id = $2
          WHERE batch.id = $1`,
          [fixture.batchId, fixture.outgoingId],
        )
        expect(rows).toEqual([{
          batch_status: 'pending',
          failed_at: null,
          batch_error: null,
          ack_state: 'submitted',
          last_polled_at: null,
          outgoing_error: null,
        }])
      },
      30_000,
    )

    it(
      'not-dispatched refuses a filename that is not persisted on the batch',
      async () => {
        const fixture = await seedGrantFixture('not-dispatched-wrong-pair')
        const unrelatedOutgoingId =
          `${PREFIX}outgoing-not-dispatched-wrong-pair-other`
        const unrelatedFilename =
          `${PREFIX}grant-not-dispatched-wrong-pair-other.csv`
        await query(
          `INSERT INTO rithmic_outgoing_files (
             id, filename, sftp_path, row_count, ack_state, submitted_at
           )
           VALUES ($1, $2, $3, 3, 'in_flight', NOW())`,
          [
            unrelatedOutgoingId,
            unrelatedFilename,
            `RithmicTest/coperations/${unrelatedFilename}`,
          ],
        )

        await expect(
          db.markRithmicGrantNotDispatchedStrict({
            batchId: fixture.batchId,
            filename: unrelatedFilename,
            error: 'wrong batch/file pair must not mutate either ledger',
          }),
        ).rejects.toThrow(/could not atomically record not-dispatched/i)

        const { rows } = await query(
          `SELECT
             batch.status AS batch_status,
             batch.failed_at,
             batch.last_error AS batch_error,
             outgoing.id AS outgoing_id,
             outgoing.ack_state,
             outgoing.last_polled_at,
             outgoing.last_error AS outgoing_error
           FROM rithmic_batch_queue AS batch
           CROSS JOIN rithmic_outgoing_files AS outgoing
          WHERE batch.id = $1
            AND outgoing.id IN ($2, $3)
          ORDER BY outgoing.id`,
          [
            fixture.batchId,
            fixture.outgoingId,
            unrelatedOutgoingId,
          ],
        )
        expect(rows).toEqual([
          {
            batch_status: 'pending',
            failed_at: null,
            batch_error: null,
            outgoing_id: fixture.outgoingId,
            ack_state: 'in_flight',
            last_polled_at: null,
            outgoing_error: null,
          },
          {
            batch_status: 'pending',
            failed_at: null,
            batch_error: null,
            outgoing_id: unrelatedOutgoingId,
            ack_state: 'in_flight',
            last_polled_at: null,
            outgoing_error: null,
          },
        ].sort((left, right) =>
          left.outgoing_id.localeCompare(right.outgoing_id)))
      },
      30_000,
    )

    it(
      'not-dispatched refuses duplicate outgoing filenames before either update',
      async () => {
        const fixture = await seedGrantFixture(
          'not-dispatched-dup',
        )
        const duplicateOutgoingId =
          `${PREFIX}outgoing-not-dispatched-dup-copy`
        await query(
          `INSERT INTO rithmic_outgoing_files (
             id, filename, sftp_path, row_count, ack_state, submitted_at
           )
           VALUES ($1, $2, $3, 3, 'in_flight', NOW())`,
          [
            duplicateOutgoingId,
            fixture.filename,
            `RithmicTest/coperations/duplicate-${fixture.filename}`,
          ],
        )

        await expect(
          db.markRithmicGrantNotDispatchedStrict({
            batchId: fixture.batchId,
            filename: fixture.filename,
            error: 'ambiguous outgoing filename must not mutate either ledger',
          }),
        ).rejects.toThrow(/could not atomically record not-dispatched/i)

        const { rows } = await query(
          `SELECT
             batch.status AS batch_status,
             batch.failed_at,
             batch.last_error AS batch_error,
             outgoing.id AS outgoing_id,
             outgoing.ack_state,
             outgoing.last_polled_at,
             outgoing.last_error AS outgoing_error
           FROM rithmic_batch_queue AS batch
           JOIN rithmic_outgoing_files AS outgoing
             ON outgoing.filename = $2
          WHERE batch.id = $1
          ORDER BY outgoing.id`,
          [fixture.batchId, fixture.filename],
        )
        expect(rows).toEqual([
          fixture.outgoingId,
          duplicateOutgoingId,
        ].sort().map(outgoingId => ({
          batch_status: 'pending',
          failed_at: null,
          batch_error: null,
          outgoing_id: outgoingId,
          ack_state: 'in_flight',
          last_polled_at: null,
          outgoing_error: null,
        })))
      },
      30_000,
    )
  },
)
