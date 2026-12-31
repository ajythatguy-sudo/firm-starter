import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { sql as vercelSql } from '@vercel/postgres'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL,
  WC_PAYOUT_RISK_RESET_V2_FUNCTION_BODY,
} from '@/lib/wc-payout-risk-reset-v2-admission'

const mocks = vi.hoisted(() => ({
  ensureSchema: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  assertWcPayoutRiskResetV2SchemaReady: vi.fn(),
  armWcPayoutRiskResetV2Execution: vi.fn(),
  getAccountById: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccountWithLeaseHeld: vi.fn(),
  wcEquityRunWithLeaseHeld: vi.fn(),
  withWealthchartsAccountMutationLease: vi.fn(),
  loadBotConfig: vi.fn(),
}))

const DEDICATED_URL_VAR = 'WC_EQUITY_RESET_TEST_PG_URL'
const CI_URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const configuredUrl =
  process.env[DEDICATED_URL_VAR]
  ?? process.env[CI_URL_VAR]
const configuredUrlVar = process.env[DEDICATED_URL_VAR]
  ? DEDICATED_URL_VAR
  : CI_URL_VAR

function isDisposableLocal(url: string): boolean {
  try {
    const parsed = new URL(url)
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
    return (
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && /_ci$/.test(database)
    )
  } catch {
    return false
  }
}

const enabled = !!configuredUrl && isDisposableLocal(configuredUrl)
if (configuredUrl && !enabled) {
  throw new Error(
    `${configuredUrlVar} must point at localhost/127.0.0.1 with a database `
    + 'whose name ends in _ci. This suite creates and drops a child database.',
  )
}

const isolatedDatabaseName =
  `wc_equity_marker_${process.pid}_${randomBytes(4).toString('hex')}_ci`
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

const bootstrapPool = enabled
  ? new Pool({
      connectionString: configuredUrl,
      max: 2,
      application_name: 'wc_equity_marker_bootstrap',
    })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 6,
      application_name: 'wc_equity_marker_integration',
      options: '-c timezone=UTC',
    })
  : null

if (enabled) {
  const queryApplication = (text: string, values?: unknown[]) =>
    applicationPool!.query(text, values)
  const taggedSql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = strings[0] ?? ''
      for (let index = 0; index < values.length; index += 1) {
        text += `$${index + 1}${strings[index + 1] ?? ''}`
      }
      return queryApplication(text, values)
    },
    {
      query: queryApplication,
      connect: () => applicationPool!.connect(),
    },
  )
  vi.doMock('@vercel/postgres', () => ({ sql: taggedSql, db: taggedSql }))
}

vi.doMock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  assertWcPayoutRiskResetV2SchemaReady:
    mocks.assertWcPayoutRiskResetV2SchemaReady,
  armWcPayoutRiskResetV2Execution:
    mocks.armWcPayoutRiskResetV2Execution,
  getAccountById: mocks.getAccountById,
}))
vi.doMock('@/lib/wealthcharts', async () => ({
  ...(await vi.importActual<typeof import('@/lib/wealthcharts')>('@/lib/wealthcharts')),
  getWcAccount: mocks.getWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccountWithLeaseHeld,
  wcEquityRunWithLeaseHeld: mocks.wcEquityRunWithLeaseHeld,
}))
vi.doMock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease:
    mocks.withWealthchartsAccountMutationLease,
}))
vi.doMock('@/lib/claude-config', () => ({
  loadBotConfig: mocks.loadBotConfig,
}))

let resetLib: typeof import('@/lib/wealthcharts-payout-risk-reset')
let confirmationLib: typeof import('@/lib/wealthcharts-risk-reset-confirmation')
let equityReconcileLib: typeof import('@/lib/wealthcharts-equity-reset-reconcile')
let dbActual: typeof import('@/lib/db')
let activeAccountLeaseCount = 0

const PAYOUT_ID = 'it-wc-equity-payout'
const ACCOUNT_ID = 'it-wc-equity-account'
const EXTERNAL_ACCOUNT_ID = 'IT-WC-EQUITY-ACCOUNT'
const ACCOUNT_SIZE = 50_000
const FROZEN_BALANCE = 52_892.5

const electricAccount = {
  id: ACCOUNT_ID,
  userId: 'it-wc-equity-user',
  provider: 'wealthcharts',
  externalAccountId: EXTERNAL_ACCOUNT_ID,
  accountType: 'funded',
  status: 'active',
  accountSize: ACCOUNT_SIZE,
  accountStyle: 'street',
  billingStyle: 'standard',
  createdAt: '2026-06-01T00:00:00.000Z',
}

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) throw new Error('PostgreSQL integration is disabled')
  return applicationPool.query(text, values)
}

async function createIsolatedDatabase(): Promise<void> {
  if (!bootstrapPool) return
  const existing = await bootstrapPool.query(
    'SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1',
    [isolatedDatabaseName],
  )
  if (existing.rowCount !== 0) {
    throw new Error(`refusing to reuse unexpected database ${isolatedDatabaseName}`)
  }
  await bootstrapPool.query(`CREATE DATABASE "${isolatedDatabaseName}"`)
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
  await bootstrapPool.query(`DROP DATABASE IF EXISTS "${isolatedDatabaseName}"`)
}

