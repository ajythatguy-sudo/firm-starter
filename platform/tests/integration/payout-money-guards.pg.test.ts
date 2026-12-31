import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  deriveAuthnetReversalObservationId,
} from '@/lib/authnet-reversal-evidence'
import {
  normalizeAuthnetSettledChargeEvidence,
  normalizeAuthnetVoidRefusalEvidence,
} from '@/lib/authnet-void-no-effect-evidence'
import {
  PAYOUT_RULES,
  accountTraderSharePct,
} from '@/lib/accountRules'
import {
  buildRequestPayoutCapBasis,
  toPayoutCapBasisProof,
} from '@/lib/payout-cap-proof'
import {
  buildPayoutPaymentTerms,
  payoutTraderNetUsd,
} from '@/lib/payout-dispatch-terms'
import {
  PAYOUT_EVIDENCE_SCHEMA_VERSION,
} from '@/lib/payout-evaluator-revision'
import {
  PAYOUT_TOS_VERSION,
  payoutTosSha256,
  renderPayoutTosText,
  type PayoutTosFacts,
} from '@/lib/payoutTos'
import type {
  TradeseaResetProcessorObservation,
} from '@/lib/tradesea-reset-refund'
import {
  TRADESEA_RESET_REFUND_WORK_B3B2A_PREFLIGHT_SQL,
  getTradeseaResetRefundWorkCatalogAssertionsSql,
} from '@/lib/tradesea-reset-refund-work-schema'
import {
  TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY,
  getTradeseaResetProcessorHardeningCatalogAssertionsSql,
} from '@/lib/tradesea-reset-processor-hardening-schema'
import {
  TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY,
  getTradeseaResetVoidNoEffectCatalogAssertionsSql,
} from '@/lib/tradesea-reset-void-no-effect-schema'
import {
  TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL,
  TRADESEA_ACTIVE_GRANT_INDEX_SQL,
  TRADESEA_ACTIVE_GRANT_MIGRATION_KEY,
  TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL,
  TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL,
  TRADESEA_FUNDED_EVAL_GRANT_MIGRATION_KEY,
  TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL,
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
import {
  PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
  PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL,
} from '@/lib/payout-payment-receipt-schema'

const URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const url = process.env[URL_VAR]

function isDisposableLocal(u: string): boolean {
  try {
    const parsed = new URL(u)
    const hostOk = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
    const dbName = parsed.pathname.replace(/^\//, '')
    return hostOk && /_ci$/.test(dbName)
  } catch { return false }
}
const enabled = !!url && isDisposableLocal(url)
let caseFinalizationPermitOpen = true
const controlEvidenceKeys = generateKeyPairSync('ed25519')
const controlEvidencePublicKeyPem = controlEvidenceKeys.publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString()
const CONTROL_EVIDENCE_KEY_ID = 'it-control-key-1'
const CONTROL_ENVIRONMENT_ID = 'it-rithmic-test'
const CONTROL_SOURCE_ENDPOINT_ID = 'it-direct-current-state'
const CONTROL_IB_ID = 'it-rithmic-ib'
const CONTROL_SFTP_HOST = 'it-rithmic-sftp.example.test'
const CONTROL_SFTP_USER = 'it-rithmic-sftp-user'
const CONTROL_SFTP_HOST_KEY_SHA256 =
  `SHA256:${Buffer.alloc(32, 7).toString('base64')}`
if (url && !enabled) {
  throw new Error(
    `${URL_VAR} must point at localhost/127.0.0.1 with a database whose name ends in _ci. ` +
    'These tests run the full migration, DROP the payout guard index and write rows — refusing.',
  )
}

if (enabled) {
  process.env.POSTGRES_URL = url
  process.env.POSTGRES_URL_NON_POOLING = url
  process.env.AUTHNET_SANDBOX = 'true'
  process.env.RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY =
    controlEvidencePublicKeyPem
  process.env.RITHMIC_CONTROL_EVIDENCE_KEY_ID = CONTROL_EVIDENCE_KEY_ID
  process.env.RITHMIC_CONTROL_ENVIRONMENT_ID = CONTROL_ENVIRONMENT_ID
  process.env.RITHMIC_CONTROL_SOURCE_ENDPOINT_ID =
    CONTROL_SOURCE_ENDPOINT_ID
  process.env.RITHMIC_IB_ID = CONTROL_IB_ID
  process.env.RITHMIC_TARGET_ENV = 'test'
  process.env.RITHMIC_SFTP_HOST = CONTROL_SFTP_HOST
  process.env.RITHMIC_SFTP_PORT = '22'
  process.env.RITHMIC_SFTP_USER = CONTROL_SFTP_USER
  process.env.RITHMIC_SFTP_HOST_KEY_SHA256 =
    CONTROL_SFTP_HOST_KEY_SHA256
  process.env.RITHMIC_OPS_PREFIX = 'RithmicTest/'
}

const localPostgresPool = enabled
  ? new Pool({ connectionString: url, max: 20 })
  : null

if (enabled) {
  const query = (text: string, values?: unknown[]) =>
    localPostgresPool!.query(text, values)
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
      connect: () => localPostgresPool!.connect(),
    },
  )
  const createClient = () => {
    let client: PoolClient | null = null
    return {
      connect: async () => {
        client = await localPostgresPool!.connect()
      },
      query: (text: string, values?: unknown[]) => {
        if (!client) throw new Error('local payout write client is not connected')
        return client.query(text, values)
      },
      end: async () => {
        client?.release()
        client = null
      },
    }
  }
  vi.doMock('@vercel/postgres', () => ({
    sql: taggedSql,
    db: taggedSql,

    createClient,
  }))
  vi.doMock('@/lib/tradesea-release-policy', async () => {
    const actual = await vi.importActual<
      typeof import('@/lib/tradesea-release-policy')
    >('@/lib/tradesea-release-policy')
    return {
      ...actual,
      canFinalizeTradeseaCaseRelease: () =>
        caseFinalizationPermitOpen,

      assertTradeseaReleaseCapability: (
        capability: Parameters<
          typeof actual.assertTradeseaReleaseCapability
        >[0],
      ) => {
        if (capability === 'reset_purchase') return
        return actual.assertTradeseaReleaseCapability(capability)
      },
    }
  })
}

let db: typeof import('@/lib/db')
let sql: typeof import('@vercel/postgres').sql
let caseHolds: typeof import('@/lib/case-vendor-hold-ledger')
let caseFreeze: typeof import('@/lib/case-freeze')
let controlEvidence: typeof import('@/lib/tradesea-control-evidence')
let payoutPipeline: typeof import('@/lib/payout-ai-pipeline')
let resetPurchase: typeof import('@/lib/tradesea-reset-purchase')
let resetRefund: typeof import('@/lib/tradesea-reset-refund')
let resetRefundWork:
  typeof import('@/lib/tradesea-reset-refund-work')
let resetPlan: typeof import('@/lib/tradesea-reset-plan')
let providerProofContractActivatedAt: string | null = null

const ACCOUNT = 'it-acct-1'

function triggerAdmissiblePayoutSnapshot(
  provider = 'volumetrica',
): Record<string, unknown> {
  if (!providerProofContractActivatedAt) {
    throw new Error('provider proof-contract fixture is not initialized')
  }
  return {
    provider,
    evidenceContractVersion: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    proofContractActivatedAt: providerProofContractActivatedAt,
    siblingAccountUniverse: {},
    payoutPaymentTerms: {},
  }
}

const providerProofFixture = triggerAdmissiblePayoutSnapshot

const payload = (over: Record<string, any> = {}) => {
  const userId = over.userId ?? 'it-user-1'
  const accountId = over.accountId ?? ACCOUNT
  const amount = over.amount ?? 1_000
  const paymentMethod = over.paymentMethod ?? 'wise'
  const provider = over.provider ?? 'volumetrica'
  const paymentDetails = over.paymentDetails ?? JSON.stringify({
    type: 'wise',
    accountHolderName: 'IT User',
    email: `${userId}@example.test`,
    country: 'US',
    currency: 'USD',
    reference: 'payout guard integration fixture',
    emailConfirmed: true,
  })
  const identity = db.createPayoutRequestIdentity()
  const splitBasisAt = '2026-07-15T00:00:00.000Z'
  const cap = toPayoutCapBasisProof(buildRequestPayoutCapBasis({
    capturedAt: identity.createdAt,
    accountId,
    requestAmountUsd: amount,
    accountSize: 50_000,
    accountStyle: 'track',
    splitBasisAt,
    legacyMigrationBonus: false,
  }))
  if (!cap) throw new Error('payout cap fixture must be exact')

  const traderSharePct = accountTraderSharePct(splitBasisAt)
  const netEstimate = payoutTraderNetUsd(amount, traderSharePct)
  if (netEstimate == null) {
    throw new Error('payout net fixture must be cent-exact')
  }
  const methodLabel: Record<string, string> = {
    ach: 'Bank transfer (ACH)',
    wire: 'Domestic wire',
    wise: 'Wise (international)',
  }
  const facts: PayoutTosFacts = {
    grossAmount: amount,
    sizeLabel: '$50,000',
    accountRef: 'track 50K',
    methodLabel: methodLabel[paymentMethod] ?? 'Wise (international)',
    traderSharePct,
    netEstimate,
    processingMaxDays: PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS,
  }
  const tosSnapshot = {
    version: PAYOUT_TOS_VERSION,
    facts,
    holder: 'IT User',
  }
  const tosSha256 = payoutTosSha256(renderPayoutTosText(facts))
  const snapshot = {
    ...triggerAdmissiblePayoutSnapshot(provider),
    payoutCapBasis: cap,
  }
  const terms = buildPayoutPaymentTerms({
    payoutId: identity.id,
    accountId,
    requestCreatedAt: identity.createdAt,
    grossAmountUsd: amount,
    paymentMethod,
    paymentDetails,
    tradeDataSnapshot: snapshot,
    payoutTosVersion: PAYOUT_TOS_VERSION,
    payoutTosSha256: tosSha256,
    payoutTosSnapshot: tosSnapshot,
  })
  if (!terms.ok) throw new Error(`payment terms fixture: ${terms.reason}`)
  snapshot.payoutPaymentTerms = terms.terms

  return {
    ...over,
    id: identity.id,
    createdAt: identity.createdAt,
    userId,
    accountId,
    provider,
    amount,
    paymentMethod,
    paymentDetails,
    tradeDataSnapshot: snapshot,
    tosAck: {
      version: PAYOUT_TOS_VERSION,
      signature: 'IT User',
      sha256: tosSha256,
      snapshot: tosSnapshot,
    },
  }
}

describe.skipIf(!enabled)('money guards against a real PostgreSQL', () => {
  beforeAll(async () => {
    ;({ sql } = await import('@vercel/postgres'))
    db = await import('@/lib/db')
    caseHolds = await import('@/lib/case-vendor-hold-ledger')
    caseFreeze = await import('@/lib/case-freeze')
    controlEvidence = await import('@/lib/tradesea-control-evidence')
    payoutPipeline = await import('@/lib/payout-ai-pipeline')
    resetPurchase = await import('@/lib/tradesea-reset-purchase')
    resetRefund = await import('@/lib/tradesea-reset-refund')
    resetRefundWork = await import(
      '@/lib/tradesea-reset-refund-work'
    )
    resetPlan = await import('@/lib/tradesea-reset-plan')

    const init = await db.initDatabase()
    if (!init.success) throw new Error(`initDatabase failed: ${init.error}`)
    providerProofContractActivatedAt =
      await db.getPayoutProviderProofContractActivatedAt()

    await sql.query(
      `INSERT INTO users (
         id, email, password_hash, name, surname, email_verified,
         kyc_status, kyc_provider, kyc_provider_id,
         created_at, updated_at
       )
       VALUES (
         'it-user-1', 'it-user-1@example.test', 'x', 'IT', 'User', TRUE,
         'approved', 'idenfy', 'it-idenfy-user-1',
         NOW(), NOW()
       )
       ON CONFLICT (id) DO UPDATE
         SET email = EXCLUDED.email,
             email_verified = TRUE,
             kyc_status = EXCLUDED.kyc_status,
             kyc_provider = EXCLUDED.kyc_provider,
             kyc_provider_id = EXCLUDED.kyc_provider_id`)
  }, 180_000)

  afterAll(async () => {
    if (!sql) return
    await sql.query(`DELETE FROM payout_requests WHERE account_id LIKE 'it-acct-%'`).catch(() => {})
    await sql.query(`DELETE FROM users WHERE id = 'it-user-1'`).catch(() => {})
    await localPostgresPool?.end()
  })

  const clean = async () => {
    await sql.query(
      `DELETE FROM payout_requests WHERE account_id = ANY($1::text[])`,
      [[ACCOUNT, 'it-acct-2']],
    )
  }
  const inflightCount = async (accountId = ACCOUNT) => {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM payout_requests
        WHERE account_id = $1
          AND status IN ('pending','awaiting_kyc','pending_review','approved','processing')`, [accountId])
    return Number(rows[0].n)
  }

  describe('the migration produces a guard the arbiter can infer', () => {
    it('builds an index that inspection reports as EFFECTIVE', async () => {
      const d = await db.describePayoutDuplicateGuard()
      expect(d.present).toBe(true)
      expect(d.problems).toEqual([])
      expect(d.effective).toBe(true)
    })

    it('certifies the exact trader and affiliate money-authority catalog', async () => {
      await expect(
        db.assertPayoutMoneyAuthoritySchemaReady(),
      ).resolves.toBeUndefined()
    })
  })

  describe('affiliate payout money authority', () => {
    const affiliateId = (label: string) =>
      `it-aff-${label}-${randomBytes(4).toString('hex')}`

    const seedAffiliateUser = async (label: string): Promise<string> => {
      const id = affiliateId(label)
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, created_at, updated_at
         ) VALUES ($1, $2, 'x', 'Affiliate', 'Guard', NOW(), NOW())`,
        [id, `${id}@example.test`],
      )
      return id
    }

    const seedCommission = async (
      affiliateUserId: string,
      amountCents: number,
    ): Promise<void> => {
      await sql.query(
        `INSERT INTO commissions (
           id, affiliate_user_id, referred_user_id, amount, status,
           created_at, commission_type
         ) VALUES ($1, $2, $2, $3, 'pending', NOW(), 'direct')`,
        [affiliateId('commission'), affiliateUserId, amountCents],
      )
    }

    it('blocks raw paid cash while preserving commission-credit finalization', async () => {
      const userId = await seedAffiliateUser('paid-authority')
      const cashClient = await localPostgresPool!.connect()
      try {
        await cashClient.query('BEGIN')
        await cashClient.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method, source,
             payout_kind, txn_reference, approved_at, processed_at
           ) VALUES ($1, $2, 1000, 'paid', 'ach', 'manual', 'cash',
                     $3, NOW(), NOW())`,
          [affiliateId('raw-paid'), userId, affiliateId('raw-ref')],
        )
        await expect(
          cashClient.query('SET CONSTRAINTS trg_affiliate_paid_authority IMMEDIATE'),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'ck_affiliate_paid_authority',
        })
      } finally {
        await cashClient.query('ROLLBACK').catch(() => {})
        cashClient.release()
      }

      const creditClient = await localPostgresPool!.connect()
      try {
        await creditClient.query('BEGIN')
        const creditId = affiliateId('credit')
        await creditClient.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, source, payout_kind,
             credit_idempotency_token, created_at
           ) VALUES ($1, $2, 1000, 'processing', 'commission_credit',
                     'commission_credit', $3, NOW())`,
          [creditId, userId, affiliateId('credit-token')],
        )
        await creditClient.query(
          `UPDATE affiliate_payouts SET status = 'paid', processed_at = NOW()
            WHERE id = $1`,
          [creditId],
        )
        await expect(
          creditClient.query('SET CONSTRAINTS trg_affiliate_paid_authority IMMEDIATE'),
        ).resolves.toBeDefined()
      } finally {
        await creditClient.query('ROLLBACK').catch(() => {})
        creditClient.release()
      }
    })

    it('atomically records operator B payment without rewriting approver A', async () => {
      const userId = await seedAffiliateUser('operator-split')
      await seedCommission(userId, 10_000)
      const payoutId = affiliateId('operator-payout')
      const approvedAt = new Date(Date.now() - 60_000).toISOString()
      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, source,
           payout_kind, approved_at, approved_by, created_at
         ) VALUES ($1, $2, 10000, 'approved', 'ach', 'request', 'cash',
                   $3, 'admin-approver-a', $3)`,
        [payoutId, userId, approvedAt],
      )
      const sentAt = new Date().toISOString()
      const providerReference = affiliateId('operator-mercury-ref')

      await expect(db.recordAffiliatePayoutExternalPayment({
        payoutId,
        attestation: {
          actorId: 'admin-recorder-b',
          actorEmail: 'recorder-b@example.test',
          paymentRail: 'mercury',
          providerReference,
          sentAt,
          affirmativelyAttested: true,
        },
      })).resolves.toMatchObject({ status: 'paid' })

      const { rows } = await sql.query(
        `SELECT payout.status, payout.approved_by, payout.txn_reference,
                payout.commissions_settled_cents,
                receipt.actor_id, receipt.actor_email,
                commission.status AS commission_status
           FROM affiliate_payouts AS payout
           JOIN affiliate_payout_payment_receipts AS receipt
             ON receipt.affiliate_payout_id = payout.id
           JOIN commissions AS commission
             ON commission.affiliate_user_id = payout.affiliate_user_id
          WHERE payout.id = $1`,
        [payoutId],
      )
      expect(rows[0]).toMatchObject({
        status: 'paid',
        approved_by: 'admin-approver-a',
        txn_reference: providerReference,
        commissions_settled_cents: '10000',
        actor_id: 'admin-recorder-b',
        actor_email: 'recorder-b@example.test',
        commission_status: 'paid',
      })

      await expect(sql.query(
        `UPDATE affiliate_payout_payment_receipts
            SET actor_email = 'tampered@example.test'
          WHERE affiliate_payout_id = $1`,
        [payoutId],
      )).rejects.toMatchObject({ code: '55000' })

      const freezeClient = await localPostgresPool!.connect()
      try {
        await freezeClient.query('BEGIN')
        await freezeClient.query(
          `UPDATE affiliate_payouts SET amount = amount + 1 WHERE id = $1`,
          [payoutId],
        )
        await expect(
          freezeClient.query('SET CONSTRAINTS trg_affiliate_paid_authority IMMEDIATE'),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'ck_affiliate_paid_evidence_immutable',
        })
      } finally {
        await freezeClient.query('ROLLBACK').catch(() => {})
        freezeClient.release()
      }
    })

    it('refuses operator-paid authority after any provider handoff', async () => {
      const userId = await seedAffiliateUser('operator-provider-race')
      await seedCommission(userId, 2_000)
      const payoutId = affiliateId('operator-provider-payout')
      const approvedAt = new Date(Date.now() - 60_000).toISOString()
      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, source,
           payout_kind, approved_at, approved_by, created_at,
           mercury_send_status
         ) VALUES ($1, $2, 2000, 'approved', 'ach', 'request', 'cash',
                   $3, 'admin-a', $3, 'proposing')`,
        [payoutId, userId, approvedAt],
      )
      const sentAt = new Date().toISOString()
      await expect(db.recordAffiliatePayoutExternalPayment({
        payoutId,
        attestation: {
          actorId: 'admin-b',
          actorEmail: 'admin-b@example.test',
          paymentRail: 'mercury',
          providerReference: affiliateId('manual-ref'),
          sentAt,
          affirmativelyAttested: true,
        },
      })).rejects.toThrow('already entered a provider handoff')

      const directClient = await localPostgresPool!.connect()
      try {
        await directClient.query('BEGIN')
        const directRef = affiliateId('direct-ref')
        await directClient.query(
          `INSERT INTO affiliate_payout_payment_receipts (
             id, affiliate_payout_id, from_status, attestation_kind,
             actor_id, actor_email, payment_rail, provider_reference,
             amount_cents, currency, provider_terminal_state, sent_at,
             evidence_source, evidence_sha256, affirmatively_attested
           ) VALUES ($1,$2,'approved','operator','admin-b',
                     'admin-b@example.test','mercury',$3,2000,'USD',
                     'approved',$4,'mercury_dashboard',repeat('a',64),TRUE)`,
          [affiliateId('receipt'), payoutId, directRef, sentAt],
        )
        await directClient.query(
          `UPDATE affiliate_payouts
              SET status = 'paid', processed_at = $2, txn_reference = $3,
                  commissions_settled_cents = 2000
            WHERE id = $1`,
          [payoutId, sentAt, directRef],
        )
        await expect(
          directClient.query('SET CONSTRAINTS trg_affiliate_paid_authority IMMEDIATE'),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'ck_affiliate_paid_authority',
        })
      } finally {
        await directClient.query('ROLLBACK').catch(() => {})
        directClient.release()
      }
    })

    it('serializes exact manual payment recording and never clamps sent money', async () => {
      const userId = await seedAffiliateUser('manual-race')
      await seedCommission(userId, 10_000)
      const sentAt = new Date().toISOString()
      const [left, right] = await Promise.all([
        db.createManualAffiliatePayout({
          affiliateUserId: userId,
          amount: 10_000,
          payoutMethod: 'ach',
          attestation: {
            actorId: 'admin-left', actorEmail: 'left@example.test',
            paymentRail: 'mercury', providerReference: affiliateId('left-ref'),
            sentAt, affirmativelyAttested: true,
          },
        }),
        db.createManualAffiliatePayout({
          affiliateUserId: userId,
          amount: 10_000,
          payoutMethod: 'ach',
          attestation: {
            actorId: 'admin-right', actorEmail: 'right@example.test',
            paymentRail: 'mercury', providerReference: affiliateId('right-ref'),
            sentAt, affirmativelyAttested: true,
          },
        }),
      ])
      expect([left, right].filter(Boolean)).toHaveLength(1)
      const counts = await sql.query(
        `SELECT COUNT(*) FILTER (WHERE affiliate_payouts.status = 'paid')::int AS payouts,
                COUNT(*) FILTER (
                  WHERE commissions.status IN ('pending','approved')
                )::int AS unsettled
           FROM affiliate_payouts
           FULL JOIN commissions
             ON commissions.affiliate_user_id = affiliate_payouts.affiliate_user_id
          WHERE COALESCE(
                  affiliate_payouts.affiliate_user_id,
                  commissions.affiliate_user_id
                ) = $1`,
        [userId],
      )
      expect(counts.rows[0].payouts).toBe(1)
      expect(counts.rows[0].unsettled).toBe(0)

      const shortUser = await seedAffiliateUser('manual-no-clamp')
      await seedCommission(shortUser, 5_000)
      await expect(db.createManualAffiliatePayout({
        affiliateUserId: shortUser,
        amount: 10_000,
        payoutMethod: 'ach',
        attestation: {
          actorId: 'admin-exact', actorEmail: 'exact@example.test',
          paymentRail: 'mercury', providerReference: affiliateId('exact-ref'),
          sentAt, affirmativelyAttested: true,
        },
      })).resolves.toBeNull()
      const shortState = await sql.query(
        `SELECT
           (SELECT COUNT(*)::int FROM affiliate_payouts
             WHERE affiliate_user_id = $1) AS payouts,
           (SELECT status FROM commissions
             WHERE affiliate_user_id = $1 LIMIT 1) AS commission_status`,
        [shortUser],
      )
      expect(shortState.rows[0]).toMatchObject({
        payouts: 0,
        commission_status: 'pending',
      })
    })

    it('enforces one global case-insensitive provider reference across both ledgers', async () => {
      const affiliateUser = await seedAffiliateUser('registry-affiliate')
      const ref = affiliateId('global-ref')
      const client = await localPostgresPool!.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `INSERT INTO payout_requests (
             id, user_id, account_id, amount, status, payment_method,
             payment_details, trade_data_snapshot, mercury_request_id,
             created_at, updated_at
           ) VALUES ($1, 'it-user-1', $2, 1000, 'pending', 'ach', '{}',
                     $4::jsonb, $3, NOW(), NOW())`,
          [
            affiliateId('trader-payout'), affiliateId('trader-account'), ref,
            JSON.stringify(triggerAdmissiblePayoutSnapshot()),
          ],
        )
        await expect(client.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, mercury_request_id
           ) VALUES ($1,$2,1000,'pending','ach','cash',$3)`,
          [affiliateId('affiliate-payout'), affiliateUser, ref.toUpperCase()],
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })
      } finally {
        await client.query('ROLLBACK').catch(() => {})
        client.release()
      }

      const reverseUser = await seedAffiliateUser('registry-reverse')
      const reverseRef = affiliateId('reverse-ref')
      const reverse = await localPostgresPool!.connect()
      try {
        await reverse.query('BEGIN')
        await reverse.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, wise_transfer_id, txn_reference
           ) VALUES ($1,$2,1000,'pending','wise','cash',$3,$4)`,
          [affiliateId('affiliate-alias'), reverseUser, reverseRef, reverseRef.toUpperCase()],
        )
        await expect(reverse.query(
          `INSERT INTO payout_requests (
             id, user_id, account_id, amount, status, payment_method,
             payment_details, trade_data_snapshot, wise_transfer_id,
             created_at, updated_at
           ) VALUES ($1, 'it-user-1', $2, 1000, 'pending', 'wise', '{}',
                     $4::jsonb, $3, NOW(), NOW())`,
          [
            affiliateId('trader-reverse'), affiliateId('trader-account'), reverseRef,
            JSON.stringify(triggerAdmissiblePayoutSnapshot()),
          ],
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })
      } finally {
        await reverse.query('ROLLBACK').catch(() => {})
        reverse.release()
      }
    })

    it('does not classify repeated legacy affiliate notes as provider identities', async () => {
      const client = await localPostgresPool!.connect()
      let mutationTransactionOpen = false
      const leftUser = affiliateId('legacy-note-left-user')
      const rightUser = affiliateId('legacy-note-right-user')
      const leftPayout = affiliateId('legacy-note-left-payout')
      const rightPayout = affiliateId('legacy-note-right-payout')
      const legacyNote = 'legacy operator batch note'
      const expectedLegacyOwner = `legacy:${createHash('md5')
        .update(`mercury:${legacyNote}`)
        .digest('hex')}`
      try {

        await client.query(
          `DROP TRIGGER IF EXISTS
             trg_affiliate_payouts_reserve_provider_references
             ON affiliate_payouts`,
        )
        await client.query(
          `INSERT INTO users (
             id, email, password_hash, name, surname, created_at, updated_at
           ) VALUES
             ($1, $2, 'x', 'Legacy', 'Left', NOW(), NOW()),
             ($3, $4, 'x', 'Legacy', 'Right', NOW(), NOW())`,
          [
            leftUser,
            `${leftUser}@example.test`,
            rightUser,
            `${rightUser}@example.test`,
          ],
        )
        await client.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, source, txn_reference
           ) VALUES
             ($1, $2, 1000, 'rejected', 'ach', 'cash', 'manual', $5),
             ($3, $4, 1000, 'rejected', 'ach', 'cash', 'manual', $5)`,
          [leftPayout, leftUser, rightPayout, rightUser, legacyNote],
        )

        await expect(
          client.query(PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL),
        ).resolves.toBeDefined()
        await expect(
          client.query(PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL),
        ).resolves.toBeDefined()

        const legacyReservation = await client.query(
          `SELECT COUNT(*)::int AS count,
                  MIN(source_kind) AS source_kind,
                  MIN(source_column) AS source_column,
                  MIN(payout_request_id) AS owner
             FROM payout_provider_reference_registry
            WHERE payment_rail = 'mercury'
              AND normalized_reference = LOWER($1)`,
          [legacyNote],
        )
        expect(legacyReservation.rows[0]).toMatchObject({
          count: 1,
          source_kind: 'affiliate_legacy_reference',
          source_column: 'legacy_untyped_txn_reference',
          owner: expectedLegacyOwner,
        })

        await client.query('BEGIN')
        mutationTransactionOpen = true
        await client.query('SAVEPOINT reject_legacy_note_reuse')
        await expect(client.query(
          `UPDATE affiliate_payouts
              SET mercury_request_id = $2
            WHERE id = $1`,
          [leftPayout, legacyNote],
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })
        await client.query('ROLLBACK TO SAVEPOINT reject_legacy_note_reuse')
      } finally {
        if (mutationTransactionOpen) {
          await client.query('ROLLBACK').catch(() => {})
        }
        await client.query(
          `DELETE FROM affiliate_payouts WHERE id = ANY($1::text[])`,
          [[leftPayout, rightPayout]],
        ).catch(() => {})
        await client.query(
          `DELETE FROM users WHERE id = ANY($1::text[])`,
          [[leftUser, rightUser]],
        ).catch(() => {})
        await client.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        ).catch(() => {})
        client.release()
      }
    })

    it('fails closed when a legacy memo overlaps another canonical provider owner', async () => {
      const client = await localPostgresPool!.connect()
      const canonicalUser = affiliateId('legacy-overlap-canonical-user')
      const memoUser = affiliateId('legacy-overlap-memo-user')
      const canonicalPayout = affiliateId('legacy-overlap-canonical-payout')
      const memoPayout = affiliateId('legacy-overlap-memo-payout')
      const overlappingReference = affiliateId('legacy-overlap-reference')
      try {
        await client.query(
          `DROP TRIGGER IF EXISTS
             trg_affiliate_payouts_reserve_provider_references
             ON affiliate_payouts`,
        )
        await client.query(
          `INSERT INTO users (
             id, email, password_hash, name, surname, created_at, updated_at
           ) VALUES
             ($1, $2, 'x', 'Canonical', 'Owner', NOW(), NOW()),
             ($3, $4, 'x', 'Legacy', 'Memo', NOW(), NOW())`,
          [
            canonicalUser,
            `${canonicalUser}@example.test`,
            memoUser,
            `${memoUser}@example.test`,
          ],
        )
        await client.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, source, mercury_request_id, txn_reference
           ) VALUES
             ($1, $2, 1000, 'rejected', 'ach', 'cash', 'request', $5, NULL),
             ($3, $4, 1000, 'rejected', 'ach', 'cash', 'manual', NULL, $5)`,
          [
            canonicalPayout,
            canonicalUser,
            memoPayout,
            memoUser,
            overlappingReference,
          ],
        )

        await expect(client.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })

        const unchanged = await client.query(
          `SELECT COUNT(*)::int AS rows,
                  COUNT(*) FILTER (
                    WHERE mercury_request_id = $2
                  )::int AS canonical_rows,
                  COUNT(*) FILTER (
                    WHERE txn_reference = $2
                  )::int AS memo_rows
             FROM affiliate_payouts
            WHERE id = ANY($1::text[])`,
          [[canonicalPayout, memoPayout], overlappingReference],
        )
        expect(unchanged.rows[0]).toMatchObject({
          rows: 2,
          canonical_rows: 1,
          memo_rows: 1,
        })
      } finally {
        await client.query(
          `DELETE FROM affiliate_payouts WHERE id = ANY($1::text[])`,
          [[canonicalPayout, memoPayout]],
        ).catch(() => {})
        await client.query(
          `DELETE FROM users WHERE id = ANY($1::text[])`,
          [[canonicalUser, memoUser]],
        ).catch(() => {})
        await client.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        ).catch(() => {})
        client.release()
      }
    })

    it('fails closed when a legacy memo overlaps a trader-owned provider reference', async () => {
      const client = await localPostgresPool!.connect()
      const memoUser = affiliateId('legacy-trader-overlap-user')
      const memoPayout = affiliateId('legacy-trader-overlap-payout')
      const traderReference = affiliateId('legacy-trader-overlap-ref').toLowerCase()
      const traderPayoutId = affiliateId('trader-overlap-request')
      let registrySeeded = false
      try {
        await client.query(
          `DROP TRIGGER IF EXISTS
             trg_affiliate_payouts_reserve_provider_references
             ON affiliate_payouts`,
        )

        await client.query(
          `INSERT INTO payout_provider_reference_registry (
             payment_rail, normalized_reference, source_kind, source_column,
             payout_request_id
           ) VALUES ('mercury', $1, 'payout_request', 'mercury_request_id', $2)`,
          [traderReference, traderPayoutId],
        )
        registrySeeded = true
        await client.query(
          `INSERT INTO users (
             id, email, password_hash, name, surname, created_at, updated_at
           ) VALUES ($1, $2, 'x', 'Legacy', 'Memo', NOW(), NOW())`,
          [memoUser, `${memoUser}@example.test`],
        )
        await client.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, source, mercury_request_id, txn_reference
           ) VALUES ($1, $2, 1000, 'rejected', 'ach', 'cash', 'manual', NULL, $3)`,
          [memoPayout, memoUser, traderReference],
        )

        await expect(client.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })

        const registryUnchanged = await client.query(
          `SELECT source_kind, payout_request_id
             FROM payout_provider_reference_registry
            WHERE payment_rail = 'mercury' AND normalized_reference = $1`,
          [traderReference],
        )
        expect(registryUnchanged.rows).toEqual([
          { source_kind: 'payout_request', payout_request_id: traderPayoutId },
        ])
      } finally {
        await client.query(
          `DELETE FROM affiliate_payouts WHERE id = $1`,
          [memoPayout],
        ).catch(() => {})
        await client.query(
          `DELETE FROM users WHERE id = $1`,
          [memoUser],
        ).catch(() => {})
        if (registrySeeded) {
          await client.query(
            `ALTER TABLE payout_provider_reference_registry
               DISABLE TRIGGER trg_payout_provider_reference_registry_append_only`,
          ).catch(() => {})
          await client.query(
            `DELETE FROM payout_provider_reference_registry
              WHERE payment_rail = 'mercury' AND normalized_reference = $1`,
            [traderReference],
          ).catch(() => {})
          await client.query(
            `ALTER TABLE payout_provider_reference_registry
               ENABLE ALWAYS TRIGGER trg_payout_provider_reference_registry_append_only`,
          ).catch(() => {})
        }
        await client.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        ).catch(() => {})
        client.release()
      }
    })

    it('waits for an active old writer and backfills its committed provider reference', async () => {
      const writer = await localPostgresPool!.connect()
      const migrator = await localPostgresPool!.connect()
      const userId = affiliateId('registry-active-writer-user')
      const payoutId = affiliateId('registry-active-writer-payout')
      const providerReference = affiliateId('registry-active-writer-ref')
      let writerOpen = false
      let migrationPromise: Promise<unknown> | null = null
      try {
        await migrator.query(
          `DROP TRIGGER IF EXISTS
             trg_affiliate_payouts_reserve_provider_references
             ON affiliate_payouts`,
        )
        await migrator.query(
          `INSERT INTO users (
             id, email, password_hash, name, surname, created_at, updated_at
           ) VALUES ($1, $2, 'x', 'Active', 'Writer', NOW(), NOW())`,
          [userId, `${userId}@example.test`],
        )
        const migrationPid = Number(
          (await migrator.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        )

        await writer.query('BEGIN')
        writerOpen = true
        await writer.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, source, mercury_request_id
           ) VALUES ($1, $2, 1000, 'rejected', 'ach', 'cash',
                     'request', $3)`,
          [payoutId, userId, providerReference],
        )

        migrationPromise = migrator.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        )
        let migrationWaiting = false
        for (let attempt = 0; attempt < 200; attempt++) {
          const observed = await writer.query(
            `SELECT EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_locks AS relation_lock
                WHERE relation_lock.pid = $1
                  AND relation_lock.relation =
                        'public.affiliate_payouts'::pg_catalog.regclass
                  AND relation_lock.mode = 'ExclusiveLock'
                  AND relation_lock.granted IS FALSE
             ) AS observed`,
            [migrationPid],
          )
          if (observed.rows[0]?.observed === true) {
            migrationWaiting = true
            break
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        expect(migrationWaiting).toBe(true)

        await writer.query('COMMIT')
        writerOpen = false
        await expect(migrationPromise).resolves.toBeDefined()

        const reservation = await migrator.query(
          `SELECT source_kind, source_column, payout_request_id
             FROM payout_provider_reference_registry
            WHERE payment_rail = 'mercury'
              AND normalized_reference = LOWER($1)`,
          [providerReference],
        )
        expect(reservation.rows).toEqual([{
          source_kind: 'affiliate_payout',
          source_column: 'mercury_request_id',
          payout_request_id: payoutId,
        }])
      } finally {
        if (writerOpen) {
          await writer.query('ROLLBACK').catch(() => {})
        }
        if (migrationPromise) {
          await Promise.allSettled([migrationPromise])
        }
        await migrator.query(
          `DELETE FROM affiliate_payouts WHERE id = $1`,
          [payoutId],
        ).catch(() => {})
        await migrator.query(
          `DELETE FROM users WHERE id = $1`,
          [userId],
        ).catch(() => {})
        await migrator.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        ).catch(() => {})
        writer.release()
        migrator.release()
      }
    }, 15_000)

    it('drains an old affiliate writer before backfill and reserves its provider reference', async () => {
      const blocker = await localPostgresPool!.connect()
      const migrator = await localPostgresPool!.connect()
      const writer = await localPostgresPool!.connect()
      const userId = affiliateId('registry-migration-writer-user')
      const payoutId = affiliateId('registry-migration-writer-payout')
      const providerReference = affiliateId('registry-migration-writer-ref')
      let blockerOpen = false
      let migrationPromise: Promise<unknown> | null = null
      let writerPromise: Promise<unknown> | null = null

      const waitForRelationLock = async (input: {
        pid: number
        mode: 'ExclusiveLock' | 'RowExclusiveLock'
        granted: boolean
      }): Promise<void> => {
        for (let attempt = 0; attempt < 200; attempt++) {
          const observed = await blocker.query(
            `SELECT EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_locks AS relation_lock
                WHERE relation_lock.pid = $1
                  AND relation_lock.relation =
                        'public.affiliate_payouts'::pg_catalog.regclass
                  AND relation_lock.mode = $2
                  AND relation_lock.granted = $3
             ) AS observed`,
            [input.pid, input.mode, input.granted],
          )
          if (observed.rows[0]?.observed === true) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error(
          `timed out waiting for ${input.mode} granted=${input.granted}`,
        )
      }

      try {
        await migrator.query(
          `DROP TRIGGER IF EXISTS
             trg_affiliate_payouts_reserve_provider_references
             ON affiliate_payouts`,
        )
        await migrator.query(
          `INSERT INTO users (
             id, email, password_hash, name, surname, created_at, updated_at
           ) VALUES ($1, $2, 'x', 'Migration', 'Writer', NOW(), NOW())`,
          [userId, `${userId}@example.test`],
        )

        const migrationPid = Number(
          (await migrator.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        )
        const writerPid = Number(
          (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        )

        await blocker.query('BEGIN')
        blockerOpen = true
        await blocker.query(
          `LOCK TABLE public.payout_provider_reference_registry
             IN ACCESS EXCLUSIVE MODE`,
        )

        migrationPromise = migrator.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        )
        await waitForRelationLock({
          pid: migrationPid,
          mode: 'ExclusiveLock',
          granted: true,
        })

        writerPromise = writer.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, source, mercury_request_id
           ) VALUES ($1, $2, 1000, 'rejected', 'ach', 'cash',
                     'request', $3)`,
          [payoutId, userId, providerReference],
        )
        await waitForRelationLock({
          pid: writerPid,
          mode: 'RowExclusiveLock',
          granted: false,
        })

        await blocker.query('COMMIT')
        blockerOpen = false
        await expect(migrationPromise).resolves.toBeDefined()
        await expect(writerPromise).resolves.toBeDefined()

        const reservation = await migrator.query(
          `SELECT source_kind, source_column, payout_request_id
             FROM payout_provider_reference_registry
            WHERE payment_rail = 'mercury'
              AND normalized_reference = LOWER($1)`,
          [providerReference],
        )
        expect(reservation.rows).toEqual([{
          source_kind: 'affiliate_payout',
          source_column: 'mercury_request_id',
          payout_request_id: payoutId,
        }])
      } finally {
        if (blockerOpen) {
          await blocker.query('ROLLBACK').catch(() => {})
        }
        await Promise.allSettled([
          ...(migrationPromise ? [migrationPromise] : []),
          ...(writerPromise ? [writerPromise] : []),
        ])
        await migrator.query(
          `DELETE FROM affiliate_payouts WHERE id = $1`,
          [payoutId],
        ).catch(() => {})
        await migrator.query(
          `DELETE FROM users WHERE id = $1`,
          [userId],
        ).catch(() => {})
        await migrator.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        ).catch(() => {})
        blocker.release()
        migrator.release()
        writer.release()
      }
    }, 15_000)

    it('retains provider reservations until exact terminal not-sent evidence exists', async () => {
      const userId = await seedAffiliateUser('release-guard')
      const payoutId = affiliateId('release-proposing')
      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, payout_kind,
           mercury_send_status
         ) VALUES ($1,$2,1000,'approved','ach','cash','proposing')`,
        [payoutId, userId],
      )
      await expect(sql.query(
        `UPDATE affiliate_payouts SET status = 'rejected' WHERE id = $1`,
        [payoutId],
      )).rejects.toMatchObject({
        code: '23514',
        constraint: 'ck_affiliate_cash_reservation_release_authority',
      })
      await expect(sql.query(
        `UPDATE affiliate_payouts SET amount = amount + 1 WHERE id = $1`,
        [payoutId],
      )).rejects.toMatchObject({
        code: '23514',
        constraint: 'ck_affiliate_provider_bound_terms',
      })

      const terminalUser = await seedAffiliateUser('release-terminal')
      const terminalId = affiliateId('release-terminal-payout')
      const terminalRef = affiliateId('release-terminal-ref')
      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, payout_kind,
           mercury_request_id, mercury_send_status
         ) VALUES ($1,$2,1000,'approved','ach','cash',$3,'pendingApproval')`,
        [terminalId, terminalUser, terminalRef],
      )
      await sql.query(
        `INSERT INTO affiliate_mercury_send_audit (
           affiliate_payout_id, endpoint, response_status, response_body,
           mercury_request_id
         ) VALUES ($1,'POST /account/test-account/transactions',200,$2::jsonb,$3)`,
        [terminalId, JSON.stringify({ status: 'failed' }), terminalRef],
      )
      await expect(sql.query(
        `UPDATE affiliate_payouts
            SET status = 'rejected', mercury_send_status = 'rejected',
                mercury_send_terminal_at = NOW()
          WHERE id = $1`,
        [terminalId],
      )).resolves.toMatchObject({ rowCount: 1 })

      const cancelledUser = await seedAffiliateUser('release-cancelled')
      const cancelledId = affiliateId('release-cancelled-payout')
      const cancelledRef = affiliateId('release-cancelled-ref')
      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, payout_kind,
           mercury_request_id, mercury_send_status
         ) VALUES ($1,$2,1000,'approved','ach','cash',$3,'pendingApproval')`,
        [cancelledId, cancelledUser, cancelledRef],
      )
      await sql.query(
        `INSERT INTO affiliate_mercury_send_audit (
           affiliate_payout_id, endpoint, response_status, response_body,
           mercury_request_id
         ) VALUES ($1,'POST /account/test-account/transactions',200,$2::jsonb,$3)`,
        [cancelledId, JSON.stringify({ status: 'cancelled' }), cancelledRef],
      )
      await expect(sql.query(
        `UPDATE affiliate_payouts
            SET status = 'rejected', mercury_send_status = 'cancelled',
                mercury_send_terminal_at = NOW()
          WHERE id = $1`,
        [cancelledId],
      )).resolves.toMatchObject({ rowCount: 1 })
    })

    it.each([
      {
        rail: 'mercury' as const,
        method: 'ach',
        referenceColumn: 'mercury_request_id',
        statusColumn: 'mercury_send_status',
        terminalColumn: 'mercury_send_terminal_at',
        terminalStatus: 'approved',
        rawTerminalStatus: 'sent',
        nonterminalStatus: 'approved',
        auditTable: 'affiliate_mercury_send_audit',
        auditReferenceColumn: 'mercury_request_id',
        endpoint: 'POST /account/test-account/transactions',
        evidenceSource: 'mercury_poll' as const,
      },
      {
        rail: 'wise' as const,
        method: 'wise',
        referenceColumn: 'wise_transfer_id',
        statusColumn: 'wise_send_status',
        terminalColumn: 'wise_send_terminal_at',
        terminalStatus: 'outgoing_payment_sent',
        rawTerminalStatus: 'outgoing_payment_sent',
        nonterminalStatus: 'incoming_payment_waiting',
        auditTable: 'affiliate_wise_send_audit',
        auditReferenceColumn: 'wise_transfer_id',
        endpoint: 'GET /v1/transfers/test-transfer',
        evidenceSource: 'wise_poll' as const,
      },
    ])('requires exact terminal $rail audit truth before provider-paid authority', async config => {
      const userId = await seedAffiliateUser(`terminal-audit-${config.rail}`)
      await seedCommission(userId, 3_000)
      const payoutId = affiliateId(`terminal-audit-payout-${config.rail}`)
      const providerReference = affiliateId(`terminal-audit-ref-${config.rail}`)
      const sentAt = new Date().toISOString()

      await sql.query(
        `INSERT INTO affiliate_payouts (
           id, affiliate_user_id, amount, status, payout_method, source,
           payout_kind, approved_at, approved_by, created_at,
           ${config.referenceColumn}, ${config.statusColumn}, ${config.terminalColumn}
         ) VALUES ($1,$2,3000,'approved',$3,'request','cash',
                   ($6::timestamptz AT TIME ZONE 'UTC') - INTERVAL '1 minute',
                   'system:auto',
                   ($6::timestamptz AT TIME ZONE 'UTC') - INTERVAL '2 minutes',
                   $4,$5,$6::timestamptz)`,
        [
          payoutId,
          userId,
          config.method,
          providerReference,
          config.terminalStatus,
          sentAt,
        ],
      )
      await sql.query(
        `INSERT INTO ${config.auditTable} (
           affiliate_payout_id, endpoint, response_status, response_body,
           ${config.auditReferenceColumn}
         ) VALUES ($1,$2,200,$3::jsonb,$4)`,
        [
          payoutId,
          config.endpoint,
          JSON.stringify({ status: config.nonterminalStatus }),
          providerReference,
        ],
      )

      await expect(db.recordAffiliateProviderPayment({
        payoutId,
        paymentRail: config.rail,
        providerReference,
        sentAt,
        evidenceSource: config.evidenceSource,
      })).rejects.toThrow('durable typed bot audit evidence')
      await expect(sql.query(
        `SELECT status FROM affiliate_payouts WHERE id = $1`,
        [payoutId],
      )).resolves.toMatchObject({ rows: [{ status: 'approved' }] })

      const forged = await localPostgresPool!.connect()
      try {
        await forged.query('BEGIN')
        await forged.query(
          `INSERT INTO affiliate_payout_payment_receipts (
             id, affiliate_payout_id, from_status, attestation_kind,
             actor_id, actor_email, payment_rail, provider_reference,
             amount_cents, currency, provider_terminal_state, sent_at,
             evidence_source, evidence_sha256, affirmatively_attested
           ) VALUES ($1,$2,'approved','provider','system:provider',
                     'provider-callback@example.com',$3,$4,3000,'USD',
                     $5,$6,$7,repeat('a',64),TRUE)`,
          [
            affiliateId(`forged-receipt-${config.rail}`),
            payoutId,
            config.rail,
            providerReference,
            config.terminalStatus,
            sentAt,
            config.evidenceSource,
          ],
        )
        await forged.query(
          `UPDATE affiliate_payouts
              SET status = 'paid', processed_at = $2,
                  txn_reference = $3, commissions_settled_cents = amount
            WHERE id = $1`,
          [payoutId, sentAt, providerReference],
        )
        await expect(
          forged.query('SET CONSTRAINTS trg_affiliate_paid_authority IMMEDIATE'),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'ck_affiliate_paid_authority',
        })
      } finally {
        await forged.query('ROLLBACK').catch(() => {})
        forged.release()
      }

      await sql.query(
        `INSERT INTO ${config.auditTable} (
           affiliate_payout_id, endpoint, response_status, response_body,
           ${config.auditReferenceColumn}
         ) VALUES ($1,$2,200,$3::jsonb,$4)`,
        [
          payoutId,
          config.endpoint,
          JSON.stringify({ status: config.rawTerminalStatus }),
          providerReference,
        ],
      )
      await expect(db.recordAffiliateProviderPayment({
        payoutId,
        paymentRail: config.rail,
        providerReference,
        sentAt,
        evidenceSource: config.evidenceSource,
      })).resolves.toMatchObject({ status: 'paid' })
    })

    it('fails schema install on dirty affiliate references and detects catalog tampering', async () => {
      const firstUser = await seedAffiliateUser('dirty-ref-left')
      const secondUser = await seedAffiliateUser('dirty-ref-right')
      const dirty = await localPostgresPool!.connect()
      try {
        await dirty.query('BEGIN')
        await dirty.query(
          `ALTER TABLE affiliate_payouts
             DISABLE TRIGGER trg_affiliate_payouts_reserve_provider_references`,
        )
        const duplicate = affiliateId('dirty-shared')
        await dirty.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method,
             payout_kind, mercury_request_id
           ) VALUES
             ($1,$2,1000,'pending','ach','cash',$5),
             ($3,$4,1000,'pending','ach','cash',upper($5))`,
          [affiliateId('dirty-left'), firstUser, affiliateId('dirty-right'), secondUser, duplicate],
        )
        await expect(dirty.query(
          PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL,
        )).rejects.toMatchObject({
          code: '23505',
          constraint: 'uq_payout_provider_reference_global_ci',
        })
      } finally {
        await dirty.query('ROLLBACK').catch(() => {})
        dirty.release()
      }

      await sql.query(
        `ALTER TABLE affiliate_payout_payment_receipts
           DISABLE TRIGGER trg_affiliate_payment_receipts_reject_truncate`,
      )
      await expect(
        db.assertPayoutMoneyAuthoritySchemaReady(),
      ).rejects.toThrow('triggers')
      const restored = await db.initDatabase()
      expect(restored.success).toBe(true)
      await expect(
        db.assertPayoutMoneyAuthoritySchemaReady(),
      ).resolves.toBeUndefined()

      await sql.query(
        `ALTER TABLE payout_provider_reference_registry
           DROP CONSTRAINT payout_provider_reference_registry_source_kind_check;
         ALTER TABLE payout_provider_reference_registry
           ADD CONSTRAINT payout_provider_reference_registry_source_kind_check
           CHECK (
             source_kind IN (
               'payout_request', 'payment_receipt', 'affiliate_payout',
               'affiliate_legacy_reference', 'forged_source'
             )
           )`,
      )
      await expect(
        db.assertPayoutMoneyAuthoritySchemaReady(),
      ).rejects.toThrow('constraints')
      const exactCheckRestored = await db.initDatabase()
      expect(exactCheckRestored.success).toBe(true)
      await expect(
        db.assertPayoutMoneyAuthoritySchemaReady(),
      ).resolves.toBeUndefined()
    })

    it('serializes mixed-version cash and credit reservation writes in the database', async () => {
      const userId = await seedAffiliateUser('mixed-reservation')
      const cash = await localPostgresPool!.connect()
      const credit = await localPostgresPool!.connect()
      try {
        await cash.query('BEGIN')
        await credit.query('BEGIN')
        await cash.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_method, payout_kind
           ) VALUES ($1,$2,1000,'approved','ach','cash')`,
          [affiliateId('mixed-cash'), userId],
        )
        let creditSettled = false
        const creditInsertOutcome = credit.query(
          `INSERT INTO affiliate_payouts (
             id, affiliate_user_id, amount, status, payout_kind,
             credit_idempotency_token
           ) VALUES ($1,$2,1000,'processing','commission_credit',$3)`,
          [affiliateId('mixed-credit'), userId, affiliateId('mixed-token')],
        ).then(
          value => ({ status: 'fulfilled' as const, value }),
          error => ({ status: 'rejected' as const, error }),
        ).finally(() => { creditSettled = true })
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(creditSettled).toBe(false)
        await cash.query('COMMIT')
        await expect(creditInsertOutcome).resolves.toMatchObject({
          status: 'rejected',
          error: { code: '23505' },
        })
      } finally {
        await cash.query('ROLLBACK').catch(() => {})
        await credit.query('ROLLBACK').catch(() => {})
        cash.release()
        credit.release()
      }
    })
  })

  describe('immutable external payout payment receipts', () => {
    it('enforces append-only evidence and both exactly-once keys', async () => {
      const client = await localPostgresPool!.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `INSERT INTO payout_requests (
             id, user_id, account_id, amount, status, approval_mode,
             manual_approval_generation,
             payment_method, payment_details, trade_data_snapshot,
             created_at, updated_at
           ) VALUES
             ('it-receipt-payout-1', 'it-user-1', 'it-receipt-account-1',
              1000, 'pending', NULL, 0, 'wise', '{}', $1::jsonb,
              '2026-01-01T00:00:00Z', NOW()),
             ('it-receipt-payout-2', 'it-user-1', 'it-receipt-account-2',
              1000, 'pending', NULL, 0, 'wise', '{}', $1::jsonb,
              '2026-01-01T00:00:00Z', NOW())`,
          [JSON.stringify(triggerAdmissiblePayoutSnapshot())],
        )
        await client.query(
          `INSERT INTO payout_external_approval_authorities (
             id, payout_request_id, authority_generation, from_status,
             approved_by, approved_by_email, approval_reason,
             payment_terms_source, payment_rail, gross_amount_cents,
             net_amount_cents, trader_share_bps, payment_terms_sha256,
             authority_evidence_sha256
           ) VALUES
             ('it-authority-1', 'it-receipt-payout-1', 1, 'pending',
              'it-admin', 'it-admin@example.test', 'Approved after documented review.',
              'legacy_split_basis', 'wise', 100000, 90000, 9000, NULL,
              repeat('d', 64)),
             ('it-authority-2', 'it-receipt-payout-2', 1, 'pending',
              'it-admin', 'it-admin@example.test', 'Approved after documented review.',
              'legacy_split_basis', 'wise', 100000, 90000, 9000, NULL,
              repeat('e', 64))`,
        )
        await client.query(
          `UPDATE payout_requests
              SET status = 'approved', approval_mode = 'external_manual',
                  manual_approval_generation = 1,
                  reviewed_by = 'it-admin'
            WHERE id IN ('it-receipt-payout-1', 'it-receipt-payout-2')`,
        )
        await client.query(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-1', 'it-receipt-payout-1', 'external_manual',
             'external_manual', 'wise', 'wise-reference-it-1',
             'outgoing_payment_sent', 90000, 'USD',
             '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'wise_dashboard', NULL, 1, repeat('a', 64)
           )`,
        )
        await client.query(
          `UPDATE payout_requests
              SET wise_transfer_id = 'historical-wise-reference-it',
                  mercury_request_id = 'historical-mercury-request-it',
                  mercury_transaction_id = 'historical-mercury-transaction-it'
            WHERE id = 'it-receipt-payout-2'`,
        )

        const rejectedMutation = async (sqlText: string) => {
          await client.query('SAVEPOINT immutable_attempt')
          let code: string | undefined
          try {
            await client.query(sqlText)
          } catch (error: any) {
            code = error?.code
          }
          await client.query('ROLLBACK TO SAVEPOINT immutable_attempt')
          return code
        }

        expect(await rejectedMutation(
          `UPDATE payout_payment_receipts
              SET provider_status = 'outgoing_payment_sent'
            WHERE id = 'it-receipt-1'`,
        )).toBe('55000')
        expect(await rejectedMutation(
          `DELETE FROM payout_payment_receipts WHERE id = 'it-receipt-1'`,
        )).toBe('55000')
        expect(await rejectedMutation(
          'TRUNCATE payout_payment_receipts',
        )).toBe('55000')
        expect(await rejectedMutation(
          `UPDATE payout_external_approval_authorities
              SET approval_reason = 'Changed after approval'
            WHERE id = 'it-authority-1'`,
        )).toBe('55000')
        expect(await rejectedMutation(
          `DELETE FROM payout_external_approval_authorities
            WHERE id = 'it-authority-1'`,
        )).toBe('55000')

        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-duplicate-payout', 'it-receipt-payout-1',
             'external_manual', 'external_manual', 'wise',
             'wise-reference-it-2', 'outgoing_payment_sent', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'wise_dashboard', NULL, 1, repeat('b', 64)
           )`,
        )).toBe('23505')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-unattested', 'it-receipt-payout-2',
             'external_manual', 'external_manual', 'wise',
             'wise-reference-unattested', 'outgoing_payment_sent', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', FALSE,
             'wise_dashboard', NULL, 1, repeat('f', 64)
           )`,
        )).toBe('23514')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-wrong-authority', 'it-receipt-payout-2',
             'external_manual', 'external_manual', 'wise',
             'wise-reference-wrong-authority', 'outgoing_payment_sent', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'wise_dashboard', NULL, 2, repeat('f', 64)
           )`,
        )).toBe('23503')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-duplicate-reference', 'it-receipt-payout-2',
             'external_manual', 'external_manual', 'wise',
             'WISE-REFERENCE-IT-1', 'outgoing_payment_sent', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'wise_dashboard', NULL, 1, repeat('c', 64)
           )`,
        )).toBe('23505')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-historical-wise', 'it-receipt-payout-2',
             'external_manual', 'external_manual', 'wise',
             'HISTORICAL-WISE-REFERENCE-IT', 'outgoing_payment_sent', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'wise_dashboard', NULL, 1, repeat('9', 64)
           )`,
        )).toBe('23505')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-historical-mercury-request',
             'it-receipt-payout-2', 'external_manual', 'external_manual',
             'mercury', 'HISTORICAL-MERCURY-REQUEST-IT', 'paid', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'mercury_dashboard', NULL, 1, repeat('8', 64)
           )`,
        )).toBe('23505')
        expect(await rejectedMutation(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             'it-receipt-historical-mercury-transaction',
             'it-receipt-payout-2', 'external_manual', 'external_manual',
             'mercury', 'HISTORICAL-MERCURY-TRANSACTION-IT', 'paid', 90000,
             'USD', '2026-01-02T00:00:00Z', 'it-admin', TRUE,
             'mercury_dashboard', NULL, 1, repeat('7', 64)
           )`,
        )).toBe('23505')
        expect(await rejectedMutation(
          `UPDATE payout_requests
              SET wise_transfer_id = 'WISE-REFERENCE-IT-1'
            WHERE id = 'it-receipt-payout-2'`,
        )).toBe('23505')

        await client.query('ROLLBACK')
      } finally {
        await client.query('ROLLBACK').catch(() => {})
        client.release()
      }
    })

    it('fails schema installation closed on duplicate historical provider references', async () => {
      const suffix = randomBytes(4).toString('hex')
      const client = await localPostgresPool!.connect()
      let installCode: string | undefined
      try {
        await client.query('BEGIN')
        await client.query(
          'ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_requests_reserve_provider_references',
        )
        await client.query(
          `INSERT INTO payout_requests (
             id, user_id, account_id, amount, status, payment_method,
             payment_details, trade_data_snapshot, wise_transfer_id,
             created_at, updated_at
           ) VALUES
             ($1,'it-user-1',$3,1000,'pending','wise','{}',$5::jsonb,$6,NOW(),NOW()),
             ($2,'it-user-1',$4,1000,'pending','wise','{}',$5::jsonb,UPPER($6),NOW(),NOW())`,
          [
            `it-duplicate-provider-a-${suffix}`,
            `it-duplicate-provider-b-${suffix}`,
            `it-acct-duplicate-provider-a-${suffix}`,
            `it-acct-duplicate-provider-b-${suffix}`,
            JSON.stringify(triggerAdmissiblePayoutSnapshot()),
            `wise-duplicate-historical-${suffix}`,
          ],
        )
        await client.query(
          'ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_requests_reserve_provider_references',
        )
        try {
          await client.query(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL)
        } catch (error: any) {
          installCode = error?.code
        }
      } finally {
        await client.query('ROLLBACK').catch(() => {})
        client.release()
      }
      expect(installCode).toBe('23505')
      const trigger = await sql.query(
        `SELECT trigger.tgenabled
           FROM pg_trigger AS trigger
           JOIN pg_class AS relation ON relation.oid = trigger.tgrelid
          WHERE relation.relname = 'payout_requests'
            AND trigger.tgname = 'trg_payout_requests_reserve_provider_references'`,
      )
      expect(trigger.rows[0]?.tgenabled).toBe('A')
    }, 30_000)
  })

  describe('external-manual payout authority transaction', () => {
    it('freezes actor/reason/terms, enforces standing, supersedes commands, and requires attested paid proof', async () => {
      const suffix = randomBytes(4).toString('hex')
      const userId = `it-manual-user-${suffix}`
      const accountIds = Array.from(
        { length: 6 },
        (_, index) => `it-acct-manual-${index + 1}-${suffix}`,
      )
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, kyc_status, kyc_provider,
           kyc_provider_id,
           purchase_blocked, awareness_flag, created_at, updated_at
         ) VALUES ($1,$2,'x','Manual','Fixture','approved','idenfy',$3,FALSE,FALSE,NOW(),NOW())`,
        [userId, `${userId}@example.test`, `scan-${suffix}`],
      )
      for (let index = 0; index < accountIds.length; index++) {
        await sql.query(
          `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
             status, provider, cap_exempt, split_basis_at, created_at, updated_at
           ) VALUES ($1,$2,$3,'funded',50000,$5,'volumetrica',FALSE,
                     '2026-08-13T00:00:00Z',$4::timestamptz,NOW())`,
          [
            accountIds[index],
            userId,
            `vol-manual-${index + 1}-${suffix}`,
            `2026-08-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
            index === 5 ? 'waiting_slot' : 'active',
          ],
        )
      }
      const payoutFixture = payload({
        userId,
        accountId: accountIds[0],
        paymentDetails: JSON.stringify({
          type: 'wise',
          accountHolderName: 'Manual Fixture',
          email: `${userId}@example.test`,
          country: 'US',
          currency: 'USD',
          reference: 'manual approval transaction fixture',
          emailConfirmed: true,
        }),
      })
      const capFixture = payload({
        userId,
        accountId: accountIds[5],
        paymentDetails: payoutFixture.paymentDetails,
      })
      const payoutId = payoutFixture.id
      const overCapPayoutId = capFixture.id
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, payment_method,
           payment_details, trade_data_snapshot, tos_ack_version,
           tos_ack_sha256, tos_ack_snapshot, created_at, updated_at
         ) VALUES
           ($1,$3,$4,1000,'pending','wise',$6,$7::jsonb,$8,$9,$10::jsonb,$11,NOW()),
           ($2,$3,$5,1000,'pending','wise',$12,$13::jsonb,$14,$15,$16::jsonb,$17,NOW())`,
        [
          payoutId, overCapPayoutId, userId, accountIds[0], accountIds[5],
          payoutFixture.paymentDetails,
          JSON.stringify(payoutFixture.tradeDataSnapshot),
          payoutFixture.tosAck.version,
          payoutFixture.tosAck.sha256,
          JSON.stringify(payoutFixture.tosAck.snapshot),
          payoutFixture.createdAt,
          capFixture.paymentDetails,
          JSON.stringify(capFixture.tradeDataSnapshot),
          capFixture.tosAck.version,
          capFixture.tosAck.sha256,
          JSON.stringify(capFixture.tosAck.snapshot),
          capFixture.createdAt,
        ],
      )
      const command = await sql.query(
        `INSERT INTO payout_action_commands (
           payout_request_id, eval_generation, action, status, authorized_via,
           payment_rail, execution_attempt_id, gross_amount_cents,
           net_amount_cents, trader_share_bps, payment_method,
           destination_fingerprint_sha256, approval_evidence_sha256,
           payment_terms_sha256, next_attempt_at, updated_at
         ) VALUES ($1,7,'dispatch_payment','pending','integration_test','wise',$2,
                   100000,90000,9000,'wise',repeat('a',64),repeat('b',64),
                   repeat('c',64),NOW(),NOW())
         RETURNING id`,
        [payoutId, `attempt-${suffix}`],
      )

      const capClient = await localPostgresPool!.connect()
      await capClient.query('BEGIN')
      await capClient.query(
        `UPDATE users SET updated_at = updated_at WHERE id = $1`,
        [userId],
      )
      await capClient.query(
        `UPDATE accounts SET status = 'active' WHERE id = $1`,
        [accountIds[5]],
      )
      let capApprovalSettled = false
      const capApprovalPromise = db.approvePayoutRequestExternallyManually({
        payoutRequestId: overCapPayoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      }).finally(() => { capApprovalSettled = true })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(capApprovalSettled).toBe(false)
      await capClient.query('COMMIT')
      capClient.release()
      const racedCapApproval = await capApprovalPromise
      expect(racedCapApproval.applied).toBe(false)
      if (!racedCapApproval.applied) {
        expect([
          'funded_account_cap_exceeded',
          'target_account_unavailable',
          'persistence_failed',
        ]).toContain(racedCapApproval.reason)
      }

      const overCap = await db.approvePayoutRequestExternallyManually({
        payoutRequestId: overCapPayoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      })
      expect(overCap).toMatchObject({
        applied: false,
        reason: 'funded_account_cap_exceeded',
      })

      const freezeClient = await localPostgresPool!.connect()
      await freezeClient.query('BEGIN')
      await freezeClient.query(
        `UPDATE users SET case_frozen_at = NOW() WHERE id = $1`,
        [userId],
      )
      let frozenApprovalSettled = false
      const frozenApprovalPromise = db.approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      }).finally(() => { frozenApprovalSettled = true })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(frozenApprovalSettled).toBe(false)
      await freezeClient.query('COMMIT')
      freezeClient.release()
      const frozenApproval = await frozenApprovalPromise
      expect(frozenApproval.applied).toBe(false)
      if (!frozenApproval.applied) {
        expect(['case_frozen', 'persistence_failed']).toContain(
          frozenApproval.reason,
        )
      }
      expect((await sql.query(
        `SELECT status FROM payout_requests WHERE id = $1`,
        [payoutId],
      )).rows[0]?.status).toBe('pending')
      await sql.query(
        `UPDATE users SET case_frozen_at = NULL WHERE id = $1`,
        [userId],
      )

      await sql.query(
        `UPDATE users SET awareness_flag = TRUE WHERE id = $1`,
        [userId],
      )
      const refundedOrderId = `it-refunded-order-${suffix}`
      await sql.query(
        `INSERT INTO instasettle_orders (
           id, user_id, email, nonce, amount_usd, product_id, account_size,
           billing_style, address_in, status, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,100,'it-product','50k','standard','it-address','refunded',NOW(),NOW())`,
        [refundedOrderId, userId, `${userId}@example.test`, `nonce-${suffix}`],
      )
      await sql.query(
        `UPDATE users SET purchase_blocked = TRUE WHERE id = $1`,
        [userId],
      )
      await expect(db.approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      })).resolves.toMatchObject({ applied: false, reason: 'fraud_flag' })
      await sql.query(
        `UPDATE users SET purchase_blocked = FALSE WHERE id = $1`,
        [userId],
      )
      await sql.query(
        `UPDATE instasettle_orders SET status = 'chargeback' WHERE id = $1`,
        [refundedOrderId],
      )
      await expect(db.approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      })).resolves.toMatchObject({ applied: false, reason: 'fraud_flag' })
      await sql.query(
        `UPDATE instasettle_orders SET status = 'refunded' WHERE id = $1`,
        [refundedOrderId],
      )

      const approved = await db.approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'Admin@Example.Test',
        approvalReason: 'Reviewed all evidence and approved externally.',
      })
      expect(approved).toMatchObject({
        applied: true,
        payout: {
          status: 'approved',
          approvalMode: 'external_manual',
          manualApprovalGeneration: 1,
        },
      })
      const approvalProof = await sql.query(
        `SELECT authority.approved_by, authority.approved_by_email,
                authority.approval_reason, authority.net_amount_cents,
                command.status AS command_status, notice.notice_type
           FROM payout_external_approval_authorities AS authority
           JOIN payout_action_commands AS command ON command.id = $2
           JOIN payout_customer_notice_outbox AS notice
             ON notice.payout_request_id = authority.payout_request_id
            AND notice.eval_generation = authority.authority_generation
          WHERE authority.payout_request_id = $1`,
        [payoutId, command.rows[0].id],
      )
      expect(approvalProof.rows).toHaveLength(1)
      expect(approvalProof.rows[0]).toMatchObject({
        approved_by: 'it-admin-id',
        approved_by_email: 'admin@example.test',
        approval_reason: 'Reviewed all evidence and approved externally.',
        command_status: 'superseded',
        notice_type: 'approved_external_manual',
      })

      const shareBps = Number(
        payoutFixture.tradeDataSnapshot.payoutPaymentTerms.traderShareBps,
      )
      const expectedAmountCents = Number(
        payoutFixture.tradeDataSnapshot.payoutPaymentTerms.netAmountCents,
      )
      expect(Number(approvalProof.rows[0].net_amount_cents)).toBe(expectedAmountCents)

      const preAuthorityPaid = await db.recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: 'it-admin-id',
        receipt: {
          paymentRail: 'wise',
          providerReference: `wise-before-authority-${suffix}`,
          providerStatus: 'outgoing_payment_sent',
          amountCents: expectedAmountCents,
          currency: 'USD',
          sentAt: payoutFixture.createdAt,
          operatorAttestation: true,
          evidenceSource: 'wise_dashboard',
        },
      })
      expect(preAuthorityPaid).toMatchObject({
        applied: false,
        reason: 'invalid_receipt',
      })

      const preAuthorityClient = await localPostgresPool!.connect()
      let preAuthorityCommitCode: string | undefined
      try {
        await preAuthorityClient.query('BEGIN')
        await preAuthorityClient.query(
          `INSERT INTO payout_payment_receipts (
             id, payout_request_id, receipt_kind, approval_mode,
             payment_rail, provider_reference, provider_status,
             amount_cents, currency, sent_at, recorded_by,
             operator_attested, evidence_source, payment_terms_sha256,
             external_approval_generation, evidence_sha256
           ) VALUES (
             $1,$2,'external_manual','external_manual','wise',$3,
             'outgoing_payment_sent',$4,'USD',$5,'it-admin-id',TRUE,
             'wise_dashboard',$6,1,repeat('6',64)
           )`,
          [
            `it-before-authority-receipt-${suffix}`,
            payoutId,
            `wise-before-authority-raw-${suffix}`,
            expectedAmountCents,
            payoutFixture.createdAt,
            payoutFixture.tradeDataSnapshot.payoutPaymentTerms.termsSha256,
          ],
        )
        await preAuthorityClient.query(
          `UPDATE payout_requests
              SET status = 'paid', paid_at = $2
            WHERE id = $1`,
          [payoutId, payoutFixture.createdAt],
        )
        try {
          await preAuthorityClient.query('COMMIT')
        } catch (error: any) {
          preAuthorityCommitCode = error?.code
        }
      } finally {
        await preAuthorityClient.query('ROLLBACK').catch(() => {})
        preAuthorityClient.release()
      }
      expect(preAuthorityCommitCode).toBe('23514')

      await sql.query(
        `UPDATE users SET case_frozen_at = NOW() WHERE id = $1`,
        [userId],
      )
      const frozenPaid = await db.recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: 'it-admin-id',
        receipt: {
          paymentRail: 'wise',
          providerReference: `wise-manual-${suffix}`,
          providerStatus: 'outgoing_payment_sent',
          amountCents: expectedAmountCents,
          currency: 'USD',
          sentAt: new Date().toISOString(),
          operatorAttestation: true,
          evidenceSource: 'wise_dashboard',
        },
      })
      expect(frozenPaid).toMatchObject({ applied: false, reason: 'case_frozen' })
      await sql.query(
        `UPDATE users SET case_frozen_at = NULL WHERE id = $1`,
        [userId],
      )
      const paid = await db.recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: 'it-admin-id',
        receipt: {
          paymentRail: 'wise',
          providerReference: `wise-manual-${suffix}`,
          providerStatus: 'outgoing_payment_sent',
          amountCents: expectedAmountCents,
          currency: 'USD',
          sentAt: new Date().toISOString(),
          operatorAttestation: true,
          evidenceSource: 'wise_dashboard',
        },
      })
      expect(paid).toMatchObject({
        applied: true,
        payout: { status: 'paid' },
        receipt: {
          operatorAttested: true,
          evidenceSource: 'wise_dashboard',
          externalApprovalGeneration: 1,
        },
      })
      expect(await db.claimPayoutCustomerNotice(payoutId, 'paid', 'paid')).toBe(true)
    }, 30_000)

    it('revives a rejected legacy international-wire payout only onto Mercury attestation', async () => {
      const suffix = randomBytes(4).toString('hex')
      const accountId = `it-acct-intl-manual-${suffix}`
      const payoutId = `it-intl-manual-${suffix}`
      await sql.query(
        `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
           status, provider, cap_exempt, split_basis_at, created_at, updated_at
         ) VALUES (
           $1,'it-user-1',$2,'funded',50000,'active','volumetrica',TRUE,
           '2026-07-15T00:00:00Z','2026-07-15T00:00:00Z',NOW()
         )`,
        [accountId, `vol-intl-manual-${suffix}`],
      )
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, payment_method,
           payment_details, trade_data_snapshot, created_at, updated_at
         ) VALUES (
           $1,'it-user-1',$2,1000,'rejected','international_wire','{}',$4::jsonb,
           $3::timestamptz - INTERVAL '1 day',NOW()
         )`,
        [
          payoutId,
          accountId,
          providerProofContractActivatedAt,
          JSON.stringify(triggerAdmissiblePayoutSnapshot()),
        ],
      )
      await sql.query(
        `UPDATE payout_requests SET trade_data_snapshot = NULL WHERE id = $1`,
        [payoutId],
      )

      await expect(db.approvePayoutRequestExternallyManually({
        payoutRequestId: payoutId,
        expectedFromStatus: 'rejected',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'admin@example.test',
        approvalReason: 'Approved legacy international wire after operator review.',
      })).resolves.toMatchObject({
        applied: true,
        payout: {
          status: 'approved',
          approvalMode: 'external_manual',
        },
      })

      const authority = await sql.query(
        `SELECT payment_rail, net_amount_cents
           FROM payout_external_approval_authorities
          WHERE payout_request_id = $1`,
        [payoutId],
      )
      expect(authority.rows[0]).toMatchObject({ payment_rail: 'mercury' })
      const netAmountCents = Number(authority.rows[0].net_amount_cents)

      await expect(db.recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: 'it-admin-id',
        receipt: {
          paymentRail: 'wise',
          providerReference: `wise-wrong-intl-${suffix}`,
          providerStatus: 'outgoing_payment_sent',
          amountCents: netAmountCents,
          currency: 'USD',
          sentAt: new Date().toISOString(),
          operatorAttestation: true,
          evidenceSource: 'wise_dashboard',
        },
      })).resolves.toMatchObject({ applied: false, reason: 'invalid_receipt' })

      await expect(db.recordExternalPayoutPayment({
        payoutRequestId: payoutId,
        recordedBy: 'it-admin-id',
        receipt: {
          paymentRail: 'mercury',
          providerReference: `mercury-intl-manual-${suffix}`,
          providerStatus: 'paid',
          amountCents: netAmountCents,
          currency: 'USD',
          sentAt: new Date().toISOString(),
          operatorAttestation: true,
          evidenceSource: 'mercury_dashboard',
        },
      })).resolves.toMatchObject({
        applied: true,
        payout: { status: 'paid' },
        receipt: { paymentRail: 'mercury' },
      })
    }, 30_000)

    it('rolls the payout, authority, notice, and command back together on an outbox conflict', async () => {
      const suffix = randomBytes(4).toString('hex')
      const userId = `it-rollback-user-${suffix}`
      const accountId = `it-acct-rollback-${suffix}`
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, kyc_status, kyc_provider,
           kyc_provider_id, created_at, updated_at
         ) VALUES ($1,$2,'x','Rollback','Fixture','approved','idenfy',$3,NOW(),NOW())`,
        [userId, `${userId}@example.test`, `scan-${suffix}`],
      )
      await sql.query(
        `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
           status, provider, cap_exempt, split_basis_at, created_at, updated_at
         ) VALUES ($1,$2,$3,'funded',50000,'active','volumetrica',FALSE,NOW(),NOW(),NOW())`,
        [accountId, userId, `vol-rollback-${suffix}`],
      )
      const fixture = payload({ userId, accountId })
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, payment_method,
           payment_details, trade_data_snapshot, tos_ack_version,
           tos_ack_sha256, tos_ack_snapshot, created_at, updated_at
         ) VALUES ($1,$2,$3,1000,'pending','wise',$4,$5::jsonb,$6,$7,$8::jsonb,$9,NOW())`,
        [
          fixture.id, userId, accountId, fixture.paymentDetails,
          JSON.stringify(fixture.tradeDataSnapshot), fixture.tosAck.version,
          fixture.tosAck.sha256, JSON.stringify(fixture.tosAck.snapshot),
          fixture.createdAt,
        ],
      )
      const command = await sql.query(
        `INSERT INTO payout_action_commands (
           payout_request_id, eval_generation, action, status, authorized_via,
           payment_rail, execution_attempt_id, next_attempt_at, updated_at
         ) VALUES ($1,1,'dispatch_payment','pending','integration_test','wise',$2,NOW(),NOW())
         RETURNING id`,
        [fixture.id, `rollback-attempt-${suffix}`],
      )
      await sql.query(
        `INSERT INTO payout_customer_notice_outbox (
           payout_request_id, eval_generation, notice_type, status,
           customer_message, provider_idempotency_key
         ) VALUES ($1,1,'approved_external_manual','pending','conflict fixture',$2)`,
        [fixture.id, `payout-approved-external-${fixture.id}-a1`],
      )

      const result = await db.approvePayoutRequestExternallyManually({
        payoutRequestId: fixture.id,
        expectedFromStatus: 'pending',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'admin@example.test',
        approvalReason: 'Approved after documented operator review.',
      })
      expect(result).toMatchObject({ applied: false, reason: 'persistence_failed' })
      const state = await sql.query(
        `SELECT payout.status, payout.approval_mode,
                payout.manual_approval_generation,
                command.status AS command_status,
                (SELECT COUNT(*)::int
                   FROM payout_external_approval_authorities AS authority
                  WHERE authority.payout_request_id = payout.id) AS authority_count
           FROM payout_requests AS payout
           JOIN payout_action_commands AS command ON command.id = $2
          WHERE payout.id = $1`,
        [fixture.id, command.rows[0].id],
      )
      expect(state.rows[0]).toMatchObject({
        status: 'pending',
        approval_mode: null,
        manual_approval_generation: 0,
        command_status: 'pending',
        authority_count: 0,
      })
    }, 30_000)

    it('defers money-status authority checks until commit and blocks raw old writers', async () => {
      const suffix = randomBytes(4).toString('hex')
      const snapshot = JSON.stringify(triggerAdmissiblePayoutSnapshot())
      const rawApprovalId = `it-raw-approval-${suffix}`
      const rawPaidId = `it-raw-paid-${suffix}`
      const autoId = `it-auto-authority-${suffix}`
      const legacyId = `it-legacy-callback-${suffix}`
      const legacyMercuryId = `it-legacy-mercury-${suffix}`
      const directInsertId = `it-direct-money-insert-${suffix}`
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, approval_mode,
           payment_method, payment_details, trade_data_snapshot,
           ai_eval_generation, created_at, updated_at
         ) VALUES
           ($1,'it-user-1',$5,1000,'pending',NULL,'wise','{}',$10::jsonb,1,NOW(),NOW()),
           ($2,'it-user-1',$6,1000,'pending',NULL,'wise','{}',$10::jsonb,1,NOW(),NOW()),
           ($3,'it-user-1',$7,1000,'pending',NULL,'wise','{}',$10::jsonb,11,NOW(),NOW()),
           ($4,'it-user-1',$8,1000,'pending',NULL,'wise','{}',$10::jsonb,1,NOW(),NOW()),
           ($9,'it-user-1',$11,1000,'pending',NULL,'international_wire','{}',$10::jsonb,1,NOW(),NOW())`,
        [
          rawApprovalId, rawPaidId, autoId, legacyId,
          `it-acct-raw-approval-${suffix}`,
          `it-acct-raw-paid-${suffix}`,
          `it-acct-auto-authority-${suffix}`,
          `it-acct-legacy-callback-${suffix}`,
          legacyMercuryId, snapshot, `it-acct-legacy-mercury-${suffix}`,
        ],
      )

      const commitCode = async (work: (client: PoolClient) => Promise<void>) => {
        const client = await localPostgresPool!.connect()
        try {
          await client.query('BEGIN')
          await work(client)
          try {
            await client.query('COMMIT')
            return undefined
          } catch (error: any) {
            return error?.code as string | undefined
          }
        } finally {
          await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      }

      await expect(sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, payment_method,
           payment_details, trade_data_snapshot, created_at, updated_at
         ) VALUES ($1,'it-user-1',$2,1000,'approved','wise','{}',$3::jsonb,NOW(),NOW())`,
        [directInsertId, `it-acct-direct-insert-${suffix}`, snapshot],
      )).rejects.toMatchObject({ code: '23514' })

      const seedLegacyApproved = async (id: string) => {
        await sql.query('ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_money_status_authority')
        try {
          await sql.query(
            `UPDATE payout_requests SET status = 'approved' WHERE id = $1`,
            [id],
          )
        } finally {
          await sql.query('ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_money_status_authority')
        }
      }
      await seedLegacyApproved(rawPaidId)
      await seedLegacyApproved(legacyId)
      await seedLegacyApproved(legacyMercuryId)
      await sql.query(
        `UPDATE payout_requests
            SET wise_transfer_id = CASE
                  WHEN id = $1 THEN $3
                  WHEN id = $5 THEN $6
                  ELSE wise_transfer_id
                END,
                approval_mode = CASE
                  WHEN id = $5 THEN 'external_manual'
                  ELSE approval_mode
                END,
                manual_approval_generation = CASE
                  WHEN id = $5 THEN 1
                  ELSE manual_approval_generation
                END,
                mercury_request_id = CASE WHEN id = $2 THEN $4 ELSE mercury_request_id END
          WHERE id IN ($1, $2, $5)`,
        [
          legacyId, legacyMercuryId, `wise-legacy-${suffix}`,
          `mercury-legacy-${suffix}`, rawPaidId, `wise-raw-paid-${suffix}`,
        ],
      )

      const autoFixture = payload({
        userId: 'it-user-1',
        accountId: `it-acct-auto-authority-${suffix}`,
      })
      await sql.query(
        `UPDATE payout_requests
            SET id = $2
          WHERE id = $1`,
        [autoId, autoFixture.id],
      )
      const resolvedAutoId = autoFixture.id
      const autoTerms = autoFixture.tradeDataSnapshot.payoutPaymentTerms
      const autoEvidence = { integration: 'automatic-authority', suffix }
      const autoEvidenceSha = createHash('sha256')
        .update(JSON.stringify(autoEvidence))
        .digest('hex')
      await sql.query(
        `UPDATE payout_requests
            SET created_at = $2,
                payment_details = $3,
                trade_data_snapshot = $4::jsonb,
                tos_ack_version = $5,
                tos_ack_sha256 = $6,
                tos_ack_snapshot = $7::jsonb,
                ai_eval_status = 'complete',
                ai_eval_decision = 'APPROVE',
                ai_eval_evidence = $8::jsonb
          WHERE id = $1`,
        [
          resolvedAutoId, autoFixture.createdAt, autoFixture.paymentDetails,
          JSON.stringify(autoFixture.tradeDataSnapshot), autoFixture.tosAck.version,
          autoFixture.tosAck.sha256, JSON.stringify(autoFixture.tosAck.snapshot),
          JSON.stringify(autoEvidence),
        ],
      )

      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'approved', approval_mode = 'external_manual',
                manual_approval_generation = 1
          WHERE id = $1`,
        [rawApprovalId],
      ).then(() => undefined))).toBe('23514')
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests SET status = 'paid', paid_at = NOW() WHERE id = $1`,
        [rawPaidId],
      ).then(() => undefined))).toBe('23514')
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'paid', approval_mode = NULL, paid_at = NOW(),
                wise_send_status = 'outgoing_payment_sent',
                wise_send_terminal_at = NOW()
          WHERE id = $1`,
        [rawPaidId],
      ).then(() => undefined))).toBe('23514')

      expect(await commitCode(async client => {
        await client.query(
          `UPDATE payout_requests
              SET status = 'approved', approval_mode = 'automatic_release'
            WHERE id = $1`,
          [resolvedAutoId],
        )
        const command = await client.query(
          `INSERT INTO payout_action_commands (
             payout_request_id, eval_generation, action, status, authorized_via,
             payment_rail, execution_attempt_id, next_attempt_at,
             gross_amount_cents, net_amount_cents, trader_share_bps,
             payment_method, destination_fingerprint_sha256,
             approval_evidence_sha256, payment_terms_sha256, updated_at
           ) VALUES ($1,11,'dispatch_payment','pending','integration_test','wise',$2,NOW(),
                     $3,$4,$5,$6,$7,$8,$9,NOW())
           RETURNING id`,
          [
            resolvedAutoId, `auto-authority-attempt-${suffix}`,
            autoTerms.grossAmountCents, autoTerms.netAmountCents,
            autoTerms.traderShareBps, autoTerms.paymentMethod,
            autoTerms.destinationFingerprintSha256, autoEvidenceSha,
            autoTerms.termsSha256,
          ],
        )
        await client.query(
          `INSERT INTO payout_events (
             id, payout_request_id, event_type, stage, from_status, to_status,
             actor, actor_kind, visibility, payload, created_at
           ) VALUES (
             $1,$2,'status_change','approved','pending','approved',
             'system','system','trader',
             jsonb_build_object(
               'eval_generation', 11,
               'dispatch_command_id', $3::int,
               'payment_rail', 'wise',
               'gross_amount_cents', $4::bigint,
               'net_amount_cents', $5::bigint,
               'payment_terms_sha256', $6::text,
               'approval_evidence_sha256', $7::text
             ), NOW()
           )`,
          [
            `pevt-auto-${suffix}`, resolvedAutoId, Number(command.rows[0].id),
            autoTerms.grossAmountCents, autoTerms.netAmountCents,
            autoTerms.termsSha256, autoEvidenceSha,
          ],
        )
      })).toBeUndefined()
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'paid', paid_at = NOW(),
                wise_transfer_id = $2,
                wise_send_status = 'outgoing_payment_sent',
                wise_send_terminal_at = NOW()
          WHERE id = $1`,
        [resolvedAutoId, `forged-wise-${suffix}`],
      ).then(() => undefined))).toBe('23514')
      expect((await sql.query(
        `SELECT status, wise_transfer_id
           FROM payout_requests WHERE id = $1`,
        [resolvedAutoId],
      )).rows[0]).toMatchObject({ status: 'approved', wise_transfer_id: null })
      await sql.query(
        `UPDATE payout_requests
            SET wise_transfer_id = $2,
                wise_execution_attempt_id = $3,
                wise_send_status = 'processing'
          WHERE id = $1`,
        [
          resolvedAutoId,
          `wise-auto-${suffix}`,
          `auto-authority-attempt-${suffix}`,
        ],
      )

      expect(await commitCode(client => client.query(
        `UPDATE payout_requests SET status = 'paid', paid_at = NOW() WHERE id = $1`,
        [resolvedAutoId],
      ).then(() => undefined))).toBe('23514')
      await sql.query(
        `UPDATE payout_requests
            SET status = 'rejected',
                ai_eval_decision = 'DENY',
                ai_eval_reason_code = 'late_business_denial'
          WHERE id = $1`,
        [resolvedAutoId],
      )
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'paid', paid_at = NOW(),
                wise_send_status = 'outgoing_payment_sent',
                wise_send_terminal_at = NOW()
          WHERE id = $1`,
        [resolvedAutoId],
      ).then(() => undefined))).toBeUndefined()
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'paid', paid_at = NOW(),
                mercury_send_status = 'approved',
                mercury_send_terminal_at = NOW()
          WHERE id = $1`,
        [legacyMercuryId],
      ).then(() => undefined))).toBeUndefined()
      expect(await commitCode(client => client.query(
        `UPDATE payout_requests
            SET status = 'paid', paid_at = NOW(),
                wise_send_status = 'outgoing_payment_sent',
                wise_send_terminal_at = NOW()
          WHERE id = $1`,
        [legacyId],
      ).then(() => undefined))).toBeUndefined()

      const final = await sql.query(
        `SELECT id, status FROM payout_requests
          WHERE id = ANY($1::text[])
          ORDER BY id`,
        [[rawApprovalId, rawPaidId, resolvedAutoId, legacyId, legacyMercuryId]],
      )
      const status = new Map(final.rows.map(row => [row.id, row.status]))
      expect(status.get(rawApprovalId)).toBe('pending')
      expect(status.get(rawPaidId)).toBe('approved')
      expect(status.get(resolvedAutoId)).toBe('paid')
      expect(status.get(legacyId)).toBe('paid')
      expect(status.get(legacyMercuryId)).toBe('paid')
      await expect(sql.query(
        `UPDATE payout_requests SET admin_notes = 'paid row annotation' WHERE id = $1`,
        [resolvedAutoId],
      )).resolves.toMatchObject({ rowCount: 1 })
    }, 30_000)

    it('installs the deferred authority trigger idempotently', async () => {
      const rerun = await db.initDatabase()
      expect(rerun.success).toBe(true)
      const trigger = await sql.query(
        `SELECT COUNT(*)::int AS count,
                BOOL_AND(trigger.tgdeferrable) AS deferrable,
                BOOL_AND(trigger.tginitdeferred) AS initially_deferred
           FROM pg_trigger AS trigger
           JOIN pg_class AS relation ON relation.oid = trigger.tgrelid
          WHERE relation.relname = 'payout_requests'
            AND trigger.tgname = 'trg_payout_money_status_authority'
            AND NOT trigger.tgisinternal`,
      )
      expect(trigger.rows[0]).toMatchObject({
        count: 1,
        deferrable: true,
        initially_deferred: true,
      })
    }, 180_000)

    it('requeue clears approval authority and retires every pending dispatch command', async () => {
      const suffix = randomBytes(4).toString('hex')
      const payoutId = `it-requeue-authority-${suffix}`
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, approval_mode,
           payment_method, payment_details, trade_data_snapshot,
           ai_eval_status, ai_eval_generation, created_at, updated_at
         ) VALUES ($1,'it-user-1',$2,1000,'pending',NULL,'wise','{}',$3::jsonb,
                   'complete',3,NOW(),NOW())`,
        [payoutId, `it-acct-requeue-${suffix}`, JSON.stringify(triggerAdmissiblePayoutSnapshot())],
      )
      await sql.query(
        `INSERT INTO payout_action_commands (
           payout_request_id, eval_generation, action, status, authorized_via,
           payment_rail, execution_attempt_id, next_attempt_at, updated_at
         ) VALUES ($1,3,'dispatch_payment','pending','integration_test','wise',$2,NOW(),NOW())`,
        [payoutId, `requeue-attempt-${suffix}`],
      )
      await sql.query('ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_money_status_authority')
      try {
        await sql.query(
          `UPDATE payout_requests
              SET status = 'approved', approval_mode = 'automatic_release'
            WHERE id = $1`,
          [payoutId],
        )
      } finally {
        await sql.query('ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_money_status_authority')
      }

      await expect(db.requeuePayoutAiEval(payoutId)).resolves.toMatchObject({
        requeued: true,
        previousStatus: 'approved',
      })
      const state = await sql.query(
        `SELECT payout.status, payout.approval_mode,
                command.status AS command_status
           FROM payout_requests AS payout
           JOIN payout_action_commands AS command
             ON command.payout_request_id = payout.id
          WHERE payout.id = $1`,
        [payoutId],
      )
      expect(state.rows[0]).toMatchObject({
        status: 'pending',
        approval_mode: null,
        command_status: 'superseded',
      })
    }, 30_000)

    it('never resurrects an automatic command after rejection and external-manual reapproval', async () => {
      const suffix = randomBytes(4).toString('hex')
      const userId = `it-command-user-${suffix}`
      const autoAccountId = `it-acct-auto-${suffix}`
      const manualAccountId = `it-acct-ext-${suffix}`
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, email_verified,
           kyc_status, kyc_provider,
           kyc_provider_id, created_at, updated_at
         ) VALUES ($1,$2,'x','Command','Fixture',TRUE,
                   'approved','idenfy',$3,NOW(),NOW())`,
        [userId, `${userId}@example.test`, `scan-${suffix}`],
      )
      await sql.query(
        `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
           status, provider, cap_exempt, split_basis_at, created_at, updated_at
         ) VALUES
           ($1,$3,$4,'funded',50000,'active','volumetrica',FALSE,NOW(),NOW(),NOW()),
           ($2,$3,$5,'funded',50000,'active','volumetrica',FALSE,NOW(),NOW(),NOW())`,
        [
          autoAccountId,
          manualAccountId,
          userId,
          `vol-auto-${suffix}`,
          `vol-ext-${suffix}`,
        ],
      )
      const autoFixture = payload({ userId, accountId: autoAccountId })
      const manualFixture = payload({ userId, accountId: manualAccountId })
      const autoPayoutId = autoFixture.id
      const manualPayoutId = manualFixture.id
      await sql.query(
        `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, approval_mode,
           payment_method, payment_details, trade_data_snapshot,
           tos_ack_version, tos_ack_sha256, tos_ack_snapshot,
           ai_eval_generation,
           created_at, updated_at
         ) VALUES
           ($1,$3,$4,1000,'pending',NULL,'wise',$6,$7::jsonb,$8,$9,$10::jsonb,1,$11,NOW()),
           ($2,$3,$5,1000,'pending',NULL,'wise',$12,$13::jsonb,$14,$15,$16::jsonb,1,$17,NOW())`,
        [
          autoPayoutId,
          manualPayoutId,
          userId,
          autoAccountId,
          manualAccountId,
          autoFixture.paymentDetails,
          JSON.stringify(autoFixture.tradeDataSnapshot),
          autoFixture.tosAck.version,
          autoFixture.tosAck.sha256,
          JSON.stringify(autoFixture.tosAck.snapshot),
          autoFixture.createdAt,
          manualFixture.paymentDetails,
          JSON.stringify(manualFixture.tradeDataSnapshot),
          manualFixture.tosAck.version,
          manualFixture.tosAck.sha256,
          JSON.stringify(manualFixture.tosAck.snapshot),
          manualFixture.createdAt,
        ],
      )
      const commands = await sql.query(
        `INSERT INTO payout_action_commands (
           payout_request_id, eval_generation, action, status, authorized_via,
           payment_rail, execution_attempt_id, gross_amount_cents,
           net_amount_cents, trader_share_bps, payment_method,
           destination_fingerprint_sha256, approval_evidence_sha256,
           payment_terms_sha256, next_attempt_at, updated_at
         ) VALUES
           ($1,1,'dispatch_payment','pending','integration_test','wise',$3,
            100000,90000,9000,'wise',repeat('1',64),repeat('2',64),repeat('3',64),NOW(),NOW()),
           ($2,1,'dispatch_payment','pending','integration_test','wise',$4,
            100000,90000,9000,'wise',repeat('4',64),repeat('5',64),repeat('6',64),NOW(),NOW())
         RETURNING id, payout_request_id`,
        [autoPayoutId, manualPayoutId, `auto-attempt-${suffix}`, `manual-attempt-${suffix}`],
      )
      await sql.query('ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_money_status_authority')
      try {
        await sql.query(
          `UPDATE payout_requests
              SET status = 'approved',
                  approval_mode = CASE id WHEN $1 THEN 'automatic_release' ELSE 'external_manual' END
            WHERE id IN ($1, $2)`,
          [autoPayoutId, manualPayoutId],
        )
      } finally {
        await sql.query('ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_money_status_authority')
      }
      const claimed = await db.claimPendingPayoutDispatchCommands({
        rails: ['wise'], limit: 50,
      })
      expect(claimed.some(command => command.payoutRequestId === autoPayoutId)).toBe(true)
      expect(claimed.some(command => command.payoutRequestId === manualPayoutId)).toBe(false)

      const rejected = await db.updatePayoutRequest(
        autoPayoutId,
        { status: 'rejected', adminNotes: 'Operator rejected after review.' },
        'approved',
      )
      expect(rejected?.status).toBe('rejected')
      const autoCommandId = Number(commands.rows.find(
        row => row.payout_request_id === autoPayoutId,
      )?.id)
      const autoCommand = claimed.find(
        command => command.payoutRequestId === autoPayoutId,
      )!
      const commandStatus = await sql.query(
        `SELECT status FROM payout_action_commands WHERE id = $1`,
        [autoCommandId],
      )
      expect(commandStatus.rows[0]?.status).toBe('superseded')

      const reapproved = await db.approvePayoutRequestExternallyManually({
        payoutRequestId: autoPayoutId,
        expectedFromStatus: 'rejected',
        approvedBy: 'it-admin-id',
        approvedByEmail: 'admin@example.test',
        approvalReason: 'Reapproved after documented operator review.',
      })
      expect(reapproved).toMatchObject({
        applied: true,
        payout: {
          status: 'approved',
          approvalMode: 'external_manual',
          manualApprovalGeneration: 1,
        },
      })
      const revivalAuthority = await sql.query(
        `SELECT authority_generation, from_status
           FROM payout_external_approval_authorities
          WHERE payout_request_id = $1`,
        [autoPayoutId],
      )
      expect(revivalAuthority.rows).toEqual([
        { authority_generation: 1, from_status: 'rejected' },
      ])
      const reclaimed = await db.claimPendingPayoutDispatchCommands({
        rails: ['wise'], limit: 50,
      })
      expect(reclaimed.some(
        command => command.payoutRequestId === autoPayoutId,
      )).toBe(false)
      expect(await db.validatePendingPayoutDispatchCommand({
        commandId: autoCommandId,
        payoutRequestId: autoPayoutId,
        evalGeneration: 1,
        paymentRail: 'wise',
        executionAttemptId: autoCommand.executionAttemptId!,
      })).toBeNull()

      const pendingCommands = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM payout_action_commands
          WHERE payout_request_id = $1
            AND action = 'dispatch_payment'
            AND status = 'pending'`,
        [autoPayoutId],
      )
      expect(Number(pendingCommands.rows[0]?.count)).toBe(0)

      const manualCommandId = commands.rows.find(
        row => row.payout_request_id === manualPayoutId,
      )?.id
      const manualStatus = await sql.query(
        `SELECT status FROM payout_action_commands WHERE id = $1`,
        [manualCommandId],
      )
      expect(manualStatus.rows[0]?.status).toBe('pending')

      const rejectedAgain = await db.updatePayoutRequest(
        autoPayoutId,
        { status: 'rejected', adminNotes: 'Second documented review cycle.' },
        'approved',
      )
      expect(rejectedAgain?.status).toBe('rejected')
      const reapprovedGenerationTwo =
        await db.approvePayoutRequestExternallyManually({
          payoutRequestId: autoPayoutId,
          expectedFromStatus: 'rejected',
          approvedBy: 'it-admin-id',
          approvedByEmail: 'admin@example.test',
          approvalReason: 'Generation two approval after documented operator review.',
        })
      expect(reapprovedGenerationTwo).toMatchObject({
        applied: true,
        payout: {
          status: 'approved',
          approvalMode: 'external_manual',
          manualApprovalGeneration: 2,
        },
      })
      const allAuthorities = await sql.query(
        `SELECT authority_generation, from_status
           FROM payout_external_approval_authorities
          WHERE payout_request_id = $1
          ORDER BY authority_generation`,
        [autoPayoutId],
      )
      expect(allAuthorities.rows).toEqual([
        { authority_generation: 1, from_status: 'rejected' },
        { authority_generation: 2, from_status: 'rejected' },
      ])
    }, 30_000)
  })

  describe('two CONCURRENT createPayoutRequest calls', () => {
    it('leave exactly ONE in-flight payout', async () => {
      await clean()
      const results = await Promise.allSettled([
        db.createPayoutRequest(payload() as any),
        db.createPayoutRequest(payload() as any),
      ])
      const ok = results.filter(r => r.status === 'fulfilled')
      const failed = results.filter(r => r.status === 'rejected')
      expect(ok).toHaveLength(1)
      expect(failed).toHaveLength(1)
      expect(String((failed[0] as PromiseRejectedResult).reason?.message))
        .toMatch(/already exists/i)
      expect(await inflightCount()).toBe(1)
    }, 30_000)

    it('a THIRD sequential attempt is still refused', async () => {
      await expect(db.createPayoutRequest(payload() as any)).rejects.toThrow(/already exists/i)
      expect(await inflightCount()).toBe(1)
    })

    it('a TERMINAL payout frees the slot', async () => {
      await sql.query(
        `UPDATE payout_requests SET status = 'rejected' WHERE account_id = $1`, [ACCOUNT])
      await expect(db.createPayoutRequest(payload() as any)).resolves.toBeTruthy()
      expect(await inflightCount()).toBe(1)
    })

    it('different accounts are independent', async () => {
      await expect(db.createPayoutRequest(payload({ accountId: 'it-acct-2' }) as any))
        .resolves.toBeTruthy()
      expect(await inflightCount('it-acct-2')).toBe(1)
    })
  })

  describe('an INEFFECTIVE index cannot silently pass', () => {
    const dropGuard = () => sql.query('DROP INDEX IF EXISTS uq_payout_requests_account_inflight')
    const restoreGuard = () => sql.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_requests_account_inflight
         ON payout_requests (account_id)
         WHERE status IN ('pending','awaiting_kyc','pending_review','approved','processing')`)

    afterAll(async () => { await restoreGuard() })

    it('with NO index, PostgreSQL refuses the insert (42P10) and we surface it', async () => {
      await clean()
      await dropGuard()
      await expect(db.createPayoutRequest(payload() as any))
        .rejects.toThrow(/duplicate-protection guard missing/i)
      expect(await inflightCount()).toBe(0)
    })

    it('an EXPRESSION-key index does not satisfy the arbiter either', async () => {

      await clean()
      await dropGuard()
      await sql.query(
        `CREATE UNIQUE INDEX uq_payout_requests_account_inflight
           ON payout_requests (account_id, lower(status))
           WHERE status IN ('pending','awaiting_kyc','pending_review','approved','processing')`)
      const d = await db.describePayoutDuplicateGuard()
      expect(d.effective).toBe(false)
      await expect(db.createPayoutRequest(payload() as any))
        .rejects.toThrow(/duplicate-protection guard missing/i)
      await dropGuard()
    })

    it('an index with an EXTRA narrowing predicate is rejected', async () => {
      await clean()
      await dropGuard()
      await sql.query(
        `CREATE UNIQUE INDEX uq_payout_requests_account_inflight
           ON payout_requests (account_id)
           WHERE status IN ('pending','awaiting_kyc','pending_review','approved','processing')
             AND amount > 100`)
      const d = await db.describePayoutDuplicateGuard()
      expect(d.effective).toBe(false)
      expect(d.problems.join('; ')).toMatch(/extra narrowing clause/)

      await expect(db.createPayoutRequest(payload() as any))
        .rejects.toThrow(/duplicate-protection guard missing/i)
      await dropGuard()
    })

    it('a NON-UNIQUE index is rejected', async () => {
      await clean()
      await dropGuard()
      await sql.query(
        `CREATE INDEX uq_payout_requests_account_inflight
           ON payout_requests (account_id)
           WHERE status IN ('pending','awaiting_kyc','pending_review','approved','processing')`)
      expect((await db.describePayoutDuplicateGuard()).effective).toBe(false)
      await expect(db.createPayoutRequest(payload() as any))
        .rejects.toThrow(/duplicate-protection guard missing/i)
      await dropGuard()
    })
  })

  describe('the vendor attempt fences are real CAS under concurrency', () => {
    const seed = async (id: string) => {
      const client = await localPostgresPool!.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_money_status_insert_authority`,
        )
        await client.query(
          `INSERT INTO payout_requests (
           id, user_id, account_id, amount, status, payment_method,
           payment_details, trade_data_snapshot, created_at, updated_at
         )
         VALUES (
           $1, 'it-user-1', 'it-acct-cas', 1000, 'paid', 'wise', '{}',
           $2::jsonb, NOW(), NOW()
         )
         ON CONFLICT (id) DO NOTHING`,
          [id, JSON.stringify(triggerAdmissiblePayoutSnapshot())],
        )
        await client.query('COMMIT')
      } finally {
        await client.query('ROLLBACK').catch(() => {})
        await client.query(
          `ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_money_status_insert_authority`,
        ).catch(() => {})
        client.release()
      }
    }

    it('only ONE concurrent caller can claim a Reset attempt', async () => {
      await seed('it-cas-reset')
      const claims = await Promise.all([
        db.beginPayoutVolResetAttempt('it-cas-reset'),
        db.beginPayoutVolResetAttempt('it-cas-reset'),
        db.beginPayoutVolResetAttempt('it-cas-reset'),
      ])
      expect(claims.filter(c => c === 'claimed')).toHaveLength(1)
      expect(claims.filter(c => c === 'already_attempted')).toHaveLength(2)
    })

    it('only ONE concurrent caller can claim a withdraw attempt', async () => {
      await seed('it-cas-withdraw')
      const claims = await Promise.all([
        db.claimPayoutVolWithdrawAttempt('it-cas-withdraw'),
        db.claimPayoutVolWithdrawAttempt('it-cas-withdraw'),
        db.claimPayoutVolWithdrawAttempt('it-cas-withdraw'),
      ])
      expect(claims.filter(c => c === 'claimed')).toHaveLength(1)
      expect(claims.filter(c => c === 'already_attempted')).toHaveLength(2)
    })

    it('PREPARE keeps the FIRST baseline across concurrent callers', async () => {
      await seed('it-cas-prepare')
      const [a, b] = await Promise.all([
        db.commitPayoutVolWithdrawIntent('it-cas-prepare', { balanceBefore: 53_000, withdrawAmount: 3_000 }),
        db.commitPayoutVolWithdrawIntent('it-cas-prepare', { balanceBefore: 54_000, withdrawAmount: 4_000 }),
      ])

      expect(a.amount).toBe(b.amount)
      expect([3_000, 4_000]).toContain(a.amount)
      const { rows } = await sql.query(
        `SELECT vol_withdraw_intent_amount FROM payout_requests WHERE id = 'it-cas-prepare'`)
      expect(Number(rows[0].vol_withdraw_intent_amount)).toBe(a.amount)
    })

    afterAll(async () => {
      await sql.query(`DELETE FROM payout_requests WHERE account_id = 'it-acct-cas'`).catch(() => {})
    })
  })

  describe('the TradeSea automatic-approval row fence', () => {
    const ACCOUNT_ID = 'it-acct-auto-approval-fence'
    const PAYOUT_ID = 'it-auto-approval-fence'

    const resetProviderSignals = async () => {
      await sql.query(
        `UPDATE accounts
            SET provider = 'volumetrica',
                volumetrica_account_id = 'it-vol-auto-approval-fence',
                external_account_id = NULL
          WHERE id = $1`,
        [ACCOUNT_ID],
      )
      await sql.query(
        `UPDATE payout_requests
            SET status = 'pending',
                provider = 'volumetrica',
                trade_data_snapshot = jsonb_set(
                  trade_data_snapshot,
                  '{provider}',
                  to_jsonb('volumetrica'::text),
                  true
                )
          WHERE id = $1`,
        [PAYOUT_ID],
      )
    }

    const tryApprove = async (tradeseaCapabilityAllowed: boolean) => {
      await sql.query(
        `ALTER TABLE payout_requests DISABLE TRIGGER trg_payout_money_status_authority`,
      )
      try {
        return await sql.query(
          `UPDATE payout_requests
          SET status = 'approved'
        WHERE id = $1
          AND $2::text IS NOT NULL
          AND $3::integer >= 0
          AND ${payoutPipeline.TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL}
        RETURNING id`,
      [
        PAYOUT_ID,
        'integration approval note',
        1,
        tradeseaCapabilityAllowed,
          ],
        )
      } finally {
        await sql.query(
          `ALTER TABLE payout_requests ENABLE ALWAYS TRIGGER trg_payout_money_status_authority`,
        )
      }
    }

    beforeAll(async () => {
      const snapshot = JSON.stringify(providerProofFixture())
      await sql.query(
        `INSERT INTO accounts (
           id,
           user_id,
           volumetrica_account_id,
           account_type,
           account_size,
           status,
           provider,
           created_at,
           updated_at
         )
         VALUES (
           $1, 'it-user-1', 'it-vol-auto-approval-fence',
           'funded', 50000, 'active', 'volumetrica', NOW(), NOW()
         )
         ON CONFLICT (id) DO UPDATE
           SET provider = EXCLUDED.provider,
               volumetrica_account_id = EXCLUDED.volumetrica_account_id,
               external_account_id = NULL`,
        [ACCOUNT_ID],
      )
      await sql.query(
        `INSERT INTO payout_requests (
           id,
           user_id,
           account_id,
           provider,
           amount,
           status,
           payment_method,
           payment_details,
           trade_data_snapshot,
           created_at,
           updated_at
         )
         VALUES (
           $1, 'it-user-1', $2, 'volumetrica', 1000, 'pending',
           'wise', '{}', $3::jsonb, NOW(), NOW()
         )
         ON CONFLICT (id) DO UPDATE
           SET account_id = EXCLUDED.account_id,
               provider = EXCLUDED.provider,
               status = EXCLUDED.status,
               trade_data_snapshot = EXCLUDED.trade_data_snapshot`,
        [PAYOUT_ID, ACCOUNT_ID, snapshot],
      )
    })

    afterAll(async () => {
      await sql.query(
        `DELETE FROM payout_requests WHERE id = $1`,
        [PAYOUT_ID],
      ).catch(() => {})
      await sql.query(
        `DELETE FROM accounts WHERE id = $1`,
        [ACCOUNT_ID],
      ).catch(() => {})
    })

    it('rechecks every persisted provider signal in the approval UPDATE', async () => {
      await resetProviderSignals()
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 1 })

      await resetProviderSignals()
      await sql.query(
        `UPDATE payout_requests SET provider = 'tradesea' WHERE id = $1`,
        [PAYOUT_ID],
      )
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 0 })

      await resetProviderSignals()
      await sql.query(
        `UPDATE payout_requests
            SET trade_data_snapshot = jsonb_set(
                  trade_data_snapshot,
                  '{provider}',
                  to_jsonb('tradesea'::text),
                  true
                )
          WHERE id = $1`,
        [PAYOUT_ID],
      )
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 0 })

      await resetProviderSignals()
      await sql.query(
        `UPDATE accounts SET provider = 'tradesea' WHERE id = $1`,
        [ACCOUNT_ID],
      )
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 0 })

      await resetProviderSignals()
      await sql.query(
        `UPDATE accounts
            SET volumetrica_account_id = '  tradesea : RED-FENCE'
          WHERE id = $1`,
        [ACCOUNT_ID],
      )
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 0 })

      await resetProviderSignals()
      await sql.query(
        `UPDATE payout_requests
            SET provider = 'tradesea',
                trade_data_snapshot = jsonb_set(
                  trade_data_snapshot,
                  '{provider}',
                  to_jsonb('tradesea'::text),
                  true
                )
          WHERE id = $1`,
        [PAYOUT_ID],
      )
      await sql.query(
        `UPDATE accounts
            SET provider = 'tradesea',
                volumetrica_account_id = 'tradesea:RED-FENCE',
                external_account_id = 'RED-FENCE'
          WHERE id = $1`,
        [ACCOUNT_ID],
      )
      await expect(tryApprove(false)).resolves.toMatchObject({ rowCount: 0 })
      await expect(tryApprove(true)).resolves.toMatchObject({ rowCount: 1 })
    })
  })

  describe('TradeSea active-grant owner schema guard', () => {
    const fixtureUser = 'it-grant-arbiter-schema-user'
    const fixturePrefix = 'it-grant-arbiter-schema-'
    const grantShapeMigrationKeys = [
      TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY,
      TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY,
    ].sort()

    const seedGrantOwner = async (userId: string) => {
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, created_at, updated_at
         )
         VALUES (
           $1, $2, 'x', 'Grant', 'Arbiter', NOW(), NOW()
         )
         ON CONFLICT (id) DO NOTHING`,
        [userId, `${userId}@example.test`],
      )
    }
    const seedFixtureUser = async () => seedGrantOwner(fixtureUser)

    const restoreCanonicalGuard = async () => {
      await sql.query(
        `DELETE FROM rithmic_batch_queue WHERE id LIKE $1`,
        [`${fixturePrefix}%`],
      )
      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           DROP CONSTRAINT IF EXISTS ck_rithmic_batch_grant_shape`,
      )
      await sql.query(TRADESEA_GRANT_SHAPE_INSTALL_SQL)
      await sql.query(
        TRADESEA_GRANT_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL,
      )
      await sql.query(TRADESEA_GRANT_SHAPE_VALIDATE_SQL)
      await sql.query(TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL)
      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           DROP CONSTRAINT IF EXISTS
             ck_rithmic_batch_funded_eval_shape`,
      )
      await sql.query(TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_SQL)
      await sql.query(
        TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL,
      )
      await sql.query(TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL)
      await sql.query(
        TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL,
      )
      await sql.query(
        'DROP INDEX IF EXISTS public.uq_rithmic_batch_active_grant_user',
      )
      await sql.query(TRADESEA_ACTIVE_GRANT_INDEX_SQL)
      await sql.query(TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL)
      await sql.query(
        'DROP INDEX IF EXISTS public.uq_rithmic_batch_funded_eval_lineage',
      )
      await sql.query(TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL)
      await sql.query(
        TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL,
      )
      await sql.query(
        `INSERT INTO public.app_schema_migrations (migration_key)
         VALUES ($1), ($2), ($3), ($4), ($5), ($6)
         ON CONFLICT (migration_key) DO NOTHING`,
        [
          TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY,
          TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY,
          TRADESEA_ACTIVE_GRANT_MIGRATION_KEY,
          TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_MIGRATION_KEY,
          TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_MIGRATION_KEY,
          TRADESEA_FUNDED_EVAL_GRANT_MIGRATION_KEY,
        ],
      )
    }

    const grantShapeMarkers = async () => {
      const { rows } = await sql.query(
        `SELECT migration_key
           FROM public.app_schema_migrations
          WHERE migration_key IN ($1, $2)
          ORDER BY migration_key`,
        [
          TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY,
          TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY,
        ],
      )
      return rows.map(row => row.migration_key)
    }

    afterAll(async () => {
      await restoreCanonicalGuard()
      await sql.query(
        `DELETE FROM users WHERE id = $1`,
        [fixtureUser],
      )
    })

    afterEach(async () => {
      await restoreCanonicalGuard()
    })

    it('installs the exact PostgreSQL 16/17 catalog identity', async () => {
      await expect(
        sql.query(TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL),
      ).resolves.toBeTruthy()
      await expect(
        sql.query(TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL),
      ).resolves.toBeTruthy()
      await expect(
        sql.query(
          TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL,
        ),
      ).resolves.toBeTruthy()
      await expect(
        sql.query(TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL),
      ).resolves.toBeTruthy()
      const { rows } = await sql.query(
        `SELECT PG_CATALOG.PG_GET_INDEXDEF(index_relation.oid) AS definition
           FROM PG_CATALOG.pg_class AS index_relation
           JOIN PG_CATALOG.pg_namespace AS namespace
             ON namespace.oid = index_relation.relnamespace
          WHERE namespace.nspname = 'public'
            AND index_relation.relname IN (
                  'uq_rithmic_batch_active_grant_user',
                  'uq_rithmic_batch_funded_eval_lineage'
                )
          ORDER BY index_relation.relname`,
      )
      expect(rows).toHaveLength(2)
      expect(rows[0].definition).toContain(
        'CREATE UNIQUE INDEX uq_rithmic_batch_active_grant_user',
      )
      expect(rows[1].definition).toContain(
        'CREATE UNIQUE INDEX uq_rithmic_batch_funded_eval_lineage',
      )
    })

    it('accepts every valid grant status and ignores non-grant null shape fields', async () => {
      const validStatuses = [
        ...TRADESEA_UNRESOLVED_GRANT_STATUSES,
        'completed',
        'failed',
      ]

      try {
        for (const [index, status] of validStatuses.entries()) {
          await expect(sql.query(
            `INSERT INTO public.rithmic_batch_queue (
               id, op_type, user_id, payload_json, status, attempts
             )
             VALUES (
               $1, 'grant_account', $2, '{}'::jsonb, $3, 0
             )`,
            [
              `${fixturePrefix}shape-valid-${index}`,
              `${fixtureUser}-${index}`,
              status,
            ],
          )).resolves.toMatchObject({ rowCount: 1 })
        }

        await expect(sql.query(
          `INSERT INTO public.rithmic_batch_queue (
             id, op_type, user_id, payload_json, status, attempts
           )
           VALUES (
             $1, 'reset_account', NULL, '{}'::jsonb, NULL, 0
           )`,
          [`${fixturePrefix}shape-non-grant-nulls`],
        )).resolves.toMatchObject({ rowCount: 1 })
      } finally {
        await sql.query(
          `DELETE FROM public.rithmic_batch_queue
            WHERE id LIKE $1`,
          [`${fixturePrefix}shape-%`],
        )
      }
    })

    it('requires canonical funded lineage for every automatic conversion capability', async () => {
      const invalidPayloads = [
        {
          releaseCapability: 'activation_purchase',
          accountType: 'funded',
        },
        {
          releaseCapability: 'funded_auto_grant',
          accountType: 'evaluation',
          evalAccountId: `${fixturePrefix}wrong-type-eval`,
        },
        {
          releaseCapability: 'funded_auto_grant',
          accountType: 'funded',
          evalAccountId: '   ',
        },
        {
          releaseCapability: 'activation_purchase',
          evalAccountId: `${fixturePrefix}missing-type-eval`,
        },
      ]

      try {
        for (const [index, payload] of invalidPayloads.entries()) {
          await expect(sql.query(
            `INSERT INTO public.rithmic_batch_queue (
               id, op_type, user_id, payload_json, status, attempts
             )
             VALUES (
               $1, 'grant_account', $2, $3::jsonb, 'failed', 0
             )`,
            [
              `${fixturePrefix}fs-bad-${index}`,
              `it-grant-fs-bad-${index}`,
              JSON.stringify(payload),
            ],
          )).rejects.toMatchObject({
            code: '23514',
            constraint: 'ck_rithmic_batch_funded_eval_shape',
          })
        }

        await expect(sql.query(
          `INSERT INTO public.rithmic_batch_queue (
             id, op_type, user_id, payload_json, status, attempts
           )
           VALUES
             (
               $1, 'grant_account', $4, $5::jsonb, 'failed', 0
             ),
             (
               $2, 'grant_account', $6, $7::jsonb, 'failed', 0
             ),
             (
               $3, 'reset_account', NULL, $8::jsonb, NULL, 0
             )`,
          [
            `${fixturePrefix}fs-auto`,
            `${fixturePrefix}fs-admin`,
            `${fixturePrefix}fs-non-grant`,
            'it-grant-fs-auto',
            JSON.stringify({
              releaseCapability: 'funded_auto_grant',
              accountType: 'funded',
              evalAccountId: `${fixturePrefix}canonical-eval`,
            }),
            'it-grant-fs-admin',
            JSON.stringify({
              releaseCapability: 'admin_expansive_write',
              accountType: 'funded',
            }),
            JSON.stringify({
              releaseCapability: 'activation_purchase',
              accountType: 'evaluation',
            }),
          ],
        )).resolves.toMatchObject({ rowCount: 3 })
      } finally {
        await sql.query(
          `DELETE FROM public.rithmic_batch_queue
            WHERE id LIKE $1`,
          [`${fixturePrefix}fs-%`],
        )
      }
    })

    it('quarantines only stale pending grants without releasing their owner slot', async () => {
      await seedFixtureUser()
      const staleGrantId = `${fixturePrefix}stale-pending`
      const freshGrantId = `${fixturePrefix}fresh-pending`
      const staleNonGrantId = `${fixturePrefix}stale-non-grant`
      const preservedPayload = {
        filename: 'rithmic_batch_stale_pending.csv',
        evidence: 'preserve-me',
      }

      await sql.query(
        `INSERT INTO public.rithmic_batch_queue (
           id, op_type, user_id, payload_json, status, attempts,
           submitted_filename, created_at, updated_at, last_error
         )
         VALUES
           (
             $1, 'grant_account', $4, $5::jsonb, 'pending', 2,
             'rithmic_batch_stale_pending.csv',
             NOW() - INTERVAL '25 hours',
             NOW() - INTERVAL '25 hours',
             'preexisting transport observation'
           ),
           (
             $2, 'grant_account', $6, '{}'::jsonb, 'pending', 0,
             NULL, NOW(), NOW(), NULL
           ),
           (
             $3, 'set_liq_only', NULL, '{}'::jsonb, 'pending', 0,
             NULL, NOW() - INTERVAL '25 hours',
             NOW() - INTERVAL '25 hours', NULL
           )`,
        [
          staleGrantId,
          freshGrantId,
          staleNonGrantId,
          fixtureUser,
          JSON.stringify(preservedPayload),
          `${fixtureUser}-fresh`,
        ],
      )

      await expect(
        db.escalateStalePendingRithmicGrants(24),
      ).resolves.toBe(1)

      const { rows } = await sql.query(
        `SELECT id, status, attempts, submitted_filename, payload_json,
                review_required_at IS NOT NULL AS has_review_timestamp,
                last_error
           FROM public.rithmic_batch_queue
          WHERE id IN ($1, $2, $3)
          ORDER BY id`,
        [staleGrantId, freshGrantId, staleNonGrantId],
      )
      expect(rows).toEqual([
        expect.objectContaining({
          id: freshGrantId,
          status: 'pending',
          has_review_timestamp: false,
        }),
        expect.objectContaining({
          id: staleNonGrantId,
          status: 'pending',
          has_review_timestamp: false,
        }),
        expect.objectContaining({
          id: staleGrantId,
          status: 'needs_review',
          attempts: 2,
          submitted_filename: 'rithmic_batch_stale_pending.csv',
          payload_json: preservedPayload,
          has_review_timestamp: true,
          last_error:
            'preexisting transport observation; stale pending grant; transport disposition unproven',
        }),
      ])

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: `${fixturePrefix}replacement-refused`,
          userId: fixtureUser,
          payloadJson: { replacement: true },
        }),
      ).resolves.toMatchObject({
        disposition: 'concurrent',
      })
      await expect(
        db.escalateStalePendingRithmicGrants(24),
      ).resolves.toBe(0)
    })

    it('rejects malformed grant rows at the CHECK boundary', async () => {
      const invalidShapes = [
        {
          id: `${fixturePrefix}shape-null-owner`,
          userId: null,
          status: 'pending',
        },
        {
          id: `${fixturePrefix}shape-null-status`,
          userId: fixtureUser,
          status: null,
        },
        {
          id: `${fixturePrefix}shape-unknown-status`,
          userId: fixtureUser,
          status: 'mystery',
        },
      ]

      for (const invalid of invalidShapes) {
        await expect(sql.query(
          `INSERT INTO public.rithmic_batch_queue (
             id, op_type, user_id, payload_json, status, attempts
           )
           VALUES (
             $1, 'grant_account', $2, '{}'::jsonb, $3, 0
           )`,
          [invalid.id, invalid.userId, invalid.status],
        )).rejects.toMatchObject({
          code: '23514',
          constraint: 'ck_rithmic_batch_grant_shape',
        })
      }

      const { rows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM public.rithmic_batch_queue
          WHERE id LIKE $1`,
        [`${fixturePrefix}shape-%`],
      )
      expect(Number(rows[0].count)).toBe(0)
    })

    const expectMarkerPresentGrantShapeCatalogFailure = async (
      replacementConstraintSql?: string,
    ) => {
      await restoreCanonicalGuard()
      expect(await grantShapeMarkers()).toEqual(grantShapeMigrationKeys)

      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           DROP CONSTRAINT ck_rithmic_batch_grant_shape`,
      )
      if (replacementConstraintSql) {
        await sql.query(replacementConstraintSql)
      }

      try {
        const initialization = await db.initDatabase()
        expect(initialization.success).toBe(false)
        expect(initialization.error).toMatch(
          /tradesea_grant_shape_catalog.*grant-shape guard is missing or non-canonical/i,
        )
        expect(await grantShapeMarkers()).toEqual(
          grantShapeMigrationKeys,
        )
      } finally {
        await restoreCanonicalGuard()
      }
    }

    it('rejects a missing grant-shape CHECK while both markers remain', async () => {
      await expectMarkerPresentGrantShapeCatalogFailure()
    }, 180_000)

    it('rejects a weak grant-shape CHECK while both markers remain', async () => {
      await expectMarkerPresentGrantShapeCatalogFailure(
        `ALTER TABLE public.rithmic_batch_queue
           ADD CONSTRAINT ck_rithmic_batch_grant_shape
           CHECK (
             op_type::text <> 'grant_account'::text
             OR user_id IS NOT NULL
           )`,
      )
    }, 180_000)

    it('does not stamp grant-shape markers over a weak same-name CHECK', async () => {
      await restoreCanonicalGuard()
      await sql.query(
        `DELETE FROM public.app_schema_migrations
          WHERE migration_key IN ($1, $2)`,
        [
          TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY,
          TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY,
        ],
      )
      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           DROP CONSTRAINT ck_rithmic_batch_grant_shape`,
      )
      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           ADD CONSTRAINT ck_rithmic_batch_grant_shape
           CHECK (
             op_type::text <> 'grant_account'::text
             OR user_id IS NOT NULL
           )
           NOT VALID`,
      )

      try {
        const initialization = await db.initDatabase()
        expect(initialization.success).toBe(false)
        expect(initialization.error).toMatch(
          /tradesea_grant_shape_install_v1.*grant-shape guard is missing or non-canonical/i,
        )
        expect(await grantShapeMarkers()).toEqual([])
      } finally {
        await restoreCanonicalGuard()
      }
    }, 180_000)

    it('does not stamp the migration over a weak same-name index', async () => {
      await sql.query(
        `DELETE FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [TRADESEA_ACTIVE_GRANT_MIGRATION_KEY],
      )
      await sql.query(
        'DROP INDEX public.uq_rithmic_batch_active_grant_user',
      )
      await sql.query(
        `CREATE UNIQUE INDEX uq_rithmic_batch_active_grant_user
           ON public.rithmic_batch_queue (user_id)
          WHERE user_id IS NOT NULL
            AND op_type = 'grant_account'
            AND status = 'pending'`,
      )

      try {
        const initialization = await db.initDatabase()
        expect(initialization.success).toBe(false)
        expect(initialization.error).toMatch(
          /active-grant arbiter is missing or non-canonical/i,
        )
        const { rows } = await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM public.app_schema_migrations
            WHERE migration_key = $1`,
          [TRADESEA_ACTIVE_GRANT_MIGRATION_KEY],
        )
        expect(Number(rows[0].count)).toBe(0)
      } finally {
        await restoreCanonicalGuard()
      }
    }, 180_000)

    const expectMarkerPresentCatalogFailure = async (
      replacementIndexSql?: string,
    ) => {
      await restoreCanonicalGuard()
      const markerBefore = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [TRADESEA_ACTIVE_GRANT_MIGRATION_KEY],
      )
      expect(Number(markerBefore.rows[0].count)).toBe(1)

      await sql.query(
        'DROP INDEX public.uq_rithmic_batch_active_grant_user',
      )
      if (replacementIndexSql) {
        await sql.query(replacementIndexSql)
      }

      try {
        const initialization = await db.initDatabase()
        expect(initialization.success).toBe(false)
        expect(initialization.error).toMatch(
          /tradesea_active_grant_owner_catalog.*active-grant arbiter is missing or non-canonical/i,
        )
        const markerAfter = await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM public.app_schema_migrations
            WHERE migration_key = $1`,
          [TRADESEA_ACTIVE_GRANT_MIGRATION_KEY],
        )
        expect(Number(markerAfter.rows[0].count)).toBe(1)
      } finally {
        await restoreCanonicalGuard()
      }
    }

    it('rejects a missing active-grant index while its marker remains', async () => {
      await expectMarkerPresentCatalogFailure()
    }, 180_000)

    it('rejects a weak active-grant index while its marker remains', async () => {
      await expectMarkerPresentCatalogFailure(
        `CREATE UNIQUE INDEX uq_rithmic_batch_active_grant_user
           ON public.rithmic_batch_queue (user_id)
          WHERE user_id IS NOT NULL
            AND op_type = 'grant_account'
            AND status = 'pending'`,
      )
    }, 180_000)

    it('keeps one lifetime funded conversion across completion and releases only definitive failure', async () => {
      const firstOwner = `${fixtureUser}-lineage-a`
      const secondOwner = `${fixtureUser}-lineage-b`
      const evalAccountId = `${fixturePrefix}lifetime-eval`
      const firstBatchId = `${fixturePrefix}lifetime-first`
      const blockedBatchId = `${fixturePrefix}lifetime-blocked`
      const retryBatchId = `${fixturePrefix}lifetime-retry`
      const payload = {
        releaseCapability: 'funded_auto_grant',
        accountType: 'funded',
        evalAccountId,
      }
      await seedGrantOwner(firstOwner)
      await seedGrantOwner(secondOwner)

      try {
        await expect(
          db.createRithmicGrantBatchUnderCaseAuthority({
            id: firstBatchId,
            userId: firstOwner,
            payloadJson: payload,
          }),
        ).resolves.toMatchObject({ disposition: 'created' })
        await sql.query(
          `UPDATE rithmic_batch_queue
              SET status = 'completed',
                  completed_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1`,
          [firstBatchId],
        )

        await expect(
          db.createRithmicGrantBatchUnderCaseAuthority({
            id: blockedBatchId,
            userId: secondOwner,
            payloadJson: payload,
          }),
        ).resolves.toMatchObject({
          disposition: 'concurrent',
          batch: expect.objectContaining({
            id: firstBatchId,
            userId: firstOwner,
            status: 'completed',
          }),
        })
        await expect(sql.query(
          `SELECT COUNT(*)::int AS count
             FROM rithmic_batch_queue
            WHERE BTRIM(payload_json ->> 'evalAccountId') = $1`,
          [evalAccountId],
        )).resolves.toMatchObject({ rows: [{ count: 1 }] })

        await sql.query(
          `UPDATE rithmic_batch_queue
              SET status = 'failed',
                  failed_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1`,
          [firstBatchId],
        )
        await expect(
          db.createRithmicGrantBatchUnderCaseAuthority({
            id: retryBatchId,
            userId: secondOwner,
            payloadJson: payload,
          }),
        ).resolves.toMatchObject({
          disposition: 'created',
          batch: expect.objectContaining({ id: retryBatchId }),
        })
      } finally {
        await sql.query(
          'DELETE FROM rithmic_batch_queue WHERE id LIKE $1',
          [`${fixturePrefix}lifetime-%`],
        )
        await sql.query(
          'DELETE FROM users WHERE id IN ($1, $2)',
          [firstOwner, secondOwner],
        )
      }
    })

    it('refuses duplicate legacy funded-eval lineages without rewriting evidence', async () => {
      const firstOwner = `${fixtureUser}-duplicate-lineage-a`
      const secondOwner = `${fixtureUser}-duplicate-lineage-b`
      const evalAccountId = `${fixturePrefix}duplicate-lineage-eval`
      const firstBatchId = `${fixturePrefix}duplicate-lineage-a`
      const secondBatchId = `${fixturePrefix}duplicate-lineage-b`
      await seedGrantOwner(firstOwner)
      await seedGrantOwner(secondOwner)
      await sql.query(
        'DROP INDEX public.uq_rithmic_batch_funded_eval_lineage',
      )
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id, op_type, user_id, payload_json, status, attempts
         )
         VALUES
           ($1, 'grant_account', $3, $5::jsonb, 'completed', 0),
           ($2, 'grant_account', $4, $5::jsonb, 'completed', 0)`,
        [
          firstBatchId,
          secondBatchId,
          firstOwner,
          secondOwner,
          JSON.stringify({
            releaseCapability: 'activation_purchase',
            accountType: 'funded',
            evalAccountId,
          }),
        ],
      )

      try {
        const migrationError = await sql.query(
          TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL,
        ).then(
          () => null,
          error => error,
        )
        expect(migrationError).toMatchObject({
          code: '55000',
          message: expect.stringMatching(/duplicate conversion lineages/i),
        })
        expect(migrationError?.detail).toContain(
          `${firstBatchId}[completed]`,
        )
        const { rows } = await sql.query(
          `SELECT id, status
             FROM rithmic_batch_queue
            WHERE id IN ($1, $2)
            ORDER BY id`,
          [firstBatchId, secondBatchId],
        )
        expect(rows).toEqual([
          { id: firstBatchId, status: 'completed' },
          { id: secondBatchId, status: 'completed' },
        ])
      } finally {
        await sql.query(
          'DELETE FROM rithmic_batch_queue WHERE id IN ($1, $2)',
          [firstBatchId, secondBatchId],
        )
        await sql.query(
          'DELETE FROM users WHERE id IN ($1, $2)',
          [firstOwner, secondOwner],
        )
        await restoreCanonicalGuard()
      }
    })

    it('refuses ambiguous legacy duplicates without changing their status', async () => {
      await seedFixtureUser()
      await sql.query(
        'DROP INDEX public.uq_rithmic_batch_active_grant_user',
      )
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id, op_type, user_id, payload_json, status, attempts
         )
         VALUES
           ($1, 'grant_account', $3, '{}'::jsonb, 'submitted', 0),
           ($2, 'grant_account', $3, '{}'::jsonb, 'needs_review', 0)`,
        [
          `${fixturePrefix}duplicate-a`,
          `${fixturePrefix}duplicate-b`,
          fixtureUser,
        ],
      )

      try {
        await expect(
          sql.query(TRADESEA_ACTIVE_GRANT_INDEX_SQL),
        ).rejects.toMatchObject({
          code: '55000',
          message: expect.stringMatching(/duplicate unresolved grants/i),
          detail: expect.stringContaining(
            `${fixturePrefix}duplicate-a[submitted]`,
          ),
        })
        const { rows } = await sql.query(
          `SELECT id, status
             FROM rithmic_batch_queue
            WHERE id LIKE $1
            ORDER BY id`,
          [`${fixturePrefix}%`],
        )
        expect(rows).toEqual([
          {
            id: `${fixturePrefix}duplicate-a`,
            status: 'submitted',
          },
          {
            id: `${fixturePrefix}duplicate-b`,
            status: 'needs_review',
          },
        ])
      } finally {
        await restoreCanonicalGuard()
      }
    })

    it('refuses malformed or unresolved unattributed legacy grants', async () => {
      await seedFixtureUser()
      await sql.query(
        'DROP INDEX public.uq_rithmic_batch_active_grant_user',
      )
      await sql.query(
        `ALTER TABLE public.rithmic_batch_queue
           DROP CONSTRAINT ck_rithmic_batch_grant_shape`,
      )
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id, op_type, user_id, payload_json, status, attempts
         )
         VALUES
           ($1, 'grant_account', $4, '{}'::jsonb, NULL, 0),
           ($2, 'grant_account', NULL, '{}'::jsonb, 'pending', 0),
           ($3, 'grant_account', $4, '{}'::jsonb, 'mystery', 0)`,
        [
          `${fixturePrefix}null-status`,
          `${fixturePrefix}null-owner`,
          `${fixturePrefix}unknown-status`,
          fixtureUser,
        ],
      )

      try {
        const preflightError = await sql.query(
          TRADESEA_ACTIVE_GRANT_INDEX_SQL,
        ).then(
          () => null,
          error => error,
        )
        expect(preflightError).toMatchObject({
          code: '55000',
          message: expect.stringMatching(/unattributed or malformed/i),
        })
        expect(preflightError?.detail).toContain(
          `${fixturePrefix}null-status[owner=${fixtureUser},status=NULL]`,
        )
        expect(preflightError?.detail).toContain(
          `${fixturePrefix}null-owner[owner=NULL,status=pending]`,
        )
        expect(preflightError?.detail).toContain(
          `${fixturePrefix}unknown-status[owner=${fixtureUser},status=mystery]`,
        )
      } finally {
        await restoreCanonicalGuard()
      }
    })
  })

  describe('generation-fenced TradeSea case controls', () => {
    const USER = 'it-hold-user'
    const ROLLBACK_USER = 'it-hold-rollback-user'
    const CONCURRENT_USER = 'it-hold-concurrent-user'
    const QUARANTINE_USER = 'it-hold-quarantine-user'
    const MARKER_USER = 'it-hold-marker-user'
    const FINALIZE_USER = 'it-hold-finalize-user'
    const ACTION_USER = 'it-hold-action-user'
    const ACTION_FINALIZE_USER = 'it-hold-action-finalize-user'
    const accountIds = [
      'it-hold-account-1',
      'it-hold-account-2',
      'it-hold-rollback-account-1',
      'it-hold-rollback-account-2',
      'it-hold-concurrent-account',
      'it-hold-quarantine-account',
      'it-hold-finalize-account',
    ]

    const seedUser = async (id: string, email: string) => {
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, created_at, updated_at
         )
         VALUES ($1, $2, 'x', 'Hold', 'Test', NOW(), NOW())
         ON CONFLICT (id) DO NOTHING`,
        [id, email],
      )
    }

    const seedAccount = async (
      id: string,
      userId: string,
      vendorResourceId: string,
      status = 'active',
    ) => {
      await sql.query(
        `INSERT INTO accounts (
           id,
           user_id,
           volumetrica_account_id,
           account_type,
           account_size,
           status,
           provider,
           external_account_id,
           created_at,
           updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000, $5,
           'tradesea', $4, NOW(), NOW()
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          userId,
          `tradesea:${vendorResourceId}`,
          vendorResourceId,
          status,
        ],
      )
    }
    const seedCapturedResetIntent = async (
      query: string,
      values: unknown[],
    ) => {
      await sql.query(
        `ALTER TABLE tradesea_reset_purchase_intents
           DISABLE TRIGGER
             trg_trs_reset_intent_authnet_environment`,
      )
      try {
        return await sql.query(query, values)
      } finally {
        await sql.query(
          `ALTER TABLE tradesea_reset_purchase_intents
             ENABLE ALWAYS TRIGGER
               trg_trs_reset_intent_authnet_environment`,
        )
      }
    }
    const seedUnresolvedResetMoney = async (
      userId: string,
      accountId: string,
      suffix: string,
    ) => {
      const intentId = `it-case-reset-intent-${suffix}`
      const paymentId = `it-case-reset-payment-${suffix}`
      const authnetRefId =
        `trcf${createHash('sha256')
          .update(suffix)
          .digest('hex')
          .slice(0, 16)}`
      const authnetTransId = `it-case-reset-trans-${suffix}`
      await sql.query(
        `INSERT INTO payments (
           id,
           order_id,
           user_id,
           account_id,
           amount,
           currency,
           status,
           payment_type,
           provider,
           authnet_ref_id,
           authnet_trans_id,
           created_at,
           updated_at
         )
         VALUES (
           $1, $3, $2, $4, 7140, 'usd', 'captured', 'eval_reset',
           'tradesea', $3, $5, NOW() AT TIME ZONE 'UTC',
           NOW() AT TIME ZONE 'UTC'
         )`,
        [
          paymentId,
          userId,
          authnetRefId,
          accountId,
          authnetTransId,
        ],
      )
      await seedCapturedResetIntent(
        `INSERT INTO tradesea_reset_purchase_intents (
           id,
           live_key,
           user_id,
           case_vendor_generation,
           account_id,
           external_account_id,
           state,
           account_size,
           account_type,
           billing_style,
           account_style,
           account_created_at,
           account_updated_at,
           reset_generation,
           eligibility_expires_at,
           amount_cents,
           currency,
           authnet_ref_id,
           authnet_trans_id,
           authnet_environment,
           charge_claim_id,
           payment_id,
           reset_plan_version,
           reset_plan_sha256,
           reset_plan_csv_sha256,
           reset_plan_json,
           captured_at
         )
         SELECT
           $1::varchar(50),
           $6::char(64),
           $2::varchar(50),
           COALESCE(owner.case_vendor_generation, 0),
           account.id,
           account.external_account_id,
           'captured',
           account.account_size,
           account.account_type,
           COALESCE(account.billing_style, 'standard'),
           COALESCE(account.account_style, 'track'),
           account.created_at,
           account.updated_at,
           COALESCE(account.reset_count, 0),
           NOW() + INTERVAL '2 hours',
           7140,
           'usd',
           $3::varchar(20),
           $5::varchar(64),
           'sandbox',
           $7::varchar(100),
           $4::varchar(50),
           1,
           $8::char(64),
           $9::char(64),
           '{"ops":[]}'::jsonb,
           NOW()
         FROM users AS owner
         JOIN accounts AS account
           ON account.id = $10::varchar(50)
          AND account.user_id = owner.id
        WHERE owner.id = $2::varchar(50)`,
        [
          intentId,
          userId,
          authnetRefId,
          paymentId,
          authnetTransId,
          createHash('sha256').update(`live:${suffix}`).digest('hex'),
          `it-case-reset-claim-${suffix}`,
          createHash('sha256').update(`plan:${suffix}`).digest('hex'),
          createHash('sha256').update(`csv:${suffix}`).digest('hex'),
          accountId,
        ],
      )
      return { intentId, paymentId }
    }
    const clearUnresolvedResetMoney = async (fixture: {
      intentId: string
      paymentId: string
    }) => {
      await sql.query(
        `DELETE FROM tradesea_reset_purchase_intents WHERE id = $1`,
        [fixture.intentId],
      )
      await sql.query(`DELETE FROM payments WHERE id = $1`, [
        fixture.paymentId,
      ])
    }
    const seedUnclassifiedLateVoidMoney = async (input: {
      userId: string
      accountId: string
      suffix: string
    }) => {
      const scope = `${input.userId}:${input.accountId}:${input.suffix}`
      const identitySha = createHash('sha256').update(scope).digest('hex')
      const intentId = `tsr_${identitySha.slice(0, 24)}`
      const paymentId = `pay_${intentId}`
      const authnetRefId = `rs${identitySha.slice(0, 18)}`
      const authnetTransId = (
        BigInt(`0x${identitySha.slice(0, 12)}`) + 1n
      ).toString()
      const planSha256 = createHash('sha256')
        .update(`case-b3a-plan:${scope}`)
        .digest('hex')
      const planCsvSha256 = createHash('sha256')
        .update(`case-b3a-csv:${scope}`)
        .digest('hex')
      const liveKey = createHash('sha256')
        .update(`case-b3a-live:${scope}`)
        .digest('hex')
      const chargeClaimId = `case-b3a-${identitySha.slice(0, 32)}`

      await sql.query(
        `INSERT INTO payments (
           id,
           order_id,
           user_id,
           account_id,
           amount,
           currency,
           status,
           payment_type,
           provider,
           authnet_ref_id,
           authnet_trans_id,
           created_at,
           updated_at
         )
         VALUES (
           $1, $3, $2, $4, 7140, 'usd', 'captured', 'eval_reset',
           'tradesea', $3, $5, NOW() AT TIME ZONE 'UTC',
           NOW() AT TIME ZONE 'UTC'
         )`,
        [
          paymentId,
          input.userId,
          authnetRefId,
          input.accountId,
          authnetTransId,
        ],
      )
      await seedCapturedResetIntent(
        `INSERT INTO tradesea_reset_purchase_intents (
           id,
           live_key,
           user_id,
           case_vendor_generation,
           account_id,
           external_account_id,
           state,
           account_size,
           account_type,
           billing_style,
           account_style,
           account_created_at,
           account_updated_at,
           reset_generation,
           eligibility_expires_at,
           amount_cents,
           currency,
           authnet_ref_id,
           authnet_trans_id,
           authnet_environment,
           charge_claim_id,
           payment_id,
           reset_plan_version,
           reset_plan_sha256,
           reset_plan_csv_sha256,
           reset_plan_json,
           captured_at
         )
         SELECT
           $1::varchar(50),
           $6::char(64),
           owner.id,
           COALESCE(owner.case_vendor_generation, 0),
           account.id,
           account.external_account_id,
           'captured',
           account.account_size,
           account.account_type,
           COALESCE(account.billing_style, 'standard'),
           COALESCE(account.account_style, 'track'),
           account.created_at,
           account.updated_at,
           COALESCE(account.reset_count, 0),
           NOW() + INTERVAL '2 hours',
           7140,
           'usd',
           $3::varchar(20),
           $5::varchar(64),
           'sandbox',
           $7::varchar(64),
           $4::varchar(50),
           1,
           $8::char(64),
           $9::char(64),
           '{"ops":[]}'::jsonb,
           clock_timestamp()
         FROM users AS owner
         JOIN accounts AS account
           ON account.id = $10::varchar(50)
          AND account.user_id = owner.id
        WHERE owner.id = $2::varchar(50)`,
        [
          intentId,
          input.userId,
          authnetRefId,
          paymentId,
          authnetTransId,
          liveKey,
          chargeClaimId,
          planSha256,
          planCsvSha256,
          input.accountId,
        ],
      )

      const intent =
        await resetPurchase.getTradeseaResetPurchaseIntent(intentId)
      expect(intent).not.toBeNull()
      const batchId = `it-hold-b3a-${identitySha.slice(0, 16)}`
      const outgoingFileId = `raf_it_b3a_${identitySha.slice(0, 16)}`
      const filename = `${batchId}.csv`
      const expectedSftpPath = `RithmicTest/coperations/${filename}`
      const transportError = 'integration crash-fence prebind failure'
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id,
           op_type,
           user_id,
           account_id,
           payload_json,
           status,
           attempts,
           failed_at,
           last_error,
           created_at,
           updated_at
         )
         VALUES (
           $1, 'paid_reset', $2, $3, $4::jsonb, 'failed', 0,
           clock_timestamp(), $5, clock_timestamp(), clock_timestamp()
         )`,
        [
          batchId,
          input.userId,
          input.accountId,
          JSON.stringify({
            releaseCapability: 'reset_purchase',
            filename,
            externalAccountId: intent!.externalAccountId,
            csvSha256: intent!.resetPlanCsvSha256,
            acknowledgementProjection:
              resetPurchase.paidResetAcknowledgementProjection(intent!),
          }),
          transportError,
        ],
      )
      await sql.query(
        `INSERT INTO rithmic_outgoing_files (
           id,
           filename,
           sftp_path,
           row_count,
           ack_state,
           content_sha256,
           last_error
         )
         VALUES ($1, $2, $3, 0, 'not_dispatched', $4, $5)`,
        [
          outgoingFileId,
          filename,
          expectedSftpPath,
          planCsvSha256,
          transportError,
        ],
      )
      await expect(
        resetPurchase.markTradeseaResetPreBindNotDispatched({
          intentId,
          error: transportError,
          transportProof: {
            contract: 'rithmic_sftp_not_dispatched_v1',
            outgoingFileId,
            batchId,
            filename,
            expectedSftpPath,
            phase: 'prepare',
            renameAttempted: false,
          },
        }),
      ).resolves.toBe(true)

      const attemptId = `tsrr${identitySha.slice(16, 32)}`
      const requestSha256 = createHash('sha256')
        .update(`case-b3a-void-request:${scope}`)
        .digest('hex')
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId,
        kind: 'void',
        claimToken: `case-b3a-${identitySha.slice(0, 20)}`,
        claimedBy: 'integration-case-release-crash-fence',
        attemptId,
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId,
        attemptId,
        claimToken: attempt!.claimToken,
        requestSha256,
      })).resolves.toBe(true)

      const refusal = normalizeAuthnetVoidRefusalEvidence({
        processorEnvironment: 'sandbox',
        attemptId,
        requestSha256,
        createTransactionResponse: {
          refId: attemptId,
          messages: {
            resultCode: 'Ok',
            message: [{
              code: 'I00001',
              text: 'Successful.',
            }],
          },
          transactionResponse: {
            responseCode: '3',
            transId: '0',
            errors: [{
              errorCode: '33',
              errorText: 'The void request was not approved.',
            }],
          },
        },
      })
      await expect(resetRefund.recordTradeseaResetVoidRefusal({
        intentId,
        attemptId,
        evidence: refusal,
      })).resolves.toBe('recorded')
      const probeId = `anprb_${identitySha.slice(0, 32)}`
      await expect(resetRefund.beginTradeseaResetVoidNoEffectProbe({
        intentId,
        attemptId,
        probeId,
      })).resolves.toMatchObject({ id: probeId })
      const settledParent = normalizeAuthnetSettledChargeEvidence({
        processorEnvironment: 'sandbox',
        probeId,
        transactionDetailsResponse: {
          messages: {
            resultCode: 'Ok',
            message: [{
              code: 'I00001',
              text: 'Successful.',
            }],
          },
          transaction: {
            transId: authnetTransId,
            transactionType: 'authCaptureTransaction',
            transactionStatus: 'settledSuccessfully',
            responseCode: 1,
            order: {
              invoiceNumber: authnetRefId,
            },
            authAmount: '71.40',
            settleAmount: '71.40',
            batch: {
              batchId: (
                BigInt(`0x${identitySha.slice(32, 44)}`) + 1n
              ).toString(),
              settlementState: 'settledSuccessfully',
              settlementTimeUTC:
                new Date(Date.now() - 60_000).toISOString(),
            },
          },
        },
      })
      await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
        intentId,
        attemptId,
        evidence: settledParent,
      })).resolves.toBe('confirmed')

      const sourceObservedAt = new Date().toISOString()
      const payloadSha256 = createHash('sha256')
        .update(`case-b3a-late-void:${scope}`)
        .digest('hex')
      const sourceEventId =
        `sandbox:it-case-b3a-late-void-${identitySha.slice(0, 16)}`
      const normalizedObservationId = deriveAuthnetReversalObservationId({
        source: 'authnet_webhook',
        sourceEventId,
        transactionId: authnetTransId,
        parentTransactionId: authnetTransId,
        merchantReferenceId: attemptId,
        payloadSha256,
      })
      const observation: TradeseaResetProcessorObservation = {
        id: normalizedObservationId,
        processorEnvironment: 'sandbox',
        source: 'authnet_webhook',
        sourceEventId,
        eventType: 'net.authorize.payment.void.created',
        transactionId: authnetTransId,
        parentTransactionId: authnetTransId,
        merchantReferenceId: attemptId,
        transactionType: 'voidTransaction',
        transactionStatus: 'voided',
        amountCents: 7_140,
        currency: 'usd',
        payloadSha256,
        evidence: {},
        sourceObservedAt,
      }
      const candidateSha256 = createHash('sha256')
        .update(JSON.stringify({
          version: 1,
          id: observation.id,
          processorEnvironment: observation.processorEnvironment,
          source: observation.source,
          sourceEventId: observation.sourceEventId,
          eventType: observation.eventType,
          transactionId: observation.transactionId,
          parentTransactionId: observation.parentTransactionId,
          merchantReferenceId: observation.merchantReferenceId,
          transactionType: observation.transactionType,
          transactionStatus: observation.transactionStatus,
          amountCents: observation.amountCents,
          currency: observation.currency,
          payloadSha256: observation.payloadSha256,
          evidence: observation.evidence,
          sourceObservedAt: observation.sourceObservedAt,
        }))
        .digest('hex')
      const candidateId = `ancand_${candidateSha256}`
      await sql.query(
        `INSERT INTO tradesea_reset_processor_candidates (
           id,
           candidate_sha256,
           normalized_observation_id,
           processor_environment,
           source,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15, '{}'::jsonb,
           $16::timestamptz
         )`,
        [
          candidateId,
          candidateSha256,
          observation.id,
          observation.processorEnvironment,
          observation.source,
          observation.sourceEventId,
          observation.eventType,
          observation.transactionId,
          observation.parentTransactionId,
          observation.merchantReferenceId,
          observation.transactionType,
          observation.transactionStatus,
          observation.amountCents,
          observation.currency,
          observation.payloadSha256,
          observation.sourceObservedAt,
        ],
      )
      return {
        intentId,
        paymentId,
        attemptId,
        candidateId,
      }
    }
    const freshVendorObservation = (state: 'held' | 'released') => ({
      preDispatchObservedState: state,
    })
    const controlEvidenceSessionId =
      `it-session-${randomBytes(12).toString('hex')}`
    let controlEvidenceSequence = 0
    const preparedControlObservations = new Map<
      string,
      Promise<string | null>
    >()

    const getControlTargetContext = async (operationId: string) => {
      const { rows } = await sql.query(
        `SELECT operation.id,
                operation.operation_generation,
                operation.direction,
                operation.control_ib_id,
                operation.control_target_attestation_sha256,
                operation.control_probe_bound_at,
                operation.post_ack_probe_nonce,
                operation.post_ack_probe_bound_at,
                hold.id AS hold_id,
                hold.version AS hold_version,
                hold.case_user_id,
                hold.local_account_id,
                hold.vendor_resource_id
           FROM case_vendor_hold_operations AS operation
           JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
          WHERE operation.id = $1`,
        [operationId],
      )
      const context = rows[0]
      if (!context?.local_account_id) {
        throw new Error('integration control target context is missing')
      }
      return context
    }

    const ensureCaseTransportReservation = async (input: {
      operationId: string
      batchId: string
      filename: string
      expectedSftpPath: string
    }): Promise<string> => {
      const context = await getControlTargetContext(input.operationId)
      const outgoingFileId =
        `raf_it_${createHash('sha256')
          .update([
            input.batchId,
            input.filename,
            input.expectedSftpPath,
          ].join('|'))
          .digest('hex')
          .slice(0, 32)}`
      const contentSha256 = createHash('sha256')
        .update([
          input.operationId,
          input.batchId,
          input.filename,
          input.expectedSftpPath,
        ].join('|'))
        .digest('hex')
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id,
           op_type,
           account_id,
           user_id,
           payload_json,
           status,
           created_at,
           updated_at
         )
         VALUES (
           $1,
           'set_liq_only',
           $2,
           $3,
           JSONB_BUILD_OBJECT(
             'filename', $4::text,
             'adminOp', 'set_liq_only',
             'releaseCapability', 'case_control_write',
             'caseVendorHoldOperationId', $5::text,
             'caseVendorDirection', $6::text,
             'caseControlIbId', $7::text,
             'caseControlExternalAccountId', $8::text,
             'externalAccountId', $8::text,
             'caseControlEnabled', CASE
               WHEN $6::text = 'apply_hold' THEN 'true'
               ELSE 'false'
             END,
             'csvSha256', $9::text
           ),
           'pending',
           clock_timestamp(),
           clock_timestamp()
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          input.batchId,
          context.local_account_id,
          context.case_user_id,
          input.filename,
          input.operationId,
          context.direction,
          context.control_ib_id,
          context.vendor_resource_id,
          contentSha256,
        ],
      )
      await sql.query(
        `INSERT INTO rithmic_outgoing_files (
           id,
           filename,
           sftp_path,
           row_count,
           ack_state,
           content_sha256
         )
         VALUES ($1, $2, $3, 1, 'in_flight', $4)
         ON CONFLICT (id) DO NOTHING`,
        [
          outgoingFileId,
          input.filename,
          input.expectedSftpPath,
          contentSha256,
        ],
      )
      return outgoingFileId
    }

    const markCaseTransportSubmitted = async (input: {
      operationId: string
      batchId: string
    }) => {
      const operation =
        await caseHolds.getCaseVendorHoldOperation(input.operationId)
      if (
        !operation?.rithmicOutgoingFileId
        || !operation.filename
      ) {
        throw new Error('case transport submission identity is missing')
      }
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'submitted',
                submitted_at = clock_timestamp(),
                submitted_filename = $2,
                updated_at = clock_timestamp()
          WHERE id = $1
            AND status = 'pending'`,
        [input.batchId, operation.filename],
      )
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'submitted',
                submitted_at = clock_timestamp()
          WHERE id = $1
            AND ack_state = 'in_flight'`,
        [operation.rithmicOutgoingFileId],
      )
      return caseHolds.markCaseVendorHoldBatchSubmitted(input)
    }

    const proveCaseTransportNotDispatched = async (input: {
      operationId: string
      batchId: string
      phase: 'connect' | 'prepare' | 'upload'
    }) => {
      const operation =
        await caseHolds.getCaseVendorHoldOperation(input.operationId)
      if (
        !operation?.rithmicOutgoingFileId
        || !operation.filename
        || !operation.expectedSftpPath
      ) {
        throw new Error('case transport reservation is incomplete')
      }
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'not_dispatched',
                last_error = 'integration pre-rename failure'
          WHERE id = $1
            AND filename = $2
            AND sftp_path = $3
            AND ack_state = 'in_flight'`,
        [
          operation.rithmicOutgoingFileId,
          operation.filename,
          operation.expectedSftpPath,
        ],
      )
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'failed',
                failed_at = clock_timestamp(),
                updated_at = clock_timestamp(),
                last_error = 'integration pre-rename failure'
          WHERE id = $1
            AND status = 'pending'`,
        [input.batchId],
      )
      return {
        contract: 'rithmic_sftp_not_dispatched_v1' as const,
        outgoingFileId: operation.rithmicOutgoingFileId,
        batchId: input.batchId,
        filename: operation.filename,
        expectedSftpPath: operation.expectedSftpPath,
        phase: input.phase,
        renameAttempted: false as const,
      }
    }

    const ingestSignedControlObservation = async (input: {
      operationId: string
      purpose: 'case_hold_pre_dispatch' | 'case_hold_post_ack'
      observedState: 'held' | 'released'
      probeNonce: string
      targetAttestationSha256: string
      sourceObservedAt?: string
    }) => {
      const context = await getControlTargetContext(input.operationId)
      controlEvidenceSequence++
      const sourceEventId = `it-event-${controlEvidenceSequence}`
      const sourcePayload = JSON.stringify({
        purpose: input.purpose,
        externalAccountId: context.vendor_resource_id,
        fcmLiquidatingOnly: input.observedState === 'held',
        sourceEventId,
      })
      const causalBound =
        input.purpose === 'case_hold_post_ack'
          ? context.post_ack_probe_bound_at
          : context.control_probe_bound_at
      const sourceObservedAt = input.sourceObservedAt ?? new Date(Math.max(
        Date.now(),
        causalBound ? new Date(causalBound).getTime() + 1 : 0,
      )).toISOString()
      const envelope: Parameters<
        typeof controlEvidence.canonicalizeTradeseaControlEvidenceEnvelope
      >[0] = {
        schemaVersion: 1,
        sourceKind: 'rithmic_protocol_current_state_v1',
        purpose: input.purpose,
        producerKeyId: CONTROL_EVIDENCE_KEY_ID,
        environmentId: CONTROL_ENVIRONMENT_ID,
        sourceEndpointId: CONTROL_SOURCE_ENDPOINT_ID,
        ibId: CONTROL_IB_ID,
        externalAccountId: context.vendor_resource_id,
        boundOperationId: input.operationId,
        probeNonce: input.probeNonce,
        targetAttestationSha256: input.targetAttestationSha256,
        sourceSessionId: controlEvidenceSessionId,
        sourceEventId,
        sourceCursor: `it-cursor-${controlEvidenceSequence}`,
        sourceObservedAt,
        producerInstanceId: 'it-fly-machine',
        producerBuildSha: 'd'.repeat(40),
        sourcePayloadSha256: createHash('sha256')
          .update(sourcePayload)
          .digest('hex'),
        fcmLiquidatingOnly: input.observedState === 'held',
        ibLiquidatingOnly: null,
        traderLiquidatingOnly: null,
        effectiveLiquidatingOnly: input.observedState === 'held',
        accountStatus: 'Active',
      }
      const signature = sign(
        null,
        Buffer.from(
          controlEvidence.canonicalizeTradeseaControlEvidenceEnvelope(
            envelope,
          ),
          'utf8',
        ),
        controlEvidenceKeys.privateKey,
      ).toString('base64')
      return controlEvidence.ingestTradeseaControlEvidence(
        envelope,
        signature,
      )
    }

    const prepareSignedControlObservation = (
      input: Record<string, any>,
    ): Promise<string | null> => {
      const existing = preparedControlObservations.get(input.operationId)
      if (existing) return existing
      const pending = (async () => {
        const probeNonce = randomBytes(32).toString('base64url')
        const bound = await caseHolds.bindCaseVendorHoldControlProbe({
          operationId: input.operationId,
          workerId: input.workerId,
          claimToken: input.claimToken,
          expectedHoldVersion: input.expectedHoldVersion,
          probeNonce,
        })
        if (!bound) return null

        const observation = await ingestSignedControlObservation({
          operationId: input.operationId,
          purpose: 'case_hold_pre_dispatch',
          probeNonce,
          targetAttestationSha256:
            bound.controlTargetAttestationSha256!,
          observedState: input.preDispatchObservedState,
        })
        return observation.id
      })()
      preparedControlObservations.set(input.operationId, pending)
      return pending
    }

    const reserveCaseVendorHoldBatchWithObservation = async (
      input: Record<string, any>,
    ) => {
      const controlObservationId =
        await prepareSignedControlObservation(input)
      if (!controlObservationId) return null
      const {
        preDispatchObservedState: _state,
        preDispatchObservedAt: _observedAt,
        preDispatchEvidence: _evidence,
        ...reservation
      } = input
      const outgoingFileId = await ensureCaseTransportReservation({
        operationId: reservation.operationId,
        batchId: reservation.batchId,
        filename: reservation.filename,
        expectedSftpPath: reservation.expectedSftpPath,
      })
      return caseHolds.reserveCaseVendorHoldBatch({
        ...reservation,
        outgoingFileId,
        controlObservationId,
      })
    }

    const acknowledgeCaseTransport = async (input: {
      operationId: string
      batchId: string
    }) => {
      const operation =
        await caseHolds.getCaseVendorHoldOperation(input.operationId)
      if (
        !operation?.rithmicOutgoingFileId
        || !operation.filename
        || !operation.expectedSftpPath
      ) {
        throw new Error('case transport acknowledgement identity is missing')
      }
      const { rows: outgoingRows } = await sql.query(
        `SELECT content_sha256
           FROM rithmic_outgoing_files
          WHERE id = $1`,
        [operation.rithmicOutgoingFileId],
      )
      const contentSha256 = outgoingRows[0]?.content_sha256
      if (
        typeof contentSha256 !== 'string'
        || !/^[0-9a-f]{64}$/.test(contentSha256)
      ) {
        throw new Error('case transport acknowledgement digest is missing')
      }
      const archiveFilename =
        `coperations_${operation.filename}_20260730_120000`
      return caseHolds.observeCaseVendorHoldTransport({
        operationId: input.operationId,
        batchId: input.batchId,
        outgoingFileId: operation.rithmicOutgoingFileId,
        filename: operation.filename,
        expectedSftpPath: operation.expectedSftpPath,
        contentSha256,
        outcome: 'clean_ack',
        evidence: {
          contract: 'rithmic_case_control_transport_v1',
          source: 'archive',
          observedAt: new Date().toISOString(),
          remotePath: `archive/${archiveFilename}`,
          remoteFilename: archiveFilename,
          remoteMtimeMs: Date.now(),
          remoteSizeBytes: 1,
          archiveFilename,
          errorFilename: null,
          errorContentSha256: null,
        },
      })
    }

    let postAckWorkerSequence = 0
    const acknowledgeCaseVendorHoldWithObservation = async (input: {
      operationId: string
      batchId: string
      observedState: 'held' | 'released'
      evidence?: Record<string, unknown>
      workerId?: string
      claimToken?: string
      leaseMs?: number
    }) => {
      const transport = await acknowledgeCaseTransport(input)
      if (!transport) {
        return {
          transport,
          bound: null,
          observation: null,
          settled: null,
        }
      }

      postAckWorkerSequence++
      const workerId =
        input.workerId ?? `it-post-ack-worker-${postAckWorkerSequence}`
      const claimToken =
        input.claimToken ?? `it-post-ack-claim-${postAckWorkerSequence}`
      const probeNonce = randomBytes(32).toString('base64url')
      const bound = await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
        operationId: input.operationId,
        batchId: input.batchId,
        workerId,
        claimToken,
        leaseMs: input.leaseMs ?? 60_000,
        probeNonce,
      })
      if (!bound) {
        return {
          transport,
          bound,
          observation: null,
          settled: null,
        }
      }
      const observation = await ingestSignedControlObservation({
        operationId: input.operationId,
        purpose: 'case_hold_post_ack',
        observedState: input.observedState,
        probeNonce: bound.postAckProbeNonce!,
        targetAttestationSha256:
          bound.controlTargetAttestationSha256!,
      })
      const settled =
        await caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: input.operationId,
          batchId: input.batchId,
          workerId,
          claimToken,
          controlObservationId: observation.id,
          evidence: input.evidence,
        })
      return { transport, bound, observation, settled }
    }

    const createSubmittedApplyHold = async (input: {
      userId: string
      accountId: string
      externalAccountId: string
      batchId: string
      workerId: string
      claimToken: string
      preDispatchObservedState?: 'held' | 'released'
    }) => {
      await seedUser(input.userId, `${input.userId}@example.test`)
      await seedAccount(
        input.accountId,
        input.userId,
        input.externalAccountId,
      )
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: input.userId,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'signed post-ack integration test',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        operationCount: 1,
      })
      const operation = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: input.workerId,
        claimToken: input.claimToken,
        leaseMs: 60_000,
        caseUserId: input.userId,
      })
      expect(operation).not.toBeNull()
      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: operation!.id,
        workerId: input.workerId,
        claimToken: input.claimToken,
        expectedHoldVersion: operation!.expectedHoldVersion,
        batchId: input.batchId,
        filename: `${input.batchId}.csv`,
        expectedSftpPath: `coperations/${input.batchId}.csv`,
        ...freshVendorObservation(
          input.preDispatchObservedState ?? 'released',
        ),
      })).resolves.toMatchObject({ status: 'batch_reserved' })
      await expect(markCaseTransportSubmitted({
        operationId: operation!.id,
        batchId: input.batchId,
      })).resolves.toMatchObject({ status: 'submitted' })
      return operation!
    }

    beforeAll(async () => {
      await seedUser(USER, 'it-hold-user@example.test')
      await seedUser(ROLLBACK_USER, 'it-hold-rollback-user@example.test')
      await seedUser(CONCURRENT_USER, 'it-hold-concurrent-user@example.test')
      await seedUser(QUARANTINE_USER, 'it-hold-quarantine-user@example.test')
      await seedUser(MARKER_USER, 'it-hold-marker-user@example.test')
      await seedUser(FINALIZE_USER, 'it-hold-finalize-user@example.test')
      await seedUser(ACTION_USER, 'it-hold-action-user@example.test')
      await seedUser(
        ACTION_FINALIZE_USER,
        'it-hold-action-finalize-user@example.test',
      )
      await seedAccount(accountIds[0], USER, 'it-hold-target-1')
      await seedAccount(accountIds[1], USER, 'it-hold-target-2')
      await seedAccount(
        accountIds[2],
        ROLLBACK_USER,
        'it-hold-target-rollback-1',
      )
      await seedAccount(
        accountIds[3],
        ROLLBACK_USER,
        'it-hold-target-rollback-2',
      )
      await seedAccount(
        accountIds[4],
        CONCURRENT_USER,
        'it-hold-target-concurrent',
      )
      await seedAccount(
        accountIds[5],
        QUARANTINE_USER,
        'it-hold-target-quarantine',
      )
      await seedAccount(
        accountIds[6],
        FINALIZE_USER,
        'it-hold-target-finalize',
      )
    })

    afterAll(async () => {
      await sql.query(`DROP TRIGGER IF EXISTS it_hold_force_rollback ON case_vendor_holds`).catch(() => {})
      await sql.query(`DROP FUNCTION IF EXISTS it_hold_force_rollback()`).catch(() => {})

      await sql.query(
        `ALTER TABLE tradesea_account_control_observations
           DISABLE TRIGGER trg_tradesea_control_observations_append_only`,
      ).catch(() => {})
      try {
        await sql.query(
          `DELETE FROM tradesea_account_control_observations
            WHERE bound_operation_id IN (
              SELECT operation.id
                FROM case_vendor_hold_operations AS operation
                JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
               WHERE hold.case_user_id LIKE 'it-hold-%'
            )`,
        ).catch(() => {})
      } finally {
        await sql.query(
          `ALTER TABLE tradesea_account_control_observations
             ENABLE TRIGGER trg_tradesea_control_observations_append_only`,
        ).catch(() => {})
      }
      const resetTruncateGuards = [
        [
          'tradesea_reset_refund_work_items',
          'trg_trs_refund_work_reject_truncate',
        ],
        [
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observations_reject_truncate',
        ],
        [
          'tradesea_reset_refund_attempts',
          'trg_tradesea_reset_refund_attempts_reject_truncate',
        ],
        [
          'tradesea_reset_settled_parent_observations',
          'trg_trs_settled_parents_reject_truncate',
        ],
        [
          'tradesea_reset_void_no_effect_probes',
          'trg_trs_void_probes_reject_truncate',
        ],
        [
          'tradesea_reset_void_refusal_observations',
          'trg_trs_void_refusals_reject_truncate',
        ],
        [
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_reject_truncate',
        ],
        [
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_reject_truncate',
        ],
        [
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_reject_truncate',
        ],
        [
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_reject_truncate',
        ],
      ] as const
      try {
        for (const [table, trigger] of resetTruncateGuards) {
          await sql.query(
            `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`,
          )
        }
        await sql.query(
          `TRUNCATE TABLE
             tradesea_reset_refund_work_items,
             tradesea_reset_processor_candidate_outcomes,
             tradesea_reset_processor_observations,
             tradesea_reset_processor_transaction_claims,
             tradesea_reset_processor_identity_claims,
             tradesea_reset_processor_candidates,
             tradesea_reset_settled_parent_observations,
             tradesea_reset_void_no_effect_probes,
             tradesea_reset_void_refusal_observations,
             tradesea_reset_refund_attempts,
             tradesea_reset_purchase_intents`,
        )
      } finally {
        for (const [table, trigger] of resetTruncateGuards) {
          await sql.query(
            `ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`,
          ).catch(() => {})
        }
      }
      await sql.query(
        `DELETE FROM case_vendor_hold_operations
          WHERE hold_id IN (
            SELECT id FROM case_vendor_holds
             WHERE case_user_id LIKE 'it-hold-%'
          )`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM case_vendor_holds WHERE case_user_id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM case_freeze_actions WHERE user_id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM tradesea_reset_processor_observations
          WHERE intent_id IN (
            SELECT id
              FROM tradesea_reset_purchase_intents
             WHERE user_id LIKE 'it-hold-%'
          )`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM tradesea_reset_refund_attempts
          WHERE intent_id IN (
            SELECT id
              FROM tradesea_reset_purchase_intents
             WHERE user_id LIKE 'it-hold-%'
          )`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM tradesea_reset_purchase_intents
          WHERE user_id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM payments WHERE user_id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM rithmic_outgoing_files WHERE id LIKE 'raf_it_%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM rithmic_batch_queue WHERE id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM accounts WHERE id LIKE 'it-hold-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM users WHERE id LIKE 'it-hold-%'`,
      ).catch(() => {})
    })

    it('installs the canonical and immutable-operation tables through initDatabase', async () => {
      const { rows } = await sql.query(
        `SELECT
           to_regclass('case_vendor_holds')::text AS holds,
           to_regclass('case_vendor_hold_operations')::text AS operations,
           to_regclass(
             'tradesea_account_control_observations'
           )::text AS control_observations`,
      )
      expect(rows[0]).toEqual({
        holds: 'case_vendor_holds',
        operations: 'case_vendor_hold_operations',
        control_observations: 'tradesea_account_control_observations',
      })
    })

    it('does not strand a case with no TradeSea hold when the TradeSea finalization permit is closed', async () => {
      const userId = 'it-hold-no-tradesea-finalizer-user'
      const token = 'it-hold-no-tradesea-finalizer-token'
      await seedUser(userId, `${userId}@example.test`)
      await sql.query(
        `UPDATE users
            SET case_frozen_at = NOW(),
                case_freeze_reason = 'non-Tradesea release',
                case_vendor_generation = 1,
                case_unfreeze_token = $2
          WHERE id = $1`,
        [userId, token],
      )

      caseFinalizationPermitOpen = false
      try {
        await expect(caseHolds.finalizeCaseVendorRelease({
          userId,
          generation: 1,
          unfreezeToken: token,
        })).resolves.toBe(true)
      } finally {
        caseFinalizationPermitOpen = true
      }
      const { rows } = await sql.query(
        `SELECT case_frozen_at, case_unfreeze_token
           FROM users
          WHERE id = $1`,
        [userId],
      )
      expect(rows[0]).toMatchObject({
        case_frozen_at: null,
        case_unfreeze_token: null,
      })
    })

    it('blocks grant admission after held authority without creating a queue row', async () => {
      const userId = 'it-hold-grant-blocked-user'
      const batchId = 'it-hold-grant-blocked-batch'
      await seedUser(userId, `${userId}@example.test`)
      await caseFreeze.freezeUserForCase(userId, {
        actor: 'integration-test',
        reason: 'grant admission fence',
        deferVendorPauses: true,
      })

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantBlocked',
            externalAccountId: 'it-hold-grant-blocked-target',
          },
        }),
      ).resolves.toMatchObject({
        disposition: 'authority_blocked',
        batch: null,
      })
      const { rows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM rithmic_batch_queue
          WHERE id = $1`,
        [batchId],
      )
      expect(Number(rows[0].count)).toBe(0)
    })

    it('blocks grant admission atomically for a purchase-blocked owner', async () => {
      const userId = 'it-hold-grant-purchase-blocked-user'
      const batchId = 'it-hold-grant-purchase-blocked-batch'
      await seedUser(userId, `${userId}@example.test`)
      await sql.query(
        `UPDATE users
            SET purchase_blocked = TRUE,
                purchase_blocked_at = NOW(),
                purchase_blocked_by = 'integration-test'
          WHERE id = $1`,
        [userId],
      )

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMPurchaseBlocked',
            externalAccountId:
              'it-hold-grant-purchase-blocked-target',
          },
        }),
      ).resolves.toMatchObject({
        disposition: 'authority_blocked',
        batch: null,
      })
      const { rows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM rithmic_batch_queue
          WHERE id = $1`,
        [batchId],
      )
      expect(Number(rows[0].count)).toBe(0)
    })

    it('admits only one of two pre-snapshot concurrent grants for the same owner', async () => {
      const userId = 'it-hold-double-grant-user'
      await seedUser(userId, `${userId}@example.test`)
      await db.ensureSchemaStrict()
      const gate = await localPostgresPool!.connect()
      let gateOpen = false
      type GrantAdmission = Awaited<
        ReturnType<typeof db.createRithmicGrantBatchUnderCaseAuthority>
      >
      let admissionSettlement:
        Promise<PromiseSettledResult<GrantAdmission>[]> | null = null

      const waitForBothAdmissionWaiters = async () => {
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline) {
          const { rows } = await localPostgresPool!.query(
            `SELECT COUNT(*)::int AS count
               FROM pg_catalog.pg_stat_activity
              WHERE datname = PG_CATALOG.CURRENT_DATABASE()
                AND pid <> PG_CATALOG.PG_BACKEND_PID()
                AND state = 'active'
                AND wait_event_type = 'Lock'
                AND query LIKE '%WITH locked_owner AS MATERIALIZED%'`,
          )
          if (Number(rows[0]?.count) >= 2) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error(
          'both TradeSea admission statements did not reach the owner-row lock',
        )
      }

      try {
        await gate.query('BEGIN ISOLATION LEVEL READ COMMITTED')
        gateOpen = true
        await gate.query(
          `SELECT id
             FROM users
            WHERE id = $1
            FOR UPDATE`,
          [userId],
        )

        admissionSettlement = Promise.allSettled(
          ['a', 'b'].map(suffix =>
            db.createRithmicGrantBatchUnderCaseAuthority({
              id: `it-hold-double-grant-batch-${suffix}`,
              userId,
              payloadJson: {
                externalUserId: 'PFMDoubleGrant',
                externalAccountId:
                  `it-hold-double-grant-target-${suffix}`,
              },
            }),
          ),
        )
        await waitForBothAdmissionWaiters()
        await gate.query('COMMIT')
        gateOpen = false

        const admissions = (await admissionSettlement).map(result => {
          if (result.status === 'rejected') throw result.reason
          return result.value
        })
        expect(
          admissions.filter(result => result.disposition === 'created'),
        ).toHaveLength(1)
        expect(
          admissions.filter(result => result.disposition === 'concurrent'),
        ).toHaveLength(1)
      } finally {
        if (gateOpen) {
          await gate.query('ROLLBACK').catch(() => {})
        }
        gate.release()
        if (admissionSettlement) await admissionSettlement
      }

      expect(
        await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM rithmic_batch_queue
            WHERE user_id = $1
              AND op_type = 'grant_account'
              AND status IN (
                'pending',
                'submitted',
                'completing',
                'unknown_outcome',
                'needs_review'
              )`,
          [userId],
        ),
      ).toMatchObject({ rows: [{ count: 1 }] })
    }, 30_000)

    it('holds every unresolved grant state and releases only terminal history', async () => {
      const userId = 'it-hold-grant-status-fence-user'
      await seedUser(userId, `${userId}@example.test`)

      for (const [index, status] of
        TRADESEA_UNRESOLVED_GRANT_STATUSES.entries()) {
        const admitted =
          await db.createRithmicGrantBatchUnderCaseAuthority({
            id: `it-hold-grant-status-${index}`,
            userId,
            payloadJson: {
              externalUserId: 'PFMGrantStatusFence',
              externalAccountId: `it-hold-grant-status-target-${index}`,
            },
          })
        expect(admitted.disposition).toBe('created')
        await sql.query(
          `UPDATE rithmic_batch_queue SET status = $2 WHERE id = $1`,
          [`it-hold-grant-status-${index}`, status],
        )
        await expect(
          db.createRithmicGrantBatchUnderCaseAuthority({
            id: `it-hold-grant-status-blocked-${index}`,
            userId,
            payloadJson: {
              externalUserId: 'PFMGrantStatusFence',
              externalAccountId:
                `it-hold-grant-status-blocked-target-${index}`,
            },
          }),
        ).resolves.toMatchObject({
          disposition: 'concurrent',
          batch: null,
        })
        await sql.query(
          `UPDATE rithmic_batch_queue
              SET status = $2
            WHERE id = $1`,
          [
            `it-hold-grant-status-${index}`,
            index % 2 === 0 ? 'completed' : 'failed',
          ],
        )
      }

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: 'it-hold-grant-status-after-terminal',
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantStatusFence',
            externalAccountId:
              'it-hold-grant-status-after-terminal-target',
          },
        }),
      ).resolves.toMatchObject({ disposition: 'created' })
    })

    it('rejects grant_account through the generic batch helper before insertion', async () => {
      const batchId = 'it-hold-generic-grant-bypass'
      await expect(db.createRithmicBatch({
        id: batchId,
        opType: 'grant_account',
        userId: USER,
        payloadJson: {},
      } as any)).rejects.toThrow(
        /must use createRithmicGrantBatchUnderCaseAuthority/,
      )
      const { rows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM rithmic_batch_queue
          WHERE id = $1`,
        [batchId],
      )
      expect(Number(rows[0].count)).toBe(0)
    })

    it('parks a held acknowledgement as submitted and makes it reclaimable after unfreeze', async () => {
      const userId = 'it-hold-grant-park-user'
      const batchId = 'it-hold-grant-park-batch'
      const accountId = 'it-hold-grant-park-account'
      await seedUser(userId, `${userId}@example.test`)
      await seedAccount(
        accountId,
        userId,
        'it-hold-grant-park-target',
      )
      await db.createRithmicGrantBatchUnderCaseAuthority({
        id: batchId,
        userId,
        payloadJson: {
          externalUserId: 'PFMGrantPark',
          externalAccountId: 'it-hold-grant-park-target',
        },
      })
      await expect(
        db.markRithmicBatchSubmitted(batchId, 'grant-park.csv'),
      ).resolves.toBe(true)
      await expect(
        db.claimRithmicBatchForCompletion(batchId),
      ).resolves.toBe(true)
      await expect(db.parkRithmicGrantBatchClaim(
        batchId,
        accountId,
        'parked under held case authority',
      )).resolves.toBe(true)
      await expect(db.getRithmicBatchById(batchId)).resolves.toMatchObject({
        status: 'submitted',
        accountId,
        lastError: 'parked under held case authority',
      })
      await expect(
        db.claimRithmicBatchForCompletion(batchId),
      ).resolves.toBe(true)
    })

    it('captures a pre-freeze grant payload then binds its held target to the quarantined local account', async () => {
      const userId = 'it-hold-grant-bind-user'
      const batchId = 'it-hold-grant-bind-batch'
      const accountId = 'it-hold-grant-bind-account'
      const externalAccountId = 'it-hold-grant-bind-target'
      await seedUser(userId, `${userId}@example.test`)

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantBind',
            externalAccountId,
          },
        }),
      ).resolves.toMatchObject({ disposition: 'created' })
      await caseFreeze.freezeUserForCase(userId, {
        actor: 'integration-test',
        reason: 'grant target convergence',
        deferVendorPauses: true,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        caseUserId: userId,
        localAccountId: null,
        desiredState: 'held',
      })

      await seedAccount(accountId, userId, externalAccountId)
      await expect(
        caseHolds.refreshHeldCaseVendorTargets(userId),
      ).resolves.toMatchObject({
        disposition: 'idempotent',
        generation: 1,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        caseUserId: userId,
        localAccountId: accountId,
        desiredState: 'held',
        automationState: 'ready',
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'grant-bind-worker',
        claimToken: 'grant-bind-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })).resolves.toMatchObject({
        direction: 'apply_hold',
      })
    })

    it('binds waiting_slot only when the same unresolved grant owns its exact target', async () => {
      const userId = 'it-hold-grant-waiting-bind-user'
      const batchId = 'it-hold-grant-waiting-bind-batch'
      const accountId = 'it-hold-grant-waiting-bind-account'
      const externalAccountId = 'it-hold-grant-waiting-bind-target'
      await seedUser(userId, `${userId}@example.test`)

      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantWaitingBind',
            externalAccountId,
          },
        }),
      ).resolves.toMatchObject({ disposition: 'created' })
      await caseFreeze.freezeUserForCase(userId, {
        actor: 'integration-test',
        reason: 'waiting-slot grant target convergence',
        deferVendorPauses: true,
      })

      await seedAccount(
        accountId,
        userId,
        externalAccountId,
        'waiting_slot',
      )
      await expect(
        caseHolds.refreshHeldCaseVendorTargets(userId),
      ).resolves.toMatchObject({
        disposition: 'idempotent',
        generation: 1,
        reviewCount: 0,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        caseUserId: userId,
        localAccountId: accountId,
        desiredState: 'held',
        automationState: 'ready',
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'grant-waiting-bind-worker',
        claimToken: 'grant-waiting-bind-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })).resolves.toMatchObject({
        direction: 'apply_hold',
      })
    })

    it('does not treat an unrelated waiting_slot TradeSea account as a live hold target', async () => {
      const userId = 'it-hold-unrelated-waiting-user'
      const accountId = 'it-hold-unrelated-waiting-account'
      const externalAccountId = 'it-hold-unrelated-waiting-target'
      await seedUser(userId, `${userId}@example.test`)
      await seedAccount(
        accountId,
        userId,
        externalAccountId,
        'waiting_slot',
      )

      await expect(caseFreeze.freezeUserForCase(userId, {
        actor: 'integration-test',
        reason: 'unrelated waiting-slot target',
        deferVendorPauses: true,
      })).resolves.toMatchObject({
        frozen: true,
        tradeseaHoldCount: 0,
        tradeseaReviewCount: 0,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toBeNull()
    })

    it('quarantines waiting_slot binding when the unresolved grant account id drifts', async () => {
      const userId = 'it-hold-grant-waiting-drift-user'
      const batchId = 'it-hold-grant-waiting-drift-batch'
      const accountId = 'it-hold-grant-waiting-drift-account'
      const otherAccountId =
        'it-hold-grant-waiting-drift-other-account'
      const externalAccountId = 'it-hold-grant-waiting-drift-target'
      await seedUser(userId, `${userId}@example.test`)
      await seedAccount(
        accountId,
        userId,
        externalAccountId,
        'waiting_slot',
      )
      await seedAccount(
        otherAccountId,
        userId,
        'it-hold-grant-waiting-drift-other-target',
        'waiting_slot',
      )
      await expect(
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantWaitingDrift',
            externalAccountId,
          },
        }),
      ).resolves.toMatchObject({ disposition: 'created' })
      await expect(caseFreeze.freezeUserForCase(userId, {
        actor: 'integration-test',
        reason: 'waiting-slot grant binding before account-id drift',
        deferVendorPauses: true,
      })).resolves.toMatchObject({
        frozen: true,
        tradeseaHoldCount: 1,
        tradeseaReviewCount: 0,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        caseUserId: userId,
        localAccountId: accountId,
        desiredState: 'held',
        automationState: 'ready',
      })

      await sql.query(
        `UPDATE rithmic_batch_queue
            SET account_id = $2
          WHERE id = $1`,
        [batchId, otherAccountId],
      )
      await expect(
        caseHolds.refreshHeldCaseVendorTargets(userId),
      ).resolves.toMatchObject({
        disposition: 'idempotent',
        generation: 1,
        reviewCount: 1,
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        caseUserId: userId,
        localAccountId: accountId,
        desiredState: 'held',
        automationState: 'needs_review',
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'grant-waiting-drift-worker',
        claimToken: 'grant-waiting-drift-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })).resolves.toBeNull()
    })

    it('serializes a concurrent grant/freeze race into blocked admission or a captured held target', async () => {
      const userId = 'it-hold-grant-race-user'
      const batchId = 'it-hold-grant-race-batch'
      const externalAccountId = 'it-hold-grant-race-target'
      await seedUser(userId, `${userId}@example.test`)

      const [admission, frozen] = await Promise.all([
        db.createRithmicGrantBatchUnderCaseAuthority({
          id: batchId,
          userId,
          payloadJson: {
            externalUserId: 'PFMGrantRace',
            externalAccountId,
          },
        }),
        caseFreeze.freezeUserForCase(userId, {
          actor: 'integration-test',
          reason: 'concurrent grant/freeze race',
          deferVendorPauses: true,
        }),
      ])

      expect(frozen.frozen).toBe(true)
      expect(['created', 'authority_blocked']).toContain(
        admission.disposition,
      )
      if (admission.disposition === 'created') {
        await expect(caseHolds.getCaseVendorHoldByTarget({
          vendor: 'tradesea',
          resourceKind: 'account',
          vendorResourceId: externalAccountId,
        })).resolves.toMatchObject({
          caseUserId: userId,
          desiredState: 'held',
          desiredGeneration: frozen.caseGeneration,
        })
      } else {
        const { rows } = await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM rithmic_batch_queue
            WHERE id = $1`,
          [batchId],
        )
        expect(Number(rows[0].count)).toBe(0)
      }
    })

    it('does not regress terminal transport ledgers when dispatch finishes after polling', async () => {
      const batchId = 'it-hold-post-rename-race'
      const filename = 'it-hold-post-rename-race.csv'
      const outgoingFileId = 'raf_it_post_rename_race'
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id,
           op_type,
           payload_json,
           status,
           submitted_filename,
           completed_at
         )
         VALUES (
           $1,
           'set_liq_only',
           JSONB_BUILD_OBJECT('filename', $2::text),
           'completed',
           $2,
           clock_timestamp()
         )
         ON CONFLICT (id) DO NOTHING`,
        [batchId, filename],
      )
      await sql.query(
        `INSERT INTO rithmic_outgoing_files (
           id,
           filename,
           sftp_path,
           row_count,
           ack_state
         )
         VALUES ($1, $2, $3, 1, 'processed')
         ON CONFLICT (id) DO NOTHING`,
        [outgoingFileId, filename, `coperations/${filename}`],
      )

      await db.markRithmicOutgoingAck(filename, 'submitted')
      await expect(
        db.markRithmicBatchSubmitted(batchId, filename),
      ).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT batch.status,
                outgoing.ack_state
           FROM rithmic_batch_queue AS batch
           JOIN rithmic_outgoing_files AS outgoing
             ON outgoing.id = $3
          WHERE batch.id = $1
            AND batch.submitted_filename = $2`,
        [batchId, filename, outgoingFileId],
      )
      expect(rows[0]).toEqual({
        status: 'completed',
        ack_state: 'processed',
      })
    })

    it('upgrades an older named pre-dispatch-only purpose constraint', async () => {
      await sql.query(
        `ALTER TABLE tradesea_account_control_observations
           DROP CONSTRAINT
             tradesea_control_observation_purpose_contract`,
      )
      await sql.query(
        `ALTER TABLE tradesea_account_control_observations
           ADD CONSTRAINT tradesea_control_observation_purpose_contract
           CHECK (purpose = 'case_hold_pre_dispatch')`,
      )
      await expect(db.initDatabase()).resolves.toMatchObject({
        success: true,
      })
      const { rows } = await sql.query(
        `SELECT pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid =
                'tradesea_account_control_observations'::regclass
            AND conname =
                'tradesea_control_observation_purpose_contract'`,
      )
      expect(rows[0].definition).toMatch(/case_hold_post_ack/)
    })

    it('blocks proofless old-binary dispatches and quarantines legacy rows during migration', async () => {
      const userId = 'it-hold-legacy-dispatch-user'
      const accountId = 'it-hold-legacy-dispatch-account'
      await seedUser(userId, 'it-hold-legacy-dispatch@example.test')
      await seedAccount(
        accountId,
        userId,
        'it-hold-target-legacy-dispatch',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'rolling deploy constraint test',
        markVendorPending: true,
      })
      const operation = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'legacy-dispatch-worker',
        claimToken: 'legacy-dispatch-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })
      const prooflessWrite = `
        UPDATE case_vendor_hold_operations
           SET status = 'batch_reserved',
               rithmic_batch_id = 'it-hold-legacy-dispatch-batch',
               rithmic_outgoing_file_id = 'raf_it_legacy_dispatch',
               filename = 'it-hold-legacy-dispatch.csv',
               expected_sftp_path =
                 'coperations/it-hold-legacy-dispatch.csv',
               batch_reserved_at = clock_timestamp()
         WHERE id = $1`
      await expect(
        sql.query(prooflessWrite, [operation!.id]),
      ).rejects.toThrow(/case_vendor_hold_operations_dispatch_proof/i)
      await expect(
        caseHolds.getCaseVendorHoldOperation(operation!.id),
      ).resolves.toMatchObject({ status: 'dispatch_claimed' })

      await sql.query(
        `ALTER TABLE case_vendor_hold_operations
           DROP CONSTRAINT case_vendor_hold_operations_dispatch_proof`,
      )
      await sql.query(prooflessWrite, [operation!.id])
      await sql.query(
        `UPDATE case_vendor_hold_operations
            SET status = 'submitted',
                worker_id = NULL,
                worker_claim_token = NULL,
                worker_lease_expires_at = NULL,
                submitted_at = clock_timestamp()
          WHERE id = $1`,
        [operation!.id],
      )
      await expect(db.initDatabase()).resolves.toMatchObject({
        success: true,
      })
      await expect(
        caseHolds.getCaseVendorHoldOperation(operation!.id),
      ).resolves.toMatchObject({
        status: 'needs_review',
        lastError: expect.stringMatching(/signed pre-dispatch proof/i),
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-legacy-dispatch',
      })).resolves.toMatchObject({
        automationState: 'needs_review',
      })
    })

    it('binds signed evidence to the exact SFTP mutation target', async () => {
      const userId = 'it-hold-mutation-target-user'
      const accountId = 'it-hold-mutation-target-account'
      await seedUser(userId, 'it-hold-mutation-target-user@example.test')
      await seedAccount(
        accountId,
        userId,
        'it-hold-target-mutation-target',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'mutation target binding test',
        markVendorPending: true,
      })
      const operation = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'mutation-target-worker',
        claimToken: 'mutation-target-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })
      const controlObservationId =
        await prepareSignedControlObservation({
          operationId: operation!.id,
          workerId: 'mutation-target-worker',
          claimToken: 'mutation-target-claim',
          expectedHoldVersion: operation!.expectedHoldVersion,
          ...freshVendorObservation('released'),
        })
      const reservation = {
        operationId: operation!.id,
        workerId: 'mutation-target-worker',
        claimToken: 'mutation-target-claim',
        expectedHoldVersion: operation!.expectedHoldVersion,
        batchId: 'it-hold-mutation-target-batch',
        filename: 'it-hold-mutation-target-batch.csv',
        expectedSftpPath: 'RithmicTest/coperations/it-hold-mutation-target-batch.csv',
        outgoingFileId: await ensureCaseTransportReservation({
          operationId: operation!.id,
          batchId: 'it-hold-mutation-target-batch',
          filename: 'it-hold-mutation-target-batch.csv',
          expectedSftpPath:
            'RithmicTest/coperations/it-hold-mutation-target-batch.csv',
        }),
        controlObservationId: controlObservationId!,
      }
      const originalHost = process.env.RITHMIC_SFTP_HOST
      process.env.RITHMIC_SFTP_HOST = 'crossed-plant.example.test'
      try {
        await expect(
          caseHolds.reserveCaseVendorHoldBatch(reservation),
        ).resolves.toBeNull()
      } finally {
        process.env.RITHMIC_SFTP_HOST = originalHost
      }
      await expect(
        caseHolds.reserveCaseVendorHoldBatch(reservation),
      ).resolves.toMatchObject({
        status: 'batch_reserved',
        controlMutationTargetAttestationSha256:
          expect.stringMatching(/^[0-9a-f]{64}$/),
      })
      await expect(markCaseTransportSubmitted({
        operationId: operation!.id,
        batchId: reservation.batchId,
      })).resolves.toMatchObject({ status: 'submitted' })
      await expect(acknowledgeCaseTransport({
        operationId: operation!.id,
        batchId: reservation.batchId,
      })).resolves.toMatchObject({
        operation: { status: 'transport_acknowledged' },
      })

      const originalUser = process.env.RITHMIC_SFTP_USER
      const postAckNonce = randomBytes(32).toString('base64url')
      process.env.RITHMIC_SFTP_USER = 'crossed-sftp-user'
      try {
        await expect(
          caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
            operationId: operation!.id,
            batchId: reservation.batchId,
            workerId: 'mutation-target-post-worker',
            claimToken: 'mutation-target-post-claim',
            leaseMs: 60_000,
            probeNonce: postAckNonce,
          }),
        ).resolves.toBeNull()
      } finally {
        process.env.RITHMIC_SFTP_USER = originalUser
      }
      const postAckBound =
        await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
          operationId: operation!.id,
          batchId: reservation.batchId,
          workerId: 'mutation-target-post-worker',
          claimToken: 'mutation-target-post-claim',
          leaseMs: 60_000,
          probeNonce: postAckNonce,
        })
      expect(postAckBound).toMatchObject({
        postAckProbeNonce: postAckNonce,
      })
      const postAckObservation = await ingestSignedControlObservation({
        operationId: operation!.id,
        purpose: 'case_hold_post_ack',
        observedState: 'held',
        probeNonce: postAckNonce,
        targetAttestationSha256:
          postAckBound!.controlTargetAttestationSha256!,
      })
      process.env.RITHMIC_SFTP_USER = 'crossed-sftp-user'
      try {
        await expect(
          caseHolds.settleCaseVendorHoldPostAckObservation({
            operationId: operation!.id,
            batchId: reservation.batchId,
            workerId: 'mutation-target-post-worker',
            claimToken: 'mutation-target-post-claim',
            controlObservationId: postAckObservation.id,
          }),
        ).resolves.toMatchObject({
          disposition: 'ignored_stale',
          operation: { status: 'transport_acknowledged' },
        })
      } finally {
        process.env.RITHMIC_SFTP_USER = originalUser
      }
      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation!.id,
          batchId: reservation.batchId,
          workerId: 'mutation-target-post-worker',
          claimToken: 'mutation-target-post-claim',
          controlObservationId: postAckObservation.id,
        }),
      ).resolves.toMatchObject({
        operation: { status: 'acknowledged' },
      })
    })

    it('keeps a clean ACK transport-only and rejects pre-dispatch evidence at settlement', async () => {
      const userId = 'it-hold-ack-boundary-user'
      const externalAccountId = 'it-hold-target-ack-boundary'
      const batchId = 'it-hold-ack-boundary-batch'
      const operation = await createSubmittedApplyHold({
        userId,
        accountId: 'it-hold-ack-boundary-account',
        externalAccountId,
        batchId,
        workerId: 'ack-boundary-dispatch-worker',
        claimToken: 'ack-boundary-dispatch-claim',
      })
      const beforeAck =
        await caseHolds.getCaseVendorHoldOperation(operation.id)
      const preDispatchObservationId =
        beforeAck!.preDispatchControlObservationId!

      await expect(acknowledgeCaseTransport({
        operationId: operation.id,
        batchId,
      })).resolves.toMatchObject({
        disposition: 'recorded',
        operation: {
          status: 'transport_acknowledged',
          observedState: null,
          ownershipState: null,
          postAckControlObservationId: null,
        },
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        observedState: 'unknown',
        ownershipState: 'unknown',
        automationState: 'waiting_external',
      })
      const { rows: ackMarkerRows } = await sql.query(
        `SELECT case_freeze_vendor_pending,
                case_freeze_vendor_pending_generation
           FROM users
          WHERE id = $1`,
        [userId],
      )
      expect(ackMarkerRows[0]).toMatchObject({
        case_freeze_vendor_pending: true,
      })
      expect(Number(
        ackMarkerRows[0].case_freeze_vendor_pending_generation,
      )).toBe(1)

      const postAckWorkerId = 'ack-boundary-post-worker'
      const postAckClaimToken = 'ack-boundary-post-claim'
      const postAckProbeNonce = randomBytes(32).toString('base64url')
      const bound =
        await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
          operationId: operation.id,
          batchId,
          workerId: postAckWorkerId,
          claimToken: postAckClaimToken,
          leaseMs: 60_000,
          probeNonce: postAckProbeNonce,
        })
      expect(bound).toMatchObject({
        status: 'transport_acknowledged',
        postAckProbeNonce,
        postAckControlObservationId: null,
      })

      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation.id,
          batchId,
          workerId: postAckWorkerId,
          claimToken: postAckClaimToken,
          controlObservationId: preDispatchObservationId,
        }),
      ).resolves.toMatchObject({
        disposition: 'ignored_stale',
        operation: {
          status: 'transport_acknowledged',
          observedState: null,
          postAckControlObservationId: null,
        },
      })

      const postAckObservation = await ingestSignedControlObservation({
        operationId: operation.id,
        purpose: 'case_hold_post_ack',
        observedState: 'held',
        probeNonce: postAckProbeNonce,
        targetAttestationSha256:
          bound!.controlTargetAttestationSha256!,
      })
      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation.id,
          batchId,
          workerId: postAckWorkerId,
          claimToken: postAckClaimToken,
          controlObservationId: postAckObservation.id,
        }),
      ).resolves.toMatchObject({
        disposition: 'recorded',
        operation: {
          status: 'acknowledged',
          observedState: 'held',
          ownershipState: 'case_asserted',
          postAckControlObservationId: postAckObservation.id,
        },
      })
    })

    it('quarantines a clean ACK that contradicts an earlier rejection and never retries it', async () => {
      const userId = 'it-hold-ack-after-reject-user'
      const externalAccountId = 'it-hold-target-ack-after-reject'
      const batchId = 'it-hold-ack-after-reject-batch'
      const operation = await createSubmittedApplyHold({
        userId,
        accountId: 'it-hold-ack-after-reject-account',
        externalAccountId,
        batchId,
        workerId: 'ack-after-reject-dispatch-worker',
        claimToken: 'ack-after-reject-dispatch-claim',
      })

      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: operation.id,
        batchId,
        outcome: 'rejected',
        error: 'initial whole-file rejection',
      })).resolves.toMatchObject({
        operation: { status: 'rejected' },
      })
      await expect(acknowledgeCaseTransport({
        operationId: operation.id,
        batchId,
      })).resolves.toMatchObject({
        disposition: 'conflicting_duplicate',
        operation: {
          status: 'needs_review',
          transportAcknowledgedAt: null,
          lastError: expect.stringMatching(/conflicted/i),
        },
      })
      await expect(caseHolds.retryCaseVendorHoldOperation({
        operationId: operation.id,
        evidence: { unsafeRetry: true },
      })).resolves.toBeNull()
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        automationState: 'needs_review',
        lastError: expect.stringMatching(/conflicted/i),
      })
    })

    it('rotates an expired post-ACK probe and fences its delayed signed evidence', async () => {
      const userId = 'it-hold-post-reclaim-user'
      const externalAccountId = 'it-hold-target-post-reclaim'
      const batchId = 'it-hold-post-reclaim-batch'
      const operation = await createSubmittedApplyHold({
        userId,
        accountId: 'it-hold-post-reclaim-account',
        externalAccountId,
        batchId,
        workerId: 'post-reclaim-dispatch-worker',
        claimToken: 'post-reclaim-dispatch-claim',
      })
      await acknowledgeCaseTransport({
        operationId: operation.id,
        batchId,
      })

      const oldProbeNonce = randomBytes(32).toString('base64url')
      const oldBound =
        await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
          operationId: operation.id,
          batchId,
          workerId: 'post-reclaim-old-worker',
          claimToken: 'post-reclaim-old-claim',
          leaseMs: 1_000,
          probeNonce: oldProbeNonce,
        })
      expect(oldBound?.postAckProbeNonce).toBe(oldProbeNonce)
      const oldObservation = await ingestSignedControlObservation({
        operationId: operation.id,
        purpose: 'case_hold_post_ack',
        observedState: 'held',
        probeNonce: oldProbeNonce,
        targetAttestationSha256:
          oldBound!.controlTargetAttestationSha256!,
      })
      await sql.query(
        `UPDATE case_vendor_hold_operations
            SET worker_lease_expires_at =
                  clock_timestamp() - INTERVAL '1 second'
          WHERE id = $1`,
        [operation.id],
      )

      const newProbeNonce = randomBytes(32).toString('base64url')
      const newBound =
        await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
          operationId: operation.id,
          batchId,
          workerId: 'post-reclaim-new-worker',
          claimToken: 'post-reclaim-new-claim',
          leaseMs: 60_000,
          probeNonce: newProbeNonce,
        })
      expect(newBound).toMatchObject({
        postAckProbeNonce: newProbeNonce,
        postAckControlObservationId: null,
      })
      expect(newBound!.postAckProbeNonce).not.toBe(oldProbeNonce)

      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation.id,
          batchId,
          workerId: 'post-reclaim-old-worker',
          claimToken: 'post-reclaim-old-claim',
          controlObservationId: oldObservation.id,
        }),
      ).resolves.toMatchObject({
        disposition: 'ignored_stale',
        operation: {
          status: 'transport_acknowledged',
          postAckControlObservationId: null,
        },
      })

      const newObservation = await ingestSignedControlObservation({
        operationId: operation.id,
        purpose: 'case_hold_post_ack',
        observedState: 'held',
        probeNonce: newProbeNonce,
        targetAttestationSha256:
          newBound!.controlTargetAttestationSha256!,
      })
      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation.id,
          batchId,
          workerId: 'post-reclaim-new-worker',
          claimToken: 'post-reclaim-new-claim',
          controlObservationId: newObservation.id,
        }),
      ).resolves.toMatchObject({
        disposition: 'recorded',
        operation: {
          status: 'acknowledged',
          postAckControlObservationId: newObservation.id,
        },
      })
    })

    it('records signed direction mismatch truth and quarantines the hold', async () => {
      const userId = 'it-hold-direction-mismatch-user'
      const externalAccountId = 'it-hold-target-direction-mismatch'
      const batchId = 'it-hold-direction-mismatch-batch'
      const operation = await createSubmittedApplyHold({
        userId,
        accountId: 'it-hold-direction-mismatch-account',
        externalAccountId,
        batchId,
        workerId: 'direction-mismatch-dispatch-worker',
        claimToken: 'direction-mismatch-dispatch-claim',
      })
      await acknowledgeCaseTransport({
        operationId: operation.id,
        batchId,
      })
      const probeNonce = randomBytes(32).toString('base64url')
      const bound =
        await caseHolds.claimAndBindCaseVendorHoldPostAckProbe({
          operationId: operation.id,
          batchId,
          workerId: 'direction-mismatch-post-worker',
          claimToken: 'direction-mismatch-post-claim',
          leaseMs: 60_000,
          probeNonce,
        })
      const mismatchObservation = await ingestSignedControlObservation({
        operationId: operation.id,
        purpose: 'case_hold_post_ack',
        observedState: 'released',
        probeNonce,
        targetAttestationSha256:
          bound!.controlTargetAttestationSha256!,
      })
      await expect(
        caseHolds.settleCaseVendorHoldPostAckObservation({
          operationId: operation.id,
          batchId,
          workerId: 'direction-mismatch-post-worker',
          claimToken: 'direction-mismatch-post-claim',
          controlObservationId: mismatchObservation.id,
        }),
      ).resolves.toMatchObject({
        disposition: 'recorded',
        operation: {
          status: 'needs_review',
          observedState: 'released',
          ownershipState: 'none',
          postAckControlObservationId: mismatchObservation.id,
          lastError: expect.stringMatching(/contradicts/i),
        },
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: externalAccountId,
      })).resolves.toMatchObject({
        observedState: 'released',
        ownershipState: 'none',
        automationState: 'needs_review',
        lastError: expect.stringMatching(/contradicts/i),
      })
      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: operation.id,
        batchId,
        outcome: 'acknowledged',
      })).resolves.toMatchObject({
        disposition: 'ignored_stale',
        operation: {
          status: 'needs_review',
          postAckControlObservationId: mismatchObservation.id,
          lastError: expect.stringMatching(/contradicts/i),
        },
      })
      const { rows: mismatchMarkerRows } = await sql.query(
        `SELECT case_freeze_vendor_pending
           FROM users
          WHERE id = $1`,
        [userId],
      )
      expect(mismatchMarkerRows[0].case_freeze_vendor_pending).toBe(true)
    })

    it('rotates a pre-dispatch probe after a crashed worker already ingested evidence', async () => {
      const userId = 'it-hold-pre-reclaim-user'
      const accountId = 'it-hold-pre-reclaim-account'
      const externalAccountId = 'it-hold-target-pre-reclaim'
      await seedUser(userId, 'it-hold-pre-reclaim-user@example.test')
      await seedAccount(accountId, userId, externalAccountId)
      await caseHolds.reserveCaseVendorAuthority({
        userId,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'pre-dispatch probe reclaim test',
        markVendorPending: true,
      })
      const oldClaim = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'pre-reclaim-old-worker',
        claimToken: 'pre-reclaim-old-claim',
        leaseMs: 1_000,
        caseUserId: userId,
      })
      const oldObservationId = await prepareSignedControlObservation({
        operationId: oldClaim!.id,
        workerId: 'pre-reclaim-old-worker',
        claimToken: 'pre-reclaim-old-claim',
        expectedHoldVersion: oldClaim!.expectedHoldVersion,
        ...freshVendorObservation('released'),
      })
      const oldBound =
        await caseHolds.getCaseVendorHoldOperation(oldClaim!.id)
      expect(oldBound?.controlProbeNonce).not.toBeNull()
      await sql.query(
        `UPDATE case_vendor_hold_operations
            SET worker_lease_expires_at =
                  clock_timestamp() - INTERVAL '1 second'
          WHERE id = $1`,
        [oldClaim!.id],
      )

      const reclaimed = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'pre-reclaim-new-worker',
        claimToken: 'pre-reclaim-new-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })
      expect(reclaimed).toMatchObject({
        id: oldClaim!.id,
        status: 'dispatch_claimed',
        controlProbeNonce: null,
        preDispatchControlObservationId: null,
      })
      await expect(caseHolds.bindCaseVendorHoldControlProbe({
        operationId: oldClaim!.id,
        workerId: 'pre-reclaim-new-worker',
        claimToken: 'pre-reclaim-new-claim',
        expectedHoldVersion: reclaimed!.expectedHoldVersion,
        probeNonce: oldBound!.controlProbeNonce!,
      })).resolves.toBeNull()

      const newProbeNonce = randomBytes(32).toString('base64url')
      const newBound = await caseHolds.bindCaseVendorHoldControlProbe({
        operationId: oldClaim!.id,
        workerId: 'pre-reclaim-new-worker',
        claimToken: 'pre-reclaim-new-claim',
        expectedHoldVersion: reclaimed!.expectedHoldVersion,
        probeNonce: newProbeNonce,
      })
      expect(newBound?.controlProbeNonce).toBe(newProbeNonce)
      expect(newBound?.controlProbeNonce).not.toBe(
        oldBound!.controlProbeNonce,
      )
      const newObservation = await ingestSignedControlObservation({
        operationId: oldClaim!.id,
        purpose: 'case_hold_pre_dispatch',
        observedState: 'released',
        probeNonce: newProbeNonce,
        targetAttestationSha256:
          newBound!.controlTargetAttestationSha256!,
      })

      const reservation = {
        operationId: oldClaim!.id,
        workerId: 'pre-reclaim-new-worker',
        claimToken: 'pre-reclaim-new-claim',
        expectedHoldVersion: reclaimed!.expectedHoldVersion,
        batchId: 'it-hold-pre-reclaim-batch',
        filename: 'it-hold-pre-reclaim-batch.csv',
        expectedSftpPath: 'coperations/it-hold-pre-reclaim-batch.csv',
        outgoingFileId: await ensureCaseTransportReservation({
          operationId: oldClaim!.id,
          batchId: 'it-hold-pre-reclaim-batch',
          filename: 'it-hold-pre-reclaim-batch.csv',
          expectedSftpPath:
            'coperations/it-hold-pre-reclaim-batch.csv',
        }),
      }
      await expect(caseHolds.reserveCaseVendorHoldBatch({
        ...reservation,
        controlObservationId: oldObservationId!,
      })).resolves.toBeNull()
      await expect(caseHolds.reserveCaseVendorHoldBatch({
        ...reservation,
        controlObservationId: newObservation.id,
      })).resolves.toMatchObject({
        status: 'batch_reserved',
        controlProbeNonce: newProbeNonce,
        preDispatchControlObservationId: newObservation.id,
      })
    })

    it('rejects a direct DB row that lacks the Fly Ed25519 signature', async () => {
      const forgeryUser = 'it-hold-forgery-user'
      const forgeryAccount = 'it-hold-forgery-account'
      const externalAccountId = 'it-hold-target-forgery'
      await seedUser(forgeryUser, 'it-hold-forgery-user@example.test')
      await seedAccount(
        forgeryAccount,
        forgeryUser,
        externalAccountId,
      )
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: forgeryUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'signature boundary test',
        markVendorPending: true,
      })).resolves.toMatchObject({ operationCount: 1 })
      const operation = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'forgery-worker',
        claimToken: 'forgery-claim',
        leaseMs: 60_000,
        caseUserId: forgeryUser,
      })
      const probeNonce = randomBytes(32).toString('base64url')
      const forgeryBound =
        await caseHolds.bindCaseVendorHoldControlProbe({
        operationId: operation!.id,
        workerId: 'forgery-worker',
        claimToken: 'forgery-claim',
        expectedHoldVersion: operation!.expectedHoldVersion,
        probeNonce,
      })
      expect(forgeryBound).toMatchObject({ controlProbeNonce: probeNonce })
      const targetAttestationSha256 =
        forgeryBound!.controlTargetAttestationSha256!
      const { rows } = await sql.query(
        `INSERT INTO tradesea_account_control_observations (
           schema_version,
           source_kind,
           purpose,
           producer_key_id,
           environment_id,
           source_endpoint_id,
           ib_id,
           external_account_id,
           bound_operation_id,
           probe_nonce,
           target_attestation_sha256,
           source_session_id,
           source_event_id,
           source_cursor,
           source_observed_at,
           producer_instance_id,
           producer_build_sha,
           source_payload_sha256,
           fcm_liquidating_only,
           effective_liquidating_only,
           account_status,
           envelope_sha256,
           signature_base64
         )
         VALUES (
           1,
           'rithmic_protocol_current_state_v1',
           'case_hold_pre_dispatch',
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
           clock_timestamp(),
           'forged-db-writer',
           $12,$13,FALSE,FALSE,'Active',$14,$15
         )
         RETURNING id`,
        [
          CONTROL_EVIDENCE_KEY_ID,
          CONTROL_ENVIRONMENT_ID,
          CONTROL_SOURCE_ENDPOINT_ID,
          CONTROL_IB_ID,
          externalAccountId,
          operation!.id,
          probeNonce,
          targetAttestationSha256,
          controlEvidenceSessionId,
          `forged-event-${randomBytes(6).toString('hex')}`,
          `forged-cursor-${randomBytes(6).toString('hex')}`,
          'd'.repeat(40),
          'c'.repeat(64),
          'e'.repeat(64),
          Buffer.alloc(64).toString('base64'),
        ],
      )
      await expect(caseHolds.reserveCaseVendorHoldBatch({
        operationId: operation!.id,
        workerId: 'forgery-worker',
        claimToken: 'forgery-claim',
        expectedHoldVersion: operation!.expectedHoldVersion,
        batchId: 'it-hold-forgery-batch',
        outgoingFileId: await ensureCaseTransportReservation({
          operationId: operation!.id,
          batchId: 'it-hold-forgery-batch',
          filename: 'it-hold-forgery-batch.csv',
          expectedSftpPath: 'coperations/it-hold-forgery-batch.csv',
        }),
        filename: 'it-hold-forgery-batch.csv',
        expectedSftpPath: 'coperations/it-hold-forgery-batch.csv',
        controlObservationId: rows[0].id,
      })).rejects.toThrow(/invalid TradeSea control evidence signature/i)
      await expect(
        caseHolds.getCaseVendorHoldOperation(operation!.id),
      ).resolves.toMatchObject({
        status: 'dispatch_claimed',
        rithmicBatchId: null,
      })
    })

    it('generation-fences the production deferred-freeze marker', async () => {
      const freezes = await Promise.all(
        Array.from({ length: 8 }, () =>
          db.setUserCaseFreeze(MARKER_USER, {
            reason: 'deferred marker race',
            markVendorPending: true,
          }),
        ),
      )
      expect(freezes.filter(result => result.didFreeze)).toHaveLength(1)
      expect(new Set(freezes.map(result => result.caseVendorGeneration)))
        .toEqual(new Set([1]))

      const pending = await db.listUsersWithPendingVendorPause(200)
      expect(pending.find(user => user.id === MARKER_USER)).toMatchObject({
        caseVendorGeneration: 1,
        caseFreezeReason: 'deferred marker race',
      })
      await expect(
        db.clearCaseFreezeVendorPending(MARKER_USER, 2),
      ).resolves.toBe(false)
      await expect(
        db.clearCaseFreezeVendorPending(MARKER_USER, 1),
      ).resolves.toBe(true)

      await sql.query(
        `UPDATE users
            SET case_frozen_at = NULL,
                case_freeze_reason = NULL,
                case_vendor_generation =
                  COALESCE(case_vendor_generation, 0) + 1,
                case_unfreeze_token = NULL,
                case_freeze_vendor_pending = FALSE,
                case_freeze_vendor_pending_generation = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [MARKER_USER],
      )
      const { rows: releasedRows } = await sql.query(
        `SELECT case_frozen_at,
                case_vendor_generation,
                case_freeze_vendor_pending,
                case_freeze_vendor_pending_generation
           FROM users
          WHERE id = $1`,
        [MARKER_USER],
      )
      expect(releasedRows[0]).toMatchObject({
        case_frozen_at: null,
        case_freeze_vendor_pending: false,
        case_freeze_vendor_pending_generation: null,
      })
      expect(Number(releasedRows[0].case_vendor_generation)).toBe(2)

      const relock = await db.setUserCaseFreeze(MARKER_USER, {
        reason: 'fresh evidence',
        markVendorPending: true,
      })
      expect(relock).toMatchObject({
        didFreeze: true,
        caseVendorGeneration: 3,
      })
      await expect(
        db.clearCaseFreezeVendorPending(MARKER_USER, 1),
      ).resolves.toBe(false)
      const { rows: relockedRows } = await sql.query(
        `SELECT case_frozen_at,
                case_vendor_generation,
                case_freeze_vendor_pending,
                case_freeze_vendor_pending_generation
           FROM users
          WHERE id = $1`,
        [MARKER_USER],
      )
      expect(relockedRows[0].case_frozen_at).not.toBeNull()
      expect(Number(relockedRows[0].case_vendor_generation)).toBe(3)
      expect(relockedRows[0].case_freeze_vendor_pending).toBe(true)
      expect(Number(relockedRows[0].case_freeze_vendor_pending_generation)).toBe(3)
    })

    it('rolls the user transition back when any account reservation fails', async () => {
      await sql.query(`
        CREATE OR REPLACE FUNCTION it_hold_force_rollback()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.vendor_resource_id = 'it-hold-target-rollback-2' THEN
            RAISE EXCEPTION 'intentional case hold rollback';
          END IF;
          RETURN NEW;
        END
        $$`)
      await sql.query(`
        CREATE TRIGGER it_hold_force_rollback
        BEFORE INSERT OR UPDATE ON case_vendor_holds
        FOR EACH ROW EXECUTE FUNCTION it_hold_force_rollback()`)

      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: ROLLBACK_USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'atomic rollback test',
        markVendorPending: true,
      })).rejects.toThrow(/intentional case hold rollback/i)

      const { rows: userRows } = await sql.query(
        `SELECT case_frozen_at, case_vendor_generation
           FROM users WHERE id = $1`,
        [ROLLBACK_USER],
      )
      expect(userRows[0].case_frozen_at).toBeNull()
      expect(Number(userRows[0].case_vendor_generation)).toBe(0)
      const { rows: holdRows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM case_vendor_holds WHERE case_user_id = $1`,
        [ROLLBACK_USER],
      )
      expect(Number(holdRows[0].count)).toBe(0)

      await sql.query(`DROP TRIGGER it_hold_force_rollback ON case_vendor_holds`)
      await sql.query(`DROP FUNCTION it_hold_force_rollback()`)
    })

    it('serializes concurrent freezes into one generation and one logical operation', async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          caseHolds.reserveCaseVendorAuthority({
            userId: CONCURRENT_USER,
            desiredState: 'held',
            expectedGeneration: 0,
            reason: 'concurrent freeze',
            markVendorPending: true,
          }),
        ),
      )
      expect(results.filter(r => r.disposition === 'transitioned')).toHaveLength(1)
      expect(results.filter(r => r.disposition === 'conflict')).toHaveLength(7)

      const { rows } = await sql.query(
        `SELECT
           u.case_vendor_generation,
           COUNT(DISTINCT h.id)::int AS holds,
           COUNT(o.id)::int AS operations
         FROM users AS u
         LEFT JOIN case_vendor_holds AS h ON h.case_user_id = u.id
         LEFT JOIN case_vendor_hold_operations AS o ON o.hold_id = h.id
        WHERE u.id = $1
        GROUP BY u.case_vendor_generation`,
        [CONCURRENT_USER],
      )
      expect(Number(rows[0].case_vendor_generation)).toBe(1)
      expect(Number(rows[0].holds)).toBe(1)
      expect(Number(rows[0].operations)).toBe(1)
    })

    it('is idempotent for the same desired tuple and records one operation per account', async () => {
      const first = await caseHolds.reserveCaseVendorAuthority({
        userId: USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'case open',
        markVendorPending: true,
      })
      expect(first).toMatchObject({
        disposition: 'transitioned',
        generation: 1,
        operationCount: 2,
        reviewCount: 0,
      })

      const repeated = await caseHolds.reserveCaseVendorAuthority({
        userId: USER,
        desiredState: 'held',
        expectedGeneration: 1,
        reason: 'case open',
        markVendorPending: true,
      })
      expect(repeated).toMatchObject({
        disposition: 'idempotent',
        generation: 1,
        operationCount: 0,
      })

      const { rows } = await sql.query(
        `SELECT
           COUNT(DISTINCT h.id)::int AS holds,
           COUNT(o.id)::int AS operations,
           MIN(h.version)::int AS min_version,
           MAX(h.version)::int AS max_version
         FROM case_vendor_holds AS h
         LEFT JOIN case_vendor_hold_operations AS o ON o.hold_id = h.id
        WHERE h.case_user_id = $1`,
        [USER],
      )
      expect(rows[0]).toEqual({
        holds: 2,
        operations: 2,
        min_version: 1,
        max_version: 1,
      })
    })

    it('blocks release transport bind on an unclassified late-void candidate', async () => {
      const userId = 'it-hold-b3a-bind-user'
      const accountId = 'it-hold-b3a-bind-account'
      const applyBatchId = 'it-hold-b3a-bind-apply'
      const apply = await createSubmittedApplyHold({
        userId,
        accountId,
        externalAccountId: 'it-hold-b3a-bind-target',
        batchId: applyBatchId,
        workerId: 'b3a-bind-apply-worker',
        claimToken: 'b3a-bind-apply-claim',
      })
      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: apply.id,
        batchId: applyBatchId,
        observedState: 'held',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'recorded' },
      })

      const releaseToken = 'it-hold-b3a-bind-release-token'
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 2,
        operationCount: 1,
      })
      const release = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'b3a-bind-release-worker',
        claimToken: 'b3a-bind-release-claim',
        leaseMs: 60_000,
        caseUserId: userId,
      })
      expect(release).toMatchObject({
        direction: 'release_hold',
        operationGeneration: 2,
        operationUnfreezeToken: releaseToken,
      })

      const money = await seedUnclassifiedLateVoidMoney({
        userId,
        accountId,
        suffix: 'release-bind',
      })
      const crashBoundary = await sql.query(
        `SELECT COUNT(*)::int AS candidates,
                (
                  SELECT COUNT(*)::int
                    FROM tradesea_reset_processor_candidate_outcomes
                   WHERE candidate_id = $1
                ) AS outcomes
           FROM tradesea_reset_processor_candidates
          WHERE id = $1`,
        [money.candidateId],
      )
      expect(crashBoundary.rows[0]).toEqual({
        candidates: 1,
        outcomes: 0,
      })

      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: release!.id,
        workerId: 'b3a-bind-release-worker',
        claimToken: 'b3a-bind-release-claim',
        expectedHoldVersion: release!.expectedHoldVersion,
        batchId: 'it-hold-b3a-bind-release',
        filename: 'it-hold-b3a-bind-release.csv',
        expectedSftpPath:
          'coperations/it-hold-b3a-bind-release.csv',
        ...freshVendorObservation('held'),
      })).resolves.toBeNull()
      await expect(
        caseHolds.getCaseVendorHoldOperation(release!.id),
      ).resolves.toMatchObject({
        status: 'dispatch_claimed',
        rithmicBatchId: null,
      })
    }, 30_000)

    it('blocks final unfreeze on an unclassified late-void candidate', async () => {
      const userId = 'it-hold-b3a-finalize-user'
      const accountId = 'it-hold-b3a-finalize-account'
      const token = 'it-hold-b3a-finalize-token'
      await seedUser(userId, `${userId}@example.test`)
      await seedAccount(
        accountId,
        userId,
        'it-hold-b3a-finalize-target',
        'cancelled',
      )
      const armFinalizer = () => sql.query(
        `UPDATE users
            SET case_frozen_at = clock_timestamp(),
                case_freeze_reason = 'B3A crash-fence integration',
                case_vendor_generation = 1,
                case_unfreeze_token = $2,
                case_freeze_vendor_pending = FALSE,
                case_freeze_vendor_pending_generation = NULL
          WHERE id = $1`,
        [userId, token],
      )

      await armFinalizer()
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId,
        generation: 1,
        unfreezeToken: token,
      })).resolves.toBe(true)
      await armFinalizer()

      const money = await seedUnclassifiedLateVoidMoney({
        userId,
        accountId,
        suffix: 'final-unfreeze',
      })
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId,
        generation: 1,
        unfreezeToken: token,
      })).resolves.toBe(false)

      const blocked = await sql.query(
        `SELECT owner.case_frozen_at,
                COUNT(outcome.id)::int AS outcomes
           FROM users AS owner
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.id = $2
           LEFT JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
          WHERE owner.id = $1
          GROUP BY owner.case_frozen_at`,
        [userId, money.candidateId],
      )
      expect(blocked.rows[0].case_frozen_at).not.toBeNull()
      expect(blocked.rows[0].outcomes).toBe(0)
    }, 30_000)

    it('clears a case freeze only after the exact release generation settles', async () => {
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: FINALIZE_USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'release finalizer test',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 1,
        operationCount: 1,
      })

      const apply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'finalize-apply-worker',
        claimToken: 'finalize-apply-claim',
        leaseMs: 60_000,
        caseUserId: FINALIZE_USER,
      })
      expect(apply).toMatchObject({
        direction: 'apply_hold',
        operationGeneration: 1,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: apply!.id,
        workerId: 'finalize-apply-worker',
        claimToken: 'finalize-apply-claim',
        expectedHoldVersion: apply!.expectedHoldVersion,
        batchId: 'it-hold-finalize-apply',
        filename: 'it-hold-finalize-apply.csv',
        expectedSftpPath: 'coperations/it-hold-finalize-apply.csv',
        ...freshVendorObservation('released'),
      })
      const reservedApply =
        await caseHolds.getCaseVendorHoldOperation(apply!.id)
      const controlObservationId =
        reservedApply!.preDispatchControlObservationId!
      const persistedControl =
        await controlEvidence.getVerifiedTradeseaControlObservationById(
          controlObservationId,
        )
      expect(persistedControl).toMatchObject({
        boundOperationId: apply!.id,
        fcmLiquidatingOnly: false,
        environmentId: CONTROL_ENVIRONMENT_ID,
        ibId: CONTROL_IB_ID,
      })
      const {
        id: _controlId,
        receivedAt: _receivedAt,
        envelopeSha256: _envelopeSha256,
        signatureBase64,
        createdAt: _controlCreatedAt,
        ...persistedEnvelope
      } = persistedControl!
      const duplicateIngests = await Promise.all(
        Array.from({ length: 6 }, () =>
          controlEvidence.ingestTradeseaControlEvidence(
            persistedEnvelope,
            signatureBase64,
          ),
        ),
      )
      expect(new Set(duplicateIngests.map(row => row.id))).toEqual(
        new Set([controlObservationId]),
      )
      await expect(sql.query(
        `UPDATE tradesea_account_control_observations
            SET account_status = 'Inactive'
          WHERE id = $1`,
        [controlObservationId],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `DELETE FROM tradesea_account_control_observations WHERE id = $1`,
        [controlObservationId],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `TRUNCATE TABLE tradesea_account_control_observations`,
      )).rejects.toThrow(/append-only/i)
      await markCaseTransportSubmitted({
        operationId: apply!.id,
        batchId: 'it-hold-finalize-apply',
      })
      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: apply!.id,
        batchId: 'it-hold-finalize-apply',
        observedState: 'held',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'recorded' },
      })

      const releaseToken = 'it-hold-finalize-release-token'
      const admissionMoney = await seedUnresolvedResetMoney(
        FINALIZE_USER,
        accountIds[6],
        'release-admission',
      )
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: FINALIZE_USER,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'conflict',
        generation: 1,
        unfreezeToken: null,
      })
      await clearUnresolvedResetMoney(admissionMoney)
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: FINALIZE_USER,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 2,
        operationCount: 1,
      })

      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 1,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)

      const release = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'finalize-release-worker',
        claimToken: 'finalize-release-claim',
        leaseMs: 60_000,
        caseUserId: FINALIZE_USER,
      })
      expect(release).toMatchObject({
        direction: 'release_hold',
        operationGeneration: 2,
        operationUnfreezeToken: releaseToken,
      })
      const releaseMoney = await seedUnresolvedResetMoney(
        FINALIZE_USER,
        accountIds[6],
        'release-bind',
      )
      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: release!.id,
        workerId: 'finalize-release-worker',
        claimToken: 'finalize-release-claim',
        expectedHoldVersion: release!.expectedHoldVersion,
        batchId: 'it-hold-finalize-release-money-blocked',
        filename: 'it-hold-finalize-release-money-blocked.csv',
        expectedSftpPath:
          'coperations/it-hold-finalize-release-money-blocked.csv',
        ...freshVendorObservation('held'),
      })).resolves.toBeNull()
      await clearUnresolvedResetMoney(releaseMoney)
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: release!.id,
        workerId: 'finalize-release-worker',
        claimToken: 'finalize-release-claim',
        expectedHoldVersion: release!.expectedHoldVersion,
        batchId: 'it-hold-finalize-release',
        filename: 'it-hold-finalize-release.csv',
        expectedSftpPath: 'coperations/it-hold-finalize-release.csv',
        ...freshVendorObservation('held'),
      })
      await markCaseTransportSubmitted({
        operationId: release!.id,
        batchId: 'it-hold-finalize-release',
      })
      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: release!.id,
        batchId: 'it-hold-finalize-release',
        observedState: 'released',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'recorded' },
      })

      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: `${releaseToken}-wrong`,
      })).resolves.toBe(false)

      await sql.query(
        `UPDATE users SET purchase_blocked = TRUE WHERE id = $1`,
        [FINALIZE_USER],
      )
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)
      await sql.query(
        `UPDATE users SET purchase_blocked = FALSE WHERE id = $1`,
        [FINALIZE_USER],
      )

      await seedAccount(
        'it-hold-finalize-late-account',
        FINALIZE_USER,
        'it-hold-target-finalize-late',
      )
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)
      await sql.query(
        `DELETE FROM accounts WHERE id = 'it-hold-finalize-late-account'`,
      )

      await sql.query(
        `UPDATE accounts SET status = 'cancelled' WHERE id = $1`,
        [accountIds[6]],
      )

      caseFinalizationPermitOpen = false
      try {
        await expect(caseHolds.finalizeCaseVendorRelease({
          userId: FINALIZE_USER,
          generation: 2,
          unfreezeToken: releaseToken,
        })).resolves.toBe(false)
        const { rows: gatedRows } = await sql.query(
          `SELECT case_frozen_at
             FROM users
            WHERE id = $1`,
          [FINALIZE_USER],
        )
        expect(gatedRows[0].case_frozen_at).not.toBeNull()
      } finally {
        caseFinalizationPermitOpen = true
      }
      const finalizerMoney = await seedUnresolvedResetMoney(
        FINALIZE_USER,
        accountIds[6],
        'final-unfreeze',
      )
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)
      await clearUnresolvedResetMoney(finalizerMoney)
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT case_frozen_at,
                case_freeze_reason,
                case_vendor_generation,
                case_unfreeze_token,
                case_freeze_vendor_pending
           FROM users
          WHERE id = $1`,
        [FINALIZE_USER],
      )
      expect(rows[0]).toMatchObject({
        case_frozen_at: null,
        case_freeze_reason: null,
        case_unfreeze_token: null,
        case_freeze_vendor_pending: false,
      })
      expect(Number(rows[0].case_vendor_generation)).toBe(2)
    })

    it('fences synchronous provider actions into the exact release finalizer', async () => {
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: ACTION_FINALIZE_USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'synchronous action finalizer test',
        markVendorPending: false,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 1,
        holdCount: 0,
      })

      const applyClaimToken = 'it-action-finalize-apply-claim'
      const action = await db.reserveCaseFreezePauseAction({
        userId: ACTION_FINALIZE_USER,
        caseGeneration: 1,
        accountId: 'it-action-finalize-local',
        vendorAccountId: 'it-action-finalize-vendor',
        vendor: 'volumetrica',
        action: 'vol_paused',
        priorState: 'enabled(1)',
        applyClaimToken,
        leaseMs: 60_000,
      })
      expect(action).toMatchObject({
        disposition: 'reserved',
      })
      await expect(db.finishCaseFreezePauseAction({
        rowId: action.rowId!,
        applyClaimToken,
        outcome: 'applied',
      })).resolves.toBe(true)
      await expect(db.reserveCaseFreezePauseAction({
        userId: ACTION_FINALIZE_USER,
        caseGeneration: 1,
        accountId: 'it-action-finalize-local',
        vendorAccountId: 'it-action-finalize-vendor',
        vendor: 'volumetrica',
        action: 'vol_paused',
        priorState: 'enabled(1)',
        applyClaimToken: 'it-action-finalize-duplicate',
        leaseMs: 60_000,
      })).resolves.toMatchObject({
        disposition: 'applied',
        rowId: action.rowId,
      })

      const releaseToken = 'it-action-finalize-release'
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: ACTION_FINALIZE_USER,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 2,
      })
      const releaseClaimToken = 'it-action-finalize-release-claim'
      await expect(db.claimCaseFreezeActionsForRelease({
        userId: ACTION_FINALIZE_USER,
        releaseGeneration: 2,
        unfreezeToken: releaseToken,
        rowIds: [action.rowId!],
        claimToken: releaseClaimToken,
        leaseMs: 60_000,
      })).resolves.toHaveLength(1)
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: ACTION_FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)
      await expect(db.completeCaseFreezeActionsForRelease({
        userId: ACTION_FINALIZE_USER,
        releaseGeneration: 2,
        unfreezeToken: releaseToken,
        rowIds: [action.rowId!],
        claimToken: releaseClaimToken,
        result: 'ok',
      })).resolves.toBe(true)
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: ACTION_FINALIZE_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(true)
    })

    it('cannot let a stale synchronous release erase a newer relock', async () => {
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: ACTION_USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'stale synchronous release test',
        markVendorPending: false,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 1,
      })
      const applyClaimToken = 'it-action-stale-apply-claim'
      const action = await db.reserveCaseFreezePauseAction({
        userId: ACTION_USER,
        caseGeneration: 1,
        accountId: 'it-action-stale-local',
        vendorAccountId: 'it-action-stale-vendor',
        vendor: 'wealthcharts',
        action: 'wc_disabled',
        priorState: 'enabled',
        applyClaimToken,
        leaseMs: 60_000,
      })
      await db.finishCaseFreezePauseAction({
        rowId: action.rowId!,
        applyClaimToken,
        outcome: 'applied',
      })

      const releaseToken = 'it-action-stale-release'
      await caseHolds.reserveCaseVendorAuthority({
        userId: ACTION_USER,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
      })
      const releaseClaimToken = 'it-action-stale-release-claim'
      await expect(db.claimCaseFreezeActionsForRelease({
        userId: ACTION_USER,
        releaseGeneration: 2,
        unfreezeToken: releaseToken,
        rowIds: [action.rowId!],
        claimToken: releaseClaimToken,
        leaseMs: 60_000,
      })).resolves.toHaveLength(1)

      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: ACTION_USER,
        desiredState: 'held',
        expectedGeneration: 2,
        reason: 'newer relock wins',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 3,
        unfreezeToken: null,
      })
      await expect(db.completeCaseFreezeActionsForRelease({
        userId: ACTION_USER,
        releaseGeneration: 2,
        unfreezeToken: releaseToken,
        rowIds: [action.rowId!],
        claimToken: releaseClaimToken,
        result: 'ok',
      })).resolves.toBe(false)
      await expect(db.recordStaleCaseFreezeReleaseCompletion({
        userId: ACTION_USER,
        releaseGeneration: 2,
        unfreezeToken: releaseToken,
        rowIds: [action.rowId!],
        claimToken: releaseClaimToken,
      })).resolves.toEqual({
        closed: 1,
        reassertedGeneration: 3,
      })
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: ACTION_USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)

      const { rows } = await sql.query(
        `SELECT owner.case_frozen_at,
                owner.case_vendor_generation,
                owner.case_unfreeze_token,
                owner.case_freeze_vendor_pending,
                owner.case_freeze_vendor_pending_generation,
                action.revert_result
           FROM users AS owner
           JOIN case_freeze_actions AS action
             ON action.user_id = owner.id
          WHERE owner.id = $1
            AND action.id = $2`,
        [ACTION_USER, action.rowId],
      )
      expect(rows[0].case_frozen_at).not.toBeNull()
      expect(Number(rows[0].case_vendor_generation)).toBe(3)
      expect(rows[0].case_unfreeze_token).toBeNull()
      expect(rows[0].case_freeze_vendor_pending).toBe(true)
      expect(Number(rows[0].case_freeze_vendor_pending_generation)).toBe(3)
      expect(rows[0].revert_result).toBe('stale_enabled')
    })

    it('retries only a proven non-dispatch and serializes claim and batch reservation', async () => {
      const retryUser = 'it-hold-retry-user'
      await seedUser(retryUser, 'it-hold-retry-user@example.test')
      await seedAccount(
        'it-hold-retry-account',
        retryUser,
        'it-hold-target-retry',
      )
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: retryUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'safe retry test',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        operationCount: 1,
      })

      const first = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'retry-worker-1',
        claimToken: 'retry-claim-1',
        leaseMs: 60_000,
        caseUserId: retryUser,
      })
      expect(first).not.toBeNull()
      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: first!.id,
        workerId: 'retry-worker-1',
        claimToken: 'retry-claim-1',
        expectedHoldVersion: first!.expectedHoldVersion,
        batchId: 'it-hold-retry-batch-1',
        filename: 'it-hold-retry-batch-1.csv',
        expectedSftpPath: 'coperations/it-hold-retry-batch-1.csv',
        ...freshVendorObservation('released'),
      })).resolves.toMatchObject({ status: 'batch_reserved' })
      await expect(caseHolds.recordCaseVendorHoldTransportOutcome({
        operationId: first!.id,
        batchId: 'it-hold-retry-batch-1',
        outcome: 'not_dispatched',
        error: 'untyped caller claim',
      })).rejects.toThrow(/pre-rename transport proof/i)
      const exactTransportProof =
        await proveCaseTransportNotDispatched({
          operationId: first!.id,
          batchId: 'it-hold-retry-batch-1',
          phase: 'connect',
        })
      await expect(caseHolds.recordCaseVendorHoldTransportOutcome({
        operationId: first!.id,
        batchId: 'it-hold-retry-batch-1',
        outcome: 'not_dispatched',
        error: 'mismatched exact-file proof',
        transportProof: {
          ...exactTransportProof,
          expectedSftpPath: 'coperations/another-file.csv',
        },
      })).resolves.toBeNull()
      await expect(caseHolds.recordCaseVendorHoldTransportOutcome({
        operationId: first!.id,
        batchId: 'it-hold-retry-batch-1',
        outcome: 'not_dispatched',
        error: 'SFTP connect refused before upload',
        transportProof: exactTransportProof,
        evidence: { transportBoundary: 'before-upload' },
      })).resolves.toMatchObject({ status: 'not_dispatched' })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'must-not-implicitly-retry',
        claimToken: 'must-not-implicitly-retry',
        leaseMs: 60_000,
        caseUserId: retryUser,
      })).resolves.toBeNull()

      const successor = await caseHolds.retryCaseVendorHoldOperation({
        operationId: first!.id,
        evidence: { reviewedBy: 'integration-test' },
      })
      expect(successor).toMatchObject({
        attemptNumber: 2,
        status: 'reserved',
      })

      const claims = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          caseHolds.claimNextCaseVendorHoldOperation({
            workerId: `retry-worker-${index + 2}`,
            claimToken: `retry-claim-${index + 2}`,
            leaseMs: 60_000,
            caseUserId: retryUser,
          }),
        ),
      )
      const wonClaims = claims.filter(Boolean)
      expect(wonClaims).toHaveLength(1)
      expect(wonClaims[0]?.id).toBe(successor!.id)

      const batchReservations = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          reserveCaseVendorHoldBatchWithObservation({
            operationId: successor!.id,
            workerId: wonClaims[0]!.workerId!,
            claimToken: wonClaims[0]!.workerClaimToken!,
            expectedHoldVersion: wonClaims[0]!.expectedHoldVersion,
            batchId: `it-hold-retry-batch-${index + 2}`,
            filename: `it-hold-retry-batch-${index + 2}.csv`,
            expectedSftpPath: `coperations/it-hold-retry-batch-${index + 2}.csv`,
            ...freshVendorObservation('released'),
          }),
        ),
      )
      const wonBatches = batchReservations.filter(Boolean)
      expect(wonBatches).toHaveLength(1)
      const submittedBatch = wonBatches[0]!
      await expect(markCaseTransportSubmitted({
        operationId: successor!.id,
        batchId: submittedBatch.rithmicBatchId!,
      })).resolves.toMatchObject({ status: 'submitted' })

      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: successor!.id,
        batchId: 'wrong-batch-id',
        outcome: 'acknowledged',
      })).resolves.toBeNull()
      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: successor!.id,
        batchId: submittedBatch.rithmicBatchId!,
        observedState: 'held',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'recorded' },
      })
      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: successor!.id,
        batchId: submittedBatch.rithmicBatchId!,
        outcome: 'acknowledged',
      })).resolves.toMatchObject({ disposition: 'duplicate' })
      await expect(caseHolds.retryCaseVendorHoldOperation({
        operationId: first!.id,
        evidence: { unsafeLateReplay: true },
      })).resolves.toBeNull()

      const { rows: markerRows } = await sql.query(
        `SELECT case_freeze_vendor_pending,
                case_freeze_vendor_pending_generation
           FROM users
          WHERE id = $1`,
        [retryUser],
      )

      expect(markerRows[0]).toEqual({
        case_freeze_vendor_pending: true,
        case_freeze_vendor_pending_generation: '1',
      })
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: retryUser,
        desiredState: 'held',
        expectedGeneration: 1,
        reason: 'late duplicate',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'idempotent',
        operationCount: 0,
      })
      const { rows: idempotentMarkerRows } = await sql.query(
        `SELECT case_freeze_vendor_pending,
                case_freeze_vendor_pending_generation
           FROM users
          WHERE id = $1`,
        [retryUser],
      )
      expect(idempotentMarkerRows[0]).toEqual({
        case_freeze_vendor_pending: true,
        case_freeze_vendor_pending_generation: '1',
      })

      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: successor!.id,
        batchId: submittedBatch.rithmicBatchId!,
        outcome: 'acknowledged',
      })).resolves.toMatchObject({
        disposition: 'duplicate',
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-retry',
      })).resolves.toMatchObject({
        observedState: 'held',
        ownershipState: 'case_asserted',
        automationState: 'settled',
        lastError: null,
      })
    }, 30_000)

    it('reconciles an unknown transport outcome but never auto-replays it', async () => {
      const unknownUser = 'it-hold-unknown-user'
      await seedUser(unknownUser, 'it-hold-unknown-user@example.test')
      await seedAccount(
        'it-hold-unknown-account',
        unknownUser,
        'it-hold-target-unknown',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId: unknownUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'ambiguous transport test',
        markVendorPending: true,
      })
      const claimed = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'unknown-worker',
        claimToken: 'unknown-claim',
        leaseMs: 60_000,
        caseUserId: unknownUser,
      })
      expect(claimed).not.toBeNull()
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: claimed!.id,
        workerId: 'unknown-worker',
        claimToken: 'unknown-claim',
        expectedHoldVersion: claimed!.expectedHoldVersion,
        batchId: 'it-hold-unknown-batch',
        filename: 'it-hold-unknown-batch.csv',
        expectedSftpPath: 'coperations/it-hold-unknown-batch.csv',
        ...freshVendorObservation('released'),
      })
      await expect(caseHolds.recordCaseVendorHoldTransportOutcome({
        operationId: claimed!.id,
        batchId: 'it-hold-unknown-batch',
        outcome: 'unknown_outcome',
        error: 'connection dropped after upload may have started',
        evidence: { bytesPossiblySent: true },
      })).resolves.toMatchObject({ status: 'unknown_outcome' })

      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'unknown-replay-worker',
        claimToken: 'unknown-replay-claim',
        leaseMs: 60_000,
        caseUserId: unknownUser,
      })).resolves.toBeNull()
      await expect(caseHolds.retryCaseVendorHoldOperation({
        operationId: claimed!.id,
        evidence: { unsafe: true },
      })).resolves.toBeNull()

      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: claimed!.id,
        batchId: 'it-hold-unknown-batch',
        observedState: 'held',
        evidence: { source: 'manual-sftp-reconciliation' },
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: {
          disposition: 'recorded',
          operation: { status: 'acknowledged' },
        },
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'unknown-after-ack',
        claimToken: 'unknown-after-ack',
        leaseMs: 60_000,
        caseUserId: unknownUser,
      })).resolves.toBeNull()
    })

    it('never claims ownership of a vendor hold that pre-dated the case', async () => {
      const preheldUser = 'it-hold-preheld-user'
      await seedUser(preheldUser, 'it-hold-preheld-user@example.test')
      await seedAccount(
        'it-hold-preheld-account',
        preheldUser,
        'it-hold-target-preheld',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId: preheldUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'pre-existing hold ownership test',
        markVendorPending: true,
      })
      const apply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'preheld-worker',
        claimToken: 'preheld-claim',
        leaseMs: 60_000,
        caseUserId: preheldUser,
      })
      expect(apply).not.toBeNull()
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: apply!.id,
        workerId: 'preheld-worker',
        claimToken: 'preheld-claim',
        expectedHoldVersion: apply!.expectedHoldVersion,
        batchId: 'it-hold-preheld-batch',
        filename: 'it-hold-preheld-batch.csv',
        expectedSftpPath: 'coperations/it-hold-preheld-batch.csv',
        ...freshVendorObservation('held'),
      })
      await markCaseTransportSubmitted({
        operationId: apply!.id,
        batchId: 'it-hold-preheld-batch',
      })
      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: apply!.id,
        batchId: 'it-hold-preheld-batch',
        observedState: 'held',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'recorded' },
      })

      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-preheld',
      })).resolves.toMatchObject({
        observedState: 'held',
        ownershipState: 'unknown',
        automationState: 'settled',
      })

      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: preheldUser,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: 'it-hold-preheld-release-token',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 2,
        operationCount: 0,
        reviewCount: 1,
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'preheld-release-worker',
        claimToken: 'preheld-release-claim',
        leaseMs: 60_000,
        caseUserId: preheldUser,
      })).resolves.toBeNull()
    })

    it('terminalizes an acknowledgement after identity drift and quarantines the target', async () => {
      const driftUser = 'it-hold-drift-user'
      await seedUser(driftUser, 'it-hold-drift-user@example.test')
      await seedAccount(
        'it-hold-drift-account',
        driftUser,
        'it-hold-target-drift',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId: driftUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'identity drift test',
        markVendorPending: true,
      })
      const apply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'drift-worker',
        claimToken: 'drift-claim',
        leaseMs: 60_000,
        caseUserId: driftUser,
      })
      expect(apply).not.toBeNull()
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: apply!.id,
        workerId: 'drift-worker',
        claimToken: 'drift-claim',
        expectedHoldVersion: apply!.expectedHoldVersion,
        batchId: 'it-hold-drift-batch',
        filename: 'it-hold-drift-batch.csv',
        expectedSftpPath: 'coperations/it-hold-drift-batch.csv',
        ...freshVendorObservation('released'),
      })
      await markCaseTransportSubmitted({
        operationId: apply!.id,
        batchId: 'it-hold-drift-batch',
      })
      await sql.query(
        `UPDATE accounts
            SET external_account_id = 'it-hold-target-drift-reassigned'
          WHERE id = 'it-hold-drift-account'`,
      )

      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: apply!.id,
        batchId: 'it-hold-drift-batch',
        observedState: 'held',
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { operation: { status: 'acknowledged' } },
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-drift',
      })).resolves.toMatchObject({
        observedState: 'held',
        automationState: 'needs_review',
        lastError: expect.stringMatching(/identity changed/i),
      })
      const { rows: driftMarkerRows } = await sql.query(
        `SELECT case_freeze_vendor_pending
           FROM users
          WHERE id = $1`,
        [driftUser],
      )
      expect(driftMarkerRows[0].case_freeze_vendor_pending).toBe(true)
    })

    it('refuses release at the final boundary when stronger restrictions appear', async () => {
      const restrictedUser = 'it-hold-restricted-user'
      const restrictedAccount = 'it-hold-restricted-account'
      await seedUser(
        restrictedUser,
        'it-hold-restricted-user@example.test',
      )
      await seedAccount(
        restrictedAccount,
        restrictedUser,
        'it-hold-target-restricted',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId: restrictedUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'release restriction test',
        markVendorPending: true,
      })
      const apply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'restricted-apply-worker',
        claimToken: 'restricted-apply-claim',
        leaseMs: 60_000,
        caseUserId: restrictedUser,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: apply!.id,
        workerId: 'restricted-apply-worker',
        claimToken: 'restricted-apply-claim',
        expectedHoldVersion: apply!.expectedHoldVersion,
        batchId: 'it-hold-restricted-apply-batch',
        filename: 'it-hold-restricted-apply-batch.csv',
        expectedSftpPath: 'coperations/it-hold-restricted-apply-batch.csv',
        ...freshVendorObservation('released'),
      })
      await markCaseTransportSubmitted({
        operationId: apply!.id,
        batchId: 'it-hold-restricted-apply-batch',
      })
      await acknowledgeCaseVendorHoldWithObservation({
        operationId: apply!.id,
        batchId: 'it-hold-restricted-apply-batch',
        observedState: 'held',
      })

      await caseHolds.reserveCaseVendorAuthority({
        userId: restrictedUser,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: 'it-hold-restricted-release-token',
        markVendorPending: true,
      })
      const release = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'restricted-release-worker',
        claimToken: 'restricted-release-claim',
        leaseMs: 60_000,
        caseUserId: restrictedUser,
      })
      expect(release?.direction).toBe('release_hold')

      await sql.query(
        `UPDATE users SET purchase_blocked = TRUE WHERE id = $1`,
        [restrictedUser],
      )
      const releaseBatchInput = {
        operationId: release!.id,
        workerId: 'restricted-release-worker',
        claimToken: 'restricted-release-claim',
        expectedHoldVersion: release!.expectedHoldVersion,
        batchId: 'it-hold-restricted-release-batch',
        filename: 'it-hold-restricted-release-batch.csv',
        expectedSftpPath: 'coperations/it-hold-restricted-release-batch.csv',
        ...freshVendorObservation('held'),
      }
      await expect(
        reserveCaseVendorHoldBatchWithObservation(releaseBatchInput),
      ).resolves.toBeNull()

      await sql.query(
        `UPDATE users SET purchase_blocked = FALSE WHERE id = $1`,
        [restrictedUser],
      )
      await sql.query(
        `UPDATE accounts SET status = 'cancelled' WHERE id = $1`,
        [restrictedAccount],
      )
      await expect(
        reserveCaseVendorHoldBatchWithObservation(releaseBatchInput),
      ).resolves.toBeNull()
      await expect(
        caseHolds.getCaseVendorHoldOperation(release!.id),
      ).resolves.toMatchObject({
        status: 'dispatch_claimed',
        rithmicBatchId: null,
      })
    })

    it('supersedes a newer command when a stale acknowledgement already proves its desired state', async () => {
      const staleSatisfiedUser = 'it-hold-stale-satisfied-user'
      await seedUser(
        staleSatisfiedUser,
        'it-hold-stale-satisfied-user@example.test',
      )
      await seedAccount(
        'it-hold-stale-satisfied-account',
        staleSatisfiedUser,
        'it-hold-target-stale-satisfied',
      )

      await caseHolds.reserveCaseVendorAuthority({
        userId: staleSatisfiedUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'same-intent stale acknowledgement test',
        markVendorPending: true,
      })
      const staleApply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'stale-satisfied-old-worker',
        claimToken: 'stale-satisfied-old-claim',
        leaseMs: 60_000,
        caseUserId: staleSatisfiedUser,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: staleApply!.id,
        workerId: 'stale-satisfied-old-worker',
        claimToken: 'stale-satisfied-old-claim',
        expectedHoldVersion: staleApply!.expectedHoldVersion,
        batchId: 'it-hold-stale-satisfied-old-apply',
        filename: 'it-hold-stale-satisfied-old-apply.csv',
        expectedSftpPath:
          'coperations/it-hold-stale-satisfied-old-apply.csv',
        ...freshVendorObservation('released'),
      })
      await markCaseTransportSubmitted({
        operationId: staleApply!.id,
        batchId: 'it-hold-stale-satisfied-old-apply',
      })

      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: staleSatisfiedUser,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: 'it-hold-stale-satisfied-release',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 2,
      })
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: staleSatisfiedUser,
        desiredState: 'held',
        expectedGeneration: 2,
        reason: 'relock before old apply acknowledgement',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 3,
        operationCount: 1,
      })

      const { rows: successorRows } = await sql.query(
        `SELECT operation.id AS id
           FROM case_vendor_hold_operations AS operation
           JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
          WHERE hold.case_user_id = $1
            AND operation.operation_generation = 3
            AND operation.direction = 'apply_hold'`,
        [staleSatisfiedUser],
      )
      expect(successorRows).toHaveLength(1)

      await expect(acknowledgeCaseVendorHoldWithObservation({
        operationId: staleApply!.id,
        batchId: 'it-hold-stale-satisfied-old-apply',
        observedState: 'held',
        evidence: { source: 'stale-same-intent-test' },
      })).resolves.toMatchObject({
        transport: { disposition: 'recorded' },
        settled: { disposition: 'desired_advanced' },
      })

      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-stale-satisfied',
      })).resolves.toMatchObject({
        desiredState: 'held',
        desiredGeneration: 3,
        observedState: 'held',
        ownershipState: 'case_asserted',
        automationState: 'settled',
      })
      await expect(
        caseHolds.getCaseVendorHoldOperation(successorRows[0].id),
      ).resolves.toMatchObject({
        status: 'superseded',
        lastError: expect.stringMatching(/already proven/i),
      })
      await expect(caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'stale-satisfied-must-not-dispatch',
        claimToken: 'stale-satisfied-must-not-claim',
        leaseMs: 60_000,
        caseUserId: staleSatisfiedUser,
      })).resolves.toBeNull()
    })

    it('does not let stale negative outcomes downgrade newer held authority', async () => {
      const staleNegativeUser = 'it-hold-stale-negative-user'
      await seedUser(
        staleNegativeUser,
        'it-hold-stale-negative-user@example.test',
      )
      await seedAccount(
        'it-hold-stale-negative-account',
        staleNegativeUser,
        'it-hold-target-stale-negative',
      )
      await caseHolds.reserveCaseVendorAuthority({
        userId: staleNegativeUser,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'stale negative test',
        markVendorPending: true,
      })
      const apply = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'stale-negative-apply-worker',
        claimToken: 'stale-negative-apply-claim',
        leaseMs: 60_000,
        caseUserId: staleNegativeUser,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: apply!.id,
        workerId: 'stale-negative-apply-worker',
        claimToken: 'stale-negative-apply-claim',
        expectedHoldVersion: apply!.expectedHoldVersion,
        batchId: 'it-hold-stale-negative-apply',
        filename: 'it-hold-stale-negative-apply.csv',
        expectedSftpPath: 'coperations/it-hold-stale-negative-apply.csv',
        ...freshVendorObservation('released'),
      })
      await markCaseTransportSubmitted({
        operationId: apply!.id,
        batchId: 'it-hold-stale-negative-apply',
      })
      await acknowledgeCaseVendorHoldWithObservation({
        operationId: apply!.id,
        batchId: 'it-hold-stale-negative-apply',
        observedState: 'held',
      })

      await caseHolds.reserveCaseVendorAuthority({
        userId: staleNegativeUser,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: 'it-hold-stale-negative-release-2',
        markVendorPending: true,
      })
      const notDispatched = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'stale-negative-release-worker-2',
        claimToken: 'stale-negative-release-claim-2',
        leaseMs: 60_000,
        caseUserId: staleNegativeUser,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: notDispatched!.id,
        workerId: 'stale-negative-release-worker-2',
        claimToken: 'stale-negative-release-claim-2',
        expectedHoldVersion: notDispatched!.expectedHoldVersion,
        batchId: 'it-hold-stale-negative-release-2',
        filename: 'it-hold-stale-negative-release-2.csv',
        expectedSftpPath: 'coperations/it-hold-stale-negative-release-2.csv',
        ...freshVendorObservation('held'),
      })
      await caseHolds.reserveCaseVendorAuthority({
        userId: staleNegativeUser,
        desiredState: 'held',
        expectedGeneration: 2,
        reason: 'relock before transport failure',
        markVendorPending: true,
      })
      await expect(caseHolds.recordCaseVendorHoldTransportOutcome({
        operationId: notDispatched!.id,
        batchId: 'it-hold-stale-negative-release-2',
        outcome: 'not_dispatched',
        error: 'confirmed no upload after relock',
        transportProof: await proveCaseTransportNotDispatched({
          operationId: notDispatched!.id,
          batchId: 'it-hold-stale-negative-release-2',
          phase: 'prepare',
        }),
      })).resolves.toMatchObject({ status: 'not_dispatched' })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-stale-negative',
      })).resolves.toMatchObject({
        desiredState: 'held',
        desiredGeneration: 3,
        automationState: 'settled',
      })

      await caseHolds.reserveCaseVendorAuthority({
        userId: staleNegativeUser,
        desiredState: 'released',
        expectedGeneration: 3,
        unfreezeToken: 'it-hold-stale-negative-release-4',
        markVendorPending: true,
      })
      const rejected = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'stale-negative-release-worker-4',
        claimToken: 'stale-negative-release-claim-4',
        leaseMs: 60_000,
        caseUserId: staleNegativeUser,
      })
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: rejected!.id,
        workerId: 'stale-negative-release-worker-4',
        claimToken: 'stale-negative-release-claim-4',
        expectedHoldVersion: rejected!.expectedHoldVersion,
        batchId: 'it-hold-stale-negative-release-4',
        filename: 'it-hold-stale-negative-release-4.csv',
        expectedSftpPath: 'coperations/it-hold-stale-negative-release-4.csv',
        ...freshVendorObservation('held'),
      })
      await markCaseTransportSubmitted({
        operationId: rejected!.id,
        batchId: 'it-hold-stale-negative-release-4',
      })
      await caseHolds.reserveCaseVendorAuthority({
        userId: staleNegativeUser,
        desiredState: 'held',
        expectedGeneration: 4,
        reason: 'relock before rejection',
        markVendorPending: true,
      })
      await expect(caseHolds.observeCaseVendorHoldOperation({
        operationId: rejected!.id,
        batchId: 'it-hold-stale-negative-release-4',
        outcome: 'rejected',
        error: 'vendor rejected stale release',
      })).resolves.toMatchObject({
        disposition: 'desired_advanced',
        operation: { status: 'rejected' },
      })
      await expect(caseHolds.getCaseVendorHoldByTarget({
        vendor: 'tradesea',
        resourceKind: 'account',
        vendorResourceId: 'it-hold-target-stale-negative',
      })).resolves.toMatchObject({
        desiredState: 'held',
        desiredGeneration: 5,
        automationState: 'settled',
      })
    })

    it('fences stale release dispatch and compensates a release acknowledged after relock', async () => {

      for (let index = 0; index < 2; index++) {
        const claimed = await caseHolds.claimNextCaseVendorHoldOperation({
          workerId: `hold-worker-${index}`,
          claimToken: `hold-claim-${index}`,
          leaseMs: 60_000,
          caseUserId: USER,
        })
        expect(claimed?.direction).toBe('apply_hold')
        const batchId = `it-hold-apply-batch-${index}`
        const reserved = await reserveCaseVendorHoldBatchWithObservation({
          operationId: claimed!.id,
          workerId: `hold-worker-${index}`,
          claimToken: `hold-claim-${index}`,
          expectedHoldVersion: claimed!.expectedHoldVersion,
          batchId,
          filename: `${batchId}.csv`,
          expectedSftpPath: `coperations/${batchId}.csv`,
          ...freshVendorObservation('released'),
        })
        expect(reserved?.status).toBe('batch_reserved')
        await markCaseTransportSubmitted({
          operationId: claimed!.id,
          batchId,
        })
        const observed = await acknowledgeCaseVendorHoldWithObservation({
          operationId: claimed!.id,
          batchId,
          observedState: 'held',
          evidence: { source: 'integration-test' },
        })
        expect(observed.settled?.disposition).toBe('recorded')
      }

      const releaseToken = 'it-unfreeze-token-generation-2'
      const release = await caseHolds.reserveCaseVendorAuthority({
        userId: USER,
        desiredState: 'released',
        expectedGeneration: 1,
        unfreezeToken: releaseToken,
        markVendorPending: true,
      })
      expect(release).toMatchObject({
        disposition: 'transitioned',
        generation: 2,
        operationCount: 2,
      })

      const releaseClaim = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'release-worker',
        claimToken: 'release-claim',
        leaseMs: 60_000,
        caseUserId: USER,
      })
      expect(releaseClaim?.direction).toBe('release_hold')
      const releaseBatchId = 'it-hold-release-batch'
      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: releaseClaim!.id,
        workerId: 'release-worker',
        claimToken: 'release-claim',
        expectedHoldVersion: releaseClaim!.expectedHoldVersion,
        batchId: releaseBatchId,
        filename: `${releaseBatchId}.csv`,
        expectedSftpPath: `coperations/${releaseBatchId}.csv`,
        ...freshVendorObservation('held'),
      })).resolves.toMatchObject({ status: 'batch_reserved' })
      await markCaseTransportSubmitted({
        operationId: releaseClaim!.id,
        batchId: releaseBatchId,
      })

      const relock = await caseHolds.reserveCaseVendorAuthority({
        userId: USER,
        desiredState: 'held',
        expectedGeneration: 2,
        reason: 'new evidence',
        markVendorPending: true,
      })
      expect(relock).toMatchObject({
        disposition: 'transitioned',
        generation: 3,
      })

      const { rows: staleRows } = await sql.query(
        `SELECT id, expected_hold_version
           FROM case_vendor_hold_operations
          WHERE direction = 'release_hold'
            AND operation_generation = 2
            AND status = 'superseded'
          LIMIT 1`,
      )
      expect(staleRows).toHaveLength(1)
      await expect(reserveCaseVendorHoldBatchWithObservation({
        operationId: staleRows[0].id,
        workerId: 'stale-worker',
        claimToken: 'stale-claim',
        expectedHoldVersion: Number(staleRows[0].expected_hold_version),
        batchId: 'must-not-dispatch',
        filename: 'must-not-dispatch.csv',
        expectedSftpPath: 'coperations/must-not-dispatch.csv',
        ...freshVendorObservation('held'),
      })).resolves.toBeNull()

      const staleAck = await acknowledgeCaseVendorHoldWithObservation({
        operationId: releaseClaim!.id,
        batchId: releaseBatchId,
        observedState: 'released',
        evidence: { source: 'integration-test', stale: true },
      })
      expect(staleAck.settled?.disposition).toBe('desired_advanced')

      const { rows: authorityRows } = await sql.query(
        `SELECT case_frozen_at, case_vendor_generation, case_unfreeze_token
           FROM users WHERE id = $1`,
        [USER],
      )
      expect(authorityRows[0].case_frozen_at).not.toBeNull()
      expect(Number(authorityRows[0].case_vendor_generation)).toBe(3)
      expect(authorityRows[0].case_unfreeze_token).toBeNull()
      await expect(caseHolds.finalizeCaseVendorRelease({
        userId: USER,
        generation: 2,
        unfreezeToken: releaseToken,
      })).resolves.toBe(false)

      const compensation = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'compensation-worker',
        claimToken: 'compensation-claim',
        leaseMs: 60_000,
        caseUserId: USER,
      })
      expect(compensation).toMatchObject({
        direction: 'apply_hold',
        operationGeneration: 3,
        status: 'dispatch_claimed',
      })
    }, 30_000)

    it('keeps emergency apply-hold dispatch open while reset money is unresolved', async () => {
      const userId = 'it-hold-reset-money-emergency-user'
      const accountId = 'it-hold-reset-money-emergency-account'
      await seedUser(userId, `${userId}@example.test`)
      await seedAccount(
        accountId,
        userId,
        'it-hold-reset-money-emergency-target',
      )
      const unresolved = await seedUnresolvedResetMoney(
        userId,
        accountId,
        'emergency-apply-hold',
      )

      try {
        await expect(caseHolds.reserveCaseVendorAuthority({
          userId,
          desiredState: 'held',
          expectedGeneration: 0,
          reason: 'emergency hold despite unresolved reset money',
          markVendorPending: true,
        })).resolves.toMatchObject({
          disposition: 'transitioned',
          generation: 1,
          operationCount: 1,
        })
        const apply = await caseHolds.claimNextCaseVendorHoldOperation({
          workerId: 'reset-money-emergency-worker',
          claimToken: 'reset-money-emergency-claim',
          leaseMs: 60_000,
          caseUserId: userId,
        })
        expect(apply).toMatchObject({
          direction: 'apply_hold',
          operationGeneration: 1,
        })

        await expect(reserveCaseVendorHoldBatchWithObservation({
          operationId: apply!.id,
          workerId: 'reset-money-emergency-worker',
          claimToken: 'reset-money-emergency-claim',
          expectedHoldVersion: apply!.expectedHoldVersion,
          batchId: 'it-hold-reset-money-emergency-batch',
          filename: 'it-hold-reset-money-emergency-batch.csv',
          expectedSftpPath:
            'coperations/it-hold-reset-money-emergency-batch.csv',
          ...freshVendorObservation('released'),
        })).resolves.toMatchObject({
          status: 'batch_reserved',
          direction: 'apply_hold',
        })
      } finally {
        await clearUnresolvedResetMoney(unresolved)
      }
    })

    it('quarantines an expired batch reservation instead of replaying it', async () => {
      await expect(caseHolds.reserveCaseVendorAuthority({
        userId: QUARANTINE_USER,
        desiredState: 'held',
        expectedGeneration: 0,
        reason: 'crash boundary test',
        markVendorPending: true,
      })).resolves.toMatchObject({
        disposition: 'transitioned',
        generation: 1,
        operationCount: 1,
      })

      const claimed = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'crash-worker',
        claimToken: 'crash-claim',
        leaseMs: 1_000,
        caseUserId: QUARANTINE_USER,
      })
      expect(claimed).not.toBeNull()
      const batchId = 'it-hold-crash-batch'
      await reserveCaseVendorHoldBatchWithObservation({
        operationId: claimed!.id,
        workerId: 'crash-worker',
        claimToken: 'crash-claim',
        expectedHoldVersion: claimed!.expectedHoldVersion,
        batchId,
        filename: `${batchId}.csv`,
        expectedSftpPath: `coperations/${batchId}.csv`,
        ...freshVendorObservation('released'),
      })
      await sql.query(
        `UPDATE case_vendor_hold_operations
            SET worker_lease_expires_at = NOW() - INTERVAL '2 minutes',
                batch_reserved_at = NOW() - INTERVAL '2 minutes'
          WHERE id = $1`,
        [claimed!.id],
      )

      await expect(
        caseHolds.quarantineExpiredCaseVendorHoldBatchReservations(1_000),
      ).resolves.toBeGreaterThanOrEqual(1)
      await expect(
        caseHolds.getCaseVendorHoldOperation(claimed!.id),
      ).resolves.toMatchObject({
        status: 'unknown_outcome',
        rithmicBatchId: batchId,
      })

      const replay = await caseHolds.claimNextCaseVendorHoldOperation({
        workerId: 'replay-worker',
        claimToken: 'replay-claim',
        leaseMs: 60_000,
        caseUserId: QUARANTINE_USER,
      })
      expect(replay).toBeNull()
    })
  })

  describe('TradeSea paid-reset intent races and constraints', () => {
    const RESET_USER = 'it-reset-user-1'
    const RESET_ACCOUNT = 'it-reset-account-1'
    const RESET_EXTERNAL = 'red00999001'
    const RESET_USER_2 = 'it-reset-user-2'
    const RESET_ACCOUNT_2 = 'it-reset-account-2'
    const RESET_EXTERNAL_2 = 'red00999002'
    const PRIMARY_RESET_FIXTURE = {
      userId: RESET_USER,
      accountId: RESET_ACCOUNT,
      externalAccountId: RESET_EXTERNAL,
    }
    const SECONDARY_RESET_FIXTURE = {
      userId: RESET_USER_2,
      accountId: RESET_ACCOUNT_2,
      externalAccountId: RESET_EXTERNAL_2,
    }
    let accountCreatedAt = ''
    let accountUpdatedAt = ''
    let eligibilityExpiresAt = ''

    const authnetTransactionIdFor = (identity: string) => (
      BigInt(`0x${createHash('sha256')
        .update(identity)
        .digest('hex')
        .slice(0, 12)}`) + 1n
    ).toString()

    const canonicalObservation = <
      T extends {
        source: 'authnet_webhook' | 'authnet_reporting'
        sourceEventId: string
        transactionId: string
        parentTransactionId: string
        merchantReferenceId: string
        payloadSha256: string
      },
    >(input: T): T & { id: string } => ({
      ...input,
      id: deriveAuthnetReversalObservationId({
        source: input.source,
        sourceEventId: input.sourceEventId,
        transactionId: input.transactionId,
        parentTransactionId: input.parentTransactionId,
        merchantReferenceId: input.merchantReferenceId,
        payloadSha256: input.payloadSha256,
      }),
    })

    const canonicalCandidateFor = (
      observation: TradeseaResetProcessorObservation,
    ) => {
      const candidateSha256 = createHash('sha256')
        .update(JSON.stringify({
          version: 1,
          id: observation.id,
          processorEnvironment: observation.processorEnvironment,
          source: observation.source,
          sourceEventId: observation.sourceEventId,
          eventType: observation.eventType,
          transactionId: observation.transactionId,
          parentTransactionId: observation.parentTransactionId,
          merchantReferenceId: observation.merchantReferenceId,
          transactionType: observation.transactionType,
          transactionStatus: observation.transactionStatus,
          amountCents: observation.amountCents,
          currency: observation.currency,
          payloadSha256: observation.payloadSha256,
          evidence: observation.evidence,
          sourceObservedAt: observation.sourceObservedAt,
        }))
        .digest('hex')
      return {
        id: `ancand_${candidateSha256}`,
        candidateSha256,
      }
    }

    const waitForAdvisoryWait = async (
      holder: PoolClient,
    ): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const blocked = await holder.query(
          `SELECT EXISTS (
             SELECT 1
               FROM pg_locks AS held
               JOIN pg_locks AS waiting
                 ON waiting.locktype = held.locktype
                AND waiting.database IS NOT DISTINCT FROM held.database
                AND waiting.classid IS NOT DISTINCT FROM held.classid
                AND waiting.objid IS NOT DISTINCT FROM held.objid
                AND waiting.objsubid IS NOT DISTINCT FROM held.objsubid
              WHERE held.pid = pg_backend_pid()
                AND held.locktype = 'advisory'
                AND held.granted
                AND waiting.pid <> held.pid
                AND NOT waiting.granted
           ) AS blocked`,
        )
        if (blocked.rows[0]?.blocked === true) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error('timed out waiting for advisory-lock waiter')
    }

    const resetInput = (
      fixture: typeof PRIMARY_RESET_FIXTURE = PRIMARY_RESET_FIXTURE,
    ) => {
      const plan = resetPlan.buildTradeseaResetPlan({
        ibId: CONTROL_IB_ID,
        externalAccountId: fixture.externalAccountId,
        accountSize: 50_000,
        accountType: 'evaluation',
        billingStyle: 'standard',
        accountStyle: 'track',
        createdAt: accountCreatedAt,
      })
      return {
        identity:
          resetPurchase.generateTradeseaResetPurchaseIdentity({
            accountId: fixture.accountId,
            resetGeneration: 0,
          }),
        userId: fixture.userId,
        accountId: fixture.accountId,
        externalAccountId: fixture.externalAccountId,
        accountSize: 50_000,
        accountType: 'evaluation' as const,
        billingStyle: 'standard' as const,
        accountStyle: 'track' as const,
        accountCreatedAt,
        accountUpdatedAt,
        resetGeneration: 0,
        eligibilityExpiresAt,
        amountCents: 7_140,
        plan,
      }
    }

    const createResetTransport = async (input: {
      intent: NonNullable<Awaited<
        ReturnType<
          typeof resetPurchase.getTradeseaResetPurchaseIntent
        >
      >>
      batchId: string
      filename: string
    }) => {
      const outgoingFileId = `raf_${input.batchId}`
      const expectedSftpPath =
        `RithmicTest/coperations/${input.filename}`
      const payloadJson = {
        releaseCapability: 'reset_purchase',
        filename: input.filename,
        externalAccountId: input.intent.externalAccountId,
        csvSha256: input.intent.resetPlanCsvSha256,
        acknowledgementProjection:
          resetPurchase.paidResetAcknowledgementProjection(input.intent),
      }
      const ops = input.intent.resetPlanJson.ops
      if (!Array.isArray(ops)) {
        throw new Error('reset intent has no immutable operation rows')
      }
      await sql.query(
        `INSERT INTO rithmic_batch_queue (
           id, op_type, user_id, account_id, payload_json, status, attempts
         )
         VALUES ($1, 'paid_reset', $2, $3, $4::jsonb, 'pending', 0)`,
        [
          input.batchId,
          input.intent.userId,
          input.intent.accountId,
          JSON.stringify(payloadJson),
        ],
      )
      await sql.query(
        `INSERT INTO rithmic_outgoing_files (
           id, filename, sftp_path, row_count, ack_state, content_sha256
         )
         VALUES ($1, $2, $3, $4, 'in_flight', $5)`,
        [
          outgoingFileId,
          input.filename,
          expectedSftpPath,
          ops.length,
          input.intent.resetPlanCsvSha256,
        ],
      )
      return { outgoingFileId, expectedSftpPath }
    }

    const captureResetWithExactPayment = async (
      suffix: string,
      fixture: typeof PRIMARY_RESET_FIXTURE = PRIMARY_RESET_FIXTURE,
    ) => {
      const reserved =
        await resetPurchase.reserveTradeseaResetPurchase(
          resetInput(fixture),
        )
      const claimId = `it-reset-${suffix}-charge-claim`
      const authnetTransId = authnetTransactionIdFor(
        `it-reset-${suffix}-parent-trans`,
      )
      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'charging',
                charge_claim_id = $2,
                authnet_environment = 'sandbox',
                row_version = row_version + 1,
                updated_at = NOW()
          WHERE id = $1
            AND state = 'reserved'`,
        [reserved.id, claimId],
      )
      return resetPurchase.acceptTradeseaResetCapture({
        intentId: reserved.id,
        claimId,
        authnetTransId,
        amountCents: reserved.amountCents,
      })
    }

    const prepareResetRefundPending = async (
      suffix: string,
      fixture: typeof PRIMARY_RESET_FIXTURE = PRIMARY_RESET_FIXTURE,
    ) => {
      const captured = await captureResetWithExactPayment(
        suffix,
        fixture,
      )
      const batchId = `it-reset-${suffix}-batch`
      const filename = `${batchId}.csv`
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'failed',
                failed_at = NOW(),
                last_error = 'bind failed before dispatch',
                updated_at = NOW()
          WHERE id = $1`,
        [batchId],
      )
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'not_dispatched',
                last_error = 'bind failed before dispatch'
          WHERE id = $1`,
        [transport.outgoingFileId],
      )
      await expect(
        resetPurchase.markTradeseaResetPreBindNotDispatched({
          intentId: captured.id,
          error: 'bind failed before dispatch',
          transportProof: {
            contract: 'rithmic_sftp_not_dispatched_v1',
            outgoingFileId: transport.outgoingFileId,
            batchId,
            filename,
            expectedSftpPath: transport.expectedSftpPath,
            phase: 'prepare',
            renameAttempted: false,
          },
        }),
      ).resolves.toBe(true)
      return {
        intentId: captured.id,
        paymentId: captured.paymentId,
        parentAuthnetTransId: captured.authnetTransId!,
        merchantReferenceId: captured.authnetRefId,
        amountCents: captured.amountCents,
      }
    }

    const truncateResetRefundEvidenceFixtures = async () => {
      await sql.query(
        `ALTER TABLE tradesea_reset_refund_work_items
           DISABLE TRIGGER
             trg_trs_refund_work_reject_truncate`,
      )
      await sql.query(
        `ALTER TABLE tradesea_reset_processor_observations
           DISABLE TRIGGER
             trg_tradesea_reset_processor_observations_reject_truncate`,
      )
      await sql.query(
        `ALTER TABLE tradesea_reset_refund_attempts
           DISABLE TRIGGER
             trg_tradesea_reset_refund_attempts_reject_truncate`,
      )
      await sql.query(
        `ALTER TABLE tradesea_reset_settled_parent_observations
           DISABLE TRIGGER
             trg_trs_settled_parents_reject_truncate;
         ALTER TABLE tradesea_reset_void_no_effect_probes
           DISABLE TRIGGER
             trg_trs_void_probes_reject_truncate;
         ALTER TABLE tradesea_reset_void_refusal_observations
           DISABLE TRIGGER
             trg_trs_void_refusals_reject_truncate`,
      )
      await sql.query(
        `ALTER TABLE tradesea_reset_processor_candidate_outcomes
           DISABLE TRIGGER
             trg_tradesea_reset_processor_outcomes_reject_truncate;
         ALTER TABLE tradesea_reset_processor_candidates
           DISABLE TRIGGER
             trg_tradesea_reset_processor_candidates_reject_truncate;
         ALTER TABLE tradesea_reset_processor_identity_claims
           DISABLE TRIGGER
             trg_tradesea_reset_processor_identity_claims_reject_truncate;
         ALTER TABLE tradesea_reset_processor_transaction_claims
           DISABLE TRIGGER
             trg_tradesea_reset_processor_tx_claims_reject_truncate`,
      )
      try {
        await sql.query(
          `TRUNCATE TABLE
             tradesea_reset_refund_work_items,
             tradesea_reset_processor_candidate_outcomes,
             tradesea_reset_processor_observations,
             tradesea_reset_processor_transaction_claims,
             tradesea_reset_processor_identity_claims,
             tradesea_reset_processor_candidates,
             tradesea_reset_settled_parent_observations,
             tradesea_reset_void_no_effect_probes,
             tradesea_reset_void_refusal_observations,
             tradesea_reset_refund_attempts,
             tradesea_reset_purchase_intents`,
        )
      } finally {
        await sql.query(
          `ALTER TABLE tradesea_reset_refund_work_items
             ENABLE ALWAYS TRIGGER
               trg_trs_refund_work_reject_truncate`,
        )
        await sql.query(
          `ALTER TABLE tradesea_reset_processor_transaction_claims
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_processor_tx_claims_reject_truncate;
           ALTER TABLE tradesea_reset_processor_identity_claims
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_processor_identity_claims_reject_truncate;
           ALTER TABLE tradesea_reset_processor_candidates
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_processor_candidates_reject_truncate;
           ALTER TABLE tradesea_reset_processor_candidate_outcomes
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_processor_outcomes_reject_truncate`,
        )
        await sql.query(
          `ALTER TABLE tradesea_reset_refund_attempts
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_refund_attempts_reject_truncate`,
        )
        await sql.query(
          `ALTER TABLE tradesea_reset_void_refusal_observations
             ENABLE ALWAYS TRIGGER
               trg_trs_void_refusals_reject_truncate;
           ALTER TABLE tradesea_reset_void_no_effect_probes
             ENABLE ALWAYS TRIGGER
               trg_trs_void_probes_reject_truncate;
           ALTER TABLE tradesea_reset_settled_parent_observations
             ENABLE ALWAYS TRIGGER
               trg_trs_settled_parents_reject_truncate`,
        )
        await sql.query(
          `ALTER TABLE tradesea_reset_processor_observations
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_processor_observations_reject_truncate`,
        )
      }
    }

    const expireResetRefundClaimForTest = async (attemptId: string) => {
      await sql.query(
        `ALTER TABLE tradesea_reset_refund_attempts
           DISABLE TRIGGER
             trg_tradesea_reset_refund_attempt_history`,
      )
      try {
        await sql.query(
          `UPDATE tradesea_reset_refund_attempts
              SET lease_expires_at = NOW() - INTERVAL '1 second'
            WHERE id = $1`,
          [attemptId],
        )
      } finally {
        await sql.query(
          `ALTER TABLE tradesea_reset_refund_attempts
             ENABLE ALWAYS TRIGGER
               trg_tradesea_reset_refund_attempt_history`,
        )
      }
    }

    beforeAll(async () => {
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, created_at, updated_at
         )
         VALUES (
           $1, 'it-reset-user-1@example.test', 'x', 'Reset', 'Tester',
           NOW(), NOW()
         )
         ON CONFLICT (id) DO NOTHING`,
        [RESET_USER],
      )
      await sql.query(
        `INSERT INTO users (
           id, email, password_hash, name, surname, created_at, updated_at
         )
         VALUES (
           $1, 'it-reset-user-2@example.test', 'x', 'Reset', 'Tester Two',
           NOW(), NOW()
         )
         ON CONFLICT (id) DO NOTHING`,
        [RESET_USER_2],
      )
      await sql.query(
        `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
           status, billing_style, account_style, provider,
           external_account_id, reset_count, reset_eligible_until,
           created_at, updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000,
           'failed', 'standard', 'track', 'tradesea',
           $4, 0, NOW() + INTERVAL '2 hours',
           TIMESTAMP '2026-07-20 05:00:00',
           TIMESTAMP '2026-07-30 05:00:00'
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          RESET_ACCOUNT,
          RESET_USER,
          `tradesea:${RESET_EXTERNAL}`,
          RESET_EXTERNAL,
        ],
      )
      await sql.query(
        `INSERT INTO accounts (
           id, user_id, volumetrica_account_id, account_type, account_size,
           status, billing_style, account_style, provider,
           external_account_id, reset_count, reset_eligible_until,
           created_at, updated_at
         )
         VALUES (
           $1, $2, $3, 'evaluation', 50000,
           'failed', 'standard', 'track', 'tradesea',
           $4, 0, NOW() + INTERVAL '2 hours',
           TIMESTAMP '2026-07-20 05:00:00',
           TIMESTAMP '2026-07-30 05:00:00'
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          RESET_ACCOUNT_2,
          RESET_USER_2,
          `tradesea:${RESET_EXTERNAL_2}`,
          RESET_EXTERNAL_2,
        ],
      )
    })

    beforeEach(async () => {
      process.env.AUTHNET_SANDBOX = 'true'
      await truncateResetRefundEvidenceFixtures()
      await sql.query(
        `DELETE FROM rithmic_batch_queue
          WHERE id LIKE 'it-reset-%'`,
      )
      await sql.query(
        `DELETE FROM rithmic_outgoing_files
          WHERE id LIKE 'raf_it-reset-%'`,
      )
      await sql.query(
        `DELETE FROM tradesea_reset_purchase_intents
          WHERE user_id IN ($1, $2)`,
        [RESET_USER, RESET_USER_2],
      )
      await sql.query(
        `DELETE FROM payments
          WHERE user_id IN ($1, $2)
            AND payment_type = 'eval_reset'
            AND LOWER(BTRIM(COALESCE(provider, ''))) = 'tradesea'`,
        [RESET_USER, RESET_USER_2],
      )
      await sql.query(
        `UPDATE users
            SET case_frozen_at = NULL,
                case_unfreeze_token = NULL,
                case_vendor_generation = 0,
                purchase_blocked = FALSE,
                awareness_flag = FALSE
          WHERE id IN ($1, $2)`,
        [RESET_USER, RESET_USER_2],
      )
      await sql.query(
        `UPDATE accounts
            SET status = 'failed',
                provider = 'tradesea',
                external_account_id = CASE
                  WHEN id = $1 THEN $2
                  ELSE $4
                END,
                account_size = 50000,
                account_type = 'evaluation',
                billing_style = 'standard',
                account_style = 'track',
                reset_count = 0,
                reset_eligible_until = NOW() + INTERVAL '2 hours',
                created_at = TIMESTAMP '2026-07-20 05:00:00',
                updated_at = TIMESTAMP '2026-07-30 05:00:00'
          WHERE id IN ($1, $3)`,
        [
          RESET_ACCOUNT,
          RESET_EXTERNAL,
          RESET_ACCOUNT_2,
          RESET_EXTERNAL_2,
        ],
      )
      const { rows } = await sql.query(
        `SELECT
           created_at AT TIME ZONE 'UTC' AS created_at_utc,
           updated_at AT TIME ZONE 'UTC' AS updated_at_utc,
           reset_eligible_until
         FROM accounts
        WHERE id = $1`,
        [RESET_ACCOUNT],
      )
      accountCreatedAt = rows[0].created_at_utc.toISOString()
      accountUpdatedAt = rows[0].updated_at_utc.toISOString()
      eligibilityExpiresAt =
        rows[0].reset_eligible_until.toISOString()
    })

    afterAll(async () => {
      await truncateResetRefundEvidenceFixtures().catch(() => {})
      await sql.query(
        `DELETE FROM rithmic_batch_queue
          WHERE id LIKE 'it-reset-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM rithmic_outgoing_files
          WHERE id LIKE 'raf_it-reset-%'`,
      ).catch(() => {})
      await sql.query(
        `DELETE FROM tradesea_reset_purchase_intents
          WHERE user_id IN ($1, $2)`,
        [RESET_USER, RESET_USER_2],
      ).catch(() => {})
      await sql.query(
        `DELETE FROM payments
          WHERE user_id IN ($1, $2)
            AND payment_type = 'eval_reset'
            AND LOWER(BTRIM(COALESCE(provider, ''))) = 'tradesea'`,
        [RESET_USER, RESET_USER_2],
      ).catch(() => {})
      await sql.query(
        `DELETE FROM accounts WHERE id IN ($1, $2)`,
        [RESET_ACCOUNT, RESET_ACCOUNT_2],
      ).catch(() => {})
      await sql.query(
        `DELETE FROM users WHERE id IN ($1, $2)`,
        [RESET_USER, RESET_USER_2],
      ).catch(() => {})
    })

    it('converges two concurrent tabs on one live intent', async () => {
      const [left, right] = await Promise.all([
        resetPurchase.reserveTradeseaResetPurchase(resetInput()),
        resetPurchase.reserveTradeseaResetPurchase(resetInput()),
      ])

      expect(left.id).toBe(right.id)
      expect([left.inserted, right.inserted].sort()).toEqual([false, true])
      const { rows } = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM tradesea_reset_purchase_intents
          WHERE account_id = $1
            AND live_key IS NOT NULL`,
        [RESET_ACCOUNT],
      )
      expect(Number(rows[0].count)).toBe(1)
    }, 30_000)

    it('atomically records one exact payment and converges a lost capture response', async () => {
      const captured = await captureResetWithExactPayment('capture')
      const replayed = await resetPurchase.acceptTradeseaResetCapture({
        intentId: captured.id,
        claimId: 'it-reset-capture-charge-claim',
        authnetTransId: authnetTransactionIdFor(
          'it-reset-capture-parent-trans',
        ),
        amountCents: captured.amountCents,
      })

      expect(replayed).toMatchObject({
        id: captured.id,
        state: 'captured',
        paymentId: captured.paymentId,
        authnetTransId: captured.authnetTransId,
      })
      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                intent.authnet_ref_id AS intent_ref,
                intent.authnet_trans_id AS intent_trans,
                payment.status AS payment_status,
                payment.order_id,
                payment.authnet_ref_id AS payment_ref,
                payment.authnet_trans_id AS payment_trans,
                payment.payment_type,
                payment.provider,
                COUNT(*) OVER ()::int AS exact_rows
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [captured.id],
      )
      expect(rows[0]).toMatchObject({
        intent_state: 'captured',
        intent_ref: captured.authnetRefId,
        intent_trans: captured.authnetTransId,
        payment_status: 'captured',
        order_id: captured.authnetRefId,
        payment_ref: captured.authnetRefId,
        payment_trans: captured.authnetTransId,
        payment_type: 'eval_reset',
        provider: 'tradesea',
        exact_rows: 1,
      })
    })

    it('refuses to bind transport after the deterministic payment tuple drifts', async () => {
      const captured = await captureResetWithExactPayment('crossed-payment')
      const batchId = 'it-reset-crossed-payment-batch'
      const filename = `${batchId}.csv`
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      await sql.query(
        `UPDATE payments
            SET authnet_trans_id = 'it-reset-crossed-payment-other-trans'
          WHERE id = $1`,
        [captured.paymentId],
      )

      await expect(resetPurchase.bindTradeseaResetBatch({
        intentId: captured.id,
        batchId,
        outgoingFileId: transport.outgoingFileId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: captured.resetPlanSha256,
        expectedCsvSha256: captured.resetPlanCsvSha256,
      })).rejects.toThrow(/could not reserve/i)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                intent.rithmic_batch_id,
                queue.status AS queue_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue ON queue.id = $2
          WHERE intent.id = $1`,
        [captured.id, batchId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'captured',
        rithmic_batch_id: null,
        queue_status: 'pending',
      })
    })

    it('refuses disputed money and stale submitted transport at bind admission', async () => {
      const captured = await captureResetWithExactPayment('blocked-bind')
      const batchId = 'it-reset-blocked-bind-batch'
      const filename = `${batchId}.csv`
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      const bind = () => resetPurchase.bindTradeseaResetBatch({
        intentId: captured.id,
        batchId,
        outgoingFileId: transport.outgoingFileId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: captured.resetPlanSha256,
        expectedCsvSha256: captured.resetPlanCsvSha256,
      })
      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET dispute_state = 'open',
                chargeback_family_id = 'it-reset-bind-dispute',
                chargeback_observed_at = NOW()
          WHERE id = $1`,
        [captured.id],
      )
      await expect(bind()).rejects.toThrow(/could not reserve/i)

      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET dispute_state = 'none',
                chargeback_family_id = NULL,
                chargeback_observed_at = NULL
          WHERE id = $1`,
        [captured.id],
      )
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET submitted_filename = 'already-submitted.csv',
                submitted_at = NOW()
          WHERE id = $1`,
        [batchId],
      )
      await expect(bind()).rejects.toThrow(/could not reserve/i)

      await expect(
        resetPurchase.getTradeseaResetPurchaseIntent(captured.id),
      ).resolves.toMatchObject({
        state: 'captured',
        rithmicBatchId: null,
      })
    })

    it('moves proven pre-SFTP bind failure into refund ownership with its payment', async () => {
      const prepared = await prepareResetRefundPending('prebind')
      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                intent.refund_required_at,
                intent.rithmic_batch_id,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toMatchObject({
        intent_state: 'refund_pending',
        rithmic_batch_id: null,
        payment_status: 'refund_pending',
      })
      expect(rows[0].refund_required_at).not.toBeNull()
    })

    it('serializes ordinary bind against pre-SFTP refund classification', async () => {
      const captured = await captureResetWithExactPayment('bind-race')
      const bindBatchId = 'it-reset-bind-race-live'
      const bindFilename = `${bindBatchId}.csv`
      const bindTransport = await createResetTransport({
        intent: captured,
        batchId: bindBatchId,
        filename: bindFilename,
      })
      const failedBatchId = 'it-reset-bind-race-failed'
      const failedFilename = `${failedBatchId}.csv`
      const failedTransport = await createResetTransport({
        intent: captured,
        batchId: failedBatchId,
        filename: failedFilename,
      })
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'failed',
                failed_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [failedBatchId],
      )
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'not_dispatched'
          WHERE id = $1`,
        [failedTransport.outgoingFileId],
      )

      const [bound, refunded] = await Promise.allSettled([
        resetPurchase.bindTradeseaResetBatch({
          intentId: captured.id,
          batchId: bindBatchId,
          outgoingFileId: bindTransport.outgoingFileId,
          filename: bindFilename,
          expectedSftpPath: bindTransport.expectedSftpPath,
          expectedPlanSha256: captured.resetPlanSha256,
          expectedCsvSha256: captured.resetPlanCsvSha256,
        }),
        resetPurchase.markTradeseaResetPreBindNotDispatched({
          intentId: captured.id,
          error: 'concurrent proven pre-dispatch failure',
          transportProof: {
            contract: 'rithmic_sftp_not_dispatched_v1',
            outgoingFileId: failedTransport.outgoingFileId,
            batchId: failedBatchId,
            filename: failedFilename,
            expectedSftpPath: failedTransport.expectedSftpPath,
            phase: 'prepare',
            renameAttempted: false,
          },
        }),
      ])

      const { rows } = await sql.query(
        `SELECT intent.state,
                intent.rithmic_batch_id,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [captured.id],
      )
      expect(['dispatching', 'refund_pending']).toContain(rows[0].state)
      if (rows[0].state === 'dispatching') {
        expect(bound.status).toBe('fulfilled')
        expect(refunded).toMatchObject({
          status: 'fulfilled',
          value: false,
        })
        expect(rows[0]).toMatchObject({
          rithmic_batch_id: bindBatchId,
          payment_status: 'captured',
        })
      } else {
        expect(bound.status).toBe('rejected')
        expect(refunded).toMatchObject({
          status: 'fulfilled',
          value: true,
        })
        expect(rows[0]).toMatchObject({
          rithmic_batch_id: null,
          payment_status: 'refund_pending',
        })
      }
    }, 30_000)

    it('requires the exact durable no-dispatch tuple before reopening a bound reset', async () => {
      const captured = await captureResetWithExactPayment('bound-recovery')
      const batchId = 'it-reset-bound-recovery-batch'
      const filename = `${batchId}.csv`
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      await resetPurchase.bindTradeseaResetBatch({
        intentId: captured.id,
        batchId,
        outgoingFileId: transport.outgoingFileId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: captured.resetPlanSha256,
        expectedCsvSha256: captured.resetPlanCsvSha256,
      })
      const error = '💥'.repeat(1_200)
      const transportProof = {
        contract: 'rithmic_sftp_not_dispatched_v1' as const,
        outgoingFileId: transport.outgoingFileId,
        batchId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        phase: 'upload' as const,
        renameAttempted: false as const,
      }

      await expect(
        resetPurchase.markTradeseaResetBatchNotDispatched({
          intentId: captured.id,
          transportProof,
          error,
        }),
      ).resolves.toBeNull()
      await expect(
        resetPurchase.markTradeseaResetBatchNotDispatched({
          intentId: captured.id,
          transportProof: {
            ...transportProof,
            phase: 'rename' as any,
          },
          error,
        }),
      ).resolves.toBeNull()

      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'failed',
                failed_at = NOW(),
                submitted_filename = $2,
                last_error = $3,
                updated_at = NOW()
          WHERE id = $1`,
        [batchId, filename, error.slice(0, 1_000)],
      )
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'not_dispatched',
                last_error = $2
          WHERE id = $1`,
        [transport.outgoingFileId, error.slice(0, 500)],
      )
      await expect(
        resetPurchase.markTradeseaResetBatchNotDispatched({
          intentId: captured.id,
          transportProof,
          error,
        }),
      ).resolves.toBeNull()

      await sql.query(
        `UPDATE rithmic_batch_queue
            SET submitted_filename = NULL
          WHERE id = $1`,
        [batchId],
      )
      await expect(
        resetPurchase.markTradeseaResetBatchNotDispatched({
          intentId: captured.id,
          transportProof,
          error,
        }),
      ).resolves.toBe('vendor_retryable')

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                intent.rithmic_batch_id,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [captured.id],
      )
      expect(rows[0]).toEqual({
        intent_state: 'vendor_retryable',
        rithmic_batch_id: null,
        payment_status: 'captured',
      })
    })

    it('serializes bound recovery against a concurrent submitted stamp', async () => {
      const captured = await captureResetWithExactPayment(
        'bound-recovery-submit-race',
      )
      const batchId = 'it-reset-bound-recovery-submit-race-batch'
      const filename = `${batchId}.csv`
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      await resetPurchase.bindTradeseaResetBatch({
        intentId: captured.id,
        batchId,
        outgoingFileId: transport.outgoingFileId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: captured.resetPlanSha256,
        expectedCsvSha256: captured.resetPlanCsvSha256,
      })
      const error = 'transport failed before submitted evidence'
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET status = 'failed',
                failed_at = NOW(),
                last_error = $2,
                updated_at = NOW()
          WHERE id = $1`,
        [batchId, error],
      )
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = 'not_dispatched',
                last_error = $2
          WHERE id = $1`,
        [transport.outgoingFileId, error],
      )

      const [recovered, submitted] = await Promise.all([
        resetPurchase.markTradeseaResetBatchNotDispatched({
          intentId: captured.id,
          transportProof: {
            contract: 'rithmic_sftp_not_dispatched_v1',
            outgoingFileId: transport.outgoingFileId,
            batchId,
            filename,
            expectedSftpPath: transport.expectedSftpPath,
            phase: 'upload',
            renameAttempted: false,
          },
          error,
        }),
        resetPurchase.markTradeseaResetBatchSubmitted({
          intentId: captured.id,
          batchId,
          filename,
        }),
      ])
      const current =
        await resetPurchase.getTradeseaResetPurchaseIntent(captured.id)
      expect(current).not.toBeNull()
      expect(['vendor_retryable', 'vendor_submitted'])
        .toContain(current!.state)
      if (current!.state === 'vendor_submitted') {
        expect(submitted).toBe(true)
        expect(recovered).toBeNull()
        expect(current!.rithmicBatchId).toBe(batchId)
      } else {
        expect(submitted).toBe(false)
        expect(recovered).toBe('vendor_retryable')
        expect(current!.rithmicBatchId).toBeNull()
      }
    }, 30_000)

    it('admits one parallel reversal claim and never retries an issued call permit by age', async () => {
      const prepared = await prepareResetRefundPending('claim-race')
      const [left, right] = await Promise.all([
        resetRefund.claimTradeseaResetRefund({
          intentId: prepared.intentId,
          kind: 'refund',
          claimToken: 'refund-claim-left',
          claimedBy: 'integration-left',
          attemptId: 'tsrr0000000000000001',
        }),
        resetRefund.claimTradeseaResetRefund({
          intentId: prepared.intentId,
          kind: 'refund',
          claimToken: 'refund-claim-right',
          claimedBy: 'integration-right',
          attemptId: 'tsrr0000000000000002',
        }),
      ])
      const winner = [left, right].find(Boolean)!
      expect([left, right].filter(Boolean)).toHaveLength(1)

      await expireResetRefundClaimForTest(winner.id)
      await expect(
        resetRefund.abandonUnstartedTradeseaResetRefund({
          intentId: prepared.intentId,
          attemptId: winner.id,
          reason: 'worker stopped before the call permit',
          localResolutionId: 'it-local-no-call-permit',
        }),
      ).resolves.toBe(true)

      const replacement = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'refund-claim-replacement',
        claimedBy: 'integration-replacement',
        attemptId: 'tsrr0000000000000003',
      })
      expect(replacement).not.toBeNull()
      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET kind = 'void',
                parent_authnet_trans_id = 'crossed-parent',
                amount_cents = 1
          WHERE id = $1`,
        [replacement!.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: replacement!.id,
        claimToken: replacement!.claimToken,
        requestSha256: createHash('sha256')
          .update('exact refund request')
          .digest('hex'),
      })).resolves.toBe(true)
      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET lease_expires_at = NOW() - INTERVAL '1 hour'
          WHERE id = $1`,
        [replacement!.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
      await expect(
        resetRefund.abandonUnstartedTradeseaResetRefund({
          intentId: prepared.intentId,
          attemptId: replacement!.id,
          reason: 'age must not reopen an issued call permit',
          localResolutionId: 'it-invalid-age-reclaim',
        }),
      ).resolves.toBe(false)
      await expect(resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'refund-claim-forbidden',
        claimedBy: 'integration-forbidden',
        attemptId: 'tsrr0000000000000004',
      })).resolves.toBeNull()

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                payment.status AS payment_status,
                attempt.state AS attempt_state,
                attempt.request_started_at,
                COUNT(*) FILTER (
                  WHERE attempt.state IN (
                    'claimed',
                    'in_flight',
                    'submitted',
                    'unknown',
                    'needs_review'
                  )
                ) OVER ()::int AS live_attempts
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
           JOIN tradesea_reset_refund_attempts AS attempt
             ON attempt.id = intent.refund_attempt_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toMatchObject({
        intent_state: 'refunding',
        payment_status: 'refunding',
        attempt_state: 'in_flight',
        live_attempts: 1,
      })
      expect(rows[0].request_started_at).not.toBeNull()
    }, 30_000)

    describe('TradeSea Stage 4B-B3B1 strict request permit', () => {
      const readAttempt = async (attemptId: string) => {
        const { rows } = await sql.query(
          `SELECT *
             FROM tradesea_reset_refund_attempts
            WHERE id = $1`,
          [attemptId],
        )
        expect(rows).toHaveLength(1)
        return rows[0]
      }

      const prepareClaim = async (input: {
        suffix: string
        attemptId: string
        claimedBy: string
      }) => {
        const prepared = await prepareResetRefundPending(input.suffix)
        const attempt = await resetRefund.claimTradeseaResetRefund({
          intentId: prepared.intentId,
          kind: 'refund',
          claimToken: `${input.suffix}-claim`,
          claimedBy: input.claimedBy,
          attemptId: input.attemptId,
        })
        expect(attempt).not.toBeNull()
        if (!attempt) throw new Error('expected a claimed refund attempt')
        return {
          prepared,
          attempt,
          requestSha256: createHash('sha256')
            .update(`${input.suffix}-request`)
            .digest('hex'),
        }
      }

      it('refuses the wrong worker without mutating the claimed attempt', async () => {
        const claimedBy = 'integration-permit-owner'
        const fixture = await prepareClaim({
          suffix: 'permit-wrong-worker',
          attemptId: 'tsrr0000000000000030',
          claimedBy,
        })
        const before = await readAttempt(fixture.attempt.id)

        await expect(
          resetRefund.beginTradeseaResetRefundRequestPermit({
            intentId: fixture.prepared.intentId,
            attemptId: fixture.attempt.id,
            claimToken: fixture.attempt.claimToken,
            claimedBy: 'integration-permit-impostor',
            requestSha256: fixture.requestSha256,
            processorEnvironment: 'sandbox',
            kind: 'refund',
            parentTransactionId:
              fixture.prepared.parentAuthnetTransId,
            merchantReferenceId:
              fixture.prepared.merchantReferenceId,
            amountCents: fixture.prepared.amountCents,
            currency: 'usd',
          }),
        ).resolves.toBeNull()

        await expect(readAttempt(fixture.attempt.id)).resolves.toEqual(
          before,
        )
      })

      it('rejects processor-environment drift before mutating the claim', async () => {
        const claimedBy = 'integration-permit-environment'
        const fixture = await prepareClaim({
          suffix: 'permit-environment-drift',
          attemptId: 'tsrr0000000000000031',
          claimedBy,
        })
        const before = await readAttempt(fixture.attempt.id)

        process.env.AUTHNET_SANDBOX = 'false'
        try {
          await expect(
            resetRefund.beginTradeseaResetRefundRequestPermit({
              intentId: fixture.prepared.intentId,
              attemptId: fixture.attempt.id,
              claimToken: fixture.attempt.claimToken,
              claimedBy,
              requestSha256: fixture.requestSha256,
              processorEnvironment: 'sandbox',
              kind: 'refund',
              parentTransactionId:
                fixture.prepared.parentAuthnetTransId,
              merchantReferenceId:
                fixture.prepared.merchantReferenceId,
              amountCents: fixture.prepared.amountCents,
              currency: 'usd',
            }),
          ).rejects.toThrow(
            'configured Authorize.net environment does not match the prepared reversal',
          )
        } finally {
          process.env.AUTHNET_SANDBOX = 'true'
        }

        await expect(readAttempt(fixture.attempt.id)).resolves.toEqual(
          before,
        )
      })

      it('rejects padded authority before mutating the claimed attempt', async () => {
        const claimedBy = 'integration-permit-exact-input'
        const fixture = await prepareClaim({
          suffix: 'permit-padded-authority',
          attemptId: 'tsrr0000000000000034',
          claimedBy,
        })
        const before = await readAttempt(fixture.attempt.id)
        const exactInput = {
          intentId: fixture.prepared.intentId,
          attemptId: fixture.attempt.id,
          claimToken: fixture.attempt.claimToken,
          claimedBy,
          requestSha256: fixture.requestSha256,
          processorEnvironment: 'sandbox' as const,
          kind: 'refund' as const,
          parentTransactionId:
            fixture.prepared.parentAuthnetTransId,
          merchantReferenceId:
            fixture.prepared.merchantReferenceId,
          amountCents: fixture.prepared.amountCents,
          currency: 'usd' as const,
        }
        const paddedInputs = [
          { ...exactInput, intentId: ` ${exactInput.intentId}` },
          { ...exactInput, attemptId: `${exactInput.attemptId} ` },
          { ...exactInput, claimToken: ` ${exactInput.claimToken}` },
          { ...exactInput, claimedBy: `${exactInput.claimedBy} ` },
          {
            ...exactInput,
            requestSha256: ` ${exactInput.requestSha256}`,
          },
        ]

        for (const paddedInput of paddedInputs) {
          await expect(
            resetRefund.beginTradeseaResetRefundRequestPermit(
              paddedInput,
            ),
          ).rejects.toThrow()
        }
        await expect(readAttempt(fixture.attempt.id)).resolves.toEqual(
          before,
        )
      })

      it('rejects crossed prepared money authority before mutation', async () => {
        const claimedBy = 'integration-permit-plan-binding'
        const fixture = await prepareClaim({
          suffix: 'permit-crossed-plan',
          attemptId: 'tsrr0000000000000035',
          claimedBy,
        })
        const before = await readAttempt(fixture.attempt.id)
        const exactInput = {
          intentId: fixture.prepared.intentId,
          attemptId: fixture.attempt.id,
          claimToken: fixture.attempt.claimToken,
          claimedBy,
          requestSha256: fixture.requestSha256,
          processorEnvironment: 'sandbox' as const,
          kind: 'refund' as const,
          parentTransactionId:
            fixture.prepared.parentAuthnetTransId,
          merchantReferenceId:
            fixture.prepared.merchantReferenceId,
          amountCents: fixture.prepared.amountCents,
          currency: 'usd' as const,
        }
        const crossedInputs = [
          { ...exactInput, kind: 'void' as const },
          { ...exactInput, parentTransactionId: '60027744999' },
          {
            ...exactInput,
            merchantReferenceId: 'rsfedcba9876543210fe',
          },
          {
            ...exactInput,
            amountCents: exactInput.amountCents + 1,
          },
        ]

        for (const crossedInput of crossedInputs) {
          await expect(
            resetRefund.beginTradeseaResetRefundRequestPermit(
              crossedInput,
            ),
          ).resolves.toBeNull()
        }
        await expect(readAttempt(fixture.attempt.id)).resolves.toEqual(
          before,
        )
      })

      it('returns exact authority and transitions the request only once', async () => {
        const claimedBy = 'integration-permit-exact'
        const fixture = await prepareClaim({
          suffix: 'permit-exact-authority',
          attemptId: 'tsrr0000000000000032',
          claimedBy,
        })
        const input = {
          intentId: fixture.prepared.intentId,
          attemptId: fixture.attempt.id,
          claimToken: fixture.attempt.claimToken,
          claimedBy,
          requestSha256: fixture.requestSha256,
          processorEnvironment: 'sandbox' as const,
          kind: 'refund' as const,
          parentTransactionId:
            fixture.prepared.parentAuthnetTransId,
          merchantReferenceId:
            fixture.prepared.merchantReferenceId,
          amountCents: fixture.prepared.amountCents,
          currency: 'usd' as const,
        }

        const permit =
          await resetRefund.beginTradeseaResetRefundRequestPermit(input)
        expect(permit).toMatchObject({
          intentId: fixture.prepared.intentId,
          attemptId: fixture.attempt.id,
          kind: 'refund',
          processorEnvironment: 'sandbox',
          parentTransactionId:
            fixture.prepared.parentAuthnetTransId,
          merchantReferenceId:
            fixture.prepared.merchantReferenceId,
          amountCents: fixture.prepared.amountCents,
          currency: 'usd',
          requestSha256: fixture.requestSha256,
          claimedBy,
        })
        expect(permit?.startedAt).toEqual(expect.any(String))

        const afterFirstStart = await readAttempt(fixture.attempt.id)
        expect(afterFirstStart).toMatchObject({
          state: 'in_flight',
          processor_environment: 'sandbox',
          request_sha256: fixture.requestSha256,
          claimed_by: claimedBy,
        })
        expect(afterFirstStart.request_started_at).not.toBeNull()

        await expect(
          resetRefund.beginTradeseaResetRefundRequestPermit(input),
        ).resolves.toBeNull()
        await expect(readAttempt(fixture.attempt.id)).resolves.toEqual(
          afterFirstStart,
        )
      })

      it('issues exactly one permit under concurrent identical starts', async () => {
        const claimedBy = 'integration-permit-concurrent'
        const fixture = await prepareClaim({
          suffix: 'permit-concurrent-start',
          attemptId: 'tsrr0000000000000033',
          claimedBy,
        })
        const input = {
          intentId: fixture.prepared.intentId,
          attemptId: fixture.attempt.id,
          claimToken: fixture.attempt.claimToken,
          claimedBy,
          requestSha256: fixture.requestSha256,
          processorEnvironment: 'sandbox' as const,
          kind: 'refund' as const,
          parentTransactionId:
            fixture.prepared.parentAuthnetTransId,
          merchantReferenceId:
            fixture.prepared.merchantReferenceId,
          amountCents: fixture.prepared.amountCents,
          currency: 'usd' as const,
        }

        const permits = await Promise.all([
          resetRefund.beginTradeseaResetRefundRequestPermit(input),
          resetRefund.beginTradeseaResetRefundRequestPermit(input),
        ])
        expect(permits.filter(Boolean)).toHaveLength(1)
        expect(permits.filter(permit => permit === null)).toHaveLength(1)

        const { rows } = await sql.query(
          `SELECT COUNT(*) FILTER (
                    WHERE request_started_at IS NOT NULL
                  )::int AS request_started,
                  COUNT(*) FILTER (
                    WHERE state = 'in_flight'
                  )::int AS in_flight
             FROM tradesea_reset_refund_attempts
            WHERE intent_id = $1`,
          [fixture.prepared.intentId],
        )
        expect(rows[0]).toEqual({
          request_started: 1,
          in_flight: 1,
        })
      }, 30_000)
    })

    it('rejects an unowned attempt insert without consuming its ordinal', async () => {
      const prepared = await prepareResetRefundPending('orphan-attempt')
      await expect(sql.query(
        `INSERT INTO tradesea_reset_refund_attempts (
           id,
           intent_id,
           ordinal,
           kind,
           state,
           parent_authnet_trans_id,
           amount_cents,
           currency,
           claim_token,
           claimed_by,
           lease_expires_at
         )
         VALUES (
           'tsrr0000000000000010',
           $1,
           1,
           'refund',
           'claimed',
           $2,
           $3,
           'usd',
           'direct-orphan-claim',
           'integration-orphan',
           NOW() + INTERVAL '2 minutes'
         )`,
        [
          prepared.intentId,
          prepared.parentAuthnetTransId,
          prepared.amountCents,
        ],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_chain',
      })

      const claimed = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'owned-claim-after-orphan',
        claimedBy: 'integration-owned',
        attemptId: 'tsrr0000000000000011',
      })
      expect(claimed).toMatchObject({
        ordinal: 1,
        state: 'claimed',
      })
    })

    it('does not let a pre-request observation consume the real event keys', async () => {
      const prepared = await prepareResetRefundPending(
        'pre-request-observation',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'pre-request-observation-claim',
        claimedBy: 'integration-pre-request-observation',
        attemptId: 'tsrr0000000000000012',
      })
      expect(attempt).not.toBeNull()

      const sourceEventId = 'sandbox:it-pre-request-event'
      const transactionId = authnetTransactionIdFor(
        'it-pre-request-child',
      )
      const payloadSha256 = createHash('sha256')
        .update('pre-request terminal evidence')
        .digest('hex')
      const observationId = deriveAuthnetReversalObservationId({
        source: 'authnet_reporting',
        sourceEventId,
        transactionId,
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        payloadSha256,
      })
      await expect(sql.query(
        `INSERT INTO tradesea_reset_processor_observations (
           id,
           intent_id,
           attempt_id,
           source,
           processor_environment,
           candidate_id,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         VALUES (
           $1,
           $2,
           $3,
           'authnet_reporting',
           'sandbox',
           $9,
           $4,
           'authnet.reporting.refund.settled',
           $5,
           $6,
           $3,
           'refundTransaction',
           'refundSettledSuccessfully',
           $7,
           'usd',
           $8,
           '{}'::jsonb,
           NOW()
         )`,
        [
          observationId,
          prepared.intentId,
          attempt!.id,
          sourceEventId,
          transactionId,
          prepared.parentAuthnetTransId,
          prepared.amountCents,
          payloadSha256,
          `ancand_${'f'.repeat(64)}`,
        ],
      )).rejects.toMatchObject({
        constraint:
          'ck_tradesea_reset_processor_observation_admission',
      })
      const beforeBegin = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM tradesea_reset_processor_observations
          WHERE source = 'authnet_reporting'
            AND (
              source_event_id = $1
              OR transaction_id = $2
            )`,
        [sourceEventId, transactionId],
      )
      expect(beforeBegin.rows[0].count).toBe(0)

      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('pre-request exact refund request')
          .digest('hex'),
      })).resolves.toBe(true)
      await expect(resetRefund.settleTradeseaResetRefundObservation({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        observation: {
          id: observationId,
          processorEnvironment: 'sandbox',
          source: 'authnet_reporting',
          sourceEventId,
          eventType: 'authnet.reporting.refund.settled',
          transactionId,
          parentTransactionId: prepared.parentAuthnetTransId,
          merchantReferenceId: attempt!.id,
          transactionType: 'refundTransaction',
          transactionStatus: 'refundSettledSuccessfully',
          amountCents: prepared.amountCents,
          currency: 'usd',
          payloadSha256,
          evidence: {},
          sourceObservedAt: new Date().toISOString(),
        },
      })).resolves.toBe('refunded')
    })

    it('durably converges parallel evidence and preserves processor microseconds', async () => {
      const prepared = await prepareResetRefundPending(
        'durable-evidence-convergence',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'durable-evidence-claim',
        claimedBy: 'integration-durable-evidence',
        attemptId: 'tsrr0000000000000015',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('durable evidence request')
          .digest('hex'),
      })).resolves.toBe(true)

      const sourceObservedAt = new Date(Date.now() + 1_000)
        .toISOString()
        .replace(/\.\d{3}Z$/, '.456789Z')
      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:durable-evidence-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'durable-evidence-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('durable evidence projection')
          .digest('hex'),
        evidence: {},
        sourceObservedAt,
      })

      const parallelIngestionCount = 16
      const results = await Promise.all(Array.from(
        { length: parallelIngestionCount },
        () =>
          resetRefund.ingestTradeseaResetProcessorObservation(observation),
      ))
      expect(results.filter(
        result => result.disposition === 'settled',
      )).toHaveLength(1)
      expect(results.filter(
        result => result.disposition === 'replayed',
      )).toHaveLength(parallelIngestionCount - 1)
      expect(results.every(
        result =>
          result.disposition !== 'quarantined'
          && result.state === 'refunded',
      )).toBe(true)

      const { rows } = await sql.query(
        `SELECT attempt.processor_environment,
                COUNT(DISTINCT candidate.id)::int AS candidate_count,
                COUNT(DISTINCT claim.candidate_id)::int AS claim_count,
                (
                  SELECT COUNT(*)::int
                    FROM tradesea_reset_processor_transaction_claims
                ) AS transaction_family_count,
                COUNT(DISTINCT outcome.id)::int AS outcome_count,
                COUNT(DISTINCT observation.id)::int AS observation_count,
                TO_CHAR(
                  MAX(observation.source_observed_at) AT TIME ZONE 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                ) AS observed_at
           FROM tradesea_reset_refund_attempts AS attempt
           LEFT JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           LEFT JOIN tradesea_reset_processor_identity_claims AS claim
             ON claim.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.processor_environment`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        processor_environment: 'sandbox',
        candidate_count: 1,
        claim_count: 1,
        transaction_family_count: 1,
        outcome_count: 1,
        observation_count: 1,
        observed_at: sourceObservedAt,
      })
      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET processor_environment = 'production'
          WHERE id = $1`,
        [attempt!.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
    }, 30_000)

    it('quarantines late-arriving evidence whose processor time predates the request', async () => {
      const prepared = await prepareResetRefundPending(
        'processor-time-before-request',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'processor-time-before-request-claim',
        claimedBy: 'integration-processor-time-before-request',
        attemptId: 'tsrr000000000000001b',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('processor time request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:processor-time-before-request',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'processor-time-before-request-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('processor time before request evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: '2026-07-20T00:00:00Z',
      })
      const result =
        await resetRefund.ingestTradeseaResetProcessorObservation(
          observation,
        )
      expect(result).toMatchObject({
        disposition: 'quarantined',
        reason: 'observation_before_request',
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(observation),
      ).resolves.toEqual(result)

      const { rows } = await sql.query(
        `SELECT attempt.state AS attempt_state,
                intent.state AS intent_state,
                payment.status AS payment_status,
                outcome.disposition,
                outcome.reason_code,
                candidate.source_observed_at <
                  DATE_TRUNC('second', attempt.request_started_at)
                  AS processor_time_is_earlier
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = attempt.intent_id
           JOIN payments AS payment
             ON payment.id = intent.payment_id
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
          WHERE attempt.id = $1`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        attempt_state: 'needs_review',
        intent_state: 'refund_review',
        payment_status: 'refund_review',
        disposition: 'quarantined',
        reason_code: 'observation_before_request',
        processor_time_is_earlier: true,
      })
    }, 30_000)

    it('never admits a candidate durably received before the call permit', async () => {
      const prepared = await prepareResetRefundPending(
        'prepermit-candidate',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'candidate-received-before-request-claim',
        claimedBy: 'integration-candidate-received-before-request',
        attemptId: 'tsrr0000000000000020',
      })
      expect(attempt).not.toBeNull()

      const sourceEventId =
        'sandbox:candidate-received-before-request'
      const transactionId = authnetTransactionIdFor(
        'candidate-received-before-request-child',
      )
      const payloadSha256 = createHash('sha256')
        .update('candidate received before request evidence')
        .digest('hex')
      const normalizedObservationId =
        deriveAuthnetReversalObservationId({
          source: 'authnet_reporting',
          sourceEventId,
          transactionId,
          parentTransactionId: prepared.parentAuthnetTransId,
          merchantReferenceId: attempt!.id,
          payloadSha256,
        })
      const candidateSha256 = createHash('sha256')
        .update('durable pre-permit candidate fixture')
        .digest('hex')
      const candidateId = `ancand_${candidateSha256}`
      await sql.query(
        `INSERT INTO tradesea_reset_processor_candidates (
           id,
           candidate_sha256,
           normalized_observation_id,
           processor_environment,
           source,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         VALUES (
           $1, $2, $3, 'sandbox', 'authnet_reporting', $4,
           'authnet.reporting.refund.settled', $5, $6, $7,
           'refundTransaction', 'refundSettledSuccessfully',
           $8, 'usd', $9, '{}'::jsonb, $10::timestamptz
         )`,
        [
          candidateId,
          candidateSha256,
          normalizedObservationId,
          sourceEventId,
          transactionId,
          prepared.parentAuthnetTransId,
          attempt!.id,
          prepared.amountCents,
          payloadSha256,
          new Date(Date.now() + 60_000).toISOString(),
        ],
      )
      await sql.query(
        `INSERT INTO tradesea_reset_processor_identity_claims (
           candidate_id,
           normalized_observation_id,
           processor_environment,
           source,
           source_event_id,
           transaction_id
         )
         VALUES (
           $1, $2, 'sandbox', 'authnet_reporting', $3, $4
         )`,
        [
          candidateId,
          normalizedObservationId,
          sourceEventId,
          transactionId,
        ],
      )
      await sql.query(
        `INSERT INTO tradesea_reset_processor_transaction_claims (
           processor_environment,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           first_candidate_id
         )
         VALUES (
           'sandbox', $1, $2, $3, 'refundTransaction',
           'refundSettledSuccessfully', $4, 'usd', $5
         )`,
        [
          transactionId,
          prepared.parentAuthnetTransId,
          attempt!.id,
          prepared.amountCents,
          candidateId,
        ],
      )
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('request after durable pre-permit candidate')
          .digest('hex'),
      })).resolves.toBe(true)

      const reduced = await sql.query(
        `SELECT *
           FROM reduce_tradesea_reset_processor_candidate($1)`,
        [candidateId],
      )
      expect(reduced.rows[0]).toMatchObject({
        disposition: 'quarantined',
        reason_code: 'observation_before_request',
      })
      const { rows } = await sql.query(
        `SELECT candidate.received_at < attempt.request_started_at
                  AS received_before_request,
                candidate.source_observed_at >
                  attempt.request_started_at AS processor_clock_is_future,
                outcome.disposition,
                outcome.reason_code,
                COUNT(observation.id)::int AS observations
           FROM tradesea_reset_processor_candidates AS candidate
           JOIN tradesea_reset_refund_attempts AS attempt
             ON attempt.id = candidate.merchant_reference_id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE candidate.id = $1
          GROUP BY candidate.received_at,
                   candidate.source_observed_at,
                   attempt.request_started_at,
                   outcome.disposition,
                   outcome.reason_code`,
        [candidateId],
      )
      expect(rows[0]).toEqual({
        received_before_request: true,
        processor_clock_is_future: true,
        disposition: 'quarantined',
        reason_code: 'observation_before_request',
        observations: 0,
      })
    }, 30_000)

    it('reconciles against the attempt-bound environment after a config flip', async () => {
      const prepared = await prepareResetRefundPending(
        'attempt-bound-environment',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'attempt-bound-environment-claim',
        claimedBy: 'integration-attempt-bound-environment',
        attemptId: 'tsrr000000000000001c',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('sandbox request before config flip')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:attempt-bound-environment',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'attempt-bound-environment-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('sandbox evidence after config flip')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })

      process.env.AUTHNET_SANDBOX = 'false'
      try {
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            observation,
          ),
        ).resolves.toMatchObject({
          disposition: 'settled',
          state: 'refunded',
        })
        const crossedEnvironment = canonicalObservation({
          ...observation,
          processorEnvironment: 'production' as const,
          sourceEventId:
            'production:attempt-bound-environment-crossed',
          transactionId: authnetTransactionIdFor(
            'attempt-bound-environment-crossed-child',
          ),
          payloadSha256: createHash('sha256')
            .update('crossed production evidence')
            .digest('hex'),
        })
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            crossedEnvironment,
          ),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'processor_environment_mismatch',
        })
      } finally {
        process.env.AUTHNET_SANDBOX = 'true'
      }

      const { rows } = await sql.query(
        `SELECT processor_environment, state
           FROM tradesea_reset_refund_attempts
          WHERE id = $1`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        processor_environment: 'sandbox',
        state: 'succeeded',
      })
    }, 30_000)

    it('atomically settles before a concurrent response recorder can cross the accepted outcome', async () => {
      const prepared = await prepareResetRefundPending(
        'atomic-outcome-materialization',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'atomic-outcome-materialization-claim',
        claimedBy: 'integration-atomic-outcome-materialization',
        attemptId: 'tsrr000000000000001e',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('atomic outcome request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:atomic-outcome-materialization',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'atomic-outcome-materialization-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('atomic outcome materialization evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })
      const crossedResponseTransId = authnetTransactionIdFor(
        'atomic-outcome-crossed-response',
      )
      expect(crossedResponseTransId).not.toBe(observation.transactionId)

      await sql.query(
        `CREATE OR REPLACE FUNCTION
           test_pause_tradesea_processor_outcome()
         RETURNS TRIGGER
         LANGUAGE plpgsql
         AS $$
         BEGIN
           PERFORM pg_sleep(0.35);
           RETURN NEW;
         END
         $$;
         DROP TRIGGER IF EXISTS
           trg_test_pause_tradesea_processor_outcome
           ON tradesea_reset_processor_candidate_outcomes;
         CREATE TRIGGER
           trg_test_pause_tradesea_processor_outcome
         AFTER INSERT
         ON tradesea_reset_processor_candidate_outcomes
         FOR EACH ROW
         EXECUTE FUNCTION test_pause_tradesea_processor_outcome()`,
      )

      const ingestion =
        resetRefund.ingestTradeseaResetProcessorObservation(observation)
      try {
        let reducerIsPaused = false
        for (let poll = 0; poll < 100; poll++) {
          const activity = await sql.query(
            `SELECT EXISTS (
               SELECT 1
                 FROM pg_stat_activity
                WHERE datname = current_database()
                  AND pid <> pg_backend_pid()
                  AND wait_event = 'PgSleep'
                  AND query LIKE
                    '%reduce_tradesea_reset_processor_candidate%'
             ) AS paused`,
          )
          if (activity.rows[0].paused === true) {
            reducerIsPaused = true
            break
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        expect(reducerIsPaused).toBe(true)

        const [ingested, responseRecorded] = await Promise.all([
          ingestion,
          resetRefund.recordTradeseaResetRefundSubmitted({
            intentId: prepared.intentId,
            attemptId: attempt!.id,
            responseTransId: crossedResponseTransId,
            responseCode: '1',
            responseSha256: createHash('sha256')
              .update('crossed response evidence')
              .digest('hex'),
          }),
        ])
        expect(ingested).toMatchObject({
          disposition: 'settled',
          state: 'refunded',
        })
        expect(responseRecorded).toBe(false)
      } finally {
        await Promise.allSettled([ingestion])
        await sql.query(
          `DROP TRIGGER IF EXISTS
             trg_test_pause_tradesea_processor_outcome
             ON tradesea_reset_processor_candidate_outcomes;
           DROP FUNCTION IF EXISTS
             test_pause_tradesea_processor_outcome()`,
        )
      }

      const { rows } = await sql.query(
        `SELECT attempt.state,
                attempt.response_trans_id,
                outcome.disposition,
                outcome.reason_code,
                COUNT(observation.id)::int AS observations
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.state,
                   attempt.response_trans_id,
                   outcome.disposition,
                   outcome.reason_code`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        state: 'succeeded',
        response_trans_id: null,
        disposition: 'accepted',
        reason_code: 'exact_attempt_match',
        observations: 1,
      })
    }, 30_000)

    it('fresh-classifies a response that commits while the reducer waits for ownership locks', async () => {
      const prepared = await prepareResetRefundPending(
        'response-wins',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'response-wins-atomic-classification-claim',
        claimedBy: 'integration-response-wins-atomic-classification',
        attemptId: 'tsrr000000000000001f',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('response wins request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:response-wins-atomic-classification',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'response-wins-observation-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('response wins observation evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })
      const responseTransId = authnetTransactionIdFor(
        'response-wins-submitted-child',
      )
      expect(responseTransId).not.toBe(observation.transactionId)

      const blocker = await localPostgresPool!.connect()
      let blockerCommitted = false
      let ingestion:
        ReturnType<
          typeof resetRefund.ingestTradeseaResetProcessorObservation
        > | null = null
      try {
        await blocker.query('BEGIN')
        await blocker.query(
          `SELECT attempt.id
             FROM tradesea_reset_refund_attempts AS attempt
             JOIN tradesea_reset_purchase_intents AS intent
               ON intent.id = attempt.intent_id
             JOIN payments AS payment
               ON payment.id = intent.payment_id
            WHERE attempt.id = $1
            FOR UPDATE OF attempt, intent, payment`,
          [attempt!.id],
        )
        await blocker.query(
          `UPDATE tradesea_reset_refund_attempts
              SET state = 'submitted',
                  response_trans_id = $2,
                  response_code = '1',
                  response_sha256 = $3,
                  submitted_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1`,
          [
            attempt!.id,
            responseTransId,
            createHash('sha256')
              .update('response wins submitted evidence')
              .digest('hex'),
          ],
        )

        ingestion =
          resetRefund.ingestTradeseaResetProcessorObservation(
            observation,
          )
        let reducerIsLockBlocked = false
        for (let poll = 0; poll < 100; poll++) {
          const activity = await sql.query(
            `SELECT EXISTS (
               SELECT 1
                 FROM pg_stat_activity
                WHERE datname = current_database()
                  AND pid <> pg_backend_pid()
                  AND wait_event_type = 'Lock'
                  AND query LIKE
                    '%reduce_tradesea_reset_processor_candidate%'
             ) AS blocked`,
          )
          if (activity.rows[0].blocked === true) {
            reducerIsLockBlocked = true
            break
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        expect(reducerIsLockBlocked).toBe(true)
        await blocker.query('COMMIT')
        blockerCommitted = true

        await expect(ingestion).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'response_transaction_mismatch',
        })
      } finally {
        if (!blockerCommitted) {
          await blocker.query('ROLLBACK').catch(() => {})
        }
        if (ingestion) {
          await Promise.allSettled([ingestion])
        }
        blocker.release()
      }

      const { rows } = await sql.query(
        `SELECT attempt.state,
                attempt.response_trans_id,
                intent.state AS intent_state,
                payment.status AS payment_status,
                outcome.disposition,
                outcome.reason_code,
                COUNT(observation.id)::int AS observations
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = attempt.intent_id
           JOIN payments AS payment
             ON payment.id = intent.payment_id
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.state,
                   attempt.response_trans_id,
                   intent.state,
                   payment.status,
                   outcome.disposition,
                   outcome.reason_code`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        state: 'needs_review',
        response_trans_id: responseTransId,
        intent_state: 'refund_review',
        payment_status: 'refund_review',
        disposition: 'quarantined',
        reason_code: 'response_transaction_mismatch',
        observations: 0,
      })
    }, 30_000)

    it('rolls back an accepted outcome when observation materialization fails', async () => {
      const prepared = await prepareResetRefundPending(
        'materialization-rollback',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'materialization-rollback-claim',
        claimedBy: 'integration-materialization-rollback',
        attemptId: 'tsrr0000000000000021',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('materialization rollback request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:materialization-rollback',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'materialization-rollback-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('materialization rollback evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })
      await sql.query(
        `CREATE OR REPLACE FUNCTION
           test_reject_tradesea_processor_observation()
         RETURNS TRIGGER
         LANGUAGE plpgsql
         AS $$
         BEGIN
           IF NEW.attempt_id = 'tsrr0000000000000021' THEN
             RAISE EXCEPTION 'test observation materialization failure'
               USING ERRCODE = '55000';
           END IF;
           RETURN NEW;
         END
         $$;
         DROP TRIGGER IF EXISTS
           trg_test_reject_tradesea_processor_observation
           ON tradesea_reset_processor_observations;
         CREATE TRIGGER
           trg_test_reject_tradesea_processor_observation
         BEFORE INSERT
         ON tradesea_reset_processor_observations
         FOR EACH ROW
         EXECUTE FUNCTION test_reject_tradesea_processor_observation()`,
      )
      try {
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            observation,
          ),
        ).rejects.toThrow('test observation materialization failure')
      } finally {
        await sql.query(
          `DROP TRIGGER IF EXISTS
             trg_test_reject_tradesea_processor_observation
             ON tradesea_reset_processor_observations;
           DROP FUNCTION IF EXISTS
             test_reject_tradesea_processor_observation()`,
        )
      }

      const beforeRetry = await sql.query(
        `SELECT attempt.state,
                (SELECT COUNT(*)::int
                   FROM tradesea_reset_processor_candidates
                  WHERE merchant_reference_id = $1) AS candidates,
                (SELECT COUNT(*)::int
                   FROM tradesea_reset_processor_identity_claims AS claim
                   JOIN tradesea_reset_processor_candidates AS candidate
                     ON candidate.id = claim.candidate_id
                  WHERE candidate.merchant_reference_id = $1) AS claims,
                (SELECT COUNT(*)::int
                   FROM tradesea_reset_processor_candidate_outcomes AS outcome
                   JOIN tradesea_reset_processor_candidates AS candidate
                     ON candidate.id = outcome.candidate_id
                  WHERE candidate.merchant_reference_id = $1) AS outcomes,
                (SELECT COUNT(*)::int
                   FROM tradesea_reset_processor_observations
                  WHERE attempt_id = $1) AS observations
           FROM tradesea_reset_refund_attempts AS attempt
          WHERE attempt.id = $1`,
        [attempt!.id],
      )
      expect(beforeRetry.rows[0]).toEqual({
        state: 'in_flight',
        candidates: 1,
        claims: 1,
        outcomes: 0,
        observations: 0,
      })

      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(observation),
      ).resolves.toMatchObject({
        disposition: 'settled',
        state: 'refunded',
      })
    }, 30_000)

    it('quarantines source-event and transaction collisions without dropping either candidate', async () => {
      const prepared = await prepareResetRefundPending(
        'durable-evidence-collisions',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'durable-collision-claim',
        claimedBy: 'integration-durable-collision',
        attemptId: 'tsrr0000000000000016',
      })
      expect(attempt).not.toBeNull()
      await resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('durable collision request')
          .digest('hex'),
      })

      const transactionId = authnetTransactionIdFor(
        'durable-collision-first-child',
      )
      const first = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:durable-collision-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId,
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('durable collision first')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(first),
      ).resolves.toMatchObject({
        disposition: 'settled',
        state: 'refunded',
      })

      const crossedEvent = canonicalObservation({
        ...first,
        transactionId: authnetTransactionIdFor(
          'durable-collision-second-child',
        ),
        payloadSha256: createHash('sha256')
          .update('durable collision crossed event')
          .digest('hex'),
      })
      const eventCollision =
        await resetRefund.ingestTradeseaResetProcessorObservation(
          crossedEvent,
        )
      expect(eventCollision).toMatchObject({
        disposition: 'quarantined',
        reason: 'source_event_collision',
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(crossedEvent),
      ).resolves.toEqual(eventCollision)

      const crossedTransaction = canonicalObservation({
        ...first,
        sourceEventId: 'sandbox:durable-collision-other-event',
        payloadSha256: createHash('sha256')
          .update('durable collision crossed transaction')
          .digest('hex'),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(
          crossedTransaction,
        ),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'transaction_collision',
      })

      const { rows } = await sql.query(
        `SELECT
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidates) AS candidates,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidate_outcomes
             WHERE disposition = 'accepted') AS accepted,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidate_outcomes
             WHERE disposition = 'quarantined') AS quarantined,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_identity_claims) AS claims,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_transaction_claims)
                AS transaction_families,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_observations) AS observations`,
      )
      expect(rows[0]).toEqual({
        candidates: 3,
        accepted: 1,
        quarantined: 2,
        claims: 1,
        transaction_families: 1,
        observations: 1,
      })
    }, 30_000)

    it('serializes competing signed candidates into one accept and one quarantine', async () => {
      const prepared = await prepareResetRefundPending(
        'parallel-candidate-collision',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'parallel-candidate-claim',
        claimedBy: 'integration-parallel-candidate',
        attemptId: 'tsrr000000000000001a',
      })
      expect(attempt).not.toBeNull()
      await resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('parallel candidate request')
          .digest('hex'),
      })

      const candidate = (suffix: string) => canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:parallel-candidate-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          `parallel-candidate-${suffix}`,
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update(`parallel candidate ${suffix}`)
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      const results = await Promise.all([
        resetRefund.ingestTradeseaResetProcessorObservation(
          candidate('left'),
        ),
        resetRefund.ingestTradeseaResetProcessorObservation(
          candidate('right'),
        ),
      ])
      expect(results.map(result => result.disposition).sort()).toEqual([
        'quarantined',
        'settled',
      ])
      const quarantined = results.find(
        result => result.disposition === 'quarantined',
      )
      expect(quarantined).toMatchObject({
        reason: 'source_event_collision',
      })

      const { rows } = await sql.query(
        `SELECT disposition, COUNT(*)::int AS count
           FROM tradesea_reset_processor_candidate_outcomes
          GROUP BY disposition
          ORDER BY disposition`,
      )
      expect(rows).toEqual([
        { disposition: 'accepted', count: 1 },
        { disposition: 'quarantined', count: 1 },
      ])
      const claims = await sql.query(
        `SELECT
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_identity_claims) AS identities,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_transaction_claims)
                AS transaction_families`,
      )
      expect(claims.rows[0]).toEqual({
        identities: 1,
        transaction_families: 1,
      })
    }, 30_000)

    it('keeps unknown and pre-request candidates quarantined forever and immutable', async () => {
      const unknown = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:unknown-attempt-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor('unknown-attempt-child'),
        parentTransactionId: authnetTransactionIdFor(
          'unknown-attempt-parent',
        ),
        merchantReferenceId: 'tsrrbbbbbbbbbbbbbbbb',
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: 7_140,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('unknown attempt evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(unknown),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'attempt_not_found',
      })

      const prepared = await prepareResetRefundPending(
        'durable-pre-request-candidate',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'durable-pre-request-claim',
        claimedBy: 'integration-durable-pre-request',
        attemptId: 'tsrr0000000000000017',
      })
      expect(attempt).not.toBeNull()
      const preRequest = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:durable-pre-request-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'durable-pre-request-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('durable pre-request evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      const quarantined =
        await resetRefund.ingestTradeseaResetProcessorObservation(
          preRequest,
        )
      expect(quarantined).toMatchObject({
        disposition: 'quarantined',
        reason: 'request_not_issued',
      })
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('request after quarantined evidence')
          .digest('hex'),
      })).resolves.toBe(true)
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(preRequest),
      ).resolves.toEqual(quarantined)

      const candidateId = quarantined.candidateId
      await expect(sql.query(
        `UPDATE tradesea_reset_processor_candidates
            SET event_type = 'fabricated'
          WHERE id = $1`,
        [candidateId],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `DELETE FROM tradesea_reset_processor_candidate_outcomes
          WHERE candidate_id = $1`,
        [candidateId],
      )).rejects.toThrow(/append-only/i)
      const count = await sql.query(
        `SELECT
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_observations) AS observations,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidate_outcomes
             WHERE disposition = 'quarantined') AS quarantined`,
      )
      expect(count.rows[0]).toEqual({
        observations: 0,
        quarantined: 2,
      })
    }, 30_000)

    it('quarantines nullable payment drift without mutating an unowned payment', async () => {
      const prepared = await prepareResetRefundPending(
        'nullable-payment-ownership',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'nullable-payment-ownership-claim',
        claimedBy: 'integration-nullable-payment-ownership',
        attemptId: 'tsrr000000000000001d',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('nullable payment ownership request')
          .digest('hex'),
      })).resolves.toBe(true)
      await sql.query(
        `UPDATE payments
            SET authnet_ref_id = NULL,
                authnet_trans_id = NULL
          WHERE id = $1`,
        [prepared.paymentId],
      )

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:nullable-payment-ownership',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'nullable-payment-ownership-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('nullable payment ownership evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(observation),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'payment_ownership_mismatch',
      })

      const { rows } = await sql.query(
        `SELECT attempt.state AS attempt_state,
                intent.state AS intent_state,
                payment.status AS payment_status,
                payment.authnet_ref_id,
                payment.authnet_trans_id,
                outcome.disposition,
                outcome.reason_code,
                COUNT(observation.id)::int AS observations
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = attempt.intent_id
           JOIN payments AS payment
             ON payment.id = intent.payment_id
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.state,
                   intent.state,
                   payment.status,
                   payment.authnet_ref_id,
                   payment.authnet_trans_id,
                   outcome.disposition,
                   outcome.reason_code`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        attempt_state: 'in_flight',
        intent_state: 'refunding',
        payment_status: 'refunding',
        authnet_ref_id: null,
        authnet_trans_id: null,
        disposition: 'quarantined',
        reason_code: 'payment_ownership_mismatch',
        observations: 0,
      })
    }, 30_000)

    it('keeps quarantine durable when containment fails and converges it on replay', async () => {
      const prepared = await prepareResetRefundPending(
        'containment-replay',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'containment-replay-claim',
        claimedBy: 'integration-containment-replay',
        attemptId: 'tsrr0000000000000022',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('containment replay request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:containment-replay',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'containment-replay-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents + 1,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('containment replay evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date(Date.now() + 1_000).toISOString(),
      })
      await sql.query(
        `CREATE OR REPLACE FUNCTION
           test_reject_tradesea_quarantine_containment()
         RETURNS TRIGGER
         LANGUAGE plpgsql
         AS $$
         BEGIN
           IF NEW.id = 'tsrr0000000000000022'
              AND NEW.state = 'needs_review' THEN
             RAISE EXCEPTION 'test containment failure'
               USING ERRCODE = '55000';
           END IF;
           RETURN NEW;
         END
         $$;
         DROP TRIGGER IF EXISTS
           trg_test_reject_tradesea_quarantine_containment
           ON tradesea_reset_refund_attempts;
         CREATE TRIGGER
           trg_test_reject_tradesea_quarantine_containment
         BEFORE UPDATE
         ON tradesea_reset_refund_attempts
         FOR EACH ROW
         EXECUTE FUNCTION
           test_reject_tradesea_quarantine_containment()`,
      )

      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      let firstResult:
        Awaited<
          ReturnType<
            typeof resetRefund.ingestTradeseaResetProcessorObservation
          >
        > | null = null
      try {
        firstResult =
          await resetRefund.ingestTradeseaResetProcessorObservation(
            observation,
          )
        expect(firstResult).toMatchObject({
          disposition: 'quarantined',
          reason: 'amount_mismatch',
        })
        expect(errorSpy).toHaveBeenCalledWith(
          '[tradesea-reset-refund] durable quarantine containment failed',
          expect.anything(),
        )
      } finally {
        errorSpy.mockRestore()
        await sql.query(
          `DROP TRIGGER IF EXISTS
             trg_test_reject_tradesea_quarantine_containment
             ON tradesea_reset_refund_attempts;
           DROP FUNCTION IF EXISTS
             test_reject_tradesea_quarantine_containment()`,
        )
      }

      const beforeReplay = await sql.query(
        `SELECT attempt.state,
                outcome.disposition,
                outcome.reason_code,
                COUNT(observation.id)::int AS observations
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.state,
                   outcome.disposition,
                   outcome.reason_code`,
        [attempt!.id],
      )
      expect(beforeReplay.rows[0]).toEqual({
        state: 'in_flight',
        disposition: 'quarantined',
        reason_code: 'amount_mismatch',
        observations: 0,
      })

      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(observation),
      ).resolves.toEqual(firstResult)
      const afterReplay = await sql.query(
        `SELECT attempt.state AS attempt_state,
                intent.state AS intent_state,
                payment.status AS payment_status
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = attempt.intent_id
           JOIN payments AS payment
             ON payment.id = intent.payment_id
          WHERE attempt.id = $1`,
        [attempt!.id],
      )
      expect(afterReplay.rows[0]).toEqual({
        attempt_state: 'needs_review',
        intent_state: 'refund_review',
        payment_status: 'refund_review',
      })
    }, 30_000)

    it('classifies ownership mismatches with deterministic reason codes', async () => {
      const prepared = await prepareResetRefundPending(
        'durable-mismatch-reasons',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'durable-mismatch-claim',
        claimedBy: 'integration-durable-mismatch',
        attemptId: 'tsrr0000000000000019',
      })
      expect(attempt).not.toBeNull()
      await resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('durable mismatch request')
          .digest('hex'),
      })
      const submittedTransactionId = authnetTransactionIdFor(
        'submitted-response-transaction',
      )
      await expect(resetRefund.recordTradeseaResetRefundSubmitted({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        responseTransId: submittedTransactionId,
        responseCode: '1',
        responseSha256: createHash('sha256')
          .update('submitted response evidence')
          .digest('hex'),
      })).resolves.toBe(true)

      const refundCandidate = (identity: string) => canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: `sandbox:${identity}-event`,
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(`${identity}-child`),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update(`${identity}-payload`)
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })

      const wrongParent = canonicalObservation({
        ...refundCandidate('wrong-parent'),
        parentTransactionId: authnetTransactionIdFor(
          'different-parent',
        ),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(wrongParent),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'parent_transaction_mismatch',
      })

      const wrongAmount = canonicalObservation({
        ...refundCandidate('wrong-amount'),
        amountCents: prepared.amountCents + 1,
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(wrongAmount),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'amount_mismatch',
      })

      const wrongKind = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_webhook' as const,
        sourceEventId: 'sandbox:wrong-kind-event',
        eventType: 'net.authorize.payment.void.created',
        transactionId: prepared.parentAuthnetTransId,
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'voidTransaction' as const,
        transactionStatus: 'voided',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('wrong-kind-payload')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(wrongKind),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'reversal_kind_mismatch',
      })

      const crossedResponse = refundCandidate('crossed-response')
      expect(crossedResponse.transactionId).not.toBe(
        submittedTransactionId,
      )
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(
          crossedResponse,
        ),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'response_transaction_mismatch',
      })

      const { rows } = await sql.query(
        `SELECT ARRAY_AGG(reason_code ORDER BY reason_code) AS reasons
           FROM tradesea_reset_processor_candidate_outcomes
          WHERE disposition = 'quarantined'`,
      )
      expect(rows[0].reasons).toEqual([
        'amount_mismatch',
        'parent_transaction_mismatch',
        'response_transaction_mismatch',
        'reversal_kind_mismatch',
      ])
    }, 30_000)

    it('prevents one cross-source transaction from settling two attempts', async () => {
      const [left, right] = await Promise.all([
        prepareResetRefundPending(
          'family-left',
          PRIMARY_RESET_FIXTURE,
        ),
        prepareResetRefundPending(
          'family-right',
          SECONDARY_RESET_FIXTURE,
        ),
      ])
      const [leftAttempt, rightAttempt] = await Promise.all([
        resetRefund.claimTradeseaResetRefund({
          intentId: left.intentId,
          kind: 'refund',
          claimToken: 'family-left-claim',
          claimedBy: 'integration-family-left',
          attemptId: 'tsrr0000000000000023',
        }),
        resetRefund.claimTradeseaResetRefund({
          intentId: right.intentId,
          kind: 'refund',
          claimToken: 'family-right-claim',
          claimedBy: 'integration-family-right',
          attemptId: 'tsrr0000000000000024',
        }),
      ])
      expect(leftAttempt).not.toBeNull()
      expect(rightAttempt).not.toBeNull()
      await Promise.all([
        resetRefund.beginTradeseaResetRefundRequest({
          intentId: left.intentId,
          attemptId: leftAttempt!.id,
          claimToken: leftAttempt!.claimToken,
          requestSha256: createHash('sha256')
            .update('family left request')
            .digest('hex'),
        }),
        resetRefund.beginTradeseaResetRefundRequest({
          intentId: right.intentId,
          attemptId: rightAttempt!.id,
          claimToken: rightAttempt!.claimToken,
          requestSha256: createHash('sha256')
            .update('family right request')
            .digest('hex'),
        }),
      ])

      const sharedTransactionId = authnetTransactionIdFor(
        'cross-source-shared-transaction',
      )
      const sourceObservedAt =
        new Date(Date.now() + 1_000).toISOString()
      const leftObservation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:family-left-reporting',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: sharedTransactionId,
        parentTransactionId: left.parentAuthnetTransId,
        merchantReferenceId: leftAttempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: left.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('family left evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt,
      })
      const rightObservation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_webhook' as const,
        sourceEventId: 'sandbox:family-right-webhook',
        eventType: 'net.authorize.payment.refund.created',
        transactionId: sharedTransactionId,
        parentTransactionId: right.parentAuthnetTransId,
        merchantReferenceId: rightAttempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: right.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('family right evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt,
      })

      const results = await Promise.all([
        resetRefund.ingestTradeseaResetProcessorObservation(
          leftObservation,
        ),
        resetRefund.ingestTradeseaResetProcessorObservation(
          rightObservation,
        ),
      ])
      expect(results.map(result => result.disposition).sort()).toEqual([
        'quarantined',
        'settled',
      ])
      expect(results.find(
        result => result.disposition === 'quarantined',
      )).toMatchObject({
        reason: 'transaction_collision',
      })

      const counts = await sql.query(
        `SELECT
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidates) AS candidates,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_identity_claims) AS identities,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_transaction_claims)
                AS transaction_families,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidate_outcomes
             WHERE disposition = 'accepted') AS accepted,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_candidate_outcomes
             WHERE disposition = 'quarantined') AS quarantined,
           (SELECT COUNT(*)::int
              FROM tradesea_reset_processor_observations) AS observations`,
      )
      expect(counts.rows[0]).toEqual({
        candidates: 2,
        identities: 2,
        transaction_families: 1,
        accepted: 1,
        quarantined: 1,
        observations: 1,
      })
      const chains = await sql.query(
        `SELECT attempt.state AS attempt_state,
                intent.state AS intent_state,
                payment.status AS payment_status
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = attempt.intent_id
           JOIN payments AS payment
             ON payment.id = intent.payment_id
          WHERE attempt.id IN ($1, $2)
          ORDER BY attempt.state`,
        [leftAttempt!.id, rightAttempt!.id],
      )
      expect(chains.rows).toEqual([
        {
          attempt_state: 'needs_review',
          intent_state: 'refund_review',
          payment_status: 'refund_review',
        },
        {
          attempt_state: 'succeeded',
          intent_state: 'refunded',
          payment_status: 'refunded',
        },
      ])
    }, 30_000)

    it('admits cross-source corroboration without replacing terminal truth', async () => {
      const prepared = await prepareResetRefundPending(
        'cross-source-corroboration',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'cross-source-claim',
        claimedBy: 'integration-cross-source',
        attemptId: 'tsrr0000000000000018',
      })
      expect(attempt).not.toBeNull()
      await resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('cross-source request')
          .digest('hex'),
      })

      const transactionId = authnetTransactionIdFor(
        'cross-source-child',
      )
      const reporting = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:cross-source-reporting',
        eventType: 'authnet.reporting.refund.settled',
        transactionId,
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('cross-source reporting')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(reporting),
      ).resolves.toMatchObject({
        disposition: 'settled',
      })

      const webhook = canonicalObservation({
        ...reporting,
        source: 'authnet_webhook' as const,
        sourceEventId: 'sandbox:cross-source-webhook',
        eventType: 'net.authorize.payment.refund.created',
        payloadSha256: createHash('sha256')
          .update('cross-source webhook')
          .digest('hex'),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(webhook),
      ).resolves.toMatchObject({
        disposition: 'replayed',
        state: 'refunded',
      })
      const alternateTerminal = canonicalObservation({
        ...reporting,
        sourceEventId: 'sandbox:cross-source-alternate-terminal',
        transactionId: authnetTransactionIdFor(
          'cross-source-alternate-terminal-child',
        ),
        payloadSha256: createHash('sha256')
          .update('cross-source alternate terminal')
          .digest('hex'),
      })
      await expect(
        resetRefund.ingestTradeseaResetProcessorObservation(
          alternateTerminal,
        ),
      ).resolves.toMatchObject({
        disposition: 'quarantined',
        reason: 'terminal_observation_collision',
      })

      const { rows } = await sql.query(
        `SELECT attempt.terminal_observation_id,
                COUNT(DISTINCT outcome.id)::int AS accepted,
                COUNT(DISTINCT claim.candidate_id)::int AS claims,
                COUNT(DISTINCT observation.id)::int AS observations
           FROM tradesea_reset_refund_attempts AS attempt
           JOIN tradesea_reset_processor_candidates AS candidate
             ON candidate.merchant_reference_id = attempt.id
           JOIN tradesea_reset_processor_candidate_outcomes AS outcome
             ON outcome.candidate_id = candidate.id
            AND outcome.disposition = 'accepted'
           JOIN tradesea_reset_processor_identity_claims AS claim
             ON claim.candidate_id = candidate.id
           JOIN tradesea_reset_processor_observations AS observation
             ON observation.candidate_id = candidate.id
          WHERE attempt.id = $1
          GROUP BY attempt.terminal_observation_id`,
        [attempt!.id],
      )
      expect(rows[0]).toEqual({
        terminal_observation_id: reporting.id,
        accepted: 2,
        claims: 2,
        observations: 2,
      })
      const families = await sql.query(
        `SELECT COUNT(*)::int AS count
           FROM tradesea_reset_processor_transaction_claims`,
      )
      expect(families.rows[0].count).toBe(2)
    }, 30_000)

    it('keeps submitted response evidence write-once through review', async () => {
      const prepared = await prepareResetRefundPending(
        'submitted-write-once',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'submitted-write-once-claim',
        claimedBy: 'integration-submitted-write-once',
        attemptId: 'tsrr0000000000000013',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('submitted write-once request')
          .digest('hex'),
      })).resolves.toBe(true)
      await expect(resetRefund.recordTradeseaResetRefundSubmitted({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        responseTransId: 'it-submitted-child',
        responseCode: '1',
        responseSha256: createHash('sha256')
          .update('submitted exact response')
          .digest('hex'),
      })).resolves.toBe(true)

      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET state = 'needs_review',
                response_trans_id = 'it-rewritten-child',
                response_code = '2',
                response_sha256 = REPEAT('f', 64),
                submitted_at = NOW(),
                last_error = 'attempted response rewrite'
          WHERE id = $1`,
        [attempt!.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
      await expect(resetRefund.markTradeseaResetRefundNeedsReview({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        reason: 'reporting requires manual review',
      })).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT state,
                response_trans_id,
                response_code,
                response_sha256,
                submitted_at
           FROM tradesea_reset_refund_attempts
          WHERE id = $1`,
        [attempt!.id],
      )
      expect(rows[0]).toMatchObject({
        state: 'needs_review',
        response_trans_id: 'it-submitted-child',
        response_code: '1',
      })
      expect(rows[0].response_sha256).toBe(
        createHash('sha256')
          .update('submitted exact response')
          .digest('hex'),
      )
      expect(rows[0].submitted_at).not.toBeNull()
    })

    it('fails closed on disabled B3A refund guards without rebuilding them', async () => {
      const client = await localPostgresPool!.connect()
      let open = false
      try {
        await client.query('BEGIN')
        open = true
        await client.query(
          `ALTER TABLE tradesea_reset_refund_attempts
             DISABLE TRIGGER
               trg_tradesea_reset_refund_attempt_history;
           ALTER TABLE tradesea_reset_purchase_intents
             DISABLE TRIGGER
               trg_tradesea_reset_intent_refund_chain;
           ALTER TABLE tradesea_reset_refund_attempts
             DISABLE TRIGGER
               trg_tradesea_reset_attempt_refund_chain`,
        )
        await expect(client.query(
          getTradeseaResetVoidNoEffectCatalogAssertionsSql(),
        )).rejects.toMatchObject({
          code: '55000',
        })
      } finally {
        if (open) await client.query('ROLLBACK').catch(() => {})
        client.release()
      }

      const { rows } = await sql.query(
        `SELECT installed.tgname,
                installed.tgenabled
           FROM pg_trigger AS installed
          WHERE installed.tgname IN (
            'trg_tradesea_reset_refund_attempt_history',
            'trg_tradesea_reset_intent_refund_chain',
            'trg_tradesea_reset_attempt_refund_chain'
          )
          ORDER BY installed.tgname`,
      )
      expect(rows).toHaveLength(3)
      expect(rows.every(row => row.tgenabled === 'A')).toBe(true)
    }, 30_000)

    it('serializes terminal evidence against a concurrent review transition', async () => {
      const prepared = await prepareResetRefundPending(
        'terminal-review-race',
      )
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'terminal-review-race-claim',
        claimedBy: 'integration-terminal-review-race',
        attemptId: 'tsrr0000000000000014',
      })
      expect(attempt).not.toBeNull()
      await expect(resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('terminal review race request')
          .digest('hex'),
      })).resolves.toBe(true)

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:it-terminal-review-race-event',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'it-terminal-review-race-child',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('terminal review race observation')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      const [settled, reviewed] = await Promise.all([
        resetRefund.settleTradeseaResetRefundObservation({
          intentId: prepared.intentId,
          attemptId: attempt!.id,
          observation,
        }),
        resetRefund.markTradeseaResetRefundNeedsReview({
          intentId: prepared.intentId,
          attemptId: attempt!.id,
          reason: 'concurrent reporting review',
        }),
      ])
      expect(settled).toBe('refunded')
      expect([true, false]).toContain(reviewed)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                payment.status AS payment_status,
                attempt.state AS attempt_state,
                attempt.terminal_observation_id,
                COUNT(observation.id)::int AS observation_count
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
           JOIN tradesea_reset_refund_attempts AS attempt
             ON attempt.id = intent.refund_attempt_id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.attempt_id = attempt.id
          WHERE intent.id = $1
          GROUP BY intent.state,
                   payment.status,
                   attempt.state,
                   attempt.terminal_observation_id`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'refunded',
        payment_status: 'refunded',
        attempt_state: 'succeeded',
        terminal_observation_id: observation.id,
        observation_count: 1,
      })
    }, 30_000)

    it('holds an unknown reversal until exact terminal reporting evidence converges', async () => {
      const prepared = await prepareResetRefundPending('unknown')
      const abandoned = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'refund-abandoned-claim',
        claimedBy: 'integration-abandoned',
        attemptId: 'tsrr000000000000000a',
      })
      expect(abandoned).not.toBeNull()
      await expireResetRefundClaimForTest(abandoned!.id)
      await expect(
        resetRefund.abandonUnstartedTradeseaResetRefund({
          intentId: prepared.intentId,
          attemptId: abandoned!.id,
          reason: 'test worker stopped before the request boundary',
          localResolutionId: 'it-abandoned-before-unknown',
        }),
      ).resolves.toBe(true)
      const attempt = await resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'refund-unknown-claim',
        claimedBy: 'integration-unknown',
        attemptId: 'tsrr0000000000000005',
      })
      expect(attempt).not.toBeNull()
      await resetRefund.beginTradeseaResetRefundRequest({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        claimToken: attempt!.claimToken,
        requestSha256: createHash('sha256')
          .update('unknown refund request')
          .digest('hex'),
      })
      await expect(resetRefund.recordTradeseaResetRefundUnknown({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        reason: 'processor response was lost',
      })).resolves.toBe(true)
      await expect(resetRefund.claimTradeseaResetRefund({
        intentId: prepared.intentId,
        kind: 'refund',
        claimToken: 'refund-unknown-forbidden',
        claimedBy: 'integration-unknown-forbidden',
        attemptId: 'tsrr0000000000000006',
      })).resolves.toBeNull()
      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET dispute_state = 'open',
                chargeback_family_id = 'it-reset-dispute-after-begin',
                chargeback_observed_at = NOW()
          WHERE id = $1`,
        [prepared.intentId],
      )

      const observation = canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId: 'sandbox:it-reset-report-event-1',
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          'it-reset-refund-child-trans-1',
        ),
        parentTransactionId: prepared.parentAuthnetTransId,
        merchantReferenceId: attempt!.id,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update('redacted terminal reporting evidence')
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })
      await expect(resetRefund.settleTradeseaResetRefundObservation({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        observation,
      })).resolves.toBe('refunded')
      await expect(resetRefund.settleTradeseaResetRefundObservation({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        observation,
      })).resolves.toBe('refunded')
      await expect(resetRefund.settleTradeseaResetRefundObservation({
        intentId: prepared.intentId,
        attemptId: attempt!.id,
        observation: canonicalObservation({
          ...observation,
          sourceEventId: 'sandbox:it-reset-report-event-crossed',
          parentTransactionId: authnetTransactionIdFor(
            'another-parent-transaction',
          ),
        }),
      })).resolves.toBeNull()

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                intent.live_key,
                intent.refund_trans_id,
                payment.status AS payment_status,
                attempt.state AS attempt_state,
                attempt.response_trans_id,
                attempt.response_code,
                attempt.response_sha256,
                attempt.submitted_at,
                attempt.unknown_at,
                intent.dispute_state,
                COUNT(observation.id)::int AS observation_count
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
           JOIN tradesea_reset_refund_attempts AS attempt
             ON attempt.id = intent.refund_attempt_id
           LEFT JOIN tradesea_reset_processor_observations AS observation
             ON observation.attempt_id = attempt.id
          WHERE intent.id = $1
          GROUP BY intent.state,
                   intent.live_key,
                   intent.refund_trans_id,
                   payment.status,
                   attempt.state,
                   attempt.response_trans_id,
                   attempt.response_code,
                   attempt.response_sha256,
                   attempt.submitted_at,
                   attempt.unknown_at,
                   intent.dispute_state`,
        [prepared.intentId],
      )
      expect(rows[0]).toMatchObject({
        intent_state: 'refunded',
        live_key: null,
        refund_trans_id: observation.transactionId,
        payment_status: 'refunded',
        attempt_state: 'succeeded',
        response_trans_id: null,
        response_code: null,
        response_sha256: null,
        submitted_at: null,
        dispute_state: 'open',
        observation_count: 1,
      })
      expect(rows[0].unknown_at).not.toBeNull()
      await expect(sql.query(
        `INSERT INTO tradesea_reset_processor_observations (
           id,
           intent_id,
           attempt_id,
           source,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         SELECT
           'it-reset-sync-observation-forbidden',
           intent_id,
           attempt_id,
           'sync_response',
           'it-reset-sync-event-forbidden',
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
           FROM tradesea_reset_processor_observations
          WHERE id = $1`,
        [observation.id],
      )).rejects.toMatchObject({
        constraint:
          'ck_tradesea_reset_processor_observation_source',
      })
      await expect(sql.query(
        `INSERT INTO tradesea_reset_processor_observations (
           id,
           intent_id,
           attempt_id,
           source,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         SELECT
           'it-reset-sensitive-observation-forbidden',
           intent_id,
           attempt_id,
           source,
           'it-reset-sensitive-event-forbidden',
           event_type,
           'it-reset-sensitive-transaction-forbidden',
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           '{"cardNumber":"forbidden","cvv":"forbidden"}'::jsonb,
           source_observed_at
           FROM tradesea_reset_processor_observations
          WHERE id = $1`,
        [observation.id],
      )).rejects.toMatchObject({
        constraint:
          'ck_tradesea_reset_processor_observation_json',
      })
      await expect(sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET refund_attempt_id = 'tsrr000000000000000a',
                refund_trans_id = 'fabricated-same-owner-refund'
          WHERE id = $1`,
        [prepared.intentId],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_chain',
      })
      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET state = 'succeeded',
                request_sha256 = REPEAT('a', 64),
                request_started_at = NOW(),
                response_trans_id = 'crossed-observation-transaction',
                response_code = '1',
                response_sha256 = REPEAT('b', 64),
                submitted_at = NOW(),
                terminal_observation_id = $2,
                local_resolution_id = NULL,
                reconciled_at = NOW()
          WHERE id = $1`,
        ['tsrr000000000000000a', observation.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
      await expect(sql.query(
        `UPDATE tradesea_reset_refund_attempts
            SET state = 'claimed',
                request_sha256 = NULL,
                request_started_at = NULL,
                terminal_observation_id = NULL,
                reconciled_at = NULL
          WHERE id = $1`,
        [attempt!.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_refund_attempt_history',
      })
      await expect(sql.query(
        `DELETE FROM tradesea_reset_refund_attempts
          WHERE id = 'tsrr000000000000000a'`,
      )).rejects.toThrow(/history is immutable/i)
      await expect(sql.query(
        `UPDATE tradesea_reset_processor_observations
            SET event_type = 'fabricated'
          WHERE id = $1`,
        [observation.id],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `DELETE FROM tradesea_reset_processor_observations
          WHERE id = $1`,
        [observation.id],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `UPDATE tradesea_reset_processor_transaction_claims
            SET amount_cents = amount_cents + 1
          WHERE first_candidate_id IN (
            SELECT candidate_id
              FROM tradesea_reset_processor_observations
             WHERE id = $1
          )`,
        [observation.id],
      )).rejects.toThrow(/append-only/i)
      await expect(sql.query(
        `TRUNCATE TABLE
           tradesea_reset_refund_work_items,
           tradesea_reset_processor_candidate_outcomes,
           tradesea_reset_processor_observations,
           tradesea_reset_processor_transaction_claims,
           tradesea_reset_processor_identity_claims,
           tradesea_reset_processor_candidates,
           tradesea_reset_settled_parent_observations,
           tradesea_reset_void_no_effect_probes,
           tradesea_reset_void_refusal_observations,
           tradesea_reset_refund_attempts,
           tradesea_reset_purchase_intents`,
      )).rejects.toThrow(/append-only/i)
    }, 30_000)

    describe('TradeSea Stage 4B-B3B2a pre-money work authority', () => {
      const workIdentity = (scope: string) => {
        const digest = createHash('sha256')
          .update(`b3b2a:${scope}`)
          .digest('hex')
        return {
          workItemId: `tsrw_${digest.slice(0, 32)}`,
          plannedAttemptId: `tsrr${digest.slice(32, 48)}`,
        }
      }

      it('runs the B3B2a DDL once while keeping catalog assertions unconditional', async () => {
        const snapshot = async () => {
          const marker = await sql.query(
            `SELECT migration_key, applied_at
               FROM app_schema_migrations
              WHERE migration_key =
                    '2026-07-31-tradesea-reset-refund-work-b3b2a-v1'`,
          )
          const objects = await sql.query(
            `SELECT object_kind, object_name, object_oid
               FROM (
                 SELECT 'constraint' AS object_kind,
                        constraint_row.conname AS object_name,
                        constraint_row.oid::text AS object_oid
                   FROM pg_constraint AS constraint_row
                  WHERE constraint_row.conrelid IN (
                    'tradesea_reset_purchase_intents'::regclass,
                    'tradesea_reset_refund_work_items'::regclass
                  )
                    AND (
                      constraint_row.conname LIKE
                        'ck_trs_refund_work_%'
                      OR constraint_row.conname LIKE
                        'uq_trs_refund_work_%'
                      OR constraint_row.conname =
                        'fk_trs_refund_work_intent'
                      OR constraint_row.conname LIKE
                        'ck_tradesea_reset_intent_authnet_environment%'
                    )
                 UNION ALL
                 SELECT 'trigger',
                        trigger_row.tgname,
                        trigger_row.oid::text
                   FROM pg_trigger AS trigger_row
                  WHERE NOT trigger_row.tgisinternal
                    AND trigger_row.tgname IN (
                      'trg_trs_refund_work_admission',
                      'trg_trs_refund_work_history',
                      'trg_trs_refund_work_supersession_commit',
                      'trg_trs_refund_work_reject_truncate',
                      'trg_trs_reset_intent_authnet_environment'
                    )
                 UNION ALL
                 SELECT 'index',
                        index_row.relname,
                        index_row.oid::text
                   FROM pg_class AS index_row
                  WHERE index_row.relname IN (
                    'uq_trs_refund_work_active_intent',
                    'idx_trs_refund_work_claim'
                  )
                 UNION ALL
                 SELECT 'function',
                        function_row.proname,
                        function_row.oid::text
                  FROM pg_proc AS function_row
                  WHERE function_row.oid IN (
                    'public.admit_trs_refund_work_item()'
                      ::regprocedure,
                    'public.guard_trs_refund_work_history()'
                      ::regprocedure,
                    'public.validate_trs_refund_work_supersession()'
                      ::regprocedure,
                    'public.guard_trs_reset_intent_authnet_environment()'
                      ::regprocedure
                  )
               ) AS installed
              ORDER BY object_kind, object_name`,
          )
          return {
            marker: marker.rows,
            objects: objects.rows,
          }
        }

        const before = await snapshot()
        expect(before.marker).toHaveLength(1)
        await expect(db.initDatabase()).resolves.toMatchObject({
          success: true,
        })
        await expect(
          sql.query(
            getTradeseaResetRefundWorkCatalogAssertionsSql(),
          ),
        ).resolves.toBeDefined()
        expect(await snapshot()).toEqual(before)
      }, 30_000)

      it('rejects same-name weakened constraints, functions, triggers, and indexes', async () => {
        const assertionSql =
          getTradeseaResetRefundWorkCatalogAssertionsSql()
        const assertRejected = async (corruptionSql: string) => {
          const client = await localPostgresPool!.connect()
          let open = false
          try {
            await client.query('BEGIN')
            open = true
            await client.query(corruptionSql)
            await expect(client.query(assertionSql)).rejects.toMatchObject({
              code: '55000',
            })
          } finally {
            if (open) await client.query('ROLLBACK').catch(() => {})
            client.release()
          }
        }

        await assertRejected(`
          ALTER TABLE tradesea_reset_refund_work_items
            DROP CONSTRAINT ck_trs_refund_work_lease;
          ALTER TABLE tradesea_reset_refund_work_items
            ADD CONSTRAINT ck_trs_refund_work_lease CHECK (TRUE)
        `)
        await assertRejected(`
          CREATE OR REPLACE FUNCTION guard_trs_refund_work_history()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          AS $weakened$
          BEGIN
            RETURN NEW;
          END
          $weakened$
        `)
        await assertRejected(`
          ALTER FUNCTION public.admit_trs_refund_work_item()
            RESET search_path
        `)
        await assertRejected(`
          ALTER TABLE tradesea_reset_refund_work_items
            DISABLE TRIGGER trg_trs_refund_work_admission
        `)
        await assertRejected(`
          DROP TRIGGER trg_trs_refund_work_admission
            ON tradesea_reset_refund_work_items;
          CREATE TRIGGER trg_trs_refund_work_admission
          BEFORE INSERT
          ON tradesea_reset_refund_work_items
          FOR EACH ROW
          WHEN (FALSE)
          EXECUTE FUNCTION admit_trs_refund_work_item();
          ALTER TABLE tradesea_reset_refund_work_items
            ENABLE ALWAYS TRIGGER trg_trs_refund_work_admission
        `)
        await assertRejected(`
          CREATE FUNCTION public.it_b3b2a_extra_work_trigger()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          SET search_path = pg_catalog, public
          AS $extra$
          BEGIN
            RETURN NEW;
          END
          $extra$;
          CREATE TRIGGER zzz_it_b3b2a_extra_work_trigger
          BEFORE INSERT
          ON tradesea_reset_refund_work_items
          FOR EACH ROW
          EXECUTE FUNCTION public.it_b3b2a_extra_work_trigger();
          ALTER TABLE tradesea_reset_refund_work_items
            ENABLE ALWAYS TRIGGER
              zzz_it_b3b2a_extra_work_trigger
        `)
        await assertRejected(`
          CREATE SCHEMA b3b2a_shadow;
          CREATE FUNCTION b3b2a_shadow.admit_trs_refund_work_item()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          AS $shadow$
          BEGIN
            RETURN NEW;
          END
          $shadow$;
          DROP TRIGGER trg_trs_refund_work_admission
            ON tradesea_reset_refund_work_items;
          CREATE TRIGGER trg_trs_refund_work_admission
          BEFORE INSERT
          ON tradesea_reset_refund_work_items
          FOR EACH ROW
          EXECUTE FUNCTION
            b3b2a_shadow.admit_trs_refund_work_item();
          ALTER TABLE tradesea_reset_refund_work_items
            ENABLE ALWAYS TRIGGER trg_trs_refund_work_admission
        `)
        await assertRejected(`
          DROP INDEX uq_trs_refund_work_active_intent;
          CREATE UNIQUE INDEX uq_trs_refund_work_active_intent
            ON tradesea_reset_refund_work_items(intent_id)
            WHERE state = 'pending'
        `)
        await assertRejected(`
          ALTER TABLE tradesea_reset_refund_work_items SET UNLOGGED
        `)
      }, 30_000)

      it('pins the processor environment only on the exact charge claim', async () => {
        const reserved =
          await resetPurchase.reserveTradeseaResetPurchase(resetInput())

        await expect(sql.query(
          `UPDATE tradesea_reset_purchase_intents
              SET state = 'charging',
                  charge_claim_id = 'b3b2a-unpinned-claim',
                  row_version = row_version + 1
            WHERE id = $1`,
          [reserved.id],
        )).rejects.toMatchObject({
          constraint:
            'ck_tradesea_reset_intent_authnet_environment_bound',
        })

        await expect(sql.query(
          `UPDATE tradesea_reset_purchase_intents
              SET state = 'charging',
                  charge_claim_id = 'b3b2a-pinned-claim',
                  authnet_environment = 'sandbox',
                  row_version = row_version + 1
            WHERE id = $1
            RETURNING id`,
          [reserved.id],
        )).resolves.toMatchObject({ rowCount: 1 })

        await expect(sql.query(
          `UPDATE tradesea_reset_purchase_intents
              SET authnet_environment = 'production'
            WHERE id = $1`,
          [reserved.id],
        )).rejects.toMatchObject({
          constraint:
            'ck_trs_reset_intent_authnet_environment_history',
        })

        await expect(
          resetPurchase.getTradeseaResetPurchaseIntent(reserved.id),
        ).resolves.toMatchObject({
          state: 'charging',
          chargeClaimId: 'b3b2a-pinned-claim',
          authnetEnvironment: 'sandbox',
        })
      })

      it('fails closed when temporary tables shadow authority relation names', async () => {
        const reserved =
          await resetPurchase.reserveTradeseaResetPurchase(resetInput())
        const identity = workIdentity('temp-shadow-admission')
        const fakeParent = authnetTransactionIdFor(
          'b3b2a-temp-shadow-parent',
        )
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await client.query(`
            CREATE TEMP TABLE tradesea_reset_purchase_intents (
              id text,
              payment_id text,
              user_id text,
              account_id text,
              amount_cents integer,
              currency text,
              state text,
              row_version integer,
              refund_required_at timestamptz,
              refund_attempt_id text,
              refund_kind text,
              refund_trans_id text,
              authnet_trans_id text,
              authnet_ref_id text,
              authnet_environment text,
              captured_at timestamptz,
              dispute_state text
            ) ON COMMIT DROP;
            CREATE TEMP TABLE payments (
              id text,
              user_id text,
              account_id text,
              amount integer,
              currency text,
              status text,
              payment_type text,
              provider text,
              order_id text,
              authnet_ref_id text,
              authnet_trans_id text
            ) ON COMMIT DROP
          `)
          await client.query(
            `INSERT INTO pg_temp.tradesea_reset_purchase_intents (
               id,
               payment_id,
               user_id,
               account_id,
               amount_cents,
               currency,
               state,
               row_version,
               refund_required_at,
               authnet_trans_id,
               authnet_ref_id,
               authnet_environment,
               captured_at,
               dispute_state
             )
             VALUES (
               $1, $2, $3, $4, $5, 'usd', 'refund_pending', 1,
               clock_timestamp(), $6, $7, 'sandbox',
               clock_timestamp(), 'none'
             )`,
            [
              reserved.id,
              reserved.paymentId,
              reserved.userId,
              reserved.accountId,
              reserved.amountCents,
              fakeParent,
              reserved.authnetRefId,
            ],
          )
          await client.query(
            `INSERT INTO pg_temp.payments (
               id,
               user_id,
               account_id,
               amount,
               currency,
               status,
               payment_type,
               provider,
               order_id,
               authnet_ref_id,
               authnet_trans_id
             )
             VALUES (
               $1, $2, $3, $4, 'usd', 'refund_pending',
               'eval_reset', 'tradesea', $5, $5, $6
             )`,
            [
              reserved.paymentId,
              reserved.userId,
              reserved.accountId,
              reserved.amountCents,
              reserved.authnetRefId,
              fakeParent,
            ],
          )
          await expect(client.query(
            `INSERT INTO public.tradesea_reset_refund_work_items (
               id,
               intent_id,
               ordinal,
               expected_intent_row_version,
               planned_attempt_id,
               processor_environment,
               parent_transaction_id,
               merchant_reference_id,
               amount_cents,
               currency
             )
             VALUES (
               $1, $2, 1, 1, $3, 'sandbox', $4, $5, $6, 'usd'
             )`,
            [
              identity.workItemId,
              reserved.id,
              identity.plannedAttemptId,
              fakeParent,
              reserved.authnetRefId,
              reserved.amountCents,
            ],
          )).rejects.toMatchObject({
            constraint: 'ck_trs_refund_work_admission',
          })
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }

        const installed = await sql.query(
          `SELECT proconfig
             FROM pg_proc
            WHERE oid =
                  'public.admit_trs_refund_work_item()'
                    ::regprocedure`,
        )
        expect(installed.rows[0].proconfig).toEqual([
          'search_path=pg_catalog, public, pg_temp',
        ])
      }, 30_000)

      it('refuses legacy post-charge rows without capture provenance', async () => {
        const reserved =
          await resetPurchase.reserveTradeseaResetPurchase(resetInput())
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await client.query(`
            ALTER TABLE public.tradesea_reset_purchase_intents
              DISABLE TRIGGER
                trg_trs_reset_intent_authnet_environment;
            ALTER TABLE public.tradesea_reset_purchase_intents
              DROP CONSTRAINT
                ck_tradesea_reset_intent_authnet_environment_bound
          `)
          await client.query(
            `UPDATE public.tradesea_reset_purchase_intents
                SET state = 'charging',
                    charge_claim_id =
                      'b3b2a-legacy-null-environment',
                    row_version = row_version + 1
              WHERE id = $1`,
            [reserved.id],
          )
          await expect(client.query(
            TRADESEA_RESET_REFUND_WORK_B3B2A_PREFLIGHT_SQL,
          )).rejects.toMatchObject({
            code: '55000',
            message: expect.stringMatching(
              /Do not infer or backfill processor environment/,
            ),
          })
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      }, 30_000)

      it('rejects undersized and oversized leases at the database boundary', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-lease-bounds')
        const identity = workIdentity('lease-bounds')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...identity,
          })
        expect(planned).not.toBeNull()

        const claimWithLease = (seconds: number) => sql.query(
          `UPDATE tradesea_reset_refund_work_items
              SET state = 'claimed',
                  worker_id = 'b3b2a-direct-worker',
                  claim_token = 'b3b2a-direct-token',
                  claim_generation = 1,
                  claimed_at = clock_timestamp(),
                  lease_expires_at =
                    clock_timestamp()
                    + ($2::integer * INTERVAL '1 second')
            WHERE id = $1`,
          [planned!.id, seconds],
        )
        await expect(claimWithLease(59)).rejects.toMatchObject({
          constraint: 'ck_trs_refund_work_lease',
        })
        await expect(claimWithLease(601)).rejects.toMatchObject({
          constraint: 'ck_trs_refund_work_lease',
        })

        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          const before = Date.now()
          const claimed = await client.query(
            `WITH future AS MATERIALIZED (
               SELECT
                 clock_timestamp() + INTERVAL '10 years' AS claimed_at
             )
             UPDATE tradesea_reset_refund_work_items AS work
                SET state = 'claimed',
                    worker_id = 'b3b2a-future-worker',
                    claim_token = 'b3b2a-future-token',
                    claim_generation = 1,
                    claimed_at = future.claimed_at,
                    lease_expires_at =
                      future.claimed_at + INTERVAL '60 seconds'
               FROM future
              WHERE work.id = $1
              RETURNING work.claimed_at, work.lease_expires_at`,
            [planned!.id],
          )
          const claimedAt =
            new Date(claimed.rows[0].claimed_at).getTime()
          const leaseExpiresAt =
            new Date(claimed.rows[0].lease_expires_at).getTime()
          expect(claimedAt).toBeGreaterThanOrEqual(before)
          expect(claimedAt).toBeLessThanOrEqual(Date.now() + 1_000)
          expect(leaseExpiresAt - claimedAt).toBe(60_000)
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      })

      it('converges concurrent planners on one environment-pinned active row', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-plan-race')
        const first = workIdentity('plan-race-a')
        const second = workIdentity('plan-race-b')

        const planned = await Promise.all([
          resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...first,
          }),
          resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...second,
          }),
        ])

        expect(planned[0]).not.toBeNull()
        expect(planned[1]).not.toBeNull()
        expect(new Set(planned.map(work => work!.id)).size).toBe(1)
        const { rows } = await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM tradesea_reset_refund_work_items
            WHERE intent_id = $1
              AND state IN ('pending', 'claimed', 'needs_review')`,
          [prepared.intentId],
        )
        expect(Number(rows[0].count)).toBe(1)

        await expect(
          resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'production',
            ...workIdentity('plan-race-crossed-env'),
          }),
        ).rejects.toThrow(/environment mismatch/i)
      })

      it('gives concurrent claimers one owner and fences stale generations', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-claim-race')
        const identity = workIdentity('claim-race')
        await resetRefundWork.planTradeseaResetRefundWorkItem({
          intentId: prepared.intentId,
          processorEnvironment: 'sandbox',
          ...identity,
        })

        const claims = await Promise.all([
          resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-worker-a',
            claimToken: 'b3b2a-claim-token-a',
            leaseSeconds: 60,
          }),
          resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-worker-b',
            claimToken: 'b3b2a-claim-token-b',
            leaseSeconds: 60,
          }),
        ])
        const winners = claims.filter(Boolean)
        expect(winners).toHaveLength(1)
        expect(winners[0]).toMatchObject({
          state: 'claimed',
          claimGeneration: 1,
        })

        await expect(
          resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-worker-c',
            claimToken: 'b3b2a-claim-token-c',
            leaseSeconds: 60,
          }),
        ).resolves.toBeNull()

        const winner = winners[0]!
        await expect(
          resetRefundWork.deferTradeseaResetRefundWorkItem({
            workItemId: winner.id,
            workerId: winner.workerId!,
            claimToken: `${winner.claimToken}-crossed`,
            claimGeneration: winner.claimGeneration,
            classification: 'transient_preflight',
            outcomeCode: 'parent_read_transport_failed',
          }),
        ).resolves.toBeNull()
      })

      it('reclaims only an expired pre-attempt lease and keeps review blocking', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-expired-lease')
        const identity = workIdentity('expired-lease')
        await resetRefundWork.planTradeseaResetRefundWorkItem({
          intentId: prepared.intentId,
          processorEnvironment: 'sandbox',
          ...identity,
        })
        const first =
          await resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-expired-worker',
            claimToken: 'b3b2a-expired-token',
            leaseSeconds: 60,
          })
        expect(first).not.toBeNull()

        await sql.query(
          `ALTER TABLE tradesea_reset_refund_work_items
             DISABLE TRIGGER trg_trs_refund_work_history`,
        )
        try {
          await sql.query(
            `UPDATE tradesea_reset_refund_work_items
                SET claimed_at =
                      clock_timestamp() - INTERVAL '2 minutes',
                    lease_expires_at =
                      clock_timestamp() - INTERVAL '1 minute'
              WHERE id = $1`,
            [first!.id],
          )
        } finally {
          await sql.query(
            `ALTER TABLE tradesea_reset_refund_work_items
               ENABLE ALWAYS TRIGGER trg_trs_refund_work_history`,
          )
        }

        const reclaimed =
          await resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-reclaim-worker',
            claimToken: 'b3b2a-reclaim-token',
            leaseSeconds: 60,
          })
        expect(reclaimed).toMatchObject({
          id: first!.id,
          claimGeneration: 2,
          workerId: 'b3b2a-reclaim-worker',
        })

        await expect(
          resetRefundWork.deferTradeseaResetRefundWorkItem({
            workItemId: first!.id,
            workerId: first!.workerId!,
            claimToken: first!.claimToken!,
            claimGeneration: first!.claimGeneration,
            classification: 'transient_preflight',
            outcomeCode: 'stale_worker_result',
          }),
        ).resolves.toBeNull()

        const reviewed =
          await resetRefundWork.markTradeseaResetRefundWorkNeedsReview({
            workItemId: reclaimed!.id,
            workerId: reclaimed!.workerId!,
            claimToken: reclaimed!.claimToken!,
            claimGeneration: reclaimed!.claimGeneration,
            outcomeCode: 'parent_status_not_reversible',
          })
        expect(reviewed).toMatchObject({ state: 'needs_review' })

        const replay =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...workIdentity('review-must-block'),
          })
        expect(replay!.id).toBe(reviewed!.id)
      })

      it('requires concrete drift before supersession', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-supersede')
        const identity = workIdentity('supersede')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...identity,
          })
        expect(planned).not.toBeNull()

        await expect(sql.query(
          `UPDATE tradesea_reset_refund_work_items
              SET state = 'superseded',
                  last_outcome_code = 'authority_drift',
                  resolved_at = clock_timestamp()
            WHERE id = $1`,
          [planned!.id],
        )).rejects.toThrow(/no authority drift/i)

        await sql.query(
          `UPDATE tradesea_reset_purchase_intents
              SET row_version = row_version + 1
            WHERE id = $1`,
          [prepared.intentId],
        )
        await expect(
          resetRefundWork.supersedeStaleTradeseaResetRefundWorkItem({
            workItemId: planned!.id,
          }),
        ).resolves.toMatchObject({ state: 'superseded' })

        const successor =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...workIdentity('supersede-successor'),
          })
        expect(successor).toMatchObject({ ordinal: 2 })
      })

      it('rechecks supersession drift at commit and rejects restoration', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-drift-restored')
        const identity = workIdentity('drift-restored')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...identity,
          })
        expect(planned).not.toBeNull()

        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await client.query(
            `UPDATE tradesea_reset_purchase_intents
                SET row_version = row_version + 1
              WHERE id = $1`,
            [prepared.intentId],
          )
          await client.query(
            `UPDATE tradesea_reset_refund_work_items
                SET state = 'superseded',
                    last_outcome_code = 'authority_drift',
                    resolved_at = clock_timestamp()
              WHERE id = $1`,
            [planned!.id],
          )
          await client.query(
            `UPDATE tradesea_reset_purchase_intents
                SET row_version = row_version - 1
              WHERE id = $1`,
            [prepared.intentId],
          )
          await expect(client.query('COMMIT')).rejects.toMatchObject({
            constraint:
              'ck_trs_refund_work_supersession_commit',
          })
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }

        await expect(sql.query(
          `SELECT state, expected_intent_row_version
             FROM tradesea_reset_refund_work_items
            WHERE id = $1`,
          [planned!.id],
        )).resolves.toMatchObject({
          rows: [{
            state: 'pending',
            expected_intent_row_version:
              planned!.expectedIntentRowVersion,
          }],
        })
      }, 30_000)

      it('rejects a planned ID already used by any B3A attempt', async () => {
        const usedFixture =
          await prepareResetRefundPending('b3b2a-used-attempt')
        const usedAttemptId =
          workIdentity('already-used-attempt').plannedAttemptId
        const used = await resetRefund.claimTradeseaResetRefund({
          intentId: usedFixture.intentId,
          kind: 'void',
          claimToken: 'b3b2a-used-attempt-claim',
          claimedBy: 'b3b2a-used-attempt-worker',
          attemptId: usedAttemptId,
        })
        expect(used).not.toBeNull()

        const collisionFixture =
          await prepareResetRefundPending(
            'b3b2a-attempt-collision',
            SECONDARY_RESET_FIXTURE,
          )
        await expect(
          resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: collisionFixture.intentId,
            processorEnvironment: 'sandbox',
            workItemId:
              workIdentity('attempt-collision-work').workItemId,
            plannedAttemptId: usedAttemptId,
          }),
        ).resolves.toBeNull()
      })

      it('parks work safely when a legacy B3A claim consumes its planned ID', async () => {
        const prepared =
          await prepareResetRefundPending('b3b2a-work-id-consumed')
        const identity = workIdentity('work-id-consumed')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: prepared.intentId,
            processorEnvironment: 'sandbox',
            ...identity,
          })
        expect(planned).not.toBeNull()

        const legacyAttempt =
          await resetRefund.claimTradeseaResetRefund({
            intentId: prepared.intentId,
            kind: 'void',
            claimToken: 'b3b2a-legacy-consumer-claim',
            claimedBy: 'b3b2a-legacy-consumer-worker',
            attemptId: planned!.plannedAttemptId,
          })
        expect(legacyAttempt).toMatchObject({
          id: planned!.plannedAttemptId,
          state: 'claimed',
        })

        await expect(
          resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-must-not-own-consumed-id',
            claimToken: 'b3b2a-must-not-own-consumed-token',
          }),
        ).resolves.toBeNull()
        await expect(
          resetRefundWork.supersedeStaleTradeseaResetRefundWorkItem({
            workItemId: planned!.id,
          }),
        ).resolves.toMatchObject({ state: 'superseded' })
      })
    })

    describe('TradeSea processor-evidence search-path hardening', () => {
      const processorFunctions = [
        {
          name: 'classify_tradesea_reset_processor_candidate',
          signature:
            'public.classify_tradesea_reset_processor_candidate(character varying)',
        },
        {
          name: 'enforce_tradesea_reset_processor_identity_claim',
          signature:
            'public.enforce_tradesea_reset_processor_identity_claim()',
        },
        {
          name:
            'enforce_tradesea_reset_processor_observation_admission',
          signature:
            'public.enforce_tradesea_reset_processor_observation_admission()',
        },
        {
          name: 'enforce_tradesea_reset_processor_outcome_admission',
          signature:
            'public.enforce_tradesea_reset_processor_outcome_admission()',
        },
        {
          name: 'enforce_tradesea_reset_processor_transaction_claim',
          signature:
            'public.enforce_tradesea_reset_processor_transaction_claim()',
        },
        {
          name: 'reduce_tradesea_reset_processor_candidate',
          signature:
            'public.reduce_tradesea_reset_processor_candidate(character varying)',
        },
        {
          name: 'reject_tradesea_reset_processor_evidence_mutation',
          signature:
            'public.reject_tradesea_reset_processor_evidence_mutation()',
        },
        {
          name:
            'reject_tradesea_reset_processor_observation_mutation',
          signature:
            'public.reject_tradesea_reset_processor_observation_mutation()',
        },
        {
          name: 'stamp_tradesea_reset_processor_candidate',
          signature:
            'public.stamp_tradesea_reset_processor_candidate()',
        },
      ] as const
      const expectedFunctionConfig = [
        'search_path=pg_catalog, public, pg_temp',
      ]
      const resetFunctionConfigsSql = processorFunctions
        .map(({ signature }) =>
          `ALTER FUNCTION ${signature} RESET search_path`,
        )
        .join(';\n')
      const pinFunctionConfigsSql = processorFunctions
        .map(({ signature }) =>
          `ALTER FUNCTION ${signature}
             SET search_path = pg_catalog, public, pg_temp`,
        )
        .join(';\n')

      const marker = () => sql.query(
        `SELECT migration_key, applied_at
           FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
      )

      const functionContracts = () => sql.query(
        `SELECT expected.function_signature,
                installed.oid::text AS function_oid,
                installed.proconfig,
                pg_catalog.encode(
                  pg_catalog.sha256(
                    pg_catalog.convert_to(installed.prosrc, 'UTF8')
                  ),
                  'hex'
                ) AS source_sha256
           FROM pg_catalog.unnest($1::text[])
                WITH ORDINALITY
                  AS expected(function_signature, ordinal)
           LEFT JOIN pg_catalog.pg_proc AS installed
             ON installed.oid =
                  pg_catalog.to_regprocedure(
                    expected.function_signature
                  )
          ORDER BY expected.ordinal`,
        [processorFunctions.map(({ signature }) => signature)],
      )

      const expectPinnedFunctionConfigs = async () => {
        const installed = await functionContracts()
        expect(installed.rows).toHaveLength(processorFunctions.length)
        expect(
          installed.rows.map(row => ({
            function_signature: row.function_signature,
            proconfig: row.proconfig,
          })),
        ).toEqual(
          processorFunctions.map(({ signature }) => ({
            function_signature: signature,
            proconfig: expectedFunctionConfig,
          })),
        )
        expect(
          installed.rows.every(row =>
            /^[0-9a-f]{64}$/.test(row.source_sha256),
          ),
        ).toBe(true)
      }

      const functionIdentities = async () => (
        (await functionContracts()).rows.map(row => ({
          function_signature: row.function_signature,
          function_oid: row.function_oid,
          source_sha256: row.source_sha256,
        }))
      )

      const restoreHardenedContract = async () => {
        await sql.query(pinFunctionConfigsSql)
        await sql.query(
          `INSERT INTO public.app_schema_migrations (migration_key)
           VALUES ($1)
           ON CONFLICT (migration_key) DO NOTHING`,
          [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
        )
      }

      const expectCatalogCorruptionRejected = async (
        corruptionSql: string,
      ) => {
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await client.query(corruptionSql)
          await expect(client.query(
            getTradeseaResetProcessorHardeningCatalogAssertionsSql(),
          )).rejects.toMatchObject({
            code: '55000',
          })
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      }

      const processorCandidateFixture = (
        identity: string,
        merchantReferenceId = `tsrr${createHash('sha256')
          .update(`processor-hardening-attempt:${identity}`)
          .digest('hex')
          .slice(0, 16)}`,
      ) => {
        const candidateSha256 = createHash('sha256')
          .update(`processor-hardening-candidate:${identity}`)
          .digest('hex')
        return {
          id: `ancand_${candidateSha256}`,
          candidateSha256,
          normalizedObservationId:
            `anobs_${createHash('sha256')
              .update(`processor-hardening-observation:${identity}`)
              .digest('hex')}`,
          sourceEventId: `sandbox:processor-hardening-${identity}`,
          transactionId: authnetTransactionIdFor(
            `processor-hardening-child:${identity}`,
          ),
          parentTransactionId: authnetTransactionIdFor(
            `processor-hardening-parent:${identity}`,
          ),
          merchantReferenceId,
          payloadSha256: createHash('sha256')
            .update(`processor-hardening-payload:${identity}`)
            .digest('hex'),
          amountCents: 7_140,
        }
      }

      const insertProcessorCandidate = (
        client: PoolClient,
        fixture: ReturnType<typeof processorCandidateFixture>,
      ) => client.query(
        `INSERT INTO public.tradesea_reset_processor_candidates (
           id,
           candidate_sha256,
           normalized_observation_id,
           processor_environment,
           source,
           source_event_id,
           event_type,
           transaction_id,
           parent_transaction_id,
           merchant_reference_id,
           transaction_type,
           transaction_status,
           amount_cents,
           currency,
           payload_sha256,
           evidence_json,
           source_observed_at
         )
         VALUES (
           $1, $2, $3, 'sandbox', 'authnet_reporting', $4,
           'authnet.reporting.refund.settled', $5, $6, $7,
           'refundTransaction', 'refundSettledSuccessfully',
           $8, 'usd', $9, '{}'::jsonb, clock_timestamp()
         )`,
        [
          fixture.id,
          fixture.candidateSha256,
          fixture.normalizedObservationId,
          fixture.sourceEventId,
          fixture.transactionId,
          fixture.parentTransactionId,
          fixture.merchantReferenceId,
          fixture.amountCents,
          fixture.payloadSha256,
        ],
      )

      const withRollback = async (
        run: (client: PoolClient) => Promise<void>,
      ) => {
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await run(client)
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      }

      it('installs one durable marker, exact paths, and an exact catalog assertion', async () => {
        const installedMarker = await marker()
        expect(installedMarker.rows).toHaveLength(1)
        expect(installedMarker.rows[0].migration_key).toBe(
          TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY,
        )
        await expectPinnedFunctionConfigs()
        await expect(sql.query(
          getTradeseaResetProcessorHardeningCatalogAssertionsSql(),
        )).resolves.toBeDefined()
      }, 30_000)

      it('ignores forged temp migration markers on reused pool connections', async () => {
        const seededClients: PoolClient[] = []
        try {
          for (let index = 0; index < 20; index++) {
            seededClients.push(
              await localPostgresPool!.connect(),
            )
          }
          await Promise.all(seededClients.map(async client => {
            await client.query(
              'DROP TABLE IF EXISTS pg_temp.app_schema_migrations',
            )
            await client.query(
              `CREATE TEMP TABLE app_schema_migrations
                 (
                   LIKE public.app_schema_migrations
                   INCLUDING DEFAULTS
                 )`,
            )
            await client.query(
              `INSERT INTO pg_temp.app_schema_migrations (
                 migration_key
               )
               VALUES ($1)`,
              [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
            )
          }))
          await seededClients[0].query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
          )
        } finally {
          for (const client of seededClients) client.release()
        }

        try {
          const initialization = await db.initDatabase()
          expect(initialization.error ?? '').not.toMatch(
            /tradesea_reset_processor_hardening/,
          )
          expect((await marker()).rows).toHaveLength(1)
          await expectPinnedFunctionConfigs()
        } finally {
          const cleanupClients: PoolClient[] = []
          try {
            for (let index = 0; index < 20; index++) {
              cleanupClients.push(
                await localPostgresPool!.connect(),
              )
            }
            await Promise.all(cleanupClients.map(client => client.query(
              'DROP TABLE IF EXISTS pg_temp.app_schema_migrations',
            )))
          } finally {
            for (const client of cleanupClients) client.release()
          }
          await restoreHardenedContract()
        }
      }, 60_000)

      it('preserves marker time and function OIDs/hashes on cold-start rerun', async () => {
        const before = {
          marker: (await marker()).rows,
          functions: await functionIdentities(),
        }
        expect(before.marker).toHaveLength(1)
        expect(before.functions).toHaveLength(processorFunctions.length)

        await expect(db.initDatabase()).resolves.toMatchObject({
          success: true,
        })

        expect({
          marker: (await marker()).rows,
          functions: await functionIdentities(),
        }).toEqual(before)
        await expectPinnedFunctionConfigs()
      }, 30_000)

      it('repins a simulated markerless legacy install without replacing functions', async () => {
        const beforeFunctions = await functionIdentities()
        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
          )
          await sql.query(resetFunctionConfigsSql)
          expect((await marker()).rows).toHaveLength(0)
          expect(
            (await functionContracts()).rows.every(
              installed => installed.proconfig === null,
            ),
          ).toBe(true)

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })

          expect((await marker()).rows).toHaveLength(1)
          await expectPinnedFunctionConfigs()
          expect(await functionIdentities()).toEqual(beforeFunctions)
        } finally {
          await restoreHardenedContract()
        }
      }, 30_000)

      it('refuses to stamp its marker over weakened B3A.1 or B3B2a predecessors', async () => {
        const b3aFunction =
          'public.enforce_tradesea_reset_refund_attempt_admission()'
        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
          )
          await sql.query(
            `ALTER FUNCTION ${b3aFunction} RESET search_path`,
          )

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: false,
            error: expect.stringMatching(
              /tradesea_reset_processor_hardening_v1/,
            ),
          })
          expect((await marker()).rows).toHaveLength(0)
        } finally {
          await sql.query(
            `ALTER FUNCTION ${b3aFunction}
               SET search_path = pg_catalog, public, pg_temp`,
          )
          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })
          await restoreHardenedContract()
        }

        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
          )
          await sql.query(`
            CREATE TRIGGER zzz_it_processor_hardening_b3b2a
            BEFORE INSERT
            ON public.tradesea_reset_refund_work_items
            FOR EACH ROW
            EXECUTE FUNCTION public.admit_trs_refund_work_item();
            ALTER TABLE public.tradesea_reset_refund_work_items
              ENABLE ALWAYS TRIGGER
                zzz_it_processor_hardening_b3b2a
          `)

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: false,
            error: expect.stringMatching(
              /tradesea_reset_processor_hardening_v1/,
            ),
          })
          expect((await marker()).rows).toHaveLength(0)
        } finally {
          await sql.query(`
            DROP TRIGGER IF EXISTS
              zzz_it_processor_hardening_b3b2a
              ON public.tradesea_reset_refund_work_items
          `)
          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })
          await restoreHardenedContract()
        }
      }, 60_000)

      it('lets the legacy CREATE OR REPLACE path repair config before the late assertion', async () => {
        const signature =
          'public.enforce_tradesea_reset_processor_identity_claim()'
        const beforeFunctions = await functionIdentities()
        try {
          await sql.query(
            `ALTER FUNCTION ${signature} RESET search_path`,
          )
          const tampered = await functionContracts()
          expect(
            tampered.rows.find(
              row => row.function_signature === signature,
            )?.proconfig,
          ).toBeNull()

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })

          await expectPinnedFunctionConfigs()
          expect(await functionIdentities()).toEqual(beforeFunctions)
        } finally {
          await restoreHardenedContract()
        }
      }, 30_000)

      it('rejects inexact functions, trigger topology, and relation posture transactionally', async () => {
        await expectCatalogCorruptionRejected(`
          ALTER FUNCTION
            public.enforce_tradesea_reset_processor_identity_claim()
            RESET search_path
        `)
        await expectCatalogCorruptionRejected(`
          ALTER FUNCTION
            public.enforce_tradesea_reset_processor_identity_claim()
            SET search_path = pg_catalog, public
        `)
        await expectCatalogCorruptionRejected(`
          ALTER FUNCTION
            public.enforce_tradesea_reset_processor_identity_claim()
            SET work_mem = '4MB'
        `)
        await expectCatalogCorruptionRejected(`
          CREATE OR REPLACE FUNCTION
            public.stamp_tradesea_reset_processor_candidate()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          SET search_path = pg_catalog, public, pg_temp
          AS $weakened$
          BEGIN
            RETURN NEW;
          END
          $weakened$
        `)
        await expectCatalogCorruptionRejected(`
          DROP TRIGGER
            trg_tradesea_reset_processor_candidates_admission
            ON public.tradesea_reset_processor_candidates;
          CREATE TRIGGER
            trg_tradesea_reset_processor_candidates_admission
          BEFORE INSERT
          ON public.tradesea_reset_processor_candidates
          FOR EACH ROW
          WHEN (FALSE)
          EXECUTE FUNCTION
            public.stamp_tradesea_reset_processor_candidate();
          ALTER TABLE public.tradesea_reset_processor_candidates
            ENABLE ALWAYS TRIGGER
              trg_tradesea_reset_processor_candidates_admission
        `)
        await expectCatalogCorruptionRejected(`
          DROP TRIGGER
            trg_tradesea_reset_processor_identity_claims_admission
            ON public.tradesea_reset_processor_identity_claims;
          CREATE TRIGGER
            trg_tradesea_reset_processor_identity_claims_admission
          BEFORE INSERT
          ON public.tradesea_reset_processor_identity_claims
          FOR EACH ROW
          EXECUTE FUNCTION
            public.reject_tradesea_reset_processor_evidence_mutation();
          ALTER TABLE public.tradesea_reset_processor_identity_claims
            ENABLE ALWAYS TRIGGER
              trg_tradesea_reset_processor_identity_claims_admission
        `)
        await expectCatalogCorruptionRejected(`
          CREATE TRIGGER zzz_it_processor_hardening_extra
          BEFORE INSERT
          ON public.tradesea_reset_processor_candidates
          FOR EACH ROW
          EXECUTE FUNCTION
            public.stamp_tradesea_reset_processor_candidate();
          ALTER TABLE public.tradesea_reset_processor_candidates
            ENABLE ALWAYS TRIGGER
              zzz_it_processor_hardening_extra
        `)
        await expectCatalogCorruptionRejected(`
          ALTER TABLE
            public.tradesea_reset_processor_transaction_claims
            SET UNLOGGED
        `)
        await expectCatalogCorruptionRejected(`
          ALTER TABLE public.tradesea_reset_processor_candidates
            ENABLE ROW LEVEL SECURITY
        `)
        await expectCatalogCorruptionRejected(`
          CREATE TABLE public.it_processor_hardening_parent
            (
              LIKE
                public.tradesea_reset_processor_transaction_claims
            );
          ALTER TABLE
            public.tradesea_reset_processor_transaction_claims
            INHERIT public.it_processor_hardening_parent
        `)
      }, 60_000)

      it('does not stamp a marker over committed unexpected topology', async () => {
        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY],
          )
          await sql.query(
            `CREATE TRIGGER zzz_it_processor_hardening_markerless
             BEFORE INSERT
             ON public.tradesea_reset_processor_candidates
             FOR EACH ROW
             EXECUTE FUNCTION
               public.stamp_tradesea_reset_processor_candidate();
             ALTER TABLE public.tradesea_reset_processor_candidates
               ENABLE ALWAYS TRIGGER
                 zzz_it_processor_hardening_markerless`,
          )

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: false,
            error: expect.stringMatching(
              /tradesea_reset_processor_hardening/,
            ),
          })
          expect((await marker()).rows).toHaveLength(0)
        } finally {
          await sql.query(
            `DROP TRIGGER IF EXISTS
               zzz_it_processor_hardening_markerless
               ON public.tradesea_reset_processor_candidates`,
          )
          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })
          await restoreHardenedContract()
        }
      }, 60_000)

      it('ignores forged pg_temp authority for public claims and observations', async () => {
        await withRollback(async client => {
          const publicCandidate =
            processorCandidateFixture('shadow-identity-public')
          const forgedCandidate =
            processorCandidateFixture('shadow-identity-forged')
          await insertProcessorCandidate(client, publicCandidate)
          await client.query(`
            CREATE TEMP TABLE tradesea_reset_processor_candidates
              (
                LIKE public.tradesea_reset_processor_candidates
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            INSERT INTO pg_temp.tradesea_reset_processor_candidates
            SELECT *
              FROM public.tradesea_reset_processor_candidates
             WHERE id = '${publicCandidate.id}';
            UPDATE pg_temp.tradesea_reset_processor_candidates
               SET normalized_observation_id =
                     '${forgedCandidate.normalizedObservationId}',
                   source_event_id =
                     '${forgedCandidate.sourceEventId}',
                   transaction_id =
                     '${forgedCandidate.transactionId}'
          `)
          await client.query(
            `SET LOCAL search_path = pg_temp, public, pg_catalog`,
          )

          await expect(client.query(
            `INSERT INTO
               public.tradesea_reset_processor_identity_claims (
                 candidate_id,
                 normalized_observation_id,
                 processor_environment,
                 source,
                 source_event_id,
                 transaction_id
               )
             VALUES (
               $1, $2, 'sandbox', 'authnet_reporting', $3, $4
             )`,
            [
              publicCandidate.id,
              forgedCandidate.normalizedObservationId,
              forgedCandidate.sourceEventId,
              forgedCandidate.transactionId,
            ],
          )).rejects.toMatchObject({
            code: '23514',
            constraint:
              'ck_tradesea_reset_processor_identity_claim',
          })
        })

        await withRollback(async client => {
          const publicCandidate =
            processorCandidateFixture('shadow-transaction-public')
          const forgedCandidate =
            processorCandidateFixture('shadow-transaction-forged')
          await insertProcessorCandidate(client, publicCandidate)
          await client.query(
            `INSERT INTO
               public.tradesea_reset_processor_identity_claims (
                 candidate_id,
                 normalized_observation_id,
                 processor_environment,
                 source,
                 source_event_id,
                 transaction_id
               )
             VALUES (
               $1, $2, 'sandbox', 'authnet_reporting', $3, $4
             )`,
            [
              publicCandidate.id,
              publicCandidate.normalizedObservationId,
              publicCandidate.sourceEventId,
              publicCandidate.transactionId,
            ],
          )
          await client.query(`
            CREATE TEMP TABLE tradesea_reset_processor_candidates
              (
                LIKE public.tradesea_reset_processor_candidates
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            CREATE TEMP TABLE
              tradesea_reset_processor_identity_claims
              (
                LIKE public.tradesea_reset_processor_identity_claims
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            INSERT INTO pg_temp.tradesea_reset_processor_candidates
            SELECT *
              FROM public.tradesea_reset_processor_candidates
             WHERE id = '${publicCandidate.id}';
            UPDATE pg_temp.tradesea_reset_processor_candidates
               SET transaction_id =
                     '${forgedCandidate.transactionId}',
                   parent_transaction_id =
                     '${forgedCandidate.parentTransactionId}',
                   merchant_reference_id =
                     '${forgedCandidate.merchantReferenceId}';
            INSERT INTO
              pg_temp.tradesea_reset_processor_identity_claims
            SELECT *
              FROM public.tradesea_reset_processor_identity_claims
             WHERE candidate_id = '${publicCandidate.id}'
          `)
          await client.query(
            `SET LOCAL search_path = pg_temp, public, pg_catalog`,
          )

          await expect(client.query(
            `INSERT INTO
               public.tradesea_reset_processor_transaction_claims (
                 processor_environment,
                 transaction_id,
                 parent_transaction_id,
                 merchant_reference_id,
                 transaction_type,
                 transaction_status,
                 amount_cents,
                 currency,
                 first_candidate_id
               )
             VALUES (
               'sandbox', $1, $2, $3, 'refundTransaction',
               'refundSettledSuccessfully', $4, 'usd', $5
             )`,
            [
              forgedCandidate.transactionId,
              forgedCandidate.parentTransactionId,
              forgedCandidate.merchantReferenceId,
              forgedCandidate.amountCents,
              publicCandidate.id,
            ],
          )).rejects.toMatchObject({
            code: '23514',
            constraint:
              'ck_tradesea_reset_processor_transaction_claim',
          })
        })

        const prepared =
          await prepareResetRefundPending(
            'proc-hard-shadow-observation',
          )
        const attemptId = `tsrr${createHash('sha256')
          .update('processor-hardening-shadow-observation-attempt')
          .digest('hex')
          .slice(0, 16)}`
        const attempt = await resetRefund.claimTradeseaResetRefund({
          intentId: prepared.intentId,
          kind: 'refund',
          claimToken: 'processor-hardening-shadow-observation-claim',
          claimedBy:
            'integration-processor-hardening-shadow-observation',
          attemptId,
        })
        expect(attempt).not.toBeNull()

        const generatedObservationCandidate =
          processorCandidateFixture(
            'shadow-observation-public',
            attemptId,
          )
        const publicCandidate = {
          ...generatedObservationCandidate,
          parentTransactionId: prepared.parentAuthnetTransId,
          amountCents: prepared.amountCents,
        }
        const insertObservationAgainstShadowAuthority = async (
          client: PoolClient,
          unpinFunction: boolean,
        ) => {
          await insertProcessorCandidate(client, publicCandidate)
          await client.query(`
            CREATE TEMP TABLE tradesea_reset_refund_attempts
              (
                LIKE public.tradesea_reset_refund_attempts
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            CREATE TEMP TABLE tradesea_reset_purchase_intents
              (
                LIKE public.tradesea_reset_purchase_intents
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            CREATE TEMP TABLE tradesea_reset_processor_candidates
              (
                LIKE public.tradesea_reset_processor_candidates
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            CREATE TEMP TABLE
              tradesea_reset_processor_candidate_outcomes
              (
                LIKE
                  public.tradesea_reset_processor_candidate_outcomes
                INCLUDING DEFAULTS
              )
              ON COMMIT DROP;
            INSERT INTO pg_temp.tradesea_reset_refund_attempts
            SELECT *
              FROM public.tradesea_reset_refund_attempts
             WHERE id = '${attemptId}';
            INSERT INTO pg_temp.tradesea_reset_purchase_intents
            SELECT *
              FROM public.tradesea_reset_purchase_intents
             WHERE id = '${prepared.intentId}';
            UPDATE pg_temp.tradesea_reset_refund_attempts
               SET request_sha256 = REPEAT('a', 64),
                   request_started_at =
                     clock_timestamp() - INTERVAL '1 minute',
                   processor_environment = 'sandbox';
            INSERT INTO pg_temp.tradesea_reset_processor_candidates
            SELECT *
              FROM public.tradesea_reset_processor_candidates
             WHERE id = '${publicCandidate.id}';
            INSERT INTO
              pg_temp.tradesea_reset_processor_candidate_outcomes (
                id,
                candidate_id,
                disposition,
                reason_code,
                matched_attempt_id,
                matched_intent_id
              )
            VALUES (
              'anok_${publicCandidate.candidateSha256}',
              '${publicCandidate.id}',
              'accepted',
              'exact_attempt_match',
              '${attemptId}',
              '${prepared.intentId}'
            )
          `)
          if (unpinFunction) {
            await client.query(
              `ALTER FUNCTION
                 public.enforce_tradesea_reset_processor_observation_admission()
                 RESET search_path`,
            )
          }
          await client.query(
            `SET LOCAL search_path = pg_temp, public, pg_catalog`,
          )

          return client.query(
            `INSERT INTO
               public.tradesea_reset_processor_observations (
                 id,
                 intent_id,
                 attempt_id,
                 source,
                 processor_environment,
                 candidate_id,
                 source_event_id,
                 event_type,
                 transaction_id,
                 parent_transaction_id,
                 merchant_reference_id,
                 transaction_type,
                 transaction_status,
                 amount_cents,
                 currency,
                 payload_sha256,
                 evidence_json,
                 source_observed_at
             )
             VALUES (
               $1, $2, $3, 'authnet_reporting', 'sandbox',
               $4::varchar, $5,
               'authnet.reporting.refund.settled', $6, $7, $3,
               'refundTransaction', 'refundSettledSuccessfully',
               $8, 'usd', $9, '{}'::jsonb,
               (
                 SELECT source_observed_at
                   FROM public.tradesea_reset_processor_candidates
                  WHERE id = $4::varchar
               )
             )`,
            [
              publicCandidate.normalizedObservationId,
              prepared.intentId,
              attemptId,
              publicCandidate.id,
              publicCandidate.sourceEventId,
              publicCandidate.transactionId,
              prepared.parentAuthnetTransId,
              prepared.amountCents,
              publicCandidate.payloadSha256,
            ],
          )
        }

        await withRollback(async client => {
          await expect(
            insertObservationAgainstShadowAuthority(client, true),
          ).resolves.toMatchObject({
            rowCount: 1,
          })
        })
        await expectPinnedFunctionConfigs()

        await withRollback(async client => {
          await expect(
            insertObservationAgainstShadowAuthority(client, false),
          ).rejects.toMatchObject({
            code: '23514',
            constraint:
              'ck_tradesea_reset_processor_observation_admission',
          })
        })
      }, 60_000)
    })

    describe('TradeSea Stage 4B-B3A search-path hardening', () => {
      const functionNames = [
        'enforce_tradesea_reset_refund_attempt_admission',
        'enforce_tradesea_reset_refund_attempt_history',
        'enforce_tradesea_reset_refund_chain',
        'enforce_trs_settled_parent_materialization',
        'enforce_trs_void_refusal_materialization',
        'reject_trs_void_no_effect_mutation',
        'stamp_trs_settled_parent_observation',
        'stamp_trs_void_no_effect_probe',
        'stamp_trs_void_refusal_observation',
      ] as const
      const expectedFunctionConfig = [
        'search_path=pg_catalog, public, pg_temp',
      ]
      const resetFunctionConfigsSql = functionNames
        .map(name =>
          `ALTER FUNCTION public.${name}() RESET search_path`,
        )
        .join(';\n')
      const pinFunctionConfigsSql = functionNames
        .map(name =>
          `ALTER FUNCTION public.${name}()
             SET search_path = pg_catalog, public, pg_temp`,
        )
        .join(';\n')

      const marker = () => sql.query(
        `SELECT migration_key, applied_at
           FROM public.app_schema_migrations
          WHERE migration_key = $1`,
        [TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY],
      )

      const functionConfigs = () => sql.query(
        `SELECT installed.proname AS function_name,
                installed.proconfig
           FROM pg_catalog.pg_proc AS installed
           JOIN pg_catalog.pg_namespace AS function_schema
             ON function_schema.oid = installed.pronamespace
          WHERE function_schema.nspname = 'public'
            AND installed.proname = ANY($1::text[])
            AND pg_catalog.pg_get_function_identity_arguments(
                  installed.oid
                ) = ''
          ORDER BY installed.proname`,
        [[...functionNames]],
      )

      const functionAndTriggerOids = () => sql.query(
        `SELECT object_kind, object_name, object_oid
           FROM (
             SELECT 'function'::text AS object_kind,
                    installed.proname::text AS object_name,
                    installed.oid::text AS object_oid
               FROM pg_catalog.pg_proc AS installed
               JOIN pg_catalog.pg_namespace AS function_schema
                 ON function_schema.oid = installed.pronamespace
              WHERE function_schema.nspname = 'public'
                AND installed.proname = ANY($1::text[])
                AND pg_catalog.pg_get_function_identity_arguments(
                      installed.oid
                    ) = ''
             UNION ALL
             SELECT 'trigger'::text,
                    installed_trigger.tgname::text,
                    installed_trigger.oid::text
               FROM pg_catalog.pg_trigger AS installed_trigger
               JOIN pg_catalog.pg_proc AS trigger_function
                 ON trigger_function.oid = installed_trigger.tgfoid
               JOIN pg_catalog.pg_namespace AS function_schema
                 ON function_schema.oid =
                    trigger_function.pronamespace
              WHERE NOT installed_trigger.tgisinternal
                AND function_schema.nspname = 'public'
                AND trigger_function.proname = ANY($1::text[])
                AND pg_catalog.pg_get_function_identity_arguments(
                      trigger_function.oid
                    ) = ''
           ) AS objects
          ORDER BY object_kind, object_name`,
        [[...functionNames]],
      )

      const expectPinnedFunctionConfigs = async () => {
        const configs = await functionConfigs()
        expect(configs.rows).toEqual(
          [...functionNames]
            .sort()
            .map(functionName => ({
              function_name: functionName,
              proconfig: expectedFunctionConfig,
            })),
        )
      }

      const restoreHardenedContract = async () => {
        await sql.query(pinFunctionConfigsSql)
        await sql.query(
          `INSERT INTO public.app_schema_migrations (migration_key)
           VALUES ($1)
           ON CONFLICT (migration_key) DO NOTHING`,
          [TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY],
        )
      }

      it('installs one durable marker and pins all nine function paths', async () => {
        const installedMarker = await marker()
        expect(installedMarker.rows).toHaveLength(1)
        expect(installedMarker.rows[0].migration_key).toBe(
          TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY,
        )
        await expectPinnedFunctionConfigs()
        await expect(
          sql.query(
            getTradeseaResetVoidNoEffectCatalogAssertionsSql(),
          ),
        ).resolves.toBeDefined()
      }, 30_000)

      it('keeps the marker timestamp and function/trigger OIDs stable on rerun', async () => {
        const before = {
          marker: (await marker()).rows,
          objects: (await functionAndTriggerOids()).rows,
        }
        expect(before.marker).toHaveLength(1)
        expect(
          before.objects.filter(
            object => object.object_kind === 'function',
          ),
        ).toHaveLength(functionNames.length)

        await expect(db.initDatabase()).resolves.toMatchObject({
          success: true,
        })

        const after = {
          marker: (await marker()).rows,
          objects: (await functionAndTriggerOids()).rows,
        }
        expect(after).toEqual(before)
        await expectPinnedFunctionConfigs()
      }, 30_000)

      it('upgrades a markerless unpinned B3A install without replacing functions or triggers', async () => {
        const beforeOids = (await functionAndTriggerOids()).rows
        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY],
          )
          await sql.query(resetFunctionConfigsSql)
          expect((await marker()).rows).toHaveLength(0)
          expect(
            (await functionConfigs()).rows.every(
              installed => installed.proconfig === null,
            ),
          ).toBe(true)

          await expect(db.initDatabase()).resolves.toMatchObject({
            success: true,
          })

          expect((await marker()).rows).toHaveLength(1)
          await expectPinnedFunctionConfigs()
          expect((await functionAndTriggerOids()).rows).toEqual(
            beforeOids,
          )
        } finally {
          await restoreHardenedContract()
        }
      }, 30_000)

      it('fails closed on marker/config contradictions and inexact settings', async () => {
        try {
          await sql.query(
            `ALTER FUNCTION
               public.enforce_tradesea_reset_refund_attempt_admission()
               RESET search_path`,
          )
          const configTamper = await db.initDatabase()
          expect(configTamper.success).toBe(false)
          expect(configTamper.error).toMatch(
            /tradesea_reset_void_no_effect.*catalog_assertions/,
          )
          expect((await marker()).rows).toHaveLength(1)
          expect(
            (await functionConfigs()).rows.find(
              installed =>
                installed.function_name ===
                'enforce_tradesea_reset_refund_attempt_admission',
            )?.proconfig,
          ).toBeNull()
        } finally {
          await sql.query(pinFunctionConfigsSql)
        }

        try {
          await sql.query(
            `ALTER FUNCTION
               public.enforce_tradesea_reset_refund_attempt_admission()
               SET search_path = pg_catalog, public`,
          )
          await expect(db.initDatabase()).resolves.toMatchObject({
            success: false,
            error: expect.stringMatching(
              /tradesea_reset_void_no_effect.*catalog_assertions/,
            ),
          })
        } finally {
          await sql.query(pinFunctionConfigsSql)
        }

        try {
          await sql.query(
            `ALTER FUNCTION
               public.enforce_tradesea_reset_refund_attempt_admission()
               SET work_mem = '4MB'`,
          )
          await expect(db.initDatabase()).resolves.toMatchObject({
            success: false,
            error: expect.stringMatching(
              /tradesea_reset_void_no_effect.*catalog_assertions/,
            ),
          })
        } finally {
          await sql.query(
            `ALTER FUNCTION
               public.enforce_tradesea_reset_refund_attempt_admission()
               RESET work_mem`,
          )
        }

        try {
          await sql.query(
            `DELETE FROM public.app_schema_migrations
              WHERE migration_key = $1`,
            [TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY],
          )
          const markerTamper = await db.initDatabase()
          expect(markerTamper.success).toBe(false)
          expect(markerTamper.error).toMatch(
            /tradesea_reset_void_no_effect.*catalog_assertions/,
          )
          expect((await marker()).rows).toHaveLength(0)
          await expectPinnedFunctionConfigs()
        } finally {
          await restoreHardenedContract()
        }
      }, 60_000)

      it('ignores forged pg_temp payment and intent authority during attempt admission', async () => {
        const prepared =
          await prepareResetRefundPending('b3a-search-path-shadow')
        const attemptId = `tsrr${createHash('sha256')
          .update('b3a-search-path-shadow-attempt')
          .digest('hex')
          .slice(0, 16)}`
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await client.query(
            `CREATE TEMP TABLE payments
               (LIKE public.payments INCLUDING DEFAULTS)
             ON COMMIT DROP;
             CREATE TEMP TABLE tradesea_reset_purchase_intents
               (
                 LIKE public.tradesea_reset_purchase_intents
                 INCLUDING DEFAULTS
               )
             ON COMMIT DROP`,
          )
          await client.query(
            `INSERT INTO pg_temp.payments
             SELECT public_payment.*
               FROM public.payments AS public_payment
              WHERE public_payment.id = $1`,
            [prepared.paymentId],
          )
          await client.query(
            `INSERT INTO pg_temp.tradesea_reset_purchase_intents
             SELECT public_intent.*
               FROM public.tradesea_reset_purchase_intents AS public_intent
              WHERE public_intent.id = $1`,
            [prepared.intentId],
          )
          await client.query(
            `UPDATE public.payments
                SET status = 'failed'
              WHERE id = $1`,
            [prepared.paymentId],
          )
          await client.query(
            `UPDATE public.tradesea_reset_purchase_intents
                SET dispute_state = 'review',
                    chargeback_family_id =
                      'it-b3a-search-path-shadow-family',
                    chargeback_observed_at = clock_timestamp()
              WHERE id = $1`,
            [prepared.intentId],
          )
          await client.query(
            `SET LOCAL search_path = pg_temp, public, pg_catalog`,
          )

          await expect(client.query(
            `INSERT INTO public.tradesea_reset_refund_attempts (
               id,
               intent_id,
               ordinal,
               kind,
               state,
               parent_authnet_trans_id,
               amount_cents,
               currency,
               claim_token,
               claimed_by,
               lease_expires_at
             )
             VALUES (
               $1, $2, 1, 'refund', 'claimed', $3, $4, 'usd',
               'b3a-search-path-shadow-claim',
               'integration-b3a-search-path-shadow',
               clock_timestamp() + INTERVAL '5 minutes'
             )`,
            [
              attemptId,
              prepared.intentId,
              prepared.parentAuthnetTransId,
              prepared.amountCents,
            ],
          )).rejects.toMatchObject({
            code: '23514',
            constraint:
              'ck_tradesea_reset_refund_attempt_admission',
          })
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }
      }, 30_000)
    })

    describe('TradeSea Stage 4B-B3A void no-effect proof', () => {
      const b3aAttemptId = (identity: string) =>
        `tsrr${createHash('sha256')
          .update(`b3a-attempt:${identity}`)
          .digest('hex')
          .slice(0, 16)}`

      const b3aProbeId = (identity: string) =>
        `anprb_${createHash('sha256')
          .update(`b3a-probe:${identity}`)
          .digest('hex')
          .slice(0, 32)}`

      const beginB3aVoid = async (identity: string) => {
        const prepared = await prepareResetRefundPending(identity)
        const requestSha256 = createHash('sha256')
          .update(`b3a-void-request:${identity}`)
          .digest('hex')
        const attempt = await resetRefund.claimTradeseaResetRefund({
          intentId: prepared.intentId,
          kind: 'void',
          claimToken: `b3a-${identity}-claim`,
          claimedBy: `integration-b3a-${identity}`,
          attemptId: b3aAttemptId(identity),
        })
        expect(attempt).not.toBeNull()
        await expect(resetRefund.beginTradeseaResetRefundRequest({
          intentId: prepared.intentId,
          attemptId: attempt!.id,
          claimToken: attempt!.claimToken,
          requestSha256,
        })).resolves.toBe(true)
        return {
          prepared,
          attempt: attempt!,
          requestSha256,
        }
      }

      const refusalFor = (input: Awaited<
        ReturnType<typeof beginB3aVoid>
      >) => normalizeAuthnetVoidRefusalEvidence({
        processorEnvironment: 'sandbox',
        attemptId: input.attempt.id,
        requestSha256: input.requestSha256,
        createTransactionResponse: {
          refId: input.attempt.id,
          messages: {
            resultCode: 'Ok',
            message: [{
              code: 'I00001',
              text: 'Successful.',
            }],
          },
          transactionResponse: {
            responseCode: '3',
            transId: '0',
            errors: [{
              errorCode: '33',
              errorText: 'The void request was not approved.',
            }],
          },
        },
      })

      const refuseB3aVoid = async (identity: string) => {
        const started = await beginB3aVoid(identity)
        const refusal = refusalFor(started)
        await expect(resetRefund.recordTradeseaResetVoidRefusal({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence: refusal,
        })).resolves.toBe('recorded')
        return { ...started, refusal }
      }

      const settledParentFor = (input: {
        started: Awaited<ReturnType<typeof refuseB3aVoid>>
        probeId: string
        identity: string
        amountCents?: number
        processorEnvironment?: 'sandbox' | 'production'
      }) => {
        const amountCents =
          input.amountCents ?? input.started.prepared.amountCents
        const amount = (amountCents / 100).toFixed(2)
        return normalizeAuthnetSettledChargeEvidence({
          processorEnvironment:
            input.processorEnvironment ?? 'sandbox',
          probeId: input.probeId,
          transactionDetailsResponse: {
            messages: {
              resultCode: 'Ok',
              message: [{
                code: 'I00001',
                text: 'Successful.',
              }],
            },
            transaction: {
              transId: input.started.prepared.parentAuthnetTransId,
              transactionType: 'authCaptureTransaction',
              transactionStatus: 'settledSuccessfully',
              responseCode: 1,
              order: {
                invoiceNumber:
                  input.started.prepared.merchantReferenceId,
              },
              authAmount: amount,
              settleAmount: amount,
              batch: {
                batchId: authnetTransactionIdFor(
                  `b3a-batch:${input.identity}`,
                ),
                settlementState: 'settledSuccessfully',
                settlementTimeUTC: '2026-07-29T12:00:00.000Z',
              },
            },
          },
        })
      }

      const confirmB3aVoidNoEffect = async (identity: string) => {
        const started = await refuseB3aVoid(identity)
        const probeId = b3aProbeId(identity)
        const probe =
          await resetRefund.beginTradeseaResetVoidNoEffectProbe({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            probeId,
          })
        expect(probe).not.toBeNull()
        const evidence = settledParentFor({
          started,
          probeId,
          identity,
        })
        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence,
        })).resolves.toBe('confirmed')
        return { started, probeId, evidence }
      }

      const terminalVoidFor = (
        confirmed: Awaited<
          ReturnType<typeof confirmB3aVoidNoEffect>
        >,
        identity: string,
      ): TradeseaResetProcessorObservation => canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_webhook' as const,
        sourceEventId: `sandbox:it-b3a-late-void-${identity}`,
        eventType: 'net.authorize.payment.void.created',
        transactionId:
          confirmed.started.prepared.parentAuthnetTransId,
        parentTransactionId:
          confirmed.started.prepared.parentAuthnetTransId,
        merchantReferenceId: confirmed.started.attempt.id,
        transactionType: 'voidTransaction' as const,
        transactionStatus: 'voided',
        amountCents: confirmed.started.prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update(`b3a late terminal void:${identity}`)
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })

      const terminalRefundFor = (
        confirmed: Awaited<
          ReturnType<typeof confirmB3aVoidNoEffect>
        >,
        successorAttemptId: string,
        identity: string,
      ): TradeseaResetProcessorObservation => canonicalObservation({
        processorEnvironment: 'sandbox' as const,
        source: 'authnet_reporting' as const,
        sourceEventId:
          `sandbox:it-b3a-refund-terminal-${identity}`,
        eventType: 'authnet.reporting.refund.settled',
        transactionId: authnetTransactionIdFor(
          `b3a-refund-transaction:${identity}`,
        ),
        parentTransactionId:
          confirmed.started.prepared.parentAuthnetTransId,
        merchantReferenceId: successorAttemptId,
        transactionType: 'refundTransaction' as const,
        transactionStatus: 'refundSettledSuccessfully',
        amountCents: confirmed.started.prepared.amountCents,
        currency: 'usd' as const,
        payloadSha256: createHash('sha256')
          .update(`b3a settled refund:${identity}`)
          .digest('hex'),
        evidence: {},
        sourceObservedAt: new Date().toISOString(),
      })

      const insertRawCandidate = async (
        client: PoolClient,
        observation: TradeseaResetProcessorObservation,
      ) => {
        const candidate = canonicalCandidateFor(observation)
        await client.query(
          `INSERT INTO tradesea_reset_processor_candidates (
             id,
             candidate_sha256,
             normalized_observation_id,
             processor_environment,
             source,
             source_event_id,
             event_type,
             transaction_id,
             parent_transaction_id,
             merchant_reference_id,
             transaction_type,
             transaction_status,
             amount_cents,
             currency,
             payload_sha256,
             evidence_json,
             source_observed_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14, $15, '{}'::jsonb,
             $16::timestamptz
           )`,
          [
            candidate.id,
            candidate.candidateSha256,
            observation.id,
            observation.processorEnvironment,
            observation.source,
            observation.sourceEventId,
            observation.eventType,
            observation.transactionId,
            observation.parentTransactionId,
            observation.merchantReferenceId,
            observation.transactionType,
            observation.transactionStatus,
            observation.amountCents,
            observation.currency,
            observation.payloadSha256,
            observation.sourceObservedAt,
          ],
        )
        return candidate
      }

      it('blocks work claim when a raw late-void contradiction arrives after planning', async () => {
        const identity = 'b3b2a-late-void-before-claim'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const workDigest = createHash('sha256')
          .update(`b3b2a-late-void-work:${identity}`)
          .digest('hex')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: confirmed.started.prepared.intentId,
            processorEnvironment: 'sandbox',
            workItemId: `tsrw_${workDigest.slice(0, 32)}`,
            plannedAttemptId:
              b3aAttemptId(`${identity}-planned-refund`),
          })
        expect(planned).not.toBeNull()

        const terminal = terminalVoidFor(confirmed, identity)
        const client = await localPostgresPool!.connect()
        let open = false
        try {
          await client.query('BEGIN')
          open = true
          await insertRawCandidate(client, terminal)
          await client.query('COMMIT')
          open = false
        } finally {
          if (open) await client.query('ROLLBACK').catch(() => {})
          client.release()
        }

        await expect(
          resetRefundWork.claimNextTradeseaResetRefundWorkItem({
            processorEnvironment: 'sandbox',
            workerId: 'b3b2a-late-void-worker',
            claimToken: 'b3b2a-late-void-token',
          }),
        ).resolves.toBeNull()
        await expect(
          resetRefundWork.supersedeStaleTradeseaResetRefundWorkItem({
            workItemId: planned!.id,
          }),
        ).resolves.toMatchObject({
          state: 'superseded',
          lastOutcomeCode: 'authority_drift',
        })
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
        })
      }, 30_000)

      it('takes a fresh snapshot after a late-void advisory-lock wait', async () => {
        const identity = 'b3b2a-late-void-claim-wait'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const workDigest = createHash('sha256')
          .update(`b3b2a-late-void-work:${identity}`)
          .digest('hex')
        const planned =
          await resetRefundWork.planTradeseaResetRefundWorkItem({
            intentId: confirmed.started.prepared.intentId,
            processorEnvironment: 'sandbox',
            workItemId: `tsrw_${workDigest.slice(0, 32)}`,
            plannedAttemptId:
              b3aAttemptId(`${identity}-planned-refund`),
          })
        expect(planned).not.toBeNull()

        const terminal = terminalVoidFor(confirmed, identity)
        const blocker = await localPostgresPool!.connect()
        let open = false
        let claim:
          | ReturnType<
            typeof resetRefundWork.claimNextTradeseaResetRefundWorkItem
          >
          | undefined
        try {
          await blocker.query('BEGIN')
          open = true
          await blocker.query(
            `SELECT pg_advisory_xact_lock(
               hashtextextended(
                 'tradesea-reset-attempt:' || $1::text,
                 0
               )
             )`,
            [confirmed.started.attempt.id],
          )
          await insertRawCandidate(blocker, terminal)
          claim =
            resetRefundWork.claimNextTradeseaResetRefundWorkItem({
              processorEnvironment: 'sandbox',
              workerId: 'b3b2a-post-lock-worker',
              claimToken: 'b3b2a-post-lock-token',
            })
          await waitForAdvisoryWait(blocker)
          await blocker.query('COMMIT')
          open = false
          await expect(claim).resolves.toBeNull()
        } finally {
          if (open) await blocker.query('ROLLBACK').catch(() => {})
          blocker.release()
          if (claim) await claim.catch(() => {})
        }

        await expect(
          resetRefundWork.supersedeStaleTradeseaResetRefundWorkItem({
            workItemId: planned!.id,
          }),
        ).resolves.toMatchObject({
          state: 'superseded',
          lastOutcomeCode: 'authority_drift',
        })
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
        })
      }, 30_000)

      it('runs the B3A DDL once while keeping cold-start assertions unconditional', async () => {
        const snapshot = async () => {
          const marker = await sql.query(
            `SELECT migration_key, applied_at
               FROM app_schema_migrations
              WHERE migration_key =
                    '2026-07-30-tradesea-reset-void-no-effect-b3a-v1'`,
          )
          const objects = await sql.query(
            `SELECT 'constraint' AS kind,
                    constraint_row.conname AS name,
                    constraint_row.oid::text AS oid
               FROM pg_constraint AS constraint_row
              WHERE constraint_row.conname LIKE 'ck_trs_void_%'
                 OR constraint_row.conname LIKE 'ck_trs_settled_%'
                 OR constraint_row.conname LIKE 'fk_trs_void_%'
                 OR constraint_row.conname LIKE 'fk_trs_settled_%'
                 OR constraint_row.conname LIKE 'uq_trs_void_%'
                 OR constraint_row.conname LIKE 'uq_trs_settled_%'
                 OR constraint_row.conname IN (
                      'fk_trs_attempt_void_refusal',
                      'fk_trs_attempt_settled_parent'
                    )
              UNION ALL
             SELECT 'trigger',
                    trigger_row.tgname,
                    trigger_row.oid::text
               FROM pg_trigger AS trigger_row
              WHERE NOT trigger_row.tgisinternal
                AND trigger_row.tgname LIKE 'trg_trs_%'
              UNION ALL
             SELECT 'index',
                    index_row.relname,
                    index_row.oid::text
               FROM pg_class AS index_row
              WHERE index_row.relname IN (
                'uq_tradesea_reset_refund_attempt_live',
                'uq_tradesea_reset_refund_attempt_issued_kind',
                'uq_tradesea_reset_refund_attempt_local_resolution',
                'uq_tradesea_reset_refund_attempt_negative_response',
                'uq_tradesea_reset_refund_attempt_no_effect',
                'idx_trs_void_refusal_received',
                'idx_trs_void_probe_started',
                'idx_trs_settled_parent_received'
              )
              ORDER BY kind, name`,
          )
          return {
            marker: marker.rows,
            objects: objects.rows,
          }
        }

        const before = await snapshot()
        expect(before.marker).toHaveLength(1)
        await expect(db.initDatabase()).resolves.toMatchObject({
          success: true,
        })
        await expect(
          sql.query(
            getTradeseaResetVoidNoEffectCatalogAssertionsSql(),
          ),
        ).resolves.toBeDefined()
        const after = await snapshot()
        expect(after).toEqual(before)
      }, 30_000)

      it('uses a fresh marker snapshot after a concurrent migration-lock wait', async () => {
        const migrationKey =
          '2026-07-30-tradesea-reset-void-no-effect-b3a-v1'
        const objectOids = async () => (
          await sql.query(
            `SELECT object_kind, object_name, object_oid
               FROM (
                 SELECT 'constraint' AS object_kind,
                        constraint_row.conname AS object_name,
                        constraint_row.oid::text AS object_oid
                   FROM pg_constraint AS constraint_row
                  WHERE constraint_row.conrelid IN (
                    'tradesea_reset_void_refusal_observations'::regclass,
                    'tradesea_reset_void_no_effect_probes'::regclass,
                    'tradesea_reset_settled_parent_observations'::regclass
                  )
                 UNION ALL
                 SELECT 'trigger',
                        trigger_row.tgname,
                        trigger_row.oid::text
                   FROM pg_trigger AS trigger_row
                  WHERE NOT trigger_row.tgisinternal
                    AND trigger_row.tgname LIKE 'trg_trs_%'
                 UNION ALL
                 SELECT 'index',
                        index_row.relname,
                        index_row.oid::text
                   FROM pg_class AS index_row
                  WHERE index_row.relname LIKE 'idx_trs_%'
                     OR index_row.relname IN (
                       'uq_tradesea_reset_refund_attempt_live',
                       'uq_tradesea_reset_refund_attempt_issued_kind',
                       'uq_tradesea_reset_refund_attempt_local_resolution',
                       'uq_tradesea_reset_refund_attempt_negative_response',
                       'uq_tradesea_reset_refund_attempt_no_effect'
                     )
               ) AS installed
              ORDER BY object_kind, object_name`,
          )
        ).rows

        const before = await objectOids()
        await sql.query(
          `DELETE FROM app_schema_migrations
            WHERE migration_key = $1`,
          [migrationKey],
        )
        const holder = await localPostgresPool!.connect()
        let open = false
        let initialization:
          | Promise<{ success: boolean; error?: string }>
          | undefined
        try {
          await holder.query('BEGIN')
          open = true
          await holder.query(
            `SELECT pg_advisory_xact_lock(
               hashtextextended(
                 'app-schema-migration:' || $1::text,
                 0
               )
             )`,
            [migrationKey],
          )
          await holder.query(
            `INSERT INTO app_schema_migrations (migration_key)
             VALUES ($1)`,
            [migrationKey],
          )
          initialization = db.initDatabase()
          await waitForAdvisoryWait(holder)
          await holder.query('COMMIT')
          open = false
          await expect(initialization).resolves.toMatchObject({
            success: true,
          })
          expect(await objectOids()).toEqual(before)
          const marker = await sql.query(
            `SELECT COUNT(*)::int AS count
               FROM app_schema_migrations
              WHERE migration_key = $1`,
            [migrationKey],
          )
          expect(marker.rows[0].count).toBe(1)
        } finally {
          if (open) await holder.query('ROLLBACK').catch(() => {})
          holder.release()
          if (initialization) await initialization.catch(() => {})
          await sql.query(
            `INSERT INTO app_schema_migrations (migration_key)
             VALUES ($1)
             ON CONFLICT (migration_key) DO NOTHING`,
            [migrationKey],
          )
        }
      }, 30_000)

      it('rejects same-name weakened checks, triggers, and indexes', async () => {
        const assertionSql =
          getTradeseaResetVoidNoEffectCatalogAssertionsSql()
        const assertRejected = async (corruptionSql: string) => {
          const client = await localPostgresPool!.connect()
          let open = false
          try {
            await client.query('BEGIN')
            open = true
            await client.query(corruptionSql)
            await expect(client.query(assertionSql)).rejects.toMatchObject({
              code: '55000',
            })
          } finally {
            if (open) await client.query('ROLLBACK').catch(() => {})
            client.release()
          }
        }

        await assertRejected(`
          ALTER TABLE tradesea_reset_void_refusal_observations
            DROP CONSTRAINT ck_trs_void_refusal_response;
          ALTER TABLE tradesea_reset_void_refusal_observations
            ADD CONSTRAINT ck_trs_void_refusal_response CHECK (TRUE)
        `)
        await assertRejected(`
          CREATE OR REPLACE FUNCTION it_b3a_noop_trigger()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          AS $noop$
          BEGIN
            RETURN NEW;
          END
          $noop$;
          DROP TRIGGER trg_trs_void_probes_admit
            ON tradesea_reset_void_no_effect_probes;
          CREATE TRIGGER trg_trs_void_probes_admit
          BEFORE INSERT
          ON tradesea_reset_void_no_effect_probes
          FOR EACH ROW
          EXECUTE FUNCTION it_b3a_noop_trigger();
          ALTER TABLE tradesea_reset_void_no_effect_probes
            ENABLE ALWAYS TRIGGER trg_trs_void_probes_admit
        `)
        await assertRejected(`
          DROP INDEX uq_tradesea_reset_refund_attempt_issued_kind;
          CREATE UNIQUE INDEX
            uq_tradesea_reset_refund_attempt_issued_kind
            ON tradesea_reset_refund_attempts(
              processor_environment,
              parent_authnet_trans_id,
              kind,
              id
            )
            WHERE request_started_at IS NOT NULL
        `)
        for (const functionName of [
          'stamp_trs_void_refusal_observation',
          'stamp_trs_void_no_effect_probe',
          'stamp_trs_settled_parent_observation',
          'enforce_trs_void_refusal_materialization',
          'enforce_trs_settled_parent_materialization',
          'reject_trs_void_no_effect_mutation',
        ]) {
          await assertRejected(`
            CREATE OR REPLACE FUNCTION ${functionName}()
            RETURNS TRIGGER
            LANGUAGE plpgsql
            AS $weakened$
            BEGIN
              RETURN NEW;
            END
            $weakened$
          `)
        }
      }, 30_000)

      it('records exact refusal evidence without treating the response code as no-effect proof', async () => {
        const started = await beginB3aVoid('void-refusal-only')
        const refusal = refusalFor(started)

        await expect(resetRefund.recordTradeseaResetVoidRefusal({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence: refusal,
        })).resolves.toBe('recorded')
        await expect(resetRefund.recordTradeseaResetVoidRefusal({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence: refusal,
        })).resolves.toBe('replayed')

        const { rows } = await sql.query(
          `SELECT attempt.state AS attempt_state,
                  attempt.negative_response_observation_id,
                  attempt.no_effect_observation_id,
                  attempt.response_trans_id,
                  attempt.response_code,
                  attempt.response_sha256,
                  attempt.submitted_at,
                  intent.state AS intent_state,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  payment.status AS payment_status,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_void_refusal_observations
                     WHERE attempt_id = attempt.id
                  ) AS refusals,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_void_no_effect_probes
                     WHERE attempt_id = attempt.id
                  ) AS probes,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_settled_parent_observations
                     WHERE attempt_id = attempt.id
                  ) AS settled_parents
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS attempt
               ON attempt.id = intent.refund_attempt_id
            WHERE intent.id = $1`,
          [started.prepared.intentId],
        )
        expect(rows[0]).toEqual({
          attempt_state: 'not_approved',
          negative_response_observation_id: refusal.id,
          no_effect_observation_id: null,
          response_trans_id: null,
          response_code: null,
          response_sha256: null,
          submitted_at: null,
          intent_state: 'refund_review',
          refund_attempt_id: started.attempt.id,
          refund_kind: 'void',
          payment_status: 'refund_review',
          refusals: 1,
          probes: 0,
          settled_parents: 0,
        })
      }, 30_000)

      it('preserves the documented outer Error/code-3 refusal envelope', async () => {
        const started = await beginB3aVoid('b3a-error-envelope')
        const refusal = normalizeAuthnetVoidRefusalEvidence({
          processorEnvironment: 'sandbox',
          attemptId: started.attempt.id,
          requestSha256: started.requestSha256,
          createTransactionResponse: {
            refId: started.attempt.id,
            messages: {
              resultCode: 'Error',
              message: [{
                code: 'E00027',
                text: 'The transaction was unsuccessful.',
              }],
            },
            transactionResponse: {
              responseCode: '3',
              transId: '0',
              errors: [{
                errorCode: '33',
                errorText: 'The void request was not approved.',
              }],
            },
          },
        })
        await expect(resetRefund.recordTradeseaResetVoidRefusal({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence: refusal,
        })).resolves.toBe('recorded')

        expect(() => normalizeAuthnetVoidRefusalEvidence({
          processorEnvironment: 'sandbox',
          attemptId: started.attempt.id,
          requestSha256: started.requestSha256,
          createTransactionResponse: {
            refId: started.attempt.id,
            messages: {
              resultCode: 'Error',
              message: [{
                code: 'E00027',
                text: 'The transaction was unsuccessful.',
              }],
            },
            transactionResponse: {
              responseCode: '2',
              transId: '0',
              errors: [{
                errorCode: '33',
                errorText: 'The void request was not approved.',
              }],
            },
          },
        })).toThrow(/response_envelope_conflicts_with_refusal/)
      }, 30_000)

      it('requires a committed probe and exact settled-parent evidence before forcing a refund successor', async () => {
        const started = await refuseB3aVoid('void-no-effect-handoff')
        const probeId = b3aProbeId('void-no-effect-handoff')
        const probe =
          await resetRefund.beginTradeseaResetVoidNoEffectProbe({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            probeId,
          })
        expect(probe).toMatchObject({
          id: probeId,
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          processorEnvironment: 'sandbox',
          parentTransactionId:
            started.prepared.parentAuthnetTransId,
          merchantReferenceId:
            started.prepared.merchantReferenceId,
          amountCents: started.prepared.amountCents,
          currency: 'usd',
        })
        await expect(
          resetRefund.beginTradeseaResetVoidNoEffectProbe({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            probeId: b3aProbeId(
              'void-no-effect-handoff-retry-after-lost-response',
            ),
          }),
        ).resolves.toMatchObject({
          id: probeId,
          startedAt: probe!.startedAt,
        })

        const committedBoundary = await sql.query(
          `SELECT refusal.recorded_txid::text AS refusal_txid,
                  probe.issued_txid::text AS probe_txid,
                  probe.started_at >= refusal.received_at AS ordered
             FROM tradesea_reset_void_refusal_observations AS refusal
             JOIN tradesea_reset_void_no_effect_probes AS probe
               ON probe.refusal_observation_id = refusal.id
            WHERE refusal.id = $1`,
          [started.refusal.id],
        )
        expect(committedBoundary.rows[0].refusal_txid)
          .not.toBe(committedBoundary.rows[0].probe_txid)
        expect(committedBoundary.rows[0].ordered).toBe(true)

        const wrongAmount = settledParentFor({
          started,
          probeId,
          identity: 'void-no-effect-wrong-amount',
          amountCents: started.prepared.amountCents + 1,
        })
        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence: wrongAmount,
        })).resolves.toBeNull()
        const beforeExact = await sql.query(
          `SELECT COUNT(*)::int AS count
             FROM tradesea_reset_settled_parent_observations
            WHERE attempt_id = $1`,
          [started.attempt.id],
        )
        expect(beforeExact.rows[0].count).toBe(0)

        const evidence = settledParentFor({
          started,
          probeId,
          identity: 'void-no-effect-exact',
        })
        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence,
        })).resolves.toBe('confirmed')
        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence,
        })).resolves.toBe('replayed')

        const handedOff = await sql.query(
          `SELECT attempt.state AS attempt_state,
                  attempt.negative_response_observation_id,
                  attempt.no_effect_observation_id,
                  attempt.terminal_observation_id,
                  attempt.reconciled_at,
                  intent.state AS intent_state,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  intent.refund_trans_id,
                  intent.live_key,
                  payment.status AS payment_status,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_settled_parent_observations
                     WHERE attempt_id = attempt.id
                  ) AS settled_parents
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS attempt
               ON attempt.id = $2
              AND attempt.intent_id = intent.id
            WHERE intent.id = $1`,
          [started.prepared.intentId, started.attempt.id],
        )
        expect(handedOff.rows[0]).toMatchObject({
          attempt_state: 'confirmed_no_effect',
          negative_response_observation_id: started.refusal.id,
          no_effect_observation_id: evidence.id,
          terminal_observation_id: null,
          intent_state: 'refund_pending',
          refund_attempt_id: null,
          refund_kind: null,
          refund_trans_id: null,
          payment_status: 'refund_pending',
          settled_parents: 1,
        })
        expect(handedOff.rows[0].reconciled_at).not.toBeNull()
        expect(handedOff.rows[0].live_key).not.toBeNull()

        await expect(resetRefund.claimTradeseaResetRefund({
          intentId: started.prepared.intentId,
          kind: 'void',
          claimToken: 'b3a-second-void-forbidden',
          claimedBy: 'integration-b3a-second-void',
          attemptId: b3aAttemptId('second-void-forbidden'),
        })).resolves.toBeNull()

        const refund = await resetRefund.claimTradeseaResetRefund({
          intentId: started.prepared.intentId,
          kind: 'refund',
          claimToken: 'b3a-forced-refund-claim',
          claimedBy: 'integration-b3a-forced-refund',
          attemptId: b3aAttemptId('forced-refund'),
        })
        expect(refund).toMatchObject({
          kind: 'refund',
          state: 'claimed',
          ordinal: 2,
        })
        await expect(resetRefund.beginTradeseaResetRefundRequest({
          intentId: started.prepared.intentId,
          attemptId: refund!.id,
          claimToken: refund!.claimToken,
          requestSha256: createHash('sha256')
            .update('b3a-forced-refund-request')
            .digest('hex'),
        })).resolves.toBe(true)

        const issued = await sql.query(
          `SELECT COUNT(*) FILTER (
                    WHERE kind = 'void'
                      AND request_started_at IS NOT NULL
                  )::int AS void_calls,
                  COUNT(*) FILTER (
                    WHERE kind = 'refund'
                      AND request_started_at IS NOT NULL
                  )::int AS refund_calls
             FROM tradesea_reset_refund_attempts
            WHERE intent_id = $1`,
          [started.prepared.intentId],
        )
        expect(issued.rows[0]).toEqual({
          void_calls: 1,
          refund_calls: 1,
        })
      }, 30_000)

      it('takes a fresh post-lock snapshot before confirming no-effect', async () => {
        const identity = 'b3a-cf-confirm'
        const started = await refuseB3aVoid(identity)
        const probeId = b3aProbeId(identity)
        await expect(
          resetRefund.beginTradeseaResetVoidNoEffectProbe({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            probeId,
          }),
        ).resolves.toMatchObject({ id: probeId })
        const evidence = settledParentFor({
          started,
          probeId,
          identity,
        })
        const terminal = terminalVoidFor(
          { started, probeId, evidence },
          identity,
        )

        const blocker = await localPostgresPool!.connect()
        let open = false
        try {
          await blocker.query('BEGIN')
          open = true
          await blocker.query(
            `SELECT pg_advisory_xact_lock(
               hashtextextended(
                 'tradesea-reset-attempt:' || $1::text,
                 0
               )
             )`,
            [started.attempt.id],
          )
          await insertRawCandidate(blocker, terminal)

          const confirmation =
            resetRefund.confirmTradeseaResetVoidNoEffect({
              intentId: started.prepared.intentId,
              attemptId: started.attempt.id,
              evidence,
            })
          await waitForAdvisoryWait(blocker)
          await blocker.query('COMMIT')
          open = false
          await expect(confirmation).resolves.toBeNull()
        } finally {
          if (open) await blocker.query('ROLLBACK').catch(() => {})
          blocker.release()
        }

        const after = await sql.query(
          `SELECT attempt.state AS attempt_state,
                  attempt.no_effect_observation_id,
                  intent.state AS intent_state,
                  payment.status AS payment_status,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_settled_parent_observations
                     WHERE attempt_id = attempt.id
                  ) AS settled_parent_count
             FROM tradesea_reset_refund_attempts AS attempt
             JOIN tradesea_reset_purchase_intents AS intent
               ON intent.id = attempt.intent_id
              AND intent.refund_attempt_id = attempt.id
             JOIN payments AS payment ON payment.id = intent.payment_id
            WHERE attempt.id = $1`,
          [started.attempt.id],
        )
        expect(after.rows[0]).toEqual({
          attempt_state: 'not_approved',
          no_effect_observation_id: null,
          intent_state: 'refund_review',
          payment_status: 'refund_review',
          settled_parent_count: 0,
        })

        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ).resolves.toMatchObject({
          disposition: 'settled',
          state: 'voided',
        })
      }, 30_000)

      it('takes a fresh post-lock snapshot before successor claim and contains the late void', async () => {
        const identity = 'b3a-cf-claim'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const terminal = terminalVoidFor(confirmed, identity)
        const blocker = await localPostgresPool!.connect()
        let open = false
        try {
          await blocker.query('BEGIN')
          open = true
          await blocker.query(
            `SELECT pg_advisory_xact_lock(
               hashtextextended(
                 'tradesea-reset-attempt:' || $1::text,
                 0
               )
             )`,
            [confirmed.started.attempt.id],
          )
          await insertRawCandidate(blocker, terminal)
          const claim = resetRefund.claimTradeseaResetRefund({
            intentId: confirmed.started.prepared.intentId,
            kind: 'refund',
            claimToken: `b3a-${identity}-claim`,
            claimedBy: `integration-b3a-${identity}`,
            attemptId: b3aAttemptId(`${identity}-refund`),
          })
          await waitForAdvisoryWait(blocker)
          await blocker.query('COMMIT')
          open = false
          await expect(claim).resolves.toBeNull()
        } finally {
          if (open) await blocker.query('ROLLBACK').catch(() => {})
          blocker.release()
        }

        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
        })

        const contained = await sql.query(
          `SELECT prior.state AS prior_state,
                  prior.no_effect_observation_id,
                  intent.state AS intent_state,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  intent.money_review_reason,
                  payment.status AS payment_status
             FROM tradesea_reset_refund_attempts AS prior
             JOIN tradesea_reset_purchase_intents AS intent
               ON intent.id = prior.intent_id
             JOIN payments AS payment ON payment.id = intent.payment_id
            WHERE prior.id = $1`,
          [confirmed.started.attempt.id],
        )
        expect(contained.rows[0]).toMatchObject({
          prior_state: 'confirmed_no_effect',
          no_effect_observation_id: confirmed.evidence.id,
          intent_state: 'refund_review',
          refund_attempt_id: confirmed.started.attempt.id,
          refund_kind: 'void',
          payment_status: 'refund_review',
        })
        expect(contained.rows[0].money_review_reason)
          .toContain('late terminal void')
        await expect(resetRefund.claimTradeseaResetRefund({
          intentId: confirmed.started.prepared.intentId,
          kind: 'refund',
          claimToken: `b3a-${identity}-retry`,
          claimedBy: `integration-b3a-${identity}-retry`,
          attemptId: b3aAttemptId(`${identity}-retry`),
        })).resolves.toBeNull()
      }, 30_000)

      it('blocks an unissued successor after a candidate-first wait and moves it to review', async () => {
        const identity = 'b3a-cf-begin'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const successor = await resetRefund.claimTradeseaResetRefund({
          intentId: confirmed.started.prepared.intentId,
          kind: 'refund',
          claimToken: `b3a-${identity}-claim`,
          claimedBy: `integration-b3a-${identity}`,
          attemptId: b3aAttemptId(`${identity}-refund`),
        })
        expect(successor).not.toBeNull()
        const terminal = terminalVoidFor(confirmed, identity)
        const blocker = await localPostgresPool!.connect()
        let open = false
        try {
          await blocker.query('BEGIN')
          open = true
          await blocker.query(
            `SELECT pg_advisory_xact_lock(
               hashtextextended(
                 'tradesea-reset-attempt:' || $1::text,
                 0
               )
             )`,
            [confirmed.started.attempt.id],
          )
          await insertRawCandidate(blocker, terminal)
          const begin = resetRefund.beginTradeseaResetRefundRequest({
            intentId: confirmed.started.prepared.intentId,
            attemptId: successor!.id,
            claimToken: successor!.claimToken,
            requestSha256: createHash('sha256')
              .update(`b3a successor request:${identity}`)
              .digest('hex'),
          })
          await waitForAdvisoryWait(blocker)
          await blocker.query('COMMIT')
          open = false
          await expect(begin).resolves.toBe(false)
        } finally {
          if (open) await blocker.query('ROLLBACK').catch(() => {})
          blocker.release()
        }

        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
        })
        const contained = await sql.query(
          `SELECT successor.state AS successor_state,
                  successor.request_started_at,
                  successor.processor_environment,
                  successor.terminal_observation_id,
                  prior.state AS prior_state,
                  prior.no_effect_observation_id,
                  intent.state AS intent_state,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  payment.status AS payment_status
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS successor
               ON successor.id = intent.refund_attempt_id
             JOIN tradesea_reset_refund_attempts AS prior
               ON prior.id = $2
            WHERE intent.id = $1`,
          [
            confirmed.started.prepared.intentId,
            confirmed.started.attempt.id,
          ],
        )
        expect(contained.rows[0]).toEqual({
          successor_state: 'needs_review',
          request_started_at: null,
          processor_environment: null,
          terminal_observation_id: null,
          prior_state: 'confirmed_no_effect',
          no_effect_observation_id: confirmed.evidence.id,
          intent_state: 'refund_review',
          refund_attempt_id: successor!.id,
          refund_kind: 'refund',
          payment_status: 'refund_review',
        })
      }, 30_000)

      it('settles terminal refund evidence behind a raw late-void crash fence without clearing aggregate review', async () => {
        const identity = 'b3a-raw-before-refund'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const successor = await resetRefund.claimTradeseaResetRefund({
          intentId: confirmed.started.prepared.intentId,
          kind: 'refund',
          claimToken: `b3a-${identity}-claim`,
          claimedBy: `integration-b3a-${identity}`,
          attemptId: b3aAttemptId(`${identity}-refund`),
        })
        expect(successor).not.toBeNull()
        await expect(resetRefund.beginTradeseaResetRefundRequest({
          intentId: confirmed.started.prepared.intentId,
          attemptId: successor!.id,
          claimToken: successor!.claimToken,
          requestSha256: createHash('sha256')
            .update(`b3a successor request:${identity}`)
            .digest('hex'),
        })).resolves.toBe(true)

        const beforeCrash =
          await resetPurchase.getTradeseaResetPurchaseIntent(
            confirmed.started.prepared.intentId,
          )
        expect(beforeCrash).not.toBeNull()
        const canonicalLiveKey = beforeCrash!.liveKey
        expect(canonicalLiveKey).toBe(resetInput().identity.liveKey)

        const lateVoid = terminalVoidFor(confirmed, identity)
        const rawWriter = await localPostgresPool!.connect()
        let rawCandidate: ReturnType<typeof canonicalCandidateFor>
        try {
          rawCandidate = await insertRawCandidate(rawWriter, lateVoid)
        } finally {
          rawWriter.release()
        }

        const rawCrashBoundary = await sql.query(
          `SELECT COUNT(*)::int AS candidate_count,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_processor_identity_claims
                     WHERE candidate_id = $1
                  ) AS identity_claim_count,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_processor_transaction_claims
                     WHERE first_candidate_id = $1
                  ) AS transaction_claim_count,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_processor_candidate_outcomes
                     WHERE candidate_id = $1
                  ) AS outcome_count
             FROM tradesea_reset_processor_candidates
            WHERE id = $1`,
          [rawCandidate!.id],
        )
        expect(rawCrashBoundary.rows[0]).toEqual({
          candidate_count: 1,
          identity_claim_count: 0,
          transaction_claim_count: 0,
          outcome_count: 0,
        })

        const refundTerminal = terminalRefundFor(
          confirmed,
          successor!.id,
          identity,
        )
        const refundCandidate = canonicalCandidateFor(refundTerminal)
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            refundTerminal,
          ),
        ).resolves.toMatchObject({
          disposition: 'settled',
          state: 'refunded',
          candidateId: refundCandidate.id,
        })

        const expectedReviewReason =
          `late terminal void contradicts settled-parent proof; `
            + `candidate ${rawCandidate!.id} requires money review`
        const afterTerminal = await sql.query(
          `SELECT successor.state AS successor_state,
                  successor.terminal_observation_id,
                  successor.reconciled_at,
                  terminal.candidate_id AS terminal_candidate_id,
                  intent.state AS intent_state,
                  intent.live_key,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  intent.refund_trans_id,
                  intent.refunded_at,
                  intent.money_review_reason,
                  intent.last_error,
                  payment.status AS payment_status,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_processor_candidate_outcomes
                     WHERE candidate_id = $3
                  ) AS raw_outcome_count
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment
               ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS successor
               ON successor.id = intent.refund_attempt_id
             JOIN tradesea_reset_processor_observations AS terminal
               ON terminal.id = successor.terminal_observation_id
              AND terminal.attempt_id = successor.id
              AND terminal.intent_id = intent.id
            WHERE intent.id = $1
              AND successor.id = $2`,
          [
            confirmed.started.prepared.intentId,
            successor!.id,
            rawCandidate!.id,
          ],
        )
        expect(afterTerminal.rows[0]).toMatchObject({
          successor_state: 'succeeded',
          terminal_observation_id: refundTerminal.id,
          terminal_candidate_id: refundCandidate.id,
          intent_state: 'refund_review',
          live_key: canonicalLiveKey,
          refund_attempt_id: successor!.id,
          refund_kind: 'refund',
          refund_trans_id: refundTerminal.transactionId,
          money_review_reason: expectedReviewReason,
          last_error: expectedReviewReason,
          payment_status: 'refund_review',
          raw_outcome_count: 0,
        })
        expect(afterTerminal.rows[0].reconciled_at).not.toBeNull()
        expect(afterTerminal.rows[0].refunded_at).not.toBeNull()
      }, 30_000)

      it.each([
        'in_flight',
        'unknown',
      ] as const)(
        'keeps aggregate review when a late void precedes a terminal refund from %s',
        async (successorStartState) => {
          const identity =
            `b3a-late-pre-${
              successorStartState === 'in_flight'
                ? 'flight'
                : 'unknown'
            }`
          const confirmed = await confirmB3aVoidNoEffect(identity)
          const successor = await resetRefund.claimTradeseaResetRefund({
            intentId: confirmed.started.prepared.intentId,
            kind: 'refund',
            claimToken: `b3a-${identity}-claim`,
            claimedBy: `integration-b3a-${identity}`,
            attemptId: b3aAttemptId(`${identity}-refund`),
          })
          expect(successor).not.toBeNull()
          await expect(resetRefund.beginTradeseaResetRefundRequest({
            intentId: confirmed.started.prepared.intentId,
            attemptId: successor!.id,
            claimToken: successor!.claimToken,
            requestSha256: createHash('sha256')
              .update(`b3a successor request:${identity}`)
              .digest('hex'),
          })).resolves.toBe(true)
          if (successorStartState === 'unknown') {
            await expect(
              resetRefund.recordTradeseaResetRefundUnknown({
                intentId: confirmed.started.prepared.intentId,
                attemptId: successor!.id,
                reason: 'integration response timeout',
              }),
            ).resolves.toBe(true)
          }

          const lateVoid = terminalVoidFor(confirmed, identity)
          await expect(
            resetRefund.ingestTradeseaResetProcessorObservation(lateVoid),
          ).resolves.toMatchObject({
            disposition: 'quarantined',
            reason: 'aggregate_ownership_mismatch',
          })
          const afterLateVoid = await sql.query(
            `SELECT successor.state AS successor_state,
                    successor.terminal_observation_id,
                    intent.state AS intent_state,
                    intent.money_review_reason,
                    payment.status AS payment_status
               FROM tradesea_reset_refund_attempts AS successor
               JOIN tradesea_reset_purchase_intents AS intent
                 ON intent.id = successor.intent_id
                AND intent.refund_attempt_id = successor.id
               JOIN payments AS payment
                 ON payment.id = intent.payment_id
              WHERE successor.id = $1`,
            [successor!.id],
          )
          expect(afterLateVoid.rows[0]).toMatchObject({
            successor_state: 'needs_review',
            terminal_observation_id: null,
            intent_state: 'refund_review',
            payment_status: 'refund_review',
          })
          expect(afterLateVoid.rows[0].money_review_reason)
            .toContain('late terminal void')

          const refundTerminal = terminalRefundFor(
            confirmed,
            successor!.id,
            identity,
          )
          await expect(
            resetRefund.ingestTradeseaResetProcessorObservation(
              refundTerminal,
            ),
          ).resolves.toMatchObject({
            disposition: 'settled',
            state: 'refunded',
          })

          const converged = await sql.query(
            `SELECT successor.state AS successor_state,
                    successor.terminal_observation_id,
                    successor.reconciled_at,
                    prior.state AS prior_state,
                    prior.no_effect_observation_id,
                    intent.state AS intent_state,
                    intent.refund_attempt_id,
                    intent.refund_kind,
                    intent.refund_trans_id,
                    intent.refunded_at,
                    intent.money_review_reason,
                    payment.status AS payment_status
               FROM tradesea_reset_purchase_intents AS intent
               JOIN payments AS payment
                 ON payment.id = intent.payment_id
               JOIN tradesea_reset_refund_attempts AS successor
                 ON successor.id = intent.refund_attempt_id
               JOIN tradesea_reset_refund_attempts AS prior
                 ON prior.id = $2
              WHERE intent.id = $1`,
            [
              confirmed.started.prepared.intentId,
              confirmed.started.attempt.id,
            ],
          )
          expect(converged.rows[0]).toMatchObject({
            successor_state: 'succeeded',
            terminal_observation_id: refundTerminal.id,
            prior_state: 'confirmed_no_effect',
            no_effect_observation_id: confirmed.evidence.id,
            intent_state: 'refund_review',
            refund_attempt_id: successor!.id,
            refund_kind: 'refund',
            refund_trans_id: refundTerminal.transactionId,
            payment_status: 'refund_review',
          })
          expect(converged.rows[0].reconciled_at).not.toBeNull()
          expect(converged.rows[0].refunded_at).not.toBeNull()
          expect(converged.rows[0].money_review_reason)
            .toContain('late terminal void')
        },
        30_000,
      )

      it('preserves a settled refund while a late contradictory void reopens aggregate review', async () => {
        const identity = 'b3a-late-settled'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const successor = await resetRefund.claimTradeseaResetRefund({
          intentId: confirmed.started.prepared.intentId,
          kind: 'refund',
          claimToken: `b3a-${identity}-claim`,
          claimedBy: `integration-b3a-${identity}`,
          attemptId: b3aAttemptId(`${identity}-refund`),
        })
        expect(successor).not.toBeNull()
        await expect(resetRefund.beginTradeseaResetRefundRequest({
          intentId: confirmed.started.prepared.intentId,
          attemptId: successor!.id,
          claimToken: successor!.claimToken,
          requestSha256: createHash('sha256')
            .update(`b3a successor request:${identity}`)
            .digest('hex'),
        })).resolves.toBe(true)

        const preTerminalFence = await sql.query(
          `SELECT live_key
             FROM tradesea_reset_purchase_intents
            WHERE id = $1`,
          [confirmed.started.prepared.intentId],
        )
        const canonicalLiveKey = preTerminalFence.rows[0].live_key
        expect(canonicalLiveKey).toBe(resetInput().identity.liveKey)

        const refundTransactionId = authnetTransactionIdFor(
          `b3a-refund-transaction:${identity}`,
        )
        const refundTerminal: TradeseaResetProcessorObservation =
          canonicalObservation({
            processorEnvironment: 'sandbox' as const,
            source: 'authnet_reporting' as const,
            sourceEventId:
              `sandbox:it-b3a-refund-terminal-${identity}`,
            eventType: 'authnet.reporting.refund.settled',
            transactionId: refundTransactionId,
            parentTransactionId:
              confirmed.started.prepared.parentAuthnetTransId,
            merchantReferenceId: successor!.id,
            transactionType: 'refundTransaction' as const,
            transactionStatus: 'refundSettledSuccessfully',
            amountCents: confirmed.started.prepared.amountCents,
            currency: 'usd' as const,
            payloadSha256: createHash('sha256')
              .update(`b3a settled refund:${identity}`)
              .digest('hex'),
            evidence: {},
            sourceObservedAt: new Date().toISOString(),
          })
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            refundTerminal,
          ),
        ).resolves.toMatchObject({
          disposition: 'settled',
          state: 'refunded',
        })

        const lateVoid = terminalVoidFor(confirmed, identity)
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(lateVoid),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
        })

        const contained = await sql.query(
          `SELECT successor.state AS successor_state,
                  successor.terminal_observation_id,
                  successor.reconciled_at,
                  prior.state AS prior_state,
                  prior.no_effect_observation_id,
                  intent.state AS intent_state,
                  intent.refund_attempt_id,
                  intent.refund_kind,
                  intent.refund_trans_id,
                  intent.refunded_at,
                  intent.live_key,
                  intent.money_review_reason,
                  payment.status AS payment_status
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS successor
               ON successor.id = intent.refund_attempt_id
             JOIN tradesea_reset_refund_attempts AS prior
               ON prior.id = $2
            WHERE intent.id = $1`,
          [
            confirmed.started.prepared.intentId,
            confirmed.started.attempt.id,
          ],
        )
        expect(contained.rows[0]).toMatchObject({
          successor_state: 'succeeded',
          terminal_observation_id: refundTerminal.id,
          prior_state: 'confirmed_no_effect',
          no_effect_observation_id: confirmed.evidence.id,
          intent_state: 'refund_review',
          refund_attempt_id: successor!.id,
          refund_kind: 'refund',
          refund_trans_id: refundTransactionId,
          live_key: canonicalLiveKey,
          payment_status: 'refund_review',
        })
        expect(contained.rows[0].reconciled_at).not.toBeNull()
        expect(contained.rows[0].refunded_at).not.toBeNull()
        expect(contained.rows[0].money_review_reason)
          .toContain('late terminal void')

        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: confirmed.started.prepared.intentId,
          attemptId: confirmed.started.attempt.id,
          evidence: confirmed.evidence,
        })).resolves.toBeNull()
      }, 30_000)

      it('leaves a settled refund fence empty when a newer intent owns the canonical key', async () => {
        const identity = 'b3a-late-occupied'
        const confirmed = await confirmB3aVoidNoEffect(identity)
        const successor = await resetRefund.claimTradeseaResetRefund({
          intentId: confirmed.started.prepared.intentId,
          kind: 'refund',
          claimToken: `b3a-${identity}-claim`,
          claimedBy: `integration-b3a-${identity}`,
          attemptId: b3aAttemptId(`${identity}-refund`),
        })
        expect(successor).not.toBeNull()
        await expect(resetRefund.beginTradeseaResetRefundRequest({
          intentId: confirmed.started.prepared.intentId,
          attemptId: successor!.id,
          claimToken: successor!.claimToken,
          requestSha256: createHash('sha256')
            .update(`b3a successor request:${identity}`)
            .digest('hex'),
        })).resolves.toBe(true)

        const beforeTerminal =
          await resetPurchase.getTradeseaResetPurchaseIntent(
            confirmed.started.prepared.intentId,
          )
        expect(beforeTerminal).not.toBeNull()
        const canonicalLiveKey = beforeTerminal!.liveKey
        expect(canonicalLiveKey).toBe(resetInput().identity.liveKey)

        const refundTerminal = terminalRefundFor(
          confirmed,
          successor!.id,
          identity,
        )
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(
            refundTerminal,
          ),
        ).resolves.toMatchObject({
          disposition: 'settled',
          state: 'refunded',
        })
        await expect(
          resetPurchase.getTradeseaResetPurchaseIntent(
            confirmed.started.prepared.intentId,
          ),
        ).resolves.toMatchObject({
          state: 'refunded',
          liveKey: null,
        })

        const newerInput = resetInput()
        expect(newerInput.identity.liveKey).toBe(canonicalLiveKey)
        const newer =
          await resetPurchase.reserveTradeseaResetPurchase(newerInput)
        expect(newer).toMatchObject({
          id: newerInput.identity.intentId,
          liveKey: canonicalLiveKey,
          state: 'reserved',
          inserted: true,
        })

        const lateVoid = terminalVoidFor(confirmed, identity)
        const candidate = canonicalCandidateFor(lateVoid)
        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(lateVoid),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
          candidateId: candidate.id,
        })

        const expectedMoneyReviewReason =
          `late terminal void contradicts settled-parent proof; `
            + `candidate ${candidate.id} requires money review`
        const expectedCollisionReason =
          `late terminal void live-key collision; candidate `
            + `${candidate.id} could not restore the purchase fence`
        const readContainedState = () => sql.query(
          `SELECT old_intent.state AS old_intent_state,
                  old_intent.live_key AS old_live_key,
                  old_intent.money_review_reason,
                  old_intent.last_error,
                  old_intent.row_version AS old_row_version,
                  payment.status AS payment_status,
                  successor.state AS successor_state,
                  successor.terminal_observation_id,
                  newer.state AS newer_intent_state,
                  newer.live_key AS newer_live_key,
                  newer.row_version AS newer_row_version
             FROM tradesea_reset_purchase_intents AS old_intent
             JOIN payments AS payment
               ON payment.id = old_intent.payment_id
             JOIN tradesea_reset_refund_attempts AS successor
               ON successor.id = old_intent.refund_attempt_id
             JOIN tradesea_reset_purchase_intents AS newer
               ON newer.id = $3
            WHERE old_intent.id = $1
              AND successor.id = $2`,
          [
            confirmed.started.prepared.intentId,
            successor!.id,
            newer.id,
          ],
        )
        const contained = await readContainedState()
        expect(contained.rows[0]).toMatchObject({
          old_intent_state: 'refund_review',
          old_live_key: null,
          money_review_reason: expectedMoneyReviewReason,
          last_error: expectedCollisionReason,
          payment_status: 'refund_review',
          successor_state: 'succeeded',
          terminal_observation_id: refundTerminal.id,
          newer_intent_state: 'reserved',
          newer_live_key: canonicalLiveKey,
        })

        await expect(
          resetRefund.ingestTradeseaResetProcessorObservation(lateVoid),
        ).resolves.toMatchObject({
          disposition: 'quarantined',
          reason: 'aggregate_ownership_mismatch',
          candidateId: candidate.id,
        })
        expect((await readContainedState()).rows[0])
          .toEqual(contained.rows[0])
      }, 30_000)

      it('keeps every refusal, probe, and settled-parent row append-only', async () => {
        const started = await refuseB3aVoid('void-no-effect-immutable')
        const probeId = b3aProbeId('void-no-effect-immutable')
        await expect(
          resetRefund.beginTradeseaResetVoidNoEffectProbe({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            probeId,
          }),
        ).resolves.toMatchObject({ id: probeId })
        const evidence = settledParentFor({
          started,
          probeId,
          identity: 'void-no-effect-immutable',
        })
        await expect(resetRefund.confirmTradeseaResetVoidNoEffect({
          intentId: started.prepared.intentId,
          attemptId: started.attempt.id,
          evidence,
        })).resolves.toBe('confirmed')

        await expect(sql.query(
          `UPDATE tradesea_reset_void_refusal_observations
              SET reason_code = '999'
            WHERE id = $1`,
          [started.refusal.id],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `DELETE FROM tradesea_reset_void_refusal_observations
            WHERE id = $1`,
          [started.refusal.id],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `UPDATE tradesea_reset_void_no_effect_probes
              SET amount_cents = amount_cents + 1
            WHERE id = $1`,
          [probeId],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `DELETE FROM tradesea_reset_void_no_effect_probes
            WHERE id = $1`,
          [probeId],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `UPDATE tradesea_reset_settled_parent_observations
              SET batch_id = '999'
            WHERE id = $1`,
          [evidence.id],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `DELETE FROM tradesea_reset_settled_parent_observations
            WHERE id = $1`,
          [evidence.id],
        )).rejects.toThrow(/append-only/i)
        await expect(sql.query(
          `TRUNCATE TABLE
             tradesea_reset_refund_work_items,
             tradesea_reset_processor_candidate_outcomes,
             tradesea_reset_processor_observations,
             tradesea_reset_processor_transaction_claims,
             tradesea_reset_processor_identity_claims,
             tradesea_reset_processor_candidates,
             tradesea_reset_settled_parent_observations,
             tradesea_reset_void_no_effect_probes,
             tradesea_reset_void_refusal_observations,
             tradesea_reset_refund_attempts,
             tradesea_reset_purchase_intents`,
        )).rejects.toThrow(/append-only/i)
      }, 30_000)

      it('serializes a direct refusal against exact terminal void evidence', async () => {
        const started = await beginB3aVoid('void-refusal-terminal-race')
        const refusal = refusalFor(started)
        const terminal = canonicalObservation({
          processorEnvironment: 'sandbox' as const,
          source: 'authnet_webhook' as const,
          sourceEventId:
            'sandbox:it-b3a-void-refusal-terminal-race',
          eventType: 'net.authorize.payment.void.created',
          transactionId: started.prepared.parentAuthnetTransId,
          parentTransactionId:
            started.prepared.parentAuthnetTransId,
          merchantReferenceId: started.attempt.id,
          transactionType: 'voidTransaction' as const,
          transactionStatus: 'voided',
          amountCents: started.prepared.amountCents,
          currency: 'usd' as const,
          payloadSha256: createHash('sha256')
            .update('b3a terminal void race evidence')
            .digest('hex'),
          evidence: {},
          sourceObservedAt: new Date().toISOString(),
        })

        const [refusalResult, terminalResult] = await Promise.all([
          resetRefund.recordTradeseaResetVoidRefusal({
            intentId: started.prepared.intentId,
            attemptId: started.attempt.id,
            evidence: refusal,
          }),
          resetRefund.ingestTradeseaResetProcessorObservation(terminal),
        ])
        expect([null, 'recorded']).toContain(refusalResult)
        expect(terminalResult).toMatchObject({
          disposition: 'settled',
          state: 'voided',
          observationId: terminal.id,
        })

        const final = await sql.query(
          `SELECT attempt.state AS attempt_state,
                  attempt.terminal_observation_id,
                  attempt.negative_response_observation_id,
                  intent.state AS intent_state,
                  intent.refund_trans_id,
                  payment.status AS payment_status,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_void_refusal_observations
                     WHERE attempt_id = attempt.id
                  ) AS refusal_count,
                  (
                    SELECT COUNT(*)::int
                      FROM tradesea_reset_processor_observations
                     WHERE attempt_id = attempt.id
                  ) AS terminal_count
             FROM tradesea_reset_purchase_intents AS intent
             JOIN payments AS payment ON payment.id = intent.payment_id
             JOIN tradesea_reset_refund_attempts AS attempt
               ON attempt.id = intent.refund_attempt_id
            WHERE intent.id = $1`,
          [started.prepared.intentId],
        )
        expect(final.rows[0]).toMatchObject({
          attempt_state: 'succeeded',
          terminal_observation_id: terminal.id,
          intent_state: 'voided',
          refund_trans_id: terminal.transactionId,
          payment_status: 'voided',
          terminal_count: 1,
        })
        expect([0, 1]).toContain(final.rows[0].refusal_count)
        if (final.rows[0].refusal_count === 1) {
          expect(final.rows[0].negative_response_observation_id)
            .toBe(refusal.id)
        } else {
          expect(final.rows[0].negative_response_observation_id).toBeNull()
        }
      }, 30_000)
    })

    it('lets only one parallel batch bind win', async () => {
      const intent = await captureResetWithExactPayment('parallel-bind')
      const captured = intent
      const transportA = await createResetTransport({
        intent: captured,
        batchId: 'it-reset-batch-a',
        filename: 'it-reset-batch-a.csv',
      })
      const transportB = await createResetTransport({
        intent: captured,
        batchId: 'it-reset-batch-b',
        filename: 'it-reset-batch-b.csv',
      })

      const results = await Promise.allSettled([
        resetPurchase.bindTradeseaResetBatch({
          intentId: intent.id,
          batchId: 'it-reset-batch-a',
          outgoingFileId: transportA.outgoingFileId,
          filename: 'it-reset-batch-a.csv',
          expectedSftpPath: transportA.expectedSftpPath,
          expectedPlanSha256: intent.resetPlanSha256,
          expectedCsvSha256: intent.resetPlanCsvSha256,
        }),
        resetPurchase.bindTradeseaResetBatch({
          intentId: intent.id,
          batchId: 'it-reset-batch-b',
          outgoingFileId: transportB.outgoingFileId,
          filename: 'it-reset-batch-b.csv',
          expectedSftpPath: transportB.expectedSftpPath,
          expectedPlanSha256: intent.resetPlanSha256,
          expectedCsvSha256: intent.resetPlanCsvSha256,
        }),
      ])

      expect(results.filter(result => result.status === 'fulfilled'))
        .toHaveLength(1)
      expect(results.filter(result => result.status === 'rejected'))
        .toHaveLength(1)
      const { rows } = await sql.query(
        `SELECT state, rithmic_batch_id
           FROM tradesea_reset_purchase_intents
          WHERE id = $1`,
        [intent.id],
      )
      expect(rows[0].state).toBe('dispatching')
      expect(['it-reset-batch-a', 'it-reset-batch-b'])
        .toContain(rows[0].rithmic_batch_id)
    }, 30_000)

    it('blocks bind after case authority advances', async () => {
      const intent = await captureResetWithExactPayment('case-bind')
      await sql.query(
        `UPDATE users
            SET case_frozen_at = NOW(),
                case_vendor_generation = case_vendor_generation + 1
          WHERE id = $1`,
        [RESET_USER],
      )
      const captured = intent
      const transport = await createResetTransport({
        intent: captured,
        batchId: 'it-reset-case-batch',
        filename: 'it-reset-case-batch.csv',
      })

      await expect(resetPurchase.bindTradeseaResetBatch({
        intentId: intent.id,
        batchId: 'it-reset-case-batch',
        outgoingFileId: transport.outgoingFileId,
        filename: 'it-reset-case-batch.csv',
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: intent.resetPlanSha256,
        expectedCsvSha256: intent.resetPlanCsvSha256,
      })).rejects.toThrow('could not reserve')

      await expect(
        resetPurchase.getTradeseaResetPurchaseIntent(intent.id),
      ).resolves.toMatchObject({
        state: 'captured',
        rithmicBatchId: null,
      })
    })

    const prepareCompletingReset = async (
      suffix: string,
      options: {
        queueStatus?: 'pending' | 'completing'
        outgoingAckState?:
          | 'in_flight'
          | 'archive_observed'
          | 'rejected'
      } = {},
    ) => {
      const intent = await captureResetWithExactPayment(suffix)
      const batchId = `it-reset-${suffix}-batch`
      const filename = `${batchId}.csv`
      const authnetTransId = intent.authnetTransId!
      const captured =
        await resetPurchase.getTradeseaResetPurchaseIntent(intent.id)
      if (!captured) throw new Error('captured reset intent was not found')
      const transport = await createResetTransport({
        intent: captured,
        batchId,
        filename,
      })
      await resetPurchase.bindTradeseaResetBatch({
        intentId: captured.id,
        batchId,
        outgoingFileId: transport.outgoingFileId,
        filename,
        expectedSftpPath: transport.expectedSftpPath,
        expectedPlanSha256: captured.resetPlanSha256,
        expectedCsvSha256: captured.resetPlanCsvSha256,
      })
      const queueStatus = options.queueStatus ?? 'completing'
      if (queueStatus === 'completing') {
        await sql.query(
          `UPDATE rithmic_batch_queue
              SET status = 'completing',
                  submitted_at = NOW(),
                  submitted_filename = $2,
                  attempts = 1
            WHERE id = $1`,
          [batchId, filename],
        )
      }
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET ack_state = $2
          WHERE id = $1`,
        [
          transport.outgoingFileId,
          options.outgoingAckState ?? 'archive_observed',
        ],
      )
      const batch = await db.getRithmicBatchById(batchId)
      if (!batch) throw new Error('completing reset batch was not found')
      return {
        intentId: intent.id,
        batch,
        batchId,
        outgoingFileId: transport.outgoingFileId,
      }
    }

    it('admits post-rename recovery only for the exact durable reset tuple', async () => {
      const prepared = await prepareCompletingReset('recovery', {
        queueStatus: 'pending',
        outgoingAckState: 'in_flight',
      })

      const exact = await db.listOpenRithmicBatches()
      expect(exact.some(batch => batch.id === prepared.batchId)).toBe(true)

      await sql.query(
        `UPDATE rithmic_batch_queue
            SET payload_json = jsonb_set(
              payload_json,
              '{acknowledgementProjection,resetPlanSha256}',
              to_jsonb(REPEAT('0', 64)),
              FALSE
            )
          WHERE id = $1`,
        [prepared.batchId],
      )
      const crossed = await db.listOpenRithmicBatches()
      expect(crossed.some(batch => batch.id === prepared.batchId)).toBe(false)
    })

    it('atomically converges pending queue plus vendor-unknown intent from concrete evidence', async () => {
      const prepared = await prepareCompletingReset('unknown-recovery', {
        queueStatus: 'pending',
        outgoingAckState: 'in_flight',
      })
      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'vendor_unknown',
                last_error = 'process lost after rename'
          WHERE id = $1`,
        [prepared.intentId],
      )

      await expect(
        resetPurchase.recoverTradeseaResetPostRename({
          intentId: prepared.intentId,
          batchId: prepared.batchId,
          filename: prepared.batch.payloadJson.filename,
          evidence: 'archive',
        }),
      ).resolves.toBe(true)
      await expect(
        resetPurchase.recoverTradeseaResetPostRename({
          intentId: prepared.intentId,
          batchId: prepared.batchId,
          filename: prepared.batch.payloadJson.filename,
          evidence: 'archive',
        }),
      ).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status,
                outgoing.ack_state AS outgoing_state
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
           JOIN rithmic_outgoing_files AS outgoing
             ON outgoing.id = intent.rithmic_outgoing_file_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'vendor_submitted',
        queue_status: 'submitted',
        outgoing_state: 'submitted',
      })
    })

    it('atomically records a clean vendor ACK with its completed queue state', async () => {
      const prepared = await prepareCompletingReset('ack')

      await expect(
        resetPurchase.applyTradeseaPaidResetAcknowledgement(prepared.batch),
      ).resolves.toBe('vendor_acknowledged')
      await expect(
        db.markRithmicBatchCompleted(prepared.batchId, RESET_ACCOUNT),
      ).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status,
                account.status AS account_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
           JOIN accounts AS account ON account.id = intent.account_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'vendor_acknowledged',
        queue_status: 'completed',
        account_status: 'failed',
      })
    })

    it('atomically records row-error review and keeps the generic reducer idempotent', async () => {
      const prepared = await prepareCompletingReset('review')
      const error = 'Rithmic rejected one reset row'

      await expect(
        resetPurchase.applyTradeseaPaidResetReview(prepared.batch, error),
      ).resolves.toBeUndefined()
      await expect(
        db.markRithmicBatchNeedsReview(prepared.batchId, error),
      ).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status,
                queue.last_error,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'vendor_needs_review',
        queue_status: 'needs_review',
        last_error: error,
        payment_status: 'captured',
      })
    })

    it('atomically sends a whole-file rejection to refund recovery', async () => {
      const prepared = await prepareCompletingReset('failure', {
        outgoingAckState: 'rejected',
      })
      const error = 'Rithmic rejected the complete reset file'

      await expect(
        resetPurchase.applyTradeseaPaidResetWholeFileFailure(
          prepared.batch,
          error,
        ),
      ).resolves.toBeUndefined()
      await expect(
        db.markRithmicBatchFailed(
          prepared.batchId,
          error,
          ['completing'],
        ),
      ).resolves.toBe(true)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status,
                queue.last_error,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'refund_pending',
        queue_status: 'failed',
        last_error: error,
        payment_status: 'refund_pending',
      })
    })

    it('rolls back both sides when the queue byte digest is crossed', async () => {
      const prepared = await prepareCompletingReset('crossed-queue')
      await sql.query(
        `UPDATE rithmic_batch_queue
            SET payload_json = jsonb_set(
              payload_json,
              '{csvSha256}',
              to_jsonb(REPEAT('0', 64)),
              FALSE
            )
          WHERE id = $1`,
        [prepared.batchId],
      )

      await expect(
        resetPurchase.applyTradeseaPaidResetAcknowledgement(prepared.batch),
      ).rejects.toThrow(/did not match its live intent/i)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'dispatching',
        queue_status: 'completing',
      })
    })

    it('rolls back both sides when the outgoing-file byte digest is crossed', async () => {
      const prepared = await prepareCompletingReset('crossed-outgoing')
      await sql.query(
        `UPDATE rithmic_outgoing_files
            SET content_sha256 = REPEAT('0', 64)
          WHERE id = $1`,
        [prepared.outgoingFileId],
      )

      await expect(
        resetPurchase.applyTradeseaPaidResetAcknowledgement(prepared.batch),
      ).rejects.toThrow(/did not match its live intent/i)

      const { rows } = await sql.query(
        `SELECT intent.state AS intent_state,
                queue.status AS queue_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN rithmic_batch_queue AS queue
             ON queue.id = intent.rithmic_batch_id
          WHERE intent.id = $1`,
        [prepared.intentId],
      )
      expect(rows[0]).toEqual({
        intent_state: 'dispatching',
        queue_status: 'completing',
      })
    })

    it('database constraints refuse captured state without capture evidence', async () => {
      const intent =
        await resetPurchase.reserveTradeseaResetPurchase(resetInput())

      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'charging',
                charge_claim_id = 'fabricated-claim',
                authnet_environment = 'sandbox'
          WHERE id = $1`,
        [intent.id],
      )
      await expect(sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'captured'
          WHERE id = $1`,
        [intent.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_intent_capture_evidence',
      })
    })

    it('database constraints refuse fabricated completion evidence', async () => {
      const intent =
        await resetPurchase.reserveTradeseaResetPurchase(resetInput())

      await sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'charging',
                charge_claim_id = 'fabricated-claim',
                authnet_environment = 'sandbox'
          WHERE id = $1`,
        [intent.id],
      )
      await expect(sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'completed',
                authnet_trans_id = 'fabricated-trans',
                captured_at = NOW(),
                rithmic_batch_id = 'fabricated-batch',
                rithmic_filename = 'fabricated.csv',
                rithmic_outgoing_file_id = 'fabricated-outgoing',
                rithmic_expected_sftp_path =
                  'RithmicTest/coperations/fabricated.csv',
                vendor_acknowledged_at = NOW()
          WHERE id = $1`,
        [intent.id],
      )).rejects.toMatchObject({
        constraint: 'ck_tradesea_reset_intent_completed_evidence',
      })
    })

    it('database constraints refuse a fabricated refund attempt identity', async () => {
      const captured =
        await captureResetWithExactPayment('fabricated-refund-evidence')

      await expect(sql.query(
        `UPDATE tradesea_reset_purchase_intents
            SET state = 'refunded',
                live_key = NULL,
                refund_required_at = NOW(),
                refund_kind = 'refund',
                refund_attempt_id = 'tsrrbbbbbbbbbbbbbbbb',
                refund_trans_id = 'fabricated-refund-transaction',
                refunded_at = NOW()
          WHERE id = $1`,
        [captured.id],
      )).rejects.toMatchObject({
        constraint: 'fk_tradesea_reset_intent_refund_attempt',
      })
    })

    it('fails closed on legacy refund labels without rebuilding proof guards', async () => {
      const captured = await captureResetWithExactPayment('legacy-refund')
      const client = await localPostgresPool!.connect()
      let open = false
      try {
        await client.query('BEGIN')
        open = true
        await client.query(
          `ALTER TABLE tradesea_reset_purchase_intents
             DROP CONSTRAINT ck_tradesea_reset_intent_refunded_evidence,
             DROP CONSTRAINT ck_tradesea_reset_intent_refund_attempt,
             DROP CONSTRAINT ck_tradesea_reset_intent_terminal_live;
           DROP TRIGGER trg_tradesea_reset_intent_refund_chain
             ON tradesea_reset_purchase_intents;
           DROP TRIGGER trg_tradesea_reset_attempt_refund_chain
             ON tradesea_reset_refund_attempts`,
        )
        await client.query(
          `UPDATE tradesea_reset_purchase_intents
              SET state = 'refunded',
                  refund_kind = NULL,
                  refund_attempt_id = NULL,
                  refund_trans_id = 'legacy-unproven-refund-label',
                  refunded_at = clock_timestamp()
            WHERE id = $1`,
          [captured.id],
        )
        await expect(client.query(
          getTradeseaResetVoidNoEffectCatalogAssertionsSql(),
        )).rejects.toMatchObject({
          code: '55000',
        })
      } finally {
        if (open) await client.query('ROLLBACK').catch(() => {})
        client.release()
      }

      const { rows } = await sql.query(
        `SELECT intent.state,
                intent.live_key,
                intent.refund_required_at,
                intent.money_review_reason,
                payment.status AS payment_status
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment ON payment.id = intent.payment_id
          WHERE intent.id = $1`,
        [captured.id],
      )
      expect(rows[0]).toMatchObject({
        state: 'captured',
        live_key: captured.liveKey,
        payment_status: 'captured',
      })
      expect(rows[0].refund_required_at).toBeNull()
      expect(rows[0].money_review_reason).toBeNull()
    })
  })
})
