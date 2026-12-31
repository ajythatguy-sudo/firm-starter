import { sql } from '@vercel/postgres'
import {
  computeTradeseaControlTargetAttestation,
  getVerifiedTradeseaControlObservationById,
  tradeseaControlBindingIdentityFromEnvironment,
} from '@/lib/tradesea-control-evidence'
import { canFinalizeTradeseaCaseRelease } from '@/lib/tradesea-release-policy'

export const CASE_VENDOR_HOLD_TABLE_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS case_vendor_holds (
     id BIGSERIAL PRIMARY KEY,
     vendor TEXT NOT NULL,
     resource_kind TEXT NOT NULL
       CHECK (resource_kind IN ('account', 'user')),
     vendor_resource_id TEXT NOT NULL,
     local_account_id VARCHAR(50),
     case_user_id VARCHAR(50) NOT NULL,
     desired_state TEXT NOT NULL
       CHECK (desired_state IN ('held', 'released')),
     desired_generation BIGINT NOT NULL
       CHECK (desired_generation >= 1),
     desired_unfreeze_token TEXT,
     version BIGINT NOT NULL DEFAULT 1
       CHECK (version >= 1),
     observed_state TEXT NOT NULL DEFAULT 'unknown'
       CHECK (observed_state IN ('held', 'released', 'unknown')),
     ownership_state TEXT NOT NULL DEFAULT 'unknown'
       CHECK (ownership_state IN ('none', 'case_asserted', 'transferred', 'unknown')),
     automation_state TEXT NOT NULL DEFAULT 'ready'
       CHECK (automation_state IN ('ready', 'waiting_external', 'settled', 'needs_review')),
     last_error TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT case_vendor_holds_stable_target
       UNIQUE (vendor, resource_kind, vendor_resource_id),
     CONSTRAINT case_vendor_holds_desired_token
       CHECK (
         (desired_state = 'held' AND desired_unfreeze_token IS NULL)
         OR
         (desired_state = 'released' AND desired_unfreeze_token IS NOT NULL)
       )
   )`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_holds_user
     ON case_vendor_holds (case_user_id, desired_generation)`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_holds_account
     ON case_vendor_holds (local_account_id)
     WHERE local_account_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS case_vendor_hold_operations (
     id VARCHAR(80) PRIMARY KEY,
     hold_id BIGINT NOT NULL REFERENCES case_vendor_holds(id) ON DELETE RESTRICT,
     logical_key TEXT NOT NULL,
     attempt_number INTEGER NOT NULL
       CHECK (attempt_number >= 1),
     direction TEXT NOT NULL
       CHECK (direction IN ('apply_hold', 'release_hold')),
     operation_generation BIGINT NOT NULL
       CHECK (operation_generation >= 1),
     operation_unfreeze_token TEXT,
     expected_hold_version BIGINT NOT NULL
       CHECK (expected_hold_version >= 1),
     status TEXT NOT NULL
       CHECK (status IN (
         'reserved',
         'dispatch_claimed',
         'batch_reserved',
         'submitted',
         'transport_acknowledged',
         'not_dispatched',
         'unknown_outcome',
         'acknowledged',
         'rejected',
         'needs_review',
         'superseded'
       )),
     worker_id TEXT,
     worker_claim_token TEXT,
     worker_lease_expires_at TIMESTAMPTZ,
     retired_probe_nonces TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
     control_probe_nonce VARCHAR(128),
     control_target_attestation_sha256 CHAR(64),
     control_mutation_target_attestation_sha256 CHAR(64),
     control_environment_id VARCHAR(100),
     control_source_endpoint_id VARCHAR(200),
     control_ib_id VARCHAR(100),
     control_probe_bound_at TIMESTAMPTZ,
     rithmic_batch_id VARCHAR(80),
     rithmic_outgoing_file_id VARCHAR(50),
     filename VARCHAR(200),
     expected_sftp_path VARCHAR(300),
     pre_dispatch_control_observation_id BIGINT,
     pre_dispatch_observed_state TEXT
       CHECK (pre_dispatch_observed_state IN ('held', 'released', 'unknown')),
     pre_dispatch_observed_at TIMESTAMPTZ,
     pre_dispatch_evidence JSONB,
     transport_acknowledged_at TIMESTAMPTZ,
     transport_ack_evidence JSONB,
     post_ack_probe_nonce VARCHAR(128),
     post_ack_probe_bound_at TIMESTAMPTZ,
     post_ack_control_observation_id BIGINT,
     observed_state TEXT
       CHECK (observed_state IN ('held', 'released', 'unknown')),
     ownership_state TEXT
       CHECK (ownership_state IN ('none', 'case_asserted', 'transferred', 'unknown')),
     evidence JSONB,
     last_error TEXT,
     claimed_at TIMESTAMPTZ,
     batch_reserved_at TIMESTAMPTZ,
     submitted_at TIMESTAMPTZ,
     terminal_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT case_vendor_hold_operations_attempt
       UNIQUE (logical_key, attempt_number),
     CONSTRAINT case_vendor_hold_operations_token
       CHECK (
         (direction = 'apply_hold' AND operation_unfreeze_token IS NULL)
         OR
         (direction = 'release_hold' AND operation_unfreeze_token IS NOT NULL)
       ),
     CONSTRAINT case_vendor_hold_operations_worker
       CHECK (
         (worker_id IS NULL AND worker_claim_token IS NULL AND worker_lease_expires_at IS NULL)
         OR
         (worker_id IS NOT NULL AND worker_claim_token IS NOT NULL AND worker_lease_expires_at IS NOT NULL)
       ),
     CONSTRAINT case_vendor_hold_operations_control_probe
       CHECK (
         (
           control_probe_nonce IS NULL
           AND control_target_attestation_sha256 IS NULL
           AND control_mutation_target_attestation_sha256 IS NULL
           AND control_environment_id IS NULL
           AND control_source_endpoint_id IS NULL
           AND control_ib_id IS NULL
           AND control_probe_bound_at IS NULL
         )
         OR
         (
           control_probe_nonce IS NOT NULL
           AND control_target_attestation_sha256 IS NOT NULL
           AND control_mutation_target_attestation_sha256 IS NOT NULL
           AND control_environment_id IS NOT NULL
           AND control_source_endpoint_id IS NOT NULL
           AND control_ib_id IS NOT NULL
           AND control_probe_bound_at IS NOT NULL
         )
       ),
     CONSTRAINT case_vendor_hold_operations_post_ack_probe
       CHECK (
         (
           post_ack_probe_nonce IS NULL
           AND post_ack_probe_bound_at IS NULL
         )
         OR
         (
           post_ack_probe_nonce IS NOT NULL
           AND post_ack_probe_bound_at IS NOT NULL
           AND post_ack_probe_nonce IS DISTINCT FROM control_probe_nonce
         )
       ),
     CONSTRAINT case_vendor_hold_operations_dispatch_proof
       CHECK (
         status NOT IN (
           'batch_reserved',
           'submitted',
           'transport_acknowledged',
           'not_dispatched',
           'unknown_outcome',
           'acknowledged',
           'rejected'
         )
         OR (
           rithmic_batch_id IS NOT NULL
           AND rithmic_outgoing_file_id IS NOT NULL
           AND filename IS NOT NULL
           AND expected_sftp_path IS NOT NULL
           AND batch_reserved_at IS NOT NULL
           AND control_probe_nonce IS NOT NULL
           AND control_target_attestation_sha256 IS NOT NULL
           AND control_mutation_target_attestation_sha256 IS NOT NULL
           AND control_environment_id IS NOT NULL
           AND control_source_endpoint_id IS NOT NULL
           AND control_ib_id IS NOT NULL
           AND control_probe_bound_at IS NOT NULL
           AND pre_dispatch_control_observation_id IS NOT NULL
           AND pre_dispatch_observed_state IN ('held', 'released')
           AND pre_dispatch_observed_at IS NOT NULL
           AND pre_dispatch_evidence IS NOT NULL
         )
       ),
     CONSTRAINT case_vendor_hold_operations_acknowledged_proof
       CHECK (
         status <> 'acknowledged'
         OR (
           transport_acknowledged_at IS NOT NULL
           AND post_ack_probe_nonce IS NOT NULL
           AND post_ack_probe_bound_at IS NOT NULL
           AND post_ack_control_observation_id IS NOT NULL
           AND observed_state IN ('held', 'released')
           AND ownership_state IS NOT NULL
         )
       )
   )`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname = 'case_vendor_hold_operations_status_check'
          AND conrelid = 'case_vendor_hold_operations'::regclass
          AND pg_get_constraintdef(oid)
                LIKE '%transport_acknowledged%'
     ) THEN
       ALTER TABLE case_vendor_hold_operations
         DROP CONSTRAINT IF EXISTS
           case_vendor_hold_operations_status_check;
       ALTER TABLE case_vendor_hold_operations
         ADD CONSTRAINT case_vendor_hold_operations_status_check
         CHECK (status IN (
           'reserved',
           'dispatch_claimed',
           'batch_reserved',
           'submitted',
           'transport_acknowledged',
           'not_dispatched',
           'unknown_outcome',
           'acknowledged',
           'rejected',
           'needs_review',
           'superseded'
         ));
     END IF;
   END
   $$`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_probe_nonce VARCHAR(128)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS retired_probe_nonces
       TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_target_attestation_sha256 CHAR(64)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS
       control_mutation_target_attestation_sha256 CHAR(64)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_environment_id VARCHAR(100)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_source_endpoint_id VARCHAR(200)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_ib_id VARCHAR(100)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS control_probe_bound_at TIMESTAMPTZ`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS rithmic_outgoing_file_id VARCHAR(50)`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname = 'case_vendor_hold_operations_control_probe'
          AND conrelid = 'case_vendor_hold_operations'::regclass
          AND pg_get_constraintdef(oid)
                LIKE '%control_mutation_target_attestation_sha256%'
     ) THEN
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'needs_review',
              last_error =
                'legacy control evidence was not bound to the exact SFTP mutation target',
              updated_at = clock_timestamp()
         FROM case_vendor_hold_operations AS operation
        WHERE operation.hold_id = hold.id
          AND operation.control_probe_nonce IS NOT NULL
          AND operation.control_mutation_target_attestation_sha256 IS NULL
          AND operation.status NOT IN ('reserved', 'dispatch_claimed');

       UPDATE case_vendor_hold_operations
          SET status = CASE
                WHEN status IN ('reserved', 'dispatch_claimed')
                  THEN status
                ELSE 'needs_review'
              END,
              worker_id = CASE
                WHEN status IN ('reserved', 'dispatch_claimed')
                  THEN worker_id
                ELSE NULL
              END,
              worker_claim_token = CASE
                WHEN status IN ('reserved', 'dispatch_claimed')
                  THEN worker_claim_token
                ELSE NULL
              END,
              worker_lease_expires_at = CASE
                WHEN status IN ('reserved', 'dispatch_claimed')
                  THEN worker_lease_expires_at
                ELSE NULL
              END,
              control_probe_nonce = NULL,
              control_target_attestation_sha256 = NULL,
              control_environment_id = NULL,
              control_source_endpoint_id = NULL,
              control_ib_id = NULL,
              control_probe_bound_at = NULL,
              last_error =
                'legacy control evidence was not bound to the exact SFTP mutation target',
              terminal_at = CASE
                WHEN status IN ('reserved', 'dispatch_claimed')
                  THEN terminal_at
                ELSE COALESCE(terminal_at, clock_timestamp())
              END,
              updated_at = clock_timestamp()
        WHERE control_probe_nonce IS NOT NULL
          AND control_mutation_target_attestation_sha256 IS NULL;

       ALTER TABLE case_vendor_hold_operations
         DROP CONSTRAINT IF EXISTS
           case_vendor_hold_operations_control_probe;
       ALTER TABLE case_vendor_hold_operations
         ADD CONSTRAINT case_vendor_hold_operations_control_probe
         CHECK (
           (
             control_probe_nonce IS NULL
             AND control_target_attestation_sha256 IS NULL
             AND control_mutation_target_attestation_sha256 IS NULL
             AND control_environment_id IS NULL
             AND control_source_endpoint_id IS NULL
             AND control_ib_id IS NULL
             AND control_probe_bound_at IS NULL
           )
           OR
           (
             control_probe_nonce IS NOT NULL
             AND control_target_attestation_sha256 IS NOT NULL
             AND control_mutation_target_attestation_sha256 IS NOT NULL
             AND control_environment_id IS NOT NULL
             AND control_source_endpoint_id IS NOT NULL
             AND control_ib_id IS NOT NULL
             AND control_probe_bound_at IS NOT NULL
           )
         );
     END IF;
   END
   $$`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS pre_dispatch_control_observation_id BIGINT`,
  `DO $$
   BEGIN
     IF EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'case_vendor_hold_operations_control_observation_fk'
          AND conrelid = 'case_vendor_hold_operations'::regclass
     ) THEN
       ALTER TABLE case_vendor_hold_operations
         DROP CONSTRAINT
           case_vendor_hold_operations_control_observation_fk;
     END IF;
   END
   $$`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'tradesea_control_observation_bound_operation_fk'
          AND conrelid =
              'tradesea_account_control_observations'::regclass
     ) THEN
       ALTER TABLE tradesea_account_control_observations
         ADD CONSTRAINT tradesea_control_observation_bound_operation_fk
         FOREIGN KEY (bound_operation_id)
         REFERENCES case_vendor_hold_operations(id)
         ON DELETE RESTRICT;
     END IF;
   END
   $$`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS pre_dispatch_observed_state TEXT`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS pre_dispatch_observed_at TIMESTAMPTZ`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS pre_dispatch_evidence JSONB`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS transport_acknowledged_at TIMESTAMPTZ`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS transport_ack_evidence JSONB`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS post_ack_probe_nonce VARCHAR(128)`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS post_ack_probe_bound_at TIMESTAMPTZ`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS post_ack_control_observation_id BIGINT`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'case_vendor_hold_operations_post_ack_probe'
          AND conrelid = 'case_vendor_hold_operations'::regclass
     ) THEN
       ALTER TABLE case_vendor_hold_operations
         ADD CONSTRAINT case_vendor_hold_operations_post_ack_probe
         CHECK (
           (
             post_ack_probe_nonce IS NULL
             AND post_ack_probe_bound_at IS NULL
           )
           OR
           (
             post_ack_probe_nonce IS NOT NULL
             AND post_ack_probe_bound_at IS NOT NULL
             AND post_ack_probe_nonce IS DISTINCT FROM control_probe_nonce
           )
         );
     END IF;
   END
   $$`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS observed_state TEXT`,
  `ALTER TABLE case_vendor_hold_operations
     ADD COLUMN IF NOT EXISTS ownership_state TEXT`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'case_vendor_hold_operations_dispatch_proof'
          AND conrelid = 'case_vendor_hold_operations'::regclass
          AND pg_get_constraintdef(oid)
                LIKE '%rithmic_outgoing_file_id%'
     ) THEN
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'needs_review',
              last_error =
                'legacy dispatched case operation has no complete signed pre-dispatch proof',
              updated_at = clock_timestamp()
         FROM case_vendor_hold_operations AS operation
        WHERE operation.hold_id = hold.id
          AND operation.status IN (
            'batch_reserved',
            'submitted',
            'transport_acknowledged',
            'not_dispatched',
            'unknown_outcome',
            'acknowledged',
            'rejected'
          )
          AND NOT (
            operation.rithmic_batch_id IS NOT NULL
            AND operation.rithmic_outgoing_file_id IS NOT NULL
            AND operation.filename IS NOT NULL
            AND operation.expected_sftp_path IS NOT NULL
            AND operation.batch_reserved_at IS NOT NULL
            AND operation.control_probe_nonce IS NOT NULL
            AND operation.control_target_attestation_sha256 IS NOT NULL
            AND operation.control_mutation_target_attestation_sha256
                  IS NOT NULL
            AND operation.control_environment_id IS NOT NULL
            AND operation.control_source_endpoint_id IS NOT NULL
            AND operation.control_ib_id IS NOT NULL
            AND operation.control_probe_bound_at IS NOT NULL
            AND operation.pre_dispatch_control_observation_id IS NOT NULL
            AND operation.pre_dispatch_observed_state IN ('held', 'released')
            AND operation.pre_dispatch_observed_at IS NOT NULL
            AND operation.pre_dispatch_evidence IS NOT NULL
          );

       UPDATE case_vendor_hold_operations AS operation
          SET status = 'needs_review',
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              last_error =
                'legacy dispatched case operation has no complete signed pre-dispatch proof',
              terminal_at = COALESCE(
                operation.terminal_at,
                clock_timestamp()
              ),
              updated_at = clock_timestamp()
        WHERE operation.status IN (
            'batch_reserved',
            'submitted',
            'transport_acknowledged',
            'not_dispatched',
            'unknown_outcome',
            'acknowledged',
            'rejected'
          )
          AND NOT (
            operation.rithmic_batch_id IS NOT NULL
            AND operation.rithmic_outgoing_file_id IS NOT NULL
            AND operation.filename IS NOT NULL
            AND operation.expected_sftp_path IS NOT NULL
            AND operation.batch_reserved_at IS NOT NULL
            AND operation.control_probe_nonce IS NOT NULL
            AND operation.control_target_attestation_sha256 IS NOT NULL
            AND operation.control_mutation_target_attestation_sha256
                  IS NOT NULL
            AND operation.control_environment_id IS NOT NULL
            AND operation.control_source_endpoint_id IS NOT NULL
            AND operation.control_ib_id IS NOT NULL
            AND operation.control_probe_bound_at IS NOT NULL
            AND operation.pre_dispatch_control_observation_id IS NOT NULL
            AND operation.pre_dispatch_observed_state IN ('held', 'released')
            AND operation.pre_dispatch_observed_at IS NOT NULL
            AND operation.pre_dispatch_evidence IS NOT NULL
          );

       ALTER TABLE case_vendor_hold_operations
         DROP CONSTRAINT IF EXISTS
           case_vendor_hold_operations_dispatch_proof;
       ALTER TABLE case_vendor_hold_operations
         ADD CONSTRAINT case_vendor_hold_operations_dispatch_proof
         CHECK (
           status NOT IN (
             'batch_reserved',
             'submitted',
             'transport_acknowledged',
             'not_dispatched',
             'unknown_outcome',
             'acknowledged',
             'rejected'
           )
           OR (
             rithmic_batch_id IS NOT NULL
             AND rithmic_outgoing_file_id IS NOT NULL
             AND filename IS NOT NULL
             AND expected_sftp_path IS NOT NULL
             AND batch_reserved_at IS NOT NULL
             AND control_probe_nonce IS NOT NULL
             AND control_target_attestation_sha256 IS NOT NULL
             AND control_mutation_target_attestation_sha256 IS NOT NULL
             AND control_environment_id IS NOT NULL
             AND control_source_endpoint_id IS NOT NULL
             AND control_ib_id IS NOT NULL
             AND control_probe_bound_at IS NOT NULL
             AND pre_dispatch_control_observation_id IS NOT NULL
             AND pre_dispatch_observed_state IN ('held', 'released')
             AND pre_dispatch_observed_at IS NOT NULL
             AND pre_dispatch_evidence IS NOT NULL
           )
         );
     END IF;
   END
   $$`,
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
         FROM pg_constraint
        WHERE conname =
              'case_vendor_hold_operations_acknowledged_proof'
          AND conrelid = 'case_vendor_hold_operations'::regclass
     ) THEN
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'needs_review',
              last_error =
                'legacy acknowledgement has no signed post-ack control proof',
              updated_at = clock_timestamp()
         FROM case_vendor_hold_operations AS operation
        WHERE operation.hold_id = hold.id
          AND operation.status = 'acknowledged'
          AND (
            operation.transport_acknowledged_at IS NULL
            OR operation.post_ack_probe_nonce IS NULL
            OR operation.post_ack_probe_bound_at IS NULL
            OR operation.post_ack_control_observation_id IS NULL
            OR operation.observed_state NOT IN ('held', 'released')
            OR operation.ownership_state IS NULL
          );

       UPDATE case_vendor_hold_operations
          SET status = 'needs_review',
              last_error =
                'legacy acknowledgement has no signed post-ack control proof',
              terminal_at = COALESCE(terminal_at, clock_timestamp()),
              updated_at = clock_timestamp()
        WHERE status = 'acknowledged'
          AND (
            transport_acknowledged_at IS NULL
            OR post_ack_probe_nonce IS NULL
            OR post_ack_probe_bound_at IS NULL
            OR post_ack_control_observation_id IS NULL
            OR observed_state NOT IN ('held', 'released')
            OR ownership_state IS NULL
          );

       ALTER TABLE case_vendor_hold_operations
         ADD CONSTRAINT
           case_vendor_hold_operations_acknowledged_proof
         CHECK (
           status <> 'acknowledged'
           OR (
             transport_acknowledged_at IS NOT NULL
             AND post_ack_probe_nonce IS NOT NULL
             AND post_ack_probe_bound_at IS NOT NULL
             AND post_ack_control_observation_id IS NOT NULL
             AND observed_state IN ('held', 'released')
             AND ownership_state IS NOT NULL
           )
         );
     END IF;
   END
   $$`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_case_vendor_hold_operations_batch
     ON case_vendor_hold_operations (rithmic_batch_id)
     WHERE rithmic_batch_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_case_vendor_hold_operations_control_probe
     ON case_vendor_hold_operations (control_probe_nonce)
     WHERE control_probe_nonce IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_case_vendor_hold_operations_post_ack_probe
     ON case_vendor_hold_operations (post_ack_probe_nonce)
     WHERE post_ack_probe_nonce IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_hold_operations_claim
     ON case_vendor_hold_operations (status, worker_lease_expires_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_hold_operations_hold
     ON case_vendor_hold_operations (hold_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_hold_operations_control_observation
     ON case_vendor_hold_operations (pre_dispatch_control_observation_id)
     WHERE pre_dispatch_control_observation_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_case_vendor_hold_operations_post_ack_observation
     ON case_vendor_hold_operations (post_ack_control_observation_id)
     WHERE post_ack_control_observation_id IS NOT NULL`,
] as const