async function installSchema(): Promise<void> {
  await query(`
    CREATE TABLE users (
      id VARCHAR(50) PRIMARY KEY,
      email VARCHAR(255)
    );
    CREATE TABLE accounts (
      id VARCHAR(50) PRIMARY KEY,
      user_id VARCHAR(50),
      provider VARCHAR(20),
      external_account_id VARCHAR(80),
      account_size NUMERIC(14,2),
      account_type VARCHAR(20),
      account_style VARCHAR(20),
      billing_style VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE wc_account_snapshots (
      id BIGSERIAL PRIMARY KEY,
      external_account_id VARCHAR(80),
      redis_message_id VARCHAR(64),
      balance NUMERIC(14,2),
      observed_at TIMESTAMPTZ,
      raw_payload JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE wc_fills (
      id BIGSERIAL PRIMARY KEY,
      external_account_id VARCHAR(80),
      redis_message_id VARCHAR(64),
      fill_time TIMESTAMPTZ,
      raw_row JSONB
    );
    CREATE TABLE wc_stream_quarantine (
      redis_message_id VARCHAR(64) PRIMARY KEY,
      stream_name VARCHAR(255) NOT NULL,
      external_account_id VARCHAR(80),
      command VARCHAR(40),
      reason_code VARCHAR(80) NOT NULL,
      raw_fields JSONB NOT NULL,
      observed_at TIMESTAMPTZ NOT NULL,
      quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ
    );
    CREATE TABLE wc_stream_ingest_state (
      state_key VARCHAR(32) PRIMARY KEY,
      stream_name VARCHAR(255) NOT NULL,
      consumer_group VARCHAR(255) NOT NULL,
      verified_complete_cursor VARCHAR(64),
      stream_tail_cursor VARCHAR(64),
      stream_first_cursor VARCHAR(64),
      group_delivered_cursor VARCHAR(64),
      pending_count INTEGER,
      healthy BOOLEAN NOT NULL DEFAULT FALSE,
      last_error TEXT,
      checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE payout_requests (
      id VARCHAR(50) PRIMARY KEY,
      account_id VARCHAR(50) NOT NULL,
      provider VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      wc_risk_reset_contract_version SMALLINT,
      wc_risk_reset_status VARCHAR(20),
      wc_risk_reset_generation INTEGER NOT NULL DEFAULT 0,
      wc_risk_reset_attempts INTEGER NOT NULL DEFAULT 0,
      wc_risk_reset_claimed_at TIMESTAMPTZ,
      wc_risk_reset_submitted_at TIMESTAMPTZ,
      wc_risk_reset_balance NUMERIC(14,2),
      wc_risk_reset_last_error TEXT,
      wc_equity_reset_status VARCHAR(20),
      wc_equity_reset_attempt_at TIMESTAMPTZ,
      wc_equity_reset_at TIMESTAMPTZ,
      wc_equity_reset_last_error TEXT
    );
    CREATE TABLE wc_payout_risk_reset_attempts (
      id BIGSERIAL PRIMARY KEY,
      payout_request_id VARCHAR(50) NOT NULL REFERENCES payout_requests(id),
      contract_version SMALLINT NOT NULL DEFAULT 1,
      generation INTEGER NOT NULL,
      account_id VARCHAR(50) NOT NULL REFERENCES accounts(id),
      external_account_id VARCHAR(80) NOT NULL,
      confirmation_requirement VARCHAR(20),
      equity_reset_intent VARCHAR(24),
      equity_expected_debit NUMERIC(14,2),
      equity_confirmation_status VARCHAR(24),
      equity_response_at TIMESTAMPTZ,
      equity_response_status INTEGER,
      equity_response_message TEXT,
      equity_before_redis_message_id VARCHAR(64),
      equity_before_observed_at TIMESTAMPTZ,
      equity_after_redis_message_id VARCHAR(64),
      equity_after_observed_at TIMESTAMPTZ,
      equity_confirmed_at TIMESTAMPTZ,
      state VARCHAR(20) NOT NULL DEFAULT 'claimed',
      confirmation_status VARCHAR(20) NOT NULL DEFAULT 'pending',
      anchor_balance NUMERIC(14,2) NOT NULL,
      expected_floor NUMERIC(14,2),
      request_payload JSONB,
      request_sha256 CHAR(64),
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      call_started_at TIMESTAMPTZ,
      response_at TIMESTAMPTZ,
      response_status INTEGER,
      response_message TEXT,
      evidence_redis_message_id VARCHAR(64),
      evidence_observed_at TIMESTAMPTZ,
      observed_floor NUMERIC(14,2),
      confirmed_at TIMESTAMPTZ,
      last_error TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_wc_payout_risk_reset_attempt
        UNIQUE (payout_request_id, generation),
      CONSTRAINT ck_wc_payout_risk_reset_attempt_generation
        CHECK (generation > 0),
      CONSTRAINT ck_wc_payout_risk_reset_attempt_contract
        CHECK (contract_version IN (1, 2)),
      CONSTRAINT ck_wc_payout_risk_reset_requirement CHECK (
        contract_version = 1 OR
        (confirmation_requirement IS NOT NULL AND (
          (confirmation_requirement = 'required' AND expected_floor IS NOT NULL) OR
          (confirmation_requirement = 'not_applicable' AND expected_floor IS NULL)
        ))
      ),
      CONSTRAINT ck_wc_payout_risk_reset_equity_intent CHECK (
        contract_version = 1 OR (
          equity_reset_intent IS NOT NULL
          AND equity_confirmation_status IS NOT NULL
          AND (
            (
              equity_reset_intent = 'debit_required'
              AND equity_expected_debit IS NOT NULL
              AND equity_expected_debit > 0
              AND equity_confirmation_status IN (
                'pending', 'transport_accepted', 'provider_confirmed',
                'refused', 'ambiguous'
              )
            )
            OR (
              equity_reset_intent IN (
                'not_required_at_size', 'skipped_trailing'
              )
              AND equity_expected_debit IS NULL
              AND equity_confirmation_status = 'not_required'
            )
            OR (
              equity_reset_intent IN (
                'not_required_unmarked', 'gated', 'skipped_inactive',
                'unresolved_prior'
              )
              AND equity_expected_debit IS NULL
              AND equity_confirmation_status = 'unresolved'
            )
          )
        )
      ),
      CONSTRAINT ck_wc_payout_risk_reset_attempt_state CHECK (
        state IN (
          'claimed', 'call_started', 'awaiting', 'confirmed', 'mismatch',
          'refused', 'ambiguous', 'timed_out', 'v2_claimed',
          'v2_call_started', 'v2_awaiting', 'v2_confirmed', 'v2_mismatch',
          'v2_refused', 'v2_ambiguous', 'v2_timed_out',
          'v2_pre_call_failed', 'v2_not_applicable'
        )
      ),
      CONSTRAINT ck_wc_payout_risk_reset_confirmation CHECK (
        confirmation_status IN (
          'pending', 'not_observable', 'awaiting_activity', 'confirmed',
          'mismatch', 'timed_out', 'v2_pending', 'v2_not_applicable',
          'v2_awaiting_activity', 'v2_confirmed', 'v2_mismatch',
          'v2_timed_out'
        )
      ),
      CONSTRAINT ck_wc_payout_risk_reset_request_hash CHECK (
        request_sha256 IS NULL OR request_sha256 ~ '^[0-9a-f]{64}$'
      )
    );
  `)
  await query(WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL)
}

