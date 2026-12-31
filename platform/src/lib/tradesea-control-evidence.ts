import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto'
import { sql } from '@vercel/postgres'

export const TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION = 1 as const
export const TRADESEA_CONTROL_SOURCE_KIND =
  'rithmic_protocol_current_state_v1' as const
export const TRADESEA_CONTROL_EVIDENCE_PURPOSE =
  'case_hold_pre_dispatch' as const
export const TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE =
  'case_hold_post_ack' as const
export type TradeseaControlEvidencePurpose =
  | typeof TRADESEA_CONTROL_EVIDENCE_PURPOSE
  | typeof TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE

export const TRADESEA_CONTROL_EVIDENCE_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS tradesea_account_control_observations (
     id BIGSERIAL PRIMARY KEY,
     schema_version SMALLINT NOT NULL
       CHECK (schema_version = 1),
     source_kind TEXT NOT NULL
       CHECK (source_kind = 'rithmic_protocol_current_state_v1'),
     purpose TEXT NOT NULL,
     producer_key_id VARCHAR(100) NOT NULL,
     environment_id VARCHAR(100) NOT NULL,
     source_endpoint_id VARCHAR(200) NOT NULL,
     ib_id VARCHAR(100) NOT NULL,
     external_account_id VARCHAR(255) NOT NULL,
     bound_operation_id VARCHAR(80) NOT NULL,
     probe_nonce VARCHAR(128) NOT NULL,
     target_attestation_sha256 CHAR(64) NOT NULL
       CHECK (target_attestation_sha256 ~ '^[0-9a-f]{64}$'),
     source_session_id VARCHAR(200) NOT NULL,
     source_event_id VARCHAR(200) NOT NULL,
     source_cursor VARCHAR(200) NOT NULL,
     source_observed_at TIMESTAMPTZ NOT NULL,
     received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
     producer_instance_id VARCHAR(200) NOT NULL,
     producer_build_sha CHAR(40) NOT NULL
       CHECK (producer_build_sha ~ '^[0-9a-f]{40}$'),
     source_payload_sha256 CHAR(64) NOT NULL
       CHECK (source_payload_sha256 ~ '^[0-9a-f]{64}$'),
     fcm_liquidating_only BOOLEAN NOT NULL,
     ib_liquidating_only BOOLEAN,
     trader_liquidating_only BOOLEAN,
     effective_liquidating_only BOOLEAN,
     account_status VARCHAR(30),
     envelope_sha256 CHAR(64) NOT NULL
       CHECK (envelope_sha256 ~ '^[0-9a-f]{64}$'),
     signature_base64 VARCHAR(128) NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT tradesea_control_observation_source_event
       UNIQUE (source_kind, source_session_id, source_event_id),
     CONSTRAINT tradesea_control_observation_probe
       UNIQUE (bound_operation_id, probe_nonce),
     CONSTRAINT tradesea_control_observation_purpose_contract
       CHECK (
         purpose IN ('case_hold_pre_dispatch', 'case_hold_post_ack')
       )
   )`,
  `DO $$
   BEGIN
     IF EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'tradesea_account_control_observations_purpose_check'
          AND conrelid =
              'tradesea_account_control_observations'::regclass
     ) THEN
       ALTER TABLE tradesea_account_control_observations
         DROP CONSTRAINT
           tradesea_account_control_observations_purpose_check;
     END IF;

     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'tradesea_control_observation_purpose_contract'
          AND conrelid =
              'tradesea_account_control_observations'::regclass
          AND pg_get_constraintdef(oid) LIKE '%case_hold_post_ack%'
     ) THEN
       ALTER TABLE tradesea_account_control_observations
         DROP CONSTRAINT IF EXISTS
           tradesea_control_observation_purpose_contract;
       ALTER TABLE tradesea_account_control_observations
         ADD CONSTRAINT tradesea_control_observation_purpose_contract
         CHECK (
           purpose IN ('case_hold_pre_dispatch', 'case_hold_post_ack')
         );
     END IF;
   END
   $$`,
  `CREATE INDEX IF NOT EXISTS idx_tradesea_control_observation_operation
     ON tradesea_account_control_observations (
       bound_operation_id,
       source_observed_at DESC,
       id DESC
     )`,
  `CREATE INDEX IF NOT EXISTS idx_tradesea_control_observation_account
     ON tradesea_account_control_observations (
       environment_id,
       ib_id,
       external_account_id,
       source_observed_at DESC,
       id DESC
     )`,
  `CREATE OR REPLACE FUNCTION reject_tradesea_control_observation_mutation()
   RETURNS TRIGGER
   LANGUAGE plpgsql
   AS $$
   BEGIN
     RAISE EXCEPTION
       'tradesea_account_control_observations is append-only'
       USING ERRCODE = '55000';
   END
   $$`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_trigger
        WHERE tgname = 'trg_tradesea_control_observations_append_only'
          AND tgrelid =
                'tradesea_account_control_observations'::regclass
          AND NOT tgisinternal
     ) THEN
       CREATE TRIGGER trg_tradesea_control_observations_append_only
       BEFORE UPDATE OR DELETE
       ON tradesea_account_control_observations
       FOR EACH ROW
       EXECUTE FUNCTION reject_tradesea_control_observation_mutation();
     END IF;
   END
   $$`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_trigger
        WHERE tgname =
              'trg_tradesea_control_observations_reject_truncate'
          AND tgrelid =
                'tradesea_account_control_observations'::regclass
          AND NOT tgisinternal
     ) THEN
       CREATE TRIGGER
         trg_tradesea_control_observations_reject_truncate
       BEFORE TRUNCATE
       ON tradesea_account_control_observations
       FOR EACH STATEMENT
       EXECUTE FUNCTION reject_tradesea_control_observation_mutation();
     END IF;
   END
   $$`,
] as const

export interface TradeseaControlEvidenceEnvelopeV1 {
  schemaVersion: typeof TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION
  sourceKind: typeof TRADESEA_CONTROL_SOURCE_KIND
  purpose: TradeseaControlEvidencePurpose
  producerKeyId: string
  environmentId: string
  sourceEndpointId: string
  ibId: string
  externalAccountId: string
  boundOperationId: string
  probeNonce: string
  targetAttestationSha256: string
  sourceSessionId: string
  sourceEventId: string
  sourceCursor: string
  sourceObservedAt: string
  producerInstanceId: string
  producerBuildSha: string
  sourcePayloadSha256: string
  fcmLiquidatingOnly: boolean
  ibLiquidatingOnly: boolean | null
  traderLiquidatingOnly: boolean | null
  effectiveLiquidatingOnly: boolean | null
  accountStatus: string | null
}

export interface TradeseaControlObservation
  extends TradeseaControlEvidenceEnvelopeV1 {
  id: string
  receivedAt: string
  envelopeSha256: string
  signatureBase64: string
  createdAt: string
}

interface ControlObservationRow {
  id: string | number
  schema_version: number
  source_kind: typeof TRADESEA_CONTROL_SOURCE_KIND
  purpose: TradeseaControlEvidencePurpose
  producer_key_id: string
  environment_id: string
  source_endpoint_id: string
  ib_id: string
  external_account_id: string
  bound_operation_id: string
  probe_nonce: string
  target_attestation_sha256: string
  source_session_id: string
  source_event_id: string
  source_cursor: string
  source_observed_at: string | Date
  received_at: string | Date
  producer_instance_id: string
  producer_build_sha: string
  source_payload_sha256: string
  fcm_liquidating_only: boolean
  ib_liquidating_only: boolean | null
  trader_liquidating_only: boolean | null
  effective_liquidating_only: boolean | null
  account_status: string | null
  envelope_sha256: string
  signature_base64: string
  created_at: string | Date
}

export interface TradeseaControlEvidenceVerificationConfig {
  publicKeyPem: string
  producerKeyId: string
  environmentId: string
  sourceEndpointId: string
  ibId: string
  now?: Date
}

function requiredText(value: unknown, name: string, max: number): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized) throw new Error(`${name} is required`)
  if (normalized.length > max) throw new Error(`${name} is too long`)
  return normalized
}

function optionalText(
  value: unknown,
  name: string,
  max: number,
): string | null {
  if (value == null) return null
  const normalized = String(value).trim()
  if (!normalized) return null
  if (normalized.length > max) throw new Error(`${name} is too long`)
  return normalized
}

function optionalBoolean(value: unknown, name: string): boolean | null {
  if (value == null) return null
  if (typeof value !== 'boolean') throw new Error(`${name} must be a boolean`)
  return value
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function strictBase64Signature(value: unknown): {
  normalized: string
  bytes: Buffer
} {
  const normalized = requiredText(value, 'signatureBase64', 128)
  if (!/^[A-Za-z0-9+/]{86}==$/.test(normalized)) {
    throw new Error('signatureBase64 must be one Ed25519 signature')
  }
  const bytes = Buffer.from(normalized, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== normalized) {
    throw new Error('signatureBase64 must be canonical base64')
  }
  return { normalized, bytes }
}

function normalizeEnvelope(
  input: unknown,
  now: Date,
): TradeseaControlEvidenceEnvelopeV1 {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('control evidence envelope must be an object')
  }
  const raw = input as Record<string, unknown>
  const expectedKeys = new Set([
    'schemaVersion',
    'sourceKind',
    'purpose',
    'producerKeyId',
    'environmentId',
    'sourceEndpointId',
    'ibId',
    'externalAccountId',
    'boundOperationId',
    'probeNonce',
    'targetAttestationSha256',
    'sourceSessionId',
    'sourceEventId',
    'sourceCursor',
    'sourceObservedAt',
    'producerInstanceId',
    'producerBuildSha',
    'sourcePayloadSha256',
    'fcmLiquidatingOnly',
    'ibLiquidatingOnly',
    'traderLiquidatingOnly',
    'effectiveLiquidatingOnly',
    'accountStatus',
  ])
  const extraKeys = Object.keys(raw).filter((key) => !expectedKeys.has(key))
  const missingKeys = Array.from(expectedKeys).filter(
    (key) => !Object.prototype.hasOwnProperty.call(raw, key),
  )
  if (extraKeys.length > 0 || missingKeys.length > 0) {
    throw new Error(
      `control evidence envelope keys do not match v1 (extra=${extraKeys.join(',') || 'none'}; missing=${missingKeys.join(',') || 'none'})`,
    )
  }
  if (raw.schemaVersion !== TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION) {
    throw new Error('unsupported control evidence schemaVersion')
  }
  if (raw.sourceKind !== TRADESEA_CONTROL_SOURCE_KIND) {
    throw new Error('unsupported control evidence sourceKind')
  }
  if (
    raw.purpose !== TRADESEA_CONTROL_EVIDENCE_PURPOSE
    && raw.purpose !== TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE
  ) {
    throw new Error('unsupported control evidence purpose')
  }
  const sourceObservedAtDate = new Date(
    requiredText(raw.sourceObservedAt, 'sourceObservedAt', 50),
  )
  if (!Number.isFinite(sourceObservedAtDate.getTime())) {
    throw new Error('sourceObservedAt must be a valid timestamp')
  }
  const ageMs = now.getTime() - sourceObservedAtDate.getTime()
  if (ageMs < -5_000 || ageMs > 60_000) {
    throw new Error(
      'sourceObservedAt must be no more than 5 seconds ahead or 60 seconds old',
    )
  }
  if (typeof raw.fcmLiquidatingOnly !== 'boolean') {
    throw new Error('fcmLiquidatingOnly must be an exact boolean')
  }

  const probeNonce = requiredText(raw.probeNonce, 'probeNonce', 128)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(probeNonce)) {
    throw new Error('probeNonce must be 32-128 base64url characters')
  }
  const targetAttestationSha256 = requiredText(
    raw.targetAttestationSha256,
    'targetAttestationSha256',
    64,
  ).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(targetAttestationSha256)) {
    throw new Error('targetAttestationSha256 must be a SHA-256 hex digest')
  }
  const producerBuildSha = requiredText(
    raw.producerBuildSha,
    'producerBuildSha',
    40,
  ).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(producerBuildSha)) {
    throw new Error('producerBuildSha must be a full Git SHA-1 hex digest')
  }
  const sourcePayloadSha256 = requiredText(
    raw.sourcePayloadSha256,
    'sourcePayloadSha256',
    64,
  ).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sourcePayloadSha256)) {
    throw new Error('sourcePayloadSha256 must be a SHA-256 hex digest')
  }

  return {
    schemaVersion: TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION,
    sourceKind: TRADESEA_CONTROL_SOURCE_KIND,
    purpose: raw.purpose,
    producerKeyId: requiredText(raw.producerKeyId, 'producerKeyId', 100),
    environmentId: requiredText(raw.environmentId, 'environmentId', 100),
    sourceEndpointId: requiredText(
      raw.sourceEndpointId,
      'sourceEndpointId',
      200,
    ),
    ibId: requiredText(raw.ibId, 'ibId', 100),
    externalAccountId: requiredText(
      raw.externalAccountId,
      'externalAccountId',
      255,
    ),
    boundOperationId: requiredText(
      raw.boundOperationId,
      'boundOperationId',
      80,
    ),
    probeNonce,
    targetAttestationSha256,
    sourceSessionId: requiredText(
      raw.sourceSessionId,
      'sourceSessionId',
      200,
    ),
    sourceEventId: requiredText(raw.sourceEventId, 'sourceEventId', 200),
    sourceCursor: requiredText(raw.sourceCursor, 'sourceCursor', 200),
    sourceObservedAt: sourceObservedAtDate.toISOString(),
    producerInstanceId: requiredText(
      raw.producerInstanceId,
      'producerInstanceId',
      200,
    ),
    producerBuildSha,
    sourcePayloadSha256,
    fcmLiquidatingOnly: raw.fcmLiquidatingOnly,
    ibLiquidatingOnly: optionalBoolean(
      raw.ibLiquidatingOnly,
      'ibLiquidatingOnly',
    ),
    traderLiquidatingOnly: optionalBoolean(
      raw.traderLiquidatingOnly,
      'traderLiquidatingOnly',
    ),
    effectiveLiquidatingOnly: optionalBoolean(
      raw.effectiveLiquidatingOnly,
      'effectiveLiquidatingOnly',
    ),
    accountStatus: optionalText(raw.accountStatus, 'accountStatus', 30),
  }
}

export function canonicalizeTradeseaControlEvidenceEnvelope(
  envelope: TradeseaControlEvidenceEnvelopeV1,
): string {
  return JSON.stringify({
    schemaVersion: envelope.schemaVersion,
    sourceKind: envelope.sourceKind,
    purpose: envelope.purpose,
    producerKeyId: envelope.producerKeyId,
    environmentId: envelope.environmentId,
    sourceEndpointId: envelope.sourceEndpointId,
    ibId: envelope.ibId,
    externalAccountId: envelope.externalAccountId,
    boundOperationId: envelope.boundOperationId,
    probeNonce: envelope.probeNonce,
    targetAttestationSha256: envelope.targetAttestationSha256,
    sourceSessionId: envelope.sourceSessionId,
    sourceEventId: envelope.sourceEventId,
    sourceCursor: envelope.sourceCursor,
    sourceObservedAt: envelope.sourceObservedAt,
    producerInstanceId: envelope.producerInstanceId,
    producerBuildSha: envelope.producerBuildSha,
    sourcePayloadSha256: envelope.sourcePayloadSha256,
    fcmLiquidatingOnly: envelope.fcmLiquidatingOnly,
    ibLiquidatingOnly: envelope.ibLiquidatingOnly,
    traderLiquidatingOnly: envelope.traderLiquidatingOnly,
    effectiveLiquidatingOnly: envelope.effectiveLiquidatingOnly,
    accountStatus: envelope.accountStatus,
  })
}

export function computeTradeseaControlTargetAttestation(input: {
  environmentId: string
  ibId: string
  mutationTargetAttestationSha256: string
  externalAccountId: string
  caseUserId: string
  localAccountId: string
  holdId: string | number
  holdVersion: string | number
  operationId: string
  operationGeneration: string | number
}): string {
  const canonical = JSON.stringify({
    contract: 'tradesea-case-control-target-v1',
    environmentId: requiredText(input.environmentId, 'environmentId', 100),
    ibId: requiredText(input.ibId, 'ibId', 100),
    mutationTargetAttestationSha256: (() => {
      const digest = requiredText(
        input.mutationTargetAttestationSha256,
        'mutationTargetAttestationSha256',
        64,
      ).toLowerCase()
      if (!/^[0-9a-f]{64}$/.test(digest)) {
        throw new Error(
          'mutationTargetAttestationSha256 must be a SHA-256 hex digest',
        )
      }
      return digest
    })(),
    externalAccountId: requiredText(
      input.externalAccountId,
      'externalAccountId',
      255,
    ),
    caseUserId: requiredText(input.caseUserId, 'caseUserId', 50),
    localAccountId: requiredText(input.localAccountId, 'localAccountId', 50),
    holdId: requiredText(String(input.holdId), 'holdId', 40),
    holdVersion: requiredText(String(input.holdVersion), 'holdVersion', 40),
    operationId: requiredText(input.operationId, 'operationId', 80),
    operationGeneration: requiredText(
      String(input.operationGeneration),
      'operationGeneration',
      40,
    ),
  })
  return sha256(canonical)
}

export interface TradeseaMutationTargetIdentity {
  targetEnvironment: 'test' | 'production'
  sftpHost: string
  sftpPort: number
  sftpUser: string
  sftpHostKeySha256: string
  ibId: string
  coperationsPath: string
}

export function computeTradeseaMutationTargetAttestation(
  input: TradeseaMutationTargetIdentity,
): string {
  if (!['test', 'production'].includes(input.targetEnvironment)) {
    throw new Error('RITHMIC_TARGET_ENV must be test or production')
  }
  const sftpHost = requiredText(input.sftpHost, 'RITHMIC_SFTP_HOST', 255)
    .toLowerCase()
  if (
    !Number.isSafeInteger(input.sftpPort)
    || input.sftpPort < 1
    || input.sftpPort > 65_535
  ) {
    throw new Error('RITHMIC_SFTP_PORT must be an integer from 1 to 65535')
  }
  const hostKey = requiredText(
    input.sftpHostKeySha256,
    'RITHMIC_SFTP_HOST_KEY_SHA256',
    100,
  )
  if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(hostKey)) {
    throw new Error(
      'RITHMIC_SFTP_HOST_KEY_SHA256 must be one SHA-256 host fingerprint',
    )
  }
  const canonical = JSON.stringify({
    contract: 'tradesea-rithmic-mutation-target-v1',
    targetEnvironment: input.targetEnvironment,
    sftpHost,
    sftpPort: input.sftpPort,
    sftpUser: requiredText(input.sftpUser, 'RITHMIC_SFTP_USER', 200),
    sftpHostKeySha256: hostKey,
    ibId: requiredText(input.ibId, 'RITHMIC_IB_ID', 100),
    coperationsPath: requiredText(
      input.coperationsPath,
      'RITHMIC_COPERATIONS_FOLDER',
      300,
    ).replace(/^\/+|\/+$/g, ''),
  })
  return sha256(canonical)
}

function coperationsPathFromEnvironment(): string {
  const explicit = process.env.RITHMIC_COPERATIONS_FOLDER?.trim()
  if (explicit) return explicit
  const rawPrefix =
    process.env.RITHMIC_OPS_PREFIX
    ?? process.env.RITHMIC_PATH_PREFIX
    ?? 'RithmicTest/'
  const prefix = rawPrefix.trim().replace(/\/+$/, '')
  return prefix ? `${prefix}/coperations` : 'coperations'
}

export function tradeseaControlBindingIdentityFromEnvironment(): {
  environmentId: string
  sourceEndpointId: string
  ibId: string
  mutationTargetAttestationSha256: string
} {
  const targetEnvironment = requiredText(
    process.env.RITHMIC_TARGET_ENV,
    'RITHMIC_TARGET_ENV',
    20,
  ).toLowerCase()
  if (!['test', 'production'].includes(targetEnvironment)) {
    throw new Error('RITHMIC_TARGET_ENV must be test or production')
  }
  const ibId = requiredText(process.env.RITHMIC_IB_ID, 'RITHMIC_IB_ID', 100)
  const rawPort = requiredText(
    process.env.RITHMIC_SFTP_PORT ?? '22',
    'RITHMIC_SFTP_PORT',
    10,
  )
  const sftpPort = Number(rawPort)
  return {
    environmentId: requiredText(
      process.env.RITHMIC_CONTROL_ENVIRONMENT_ID,
      'RITHMIC_CONTROL_ENVIRONMENT_ID',
      100,
    ),
    sourceEndpointId: requiredText(
      process.env.RITHMIC_CONTROL_SOURCE_ENDPOINT_ID,
      'RITHMIC_CONTROL_SOURCE_ENDPOINT_ID',
      200,
    ),
    ibId,
    mutationTargetAttestationSha256:
      computeTradeseaMutationTargetAttestation({
        targetEnvironment:
          targetEnvironment as TradeseaMutationTargetIdentity['targetEnvironment'],
        sftpHost: requiredText(
          process.env.RITHMIC_SFTP_HOST,
          'RITHMIC_SFTP_HOST',
          255,
        ),
        sftpPort,
        sftpUser: requiredText(
          process.env.RITHMIC_SFTP_USER,
          'RITHMIC_SFTP_USER',
          200,
        ),
        sftpHostKeySha256: requiredText(
          process.env.RITHMIC_SFTP_HOST_KEY_SHA256,
          'RITHMIC_SFTP_HOST_KEY_SHA256',
          100,
        ),
        ibId,
        coperationsPath: coperationsPathFromEnvironment(),
      }),
  }
}

function configFromEnvironment(): TradeseaControlEvidenceVerificationConfig {
  const bindingIdentity = tradeseaControlBindingIdentityFromEnvironment()
  return {
    publicKeyPem: requiredText(
      process.env.RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY?.replace(/\\n/g, '\n'),
      'RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY',
      10_000,
    ),
    producerKeyId: requiredText(
      process.env.RITHMIC_CONTROL_EVIDENCE_KEY_ID,
      'RITHMIC_CONTROL_EVIDENCE_KEY_ID',
      100,
    ),
    environmentId: bindingIdentity.environmentId,
    sourceEndpointId: bindingIdentity.sourceEndpointId,
    ibId: bindingIdentity.ibId,
  }
}

export function verifyTradeseaControlEvidenceEnvelope(
  input: unknown,
  signatureBase64Input: unknown,
  configInput?: TradeseaControlEvidenceVerificationConfig,
): {
  envelope: TradeseaControlEvidenceEnvelopeV1
  canonicalEnvelope: string
  envelopeSha256: string
  signatureBase64: string
} {
  const config = configInput ?? configFromEnvironment()
  const now = config.now ?? new Date()
  if (!Number.isFinite(now.getTime())) throw new Error('verification time is invalid')
  const envelope = normalizeEnvelope(input, now)
  const expectedIdentity = [
    ['producerKeyId', envelope.producerKeyId, config.producerKeyId],
    ['environmentId', envelope.environmentId, config.environmentId],
    ['sourceEndpointId', envelope.sourceEndpointId, config.sourceEndpointId],
    ['ibId', envelope.ibId, config.ibId],
  ] as const
  for (const [name, actual, expected] of expectedIdentity) {
    if (actual !== expected) {
      throw new Error(`${name} does not match the pinned control source`)
    }
  }

  const canonicalEnvelope =
    canonicalizeTradeseaControlEvidenceEnvelope(envelope)
  const signature = strictBase64Signature(signatureBase64Input)
  let verified = false
  try {
    verified = verifySignature(
      null,
      Buffer.from(canonicalEnvelope, 'utf8'),
      createPublicKey(config.publicKeyPem.replace(/\\n/g, '\n')),
      signature.bytes,
    )
  } catch {
    verified = false
  }

  const actual = Buffer.from(verified ? '1' : '0')
  const expected = Buffer.from('1')
  if (!timingSafeEqual(actual, expected)) {
    throw new Error('invalid TradeSea control evidence signature')
  }
  return {
    envelope,
    canonicalEnvelope,
    envelopeSha256: sha256(canonicalEnvelope),
    signatureBase64: signature.normalized,
  }
}

function fromRow(row: ControlObservationRow): TradeseaControlObservation {
  return {
    id: String(row.id),
    schemaVersion: TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION,
    sourceKind: row.source_kind,
    purpose: row.purpose,
    producerKeyId: row.producer_key_id,
    environmentId: row.environment_id,
    sourceEndpointId: row.source_endpoint_id,
    ibId: row.ib_id,
    externalAccountId: row.external_account_id,
    boundOperationId: row.bound_operation_id,
    probeNonce: row.probe_nonce,
    targetAttestationSha256: row.target_attestation_sha256,
    sourceSessionId: row.source_session_id,
    sourceEventId: row.source_event_id,
    sourceCursor: row.source_cursor,
    sourceObservedAt: iso(row.source_observed_at),
    receivedAt: iso(row.received_at),
    producerInstanceId: row.producer_instance_id,
    producerBuildSha: row.producer_build_sha,
    sourcePayloadSha256: row.source_payload_sha256,
    fcmLiquidatingOnly: row.fcm_liquidating_only,
    ibLiquidatingOnly: row.ib_liquidating_only ?? null,
    traderLiquidatingOnly: row.trader_liquidating_only ?? null,
    effectiveLiquidatingOnly: row.effective_liquidating_only ?? null,
    accountStatus: row.account_status ?? null,
    envelopeSha256: row.envelope_sha256,
    signatureBase64: row.signature_base64,
    createdAt: iso(row.created_at),
  }
}

function sameImmutableObservation(
  row: TradeseaControlObservation,
  envelope: TradeseaControlEvidenceEnvelopeV1,
  envelopeSha256: string,
  signatureBase64: string,
): boolean {
  const {
    id: _id,
    receivedAt: _receivedAt,
    createdAt: _createdAt,
    envelopeSha256: rowEnvelopeSha256,
    signatureBase64: rowSignature,
    ...rowEnvelope
  } = row
  return JSON.stringify(rowEnvelope) === JSON.stringify(envelope)
    && rowEnvelopeSha256 === envelopeSha256
    && rowSignature === signatureBase64
}

function envelopeFromObservation(
  observation: TradeseaControlObservation,
): TradeseaControlEvidenceEnvelopeV1 {
  const {
    id: _id,
    receivedAt: _receivedAt,
    envelopeSha256: _envelopeSha256,
    signatureBase64: _signatureBase64,
    createdAt: _createdAt,
    ...envelope
  } = observation
  return envelope
}

export async function getVerifiedTradeseaControlObservationById(
  observationId: string | number,
  configInput?: TradeseaControlEvidenceVerificationConfig,
): Promise<TradeseaControlObservation | null> {
  const normalizedId = Number(observationId)
  if (!Number.isSafeInteger(normalizedId) || normalizedId < 1) {
    throw new Error('controlObservationId must be a positive safe integer')
  }
  const { rows } = await sql.query<ControlObservationRow>(
    `SELECT *
       FROM tradesea_account_control_observations
      WHERE id = $1`,
    [normalizedId],
  )
  if (!rows[0]) return null
  const observation = fromRow(rows[0])
  const persistedVerificationConfig = {
    ...(configInput ?? configFromEnvironment()),

    now: new Date(observation.receivedAt),
  }
  const verified = verifyTradeseaControlEvidenceEnvelope(
    envelopeFromObservation(observation),
    observation.signatureBase64,
    persistedVerificationConfig,
  )
  if (verified.envelopeSha256 !== observation.envelopeSha256) {
    throw new Error('TradeSea control evidence envelope hash mismatch')
  }
  return observation
}

export async function getVerifiedTradeseaControlObservationForProbe(input: {
  operationId: string
  probeNonce: string
  purpose: TradeseaControlEvidencePurpose
}): Promise<TradeseaControlObservation | null> {
  const operationId = requiredText(
    input.operationId,
    'operationId',
    80,
  )
  const probeNonce = requiredText(input.probeNonce, 'probeNonce', 128)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(probeNonce)) {
    throw new Error('probeNonce must be 32-128 base64url characters')
  }
  if (
    input.purpose !== TRADESEA_CONTROL_EVIDENCE_PURPOSE
    && input.purpose !== TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE
  ) {
    throw new Error('unsupported control evidence purpose')
  }
  const { rows } = await sql.query<{ id: string | number }>(
    `SELECT id
       FROM tradesea_account_control_observations
      WHERE bound_operation_id = $1
        AND probe_nonce = $2
        AND purpose = $3
      LIMIT 1`,
    [operationId, probeNonce, input.purpose],
  )
  return rows[0]
    ? getVerifiedTradeseaControlObservationById(rows[0].id)
    : null
}

export async function ingestTradeseaControlEvidence(
  input: unknown,
  signatureBase64Input: unknown,
  configInput?: TradeseaControlEvidenceVerificationConfig,
): Promise<TradeseaControlObservation> {
  const verified = verifyTradeseaControlEvidenceEnvelope(
    input,
    signatureBase64Input,
    configInput,
  )
  const envelope = verified.envelope
  const { rows: insertedRows } = await sql.query<ControlObservationRow>(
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
       ib_liquidating_only,
       trader_liquidating_only,
       effective_liquidating_only,
       account_status,
       envelope_sha256,
       signature_base64
     )
     VALUES (
       1,
       'rithmic_protocol_current_state_v1',
       $1,
       $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23
     )
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      envelope.purpose,
      envelope.producerKeyId,
      envelope.environmentId,
      envelope.sourceEndpointId,
      envelope.ibId,
      envelope.externalAccountId,
      envelope.boundOperationId,
      envelope.probeNonce,
      envelope.targetAttestationSha256,
      envelope.sourceSessionId,
      envelope.sourceEventId,
      envelope.sourceCursor,
      envelope.sourceObservedAt,
      envelope.producerInstanceId,
      envelope.producerBuildSha,
      envelope.sourcePayloadSha256,
      envelope.fcmLiquidatingOnly,
      envelope.ibLiquidatingOnly,
      envelope.traderLiquidatingOnly,
      envelope.effectiveLiquidatingOnly,
      envelope.accountStatus,
      verified.envelopeSha256,
      verified.signatureBase64,
    ],
  )
  if (insertedRows[0]) return fromRow(insertedRows[0])

  const { rows: existingRows } = await sql.query<ControlObservationRow>(
    `SELECT *
       FROM tradesea_account_control_observations
      WHERE (
        source_kind = 'rithmic_protocol_current_state_v1'
        AND source_session_id = $1
        AND source_event_id = $2
      )
      OR (
        bound_operation_id = $3
        AND probe_nonce = $4
      )
      ORDER BY id ASC`,
    [
      envelope.sourceSessionId,
      envelope.sourceEventId,
      envelope.boundOperationId,
      envelope.probeNonce,
    ],
  )
  const exact = existingRows
    .map(fromRow)
    .find((row) =>
      sameImmutableObservation(
        row,
        envelope,
        verified.envelopeSha256,
        verified.signatureBase64,
      ),
    )
  if (!exact || existingRows.length !== 1) {
    throw new Error(
      'TradeSea control evidence idempotency conflict: source event or operation probe was reused with different content',
    )
  }
  return exact
}