export type CaseVendorDesiredState = 'held' | 'released'
export type CaseVendorDirection = 'apply_hold' | 'release_hold'
export type CaseVendorObservedState = 'held' | 'released' | 'unknown'
export type CaseVendorOwnershipState =
  | 'none'
  | 'case_asserted'
  | 'transferred'
  | 'unknown'
export type CaseVendorAutomationState =
  | 'ready'
  | 'waiting_external'
  | 'settled'
  | 'needs_review'
export type CaseVendorOperationStatus =
  | 'reserved'
  | 'dispatch_claimed'
  | 'batch_reserved'
  | 'submitted'
  | 'transport_acknowledged'
  | 'not_dispatched'
  | 'unknown_outcome'
  | 'acknowledged'
  | 'rejected'
  | 'needs_review'
  | 'superseded'

export interface CaseVendorHold {
  id: string
  vendor: string
  resourceKind: 'account' | 'user'
  vendorResourceId: string
  localAccountId: string | null
  caseUserId: string
  desiredState: CaseVendorDesiredState
  desiredGeneration: number
  desiredUnfreezeToken: string | null
  version: number
  observedState: CaseVendorObservedState
  ownershipState: CaseVendorOwnershipState
  automationState: CaseVendorAutomationState
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface CaseVendorHoldOperation {
  id: string
  holdId: string
  logicalKey: string
  attemptNumber: number
  direction: CaseVendorDirection
  operationGeneration: number
  operationUnfreezeToken: string | null
  expectedHoldVersion: number
  status: CaseVendorOperationStatus
  workerId: string | null
  workerClaimToken: string | null
  workerLeaseExpiresAt: string | null
  controlProbeNonce: string | null
  controlTargetAttestationSha256: string | null
  controlMutationTargetAttestationSha256: string | null
  controlEnvironmentId: string | null
  controlSourceEndpointId: string | null
  controlIbId: string | null
  controlProbeBoundAt: string | null
  rithmicBatchId: string | null
  rithmicOutgoingFileId: string | null
  filename: string | null
  expectedSftpPath: string | null
  preDispatchControlObservationId: string | null
  preDispatchObservedState: CaseVendorObservedState | null
  preDispatchObservedAt: string | null
  preDispatchEvidence: Record<string, unknown> | null
  transportAcknowledgedAt: string | null
  transportAckEvidence: Record<string, unknown> | null
  postAckProbeNonce: string | null
  postAckProbeBoundAt: string | null
  postAckControlObservationId: string | null
  observedState: CaseVendorObservedState | null
  ownershipState: CaseVendorOwnershipState | null
  evidence: Record<string, unknown> | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

interface HoldRow {
  id: string | number
  vendor: string
  resource_kind: 'account' | 'user'
  vendor_resource_id: string
  local_account_id: string | null
  case_user_id: string
  desired_state: CaseVendorDesiredState
  desired_generation: string | number
  desired_unfreeze_token: string | null
  version: string | number
  observed_state: CaseVendorObservedState
  ownership_state: CaseVendorOwnershipState
  automation_state: CaseVendorAutomationState
  last_error: string | null
  created_at: string | Date
  updated_at: string | Date
}

interface OperationRow {
  id: string
  hold_id: string | number
  logical_key: string
  attempt_number: string | number
  direction: CaseVendorDirection
  operation_generation: string | number
  operation_unfreeze_token: string | null
  expected_hold_version: string | number
  status: CaseVendorOperationStatus
  worker_id: string | null
  worker_claim_token: string | null
  worker_lease_expires_at: string | Date | null
  control_probe_nonce: string | null
  control_target_attestation_sha256: string | null
  control_mutation_target_attestation_sha256: string | null
  control_environment_id: string | null
  control_source_endpoint_id: string | null
  control_ib_id: string | null
  control_probe_bound_at: string | Date | null
  rithmic_batch_id: string | null
  rithmic_outgoing_file_id: string | null
  filename: string | null
  expected_sftp_path: string | null
  pre_dispatch_control_observation_id: string | number | null
  pre_dispatch_observed_state: CaseVendorObservedState | null
  pre_dispatch_observed_at: string | Date | null
  pre_dispatch_evidence: Record<string, unknown> | string | null
  transport_acknowledged_at: string | Date | null
  transport_ack_evidence: Record<string, unknown> | string | null
  post_ack_probe_nonce: string | null
  post_ack_probe_bound_at: string | Date | null
  post_ack_control_observation_id: string | number | null
  observed_state: CaseVendorObservedState | null
  ownership_state: CaseVendorOwnershipState | null
  evidence: Record<string, unknown> | string | null
  last_error: string | null
  created_at: string | Date
  updated_at: string | Date
}

function storedAccountAttributionSql(alias: string): {
  invalid: string
  validTradesea: string
  validTradeseaTarget: string
  requiresReview: string
} {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) {
    throw new Error('unsafe SQL alias')
  }
  const providerAbsent = `${alias}.provider IS NULL`
  const provider =
    `LOWER(BTRIM(COALESCE(${alias}.provider, '')))`
  const rawSentinel =
    `BTRIM(COALESCE(${alias}.volumetrica_account_id, ''))`
  const hasSeparator = `POSITION(':' IN ${rawSentinel}) > 0`
  const sentinelProvider =
    `LOWER(BTRIM(SPLIT_PART(${rawSentinel}, ':', 1)))`
  const sentinelId =
    `CASE WHEN ${hasSeparator} ` +
    `THEN BTRIM(SUBSTRING(${rawSentinel} FROM ` +
    `POSITION(':' IN ${rawSentinel}) + 1)) ELSE '' END`
  const recognizedSentinel =
    `(${hasSeparator} AND ${sentinelProvider} IN ('wealthcharts', 'tradesea'))`
  const externalId = `BTRIM(COALESCE(${alias}.external_account_id, ''))`
  const hasExternalId = `${externalId} <> ''`
  const invalid = `(
    (${recognizedSentinel} AND ${sentinelId} = '')
    OR (
      ${recognizedSentinel}
      AND ${hasExternalId}
      AND LOWER(${sentinelId}) <> LOWER(${externalId})
    )
    OR (
      ${providerAbsent}
      AND NOT ${recognizedSentinel}
      AND ${hasExternalId}
    )
    OR (
      NOT ${providerAbsent}
      AND ${provider} NOT IN ('volumetrica', 'wealthcharts', 'tradesea')
    )
    OR (
      ${recognizedSentinel}
      AND NOT ${providerAbsent}
      AND ${sentinelProvider} <> ${provider}
    )
    OR (
      NOT ${providerAbsent}
      AND ${provider} = 'volumetrica'
      AND ${hasExternalId}
    )
  )`
  const validTradesea = `(
    NOT ${invalid}
    AND (
      (
        ${providerAbsent}
        AND ${recognizedSentinel}
        AND ${sentinelProvider} = 'tradesea'
      )
      OR (
        NOT ${providerAbsent}
        AND ${provider} = 'tradesea'
      )
    )
  )`
  return {
    invalid,
    validTradesea,
    validTradeseaTarget: `(${validTradesea} AND ${hasExternalId})`,
    requiresReview: `(${invalid} OR (${validTradesea} AND NOT ${hasExternalId}))`,
  }
}

function unresolvedTradeseaResetMoneySql(ownerAlias: string): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(ownerAlias)) {
    throw new Error('unsafe SQL alias')
  }
  return `EXISTS (
    SELECT 1
      FROM tradesea_reset_purchase_intents AS reset_money
     WHERE reset_money.user_id = ${ownerAlias}.id
       AND (
         reset_money.state IN (
           'charging',
           'capture_unknown',
           'captured',
           'fraud_held',
           'dispatching',
           'vendor_retryable',
           'vendor_submitted',
           'vendor_unknown',
           'vendor_rejected',
           'vendor_needs_review',
           'vendor_acknowledged',
           'vendor_acknowledged_held',
           'refund_pending',
           'refunding',
           'refund_unknown',
           'refund_review'
         )
         OR reset_money.dispute_state IN ('open', 'lost', 'review')
         OR EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS prior_void
             JOIN tradesea_reset_processor_candidates AS late_candidate
               ON late_candidate.merchant_reference_id = prior_void.id
              AND late_candidate.processor_environment =
                    prior_void.processor_environment
              AND late_candidate.parent_transaction_id =
                    prior_void.parent_authnet_trans_id
              AND late_candidate.amount_cents = prior_void.amount_cents
              AND late_candidate.currency = prior_void.currency
              AND late_candidate.transaction_type = 'voidTransaction'
              AND late_candidate.transaction_status = 'voided'
              AND late_candidate.received_at >= prior_void.reconciled_at
            WHERE prior_void.intent_id = reset_money.id
              AND prior_void.kind = 'void'
              AND prior_void.state = 'confirmed_no_effect'
              AND prior_void.negative_response_observation_id IS NOT NULL
              AND prior_void.no_effect_observation_id IS NOT NULL
              AND prior_void.reconciled_at IS NOT NULL
         )
       )
  )`
}

function requiredText(value: unknown, name: string, max = 1000): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized) throw new Error(`${name} is required`)
  if (normalized.length > max) throw new Error(`${name} is too long`)
  return normalized
}

function safePositiveInt(value: unknown, name: string, allowZero = false): number {
  const number = Number(value)
  const minimum = allowZero ? 0 : 1
  if (!Number.isSafeInteger(number) || number < minimum) {
    throw new Error(`${name} must be a safe integer >= ${minimum}`)
  }
  return number
}