async function assertAdmissionReady(): Promise<void> {
  const { rows } = await query(`
    SELECT
      EXISTS (
        SELECT 1
          FROM public.wc_payout_risk_reset_v2_control
         WHERE singleton = TRUE
           AND admission_armed_at IS NOT NULL
      ) AS control_ready,
      (
        SELECT COUNT(*) = 3
           AND BOOL_AND(
             CASE column_name
               WHEN 'singleton' THEN
                 data_type = 'boolean'
                 AND is_nullable = 'NO'
                 AND column_default = 'true'
               WHEN 'admission_armed_at' THEN
                 data_type = 'timestamp with time zone'
                 AND is_nullable = 'NO'
                 AND column_default IS NOT NULL
               WHEN 'execution_armed_at' THEN
                 data_type = 'timestamp with time zone'
                 AND is_nullable = 'YES'
                 AND column_default IS NULL
               ELSE FALSE
             END
           )
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'wc_payout_risk_reset_v2_control'
           AND column_name IN (
             'singleton', 'admission_armed_at', 'execution_armed_at'
           )
      ) AS control_shape_ready,
      (
        EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_row
           WHERE constraint_row.conrelid =
                 'public.wc_payout_risk_reset_v2_control'::pg_catalog.regclass
             AND constraint_row.contype = 'p'
             AND constraint_row.convalidated
             AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
                   = 'PRIMARY KEY (singleton)'
        )
        AND EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_row
           WHERE constraint_row.conrelid =
                 'public.wc_payout_risk_reset_v2_control'::pg_catalog.regclass
             AND constraint_row.contype = 'c'
             AND constraint_row.convalidated
             AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
                   = 'CHECK (singleton)'
        )
      ) AS control_constraints_ready,
      EXISTS (
        SELECT 1
          FROM pg_catalog.pg_trigger AS trigger_row
          JOIN pg_catalog.pg_proc AS function_row
            ON function_row.oid = trigger_row.tgfoid
          JOIN pg_catalog.pg_namespace AS function_ns
            ON function_ns.oid = function_row.pronamespace
          JOIN pg_catalog.pg_language AS function_language
            ON function_language.oid = function_row.prolang
         WHERE trigger_row.tgrelid =
                 'public.payout_requests'::pg_catalog.regclass
           AND trigger_row.tgname =
                 'trg_payout_requests_wc_risk_reset_v2'
           AND trigger_row.tgenabled = 'A'
           AND NOT trigger_row.tgisinternal
           AND trigger_row.tgtype = 23
           AND trigger_row.tgnargs = 0
           AND function_ns.nspname = 'public'
           AND function_row.proname = 'enforce_wc_payout_risk_reset_v2'
           AND function_language.lanname = 'plpgsql'
           AND function_row.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype
           AND function_row.prosecdef = FALSE
           AND function_row.proconfig = ARRAY[
                 'search_path=pg_catalog, public'
               ]::pg_catalog.text[]
           AND regexp_replace(BTRIM(function_row.prosrc), '\\s+', ' ', 'g')
                 = regexp_replace(BTRIM($1::text), '\\s+', ' ', 'g')
           AND pg_catalog.pg_get_triggerdef(trigger_row.oid)
                 LIKE '%BEFORE INSERT OR UPDATE OF account_id, wc_risk_reset_contract_version, wc_risk_reset_status, wc_equity_reset_status%'
      ) AS trigger_ready,
      (
        SELECT COUNT(*) = 3
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'payout_requests'
           AND (
             (column_name = 'wc_risk_reset_contract_version'
              AND data_type = 'smallint')
             OR (column_name = 'wc_risk_reset_status'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 20)
             OR (column_name = 'wc_equity_reset_status'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 20)
           )
      ) AS payout_columns_ready,
      (
        SELECT COUNT(*) = 6
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'wc_payout_risk_reset_attempts'
           AND (
             (column_name = 'contract_version' AND data_type = 'smallint')
             OR (column_name = 'confirmation_requirement'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 20)
             OR (column_name = 'equity_reset_intent'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 24)
             OR (column_name = 'equity_expected_debit'
                 AND data_type = 'numeric')
             OR (column_name = 'equity_confirmation_status'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 24)
             OR (column_name = 'confirmation_status'
                 AND data_type = 'character varying'
                 AND character_maximum_length >= 20)
           )
      ) AS attempt_columns_ready,
      (
        SELECT COUNT(*) = 10
           AND BOOL_AND(is_nullable = 'NO')
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'wc_payout_risk_reset_attempts'
           AND column_name IN (
             'payout_request_id', 'contract_version', 'generation',
             'account_id', 'external_account_id', 'state',
             'confirmation_status', 'anchor_balance', 'claimed_at',
             'updated_at'
           )
      ) AS attempt_required_columns_ready,
      (
        EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_row
           WHERE constraint_row.conrelid =
                 'public.wc_payout_risk_reset_attempts'::pg_catalog.regclass
             AND constraint_row.contype = 'u'
             AND constraint_row.convalidated
             AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
                   = 'UNIQUE (payout_request_id, generation)'
        )
        AND EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_row
           WHERE constraint_row.conrelid =
                 'public.wc_payout_risk_reset_attempts'::pg_catalog.regclass
             AND constraint_row.contype = 'f'
             AND constraint_row.convalidated
             AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
                   = 'FOREIGN KEY (payout_request_id) REFERENCES payout_requests(id)'
        )
        AND EXISTS (
          SELECT 1
            FROM pg_catalog.pg_constraint AS constraint_row
           WHERE constraint_row.conrelid =
                 'public.wc_payout_risk_reset_attempts'::pg_catalog.regclass
             AND constraint_row.contype = 'f'
             AND constraint_row.convalidated
             AND pg_catalog.pg_get_constraintdef(constraint_row.oid)
                   = 'FOREIGN KEY (account_id) REFERENCES accounts(id)'
        )
      ) AS attempt_identity_ready,
      (
        SELECT COUNT(*) = 7
           AND COALESCE(BOOL_AND(
             CASE constraint_row.conname
               WHEN 'ck_wc_payout_risk_reset_attempt_generation' THEN
                 constraint_definition.definition =
                   'CHECK ((generation > 0))'
               WHEN 'ck_wc_payout_risk_reset_attempt_contract' THEN
                 constraint_definition.definition LIKE '%contract_version%'
                 AND constraint_definition.definition LIKE '%1%'
                 AND constraint_definition.definition LIKE '%2%'
               WHEN 'ck_wc_payout_risk_reset_requirement' THEN
                 constraint_definition.definition LIKE '%confirmation_requirement IS NOT NULL%'
                 AND constraint_definition.definition LIKE '%required%'
                 AND constraint_definition.definition LIKE '%not_applicable%'
                 AND constraint_definition.definition LIKE '%expected_floor IS NOT NULL%'
                 AND constraint_definition.definition LIKE '%expected_floor IS NULL%'
               WHEN 'ck_wc_payout_risk_reset_equity_intent' THEN
                 constraint_definition.definition LIKE '%debit_required%'
                 AND constraint_definition.definition LIKE '%equity_expected_debit IS NOT NULL%'
                 AND constraint_definition.definition LIKE '%provider_confirmed%'
                 AND constraint_definition.definition LIKE '%skipped_trailing%'
                 AND constraint_definition.definition LIKE '%unresolved%'
               WHEN 'ck_wc_payout_risk_reset_attempt_state' THEN
                 constraint_definition.definition LIKE '%v2_pre_call_failed%'
                 AND constraint_definition.definition LIKE '%v2_not_applicable%'
                 AND constraint_definition.definition LIKE '%v2_confirmed%'
               WHEN 'ck_wc_payout_risk_reset_confirmation' THEN
                 constraint_definition.definition LIKE '%v2_not_applicable%'
                 AND constraint_definition.definition LIKE '%v2_awaiting_activity%'
                 AND constraint_definition.definition LIKE '%v2_confirmed%'
               WHEN 'ck_wc_payout_risk_reset_request_hash' THEN
                 constraint_definition.definition =
                   'CHECK (((request_sha256 IS NULL) OR (request_sha256 ~ ''^[0-9a-f]{64}$''::text)))'
               ELSE FALSE
             END
           ), FALSE)
          FROM pg_catalog.pg_constraint AS constraint_row
         CROSS JOIN LATERAL (
           SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
                    AS definition
         ) AS constraint_definition
         WHERE constraint_row.conrelid =
               'public.wc_payout_risk_reset_attempts'::pg_catalog.regclass
           AND constraint_row.contype = 'c'
           AND constraint_row.convalidated
           AND constraint_row.conname IN (
             'ck_wc_payout_risk_reset_attempt_generation',
             'ck_wc_payout_risk_reset_attempt_contract',
             'ck_wc_payout_risk_reset_requirement',
             'ck_wc_payout_risk_reset_equity_intent',
             'ck_wc_payout_risk_reset_attempt_state',
             'ck_wc_payout_risk_reset_confirmation',
             'ck_wc_payout_risk_reset_request_hash'
           )
      ) AS attempt_constraints_ready
  `, [WC_PAYOUT_RISK_RESET_V2_FUNCTION_BODY])
  const missing = Object.entries(rows[0] ?? {})
    .filter(([, ready]) => ready !== true)
    .map(([name]) => name)
  if (missing.length > 0) {
    throw new Error(
      `WealthCharts payout risk-reset v2 schema is not certified: ${missing.join(', ')}`,
    )
  }
}

async function seedAccount(input: {
  id?: string
  provider?: string
  externalAccountId?: string
  accountType?: string
} = {}): Promise<void> {
  await query(
    `INSERT INTO accounts (
       id, provider, external_account_id, account_size, account_type
     ) VALUES ($1, $2, $3, $4, $5)`,
    [
      input.id ?? ACCOUNT_ID,
      input.provider ?? 'wealthcharts',
      input.externalAccountId ?? EXTERNAL_ACCOUNT_ID,
      ACCOUNT_SIZE,
      input.accountType ?? 'funded',
    ],
  )
}

async function insertOldStylePayout(input: {
  id?: string
  accountId?: string
  callerProvider?: string
  riskStatus?: string | null
  contractVersion?: number | null
  equityStatus?: string | null
} = {}): Promise<void> {
  await query(
    `INSERT INTO payout_requests (
       id, account_id, provider, wc_risk_reset_status,
       wc_risk_reset_contract_version, wc_equity_reset_status
     ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      input.id ?? PAYOUT_ID,
      input.accountId ?? ACCOUNT_ID,
      input.callerProvider ?? 'wealthcharts',
      input.riskStatus === undefined ? 'pending' : input.riskStatus,
      input.contractVersion ?? null,
      input.equityStatus ?? null,
    ],
  )
}

async function seedReset(input: {
  frozenBalance?: number
  includeProviderSnapshot?: boolean
} = {}): Promise<void> {
  await seedAccount()
  if (input.includeProviderSnapshot !== false) {
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at,
         raw_payload, created_at
       ) VALUES (
         $1, '1723579200000-0', $2, NOW() - INTERVAL '1 minute',
         $3::jsonb, NOW() - INTERVAL '1 minute'
       )`,
      [
        EXTERNAL_ACCOUNT_ID,
        input.frozenBalance ?? FROZEN_BALANCE,
        JSON.stringify({
          cmd: 'balance',
          current: input.frozenBalance ?? FROZEN_BALANCE,
        }),
      ],
    )
  }
  await insertOldStylePayout()
}

async function marker(id: string = PAYOUT_ID) {
  const { rows } = await query(
    `SELECT wc_risk_reset_contract_version, wc_risk_reset_status,
            wc_risk_reset_generation, wc_risk_reset_attempts,
            wc_risk_reset_claimed_at, wc_risk_reset_submitted_at,
            wc_risk_reset_balance, wc_risk_reset_last_error,
            wc_equity_reset_status, wc_equity_reset_attempt_at,
            wc_equity_reset_at, wc_equity_reset_last_error
       FROM payout_requests
      WHERE id = $1`,
    [id],
  )
  return rows[0]
}

async function attempts(id: string = PAYOUT_ID) {
  const { rows } = await query(
    `SELECT contract_version, generation, confirmation_requirement,
            equity_reset_intent, equity_expected_debit,
            equity_confirmation_status, state, confirmation_status,
            anchor_balance, expected_floor, call_started_at, response_at,
            response_status, confirmed_at, evidence_redis_message_id,
            evidence_observed_at, equity_before_redis_message_id,
            equity_before_observed_at, equity_after_redis_message_id,
            equity_after_observed_at, equity_confirmed_at
       FROM wc_payout_risk_reset_attempts
      WHERE payout_request_id = $1
      ORDER BY generation ASC`,
    [id],
  )
  return rows
}

async function seedAcceptedRiskCrash(): Promise<void> {
  await seedReset()
  await query(
    `UPDATE payout_requests
        SET wc_risk_reset_status = 'v2_sending',
            wc_risk_reset_generation = 1,
            wc_risk_reset_attempts = 1,
            wc_risk_reset_claimed_at = NOW(),
            wc_risk_reset_balance = $2
      WHERE id = $1`,
    [PAYOUT_ID, FROZEN_BALANCE],
  )
  await query(
    `INSERT INTO wc_payout_risk_reset_attempts (
       payout_request_id, contract_version, generation, account_id,
       external_account_id, confirmation_requirement, equity_reset_intent,
       equity_expected_debit, equity_confirmation_status, state,
       confirmation_status, anchor_balance, expected_floor,
       request_payload, request_sha256, claimed_at, call_started_at,
       response_at, response_status, response_message
     ) VALUES (
       $1, 2, 1, $2, $3, 'required', 'debit_required', $4,
       'pending', 'v2_awaiting', 'v2_pending', $5, 48000,
       '{"eodTrailingStatus":"enabled","autoLiquidateValue":2000,"targetBalance":9999999999.99,"endOfDayTrailingValue":48000}'::jsonb,
       repeat('a', 64), NOW() - INTERVAL '30 seconds',
       NOW() - INTERVAL '29 seconds', NOW() - INTERVAL '28 seconds',
       200, 'accepted'
     )`,
    [
      PAYOUT_ID,
      ACCOUNT_ID,
      EXTERNAL_ACCOUNT_ID,
      FROZEN_BALANCE - ACCOUNT_SIZE,
      FROZEN_BALANCE,
    ],
  )
}

async function insertPostEquitySnapshot(input: {
  redisMessageId: string
  balance: number
  secondsAfterAttempt: number
}): Promise<void> {
  await query(
    `INSERT INTO wc_account_snapshots (
       external_account_id, redis_message_id, balance, observed_at, raw_payload
     )
     SELECT $2, $3, $4,
            payout.wc_equity_reset_attempt_at
              + $5::double precision * INTERVAL '1 second',
            jsonb_build_object('cmd', 'balance', 'current', $4::numeric)
       FROM payout_requests AS payout
      WHERE payout.id = $1
        AND payout.wc_equity_reset_attempt_at IS NOT NULL`,
    [
      PAYOUT_ID,
      EXTERNAL_ACCOUNT_ID,
      input.redisMessageId,
      input.balance,
      input.secondsAfterAttempt,
    ],
  )
}

async function rewindEquityAttemptBoundary(): Promise<void> {
  await query(
    `UPDATE payout_requests
        SET wc_equity_reset_attempt_at = NOW() - INTERVAL '10 seconds'
      WHERE id = $1
        AND wc_equity_reset_status = 'v2_submitted'`,
    [PAYOUT_ID],
  )
}

const describePg = enabled ? describe : describe.skip