function iso(value: string | Date | null): string | null {
  if (value == null) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function holdFromRow(row: HoldRow): CaseVendorHold {
  return {
    id: String(row.id),
    vendor: row.vendor,
    resourceKind: row.resource_kind,
    vendorResourceId: row.vendor_resource_id,
    localAccountId: row.local_account_id,
    caseUserId: row.case_user_id,
    desiredState: row.desired_state,
    desiredGeneration: safePositiveInt(row.desired_generation, 'desiredGeneration'),
    desiredUnfreezeToken: row.desired_unfreeze_token,
    version: safePositiveInt(row.version, 'version'),
    observedState: row.observed_state,
    ownershipState: row.ownership_state,
    automationState: row.automation_state,
    lastError: row.last_error,
    createdAt: iso(row.created_at) ?? '',
    updatedAt: iso(row.updated_at) ?? '',
  }
}

function operationFromRow(row: OperationRow): CaseVendorHoldOperation {
  const parseJsonObject = (
    value: Record<string, unknown> | string | null,
  ): Record<string, unknown> | null => {
    if (value && typeof value === 'object') return value
    if (typeof value !== 'string') return null
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
    return null
  }
  return {
    id: row.id,
    holdId: String(row.hold_id),
    logicalKey: row.logical_key,
    attemptNumber: safePositiveInt(row.attempt_number, 'attemptNumber'),
    direction: row.direction,
    operationGeneration: safePositiveInt(
      row.operation_generation,
      'operationGeneration',
    ),
    operationUnfreezeToken: row.operation_unfreeze_token,
    expectedHoldVersion: safePositiveInt(
      row.expected_hold_version,
      'expectedHoldVersion',
    ),
    status: row.status,
    workerId: row.worker_id,
    workerClaimToken: row.worker_claim_token,
    workerLeaseExpiresAt: iso(row.worker_lease_expires_at),
    controlProbeNonce: row.control_probe_nonce,
    controlTargetAttestationSha256:
      row.control_target_attestation_sha256,
    controlMutationTargetAttestationSha256:
      row.control_mutation_target_attestation_sha256,
    controlEnvironmentId: row.control_environment_id,
    controlSourceEndpointId: row.control_source_endpoint_id,
    controlIbId: row.control_ib_id,
    controlProbeBoundAt: iso(row.control_probe_bound_at),
    rithmicBatchId: row.rithmic_batch_id,
    rithmicOutgoingFileId: row.rithmic_outgoing_file_id,
    filename: row.filename,
    expectedSftpPath: row.expected_sftp_path,
    preDispatchControlObservationId:
      row.pre_dispatch_control_observation_id == null
        ? null
        : String(row.pre_dispatch_control_observation_id),
    preDispatchObservedState: row.pre_dispatch_observed_state,
    preDispatchObservedAt: iso(row.pre_dispatch_observed_at),
    preDispatchEvidence: parseJsonObject(row.pre_dispatch_evidence),
    transportAcknowledgedAt: iso(row.transport_acknowledged_at),
    transportAckEvidence: parseJsonObject(row.transport_ack_evidence),
    postAckProbeNonce: row.post_ack_probe_nonce,
    postAckProbeBoundAt: iso(row.post_ack_probe_bound_at),
    postAckControlObservationId:
      row.post_ack_control_observation_id == null
        ? null
        : String(row.post_ack_control_observation_id),
    observedState: row.observed_state,
    ownershipState: row.ownership_state,
    evidence: parseJsonObject(row.evidence),
    lastError: row.last_error,
    createdAt: iso(row.created_at) ?? '',
    updatedAt: iso(row.updated_at) ?? '',
  }
}

function validateDesiredToken(
  state: CaseVendorDesiredState,
  raw: unknown,
): string | null {
  if (state === 'held') {
    if (raw != null && String(raw).trim()) {
      throw new Error('unfreezeToken must be null for held state')
    }
    return null
  }
  return requiredText(raw, 'unfreezeToken', 200)
}

export interface ReserveCaseVendorAuthorityInput {
  userId: string
  desiredState: CaseVendorDesiredState
  expectedGeneration: number
  unfreezeToken?: string | null
  reason?: string | null
  markVendorPending?: boolean
}

export interface ReserveCaseVendorAuthorityResult {
  disposition:
    | 'transitioned'
    | 'idempotent'
    | 'conflict'
    | 'missing'
    | 'already_released'
  generation: number | null
  unfreezeToken: string | null
  holdCount: number
  operationCount: number
  reviewCount: number
}

export interface CaseVendorAuthoritySnapshot {
  userId: string
  caseFrozenAt: string | null
  caseFreezeReason: string | null
  generation: number
  unfreezeToken: string | null
  vendorPending: boolean
  vendorPendingGeneration: number | null
}

export interface CaseVendorReleaseFinalizationCandidate {
  userId: string
  generation: number
  unfreezeToken: string
}

export async function listCaseVendorReleaseFinalizationCandidates(
  rawLimit = 100,
): Promise<CaseVendorReleaseFinalizationCandidate[]> {
  const limit = Math.min(safePositiveInt(rawLimit, 'limit'), 200)
  const { rows } = await sql.query<{
    id: string
    case_vendor_generation: string | number
    case_unfreeze_token: string
  }>(
    `WITH candidates AS MATERIALIZED (
       SELECT id
         FROM users
        WHERE case_frozen_at IS NOT NULL
          AND case_unfreeze_token IS NOT NULL
          AND COALESCE(case_vendor_generation, 0) > 0
        ORDER BY case_release_finalize_scanned_at ASC NULLS FIRST,
                 updated_at ASC,
                 id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     ),
     advanced AS (
       UPDATE users AS owner
          SET case_release_finalize_scanned_at = NOW()
         FROM candidates
        WHERE owner.id = candidates.id
       RETURNING owner.id,
                 owner.case_vendor_generation,
                 owner.case_unfreeze_token
     )
     SELECT id,
            case_vendor_generation,
            case_unfreeze_token
       FROM advanced
      ORDER BY id ASC`,
    [limit],
  )
  return rows.map((row) => ({
    userId: row.id,
    generation: safePositiveInt(
      row.case_vendor_generation,
      'generation',
    ),
    unfreezeToken: requiredText(
      row.case_unfreeze_token,
      'unfreezeToken',
      500,
    ),
  }))
}

export async function getCaseVendorAuthoritySnapshot(
  rawUserId: string,
): Promise<CaseVendorAuthoritySnapshot | null> {
  const userId = requiredText(rawUserId, 'userId', 50)
  const { rows } = await sql.query<{
    id: string
    case_frozen_at: Date | string | null
    case_freeze_reason: string | null
    case_vendor_generation: string | number
    case_unfreeze_token: string | null
    case_freeze_vendor_pending: boolean | null
    case_freeze_vendor_pending_generation: string | number | null
  }>(
    `SELECT id,
            case_frozen_at,
            case_freeze_reason,
            COALESCE(case_vendor_generation, 0)::bigint
              AS case_vendor_generation,
            case_unfreeze_token,
            COALESCE(case_freeze_vendor_pending, FALSE)
              AS case_freeze_vendor_pending,
            case_freeze_vendor_pending_generation
       FROM users
      WHERE id = $1`,
    [userId],
  )
  const row = rows[0]
  if (!row) return null
  const frozenAt =
    row.case_frozen_at == null
      ? null
      : row.case_frozen_at instanceof Date
        ? row.case_frozen_at.toISOString()
        : String(row.case_frozen_at)
  return {
    userId: row.id,
    caseFrozenAt: frozenAt,
    caseFreezeReason: row.case_freeze_reason ?? null,
    generation: safePositiveInt(
      row.case_vendor_generation,
      'generation',
      true,
    ),
    unfreezeToken: row.case_unfreeze_token ?? null,
    vendorPending: row.case_freeze_vendor_pending === true,
    vendorPendingGeneration:
      row.case_freeze_vendor_pending_generation == null
        ? null
        : safePositiveInt(
          row.case_freeze_vendor_pending_generation,
          'vendorPendingGeneration',
          true,
        ),
  }
}

export async function reserveCaseVendorAuthority(
  input: ReserveCaseVendorAuthorityInput,
): Promise<ReserveCaseVendorAuthorityResult> {
  const userId = requiredText(input.userId, 'userId', 50)
  const expectedGeneration = safePositiveInt(
    input.expectedGeneration,
    'expectedGeneration',
    true,
  )
  if (input.desiredState !== 'held' && input.desiredState !== 'released') {
    throw new Error('desiredState must be held or released')
  }
  const token = validateDesiredToken(input.desiredState, input.unfreezeToken)
  const reason =
    input.reason == null ? null : String(input.reason).trim().slice(0, 1000) || null
  const markPending = input.markVendorPending === true
  const accountAttribution = storedAccountAttributionSql('a')
  const existingAccountAttribution =
    storedAccountAttributionSql('account')

  const grantBoundAccountAttribution =
    storedAccountAttributionSql('grant_bound_account')
  const grantWaitingAccountAttribution =
    storedAccountAttributionSql('grant_waiting_account')

  const { rows } = await sql.query<{
    disposition: ReserveCaseVendorAuthorityResult['disposition']
    generation: string | number | null
    unfreeze_token: string | null
    hold_count: string | number
    operation_count: string | number
    review_count: string | number
  }>(
    `WITH locked_user AS MATERIALIZED (
       SELECT u.id,
              u.case_frozen_at,
              COALESCE(u.case_vendor_generation, 0)::bigint AS generation,
              u.case_unfreeze_token
         FROM users AS u
        WHERE u.id = $1
        FOR UPDATE
     ),
     classified AS MATERIALIZED (
       SELECT locked_user.*,
              CASE
                WHEN locked_user.generation <> $3::bigint
                  THEN 'conflict'
                WHEN $2 = 'released'
                  AND (${unresolvedTradeseaResetMoneySql('locked_user')})
                  THEN 'conflict'
                WHEN $2 = 'held'
                  AND (
                    locked_user.case_frozen_at IS NULL
                    OR locked_user.case_unfreeze_token IS NOT NULL
                  )
                  THEN 'transitioned'
                WHEN $2 = 'held'
                  THEN 'idempotent'
                WHEN locked_user.case_frozen_at IS NULL
                  THEN 'already_released'
                WHEN locked_user.case_unfreeze_token IS NULL
                  THEN 'transitioned'
                WHEN locked_user.case_unfreeze_token = $4
                  THEN 'idempotent'
                ELSE 'conflict'
              END::text AS disposition,
              CASE
                WHEN locked_user.generation = $3::bigint
                  AND (
                    (
                      $2 = 'held'
                      AND (
                        locked_user.case_frozen_at IS NULL
                        OR locked_user.case_unfreeze_token IS NOT NULL
                      )
                    )
                    OR
                    (
                      $2 = 'released'
                      AND locked_user.case_frozen_at IS NOT NULL
                      AND locked_user.case_unfreeze_token IS NULL
                      AND NOT (
                        ${unresolvedTradeseaResetMoneySql('locked_user')}
                      )
                    )
                  )
                  THEN locked_user.generation + 1
                ELSE locked_user.generation
              END::bigint AS target_generation
         FROM locked_user
     ),
     authority AS MATERIALIZED (
       UPDATE users AS u
          SET case_frozen_at = CASE
                WHEN $2 = 'held' THEN COALESCE(u.case_frozen_at, NOW())
                ELSE u.case_frozen_at
              END,
              case_freeze_reason = CASE
                WHEN $2 = 'held' THEN COALESCE($5, u.case_freeze_reason)
                ELSE u.case_freeze_reason
              END,
              case_vendor_generation = classified.target_generation,
              case_unfreeze_token = CASE
                WHEN $2 = 'released' THEN $4
                ELSE NULL
              END,
              case_release_finalize_scanned_at = CASE
                WHEN classified.disposition = 'transitioned' THEN NULL
                ELSE u.case_release_finalize_scanned_at
              END,
              case_freeze_vendor_pending = CASE
                WHEN classified.disposition = 'transitioned'
                  THEN $6::boolean
                ELSE u.case_freeze_vendor_pending
              END,
              case_freeze_vendor_pending_generation = CASE
                WHEN classified.disposition = 'transitioned'
                  AND $6::boolean
                  THEN classified.target_generation
                WHEN classified.disposition = 'transitioned'
                  THEN NULL
                ELSE u.case_freeze_vendor_pending_generation
              END,
              updated_at = NOW()
         FROM classified
        WHERE u.id = classified.id
          AND classified.disposition IN ('transitioned', 'idempotent')
        RETURNING u.id,
                  u.case_vendor_generation::bigint AS generation,
                  u.case_unfreeze_token,
                  classified.disposition
     ),
     unresolved_grant_targets AS MATERIALIZED (
       SELECT batch.id::text AS batch_id,
              authority.id::text AS case_user_id,
              batch.account_id::text AS batch_account_id,
              BTRIM(
                batch.payload_json ->> 'externalAccountId'
              )::text AS vendor_resource_id,
              (
                batch.account_id IS NULL
                OR EXISTS (
                  SELECT 1
                    FROM accounts AS grant_bound_account
                   WHERE grant_bound_account.id = batch.account_id
                     AND grant_bound_account.user_id = authority.id
                     AND BTRIM(grant_bound_account.external_account_id)
                           = BTRIM(
                             batch.payload_json ->>
                               'externalAccountId'
                           )
                     AND ${
                       grantBoundAccountAttribution.validTradeseaTarget
                     }
                )
              ) AS batch_identity_valid
         FROM authority
         JOIN rithmic_batch_queue AS batch
           ON batch.user_id = authority.id
        WHERE batch.op_type = 'grant_account'
          AND batch.status IN (
            'pending',
            'submitted',
            'completing',
            'unknown_outcome',
            'needs_review'
          )
          AND JSONB_TYPEOF(batch.payload_json) = 'object'
          AND BTRIM(
                COALESCE(
                  batch.payload_json ->> 'externalAccountId',
                  ''
                )
              ) <> ''
     ),
     grant_backed_waiting_accounts AS MATERIALIZED (
       SELECT grant_target.batch_id,
              grant_target.case_user_id,
              grant_target.vendor_resource_id,
              grant_waiting_account.id::text AS local_account_id,
              (
                grant_target.batch_identity_valid
                AND grant_waiting_account.user_id =
                      grant_target.case_user_id
                AND (
                  grant_target.batch_account_id IS NULL
                  OR grant_target.batch_account_id =
                        grant_waiting_account.id
                )
                AND ${
                  grantWaitingAccountAttribution.validTradeseaTarget
                }
              ) AS identity_valid
         FROM unresolved_grant_targets AS grant_target
         JOIN accounts AS grant_waiting_account
           ON BTRIM(grant_waiting_account.external_account_id) =
                grant_target.vendor_resource_id
          AND LOWER(
                BTRIM(COALESCE(grant_waiting_account.status, ''))
              ) = 'waiting_slot'
     ),
     raw_targets AS MATERIALIZED (
       SELECT 'tradesea'::text AS vendor,
              'account'::text AS resource_kind,
              BTRIM(a.external_account_id)::text AS vendor_resource_id,
              a.id::text AS local_account_id,
              authority.id::text AS case_user_id,
              TRUE AS identity_valid
         FROM authority
         JOIN accounts AS a ON a.user_id = authority.id
        WHERE ${accountAttribution.validTradeseaTarget}
          AND LOWER(BTRIM(COALESCE(a.status, ''))) IN (
            'active',
            'awaiting_agreement'
          )
       UNION ALL
       SELECT 'tradesea'::text,
              'account'::text,
              waiting_account.vendor_resource_id,
              waiting_account.local_account_id,
              waiting_account.case_user_id,
              TRUE
         FROM grant_backed_waiting_accounts AS waiting_account
        WHERE waiting_account.identity_valid
       UNION ALL
       SELECT 'tradesea'::text,
              'account'::text,
              grant_target.vendor_resource_id,
              NULL::text,
              grant_target.case_user_id,
              (
                grant_target.batch_identity_valid
                AND NOT EXISTS (
                  SELECT 1
                    FROM grant_backed_waiting_accounts AS waiting_account
                   WHERE waiting_account.batch_id =
                           grant_target.batch_id
                     AND NOT waiting_account.identity_valid
                )
              )
         FROM unresolved_grant_targets AS grant_target
       UNION ALL
       SELECT h.vendor,
              h.resource_kind,
              h.vendor_resource_id,
              h.local_account_id,
              authority.id::text,
              (
                h.resource_kind = 'user'
                OR (
                  account.id = h.local_account_id
                  AND account.user_id = authority.id
                  AND BTRIM(account.external_account_id)
                        = BTRIM(h.vendor_resource_id)
                  AND h.vendor = 'tradesea'
                  AND ${existingAccountAttribution.validTradeseaTarget}
                  AND (
                    LOWER(BTRIM(COALESCE(account.status, ''))) <>
                      'waiting_slot'
                    OR EXISTS (
                      SELECT 1
                        FROM grant_backed_waiting_accounts
                          AS waiting_account
                       WHERE waiting_account.case_user_id = authority.id
                         AND waiting_account.vendor_resource_id =
                               BTRIM(h.vendor_resource_id)
                         AND waiting_account.local_account_id =
                               h.local_account_id
                         AND waiting_account.identity_valid
                    )
                  )
                )
              ) AS identity_valid
         FROM authority
         JOIN case_vendor_holds AS h ON h.case_user_id = authority.id
         LEFT JOIN accounts AS account ON account.id = h.local_account_id
        WHERE h.vendor = 'tradesea'
          AND h.resource_kind = 'account'
     ),
     account_attribution_reviews AS MATERIALIZED (
       SELECT COUNT(*)::bigint AS review_count
         FROM authority
         JOIN accounts AS a ON a.user_id = authority.id
        WHERE ${accountAttribution.requiresReview}
          AND LOWER(BTRIM(COALESCE(a.status, ''))) IN (
            'active',
            'awaiting_agreement'
          )
     ),
     current_targets AS MATERIALIZED (
       SELECT target.vendor,
              target.resource_kind,
              target.vendor_resource_id,
              CASE
                WHEN COUNT(DISTINCT target.local_account_id)
                       FILTER (WHERE target.local_account_id IS NOT NULL) <= 1
                  THEN MAX(target.local_account_id)
                ELSE MIN(target.local_account_id)
              END AS local_account_id,
              MIN(target.case_user_id) AS case_user_id,
              (
                BOOL_OR(target.identity_valid)
                AND COUNT(DISTINCT target.local_account_id)
                      FILTER (WHERE target.local_account_id IS NOT NULL) <= 1
              ) AS identity_valid
         FROM raw_targets AS target
        GROUP BY target.vendor,
                 target.resource_kind,
                 target.vendor_resource_id
     ),
     upserted_holds AS MATERIALIZED (
       INSERT INTO case_vendor_holds (
         vendor,
         resource_kind,
         vendor_resource_id,
         local_account_id,
         case_user_id,
         desired_state,
         desired_generation,
         desired_unfreeze_token,
         version,
         observed_state,
         ownership_state,
         automation_state,
         last_error
       )
       SELECT target.vendor,
              target.resource_kind,
              target.vendor_resource_id,
              target.local_account_id,
              target.case_user_id,
              $2,
              authority.generation,
              CASE WHEN $2 = 'released' THEN $4 ELSE NULL END,
              1,
              'unknown',
              'unknown',
              CASE
                WHEN NOT target.identity_valid THEN 'needs_review'
                WHEN $2 = 'released' THEN 'needs_review'
                ELSE 'ready'
              END,
              CASE
                WHEN NOT target.identity_valid
                  THEN 'stable vendor target no longer has one verified local owner'
                WHEN $2 = 'released'
                  THEN 'release requested for a target with unknown case-control ownership'
                ELSE NULL
              END
         FROM current_targets AS target
         CROSS JOIN authority
       ON CONFLICT (vendor, resource_kind, vendor_resource_id)
       DO UPDATE SET
         local_account_id = CASE
           WHEN case_vendor_holds.case_user_id = EXCLUDED.case_user_id
             AND (
               case_vendor_holds.local_account_id IS NULL
               OR EXCLUDED.local_account_id IS NULL
               OR case_vendor_holds.local_account_id = EXCLUDED.local_account_id
             )
             THEN COALESCE(
               case_vendor_holds.local_account_id,
               EXCLUDED.local_account_id
             )
           ELSE case_vendor_holds.local_account_id
         END,
         desired_state = CASE
           WHEN case_vendor_holds.case_user_id = EXCLUDED.case_user_id
             AND (
               case_vendor_holds.local_account_id IS NULL
               OR EXCLUDED.local_account_id IS NULL
               OR case_vendor_holds.local_account_id = EXCLUDED.local_account_id
             )
             THEN EXCLUDED.desired_state
           ELSE case_vendor_holds.desired_state
         END,
         desired_generation = CASE
           WHEN case_vendor_holds.case_user_id = EXCLUDED.case_user_id
             AND (
               case_vendor_holds.local_account_id IS NULL
               OR EXCLUDED.local_account_id IS NULL
               OR case_vendor_holds.local_account_id = EXCLUDED.local_account_id
             )
             THEN EXCLUDED.desired_generation
           ELSE case_vendor_holds.desired_generation
         END,
         desired_unfreeze_token = CASE
           WHEN case_vendor_holds.case_user_id = EXCLUDED.case_user_id
             AND (
               case_vendor_holds.local_account_id IS NULL
               OR EXCLUDED.local_account_id IS NULL
               OR case_vendor_holds.local_account_id = EXCLUDED.local_account_id
             )
             THEN EXCLUDED.desired_unfreeze_token
           ELSE case_vendor_holds.desired_unfreeze_token
         END,
         version = case_vendor_holds.version + CASE
           WHEN case_vendor_holds.case_user_id <> EXCLUDED.case_user_id
             OR (
               case_vendor_holds.local_account_id IS NOT NULL
               AND EXCLUDED.local_account_id IS NOT NULL
               AND case_vendor_holds.local_account_id <> EXCLUDED.local_account_id
             )
             OR ROW(
               case_vendor_holds.desired_state,
               case_vendor_holds.desired_generation,
               case_vendor_holds.desired_unfreeze_token
             ) IS DISTINCT FROM ROW(
               EXCLUDED.desired_state,
               EXCLUDED.desired_generation,
               EXCLUDED.desired_unfreeze_token
             )
             OR (
               EXCLUDED.last_error =
                 'stable vendor target no longer has one verified local owner'
               AND case_vendor_holds.automation_state <> 'needs_review'
             )
             THEN 1
           ELSE 0
         END,
         automation_state = CASE
           WHEN case_vendor_holds.case_user_id <> EXCLUDED.case_user_id
             OR (
               case_vendor_holds.local_account_id IS NOT NULL
               AND EXCLUDED.local_account_id IS NOT NULL
               AND case_vendor_holds.local_account_id <> EXCLUDED.local_account_id
             )
             THEN 'needs_review'
           WHEN EXCLUDED.last_error =
             'stable vendor target no longer has one verified local owner'
             THEN 'needs_review'
           WHEN ROW(
             case_vendor_holds.desired_state,
             case_vendor_holds.desired_generation,
             case_vendor_holds.desired_unfreeze_token
           ) IS NOT DISTINCT FROM ROW(
             EXCLUDED.desired_state,
             EXCLUDED.desired_generation,
             EXCLUDED.desired_unfreeze_token
           )
             THEN case_vendor_holds.automation_state
           WHEN EXCLUDED.desired_state = 'released'
             AND case_vendor_holds.ownership_state = 'none'
             THEN 'settled'
           WHEN EXCLUDED.desired_state = 'released'
             AND case_vendor_holds.ownership_state <> 'case_asserted'
             THEN 'needs_review'
           WHEN EXCLUDED.desired_state = 'held'
             AND case_vendor_holds.observed_state = 'held'
             AND case_vendor_holds.ownership_state = 'case_asserted'
             THEN 'settled'
           ELSE 'ready'
         END,
         last_error = CASE
           WHEN case_vendor_holds.case_user_id <> EXCLUDED.case_user_id
             OR (
               case_vendor_holds.local_account_id IS NOT NULL
               AND EXCLUDED.local_account_id IS NOT NULL
               AND case_vendor_holds.local_account_id <> EXCLUDED.local_account_id
             )
             THEN 'stable vendor target resolved to a different local owner'
           WHEN EXCLUDED.last_error =
             'stable vendor target no longer has one verified local owner'
             THEN EXCLUDED.last_error
           WHEN EXCLUDED.desired_state = 'released'
             AND case_vendor_holds.ownership_state <> 'case_asserted'
             AND case_vendor_holds.ownership_state <> 'none'
             THEN 'release requires review because case-control ownership is unknown or transferred'
           WHEN ROW(
             case_vendor_holds.desired_state,
             case_vendor_holds.desired_generation,
             case_vendor_holds.desired_unfreeze_token
           ) IS DISTINCT FROM ROW(
             EXCLUDED.desired_state,
             EXCLUDED.desired_generation,
             EXCLUDED.desired_unfreeze_token
           )
             THEN NULL
           ELSE case_vendor_holds.last_error
         END,
         updated_at = CASE
           WHEN case_vendor_holds.case_user_id <> EXCLUDED.case_user_id
             OR (
               case_vendor_holds.local_account_id IS NOT NULL
               AND EXCLUDED.local_account_id IS NOT NULL
               AND case_vendor_holds.local_account_id <> EXCLUDED.local_account_id
             )
             OR ROW(
               case_vendor_holds.desired_state,
               case_vendor_holds.desired_generation,
               case_vendor_holds.desired_unfreeze_token
             ) IS DISTINCT FROM ROW(
               EXCLUDED.desired_state,
               EXCLUDED.desired_generation,
               EXCLUDED.desired_unfreeze_token
             )
             OR (
               EXCLUDED.last_error =
                 'stable vendor target no longer has one verified local owner'
               AND case_vendor_holds.automation_state <> 'needs_review'
             )
             THEN NOW()
           ELSE case_vendor_holds.updated_at
         END
       RETURNING case_vendor_holds.*
     ),
     superseded_pre_dispatch AS (
       UPDATE case_vendor_hold_operations AS operation
          SET status = 'superseded',
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              last_error =
                'case authority advanced before external dispatch',
              terminal_at = NOW(),
              updated_at = NOW()
         FROM upserted_holds AS hold
        WHERE operation.hold_id = hold.id
          AND operation.status IN ('reserved', 'dispatch_claimed')
          AND (
            operation.operation_generation <> hold.desired_generation
            OR operation.operation_unfreeze_token
                  IS DISTINCT FROM hold.desired_unfreeze_token
            OR operation.direction <> CASE
                  WHEN hold.desired_state = 'held'
                    THEN 'apply_hold'
                  ELSE 'release_hold'
                END
          )
        RETURNING operation.id
     ),
     operation_candidates AS MATERIALIZED (
       SELECT hold.*,
              CASE
                WHEN hold.desired_state = 'held' THEN 'apply_hold'
                ELSE 'release_hold'
              END::text AS direction,
              JSON_BUILD_ARRAY(
                hold.vendor,
                hold.resource_kind,
                hold.vendor_resource_id,
                hold.desired_generation,
                hold.desired_state,
                hold.desired_unfreeze_token
              )::text AS logical_key
         FROM upserted_holds AS hold
        WHERE hold.automation_state = 'ready'
          AND NOT (
            hold.desired_state = 'held'
            AND hold.observed_state = 'held'
            AND hold.ownership_state = 'case_asserted'
          )
          AND NOT (
            hold.desired_state = 'released'
            AND hold.observed_state = 'released'
            AND hold.ownership_state = 'none'
          )
          AND (
            hold.desired_state = 'held'
            OR hold.ownership_state = 'case_asserted'
          )
     ),
     inserted_operations AS (
       INSERT INTO case_vendor_hold_operations (
         id,
         hold_id,
         logical_key,
         attempt_number,
         direction,
         operation_generation,
         operation_unfreeze_token,
         expected_hold_version,
         status
       )
       SELECT 'cvho_' || MD5(candidate.logical_key || '|1'),
              candidate.id,
              candidate.logical_key,
              1,
              candidate.direction,
              candidate.desired_generation,
              candidate.desired_unfreeze_token,
              candidate.version,
              'reserved'
         FROM operation_candidates AS candidate
       ON CONFLICT (logical_key, attempt_number) DO NOTHING
       RETURNING id
     )
     SELECT classified.disposition,
            classified.target_generation AS generation,
            CASE
              WHEN classified.disposition IN (
                'transitioned',
                'idempotent'
              )
                THEN CASE
                  WHEN $2 = 'released' THEN $4
                  ELSE NULL
                END
              ELSE classified.case_unfreeze_token
            END AS unfreeze_token,
            (SELECT COUNT(*) FROM upserted_holds)::bigint AS hold_count,
            (SELECT COUNT(*) FROM inserted_operations)::bigint AS operation_count,
            (
              SELECT COUNT(*)
                FROM upserted_holds
               WHERE automation_state = 'needs_review'
            )::bigint
              + COALESCE(
                  (SELECT review_count FROM account_attribution_reviews),
                  0
                )::bigint AS review_count
       FROM classified
     UNION ALL
     SELECT 'missing'::text,
            NULL::bigint,
            NULL::text,
            0::bigint,
            0::bigint,
            0::bigint
      WHERE NOT EXISTS (SELECT 1 FROM locked_user)
     LIMIT 1`,
    [
      userId,
      input.desiredState,
      expectedGeneration,
      token,
      reason,
      markPending,
    ],
  )

  const row = rows[0]
  if (!row) throw new Error('case vendor authority transition returned no result')
  return {
    disposition: row.disposition,
    generation:
      row.generation == null
        ? null
        : safePositiveInt(row.generation, 'generation', true),
    unfreezeToken: row.unfreeze_token,
    holdCount: safePositiveInt(row.hold_count, 'holdCount', true),
    operationCount: safePositiveInt(
      row.operation_count,
      'operationCount',
      true,
    ),
    reviewCount: safePositiveInt(row.review_count, 'reviewCount', true),
  }
}

export async function refreshHeldCaseVendorTargets(
  rawUserId: string,
): Promise<ReserveCaseVendorAuthorityResult | null> {
  const userId = requiredText(rawUserId, 'userId', 50)
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await getCaseVendorAuthoritySnapshot(userId)
    if (!snapshot) {
      throw new Error('case vendor target refresh owner not found')
    }
    if (snapshot.caseFrozenAt == null || snapshot.unfreezeToken != null) {
      return null
    }
    const refreshed = await reserveCaseVendorAuthority({
      userId,
      desiredState: 'held',
      expectedGeneration: snapshot.generation,
      unfreezeToken: null,
      reason: snapshot.caseFreezeReason,
      markVendorPending: false,
    })
    if (refreshed.disposition === 'conflict') continue
    if (refreshed.disposition === 'missing') {
      throw new Error('case vendor target refresh owner not found')
    }
    if (
      refreshed.disposition === 'transitioned'
      || refreshed.disposition === 'idempotent'
    ) {
      return refreshed
    }
    if (refreshed.disposition === 'already_released') return null
    throw new Error(
      `unexpected held target refresh disposition: ${refreshed.disposition}`,
    )
  }
  throw new Error('case vendor authority changed repeatedly during target refresh')
}

export async function getCaseVendorHoldByTarget(input: {
  vendor: string
  resourceKind: 'account' | 'user'
  vendorResourceId: string
}): Promise<CaseVendorHold | null> {
  const vendor = requiredText(input.vendor, 'vendor', 40).toLowerCase()
  const vendorResourceId = requiredText(
    input.vendorResourceId,
    'vendorResourceId',
    255,
  )
  const { rows } = await sql.query<HoldRow>(
    `SELECT *
       FROM case_vendor_holds
      WHERE vendor = $1
        AND resource_kind = $2
        AND vendor_resource_id = $3`,
    [vendor, input.resourceKind, vendorResourceId],
  )
  return rows[0] ? holdFromRow(rows[0]) : null
}

export async function getCaseVendorHoldById(
  holdId: string | number,
): Promise<CaseVendorHold | null> {
  const id = safePositiveInt(holdId, 'holdId')
  const { rows } = await sql.query<HoldRow>(
    `SELECT * FROM case_vendor_holds WHERE id = $1`,
    [id],
  )
  return rows[0] ? holdFromRow(rows[0]) : null
}