describePg('WC payout reset v2 on real PostgreSQL', () => {
  beforeAll(async () => {
    await createIsolatedDatabase()
    await installSchema()
    resetLib = await import('@/lib/wealthcharts-payout-risk-reset')
    confirmationLib = await import('@/lib/wealthcharts-risk-reset-confirmation')
    equityReconcileLib = await import('@/lib/wealthcharts-equity-reset-reconcile')
    dbActual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db')
  }, 120_000)

  beforeEach(async () => {

    await query(WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL)
    await query(
      `TRUNCATE wc_payout_risk_reset_attempts, payout_requests,
                wc_account_snapshots, wc_fills, wc_stream_quarantine,
                wc_stream_ingest_state, accounts, users`,
    )
    await query(
      `INSERT INTO wc_stream_ingest_state (
         state_key, stream_name, consumer_group, verified_complete_cursor,
         stream_tail_cursor, stream_first_cursor, group_delivered_cursor,
         pending_count, healthy, last_error, checked_at
       ) VALUES (
         'primary', 'wealthcharts', 'pilot', '9999999999999-0',
         '9999999999999-0', '1-0', '9999999999999-0',
         0, TRUE, NULL, NOW()
       )`,
    )
    await query(
      `UPDATE wc_payout_risk_reset_v2_control
          SET execution_armed_at = NOW() - INTERVAL '1 minute'
        WHERE singleton = TRUE`,
    )
    for (const mock of Object.values(mocks)) mock.mockReset()
    activeAccountLeaseCount = 0
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.ensureSchemaStrict.mockResolvedValue(undefined)
    mocks.assertWcPayoutRiskResetV2SchemaReady
      .mockImplementation(assertAdmissionReady)
    mocks.armWcPayoutRiskResetV2Execution.mockImplementation(async () => {
      const { rows } = await query(
        `UPDATE wc_payout_risk_reset_v2_control
            SET execution_armed_at = COALESCE(
                  execution_armed_at,
                  date_trunc('milliseconds', clock_timestamp())
                )
          WHERE singleton = TRUE
          RETURNING execution_armed_at`,
      )
      return new Date(rows[0].execution_armed_at).toISOString()
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: {
        account_id: EXTERNAL_ACCOUNT_ID,
        current_balance: FROZEN_BALANCE,
        status: 'enabled',
      },
    })
    mocks.withWealthchartsAccountMutationLease.mockImplementation(
      async (_externalAccountId: string, work: () => Promise<unknown>) => {
        activeAccountLeaseCount += 1
        try {
          return await work()
        } finally {
          activeAccountLeaseCount -= 1
        }
      },
    )
    mocks.modifyWcAccountWithLeaseHeld.mockImplementation(async () => {
      expect(activeAccountLeaseCount).toBeGreaterThan(0)
      return { success: true, status: 200, message: 'ok' }
    })
    mocks.wcEquityRunWithLeaseHeld.mockImplementation(async () => {
      expect(activeAccountLeaseCount).toBeGreaterThan(0)
      return { success: true, status: 200, message: 'ok' }
    })
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: {
        wc_payout_risk_reset_v2_enabled: true,
        wc_request_balance_reset_enabled: true,
      },
    })
  })

  afterAll(async () => {

    try { vercelSql.on('error', () => {}) } catch {   }
    await applicationPool?.end()
    await dropIsolatedDatabase()
    await bootstrapPool?.end()
  }, 120_000)

  it('forces an old-style funded WC insert onto contract 2 with both phases pending', async () => {
    await seedAccount()
    await insertOldStylePayout()

    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_pending',
      wc_equity_reset_status: 'v2_pending',
    })
  })

  it('makes the old initializer and legacy pending claimer inert', async () => {
    await seedAccount()
    await insertOldStylePayout()

    const oldInitializer = await query(
      `UPDATE payout_requests
          SET wc_risk_reset_status = 'pending'
        WHERE id = $1
          AND wc_risk_reset_status IS NULL
        RETURNING id`,
      [PAYOUT_ID],
    )
    const oldClaimer = await query(
      `UPDATE payout_requests
          SET wc_risk_reset_status = 'sending'
        WHERE id = $1
          AND wc_risk_reset_status IN ('pending', 'failed')
        RETURNING id`,
      [PAYOUT_ID],
    )

    expect(oldInitializer.rowCount).toBe(0)
    expect(oldClaimer.rowCount).toBe(0)
    await expect(resetLib.initializeWealthchartsRequestRiskReset(PAYOUT_ID))
      .resolves.toBe(false)
    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_pending',
      wc_risk_reset_generation: 0,
    })
  })

  it('keeps v2 equity work invisible to old claim and reconcile SQL', async () => {
    await seedAccount()
    await insertOldStylePayout()

    const oldClaim = await query(
      `UPDATE payout_requests
          SET wc_equity_reset_status = 'sending',
              wc_equity_reset_attempt_at = NOW()
        WHERE id = $1
          AND wc_equity_reset_status = 'pending'
          AND wc_equity_reset_attempt_at IS NULL
        RETURNING id`,
      [PAYOUT_ID],
    )
    const oldReconcile = await query(
      `SELECT id
         FROM payout_requests
        WHERE id = $1
          AND wc_equity_reset_status = 'sending'`,
      [PAYOUT_ID],
    )

    expect(oldClaim.rowCount).toBe(0)
    expect(oldReconcile.rowCount).toBe(0)
    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_equity_reset_status: 'v2_pending',
      wc_equity_reset_attempt_at: null,
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('rejects an equity-only v2 transition into the legacy namespace', async () => {
    await seedAccount()
    await insertOldStylePayout()

    await expect(query(
      `UPDATE payout_requests
          SET wc_equity_reset_status = 'pending'
        WHERE id = $1`,
      [PAYOUT_ID],
    )).rejects.toMatchObject({ code: '23514' })
    expect((await marker()).wc_equity_reset_status).toBe('v2_pending')
  })

  it('clears spoofed reset authority on a canonical non-WC insert', async () => {
    await seedAccount({ provider: 'tradesea', accountType: 'funded' })
    await insertOldStylePayout({
      callerProvider: 'wealthcharts',
      riskStatus: 'v2_pending',
      contractVersion: 2,
      equityStatus: 'pending',
    })

    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: null,
      wc_risk_reset_status: null,
      wc_equity_reset_status: null,
    })
  })

  it('arms WC risk v2 but not equity for a canonical non-funded account', async () => {
    await seedAccount({ accountType: 'evaluation' })
    await insertOldStylePayout({ equityStatus: 'pending' })

    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_pending',
      wc_equity_reset_status: null,
    })
  })

  it('rejects a v2 contract downgrade', async () => {
    await seedAccount()
    await insertOldStylePayout()

    await expect(query(
      `UPDATE payout_requests
          SET wc_risk_reset_contract_version = 1,
              wc_risk_reset_status = 'pending'
        WHERE id = $1`,
      [PAYOUT_ID],
    )).rejects.toMatchObject({ code: '23514' })
    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_pending',
    })
  })

  it('rejects a malformed legacy-to-v2 transition', async () => {
    await seedAccount({ provider: 'tradesea' })
    await insertOldStylePayout({ riskStatus: null })
    await query(
      `UPDATE payout_requests
          SET wc_risk_reset_status = 'pending'
        WHERE id = $1`,
      [PAYOUT_ID],
    )
    await query(
      `UPDATE accounts SET provider = 'wealthcharts' WHERE id = $1`,
      [ACCOUNT_ID],
    )

    await expect(query(
      `UPDATE payout_requests
          SET wc_risk_reset_contract_version = 2
        WHERE id = $1`,
      [PAYOUT_ID],
    )).rejects.toMatchObject({ code: '23514' })
  })

  it('rejects a non-WC update that tries to manufacture v2 authority', async () => {
    await seedAccount({ provider: 'tradesea' })
    await insertOldStylePayout({ riskStatus: null })

    await expect(query(
      `UPDATE payout_requests
          SET wc_risk_reset_contract_version = 2,
              wc_risk_reset_status = 'v2_pending'
        WHERE id = $1`,
      [PAYOUT_ID],
    )).rejects.toMatchObject({ code: '23514' })
  })

  it('reinstalls the exported admission fence idempotently as ENABLE ALWAYS', async () => {
    await query(WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL)
    await query(WC_PAYOUT_RISK_RESET_V2_ADMISSION_SQL)

    const { rows } = await query(
      `SELECT COUNT(*)::int AS trigger_count,
              MIN(tgenabled) AS enabled_mode
         FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.payout_requests'::pg_catalog.regclass
          AND tgname = 'trg_payout_requests_wc_risk_reset_v2'
          AND NOT tgisinternal`,
    )
    expect(rows[0]).toMatchObject({ trigger_count: 1, enabled_mode: 'A' })
    await expect(assertAdmissionReady()).resolves.toBeUndefined()
  })

  it('does no certification or vendor work while the v2 execution flag is false', async () => {
    await seedReset()
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: {
        wc_payout_risk_reset_v2_enabled: false,
        wc_request_balance_reset_enabled: true,
      },
    })

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .resolves.toEqual({ payoutId: PAYOUT_ID, outcome: 'skipped' })
    expect(mocks.assertWcPayoutRiskResetV2SchemaReady).not.toHaveBeenCalled()
    expect(mocks.withWealthchartsAccountMutationLease).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect((await marker()).wc_risk_reset_status).toBe('v2_pending')
  })

  it('quarantines Phase-A backlog after execution is armed and never replays it', async () => {
    await query(
      `UPDATE wc_payout_risk_reset_v2_control
          SET execution_armed_at = NULL
        WHERE singleton = TRUE`,
    )
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: {
        wc_payout_risk_reset_v2_enabled: false,
        wc_request_balance_reset_enabled: true,
      },
    })
    await seedReset()

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .resolves.toEqual({ payoutId: PAYOUT_ID, outcome: 'skipped' })
    mocks.loadBotConfig.mockReturnValue({
      botPolicy: {
        wc_payout_risk_reset_v2_enabled: true,
        wc_request_balance_reset_enabled: true,
      },
    })
    const activated = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)

    expect(activated).toMatchObject({ outcome: 'needs_review' })
    expect(activated.error).toContain('predates the durable v2 execution epoch')
    expect(await marker()).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_needs_review',
    })
    expect(await attempts()).toHaveLength(0)
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('admits the first post-arm payout and keeps its boundary at or after the durable epoch', async () => {
    await query(
      `UPDATE wc_payout_risk_reset_v2_control
          SET execution_armed_at = NULL
        WHERE singleton = TRUE`,
    )
    await seedAccount()
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at,
         raw_payload
       ) VALUES (
         $1, '1723579200000-0', $2, NOW() - INTERVAL '1 minute',
         $3::jsonb
       )`,
      [
        EXTERNAL_ACCOUNT_ID,
        FROZEN_BALANCE,
        JSON.stringify({ cmd: 'balance', current: FROZEN_BALANCE }),
      ],
    )
    const executionArmedAt = await mocks.armWcPayoutRiskResetV2Execution()
    await insertOldStylePayout()

    const { rows: boundaryRows } = await query(
      `SELECT payout.created_at >= control.execution_armed_at AS eligible,
              control.execution_armed_at
         FROM payout_requests AS payout
         JOIN wc_payout_risk_reset_v2_control AS control
           ON control.singleton = TRUE
        WHERE payout.id = $1`,
      [PAYOUT_ID],
    )
    expect(new Date(executionArmedAt).toISOString()).toBe(
      new Date(boundaryRows[0].execution_armed_at).toISOString(),
    )
    expect(boundaryRows[0].eligible).toBe(true)

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .resolves.toMatchObject({ outcome: 'awaiting_confirm' })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('fails closed with zero vendor work when the admission trigger is missing', async () => {
    await seedReset()
    await query(
      `DROP TRIGGER trg_payout_requests_wc_risk_reset_v2
         ON public.payout_requests`,
    )

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .rejects.toThrow('trigger_ready')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('fails closed with zero vendor work when the admission trigger is disabled', async () => {
    await seedReset()
    await query(
      `ALTER TABLE public.payout_requests
         DISABLE TRIGGER trg_payout_requests_wc_risk_reset_v2`,
    )

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .rejects.toThrow('trigger_ready')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('fails closed with zero vendor work when attempt-generation uniqueness is missing', async () => {
    await seedReset()
    await query(
      `ALTER TABLE wc_payout_risk_reset_attempts
         DROP CONSTRAINT uq_wc_payout_risk_reset_attempt`,
    )
    try {
      await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
        .rejects.toThrow('attempt_identity_ready')
      expect(mocks.withWealthchartsAccountMutationLease).not.toHaveBeenCalled()
      expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
      expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    } finally {
      await query(
        `ALTER TABLE wc_payout_risk_reset_attempts
           ADD CONSTRAINT uq_wc_payout_risk_reset_attempt
           UNIQUE (payout_request_id, generation)`,
      )
    }
  })

  it('fails closed when the immutable attempt generation check is weakened', async () => {
    await seedReset()
    await query(
      `ALTER TABLE wc_payout_risk_reset_attempts
         DROP CONSTRAINT ck_wc_payout_risk_reset_attempt_generation;
       ALTER TABLE wc_payout_risk_reset_attempts
         ADD CONSTRAINT ck_wc_payout_risk_reset_attempt_generation
         CHECK (generation >= 0)`,
    )
    try {
      await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
        .rejects.toThrow('attempt_constraints_ready')
      expect(mocks.withWealthchartsAccountMutationLease).not.toHaveBeenCalled()
      expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
      expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    } finally {
      await query(
        `ALTER TABLE wc_payout_risk_reset_attempts
           DROP CONSTRAINT ck_wc_payout_risk_reset_attempt_generation;
         ALTER TABLE wc_payout_risk_reset_attempts
           ADD CONSTRAINT ck_wc_payout_risk_reset_attempt_generation
           CHECK (generation > 0)`,
      )
    }
  })

  it('blocks a drifted fresh provider read before either vendor mutation', async () => {
    await seedReset()
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: {
        account_id: EXTERNAL_ACCOUNT_ID,
        current_balance: FROZEN_BALANCE + 1,
        status: 'enabled',
      },
    })

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const [attempt] = await attempts()

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('does not equal the frozen request anchor')
    expect(await marker()).toMatchObject({
      wc_risk_reset_status: 'v2_needs_review',
      wc_equity_reset_status: 'v2_pending',
    })
    expect(attempt).toMatchObject({
      state: 'v2_pre_call_failed',
      call_started_at: null,
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('blocks before any vendor mutation when the consumer prefix has pending work', async () => {
    await seedReset()
    await query(
      `UPDATE wc_stream_ingest_state
          SET pending_count = 1,
              checked_at = NOW()
        WHERE state_key = 'primary'`,
    )

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('ingest prefix is not freshly verified complete')
    expect((await marker()).wc_risk_reset_status).toBe('v2_needs_review')
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('ignores unresolved quarantine before the boundary cursor', async () => {
    await seedReset()
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at, raw_payload
       ) VALUES ($1, '1723579200002-0', $2, NOW(), $3::jsonb)`,
      [
        EXTERNAL_ACCOUNT_ID,
        FROZEN_BALANCE,
        JSON.stringify({ cmd: 'balance', current: FROZEN_BALANCE }),
      ],
    )
    await query(
      `INSERT INTO wc_stream_quarantine (
         redis_message_id, stream_name, external_account_id, command,
         reason_code, raw_fields, observed_at
       ) VALUES (
         '1723579199999-0', 'wealthcharts', NULL, 'balance',
         'fixture_gap', '{}'::jsonb, NOW()
       )`,
    )

    await expect(resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID))
      .resolves.toMatchObject({ outcome: 'awaiting_confirm' })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('blocks unresolved account/global quarantine inside the boundary-to-latest cursor window', async () => {
    await seedReset()
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at, raw_payload
       ) VALUES ($1, '1723579200002-0', $2, NOW(), $3::jsonb)`,
      [
        EXTERNAL_ACCOUNT_ID,
        FROZEN_BALANCE,
        JSON.stringify({ cmd: 'balance', current: FROZEN_BALANCE }),
      ],
    )
    await query(
      `INSERT INTO wc_stream_quarantine (
         redis_message_id, stream_name, external_account_id, command,
         reason_code, raw_fields, observed_at
       ) VALUES (
         '1723579200001-0', 'wealthcharts', NULL, 'balance',
         'fixture_gap', '{}'::jsonb, NOW()
       )`,
    )

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('stream completeness is unresolved')
    expect((await marker()).wc_risk_reset_status).toBe('v2_needs_review')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('blocks a post-boundary balance cursor even when its observed timestamp is skewed backward', async () => {
    await seedReset()
    mocks.withWealthchartsAccountMutationLease.mockImplementationOnce(
      async (_externalAccountId: string, work: () => Promise<unknown>) => {
        await query(
          `INSERT INTO wc_account_snapshots (
             external_account_id, redis_message_id, balance, observed_at,
             raw_payload
           ) VALUES (
             $1, '1723579200002-0', $2, NOW() - INTERVAL '2 minutes',
             $3::jsonb
           )`,
          [
            EXTERNAL_ACCOUNT_ID,
            FROZEN_BALANCE + 100,
            JSON.stringify({ cmd: 'balance', current: FROZEN_BALANCE + 100 }),
          ],
        )
        activeAccountLeaseCount += 1
        try {
          return await work()
        } finally {
          activeAccountLeaseCount -= 1
        }
      },
    )

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('balance activity occurred after the request boundary')
    expect((await marker()).wc_risk_reset_status).toBe('v2_needs_review')
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('inserts an actual v2 attempt through all constraints and starts the call inside the account lease', async () => {
    await seedReset()
    mocks.modifyWcAccountWithLeaseHeld.mockImplementation(async () => {
      expect(activeAccountLeaseCount).toBe(1)
      const [attempt] = await attempts()
      expect(attempt.state).toBe('v2_call_started')
      expect(attempt.call_started_at).toBeInstanceOf(Date)
      return { success: true, status: 200, message: 'accepted' }
    })

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const row = await marker()
    const [attempt] = await attempts()

    expect(result).toMatchObject({
      outcome: 'awaiting_confirm',
      equity: 'submitted',
    })
    expect(row).toMatchObject({
      wc_risk_reset_contract_version: 2,
      wc_risk_reset_status: 'v2_awaiting_confirm',
      wc_risk_reset_generation: 1,
      wc_risk_reset_attempts: 1,
      wc_equity_reset_status: 'v2_submitted',
    })
    expect(attempt).toMatchObject({
      contract_version: 2,
      generation: 1,
      confirmation_requirement: 'required',
      equity_reset_intent: 'debit_required',
      equity_expected_debit: '2892.50',
      equity_confirmation_status: 'transport_accepted',
      state: 'v2_awaiting',
      confirmation_status: 'v2_pending',
      anchor_balance: '52892.50',
      expected_floor: '48000.00',
      response_status: 200,
    })
    expect(mocks.withWealthchartsAccountMutationLease).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('blocks the equity debit when provider balance activity arrives during the accepted risk PUT', async () => {
    await seedReset()
    mocks.modifyWcAccountWithLeaseHeld.mockImplementationOnce(async () => {
      expect(activeAccountLeaseCount).toBe(1)
      await query(
        `INSERT INTO wc_account_snapshots (
           external_account_id, redis_message_id, balance, observed_at,
           raw_payload
         ) VALUES ($1, '1723579200002-0', $2, NOW(), $3::jsonb)`,
        [
          EXTERNAL_ACCOUNT_ID,
          FROZEN_BALANCE - 100,
          JSON.stringify({ cmd: 'balance', current: FROZEN_BALANCE - 100 }),
        ],
      )
      return { success: true, status: 200, message: 'accepted' }
    })

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const [attempt] = await attempts()

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('balance activity occurred after the request boundary')
    expect(await marker()).toMatchObject({
      wc_risk_reset_status: 'v2_needs_review',
      wc_equity_reset_status: 'v2_pending',
      wc_equity_reset_attempt_at: null,
    })
    expect(attempt).toMatchObject({
      state: 'v2_awaiting',
      equity_confirmation_status: 'pending',
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('retains a pre-call failure as retryable audit and succeeds on a new generation', async () => {
    await seedReset()
    mocks.withWealthchartsAccountMutationLease
      .mockRejectedValueOnce(new Error('account lease unavailable'))

    const first = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const afterFailure = await marker()
    const [failedAttempt] = await attempts()

    expect(first).toMatchObject({ outcome: 'failed', generation: 1 })
    expect(afterFailure).toMatchObject({
      wc_risk_reset_status: 'v2_retryable',
      wc_risk_reset_generation: 1,
    })
    expect(failedAttempt).toMatchObject({
      contract_version: 2,
      generation: 1,
      state: 'v2_pre_call_failed',
      call_started_at: null,
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()

    const second = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const allAttempts = await attempts()

    expect(second).toMatchObject({ outcome: 'awaiting_confirm', generation: 2 })
    expect(allAttempts).toHaveLength(2)
    expect(allAttempts[0].state).toBe('v2_pre_call_failed')
    expect(allAttempts[1]).toMatchObject({
      generation: 2,
      state: 'v2_awaiting',
      confirmation_status: 'v2_pending',
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('records trailing NULL floor as explicit not-applicable, never provider proof', async () => {
    await seedReset()
    mocks.getAccountById.mockResolvedValue({
      ...electricAccount,
      accountStyle: 'track',
      billingStyle: 'standard',
    })

    const result = await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    const row = await marker()
    const [attempt] = await attempts()

    expect(result).toMatchObject({
      outcome: 'not_applicable',
      equity: 'skipped_trailing',
    })
    expect(row).toMatchObject({
      wc_risk_reset_status: 'v2_not_applicable',
      wc_equity_reset_status: 'v2_skipped_trailing',
    })
    expect(attempt).toMatchObject({
      confirmation_requirement: 'not_applicable',
      expected_floor: null,
      state: 'v2_not_applicable',
      confirmation_status: 'v2_not_applicable',
      equity_reset_intent: 'skipped_trailing',
      equity_confirmation_status: 'not_required',
      confirmed_at: null,
      evidence_redis_message_id: null,
      evidence_observed_at: null,
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('recovers an accepted-risk crash with exactly one equity call and no risk replay', async () => {
    await seedAcceptedRiskCrash()

    const first = await resetLib.retryPendingWealthchartsPaidRiskResets(5)
    const second = await resetLib.retryPendingWealthchartsPaidRiskResets(5)
    const row = await marker()
    const [attempt] = await attempts()

    expect(first).toMatchObject({
      attempted: 0,
      equityResumed: 1,
      equityConfirmed: 0,
    })
    expect(second).toMatchObject({
      attempted: 0,
      equityResumed: 0,
      equityConfirmed: 0,
    })
    expect(row).toMatchObject({
      wc_risk_reset_status: 'v2_awaiting_confirm',
      wc_equity_reset_status: 'v2_submitted',
    })
    expect(attempt).toMatchObject({
      state: 'v2_awaiting',
      confirmation_status: 'v2_pending',
      equity_confirmation_status: 'transport_accepted',
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('never debits an accepted-risk recovery after the live balance has fallen', async () => {
    await seedAcceptedRiskCrash()
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: {
        account_id: EXTERNAL_ACCOUNT_ID,
        current_balance: FROZEN_BALANCE - 500,
        status: 'enabled',
      },
    })

    const result = await resetLib.retryPendingWealthchartsPaidRiskResets(5)

    expect(result).toMatchObject({ attempted: 0, equityResumed: 0 })
    expect(await marker()).toMatchObject({
      wc_risk_reset_status: 'v2_needs_review',
      wc_equity_reset_status: 'v2_pending',
      wc_equity_reset_attempt_at: null,
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('never debits an accepted-risk recovery outside the five-minute request window', async () => {
    await query(
      `UPDATE wc_payout_risk_reset_v2_control
          SET execution_armed_at = NOW() - INTERVAL '10 minutes'
        WHERE singleton = TRUE`,
    )
    await seedAcceptedRiskCrash()
    await query(
      `UPDATE payout_requests
          SET created_at = NOW() - INTERVAL '6 minutes'
        WHERE id = $1`,
      [PAYOUT_ID],
    )

    const result = await resetLib.retryPendingWealthchartsPaidRiskResets(5)

    expect(result).toMatchObject({ attempted: 0, equityResumed: 0 })
    expect(await marker()).toMatchObject({
      wc_risk_reset_status: 'v2_needs_review',
      wc_equity_reset_status: 'v2_pending',
      wc_equity_reset_attempt_at: null,
    })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('refuses size-drifted equity-only recovery with zero vendor calls', async () => {
    await seedAcceptedRiskCrash()
    mocks.getAccountById.mockResolvedValue({
      ...electricAccount,
      accountSize: 100_000,
    })

    const result = await resetLib.retryPendingWealthchartsPaidRiskResets(5)
    const row = await marker()
    const [attempt] = await attempts()

    expect(result).toMatchObject({
      attempted: 0,
      equityResumed: 0,
      equityConfirmed: 0,
    })
    expect(row).toMatchObject({
      wc_risk_reset_status: 'v2_needs_review',
      wc_equity_reset_status: 'v2_pending',
    })
    expect(row.wc_risk_reset_last_error).toContain('account-size drift')
    expect(attempt.equity_confirmation_status).toBe('pending')
    expect(mocks.withWealthchartsAccountMutationLease).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('confirms an exact equity debit after an unchanged canonical intermediate frame', async () => {
    await seedReset()
    await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    await rewindEquityAttemptBoundary()
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200001-0',
      balance: FROZEN_BALANCE,
      secondsAfterAttempt: 1,
    })
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })

    await expect(resetLib.reconcileWealthchartsEquityResetConfirmations(10))
      .resolves.toBe(1)
    const [attempt] = await attempts()

    expect(attempt).toMatchObject({
      equity_confirmation_status: 'provider_confirmed',
      equity_before_redis_message_id: '1723579200000-0',
      equity_after_redis_message_id: '1723579200002-0',
    })
    expect(attempt.equity_confirmed_at).toBeInstanceOf(Date)
  })

  it('advances the next-cycle display basis only after exact v2 equity proof', async () => {
    await seedReset()
    await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)

    const beforeProof = await query(
      dbActual.WEALTHCHARTS_PROVIDER_CYCLE_START_SQL,
      [ACCOUNT_ID, EXTERNAL_ACCOUNT_ID, ACCOUNT_SIZE],
    )
    expect(beforeProof.rows[0].v2_equity_proven).toBe(false)
    expect(dbActual.resolveProviderCycleStartBalanceRow(
      beforeProof.rows[0],
      ACCOUNT_SIZE,
    )).toEqual({
      startBalance: FROZEN_BALANCE,
      balanceValidFromIso: null,
    })

    await rewindEquityAttemptBoundary()
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })
    await expect(resetLib.reconcileWealthchartsEquityResetConfirmations(10))
      .resolves.toBe(1)

    const afterProof = await query(
      dbActual.WEALTHCHARTS_PROVIDER_CYCLE_START_SQL,
      [ACCOUNT_ID, EXTERNAL_ACCOUNT_ID, ACCOUNT_SIZE],
    )
    expect(afterProof.rows[0].v2_equity_proven).toBe(true)
    const resolved = dbActual.resolveProviderCycleStartBalanceRow(
      afterProof.rows[0],
      ACCOUNT_SIZE,
    )
    expect(resolved.startBalance).toBe(ACCOUNT_SIZE)
    expect(resolved.balanceValidFromIso).toBe(
      new Date(afterProof.rows[0].v2_equity_valid_from).toISOString(),
    )
  })

  it('does not confirm exact equity frames until the ingest prefix is freshly complete through them', async () => {
    await seedReset()
    await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    await rewindEquityAttemptBoundary()
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })
    await query(
      `UPDATE wc_stream_ingest_state
          SET pending_count = 1,
              checked_at = NOW()
        WHERE state_key = 'primary'`,
    )

    await expect(resetLib.reconcileWealthchartsEquityResetConfirmations(10))
      .resolves.toBe(0)
    const [attempt] = await attempts()

    expect(attempt).toMatchObject({
      equity_confirmation_status: 'transport_accepted',
      equity_before_redis_message_id: null,
      equity_after_redis_message_id: null,
      equity_confirmed_at: null,
    })
  })

  it('does not confirm an exact target after a contradictory nontrivial frame', async () => {
    await seedReset()
    await resetLib.ensureWealthchartsPaidRiskReset(PAYOUT_ID)
    await rewindEquityAttemptBoundary()
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200001-0',
      balance: 51_000,
      secondsAfterAttempt: 1,
    })
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })

    await expect(resetLib.reconcileWealthchartsEquityResetConfirmations(10))
      .resolves.toBe(0)
    const [attempt] = await attempts()

    expect(attempt).toMatchObject({
      equity_confirmation_status: 'transport_accepted',
      equity_before_redis_message_id: null,
      equity_after_redis_message_id: null,
      equity_confirmed_at: null,
    })
  })

  it('hard-refuses an admin marker commit when unresolved quarantine overlaps the exact frame window', async () => {
    await seedAcceptedRiskCrash()
    await query(
      `INSERT INTO users (id, email) VALUES ($1, 'admin-gap@example.test')`,
      [electricAccount.userId],
    )
    await query(
      `UPDATE accounts
          SET user_id = $2,
              account_style = 'street',
              billing_style = 'standard'
        WHERE id = $1`,
      [ACCOUNT_ID, electricAccount.userId],
    )
    await query(
      `UPDATE payout_requests
          SET wc_equity_reset_status = 'v2_sending',
              wc_equity_reset_attempt_at = NOW() - INTERVAL '10 seconds'
        WHERE id = $1`,
      [PAYOUT_ID],
    )
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })
    await query(
      `INSERT INTO wc_stream_quarantine (
         redis_message_id, stream_name, external_account_id, command,
         reason_code, raw_fields, observed_at
       )
       SELECT '1723579200001-0', 'wealthcharts', NULL, 'balance',
              'fixture_gap', '{}'::jsonb,
              payout.wc_equity_reset_attempt_at + INTERVAL '1 second'
         FROM payout_requests AS payout
        WHERE payout.id = $1`,
      [PAYOUT_ID],
    )

    const result = await equityReconcileLib
      .reconcileWealthchartsEquityResetMarkers({
        payoutId: PAYOUT_ID,
        actor: { id: 'admin-1', email: 'admin@example.test' },
      })

    expect(result.preview.proven).toEqual([])
    expect(result.preview.unproven).toEqual([
      expect.objectContaining({
        payoutId: PAYOUT_ID,
        quarantineGapCount: 1,
        reason: expect.stringContaining('quarantine gap'),
      }),
    ])
    expect(result.results).toEqual([])
    expect((await marker()).wc_equity_reset_status).toBe('v2_sending')
  })

  it('hard-refuses an admin marker commit when the ingest prefix is not freshly complete', async () => {
    await seedAcceptedRiskCrash()
    await query(
      `INSERT INTO users (id, email)
       VALUES ($1, 'admin-prefix@example.test')`,
      [electricAccount.userId],
    )
    await query(
      `UPDATE accounts
          SET user_id = $2,
              account_style = 'street',
              billing_style = 'standard'
        WHERE id = $1`,
      [ACCOUNT_ID, electricAccount.userId],
    )
    await query(
      `UPDATE payout_requests
          SET wc_equity_reset_status = 'v2_sending',
              wc_equity_reset_attempt_at = NOW() - INTERVAL '10 seconds'
        WHERE id = $1`,
      [PAYOUT_ID],
    )
    await insertPostEquitySnapshot({
      redisMessageId: '1723579200002-0',
      balance: ACCOUNT_SIZE,
      secondsAfterAttempt: 2,
    })
    await query(
      `UPDATE wc_stream_ingest_state
          SET pending_count = 1,
              checked_at = NOW()
        WHERE state_key = 'primary'`,
    )

    const result = await equityReconcileLib
      .reconcileWealthchartsEquityResetMarkers({
        payoutId: PAYOUT_ID,
        actor: { id: 'admin-1', email: 'admin@example.test' },
      })

    expect(result.preview.proven).toEqual([])
    expect(result.preview.unproven).toEqual([
      expect.objectContaining({
        payoutId: PAYOUT_ID,
        ingestPrefixVerified: false,
        reason: expect.stringContaining('ingest prefix'),
      }),
    ])
    expect(result.results).toEqual([])
    expect((await marker()).wc_equity_reset_status).toBe('v2_sending')
  })

  it('does not treat confirmed risk with pending equity as policy-complete', async () => {
    await seedAcceptedRiskCrash()
    await query(
      `UPDATE payout_requests
          SET wc_risk_reset_status = 'v2_confirmed'
        WHERE id = $1`,
      [PAYOUT_ID],
    )
    await query(
      `UPDATE wc_payout_risk_reset_attempts
          SET state = 'v2_confirmed',
              confirmation_status = 'v2_confirmed',
              confirmed_at = NOW(),
              evidence_redis_message_id = '1723579200001-0',
              evidence_observed_at = NOW()
        WHERE payout_request_id = $1`,
      [PAYOUT_ID],
    )

    const { rows } = await query(
      `SELECT
         EXISTS (
           SELECT 1
             FROM payout_requests AS payout
             JOIN wc_payout_risk_reset_attempts AS attempt
               ON attempt.payout_request_id = payout.id
              AND attempt.generation = payout.wc_risk_reset_generation
            WHERE payout.id = $1
              AND payout.wc_risk_reset_contract_version = 2
              AND attempt.contract_version = 2
              AND attempt.state = 'v2_confirmed'
              AND attempt.confirmation_status = 'v2_confirmed'
              AND attempt.confirmation_requirement = 'required'
              AND attempt.confirmed_at IS NOT NULL
              AND attempt.evidence_redis_message_id ~ '^[0-9]+-[0-9]+$'
              AND attempt.evidence_observed_at IS NOT NULL
         ) AS risk_confirmed,
         EXISTS (
           SELECT 1
             FROM payout_requests AS payout
             JOIN wc_payout_risk_reset_attempts AS attempt
               ON attempt.payout_request_id = payout.id
              AND attempt.generation = payout.wc_risk_reset_generation
            WHERE payout.id = $1
              AND payout.wc_risk_reset_contract_version = 2
              AND attempt.contract_version = 2
              AND attempt.state = 'v2_confirmed'
              AND attempt.confirmation_status = 'v2_confirmed'
              AND attempt.confirmation_requirement = 'required'
              AND attempt.confirmed_at IS NOT NULL
              AND (
                (
                  attempt.equity_reset_intent = 'debit_required'
                  AND attempt.equity_confirmation_status = 'provider_confirmed'
                  AND attempt.equity_expected_debit > 0
                  AND attempt.equity_response_status BETWEEN 200 AND 299
                  AND attempt.equity_response_at IS NOT NULL
                  AND attempt.equity_confirmed_at IS NOT NULL
                  AND payout.wc_equity_reset_status = 'v2_submitted'
                  AND payout.wc_equity_reset_attempt_at IS NOT NULL
                )
                OR (
                  attempt.equity_reset_intent = 'not_required_at_size'
                  AND attempt.equity_confirmation_status = 'not_required'
                  AND payout.wc_equity_reset_status = 'v2_submitted'
                  AND payout.wc_equity_reset_attempt_at IS NOT NULL
                )
              )
         ) AS policy_complete`,
      [PAYOUT_ID],
    )

    expect(rows[0]).toEqual({ risk_confirmed: true, policy_complete: false })
    expect((await marker()).wc_equity_reset_status).toBe('v2_pending')
  })

  it('drains legacy and v2 risk confirmations together after Phase-B activation', async () => {
    const legacyAccountId = 'it-wc-legacy-confirm-account'
    const legacyExternalId = 'IT-WC-LEGACY-CONFIRM'
    const legacyPayoutId = 'it-wc-legacy-confirm-payout'
    await seedAccount({
      id: legacyAccountId,
      provider: 'tradesea',
      externalAccountId: legacyExternalId,
    })
    await insertOldStylePayout({
      id: legacyPayoutId,
      accountId: legacyAccountId,
      callerProvider: 'tradesea',
      riskStatus: null,
    })
    await query(
      `UPDATE payout_requests
          SET wc_risk_reset_contract_version = 1,
              wc_risk_reset_status = 'awaiting_confirm',
              wc_risk_reset_generation = 1
        WHERE id = $1`,
      [legacyPayoutId],
    )
    await query(
      `UPDATE accounts SET provider = 'wealthcharts' WHERE id = $1`,
      [legacyAccountId],
    )
    await query(
      `INSERT INTO wc_payout_risk_reset_attempts (
         payout_request_id, contract_version, generation, account_id,
         external_account_id, state, confirmation_status, anchor_balance,
         expected_floor, claimed_at, call_started_at, response_at,
         response_status
       ) VALUES (
         $1, 1, 1, $2, $3, 'awaiting', 'pending', 52000,
         48000, NOW() - INTERVAL '3 minutes',
         NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '119 seconds', 200
       )`,
      [legacyPayoutId, legacyAccountId, legacyExternalId],
    )
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at, raw_payload
       ) VALUES (
         $1, '1723579300000-0', 52000, NOW() - INTERVAL '1 minute',
         '{"prop":{"daily_calculated_threshold":"48000"}}'::jsonb
       )`,
      [legacyExternalId],
    )

    await seedAcceptedRiskCrash()
    await query(
      `UPDATE payout_requests
          SET wc_risk_reset_status = 'v2_awaiting_confirm'
        WHERE id = $1`,
      [PAYOUT_ID],
    )
    await query(
      `INSERT INTO wc_account_snapshots (
         external_account_id, redis_message_id, balance, observed_at, raw_payload
       ) VALUES (
         $1, '1723579400000-0', $2, NOW() - INTERVAL '10 seconds',
         '{"prop":{"daily_calculated_threshold":"48000"}}'::jsonb
       )`,
      [EXTERNAL_ACCOUNT_ID, FROZEN_BALANCE],
    )

    const results = await confirmationLib
      .reconcileWealthchartsRiskResetConfirmations(10)
    const { rows: states } = await query(
      `SELECT id, wc_risk_reset_status
         FROM payout_requests
        WHERE id = ANY($1::text[])
        ORDER BY id`,
      [[legacyPayoutId, PAYOUT_ID]],
    )

    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({
        payoutId: legacyPayoutId,
        outcome: 'confirmed',
      }),
      expect.objectContaining({
        payoutId: PAYOUT_ID,
        outcome: 'confirmed',
      }),
    ]))
    expect(states).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: legacyPayoutId,
        wc_risk_reset_status: 'submitted',
      }),
      expect.objectContaining({
        id: PAYOUT_ID,
        wc_risk_reset_status: 'v2_confirmed',
      }),
    ]))
  })
})