export async function getCaseVendorHoldOperation(
  operationId: string,
): Promise<CaseVendorHoldOperation | null> {
  const id = requiredText(operationId, 'operationId', 80)
  const { rows } = await sql.query<OperationRow>(
    `SELECT * FROM case_vendor_hold_operations WHERE id = $1`,
    [id],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function getCaseVendorHoldOperationByBatchId(
  batchId: string,
): Promise<CaseVendorHoldOperation | null> {
  const id = requiredText(batchId, 'batchId', 80)
  const { rows } = await sql.query<OperationRow>(
    `SELECT *
       FROM case_vendor_hold_operations
      WHERE rithmic_batch_id = $1`,
    [id],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function finalizeCaseVendorRelease(input: {
  userId: string
  generation: number
  unfreezeToken: string
}): Promise<boolean> {
  const userId = requiredText(input.userId, 'userId', 50)
  const generation = safePositiveInt(input.generation, 'generation')
  const token = requiredText(input.unfreezeToken, 'unfreezeToken', 500)
  const currentAccountAttribution =
    storedAccountAttributionSql('current_account')
  const releasePermitAdmitted = canFinalizeTradeseaCaseRelease()
  const { rowCount } = await sql.query(
    `UPDATE users AS owner
        SET case_frozen_at = NULL,
            case_freeze_reason = NULL,
            case_unfreeze_token = NULL,
            case_freeze_vendor_pending = FALSE,
            case_freeze_vendor_pending_generation = NULL,
            updated_at = NOW()
      WHERE owner.id = $1
        AND owner.case_frozen_at IS NOT NULL
        AND owner.case_vendor_generation = $2
        AND owner.case_unfreeze_token = $3
        AND (
          $4::boolean
          OR NOT EXISTS (
            SELECT 1
              FROM case_vendor_holds AS permit_hold
             WHERE permit_hold.case_user_id = owner.id
               AND permit_hold.vendor = 'tradesea'
          )
        )
        AND COALESCE(owner.purchase_blocked, FALSE) = FALSE
        AND COALESCE(owner.awareness_flag, FALSE) = FALSE
        AND NOT EXISTS (
          SELECT 1
            FROM instasettle_orders AS blocked_order
           WHERE blocked_order.user_id = owner.id
             AND (
               LOWER(COALESCE(blocked_order.status, '')) = 'chargeback'
               OR (
                 LOWER(COALESCE(blocked_order.status, '')) = 'refunded'
                 AND blocked_order.fraud_signal_cleared_at IS NULL
               )
             )
        )
        AND NOT (${unresolvedTradeseaResetMoneySql('owner')})
        AND NOT EXISTS (
          SELECT 1
            FROM case_freeze_actions AS synchronous_action
           WHERE synchronous_action.user_id = owner.id
             AND synchronous_action.reverted_at IS NULL
        )
        AND NOT EXISTS (
          SELECT 1
            FROM accounts AS current_account
           WHERE current_account.user_id = owner.id
             AND ${currentAccountAttribution.requiresReview}
             AND LOWER(BTRIM(COALESCE(current_account.status, ''))) IN (
               'active',
               'awaiting_agreement'
             )
        )
        AND NOT EXISTS (
          SELECT 1
            FROM rithmic_batch_queue AS grant_batch
           WHERE grant_batch.user_id = owner.id
             AND grant_batch.op_type = 'grant_account'
             AND grant_batch.status IN (
               'pending',
               'submitted',
               'completing',
               'unknown_outcome',
               'needs_review'
             )
             AND (
               JSONB_TYPEOF(grant_batch.payload_json) <> 'object'
               OR BTRIM(
                    COALESCE(
                      grant_batch.payload_json ->> 'externalAccountId',
                      ''
                    )
                  ) = ''
               OR NOT EXISTS (
                 SELECT 1
                   FROM case_vendor_holds AS grant_hold
                  WHERE grant_hold.case_user_id = owner.id
                    AND grant_hold.vendor = 'tradesea'
                    AND grant_hold.resource_kind = 'account'
                    AND BTRIM(grant_hold.vendor_resource_id) =
                          BTRIM(
                            grant_batch.payload_json ->>
                              'externalAccountId'
                          )
                    AND grant_hold.desired_state = 'released'
                    AND grant_hold.desired_generation = $2
                    AND grant_hold.desired_unfreeze_token = $3
                    AND grant_hold.observed_state = 'released'
                    AND grant_hold.ownership_state = 'none'
                    AND grant_hold.automation_state = 'settled'
               )
             )
        )
        AND NOT EXISTS (
          SELECT 1
            FROM accounts AS current_account
           WHERE current_account.user_id = owner.id
             AND ${currentAccountAttribution.validTradeseaTarget}
             AND LOWER(BTRIM(COALESCE(current_account.status, ''))) IN (
               'active',
               'awaiting_agreement'
             )
             AND NOT EXISTS (
                 SELECT 1
                   FROM case_vendor_holds AS current_hold
                  WHERE current_hold.case_user_id = owner.id
                    AND current_hold.vendor = 'tradesea'
                    AND current_hold.resource_kind = 'account'
                    AND current_hold.local_account_id = current_account.id
                    AND BTRIM(current_hold.vendor_resource_id)
                          = BTRIM(current_account.external_account_id)
                    AND current_hold.desired_state = 'released'
                    AND current_hold.desired_generation = $2
                    AND current_hold.desired_unfreeze_token = $3
                    AND current_hold.observed_state = 'released'
                    AND current_hold.ownership_state = 'none'
                    AND current_hold.automation_state = 'settled'
             )
        )
        AND NOT EXISTS (
          SELECT 1
            FROM case_vendor_holds AS hold
           WHERE hold.case_user_id = owner.id
             AND hold.vendor = 'tradesea'
             AND (
               hold.desired_state <> 'released'
               OR hold.desired_generation <> $2
               OR hold.desired_unfreeze_token IS DISTINCT FROM $3
               OR hold.observed_state <> 'released'
               OR hold.ownership_state <> 'none'
               OR hold.automation_state <> 'settled'
             )
        )
        AND NOT EXISTS (
          SELECT 1
            FROM case_vendor_hold_operations AS operation
            JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
           WHERE hold.case_user_id = owner.id
             AND operation.status IN (
               'reserved',
               'dispatch_claimed',
               'batch_reserved',
               'submitted',
               'transport_acknowledged',
               'unknown_outcome',
               'needs_review'
             )
        )`,
    [userId, generation, token, releasePermitAdmitted],
  )
  return (rowCount ?? 0) === 1
}

export interface ClaimCaseVendorHoldOperationInput {
  workerId: string
  claimToken: string
  leaseMs: number
  vendor?: string
  caseUserId?: string
}

export interface ListActiveCaseVendorHoldPreDispatchClaimsInput {
  workerId: string
  claimToken: string
  vendor?: string
  limit?: number
}

export async function listActiveCaseVendorHoldPreDispatchClaims(
  input: ListActiveCaseVendorHoldPreDispatchClaimsInput,
): Promise<CaseVendorHoldOperation[]> {
  const workerId = requiredText(input.workerId, 'workerId', 200)
  const claimToken = requiredText(input.claimToken, 'claimToken', 200)
  const vendor =
    input.vendor == null
      ? null
      : requiredText(input.vendor, 'vendor', 40).toLowerCase()
  const limit = Math.min(
    safePositiveInt(input.limit ?? 100, 'limit'),
    200,
  )
  const { rows } = await sql.query<OperationRow>(
    `SELECT operation.*
       FROM case_vendor_hold_operations AS operation
       JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
       JOIN users AS owner ON owner.id = hold.case_user_id
       LEFT JOIN accounts AS account
         ON account.id = hold.local_account_id
      WHERE operation.status = 'dispatch_claimed'
        AND operation.worker_id = $1
        AND operation.worker_claim_token = $2
        AND operation.worker_lease_expires_at > clock_timestamp()
        AND operation.rithmic_batch_id IS NULL
        AND operation.rithmic_outgoing_file_id IS NULL
        AND ($3::text IS NULL OR hold.vendor = $3)
        AND hold.automation_state = 'ready'
        AND operation.expected_hold_version = hold.version
        AND operation.operation_generation = hold.desired_generation
        AND operation.operation_unfreeze_token
              IS NOT DISTINCT FROM hold.desired_unfreeze_token
        AND operation.direction = CASE
              WHEN hold.desired_state = 'held' THEN 'apply_hold'
              ELSE 'release_hold'
            END
        AND owner.case_vendor_generation = operation.operation_generation
        AND owner.case_frozen_at IS NOT NULL
        AND (
          (
            operation.direction = 'apply_hold'
            AND owner.case_unfreeze_token IS NULL
          )
          OR (
            operation.direction = 'release_hold'
            AND owner.case_unfreeze_token =
                  operation.operation_unfreeze_token
          )
        )
        AND (
          hold.resource_kind = 'user'
          OR (
            hold.resource_kind = 'account'
            AND hold.local_account_id IS NOT NULL
            AND account.id = hold.local_account_id
            AND account.user_id = hold.case_user_id
            AND BTRIM(account.external_account_id)
                  = BTRIM(hold.vendor_resource_id)
            AND hold.vendor = 'tradesea'
            AND ${
              storedAccountAttributionSql('account').validTradeseaTarget
            }
          )
        )
        AND NOT EXISTS (
          SELECT 1
            FROM case_vendor_hold_operations AS blocking
           WHERE blocking.hold_id = operation.hold_id
             AND blocking.id <> operation.id
             AND blocking.status IN (
               'batch_reserved',
               'submitted',
               'transport_acknowledged',
               'unknown_outcome',
               'needs_review'
             )
        )
      ORDER BY operation.claimed_at ASC, operation.id ASC
      LIMIT $4`,
    [workerId, claimToken, vendor, limit],
  )
  return rows.map(operationFromRow)
}

export async function claimNextCaseVendorHoldOperation(
  input: ClaimCaseVendorHoldOperationInput,
): Promise<CaseVendorHoldOperation | null> {
  const workerId = requiredText(input.workerId, 'workerId', 200)
  const claimToken = requiredText(input.claimToken, 'claimToken', 200)
  const leaseMs = safePositiveInt(input.leaseMs, 'leaseMs')
  if (leaseMs < 1_000 || leaseMs > 3_600_000) {
    throw new Error('leaseMs must be between 1000 and 3600000')
  }
  const vendor =
    input.vendor == null
      ? null
      : requiredText(input.vendor, 'vendor', 40).toLowerCase()
  const caseUserId =
    input.caseUserId == null
      ? null
      : requiredText(input.caseUserId, 'caseUserId', 50)

  const { rows } = await sql.query<OperationRow>(
    `WITH candidate AS MATERIALIZED (
       SELECT operation.id
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN users AS owner ON owner.id = hold.case_user_id
         LEFT JOIN accounts AS account
           ON account.id = hold.local_account_id
        WHERE ($1::text IS NULL OR hold.vendor = $1)
          AND ($5::text IS NULL OR hold.case_user_id = $5)
         AND (
            operation.status = 'reserved'
            OR (
              operation.status = 'dispatch_claimed'
              AND operation.worker_lease_expires_at <= NOW()
            )
          )
          AND operation.rithmic_batch_id IS NULL
          AND operation.rithmic_outgoing_file_id IS NULL
          AND hold.automation_state = 'ready'
          AND operation.expected_hold_version = hold.version
          AND operation.operation_generation = hold.desired_generation
          AND operation.operation_unfreeze_token
                IS NOT DISTINCT FROM hold.desired_unfreeze_token
          AND operation.direction = CASE
                WHEN hold.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END
          AND owner.case_vendor_generation = operation.operation_generation
          AND owner.case_frozen_at IS NOT NULL
          AND (
            (
              operation.direction = 'apply_hold'
              AND owner.case_unfreeze_token IS NULL
            )
            OR
            (
              operation.direction = 'release_hold'
              AND owner.case_unfreeze_token
                    = operation.operation_unfreeze_token
            )
          )
          AND (
            hold.resource_kind = 'user'
            OR (
              hold.resource_kind = 'account'
              AND hold.local_account_id IS NOT NULL
              AND account.id = hold.local_account_id
              AND account.user_id = hold.case_user_id
              AND BTRIM(account.external_account_id)
                    = BTRIM(hold.vendor_resource_id)
              AND hold.vendor = 'tradesea'
              AND ${
                storedAccountAttributionSql('account').validTradeseaTarget
              }
            )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM case_vendor_hold_operations AS blocking
             WHERE blocking.hold_id = operation.hold_id
               AND blocking.id <> operation.id
               AND blocking.status IN (
                 'batch_reserved',
                 'submitted',
                 'transport_acknowledged',
                 'unknown_outcome',
                 'needs_review'
               )
          )
        ORDER BY operation.created_at ASC, operation.id ASC
        FOR UPDATE OF operation SKIP LOCKED
        LIMIT 1
     )
     UPDATE case_vendor_hold_operations AS operation
        SET status = 'dispatch_claimed',
            worker_id = $2,
            worker_claim_token = $3,
            worker_lease_expires_at =
              NOW() + ($4::bigint * INTERVAL '1 millisecond'),
            retired_probe_nonces = CASE
              WHEN operation.control_probe_nonce IS NOT NULL
                AND NOT (
                  operation.control_probe_nonce = ANY(
                    operation.retired_probe_nonces
                  )
                )
                THEN ARRAY_APPEND(
                  operation.retired_probe_nonces,
                  operation.control_probe_nonce
                )
              ELSE operation.retired_probe_nonces
            END,
            control_probe_nonce = NULL,
            control_target_attestation_sha256 = NULL,
            control_mutation_target_attestation_sha256 = NULL,
            control_environment_id = NULL,
            control_source_endpoint_id = NULL,
            control_ib_id = NULL,
            control_probe_bound_at = NULL,
            pre_dispatch_control_observation_id = NULL,
            pre_dispatch_observed_state = NULL,
            pre_dispatch_observed_at = NULL,
            pre_dispatch_evidence = NULL,
            rithmic_outgoing_file_id = NULL,
            claimed_at = clock_timestamp(),
            last_error = NULL,
            updated_at = clock_timestamp()
       FROM candidate
      WHERE operation.id = candidate.id
      RETURNING operation.*`,
    [vendor, workerId, claimToken, leaseMs, caseUserId],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export interface ReserveCaseVendorHoldBatchInput {
  operationId: string
  workerId: string
  claimToken: string
  expectedHoldVersion: number
  batchId: string
  outgoingFileId: string
  filename: string
  expectedSftpPath: string
  controlObservationId: string | number
}

export interface BindCaseVendorHoldControlProbeInput {
  operationId: string
  workerId: string
  claimToken: string
  expectedHoldVersion: number
  probeNonce: string
}

export async function bindCaseVendorHoldControlProbe(
  input: BindCaseVendorHoldControlProbeInput,
): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const workerId = requiredText(input.workerId, 'workerId', 200)
  const claimToken = requiredText(input.claimToken, 'claimToken', 200)
  const expectedHoldVersion = safePositiveInt(
    input.expectedHoldVersion,
    'expectedHoldVersion',
  )
  const probeNonce = requiredText(input.probeNonce, 'probeNonce', 128)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(probeNonce)) {
    throw new Error('probeNonce must be 32-128 base64url characters')
  }
  const { rows: contextRows } = await sql.query<{
    operation_generation: string | number
    hold_id: string | number
    hold_version: string | number
    case_user_id: string
    local_account_id: string | null
    vendor_resource_id: string
  }>(
    `SELECT operation.operation_generation,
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
  const context = contextRows[0]
  if (
    !context?.local_account_id
    || Number(context.hold_version) !== expectedHoldVersion
  ) {
    return null
  }
  const bindingIdentity = tradeseaControlBindingIdentityFromEnvironment()
  const targetAttestationSha256 =
    computeTradeseaControlTargetAttestation({
      environmentId: bindingIdentity.environmentId,
      ibId: bindingIdentity.ibId,
      mutationTargetAttestationSha256:
        bindingIdentity.mutationTargetAttestationSha256,
      externalAccountId: context.vendor_resource_id,
      caseUserId: context.case_user_id,
      localAccountId: context.local_account_id,
      holdId: context.hold_id,
      holdVersion: context.hold_version,
      operationId,
      operationGeneration: context.operation_generation,
    })

  const { rows } = await sql.query<OperationRow>(
    `WITH eligible AS MATERIALIZED (
       SELECT operation.id
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN users AS owner ON owner.id = hold.case_user_id
         LEFT JOIN accounts AS account
           ON account.id = hold.local_account_id
        WHERE operation.id = $1
          AND operation.status = 'dispatch_claimed'
          AND operation.worker_id = $2
          AND operation.worker_claim_token = $3
          AND operation.worker_lease_expires_at > clock_timestamp()
          AND operation.expected_hold_version = $4
          AND hold.version = $4
          AND hold.vendor = 'tradesea'
          AND hold.automation_state = 'ready'
          AND operation.operation_generation = hold.desired_generation
          AND operation.operation_unfreeze_token
                IS NOT DISTINCT FROM hold.desired_unfreeze_token
          AND operation.direction = CASE
                WHEN hold.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END
          AND owner.case_frozen_at IS NOT NULL
          AND owner.case_vendor_generation = operation.operation_generation
          AND (
            (
              operation.direction = 'apply_hold'
              AND owner.case_unfreeze_token IS NULL
            )
            OR
            (
              operation.direction = 'release_hold'
              AND owner.case_unfreeze_token
                    = operation.operation_unfreeze_token
            )
          )
          AND hold.resource_kind = 'account'
          AND account.id = hold.local_account_id
          AND account.user_id = hold.case_user_id
          AND BTRIM(account.external_account_id)
                = BTRIM(hold.vendor_resource_id)
          AND ${
            storedAccountAttributionSql('account').validTradeseaTarget
          }
          AND (
            (
              operation.control_probe_nonce IS NULL
              AND NOT ($5 = ANY(operation.retired_probe_nonces))
              AND NOT EXISTS (
                SELECT 1
                  FROM tradesea_account_control_observations AS old_control
                 WHERE old_control.probe_nonce = $5
              )
            )
            OR (
              operation.control_probe_nonce = $5
              AND operation.control_target_attestation_sha256 = $6
              AND operation.control_mutation_target_attestation_sha256 = $7
              AND operation.control_environment_id = $8
              AND operation.control_source_endpoint_id = $9
              AND operation.control_ib_id = $10
            )
          )
          AND operation.hold_id = $11
          AND operation.operation_generation = $15
          AND hold.case_user_id = $12
          AND hold.local_account_id = $13
          AND hold.vendor_resource_id = $14
        FOR UPDATE OF operation, hold
     )
     UPDATE case_vendor_hold_operations AS operation
        SET control_probe_nonce =
              COALESCE(operation.control_probe_nonce, $5),
            control_target_attestation_sha256 =
              COALESCE(operation.control_target_attestation_sha256, $6),
            control_mutation_target_attestation_sha256 =
              COALESCE(
                operation.control_mutation_target_attestation_sha256,
                $7
              ),
            control_environment_id =
              COALESCE(operation.control_environment_id, $8),
            control_source_endpoint_id =
              COALESCE(operation.control_source_endpoint_id, $9),
            control_ib_id =
              COALESCE(operation.control_ib_id, $10),
            control_probe_bound_at =
              COALESCE(operation.control_probe_bound_at, clock_timestamp()),
            updated_at = clock_timestamp()
       FROM eligible
      WHERE operation.id = eligible.id
      RETURNING operation.*`,
    [
      operationId,
      workerId,
      claimToken,
      expectedHoldVersion,
      probeNonce,
      targetAttestationSha256,
      bindingIdentity.mutationTargetAttestationSha256,
      bindingIdentity.environmentId,
      bindingIdentity.sourceEndpointId,
      bindingIdentity.ibId,
      context.hold_id,
      context.case_user_id,
      context.local_account_id,
      context.vendor_resource_id,
      context.operation_generation,
    ],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function reserveCaseVendorHoldBatch(
  input: ReserveCaseVendorHoldBatchInput,
): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const workerId = requiredText(input.workerId, 'workerId', 200)
  const claimToken = requiredText(input.claimToken, 'claimToken', 200)
  const expectedHoldVersion = safePositiveInt(
    input.expectedHoldVersion,
    'expectedHoldVersion',
  )
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const outgoingFileId = requiredText(
    input.outgoingFileId,
    'outgoingFileId',
    50,
  )
  const filename = requiredText(input.filename, 'filename', 200)
  const expectedSftpPath = requiredText(
    input.expectedSftpPath,
    'expectedSftpPath',
    300,
  )
  const controlObservationId = safePositiveInt(
    input.controlObservationId,
    'controlObservationId',
  )
  const verifiedControl =
    await getVerifiedTradeseaControlObservationById(controlObservationId)
  if (!verifiedControl) {
    throw new Error('signed TradeSea control observation was not found')
  }
  const bindingIdentity = tradeseaControlBindingIdentityFromEnvironment()

  const { rows } = await sql.query<OperationRow>(
    `WITH eligible AS MATERIALIZED (
       SELECT operation.id,
              control.id AS control_observation_id,
              control.source_observed_at,
              CASE
                WHEN control.fcm_liquidating_only = TRUE THEN 'held'
                ELSE 'released'
              END::text AS control_observed_state,
              JSONB_BUILD_OBJECT(
                'controlObservationId', control.id::text,
                'sourceKind', control.source_kind,
                'sourceEventId', control.source_event_id,
                'producerInstanceId', control.producer_instance_id,
                'producerBuildSha', control.producer_build_sha,
                'sourcePayloadSha256', control.source_payload_sha256,
                'envelopeSha256', control.envelope_sha256,
                'producerKeyId', control.producer_key_id,
                'fcmLiquidatingOnly', control.fcm_liquidating_only,
                'ibLiquidatingOnly', control.ib_liquidating_only,
                'traderLiquidatingOnly', control.trader_liquidating_only,
                'effectiveLiquidatingOnly',
                  control.effective_liquidating_only
              ) AS control_evidence
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN users AS owner ON owner.id = hold.case_user_id
         JOIN tradesea_account_control_observations AS control
           ON control.id = $8
         JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = $5
         JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = $13
         LEFT JOIN accounts AS account
           ON account.id = hold.local_account_id
        WHERE operation.id = $1
          AND operation.status = 'dispatch_claimed'
          AND operation.worker_id = $2
          AND operation.worker_claim_token = $3
          AND operation.worker_lease_expires_at > NOW()
          AND operation.rithmic_batch_id IS NULL
          AND operation.rithmic_outgoing_file_id IS NULL
          AND transport_batch.status = 'pending'
          AND transport_batch.op_type = 'set_liq_only'
          AND transport_batch.user_id = hold.case_user_id
          AND transport_batch.account_id = hold.local_account_id
          AND transport_batch.payload_json ->> 'filename' = $6
          AND transport_batch.payload_json ->> 'adminOp' =
                'set_liq_only'
          AND transport_batch.payload_json ->> 'releaseCapability' =
                'case_control_write'
          AND transport_batch.payload_json ->> 'caseVendorHoldOperationId' =
                operation.id
          AND transport_batch.payload_json ->> 'caseVendorDirection' =
                operation.direction
          AND transport_batch.payload_json ->> 'caseControlIbId' =
                operation.control_ib_id
          AND transport_batch.payload_json ->>
                'caseControlExternalAccountId' = hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'externalAccountId' =
                hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'caseControlEnabled' =
                CASE
                  WHEN operation.direction = 'apply_hold' THEN 'true'
                  ELSE 'false'
                END
          AND transport_file.filename = $6
          AND transport_file.sftp_path = $7
          AND transport_file.row_count = 1
          AND transport_file.ack_state = 'in_flight'
          AND transport_file.content_sha256 ~ '^[0-9a-f]{64}$'
          AND transport_batch.payload_json ->> 'csvSha256' =
                transport_file.content_sha256
          AND operation.control_mutation_target_attestation_sha256 = $9
          AND operation.control_environment_id = $10
          AND operation.control_source_endpoint_id = $11
          AND operation.control_ib_id = $12
          AND operation.expected_hold_version = $4
          AND hold.version = $4
          AND hold.automation_state = 'ready'
          AND operation.operation_generation = hold.desired_generation
          AND operation.operation_unfreeze_token
                IS NOT DISTINCT FROM hold.desired_unfreeze_token
          AND operation.direction = CASE
                WHEN hold.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END
          AND hold.vendor = 'tradesea'
          AND control.external_account_id = hold.vendor_resource_id
          AND control.source_kind =
                'rithmic_protocol_current_state_v1'
          AND control.schema_version = 1
          AND control.purpose = 'case_hold_pre_dispatch'
          AND control.bound_operation_id = operation.id
          AND control.probe_nonce = operation.control_probe_nonce
          AND control.target_attestation_sha256 =
                operation.control_target_attestation_sha256
          AND control.environment_id = operation.control_environment_id
          AND control.source_endpoint_id =
                operation.control_source_endpoint_id
          AND control.ib_id = operation.control_ib_id
          AND control.fcm_liquidating_only IS NOT NULL
          AND control.source_observed_at >=
                clock_timestamp() - INTERVAL '60 seconds'
          AND control.source_observed_at <=
                clock_timestamp() + INTERVAL '5 seconds'
          AND control.received_at >=
                clock_timestamp() - INTERVAL '30 seconds'
          AND control.received_at <=
                clock_timestamp() + INTERVAL '1 second'
          AND control.source_observed_at >= operation.claimed_at
          AND control.source_observed_at >=
                operation.control_probe_bound_at
          AND control.received_at >= operation.control_probe_bound_at
          AND control.source_observed_at <=
                control.received_at + INTERVAL '30 seconds'
          AND (
            operation.direction = 'apply_hold'
            OR (
              hold.ownership_state = 'case_asserted'
              AND control.fcm_liquidating_only = TRUE
            )
          )
          AND owner.case_vendor_generation = operation.operation_generation
          AND owner.case_frozen_at IS NOT NULL
          AND (
            (
              operation.direction = 'apply_hold'
              AND owner.case_unfreeze_token IS NULL
            )
            OR
            (
              operation.direction = 'release_hold'
              AND owner.case_unfreeze_token
                    = operation.operation_unfreeze_token
            )
          )
          AND (
            hold.resource_kind = 'user'
            OR (
              hold.resource_kind = 'account'
              AND account.id = hold.local_account_id
              AND account.user_id = hold.case_user_id
              AND BTRIM(account.external_account_id)
                    = BTRIM(hold.vendor_resource_id)
              AND hold.vendor = 'tradesea'
              AND ${
                storedAccountAttributionSql('account').validTradeseaTarget
              }
            )
          )
          AND (
            operation.direction = 'apply_hold'
            OR (
              LOWER(COALESCE(account.status, '')) IN (
                'active',
                'awaiting_agreement'
              )
              AND COALESCE(owner.purchase_blocked, FALSE) = FALSE
              AND COALESCE(owner.awareness_flag, FALSE) = FALSE
              AND NOT EXISTS (
                SELECT 1
                  FROM instasettle_orders AS blocked_order
                 WHERE blocked_order.user_id = owner.id
                   AND (
                     LOWER(COALESCE(blocked_order.status, '')) = 'chargeback'
                     OR (
                       LOWER(COALESCE(blocked_order.status, '')) = 'refunded'
                       AND blocked_order.fraud_signal_cleared_at IS NULL
                     )
                   )
              )
              AND NOT (${unresolvedTradeseaResetMoneySql('owner')})
            )
          )
        FOR UPDATE OF operation, hold, transport_batch, transport_file
     ),
     operation_write AS (
       UPDATE case_vendor_hold_operations AS operation
          SET status = 'batch_reserved',
              rithmic_batch_id = $5,
              rithmic_outgoing_file_id = $13,
              filename = $6,
              expected_sftp_path = $7,
              pre_dispatch_control_observation_id =
                eligible.control_observation_id,
              pre_dispatch_observed_state =
                eligible.control_observed_state,
              pre_dispatch_observed_at = eligible.source_observed_at,
              pre_dispatch_evidence = eligible.control_evidence,
              batch_reserved_at = NOW(),
              updated_at = NOW()
         FROM eligible
        WHERE operation.id = eligible.id
        RETURNING operation.*
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'waiting_external',
              last_error = NULL,
              updated_at = NOW()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT * FROM operation_write`,
    [
      operationId,
      workerId,
      claimToken,
      expectedHoldVersion,
      batchId,
      filename,
      expectedSftpPath,
      controlObservationId,
      bindingIdentity.mutationTargetAttestationSha256,
      bindingIdentity.environmentId,
      bindingIdentity.sourceEndpointId,
      bindingIdentity.ibId,
      outgoingFileId,
    ],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function markCaseVendorHoldBatchSubmitted(input: {
  operationId: string
  batchId: string
}): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const { rows } = await sql.query<OperationRow>(
    `WITH eligible AS MATERIALIZED (
       SELECT operation.id
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = operation.rithmic_batch_id
         JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = operation.rithmic_outgoing_file_id
        WHERE operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND operation.status = 'batch_reserved'
          AND operation.rithmic_outgoing_file_id IS NOT NULL
          AND operation.filename IS NOT NULL
          AND operation.expected_sftp_path IS NOT NULL
          AND operation.control_probe_nonce IS NOT NULL
          AND operation.control_target_attestation_sha256 IS NOT NULL
          AND operation.control_mutation_target_attestation_sha256 IS NOT NULL
          AND operation.pre_dispatch_control_observation_id IS NOT NULL
          AND operation.pre_dispatch_observed_state IN ('held', 'released')
          AND operation.pre_dispatch_observed_at IS NOT NULL
          AND operation.pre_dispatch_evidence IS NOT NULL
          AND hold.vendor = 'tradesea'
          AND transport_batch.status = 'submitted'
          AND transport_batch.op_type = 'set_liq_only'
          AND transport_batch.user_id = hold.case_user_id
          AND transport_batch.account_id = hold.local_account_id
          AND transport_batch.submitted_filename = operation.filename
          AND transport_batch.payload_json ->> 'filename' =
                operation.filename
          AND transport_batch.payload_json ->> 'adminOp' =
                'set_liq_only'
          AND transport_batch.payload_json ->> 'releaseCapability' =
                'case_control_write'
          AND transport_batch.payload_json ->> 'caseVendorHoldOperationId' =
                operation.id
          AND transport_batch.payload_json ->> 'caseVendorDirection' =
                operation.direction
          AND transport_batch.payload_json ->> 'caseControlIbId' =
                operation.control_ib_id
          AND transport_batch.payload_json ->>
                'caseControlExternalAccountId' = hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'externalAccountId' =
                hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'caseControlEnabled' =
                CASE
                  WHEN operation.direction = 'apply_hold' THEN 'true'
                  ELSE 'false'
                END
          AND transport_file.filename = operation.filename
          AND transport_file.sftp_path = operation.expected_sftp_path
          AND transport_file.row_count = 1
          AND transport_file.ack_state = 'submitted'
          AND transport_file.content_sha256 ~ '^[0-9a-f]{64}$'
          AND transport_batch.payload_json ->> 'csvSha256' =
                transport_file.content_sha256
        FOR UPDATE OF operation, hold, transport_batch, transport_file
     ),
     operation_write AS (
       UPDATE case_vendor_hold_operations AS operation
          SET status = 'submitted',
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              submitted_at = NOW(),
              updated_at = NOW()
         FROM eligible
        WHERE operation.id = eligible.id
        RETURNING operation.*
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'waiting_external',
              updated_at = NOW()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT * FROM operation_write`,
    [operationId, batchId],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function recordCaseVendorHoldTransportOutcome(input: {
  operationId: string
  batchId: string
  outcome: 'not_dispatched' | 'unknown_outcome'
  error: string
  transportProof?: {
    contract: 'rithmic_sftp_not_dispatched_v1'
    outgoingFileId: string
    batchId: string
    filename: string
    expectedSftpPath: string
    phase: 'connect' | 'prepare' | 'upload'
    renameAttempted: false
  } | null
  evidence?: Record<string, unknown> | null
}): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const error = requiredText(input.error, 'error', 1000)
  const proof = input.transportProof
  let normalizedProof: typeof proof = null
  if (input.outcome === 'not_dispatched') {
    if (!proof || typeof proof !== 'object') {
      throw new Error(
        'not_dispatched requires an exact pre-rename transport proof',
      )
    }
    const keys = Object.keys(proof).sort()
    if (
      JSON.stringify(keys)
        !== JSON.stringify([
          'batchId',
          'contract',
          'expectedSftpPath',
          'filename',
          'outgoingFileId',
          'phase',
          'renameAttempted',
        ])
      || proof.contract !== 'rithmic_sftp_not_dispatched_v1'
      || !['connect', 'prepare', 'upload'].includes(proof.phase)
      || proof.renameAttempted !== false
    ) {
      throw new Error('invalid pre-rename transport proof')
    }
    normalizedProof = {
      contract: 'rithmic_sftp_not_dispatched_v1',
      outgoingFileId: requiredText(
        proof.outgoingFileId,
        'transportProof.outgoingFileId',
        50,
      ),
      batchId: requiredText(
        proof.batchId,
        'transportProof.batchId',
        80,
      ),
      filename: requiredText(
        proof.filename,
        'transportProof.filename',
        200,
      ),
      expectedSftpPath: requiredText(
        proof.expectedSftpPath,
        'transportProof.expectedSftpPath',
        300,
      ),
      phase: proof.phase,
      renameAttempted: false,
    }
    if (normalizedProof.batchId !== batchId) {
      throw new Error('pre-rename transport proof batch does not match')
    }
  } else if (proof != null) {
    throw new Error('unknown_outcome cannot carry not-dispatched proof')
  }
  const evidence = JSON.stringify({
    ...(input.evidence ?? {}),
    ...(normalizedProof ? { transportProof: normalizedProof } : {}),
  })
  const { rows } = await sql.query<OperationRow>(
    `WITH candidate AS MATERIALIZED (
       SELECT operation.id,
              (
                operation.operation_generation = hold.desired_generation
                AND operation.operation_unfreeze_token
                      IS NOT DISTINCT FROM hold.desired_unfreeze_token
                AND operation.direction = CASE
                      WHEN hold.desired_state = 'held'
                        THEN 'apply_hold'
                      ELSE 'release_hold'
                    END
              ) AS still_current
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         LEFT JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = operation.rithmic_batch_id
         LEFT JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = operation.rithmic_outgoing_file_id
        WHERE operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND operation.status = 'batch_reserved'
          AND (
            $3 <> 'not_dispatched'
            OR (
              operation.rithmic_outgoing_file_id = $6
              AND operation.filename = $7
              AND operation.expected_sftp_path = $8
              AND transport_batch.id = $2
              AND transport_batch.status = 'failed'
              AND transport_batch.op_type = 'set_liq_only'
              AND transport_batch.payload_json ->> 'filename' = $7
              AND transport_file.id = $6
              AND transport_file.filename = $7
              AND transport_file.sftp_path = $8
              AND transport_file.row_count = 1
              AND transport_file.ack_state = 'not_dispatched'
              AND $9 IN ('connect', 'prepare', 'upload')
            )
          )
        FOR UPDATE OF operation, hold
     ),
     operation_write AS (
       UPDATE case_vendor_hold_operations AS operation
          SET status = $3,
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              evidence = COALESCE(operation.evidence, '{}'::jsonb)
                || $5::jsonb,
              last_error = $4,
              terminal_at = NOW(),
              updated_at = NOW()
         FROM candidate
        WHERE operation.id = candidate.id
        RETURNING operation.*, candidate.still_current
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = CASE
                WHEN $3 = 'unknown_outcome'
                  THEN 'needs_review'
                WHEN operation_write.still_current
                  THEN 'ready'
                ELSE hold.automation_state
              END,
              last_error = CASE
                WHEN $3 = 'unknown_outcome'
                  OR operation_write.still_current
                  THEN $4
                ELSE hold.last_error
              END,
              version = hold.version + CASE
                WHEN $3 = 'unknown_outcome'
                  AND hold.automation_state <> 'needs_review'
                  THEN 1
                ELSE 0
              END,
              updated_at = NOW()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT * FROM operation_write`,
    [
      operationId,
      batchId,
      input.outcome,
      error,
      evidence,
      normalizedProof?.outgoingFileId ?? null,
      normalizedProof?.filename ?? null,
      normalizedProof?.expectedSftpPath ?? null,
      normalizedProof?.phase ?? null,
    ],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function retryCaseVendorHoldOperation(input: {
  operationId: string
  evidence: Record<string, unknown>
}): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const evidence = JSON.stringify(input.evidence ?? {})
  const { rows } = await sql.query<OperationRow>(
    `WITH prior AS MATERIALIZED (
       SELECT operation.*
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN users AS owner ON owner.id = hold.case_user_id
         JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = operation.rithmic_batch_id
         JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = operation.rithmic_outgoing_file_id
        WHERE operation.id = $1
          AND operation.status = 'not_dispatched'
          AND operation.evidence @> JSONB_BUILD_OBJECT(
                'transportProof',
                JSONB_BUILD_OBJECT(
                  'contract', 'rithmic_sftp_not_dispatched_v1',
                  'renameAttempted', FALSE
                )
              )
          AND operation.evidence #>> '{transportProof,phase}'
                IN ('connect', 'prepare', 'upload')
          AND operation.evidence #>> '{transportProof,outgoingFileId}'
                = operation.rithmic_outgoing_file_id
          AND operation.evidence #>> '{transportProof,batchId}'
                = operation.rithmic_batch_id
          AND operation.evidence #>> '{transportProof,filename}'
                = operation.filename
          AND operation.evidence #>> '{transportProof,expectedSftpPath}'
                = operation.expected_sftp_path
          AND transport_batch.status = 'failed'
          AND transport_batch.op_type = 'set_liq_only'
          AND transport_batch.payload_json ->> 'filename'
                = operation.filename
          AND transport_file.filename = operation.filename
          AND transport_file.sftp_path = operation.expected_sftp_path
          AND transport_file.row_count = 1
          AND transport_file.ack_state = 'not_dispatched'
          AND hold.automation_state = 'ready'
          AND hold.version >= operation.expected_hold_version
          AND hold.desired_generation = operation.operation_generation
          AND hold.desired_unfreeze_token
                IS NOT DISTINCT FROM operation.operation_unfreeze_token
          AND operation.direction = CASE
                WHEN hold.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END
          AND NOT (
            hold.desired_state = 'held'
            AND hold.observed_state = 'held'
            AND hold.ownership_state = 'case_asserted'
          )
          AND NOT (
            hold.desired_state = 'released'
            AND hold.observed_state = 'released'
            AND hold.ownership_state = 'none'
          )
          AND owner.case_frozen_at IS NOT NULL
          AND owner.case_vendor_generation = operation.operation_generation
          AND (
            (
              operation.direction = 'apply_hold'
              AND owner.case_unfreeze_token IS NULL
            )
            OR
            (
              operation.direction = 'release_hold'
              AND owner.case_unfreeze_token
                    = operation.operation_unfreeze_token
            )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM case_vendor_hold_operations AS newer
             WHERE newer.logical_key = operation.logical_key
               AND newer.attempt_number > operation.attempt_number
          )
          AND NOT EXISTS (
            SELECT 1
              FROM case_vendor_hold_operations AS blocking
             WHERE blocking.hold_id = operation.hold_id
               AND blocking.status IN (
                 'reserved',
                 'dispatch_claimed',
                 'batch_reserved',
                 'submitted',
                 'transport_acknowledged',
                 'unknown_outcome',
                 'needs_review'
               )
          )
        FOR UPDATE OF operation, hold
     ),
     next_attempt AS MATERIALIZED (
       SELECT prior.*,
              (
                SELECT COALESCE(MAX(existing.attempt_number), 0) + 1
                  FROM case_vendor_hold_operations AS existing
                 WHERE existing.logical_key = prior.logical_key
              )::integer AS next_attempt_number,
              hold.version AS current_hold_version
         FROM prior
         JOIN case_vendor_holds AS hold ON hold.id = prior.hold_id
     ),
     inserted AS (
       INSERT INTO case_vendor_hold_operations (
         id,
         hold_id,
         logical_key,
         attempt_number,
         direction,
         operation_generation,
         operation_unfreeze_token,
         expected_hold_version,
         status,
         evidence
       )
       SELECT 'cvho_' || MD5(
                next_attempt.logical_key
                || '|'
                || next_attempt.next_attempt_number::text
              ),
              next_attempt.hold_id,
              next_attempt.logical_key,
              next_attempt.next_attempt_number,
              next_attempt.direction,
              next_attempt.operation_generation,
              next_attempt.operation_unfreeze_token,
              next_attempt.current_hold_version,
              'reserved',
              $2::jsonb
         FROM next_attempt
       ON CONFLICT (logical_key, attempt_number) DO NOTHING
       RETURNING *
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'ready',
              last_error = NULL,
              updated_at = NOW()
         FROM inserted
        WHERE hold.id = inserted.hold_id
        RETURNING hold.id
     )
     SELECT * FROM inserted`,
    [operationId, evidence],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export type CaseVendorHoldTransportObservationOutcome =
  | 'clean_ack'
  | 'rejected'
  | 'needs_review'

export type CaseVendorHoldTransportObservationSource =
  | 'archive'
  | 'unprocessed_files'
  | 'archive_with_errors'

export interface CaseVendorHoldTransportObservationEvidence {
  contract: 'rithmic_case_control_transport_v1'
  source: CaseVendorHoldTransportObservationSource
  observedAt: string
  remotePath: string
  remoteFilename: string
  remoteMtimeMs: number
  remoteSizeBytes: number
  archiveFilename: string | null
  errorFilename: string | null
  errorContentSha256: string | null
}

export interface ObserveCaseVendorHoldTransportInput {
  operationId: string
  batchId: string
  outgoingFileId: string
  filename: string
  expectedSftpPath: string
  contentSha256: string
  outcome: CaseVendorHoldTransportObservationOutcome
  evidence: CaseVendorHoldTransportObservationEvidence
}

export interface ObserveCaseVendorHoldTransportResult {
  disposition: 'recorded' | 'duplicate' | 'conflicting_duplicate'
  operation: CaseVendorHoldOperation

  retryOperationId: string | null
}

function normalizeCaseVendorHoldTransportEvidence(
  outcome: CaseVendorHoldTransportObservationOutcome,
  filename: string,
  raw: CaseVendorHoldTransportObservationEvidence,
): CaseVendorHoldTransportObservationEvidence {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('typed case-control transport evidence is required')
  }
  const keys = Object.keys(raw).sort()
  const expectedKeys = [
    'archiveFilename',
    'contract',
    'errorContentSha256',
    'errorFilename',
    'observedAt',
    'remoteFilename',
    'remoteMtimeMs',
    'remotePath',
    'remoteSizeBytes',
    'source',
  ].sort()
  if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) {
    throw new Error('case-control transport evidence has an invalid shape')
  }
  if (raw.contract !== 'rithmic_case_control_transport_v1') {
    throw new Error('invalid case-control transport evidence contract')
  }
  const expectedSource: Record<
    CaseVendorHoldTransportObservationOutcome,
    CaseVendorHoldTransportObservationSource
  > = {
    clean_ack: 'archive',
    rejected: 'unprocessed_files',
    needs_review: 'archive_with_errors',
  }
  if (raw.source !== expectedSource[outcome]) {
    throw new Error('transport outcome and evidence source do not match')
  }
  const observedAt = requiredText(raw.observedAt, 'evidence.observedAt', 40)
  const observedAtDate = new Date(observedAt)
  if (
    !Number.isFinite(observedAtDate.getTime())
    || observedAt !== observedAtDate.toISOString()
  ) {
    throw new Error('evidence.observedAt must be an ISO timestamp')
  }
  if (observedAtDate.getTime() > Date.now() + 5 * 60_000) {
    throw new Error('evidence.observedAt is too far in the future')
  }
  const remotePath = requiredText(raw.remotePath, 'evidence.remotePath', 500)
  if (remotePath.includes('\u0000') || remotePath.split('/').includes('..')) {
    throw new Error('evidence.remotePath is invalid')
  }
  const remoteFilename = requiredText(
    raw.remoteFilename,
    'evidence.remoteFilename',
    300,
  )
  if (!/^[A-Za-z0-9._-]+$/.test(remoteFilename)) {
    throw new Error('evidence.remoteFilename is invalid')
  }
  if (
    remotePath !== remoteFilename
    && !remotePath.endsWith(`/${remoteFilename}`)
  ) {
    throw new Error('evidence.remotePath does not end in remoteFilename')
  }
  const remoteMtimeMs = safePositiveInt(
    raw.remoteMtimeMs,
    'evidence.remoteMtimeMs',
  )
  const remoteSizeBytes = safePositiveInt(
    raw.remoteSizeBytes,
    'evidence.remoteSizeBytes',
    true,
  )
  const normalizeOptionalFilename = (
    value: string | null,
    name: string,
  ): string | null => {
    if (value == null) return null
    const normalized = requiredText(value, name, 300)
    if (!/^[A-Za-z0-9._-]+$/.test(normalized)) {
      throw new Error(`${name} is invalid`)
    }
    return normalized
  }
  const archiveFilename = normalizeOptionalFilename(
    raw.archiveFilename,
    'evidence.archiveFilename',
  )
  const errorFilename = normalizeOptionalFilename(
    raw.errorFilename,
    'evidence.errorFilename',
  )
  const errorContentSha256 =
    raw.errorContentSha256 == null
      ? null
      : requiredText(
          raw.errorContentSha256,
          'evidence.errorContentSha256',
          64,
        )
  if (
    errorContentSha256 != null
    && !/^[0-9a-f]{64}$/.test(errorContentSha256)
  ) {
    throw new Error('evidence.errorContentSha256 must be lowercase SHA-256')
  }

  const escapedFilename = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const archivePattern = new RegExp(
    `^coperations_${escapedFilename}_[0-9]{8}_[0-9]{6}$`,
  )
  if (outcome === 'clean_ack') {
    if (
      archiveFilename == null
      || archiveFilename !== remoteFilename
      || !archivePattern.test(archiveFilename)
      || errorFilename != null
      || errorContentSha256 != null
    ) {
      throw new Error('clean ACK requires exact error-free archive evidence')
    }
  } else if (outcome === 'rejected') {
    if (
      archiveFilename != null
      || remoteFilename !== filename
      || (errorFilename == null) !== (errorContentSha256 == null)
    ) {
      throw new Error('rejection requires exact unprocessed-file evidence')
    }
  } else {
    const validErrorName =
      errorFilename === `${filename}.err`
      || (
        archiveFilename != null
        && errorFilename === `${archiveFilename}.err`
      )
    if (
      archiveFilename == null
      || archiveFilename !== remoteFilename
      || !archivePattern.test(archiveFilename)
      || errorFilename == null
      || errorContentSha256 == null
      || !validErrorName
    ) {
      throw new Error(
        'needs_review requires exact archive and hashed row-error evidence',
      )
    }
  }

  return {
    contract: 'rithmic_case_control_transport_v1',
    source: raw.source,
    observedAt: observedAtDate.toISOString(),
    remotePath,
    remoteFilename,
    remoteMtimeMs,
    remoteSizeBytes,
    archiveFilename,
    errorFilename,
    errorContentSha256,
  }
}

export async function observeCaseVendorHoldTransport(
  input: ObserveCaseVendorHoldTransportInput,
): Promise<ObserveCaseVendorHoldTransportResult | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const outgoingFileId = requiredText(
    input.outgoingFileId,
    'outgoingFileId',
    50,
  )
  const filename = requiredText(input.filename, 'filename', 200)
  if (!/^[A-Za-z0-9.-]+$/.test(filename)) {
    throw new Error('filename is invalid')
  }
  const expectedSftpPath = requiredText(
    input.expectedSftpPath,
    'expectedSftpPath',
    300,
  )
  const contentSha256 = requiredText(
    input.contentSha256,
    'contentSha256',
    64,
  )
  if (!/^[0-9a-f]{64}$/.test(contentSha256)) {
    throw new Error('contentSha256 must be lowercase SHA-256')
  }
  if (!['clean_ack', 'rejected', 'needs_review'].includes(input.outcome)) {
    throw new Error('invalid case-control transport outcome')
  }
  const observation = normalizeCaseVendorHoldTransportEvidence(
    input.outcome,
    filename,
    input.evidence,
  )
  const transportEvidence = JSON.stringify({
    contract: 'rithmic_case_control_transport_v1',
    outcome: input.outcome,
    operationId,
    batchId,
    outgoingFileId,
    filename,
    expectedSftpPath,
    contentSha256,
    observation,
  })
  const sourceError =
    input.outcome === 'rejected'
      ? `Rithmic rejected case-control file ${filename} in unprocessed_files`
      : input.outcome === 'needs_review'
        ? `Rithmic archived case-control file ${filename} with row errors (${observation.errorFilename}; sha256=${observation.errorContentSha256})`
        : null
  const conflictError =
    'Case-control transport identity or terminal outcome conflicted; exact rows quarantined'

  const { rows } = await sql.query<
    OperationRow & {
      observation_disposition: ObserveCaseVendorHoldTransportResult['disposition']
      retry_operation_id: string | null
    }
  >(
    `WITH locked AS MATERIALIZED (
       SELECT operation.*,
              hold.vendor AS hold_vendor,
              hold.resource_kind AS hold_resource_kind,
              hold.vendor_resource_id AS hold_vendor_resource_id,
              hold.local_account_id AS hold_local_account_id,
              hold.case_user_id AS hold_case_user_id,
              hold.desired_state AS hold_desired_state,
              hold.desired_generation AS hold_desired_generation,
              hold.desired_unfreeze_token AS hold_desired_unfreeze_token,
              hold.version AS hold_version,
              hold.observed_state AS hold_observed_state,
              hold.ownership_state AS hold_ownership_state,
              hold.automation_state AS hold_automation_state,
              owner.case_vendor_generation AS owner_case_vendor_generation,
              owner.case_frozen_at AS owner_case_frozen_at,
              owner.case_unfreeze_token AS owner_case_unfreeze_token,
              transport_batch.status AS batch_status,
              transport_batch.op_type AS batch_op_type,
              transport_batch.account_id AS batch_account_id,
              transport_batch.user_id AS batch_user_id,
              transport_batch.payload_json AS batch_payload_json,
              transport_batch.submitted_filename AS batch_submitted_filename,
              transport_file.filename AS file_filename,
              transport_file.sftp_path AS file_sftp_path,
              transport_file.row_count AS file_row_count,
              transport_file.ack_state AS file_ack_state,
              transport_file.content_sha256 AS file_content_sha256,
              NULLIF(
                operation.evidence -> 'transportObservation',
                'null'::jsonb
              ) AS persisted_transport_observation,
              NULLIF(
                operation.transport_ack_evidence,
                'null'::jsonb
              ) AS persisted_transport_ack_observation
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN users AS owner ON owner.id = hold.case_user_id
         JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = $2
         JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = $3
        WHERE operation.id = $1
        FOR UPDATE OF operation, hold, transport_batch, transport_file
     ),
     validated AS MATERIALIZED (
       SELECT locked.*,
              COALESCE((
                locked.rithmic_batch_id = $2
                AND locked.rithmic_outgoing_file_id = $3
                AND locked.filename = $4
                AND locked.expected_sftp_path = $5
                AND locked.hold_vendor = 'tradesea'
                AND locked.hold_resource_kind = 'account'
                AND locked.hold_local_account_id IS NOT NULL
                AND locked.batch_op_type = 'set_liq_only'
                AND locked.batch_user_id = locked.hold_case_user_id
                AND locked.batch_account_id = locked.hold_local_account_id
                AND (
                  locked.batch_submitted_filename IS NULL
                  OR locked.batch_submitted_filename = $4
                )
                AND locked.batch_payload_json ->> 'filename' = $4
                AND locked.batch_payload_json ->> 'adminOp' =
                      'set_liq_only'
                AND locked.batch_payload_json ->> 'releaseCapability' =
                      'case_control_write'
                AND locked.batch_payload_json ->>
                      'caseVendorHoldOperationId' = locked.id
                AND locked.batch_payload_json ->> 'caseVendorDirection' =
                      locked.direction
                AND locked.batch_payload_json ->> 'caseControlIbId' =
                      locked.control_ib_id
                AND locked.batch_payload_json ->>
                      'caseControlExternalAccountId' =
                        locked.hold_vendor_resource_id
                AND locked.batch_payload_json ->> 'externalAccountId' =
                      locked.hold_vendor_resource_id
                AND locked.batch_payload_json ->> 'caseControlEnabled' =
                      CASE
                        WHEN locked.direction = 'apply_hold' THEN 'true'
                        ELSE 'false'
                      END
                AND locked.batch_payload_json ->> 'csvSha256' = $6
                AND locked.file_filename = $4
                AND locked.file_sftp_path = $5
                AND locked.file_row_count = 1
                AND locked.file_content_sha256 = $6
                AND locked.control_probe_nonce IS NOT NULL
                AND locked.control_target_attestation_sha256 IS NOT NULL
                AND locked.control_mutation_target_attestation_sha256
                      IS NOT NULL
                AND locked.control_environment_id IS NOT NULL
                AND locked.control_source_endpoint_id IS NOT NULL
                AND locked.control_ib_id IS NOT NULL
                AND locked.pre_dispatch_control_observation_id IS NOT NULL
                AND locked.pre_dispatch_observed_state IN (
                      'held',
                      'released'
                    )
                AND locked.pre_dispatch_observed_at IS NOT NULL
                AND locked.pre_dispatch_evidence IS NOT NULL
              ), FALSE) AS identity_valid,
              COALESCE((
                locked.operation_generation =
                      locked.hold_desired_generation
                AND locked.operation_unfreeze_token IS NOT DISTINCT FROM
                      locked.hold_desired_unfreeze_token
                AND locked.direction = CASE
                      WHEN locked.hold_desired_state = 'held'
                        THEN 'apply_hold'
                      ELSE 'release_hold'
                    END
                AND locked.owner_case_vendor_generation =
                      locked.operation_generation
                AND locked.owner_case_frozen_at IS NOT NULL
                AND (
                  (
                    locked.direction = 'apply_hold'
                    AND locked.owner_case_unfreeze_token IS NULL
                  )
                  OR (
                    locked.direction = 'release_hold'
                    AND locked.owner_case_unfreeze_token =
                          locked.operation_unfreeze_token
                    )
                )
              ), FALSE) AS authority_current,
              COALESCE(NOT (
                (
                  locked.hold_desired_state = 'held'
                  AND locked.hold_observed_state = 'held'
                  AND locked.hold_ownership_state = 'case_asserted'
                )
                OR (
                  locked.hold_desired_state = 'released'
                  AND locked.hold_observed_state = 'released'
                  AND locked.hold_ownership_state = 'none'
                )
              ), TRUE) AS retry_needed,
              COALESCE((
                $7 = 'clean_ack'
                AND locked.status IN (
                  'transport_acknowledged',
                  'acknowledged'
                )
                AND locked.batch_status = 'completed'
                AND locked.file_ack_state = 'processed'
              )
              OR (
                $7 = 'rejected'
                AND locked.status = 'rejected'
                AND locked.batch_status = 'failed'
                AND locked.file_ack_state = 'rejected'
              )
              OR (
                $7 = 'needs_review'
                AND locked.status = 'needs_review'
                AND locked.batch_status = 'needs_review'
                AND locked.file_ack_state = 'unknown_outcome'
              ), FALSE) AS terminal_state_matches,
              (
                locked.persisted_transport_observation IS NOT NULL
              ) AS transport_observation_present,
              (
                (
                  locked.persisted_transport_observation #>> '{contract}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{contract}'
                )
                AND (
                  locked.persisted_transport_observation #>> '{outcome}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{outcome}'
                )
                AND (
                  locked.persisted_transport_observation #>> '{operationId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{operationId}'
                )
                AND (
                  locked.persisted_transport_observation #>> '{batchId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{batchId}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{outgoingFileId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{outgoingFileId}'
                )
                AND (
                  locked.persisted_transport_observation #>> '{filename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{filename}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{expectedSftpPath}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{expectedSftpPath}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{contentSha256}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{contentSha256}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,source}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,source}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,remotePath}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remotePath}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,remoteFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteFilename}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,remoteMtimeMs}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteMtimeMs}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,remoteSizeBytes}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteSizeBytes}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,archiveFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,archiveFilename}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,errorFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,errorFilename}'
                )
                AND (
                  locked.persisted_transport_observation #>>
                    '{observation,errorContentSha256}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,errorContentSha256}'
                )
              ) AS transport_observation_matches,
              (
                locked.persisted_transport_ack_observation IS NOT NULL
              ) AS transport_ack_observation_present,
              (
                (
                  locked.persisted_transport_ack_observation #>> '{contract}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{contract}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>> '{outcome}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{outcome}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{operationId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{operationId}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>> '{batchId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{batchId}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{outgoingFileId}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{outgoingFileId}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>> '{filename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{filename}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{expectedSftpPath}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{expectedSftpPath}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{contentSha256}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{contentSha256}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,source}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,source}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,remotePath}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remotePath}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,remoteFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteFilename}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,remoteMtimeMs}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteMtimeMs}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,remoteSizeBytes}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,remoteSizeBytes}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,archiveFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,archiveFilename}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,errorFilename}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,errorFilename}'
                )
                AND (
                  locked.persisted_transport_ack_observation #>>
                    '{observation,errorContentSha256}'
                ) IS NOT DISTINCT FROM (
                  $8::jsonb #>> '{observation,errorContentSha256}'
                )
              ) AS transport_ack_observation_matches,
              COALESCE((
                (
                  $7 = 'clean_ack'
                  AND locked.status IN (
                    'batch_reserved',
                    'submitted',
                    'unknown_outcome',
                    'transport_acknowledged',
                    'acknowledged'
                  )
                  AND locked.batch_status IN (
                    'pending',
                    'submitted',
                    'unknown_outcome',
                    'completing',
                    'completed'
                  )
                  AND locked.file_ack_state IN (
                    'in_flight',
                    'submitted',
                    'unknown_outcome',
                    'archive_observed',
                    'processed'
                  )
                )
                OR (
                  $7 = 'rejected'
                  AND locked.status IN (
                    'batch_reserved',
                    'submitted',
                    'unknown_outcome',
                    'rejected'
                  )
                  AND locked.batch_status IN (
                    'pending',
                    'submitted',
                    'unknown_outcome',
                    'completing',
                    'failed'
                  )
                  AND locked.file_ack_state IN (
                    'in_flight',
                    'submitted',
                    'unknown_outcome',
                    'archive_observed',
                    'rejected'
                  )
                )
                OR (
                  $7 = 'needs_review'
                  AND locked.status IN (
                    'batch_reserved',
                    'submitted',
                    'unknown_outcome',
                    'needs_review'
                  )
                  AND locked.batch_status IN (
                    'pending',
                    'submitted',
                    'unknown_outcome',
                    'completing',
                    'needs_review'
                  )
                  AND locked.file_ack_state IN (
                    'in_flight',
                    'submitted',
                    'unknown_outcome',
                    'archive_observed'
                  )
                )
              ), FALSE) AS outcome_compatible
         FROM locked
     ),
     classified AS MATERIALIZED (
       SELECT validated.*,
              CASE
                WHEN validated.identity_valid
                  AND validated.terminal_state_matches
                  AND validated.transport_observation_present
                  AND validated.transport_observation_matches
                  AND (
                    $7 <> 'clean_ack'
                    OR (
                      validated.transport_ack_observation_present
                      AND validated.transport_ack_observation_matches
                    )
                  )
                  THEN 'duplicate'
                WHEN NOT validated.identity_valid
                  OR NOT validated.outcome_compatible
                  OR (
                    validated.transport_observation_present
                    AND NOT validated.transport_observation_matches
                  )
                  OR (
                    $7 = 'clean_ack'
                    AND validated.transport_ack_observation_present
                    AND NOT validated.transport_ack_observation_matches
                  )
                  THEN 'review'
                WHEN $7 = 'needs_review'
                  THEN 'review'
                ELSE $7
              END::text AS reduction_action,
              CASE
                WHEN validated.identity_valid
                  AND validated.terminal_state_matches
                  AND validated.transport_observation_present
                  AND validated.transport_observation_matches
                  AND (
                    $7 <> 'clean_ack'
                    OR (
                      validated.transport_ack_observation_present
                      AND validated.transport_ack_observation_matches
                    )
                  )
                  THEN 'duplicate'
                WHEN NOT validated.identity_valid
                  OR NOT validated.outcome_compatible
                  OR (
                    validated.transport_observation_present
                    AND NOT validated.transport_observation_matches
                  )
                  OR (
                    $7 = 'clean_ack'
                    AND validated.transport_ack_observation_present
                    AND NOT validated.transport_ack_observation_matches
                  )
                  THEN 'conflicting_duplicate'
                ELSE 'recorded'
              END::text AS observation_disposition
         FROM validated
     ),
     batch_write AS MATERIALIZED (
       UPDATE rithmic_batch_queue AS transport_batch
          SET status = CASE classified.reduction_action
                WHEN 'clean_ack' THEN 'completed'
                WHEN 'rejected' THEN 'failed'
                ELSE 'needs_review'
              END,
              submitted_at = CASE
                WHEN classified.reduction_action IN (
                  'clean_ack',
                  'rejected'
                )
                  THEN COALESCE(
                    transport_batch.submitted_at,
                    $9::timestamptz
                  )
                ELSE transport_batch.submitted_at
              END,
              submitted_filename = CASE
                WHEN classified.reduction_action IN (
                  'clean_ack',
                  'rejected'
                )
                  THEN COALESCE(transport_batch.submitted_filename, $4)
                ELSE transport_batch.submitted_filename
              END,
              completed_at = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  THEN COALESCE(
                    transport_batch.completed_at,
                    clock_timestamp()
                  )
                ELSE transport_batch.completed_at
              END,
              failed_at = CASE
                WHEN classified.reduction_action = 'rejected'
                  THEN COALESCE(
                    transport_batch.failed_at,
                    clock_timestamp()
                  )
                ELSE transport_batch.failed_at
              END,
              review_required_at = CASE
                WHEN classified.reduction_action = 'review'
                  THEN COALESCE(
                    transport_batch.review_required_at,
                    clock_timestamp()
                  )
                ELSE transport_batch.review_required_at
              END,
              archive_observed_at = CASE
                WHEN classified.reduction_action IN (
                  'clean_ack',
                  'review'
                )
                  THEN COALESCE(
                    transport_batch.archive_observed_at,
                    $9::timestamptz
                  )
                ELSE transport_batch.archive_observed_at
              END,
              last_error = CASE
                WHEN classified.reduction_action = 'clean_ack' THEN NULL
                WHEN classified.observation_disposition =
                      'conflicting_duplicate'
                  THEN $12
                ELSE $11
              END,
              updated_at = clock_timestamp()
         FROM classified
        WHERE transport_batch.id = $2
          AND classified.reduction_action <> 'duplicate'
        RETURNING transport_batch.id
     ),
     file_write AS MATERIALIZED (
       UPDATE rithmic_outgoing_files AS transport_file
          SET ack_state = CASE classified.reduction_action
                WHEN 'clean_ack' THEN 'processed'
                WHEN 'rejected' THEN 'rejected'
                ELSE 'unknown_outcome'
              END,
              last_polled_at = clock_timestamp(),
              last_error = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  THEN 'archive=' || $10
                WHEN classified.observation_disposition =
                      'conflicting_duplicate'
                  THEN $12
                ELSE $11
              END
         FROM classified
        WHERE transport_file.id = $3
          AND classified.reduction_action <> 'duplicate'
        RETURNING transport_file.id
     ),
     operation_write AS MATERIALIZED (
       UPDATE case_vendor_hold_operations AS operation
          SET status = CASE classified.reduction_action
                WHEN 'clean_ack'
                  THEN CASE
                    WHEN operation.status = 'acknowledged'
                      THEN 'acknowledged'
                    ELSE 'transport_acknowledged'
                  END
                WHEN 'rejected' THEN 'rejected'
                ELSE 'needs_review'
              END,
              worker_id = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  AND operation.status = 'transport_acknowledged'
                  THEN operation.worker_id
                ELSE NULL
              END,
              worker_claim_token = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  AND operation.status = 'transport_acknowledged'
                  THEN operation.worker_claim_token
                ELSE NULL
              END,
              worker_lease_expires_at = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  AND operation.status = 'transport_acknowledged'
                  THEN operation.worker_lease_expires_at
                ELSE NULL
              END,
              submitted_at = CASE
                WHEN classified.reduction_action IN (
                  'clean_ack',
                  'rejected'
                )
                  THEN COALESCE(operation.submitted_at, $9::timestamptz)
                ELSE operation.submitted_at
              END,
              transport_acknowledged_at = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  THEN COALESCE(
                    operation.transport_acknowledged_at,
                    $9::timestamptz
                  )
                ELSE operation.transport_acknowledged_at
              END,
              transport_ack_evidence = CASE
                WHEN classified.reduction_action = 'clean_ack'
                  THEN COALESCE(
                    operation.transport_ack_evidence,
                    $8::jsonb
                  )
                ELSE operation.transport_ack_evidence
              END,
              evidence = COALESCE(operation.evidence, '{}'::jsonb)
                || CASE
                  WHEN classified.observation_disposition =
                        'conflicting_duplicate'
                    THEN JSONB_BUILD_OBJECT(
                      'transportObservationConflict',
                      JSONB_BUILD_OBJECT(
                        'persisted',
                        classified.persisted_transport_observation,
                        'persistedTransportAck',
                        classified.persisted_transport_ack_observation,
                        'incoming',
                        $8::jsonb
                      )
                    )
                  ELSE JSONB_BUILD_OBJECT(
                    'transportObservation',
                    $8::jsonb
                  )
                END,
              last_error = CASE
                WHEN classified.reduction_action = 'clean_ack' THEN NULL
                WHEN classified.observation_disposition =
                      'conflicting_duplicate'
                  THEN $12
                ELSE $11
              END,
              terminal_at = CASE
                WHEN classified.reduction_action IN ('rejected', 'review')
                  THEN COALESCE(
                    operation.terminal_at,
                    clock_timestamp()
                  )
                WHEN operation.status = 'acknowledged'
                  THEN operation.terminal_at
                ELSE NULL
              END,
              updated_at = clock_timestamp()
         FROM classified
        WHERE operation.id = classified.id
          AND classified.reduction_action <> 'duplicate'
        RETURNING
          operation.*,
          classified.observation_disposition,
          classified.reduction_action,
          classified.authority_current,
          classified.retry_needed,
          classified.hold_version,
          classified.hold_desired_state,
          classified.hold_automation_state
     ),
     retry_candidate AS MATERIALIZED (
       SELECT operation_write.*,
              (
                SELECT COALESCE(MAX(existing.attempt_number), 0) + 1
                  FROM case_vendor_hold_operations AS existing
                 WHERE existing.logical_key = operation_write.logical_key
              )::integer AS next_attempt_number
         FROM operation_write
        WHERE operation_write.reduction_action = 'rejected'
          AND operation_write.authority_current
          AND operation_write.retry_needed
          AND NOT EXISTS (
            SELECT 1
              FROM case_vendor_hold_operations AS newer
             WHERE newer.logical_key = operation_write.logical_key
               AND newer.attempt_number > operation_write.attempt_number
          )
          AND NOT EXISTS (
            SELECT 1
              FROM case_vendor_hold_operations AS blocking
             WHERE blocking.hold_id = operation_write.hold_id
               AND blocking.id <> operation_write.id
               AND blocking.status IN (
                 'reserved',
                 'dispatch_claimed',
                 'batch_reserved',
                 'submitted',
                 'transport_acknowledged',
                 'unknown_outcome',
                 'needs_review'
               )
          )
     ),
     retry_write AS MATERIALIZED (
       INSERT INTO case_vendor_hold_operations (
         id,
         hold_id,
         logical_key,
         attempt_number,
         direction,
         operation_generation,
         operation_unfreeze_token,
         expected_hold_version,
         status,
         evidence
       )
       SELECT 'cvho_' || MD5(
                retry_candidate.logical_key
                || '|'
                || retry_candidate.next_attempt_number::text
              ),
              retry_candidate.hold_id,
              retry_candidate.logical_key,
              retry_candidate.next_attempt_number,
              retry_candidate.direction,
              retry_candidate.operation_generation,
              retry_candidate.operation_unfreeze_token,
              retry_candidate.hold_version,
              'reserved',
              JSONB_BUILD_OBJECT(
                'retryOfOperationId',
                retry_candidate.id,
                'reason',
                'whole_file_rejected',
                'transportObservation',
                $8::jsonb
              )
         FROM retry_candidate
       ON CONFLICT (logical_key, attempt_number) DO NOTHING
       RETURNING id, hold_id
     ),
     hold_write AS MATERIALIZED (
       UPDATE case_vendor_holds AS hold
          SET automation_state = CASE
                WHEN operation_write.reduction_action = 'review'
                  THEN 'needs_review'
                WHEN operation_write.reduction_action = 'clean_ack'
                  AND operation_write.authority_current
                  THEN 'waiting_external'
                WHEN operation_write.reduction_action = 'rejected'
                  AND operation_write.authority_current
                  AND operation_write.retry_needed
                  THEN 'ready'
                WHEN operation_write.reduction_action = 'rejected'
                  AND operation_write.authority_current
                  THEN 'settled'
                ELSE hold.automation_state
              END,
              last_error = CASE
                WHEN operation_write.reduction_action = 'review'
                  AND operation_write.observation_disposition =
                        'conflicting_duplicate'
                  THEN $12
                WHEN operation_write.reduction_action = 'review'
                  THEN $11
                WHEN operation_write.reduction_action = 'clean_ack'
                  AND operation_write.authority_current
                  THEN NULL
                WHEN operation_write.reduction_action = 'rejected'
                  AND operation_write.authority_current
                  THEN NULL
                ELSE hold.last_error
              END,
              version = hold.version + CASE
                WHEN operation_write.reduction_action = 'review'
                  AND hold.automation_state <> 'needs_review'
                  THEN 1
                ELSE 0
              END,
              updated_at = clock_timestamp()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT operation_write.*,
            (
              SELECT retry_write.id
                FROM retry_write
               LIMIT 1
            ) AS retry_operation_id
       FROM operation_write
     UNION ALL
     SELECT existing.*,
            classified.observation_disposition,
            NULL::text AS reduction_action,
            FALSE AS authority_current,
            FALSE AS retry_needed,
            0::bigint AS hold_version,
            'held'::text AS hold_desired_state,
            'settled'::text AS hold_automation_state,
            NULL::text AS retry_operation_id
       FROM classified
       JOIN case_vendor_hold_operations AS existing
         ON existing.id = classified.id
      WHERE classified.reduction_action = 'duplicate'
     LIMIT 1`,
    [
      operationId,
      batchId,
      outgoingFileId,
      filename,
      expectedSftpPath,
      contentSha256,
      input.outcome,
      transportEvidence,
      observation.observedAt,
      observation.archiveFilename,
      sourceError,
      conflictError,
    ],
  )
  const row = rows[0]
  if (!row) return null
  return {
    disposition: row.observation_disposition,
    operation: operationFromRow(row),
    retryOperationId: row.retry_operation_id,
  }
}

export type CaseVendorHoldObservationOutcome =
  | 'acknowledged'
  | 'rejected'
  | 'needs_review'

export interface ObserveCaseVendorHoldOperationResult {
  disposition:
    | 'recorded'
    | 'desired_advanced'
    | 'duplicate'
    | 'conflicting_duplicate'
    | 'ignored_stale'
  operation: CaseVendorHoldOperation
}

interface ReduceCaseVendorHoldOperationInput {
  operationId: string
  batchId: string
  outcome: CaseVendorHoldObservationOutcome
  observedState: CaseVendorObservedState
  error?: string | null
  evidence?: Record<string, unknown> | null
  controlObservationId?: number | null
  postAckWorkerId?: string | null
  postAckClaimToken?: string | null
}

async function recordCaseVendorHoldTransportAcknowledgement(input: {
  operationId: string
  batchId: string
  evidence?: Record<string, unknown> | null
}): Promise<ObserveCaseVendorHoldOperationResult | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const evidence = JSON.stringify(input.evidence ?? {})
  const { rows } = await sql.query<OperationRow & {
    observation_disposition: ObserveCaseVendorHoldOperationResult['disposition']
  }>(
    `WITH candidate AS MATERIALIZED (
       SELECT operation.id
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
        WHERE operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND operation.post_ack_control_observation_id IS NULL
          AND operation.status IN (
            'batch_reserved',
            'submitted',
            'unknown_outcome',
            'needs_review',
            'rejected',
            'not_dispatched'
          )
        FOR UPDATE OF operation, hold
     ),
     operation_write AS MATERIALIZED (
       UPDATE case_vendor_hold_operations AS operation
          SET status = CASE
                WHEN operation.status IN (
                  'rejected',
                  'needs_review',
                  'not_dispatched'
                )
                  THEN 'needs_review'
                ELSE 'transport_acknowledged'
              END,
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              transport_acknowledged_at =
                COALESCE(operation.transport_acknowledged_at, clock_timestamp()),
              transport_ack_evidence =
                COALESCE(operation.transport_ack_evidence, $3::jsonb),
              evidence = COALESCE(operation.evidence, '{}'::jsonb)
                || JSONB_BUILD_OBJECT(
                     'transportAcknowledgement',
                     $3::jsonb
                   ),
              last_error = CASE
                WHEN operation.status IN (
                  'rejected',
                  'needs_review',
                  'not_dispatched'
                )
                  THEN
                    'contradictory transport acknowledgement arrived after a negative or ambiguous batch outcome'
                ELSE NULL
              END,
              terminal_at = CASE
                WHEN operation.status IN (
                  'rejected',
                  'needs_review',
                  'not_dispatched'
                )
                  THEN COALESCE(operation.terminal_at, clock_timestamp())
                ELSE NULL
              END,
              updated_at = clock_timestamp()
         FROM candidate
        WHERE operation.id = candidate.id
        RETURNING operation.*
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = CASE
                WHEN operation_write.status = 'needs_review'
                  THEN 'needs_review'
                ELSE 'waiting_external'
              END,
              last_error = CASE
                WHEN operation_write.status = 'needs_review'
                  THEN
                    'contradictory transport acknowledgement arrived after a negative or ambiguous batch outcome'
                ELSE NULL
              END,
              updated_at = clock_timestamp()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT operation_write.*,
            'recorded'::text AS observation_disposition
       FROM operation_write
     UNION ALL
     SELECT existing.*,
            CASE
              WHEN existing.status IN (
                'transport_acknowledged',
                'acknowledged'
              )
                THEN 'duplicate'
              ELSE 'ignored_stale'
            END::text AS observation_disposition
       FROM case_vendor_hold_operations AS existing
      WHERE existing.id = $1
        AND existing.rithmic_batch_id = $2
        AND NOT EXISTS (SELECT 1 FROM operation_write)
     LIMIT 1`,
    [operationId, batchId, evidence],
  )
  const row = rows[0]
  if (!row) return null
  return {
    disposition: row.observation_disposition,
    operation: operationFromRow(row),
  }
}

export async function observeCaseVendorHoldOperation(input: {
  operationId: string
  batchId: string
  outcome: CaseVendorHoldObservationOutcome
  error?: string | null
  evidence?: Record<string, unknown> | null
}): Promise<ObserveCaseVendorHoldOperationResult | null> {
  if (
    !['acknowledged', 'rejected', 'needs_review'].includes(input.outcome)
  ) {
    throw new Error('invalid case vendor hold observation outcome')
  }
  if (input.outcome === 'acknowledged') {
    if (input.error != null) {
      throw new Error('acknowledged transport cannot include an error')
    }
    return recordCaseVendorHoldTransportAcknowledgement(input)
  }
  return reduceCaseVendorHoldOperation({
    ...input,
    observedState: 'unknown',
    controlObservationId: null,
    postAckWorkerId: null,
    postAckClaimToken: null,
  })
}

export interface ClaimAndBindCaseVendorHoldPostAckProbeInput {
  operationId: string
  batchId: string
  workerId: string
  claimToken: string
  leaseMs: number
  probeNonce: string
}

export interface ListCaseVendorHoldPostAckCandidatesInput {
  vendor?: string

  workerId?: string
  claimToken?: string
  limit?: number
}

export async function listCaseVendorHoldPostAckCandidates(
  input: ListCaseVendorHoldPostAckCandidatesInput = {},
): Promise<CaseVendorHoldOperation[]> {
  if ((input.workerId == null) !== (input.claimToken == null)) {
    throw new Error('workerId and claimToken must be supplied together')
  }
  const workerId =
    input.workerId == null
      ? null
      : requiredText(input.workerId, 'workerId', 200)
  const claimToken =
    input.claimToken == null
      ? null
      : requiredText(input.claimToken, 'claimToken', 200)
  const vendor =
    input.vendor == null
      ? null
      : requiredText(input.vendor, 'vendor', 40).toLowerCase()
  const limit = Math.min(
    safePositiveInt(input.limit ?? 100, 'limit'),
    200,
  )
  const { rows } = await sql.query<OperationRow>(
    `SELECT operation.*
       FROM case_vendor_hold_operations AS operation
       JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
       JOIN rithmic_batch_queue AS transport_batch
         ON transport_batch.id = operation.rithmic_batch_id
       JOIN rithmic_outgoing_files AS transport_file
         ON transport_file.id = operation.rithmic_outgoing_file_id
      WHERE operation.status = 'transport_acknowledged'
        AND operation.transport_acknowledged_at IS NOT NULL
        AND operation.post_ack_control_observation_id IS NULL
        AND ($1::text IS NULL OR hold.vendor = $1)
        AND (
          operation.worker_id IS NULL
          OR operation.worker_lease_expires_at <= clock_timestamp()
          OR (
            $2::text IS NOT NULL
            AND operation.worker_id = $2
            AND operation.worker_claim_token = $3
            AND operation.worker_lease_expires_at > clock_timestamp()
          )
        )
        AND transport_batch.status = 'completed'
        AND transport_batch.op_type = 'set_liq_only'
        AND transport_batch.user_id = hold.case_user_id
        AND transport_batch.account_id = hold.local_account_id
        AND transport_batch.submitted_filename = operation.filename
        AND transport_batch.payload_json ->> 'filename' = operation.filename
        AND transport_batch.payload_json ->> 'adminOp' = 'set_liq_only'
        AND transport_batch.payload_json ->> 'releaseCapability' =
              'case_control_write'
        AND transport_batch.payload_json ->> 'caseVendorHoldOperationId' =
              operation.id
        AND transport_batch.payload_json ->> 'caseVendorDirection' =
              operation.direction
        AND transport_batch.payload_json ->> 'caseControlIbId' =
              operation.control_ib_id
        AND transport_batch.payload_json ->> 'caseControlExternalAccountId' =
              hold.vendor_resource_id
        AND transport_batch.payload_json ->> 'externalAccountId' =
              hold.vendor_resource_id
        AND transport_batch.payload_json ->> 'caseControlEnabled' =
              CASE
                WHEN operation.direction = 'apply_hold' THEN 'true'
                ELSE 'false'
              END
        AND transport_file.filename = operation.filename
        AND transport_file.sftp_path = operation.expected_sftp_path
        AND transport_file.row_count = 1
        AND transport_file.ack_state = 'processed'
        AND transport_file.content_sha256 ~ '^[0-9a-f]{64}$'
        AND transport_batch.payload_json ->> 'csvSha256' =
              transport_file.content_sha256
      ORDER BY operation.transport_acknowledged_at ASC, operation.id ASC
      LIMIT $4`,
    [vendor, workerId, claimToken, limit],
  )
  return rows.map(operationFromRow)
}

export async function claimAndBindCaseVendorHoldPostAckProbe(
  input: ClaimAndBindCaseVendorHoldPostAckProbeInput,
): Promise<CaseVendorHoldOperation | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const workerId = requiredText(input.workerId, 'workerId', 200)
  const claimToken = requiredText(input.claimToken, 'claimToken', 200)
  const leaseMs = safePositiveInt(input.leaseMs, 'leaseMs')
  if (leaseMs < 1_000 || leaseMs > 3_600_000) {
    throw new Error('leaseMs must be between 1000 and 3600000')
  }
  const probeNonce = requiredText(input.probeNonce, 'probeNonce', 128)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(probeNonce)) {
    throw new Error('probeNonce must be 32-128 base64url characters')
  }
  const bindingIdentity = tradeseaControlBindingIdentityFromEnvironment()

  const { rows } = await sql.query<OperationRow>(
    `WITH eligible AS MATERIALIZED (
       SELECT operation.id,
              (
                operation.worker_id = $3
                AND operation.worker_claim_token = $4
                AND operation.worker_lease_expires_at > clock_timestamp()
              ) AS exact_active_retry
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
        WHERE operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND operation.status = 'transport_acknowledged'
          AND operation.transport_acknowledged_at IS NOT NULL
          AND operation.post_ack_control_observation_id IS NULL
          AND operation.control_probe_nonce IS NOT NULL
          AND operation.control_target_attestation_sha256 IS NOT NULL
          AND operation.control_mutation_target_attestation_sha256 IS NOT NULL
          AND operation.control_environment_id IS NOT NULL
          AND operation.control_source_endpoint_id IS NOT NULL
          AND operation.control_ib_id IS NOT NULL
          AND operation.control_mutation_target_attestation_sha256 = $7
          AND operation.control_environment_id = $8
          AND operation.control_source_endpoint_id = $9
          AND operation.control_ib_id = $10
          AND hold.vendor = 'tradesea'
          AND (
            (
              operation.worker_id = $3
              AND operation.worker_claim_token = $4
              AND operation.worker_lease_expires_at > clock_timestamp()
              AND (
                operation.post_ack_probe_nonce IS NULL
                OR operation.post_ack_probe_nonce = $6
              )
            )
            OR
            (
              (
                operation.worker_id IS NULL
                OR operation.worker_lease_expires_at <= clock_timestamp()
              )
              AND operation.post_ack_probe_nonce IS DISTINCT FROM $6
              AND NOT ($6 = ANY(operation.retired_probe_nonces))
              AND NOT EXISTS (
                SELECT 1
                  FROM tradesea_account_control_observations AS old_control
                 WHERE old_control.bound_operation_id = operation.id
                   AND old_control.probe_nonce = $6
              )
            )
          )
        FOR UPDATE OF operation
     )
     UPDATE case_vendor_hold_operations AS operation
        SET worker_id = $3,
            worker_claim_token = $4,
            worker_lease_expires_at =
              clock_timestamp()
                + ($5::bigint * INTERVAL '1 millisecond'),
            retired_probe_nonces = CASE
              WHEN NOT eligible.exact_active_retry
                AND operation.post_ack_probe_nonce IS NOT NULL
                AND NOT (
                  operation.post_ack_probe_nonce = ANY(
                    operation.retired_probe_nonces
                  )
                )
                THEN ARRAY_APPEND(
                  operation.retired_probe_nonces,
                  operation.post_ack_probe_nonce
                )
              ELSE operation.retired_probe_nonces
            END,
            post_ack_probe_nonce = CASE
              WHEN eligible.exact_active_retry
                THEN COALESCE(operation.post_ack_probe_nonce, $6)
              ELSE $6
            END,
            post_ack_probe_bound_at = CASE
              WHEN eligible.exact_active_retry
                THEN COALESCE(
                  operation.post_ack_probe_bound_at,
                  clock_timestamp()
                )
              ELSE clock_timestamp()
            END,
            updated_at = clock_timestamp()
       FROM eligible
      WHERE operation.id = eligible.id
      RETURNING operation.*`,
    [
      operationId,
      batchId,
      workerId,
      claimToken,
      leaseMs,
      probeNonce,
      bindingIdentity.mutationTargetAttestationSha256,
      bindingIdentity.environmentId,
      bindingIdentity.sourceEndpointId,
      bindingIdentity.ibId,
    ],
  )
  return rows[0] ? operationFromRow(rows[0]) : null
}

export async function settleCaseVendorHoldPostAckObservation(input: {
  operationId: string
  batchId: string
  workerId: string
  claimToken: string
  controlObservationId: string | number
  evidence?: Record<string, unknown> | null
}): Promise<ObserveCaseVendorHoldOperationResult | null> {
  const controlObservationId = safePositiveInt(
    input.controlObservationId,
    'controlObservationId',
  )
  const verifiedControl =
    await getVerifiedTradeseaControlObservationById(controlObservationId)
  if (!verifiedControl) {
    throw new Error('signed TradeSea post-ack control observation was not found')
  }
  return reduceCaseVendorHoldOperation({
    operationId: input.operationId,
    batchId: input.batchId,
    outcome: 'acknowledged',
    observedState: verifiedControl.fcmLiquidatingOnly ? 'held' : 'released',
    error: null,
    evidence: input.evidence,
    controlObservationId,
    postAckWorkerId: input.workerId,
    postAckClaimToken: input.claimToken,
  })
}

async function reduceCaseVendorHoldOperation(
  input: ReduceCaseVendorHoldOperationInput,
): Promise<ObserveCaseVendorHoldOperationResult | null> {
  const operationId = requiredText(input.operationId, 'operationId', 80)
  const batchId = requiredText(input.batchId, 'batchId', 80)
  const observedState = input.observedState
  const error =
    input.error == null ? null : String(input.error).trim().slice(0, 1000) || null
  const evidence = JSON.stringify(input.evidence ?? {})
  const controlObservationId =
    input.controlObservationId == null
      ? null
      : safePositiveInt(input.controlObservationId, 'controlObservationId')
  const postAckWorkerId =
    input.postAckWorkerId == null
      ? null
      : requiredText(input.postAckWorkerId, 'postAckWorkerId', 200)
  const postAckClaimToken =
    input.postAckClaimToken == null
      ? null
      : requiredText(input.postAckClaimToken, 'postAckClaimToken', 200)
  const currentBindingIdentity =
    input.outcome === 'acknowledged'
      ? tradeseaControlBindingIdentityFromEnvironment()
      : null
  if (
    input.outcome === 'acknowledged'
    && (
      !['held', 'released'].includes(observedState)
      || controlObservationId == null
      || postAckWorkerId == null
      || postAckClaimToken == null
    )
  ) {
    throw new Error(
      'acknowledged state reduction requires signed post-ack proof and an exact worker claim',
    )
  }
  if (
    input.outcome !== 'acknowledged'
    && (
      observedState !== 'unknown'
      || controlObservationId != null
      || postAckWorkerId != null
      || postAckClaimToken != null
    )
  ) {
    throw new Error(
      'non-acknowledged reductions cannot claim or bind vendor state',
    )
  }

  const { rows } = await sql.query<OperationRow & {
    observation_disposition: ObserveCaseVendorHoldOperationResult['disposition']
  }>(
    `WITH acknowledged_transport AS MATERIALIZED (
       SELECT operation.id AS operation_id,
              operation.hold_id,
              transport_batch.id AS batch_id,
              transport_file.id AS outgoing_file_id
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         JOIN rithmic_batch_queue AS transport_batch
           ON transport_batch.id = operation.rithmic_batch_id
         JOIN rithmic_outgoing_files AS transport_file
           ON transport_file.id = operation.rithmic_outgoing_file_id
        WHERE $3 = 'acknowledged'
          AND operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND operation.status = 'transport_acknowledged'
          AND transport_batch.status = 'completed'
          AND transport_batch.op_type = 'set_liq_only'
          AND transport_batch.user_id = hold.case_user_id
          AND transport_batch.account_id = hold.local_account_id
          AND transport_batch.submitted_filename = operation.filename
          AND transport_batch.payload_json ->> 'filename' =
                operation.filename
          AND transport_batch.payload_json ->> 'adminOp' =
                'set_liq_only'
          AND transport_batch.payload_json ->> 'releaseCapability' =
                'case_control_write'
          AND transport_batch.payload_json ->>
                'caseVendorHoldOperationId' = operation.id
          AND transport_batch.payload_json ->> 'caseVendorDirection' =
                operation.direction
          AND transport_batch.payload_json ->> 'caseControlIbId' =
                operation.control_ib_id
          AND transport_batch.payload_json ->>
                'caseControlExternalAccountId' = hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'externalAccountId' =
                hold.vendor_resource_id
          AND transport_batch.payload_json ->> 'caseControlEnabled' =
                CASE
                  WHEN operation.direction = 'apply_hold' THEN 'true'
                  ELSE 'false'
                END
          AND transport_file.id = operation.rithmic_outgoing_file_id
          AND transport_file.filename = operation.filename
          AND transport_file.sftp_path = operation.expected_sftp_path
          AND transport_file.row_count = 1
          AND transport_file.ack_state = 'processed'
          AND transport_file.content_sha256 ~ '^[0-9a-f]{64}$'
          AND transport_batch.payload_json ->> 'csvSha256' =
                transport_file.content_sha256
        FOR UPDATE OF operation, hold, transport_batch, transport_file
     ),
     candidate AS MATERIALIZED (
       SELECT operation.*,
              hold.desired_state,
              hold.desired_generation,
              hold.desired_unfreeze_token,
              hold.version AS hold_version,
              (
                operation.operation_generation = hold.desired_generation
                AND operation.operation_unfreeze_token
                      IS NOT DISTINCT FROM hold.desired_unfreeze_token
                AND operation.direction = CASE
                      WHEN hold.desired_state = 'held'
                        THEN 'apply_hold'
                      ELSE 'release_hold'
                    END
              ) AS still_current,
              (
                hold.resource_kind = 'user'
                OR (
                  hold.resource_kind = 'account'
                  AND account.id = hold.local_account_id
                  AND account.user_id = hold.case_user_id
                  AND BTRIM(account.external_account_id)
                        = BTRIM(hold.vendor_resource_id)
                  AND hold.vendor = 'tradesea'
                  AND ${
                    storedAccountAttributionSql('account').validTradeseaTarget
                  }
                )
              ) AS identity_current,
              CASE
                WHEN operation.direction = 'apply_hold'
                  AND $4 = 'held'
                  AND operation.pre_dispatch_observed_state = 'released'
                  THEN 'case_asserted'
                WHEN operation.direction = 'apply_hold'
                  AND $4 = 'held'
                  THEN 'unknown'
                WHEN operation.direction = 'apply_hold'
                  THEN 'none'
                WHEN $4 = 'released'
                  THEN 'none'
                ELSE hold.ownership_state
              END::text AS resulting_ownership_state,
              (
                (
                  operation.direction = 'apply_hold'
                  AND $4 = 'held'
                )
                OR
                (
                  operation.direction = 'release_hold'
                  AND $4 = 'released'
                )
              ) AS state_matches_direction,
              CASE
                WHEN control.id IS NULL THEN NULL
                ELSE JSONB_BUILD_OBJECT(
                  'postAckControlObservationId', control.id::text,
                  'purpose', control.purpose,
                  'sourceKind', control.source_kind,
                  'sourceEventId', control.source_event_id,
                  'producerInstanceId', control.producer_instance_id,
                  'producerBuildSha', control.producer_build_sha,
                  'sourcePayloadSha256', control.source_payload_sha256,
                  'envelopeSha256', control.envelope_sha256,
                  'producerKeyId', control.producer_key_id,
                  'sourceObservedAt', control.source_observed_at,
                  'fcmLiquidatingOnly', control.fcm_liquidating_only,
                  'ibLiquidatingOnly', control.ib_liquidating_only,
                  'traderLiquidatingOnly', control.trader_liquidating_only,
                  'effectiveLiquidatingOnly',
                    control.effective_liquidating_only
                )
              END AS post_ack_control_evidence
         FROM case_vendor_hold_operations AS operation
         JOIN case_vendor_holds AS hold ON hold.id = operation.hold_id
         LEFT JOIN tradesea_account_control_observations AS control
           ON control.id = $7
         LEFT JOIN accounts AS account
           ON account.id = hold.local_account_id
         LEFT JOIN acknowledged_transport AS transport
           ON transport.operation_id = operation.id
          AND transport.hold_id = operation.hold_id
          AND transport.batch_id = operation.rithmic_batch_id
          AND transport.outgoing_file_id =
                operation.rithmic_outgoing_file_id
        WHERE operation.id = $1
          AND operation.rithmic_batch_id = $2
          AND (
            (
              $3 <> 'acknowledged'
              AND operation.status IN (
                'batch_reserved',
                'submitted',
                'unknown_outcome',
                'needs_review'
              )
            )
            OR (
              $3 = 'acknowledged'
              AND transport.operation_id = operation.id
              AND operation.status = 'transport_acknowledged'
              AND operation.transport_acknowledged_at IS NOT NULL
              AND operation.worker_id = $8
              AND operation.worker_claim_token = $9
              AND operation.worker_lease_expires_at > clock_timestamp()
              AND operation.post_ack_control_observation_id IS NULL
              AND operation.control_mutation_target_attestation_sha256 = $10
              AND operation.control_environment_id = $11
              AND operation.control_source_endpoint_id = $12
              AND operation.control_ib_id = $13
              AND control.id = $7
              AND control.schema_version = 1
              AND control.source_kind =
                    'rithmic_protocol_current_state_v1'
              AND control.purpose = 'case_hold_post_ack'
              AND control.bound_operation_id = operation.id
              AND control.probe_nonce = operation.post_ack_probe_nonce
              AND control.target_attestation_sha256 =
                    operation.control_target_attestation_sha256
              AND control.environment_id =
                    operation.control_environment_id
              AND control.source_endpoint_id =
                    operation.control_source_endpoint_id
              AND control.ib_id = operation.control_ib_id
              AND control.external_account_id = hold.vendor_resource_id
              AND control.source_observed_at >=
                    operation.transport_acknowledged_at
              AND control.source_observed_at >=
                    operation.post_ack_probe_bound_at
              AND control.received_at >=
                    operation.post_ack_probe_bound_at
              AND control.source_observed_at >=
                    clock_timestamp() - INTERVAL '60 seconds'
              AND control.source_observed_at <=
                    clock_timestamp() + INTERVAL '5 seconds'
              AND control.received_at >=
                    clock_timestamp() - INTERVAL '30 seconds'
              AND control.received_at <=
                    clock_timestamp() + INTERVAL '1 second'
              AND control.source_observed_at <=
                    control.received_at + INTERVAL '30 seconds'
              AND (
                (
                  control.fcm_liquidating_only = TRUE
                  AND $4 = 'held'
                )
                OR
                (
                  control.fcm_liquidating_only = FALSE
                  AND $4 = 'released'
                )
              )
            )
          )
        FOR UPDATE OF operation, hold
     ),
     operation_write AS MATERIALIZED (
       UPDATE case_vendor_hold_operations AS operation
          SET status = CASE
                WHEN $3 = 'acknowledged'
                  AND NOT candidate.state_matches_direction
                  THEN 'needs_review'
                ELSE $3
              END,
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              post_ack_control_observation_id = CASE
                WHEN $3 = 'acknowledged' THEN $7
                ELSE operation.post_ack_control_observation_id
              END,
              observed_state = CASE
                WHEN $3 = 'acknowledged' THEN $4
                ELSE operation.observed_state
              END,
              ownership_state = CASE
                WHEN $3 = 'acknowledged'
                  THEN candidate.resulting_ownership_state
                ELSE operation.ownership_state
              END,
              evidence = COALESCE(operation.evidence, '{}'::jsonb)
                || $6::jsonb
                || COALESCE(
                     candidate.post_ack_control_evidence,
                     '{}'::jsonb
                   ),
              last_error = CASE
                WHEN $3 = 'acknowledged'
                  AND NOT candidate.state_matches_direction
                  THEN
                    'signed post-ack vendor state contradicts the dispatched case-control direction'
                WHEN $3 = 'acknowledged' THEN NULL
                ELSE COALESCE($5, $3)
              END,
              terminal_at = clock_timestamp(),
              updated_at = clock_timestamp()
         FROM candidate
        WHERE operation.id = candidate.id
        RETURNING operation.*,
                  candidate.still_current,
                  candidate.identity_current,
                  candidate.resulting_ownership_state,
                  candidate.state_matches_direction
     ),
     hold_write AS MATERIALIZED (
       UPDATE case_vendor_holds AS hold
          SET observed_state = CASE
                WHEN $3 = 'acknowledged' THEN $4
                ELSE hold.observed_state
              END,
              ownership_state = CASE
                WHEN $3 = 'acknowledged'
                  THEN operation_write.resulting_ownership_state
                ELSE hold.ownership_state
              END,
              automation_state = CASE
                WHEN NOT operation_write.identity_current
                  THEN 'needs_review'
                WHEN $3 = 'acknowledged'
                  AND NOT operation_write.state_matches_direction
                  THEN 'needs_review'
                WHEN $3 = 'needs_review' THEN 'needs_review'
                WHEN $3 = 'rejected'
                  AND operation_write.still_current
                  THEN 'ready'
                WHEN $3 = 'rejected'
                  THEN hold.automation_state
                WHEN hold.desired_state = $4
                  AND (
                    hold.desired_state = 'held'
                    OR (
                      hold.desired_state = 'released'
                      AND operation_write.resulting_ownership_state = 'none'
                    )
                  )
                  THEN 'settled'
                ELSE 'ready'
              END,
              last_error = CASE
                WHEN NOT operation_write.identity_current
                  THEN 'local account identity changed after dispatch; vendor truth recorded but automation requires review'
                WHEN $3 = 'acknowledged'
                  AND NOT operation_write.state_matches_direction
                  THEN 'signed post-ack vendor state contradicts the dispatched case-control direction'
                WHEN $3 = 'needs_review' THEN COALESCE($5, 'vendor row outcome needs review')
                WHEN $3 = 'rejected'
                  AND operation_write.still_current
                  THEN COALESCE($5, 'vendor rejected the whole file')
                WHEN $3 = 'rejected'
                  THEN hold.last_error
                WHEN $3 = 'acknowledged'
                  AND operation_write.still_current
                  AND hold.desired_state = 'held'
                  AND operation_write.resulting_ownership_state <> 'case_asserted'
                  THEN 'vendor hold is confirmed but pre-dispatch evidence cannot prove this case owns it; automatic release is disabled'
                WHEN NOT operation_write.still_current
                  AND NOT (
                    hold.desired_state = $4
                    AND (
                      (
                        hold.desired_state = 'held'
                        AND operation_write.resulting_ownership_state = 'case_asserted'
                      )
                      OR (
                        hold.desired_state = 'released'
                        AND operation_write.resulting_ownership_state = 'none'
                      )
                    )
                  )
                  THEN 'stale vendor completion requires current-generation compensation'
                ELSE NULL
              END,
              version = hold.version + CASE
                WHEN NOT operation_write.identity_current
                  OR $3 IN ('acknowledged', 'needs_review')
                  OR operation_write.still_current
                  THEN 1
                ELSE 0
              END,
              updated_at = NOW()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.*,
                  operation_write.still_current,
                  operation_write.identity_current
     ),
     compensation_candidates AS MATERIALIZED (
       SELECT hold_write.*,
              CASE
                WHEN hold_write.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END::text AS direction,
              JSON_BUILD_ARRAY(
                hold_write.vendor,
                hold_write.resource_kind,
                hold_write.vendor_resource_id,
                hold_write.desired_generation,
                hold_write.desired_state,
                hold_write.desired_unfreeze_token
              )::text AS logical_key
         FROM hold_write
         JOIN users AS owner ON owner.id = hold_write.case_user_id
        WHERE hold_write.automation_state = 'ready'
          AND owner.case_frozen_at IS NOT NULL
          AND owner.case_vendor_generation = hold_write.desired_generation
          AND owner.case_unfreeze_token
                IS NOT DISTINCT FROM hold_write.desired_unfreeze_token
          AND NOT (
            hold_write.desired_state = 'held'
            AND hold_write.observed_state = 'held'
            AND hold_write.ownership_state = 'case_asserted'
          )
          AND NOT (
            hold_write.desired_state = 'released'
            AND hold_write.observed_state = 'released'
            AND hold_write.ownership_state = 'none'
          )
          AND (
            hold_write.desired_state = 'held'
            OR hold_write.ownership_state = 'case_asserted'
          )
     ),
     compensation_insert AS (
       INSERT INTO case_vendor_hold_operations (
         id,
         hold_id,
         logical_key,
         attempt_number,
         direction,
         operation_generation,
         operation_unfreeze_token,
         expected_hold_version,
         status
       )
       SELECT 'cvho_' || MD5(candidate.logical_key || '|1'),
              candidate.id,
              candidate.logical_key,
              1,
              candidate.direction,
              candidate.desired_generation,
              candidate.desired_unfreeze_token,
              candidate.version,
              'reserved'
         FROM compensation_candidates AS candidate
       ON CONFLICT (logical_key, attempt_number) DO NOTHING
       RETURNING id
     ),
     successor_refresh AS (
       UPDATE case_vendor_hold_operations AS successor
          SET status = CASE
                WHEN hold_write.automation_state = 'settled'
                  THEN 'superseded'
                ELSE 'reserved'
              END,
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              expected_hold_version = hold_write.version,
              last_error = CASE
                WHEN hold_write.automation_state = 'settled'
                  THEN 'current desired vendor state was already proven by another acknowledgement'
                ELSE successor.last_error
              END,
              terminal_at = CASE
                WHEN hold_write.automation_state = 'settled'
                  THEN COALESCE(successor.terminal_at, NOW())
                ELSE successor.terminal_at
              END,
              updated_at = NOW()
         FROM hold_write
        WHERE successor.hold_id = hold_write.id
          AND successor.id <> $1
          AND successor.status IN ('reserved', 'dispatch_claimed')
          AND successor.operation_generation = hold_write.desired_generation
          AND successor.operation_unfreeze_token
                IS NOT DISTINCT FROM hold_write.desired_unfreeze_token
          AND successor.direction = CASE
                WHEN hold_write.desired_state = 'held'
                  THEN 'apply_hold'
                ELSE 'release_hold'
              END
          AND (
            $3 IN ('acknowledged', 'needs_review')
            OR hold_write.still_current
            OR NOT hold_write.identity_current
          )
        RETURNING successor.id
     ),
     conflicting_duplicate AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'needs_review',
              last_error =
                'conflicting duplicate acknowledgement evidence for one immutable batch',
              updated_at = NOW()
         FROM case_vendor_hold_operations AS existing
        WHERE existing.hold_id = hold.id
          AND existing.id = $1
          AND existing.rithmic_batch_id = $2
          AND existing.status = 'acknowledged'
          AND $3 = 'acknowledged'
          AND NOT EXISTS (SELECT 1 FROM operation_write)
          AND (
            existing.post_ack_control_observation_id IS DISTINCT FROM $7
            OR existing.observed_state IS DISTINCT FROM $4
            OR existing.ownership_state IS DISTINCT FROM CASE
              WHEN existing.direction = 'apply_hold'
                AND existing.pre_dispatch_observed_state = 'released'
                THEN 'case_asserted'
              WHEN existing.direction = 'apply_hold'
                THEN 'unknown'
              ELSE 'none'
            END
          )
        RETURNING hold.id
     )
     SELECT operation_write.*,
            CASE
              WHEN hold_write.still_current THEN 'recorded'
              ELSE 'desired_advanced'
            END::text AS observation_disposition
       FROM operation_write
       JOIN hold_write ON hold_write.id = operation_write.hold_id
     UNION ALL
     SELECT existing.*,
            NULL::boolean AS still_current,
            NULL::boolean AS identity_current,
            NULL::text AS resulting_ownership_state,
            NULL::boolean AS state_matches_direction,
            CASE
              WHEN EXISTS (SELECT 1 FROM conflicting_duplicate)
                THEN 'conflicting_duplicate'
              WHEN existing.status = $3 THEN 'duplicate'
              ELSE 'ignored_stale'
            END::text AS observation_disposition
       FROM case_vendor_hold_operations AS existing
      WHERE existing.id = $1
        AND existing.rithmic_batch_id = $2
        AND NOT EXISTS (SELECT 1 FROM operation_write)
        AND (
          $3 <> 'acknowledged'
          OR existing.status <> 'transport_acknowledged'
          OR EXISTS (
            SELECT 1
              FROM acknowledged_transport AS transport
             WHERE transport.operation_id = existing.id
               AND transport.hold_id = existing.hold_id
               AND transport.batch_id = existing.rithmic_batch_id
               AND transport.outgoing_file_id =
                     existing.rithmic_outgoing_file_id
          )
        )
     LIMIT 1`,
    [
      operationId,
      batchId,
      input.outcome,
      observedState,
      error,
      evidence,
      controlObservationId,
      postAckWorkerId,
      postAckClaimToken,
      currentBindingIdentity?.mutationTargetAttestationSha256 ?? null,
      currentBindingIdentity?.environmentId ?? null,
      currentBindingIdentity?.sourceEndpointId ?? null,
      currentBindingIdentity?.ibId ?? null,
    ],
  )

  const row = rows[0]
  if (!row) return null
  return {
    disposition: row.observation_disposition,
    operation: operationFromRow(row),
  }
}

export async function quarantineExpiredCaseVendorHoldBatchReservations(
  olderThanMs: number,
): Promise<number> {
  const ageMs = safePositiveInt(olderThanMs, 'olderThanMs')
  if (ageMs < 1_000) throw new Error('olderThanMs must be at least 1000')
  const { rows } = await sql.query<{ count: string | number }>(
    `WITH expired AS MATERIALIZED (
       SELECT operation.id
         FROM case_vendor_hold_operations AS operation
        WHERE operation.status = 'batch_reserved'
          AND operation.worker_lease_expires_at <= NOW()
          AND operation.batch_reserved_at
                <= NOW() - ($1::bigint * INTERVAL '1 millisecond')
        FOR UPDATE SKIP LOCKED
     ),
     operation_write AS (
       UPDATE case_vendor_hold_operations AS operation
          SET status = 'unknown_outcome',
              worker_id = NULL,
              worker_claim_token = NULL,
              worker_lease_expires_at = NULL,
              last_error =
                'worker lease expired after durable batch reservation; reconcile transport evidence before any retry',
              terminal_at = NOW(),
              updated_at = NOW()
         FROM expired
        WHERE operation.id = expired.id
        RETURNING operation.hold_id
     ),
     hold_write AS (
       UPDATE case_vendor_holds AS hold
          SET automation_state = 'needs_review',
              last_error =
                'batch-reserved case operation has an unknown dispatch outcome',
              updated_at = NOW()
         FROM operation_write
        WHERE hold.id = operation_write.hold_id
        RETURNING hold.id
     )
     SELECT COUNT(*)::bigint AS count FROM operation_write`,
    [ageMs],
  )
  return safePositiveInt(rows[0]?.count ?? 0, 'count', true)
}
