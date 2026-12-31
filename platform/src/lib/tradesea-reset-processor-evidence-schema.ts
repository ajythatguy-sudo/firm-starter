export const TRADESEA_RESET_PROCESSOR_EVIDENCE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS tradesea_reset_processor_candidates (
    id                         VARCHAR(72) PRIMARY KEY,
    candidate_sha256           CHAR(64) NOT NULL,
    normalized_observation_id  VARCHAR(100) NOT NULL,
    processor_environment      VARCHAR(10) NOT NULL,
    source                     VARCHAR(30) NOT NULL,
    source_event_id            VARCHAR(150) NOT NULL,
    event_type                 VARCHAR(80) NOT NULL,
    transaction_id             VARCHAR(64) NOT NULL,
    parent_transaction_id      VARCHAR(64) NOT NULL,
    merchant_reference_id      VARCHAR(20) NOT NULL,
    transaction_type           VARCHAR(40) NOT NULL,
    transaction_status         VARCHAR(60) NOT NULL,
    amount_cents               INTEGER NOT NULL,
    currency                   VARCHAR(10) NOT NULL,
    payload_sha256             CHAR(64) NOT NULL,
    evidence_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_observed_at         TIMESTAMPTZ NOT NULL,
    received_at                TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT uq_tradesea_reset_processor_candidate_digest
      UNIQUE (candidate_sha256),
    CONSTRAINT ck_tradesea_reset_processor_candidate_id CHECK (
      candidate_sha256 ~ '^[0-9a-f]{64}$'
      AND id = 'ancand_' || BTRIM(candidate_sha256)
      AND normalized_observation_id ~ '^anobs_[0-9a-f]{64}$'
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_environment CHECK (
      processor_environment IN ('sandbox', 'production')
      AND source_event_id LIKE processor_environment || ':%'
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_source CHECK (
      source IN ('authnet_webhook', 'authnet_reporting')
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_reference CHECK (
      merchant_reference_id ~ '^tsrr[0-9a-f]{16}$'
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_transaction CHECK (
      transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND (
        (
          transaction_type = 'refundTransaction'
          AND transaction_status = 'refundSettledSuccessfully'
          AND transaction_id <> parent_transaction_id
          AND (
            (
              source = 'authnet_webhook'
              AND event_type =
                    'net.authorize.payment.refund.created'
            )
            OR (
              source = 'authnet_reporting'
              AND event_type = 'authnet.reporting.refund.settled'
            )
          )
        )
        OR (
          transaction_type = 'voidTransaction'
          AND transaction_status = 'voided'
          AND transaction_id = parent_transaction_id
          AND source = 'authnet_webhook'
          AND event_type = 'net.authorize.payment.void.created'
        )
      )
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_amount CHECK (
      amount_cents > 0
      AND currency = 'usd'
    ),
    CONSTRAINT ck_tradesea_reset_processor_candidate_payload CHECK (
      payload_sha256 ~ '^[0-9a-f]{64}$'
      AND evidence_json = '{}'::jsonb
    )
  );

  ALTER TABLE tradesea_reset_processor_candidates
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_candidates_candidate_sha256_key,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_candidate_digest,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_id,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_environment,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_source,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_reference,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_transaction,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_amount,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_candidate_payload,
    ADD CONSTRAINT uq_tradesea_reset_processor_candidate_digest
      UNIQUE (candidate_sha256),
    ADD CONSTRAINT ck_tradesea_reset_processor_candidate_id CHECK (
      candidate_sha256 ~ '^[0-9a-f]{64}$'
      AND id = 'ancand_' || BTRIM(candidate_sha256)
      AND normalized_observation_id ~ '^anobs_[0-9a-f]{64}$'
    ),
    ADD CONSTRAINT
      ck_tradesea_reset_processor_candidate_environment CHECK (
      processor_environment IN ('sandbox', 'production')
      AND source_event_id LIKE processor_environment || ':%'
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_candidate_source CHECK (
      source IN ('authnet_webhook', 'authnet_reporting')
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_candidate_reference CHECK (
      merchant_reference_id ~ '^tsrr[0-9a-f]{16}$'
    ),
    ADD CONSTRAINT
      ck_tradesea_reset_processor_candidate_transaction CHECK (
      transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND (
        (
          transaction_type = 'refundTransaction'
          AND transaction_status = 'refundSettledSuccessfully'
          AND transaction_id <> parent_transaction_id
          AND (
            (
              source = 'authnet_webhook'
              AND event_type =
                    'net.authorize.payment.refund.created'
            )
            OR (
              source = 'authnet_reporting'
              AND event_type = 'authnet.reporting.refund.settled'
            )
          )
        )
        OR (
          transaction_type = 'voidTransaction'
          AND transaction_status = 'voided'
          AND transaction_id = parent_transaction_id
          AND source = 'authnet_webhook'
          AND event_type = 'net.authorize.payment.void.created'
        )
      )
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_candidate_amount CHECK (
      amount_cents > 0
      AND currency = 'usd'
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_candidate_payload CHECK (
      payload_sha256 ~ '^[0-9a-f]{64}$'
      AND evidence_json = '{}'::jsonb
    );

  CREATE INDEX IF NOT EXISTS
    idx_tradesea_reset_processor_candidate_source
    ON tradesea_reset_processor_candidates(
      processor_environment,
      source,
      source_event_id,
      received_at
    );
  CREATE INDEX IF NOT EXISTS
    idx_tradesea_reset_processor_candidate_transaction
    ON tradesea_reset_processor_candidates(
      processor_environment,
      source,
      transaction_id,
      received_at
    );
  CREATE INDEX IF NOT EXISTS
    idx_tradesea_reset_processor_candidate_attempt
    ON tradesea_reset_processor_candidates(
      merchant_reference_id,
      received_at
    );
  CREATE INDEX IF NOT EXISTS
    idx_tradesea_reset_processor_candidate_observation
    ON tradesea_reset_processor_candidates(normalized_observation_id);

  CREATE OR REPLACE FUNCTION
    stamp_tradesea_reset_processor_candidate()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    NEW.received_at := clock_timestamp();
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_candidates_admission
    ON tradesea_reset_processor_candidates;
  CREATE TRIGGER
    trg_tradesea_reset_processor_candidates_admission
  BEFORE INSERT
  ON tradesea_reset_processor_candidates
  FOR EACH ROW
  EXECUTE FUNCTION stamp_tradesea_reset_processor_candidate();
  ALTER TABLE tradesea_reset_processor_candidates
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_candidates_admission;

  CREATE TABLE IF NOT EXISTS
    tradesea_reset_processor_identity_claims (
      candidate_id               VARCHAR(72) PRIMARY KEY,
      normalized_observation_id  VARCHAR(100) NOT NULL,
      processor_environment      VARCHAR(10) NOT NULL,
      source                     VARCHAR(30) NOT NULL,
      source_event_id            VARCHAR(150) NOT NULL,
      transaction_id             VARCHAR(64) NOT NULL,
      claimed_at                 TIMESTAMPTZ NOT NULL
                                   DEFAULT clock_timestamp(),
      CONSTRAINT fk_tradesea_reset_processor_claim_candidate
        FOREIGN KEY (candidate_id)
        REFERENCES tradesea_reset_processor_candidates(id)
        ON DELETE RESTRICT,
      CONSTRAINT uq_tradesea_reset_processor_claim_observation
        UNIQUE (normalized_observation_id),
      CONSTRAINT
        uq_tradesea_reset_processor_claim_source
        UNIQUE (
          processor_environment,
          source,
          source_event_id
        ),
      CONSTRAINT
        uq_tradesea_reset_processor_claim_transaction
        UNIQUE (
          processor_environment,
          source,
          transaction_id
        ),
      CONSTRAINT
        ck_tradesea_reset_processor_claim_environment CHECK (
        processor_environment IN ('sandbox', 'production')
        AND source_event_id LIKE processor_environment || ':%'
      ),
      CONSTRAINT
        ck_tradesea_reset_processor_claim_source CHECK (
        source IN ('authnet_webhook', 'authnet_reporting')
      )
    );

  ALTER TABLE tradesea_reset_processor_identity_claims
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_identity_claims_candidate_id_fkey,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_claim_candidate,
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_identity_normalized_observation_id_key,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_claim_observation,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_claim_source,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_claim_transaction,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_claim_environment,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_claim_source,
    ADD CONSTRAINT fk_tradesea_reset_processor_claim_candidate
      FOREIGN KEY (candidate_id)
      REFERENCES tradesea_reset_processor_candidates(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_tradesea_reset_processor_claim_observation
      UNIQUE (normalized_observation_id),
    ADD CONSTRAINT uq_tradesea_reset_processor_claim_source
      UNIQUE (
        processor_environment,
        source,
        source_event_id
      ),
    ADD CONSTRAINT uq_tradesea_reset_processor_claim_transaction
      UNIQUE (
        processor_environment,
        source,
        transaction_id
      ),
    ADD CONSTRAINT
      ck_tradesea_reset_processor_claim_environment CHECK (
      processor_environment IN ('sandbox', 'production')
      AND source_event_id LIKE processor_environment || ':%'
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_claim_source CHECK (
      source IN ('authnet_webhook', 'authnet_reporting')
    );

  CREATE OR REPLACE FUNCTION
    enforce_tradesea_reset_processor_identity_claim()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    exact_claim BOOLEAN;
  BEGIN
    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_processor_candidates AS candidate
       WHERE candidate.id = NEW.candidate_id
         AND candidate.normalized_observation_id =
               NEW.normalized_observation_id
         AND candidate.processor_environment =
               NEW.processor_environment
         AND candidate.source = NEW.source
         AND candidate.source_event_id = NEW.source_event_id
         AND candidate.transaction_id = NEW.transaction_id
    ) INTO exact_claim;

    IF exact_claim IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea processor identity claim does not match its candidate'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_identity_claim';
    END IF;
    NEW.claimed_at := clock_timestamp();
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_identity_claims_admission
    ON tradesea_reset_processor_identity_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_identity_claims_admission
  BEFORE INSERT
  ON tradesea_reset_processor_identity_claims
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_tradesea_reset_processor_identity_claim();
  ALTER TABLE tradesea_reset_processor_identity_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_identity_claims_admission;

  CREATE TABLE IF NOT EXISTS
    tradesea_reset_processor_transaction_claims (
      processor_environment  VARCHAR(10) NOT NULL,
      transaction_id         VARCHAR(64) NOT NULL,
      parent_transaction_id  VARCHAR(64) NOT NULL,
      merchant_reference_id  VARCHAR(20) NOT NULL,
      transaction_type       VARCHAR(40) NOT NULL,
      transaction_status     VARCHAR(60) NOT NULL,
      amount_cents           INTEGER NOT NULL,
      currency               VARCHAR(10) NOT NULL,
      first_candidate_id     VARCHAR(72) NOT NULL,
      claimed_at             TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT tradesea_reset_processor_transaction_claims_pkey
        PRIMARY KEY (processor_environment, transaction_id),
      CONSTRAINT fk_tradesea_reset_processor_tx_claim_candidate
        FOREIGN KEY (first_candidate_id)
        REFERENCES tradesea_reset_processor_candidates(id)
        ON DELETE RESTRICT,
      CONSTRAINT uq_tradesea_reset_processor_tx_claim_candidate
        UNIQUE (first_candidate_id),
      CONSTRAINT ck_tradesea_reset_processor_tx_claim_environment CHECK (
        processor_environment IN ('sandbox', 'production')
      ),
      CONSTRAINT ck_tradesea_reset_processor_tx_claim_transaction CHECK (
        transaction_id ~ '^[1-9][0-9]{0,19}$'
        AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
        AND (
          (
            transaction_type = 'refundTransaction'
            AND transaction_status = 'refundSettledSuccessfully'
            AND transaction_id <> parent_transaction_id
          )
          OR (
            transaction_type = 'voidTransaction'
            AND transaction_status = 'voided'
            AND transaction_id = parent_transaction_id
          )
        )
      ),
      CONSTRAINT ck_tradesea_reset_processor_tx_claim_ownership CHECK (
        merchant_reference_id ~ '^tsrr[0-9a-f]{16}$'
        AND amount_cents > 0
        AND currency = 'usd'
      )
    );

  ALTER TABLE tradesea_reset_processor_transaction_claims
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_transaction_claims_first_candidate_id_fkey,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_tx_claim_candidate,
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_transaction_claims_first_candidate_id_key,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_tx_claim_candidate,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_tx_claim_environment,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_tx_claim_transaction,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_tx_claim_ownership,
    ADD CONSTRAINT fk_tradesea_reset_processor_tx_claim_candidate
      FOREIGN KEY (first_candidate_id)
      REFERENCES tradesea_reset_processor_candidates(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_tradesea_reset_processor_tx_claim_candidate
      UNIQUE (first_candidate_id),
    ADD CONSTRAINT ck_tradesea_reset_processor_tx_claim_environment CHECK (
      processor_environment IN ('sandbox', 'production')
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_tx_claim_transaction CHECK (
      transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND (
        (
          transaction_type = 'refundTransaction'
          AND transaction_status = 'refundSettledSuccessfully'
          AND transaction_id <> parent_transaction_id
        )
        OR (
          transaction_type = 'voidTransaction'
          AND transaction_status = 'voided'
          AND transaction_id = parent_transaction_id
        )
      )
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_tx_claim_ownership CHECK (
      merchant_reference_id ~ '^tsrr[0-9a-f]{16}$'
      AND amount_cents > 0
      AND currency = 'usd'
    );

  CREATE OR REPLACE FUNCTION
    enforce_tradesea_reset_processor_transaction_claim()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    exact_claim BOOLEAN;
  BEGIN
    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_processor_candidates AS candidate
       WHERE candidate.id = NEW.first_candidate_id
         AND candidate.processor_environment =
               NEW.processor_environment
         AND candidate.transaction_id = NEW.transaction_id
         AND candidate.parent_transaction_id =
               NEW.parent_transaction_id
         AND candidate.merchant_reference_id =
               NEW.merchant_reference_id
         AND candidate.transaction_type = NEW.transaction_type
         AND candidate.transaction_status = NEW.transaction_status
         AND candidate.amount_cents = NEW.amount_cents
         AND candidate.currency = NEW.currency
         AND EXISTS (
           SELECT 1
             FROM tradesea_reset_processor_identity_claims AS identity
            WHERE identity.candidate_id = candidate.id
         )
    ) INTO exact_claim;

    IF exact_claim IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea processor transaction claim does not match its identity owner'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_transaction_claim';
    END IF;
    NEW.claimed_at := clock_timestamp();
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_tx_claims_admission
    ON tradesea_reset_processor_transaction_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_tx_claims_admission
  BEFORE INSERT
  ON tradesea_reset_processor_transaction_claims
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_tradesea_reset_processor_transaction_claim();
  ALTER TABLE tradesea_reset_processor_transaction_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_tx_claims_admission;

  ALTER TABLE tradesea_reset_processor_observations
    ADD COLUMN IF NOT EXISTS processor_environment VARCHAR(10),
    ADD COLUMN IF NOT EXISTS candidate_id VARCHAR(72);

  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1
        FROM tradesea_reset_processor_observations
       WHERE processor_environment IS NULL
          OR candidate_id IS NULL
    ) THEN
      RAISE EXCEPTION
        'legacy TradeSea processor observations require explicit candidate migration'
        USING ERRCODE = '55000';
    END IF;
  END
  $$;

  ALTER TABLE tradesea_reset_processor_observations
    ALTER COLUMN processor_environment SET NOT NULL,
    ALTER COLUMN candidate_id SET NOT NULL,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_observation_source,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_observation_candidate,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_observation_candidate,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_observation_environment,
    ADD CONSTRAINT
      uq_tradesea_reset_processor_observation_source
      UNIQUE (
        processor_environment,
        source,
        source_event_id
      ),
    ADD CONSTRAINT
      uq_tradesea_reset_processor_observation_candidate
      UNIQUE (candidate_id),
    ADD CONSTRAINT
      fk_tradesea_reset_processor_observation_candidate
      FOREIGN KEY (candidate_id)
      REFERENCES tradesea_reset_processor_candidates(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT
      ck_tradesea_reset_processor_observation_environment CHECK (
        processor_environment IN ('sandbox', 'production')
        AND source_event_id LIKE processor_environment || ':%'
      );

  DROP INDEX IF EXISTS
    uq_tradesea_reset_processor_observation_transaction;
  CREATE UNIQUE INDEX
    uq_tradesea_reset_processor_observation_transaction
    ON tradesea_reset_processor_observations(
      processor_environment,
      source,
      transaction_id
    );

  CREATE TABLE IF NOT EXISTS
    tradesea_reset_processor_candidate_outcomes (
      id                         VARCHAR(69) PRIMARY KEY,
      candidate_id               VARCHAR(72) NOT NULL,
      disposition                VARCHAR(20) NOT NULL,
      reason_code                VARCHAR(60) NOT NULL,
      matched_attempt_id         VARCHAR(20),
      matched_intent_id          VARCHAR(50),
      conflicting_candidate_id   VARCHAR(72),
      conflicting_observation_id VARCHAR(100),
      decided_at                 TIMESTAMPTZ NOT NULL
                                   DEFAULT clock_timestamp(),
      CONSTRAINT fk_tradesea_reset_processor_outcome_candidate
        FOREIGN KEY (candidate_id)
        REFERENCES tradesea_reset_processor_candidates(id)
        ON DELETE RESTRICT,
      CONSTRAINT uq_tradesea_reset_processor_outcome_candidate
        UNIQUE (candidate_id),
      CONSTRAINT
        fk_tradesea_reset_processor_outcome_conflicting_candidate
        FOREIGN KEY (conflicting_candidate_id)
        REFERENCES tradesea_reset_processor_candidates(id)
        ON DELETE RESTRICT,
      CONSTRAINT
        fk_tradesea_reset_processor_outcome_conflicting_observation
        FOREIGN KEY (conflicting_observation_id)
        REFERENCES tradesea_reset_processor_observations(id)
        ON DELETE RESTRICT,
      CONSTRAINT
        fk_tradesea_reset_processor_outcome_attempt
        FOREIGN KEY (matched_attempt_id, matched_intent_id)
        REFERENCES tradesea_reset_refund_attempts(id, intent_id)
        ON DELETE RESTRICT,
      CONSTRAINT
        ck_tradesea_reset_processor_outcome_disposition CHECK (
        (
          disposition = 'accepted'
          AND reason_code = 'exact_attempt_match'
          AND matched_attempt_id IS NOT NULL
          AND matched_intent_id IS NOT NULL
          AND conflicting_candidate_id IS NULL
          AND conflicting_observation_id IS NULL
        )
        OR (
          disposition = 'quarantined'
          AND reason_code IN (
            'observation_id_collision',
            'source_event_collision',
            'transaction_collision',
            'attempt_not_found',
            'request_not_issued',
            'observation_before_request',
            'processor_environment_mismatch',
            'aggregate_ownership_mismatch',
            'reversal_kind_mismatch',
            'parent_transaction_mismatch',
            'amount_mismatch',
            'currency_mismatch',
            'response_transaction_mismatch',
            'terminal_observation_collision',
            'payment_ownership_mismatch'
          )
        )
      ),
      CONSTRAINT
        ck_tradesea_reset_processor_outcome_match CHECK (
        (
          matched_attempt_id IS NULL
          AND matched_intent_id IS NULL
          AND reason_code IN (
            'attempt_not_found',
            'observation_id_collision',
            'source_event_collision',
            'transaction_collision'
          )
        )
        OR (
          matched_attempt_id IS NOT NULL
          AND matched_intent_id IS NOT NULL
          AND reason_code <> 'attempt_not_found'
        )
        OR (
          reason_code = 'attempt_not_found'
          AND matched_attempt_id IS NULL
          AND matched_intent_id IS NULL
        )
      ),
      CONSTRAINT
        ck_tradesea_reset_processor_outcome_conflict CHECK (
        (
          reason_code IN (
            'observation_id_collision',
            'source_event_collision',
            'transaction_collision'
          )
          AND conflicting_candidate_id IS NOT NULL
        )
        OR (
          reason_code NOT IN (
            'observation_id_collision',
            'source_event_collision',
            'transaction_collision'
          )
          AND conflicting_candidate_id IS NULL
          AND conflicting_observation_id IS NULL
        )
      )
    );

  ALTER TABLE tradesea_reset_processor_candidate_outcomes
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_candidate_outcomes_candidate_id_fkey,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_outcome_candidate,
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_candidate_outcomes_candidate_id_key,
    DROP CONSTRAINT IF EXISTS
      uq_tradesea_reset_processor_outcome_candidate,
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_candidat_conflicting_candidate_id_fkey,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_outcome_conflicting_candidate,
    DROP CONSTRAINT IF EXISTS
      tradesea_reset_processor_candid_conflicting_observation_id_fkey,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_outcome_conflicting_observation,
    DROP CONSTRAINT IF EXISTS
      fk_tradesea_reset_processor_outcome_attempt,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_outcome_disposition,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_outcome_match,
    DROP CONSTRAINT IF EXISTS
      ck_tradesea_reset_processor_outcome_conflict,
    ADD CONSTRAINT fk_tradesea_reset_processor_outcome_candidate
      FOREIGN KEY (candidate_id)
      REFERENCES tradesea_reset_processor_candidates(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_tradesea_reset_processor_outcome_candidate
      UNIQUE (candidate_id),
    ADD CONSTRAINT
      fk_tradesea_reset_processor_outcome_conflicting_candidate
      FOREIGN KEY (conflicting_candidate_id)
      REFERENCES tradesea_reset_processor_candidates(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT
      fk_tradesea_reset_processor_outcome_conflicting_observation
      FOREIGN KEY (conflicting_observation_id)
      REFERENCES tradesea_reset_processor_observations(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT fk_tradesea_reset_processor_outcome_attempt
      FOREIGN KEY (matched_attempt_id, matched_intent_id)
      REFERENCES tradesea_reset_refund_attempts(id, intent_id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT
      ck_tradesea_reset_processor_outcome_disposition CHECK (
      (
        disposition = 'accepted'
        AND reason_code = 'exact_attempt_match'
        AND matched_attempt_id IS NOT NULL
        AND matched_intent_id IS NOT NULL
        AND conflicting_candidate_id IS NULL
        AND conflicting_observation_id IS NULL
      )
      OR (
        disposition = 'quarantined'
        AND reason_code IN (
          'observation_id_collision',
          'source_event_collision',
          'transaction_collision',
          'attempt_not_found',
          'request_not_issued',
          'observation_before_request',
          'processor_environment_mismatch',
          'aggregate_ownership_mismatch',
          'reversal_kind_mismatch',
          'parent_transaction_mismatch',
          'amount_mismatch',
          'currency_mismatch',
          'response_transaction_mismatch',
          'terminal_observation_collision',
          'payment_ownership_mismatch'
        )
      )
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_outcome_match CHECK (
      (
        matched_attempt_id IS NULL
        AND matched_intent_id IS NULL
        AND reason_code IN (
          'attempt_not_found',
          'observation_id_collision',
          'source_event_collision',
          'transaction_collision'
        )
      )
      OR (
        matched_attempt_id IS NOT NULL
        AND matched_intent_id IS NOT NULL
        AND reason_code <> 'attempt_not_found'
      )
      OR (
        reason_code = 'attempt_not_found'
        AND matched_attempt_id IS NULL
        AND matched_intent_id IS NULL
      )
    ),
    ADD CONSTRAINT ck_tradesea_reset_processor_outcome_conflict CHECK (
      (
        reason_code IN (
          'observation_id_collision',
          'source_event_collision',
          'transaction_collision'
        )
        AND conflicting_candidate_id IS NOT NULL
      )
      OR (
        reason_code NOT IN (
          'observation_id_collision',
          'source_event_collision',
          'transaction_collision'
        )
        AND conflicting_candidate_id IS NULL
        AND conflicting_observation_id IS NULL
      )
    );

  CREATE OR REPLACE FUNCTION
    classify_tradesea_reset_processor_candidate(
      target_candidate_id VARCHAR
    )
  RETURNS TABLE (
    disposition VARCHAR,
    reason_code VARCHAR,
    matched_attempt_id VARCHAR,
    matched_intent_id VARCHAR,
    conflicting_candidate_id VARCHAR,
    conflicting_observation_id VARCHAR
  )
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    WITH candidate AS MATERIALIZED (
      SELECT *
        FROM tradesea_reset_processor_candidates
       WHERE id = target_candidate_id
    ),
    own_claim AS MATERIALIZED (
      SELECT claim.*
        FROM candidate
        JOIN tradesea_reset_processor_identity_claims AS claim
          ON claim.candidate_id = candidate.id
    ),
    observation_id_conflict AS MATERIALIZED (
      SELECT conflict.candidate_id AS id,
             admitted.id AS admitted_observation_id
        FROM candidate
        JOIN tradesea_reset_processor_identity_claims AS conflict
          ON conflict.normalized_observation_id =
             candidate.normalized_observation_id
         AND conflict.candidate_id <> candidate.id
        LEFT JOIN tradesea_reset_processor_observations AS admitted
          ON admitted.candidate_id = conflict.candidate_id
       ORDER BY
         conflict.claimed_at,
         conflict.candidate_id
       LIMIT 1
    ),
    source_event_conflict AS MATERIALIZED (
      SELECT conflict.candidate_id AS id,
             admitted.id AS admitted_observation_id
        FROM candidate
        JOIN tradesea_reset_processor_identity_claims AS conflict
          ON conflict.processor_environment =
             candidate.processor_environment
         AND conflict.source = candidate.source
         AND conflict.source_event_id = candidate.source_event_id
         AND conflict.candidate_id <> candidate.id
        LEFT JOIN tradesea_reset_processor_observations AS admitted
          ON admitted.candidate_id = conflict.candidate_id
       ORDER BY
         conflict.claimed_at,
         conflict.candidate_id
       LIMIT 1
    ),
    transaction_conflict AS MATERIALIZED (
      SELECT conflict.candidate_id AS id,
             admitted.id AS admitted_observation_id
        FROM candidate
        JOIN tradesea_reset_processor_identity_claims AS conflict
          ON conflict.processor_environment =
             candidate.processor_environment
         AND conflict.source = candidate.source
         AND conflict.transaction_id = candidate.transaction_id
         AND conflict.candidate_id <> candidate.id
        LEFT JOIN tradesea_reset_processor_observations AS admitted
          ON admitted.candidate_id = conflict.candidate_id
       ORDER BY
         conflict.claimed_at,
         conflict.candidate_id
       LIMIT 1
    ),
    transaction_family AS MATERIALIZED (
      SELECT family.*
        FROM candidate
        JOIN tradesea_reset_processor_transaction_claims AS family
          ON family.processor_environment =
             candidate.processor_environment
         AND family.transaction_id = candidate.transaction_id
    ),
    transaction_family_conflict AS MATERIALIZED (
      SELECT family.first_candidate_id AS id,
             admitted.id AS admitted_observation_id
        FROM candidate
        JOIN transaction_family AS family ON TRUE
        LEFT JOIN tradesea_reset_processor_observations AS admitted
          ON admitted.candidate_id = family.first_candidate_id
       WHERE family.parent_transaction_id IS DISTINCT FROM
               candidate.parent_transaction_id
          OR family.merchant_reference_id IS DISTINCT FROM
               candidate.merchant_reference_id
          OR family.transaction_type IS DISTINCT FROM
               candidate.transaction_type
          OR family.transaction_status IS DISTINCT FROM
               candidate.transaction_status
          OR family.amount_cents IS DISTINCT FROM candidate.amount_cents
          OR family.currency IS DISTINCT FROM candidate.currency
       LIMIT 1
    ),
    owner AS MATERIALIZED (
      SELECT candidate.*,
             attempt.id AS exact_attempt_id,
             attempt.intent_id AS exact_intent_id,
             attempt.kind AS attempt_kind,
             attempt.state AS attempt_state,
             attempt.processor_environment AS attempt_environment,
             attempt.parent_authnet_trans_id,
             attempt.amount_cents AS attempt_amount_cents,
             attempt.currency AS attempt_currency,
             attempt.request_sha256,
             attempt.request_started_at,
             attempt.response_trans_id,
             attempt.terminal_observation_id,
             (
               terminal.id IS NOT NULL
               AND terminal.processor_environment =
                   candidate.processor_environment
               AND terminal.attempt_id = attempt.id
               AND terminal.intent_id = attempt.intent_id
               AND terminal.transaction_id = candidate.transaction_id
               AND terminal.parent_transaction_id =
                   candidate.parent_transaction_id
               AND terminal.merchant_reference_id =
                   candidate.merchant_reference_id
               AND terminal.transaction_type =
                   candidate.transaction_type
               AND terminal.transaction_status =
                   candidate.transaction_status
               AND terminal.amount_cents = candidate.amount_cents
               AND terminal.currency = candidate.currency
             ) AS terminal_matches_candidate,
             intent.id AS owner_intent_id,
             intent.refund_attempt_id,
             intent.refund_trans_id,
             intent.state AS intent_state,
             intent.payment_id,
             intent.user_id,
             intent.account_id,
             intent.authnet_ref_id,
             intent.authnet_trans_id,
             intent.amount_cents AS intent_amount_cents,
             intent.currency AS intent_currency,
             payment.id AS exact_payment_id,
             payment.user_id AS payment_user_id,
             payment.account_id AS payment_account_id,
             payment.amount AS payment_amount,
             payment.currency AS payment_currency,
             payment.status AS payment_status,
             payment.payment_type,
             payment.provider,
             payment.order_id,
             payment.authnet_ref_id AS payment_authnet_ref_id,
             payment.authnet_trans_id AS payment_authnet_trans_id
        FROM candidate
        LEFT JOIN tradesea_reset_refund_attempts AS attempt
          ON attempt.id = candidate.merchant_reference_id
        LEFT JOIN tradesea_reset_purchase_intents AS intent
          ON intent.id = attempt.intent_id
        LEFT JOIN payments AS payment
          ON payment.id = intent.payment_id
        LEFT JOIN tradesea_reset_processor_observations AS terminal
          ON terminal.id = attempt.terminal_observation_id
    ),
    classified AS (
      SELECT CASE
               WHEN observation_id_conflict.id IS NOT NULL
                 OR source_event_conflict.id IS NOT NULL
                 OR transaction_conflict.id IS NOT NULL
                 OR transaction_family_conflict.id IS NOT NULL
                 OR owner.exact_attempt_id IS NULL
                 OR owner.request_sha256 IS NULL
                 OR owner.request_started_at IS NULL
                 OR owner.attempt_environment IS NULL
                 OR owner.received_at < owner.request_started_at
                 OR owner.source_observed_at <
                    DATE_TRUNC('second', owner.request_started_at)
                 OR owner.processor_environment IS DISTINCT FROM
                    owner.attempt_environment
                 OR owner.owner_intent_id IS NULL
                 OR owner.refund_attempt_id IS DISTINCT FROM
                    owner.exact_attempt_id
                 OR NOT COALESCE((
                   (
                     owner.intent_state IN (
                       'refunding',
                       'refund_unknown',
                       'refund_review'
                     )
                     AND owner.attempt_state IN (
                       'in_flight',
                       'submitted',
                       'unknown',
                       'not_approved',
                       'needs_review'
                     )
                   )
                   OR (
                     owner.attempt_state = 'succeeded'
                     AND owner.terminal_matches_candidate IS TRUE
                     AND owner.refund_trans_id IS NOT DISTINCT FROM
                         owner.transaction_id
                     AND owner.intent_state IS NOT DISTINCT FROM CASE
                           WHEN owner.attempt_kind = 'refund'
                             THEN 'refunded'
                           ELSE 'voided'
                         END
                   )
                 ), FALSE)
                 OR (
                   owner.attempt_kind = 'refund'
                   AND owner.transaction_type IS DISTINCT FROM
                       'refundTransaction'
                 )
                 OR (
                   owner.attempt_kind = 'void'
                   AND owner.transaction_type IS DISTINCT FROM
                       'voidTransaction'
                 )
                 OR owner.parent_authnet_trans_id IS DISTINCT FROM
                    owner.parent_transaction_id
                 OR owner.authnet_trans_id IS DISTINCT FROM
                    owner.parent_transaction_id
                 OR owner.attempt_amount_cents IS DISTINCT FROM
                    owner.amount_cents
                 OR owner.intent_amount_cents IS DISTINCT FROM
                    owner.amount_cents
                 OR owner.attempt_currency IS DISTINCT FROM owner.currency
                 OR owner.intent_currency IS DISTINCT FROM owner.currency
                 OR (
                   owner.response_trans_id IS NOT NULL
                   AND owner.response_trans_id IS DISTINCT FROM
                       owner.transaction_id
                 )
                 OR (
                   owner.terminal_observation_id IS NOT NULL
                   AND owner.terminal_matches_candidate IS NOT TRUE
                 )
                 OR owner.exact_payment_id IS NULL
                 OR owner.payment_user_id IS DISTINCT FROM owner.user_id
                 OR owner.payment_account_id IS DISTINCT FROM
                    owner.account_id
                 OR owner.payment_amount IS DISTINCT FROM
                    owner.intent_amount_cents
                 OR LOWER(COALESCE(owner.payment_currency, '')) <>
                    LOWER(owner.intent_currency)
                 OR NOT COALESCE((
                   owner.payment_status IN (
                     'refunding',
                     'refund_unknown',
                     'refund_review'
                   )
                   OR (
                     owner.attempt_state = 'succeeded'
                     AND owner.terminal_matches_candidate IS TRUE
                     AND owner.payment_status IS NOT DISTINCT FROM
                         owner.intent_state
                   )
                 ), FALSE)
                 OR owner.payment_type IS DISTINCT FROM 'eval_reset'
                 OR LOWER(BTRIM(COALESCE(owner.provider, ''))) <>
                    'tradesea'
                 OR owner.order_id IS DISTINCT FROM owner.authnet_ref_id
                 OR owner.payment_authnet_ref_id IS DISTINCT FROM
                    owner.authnet_ref_id
                 OR owner.payment_authnet_trans_id IS DISTINCT FROM
                    owner.authnet_trans_id
                 THEN 'quarantined'
               ELSE 'accepted'
             END::VARCHAR AS disposition,
             CASE
               WHEN observation_id_conflict.id IS NOT NULL
                 THEN 'observation_id_collision'
               WHEN source_event_conflict.id IS NOT NULL
                 THEN 'source_event_collision'
               WHEN transaction_conflict.id IS NOT NULL
                 OR transaction_family_conflict.id IS NOT NULL
                 THEN 'transaction_collision'
               WHEN owner.exact_attempt_id IS NULL
                 THEN 'attempt_not_found'
               WHEN owner.request_sha256 IS NULL
                 OR owner.request_started_at IS NULL
                 OR owner.attempt_environment IS NULL
                 THEN 'request_not_issued'
               WHEN owner.received_at < owner.request_started_at
                 OR owner.source_observed_at <
                    DATE_TRUNC('second', owner.request_started_at)
                 THEN 'observation_before_request'
               WHEN owner.processor_environment IS DISTINCT FROM
                    owner.attempt_environment
                 THEN 'processor_environment_mismatch'
               WHEN (
                   owner.attempt_kind = 'refund'
                   AND owner.transaction_type IS DISTINCT FROM
                       'refundTransaction'
                 )
                 OR (
                   owner.attempt_kind = 'void'
                   AND owner.transaction_type IS DISTINCT FROM
                       'voidTransaction'
                 )
                 THEN 'reversal_kind_mismatch'
               WHEN owner.parent_authnet_trans_id IS DISTINCT FROM
                    owner.parent_transaction_id
                 OR owner.authnet_trans_id IS DISTINCT FROM
                    owner.parent_transaction_id
                 THEN 'parent_transaction_mismatch'
               WHEN owner.attempt_amount_cents IS DISTINCT FROM
                    owner.amount_cents
                 OR owner.intent_amount_cents IS DISTINCT FROM
                    owner.amount_cents
                 THEN 'amount_mismatch'
               WHEN owner.attempt_currency IS DISTINCT FROM owner.currency
                 OR owner.intent_currency IS DISTINCT FROM owner.currency
                 THEN 'currency_mismatch'
               WHEN owner.response_trans_id IS NOT NULL
                 AND owner.response_trans_id IS DISTINCT FROM
                     owner.transaction_id
                 THEN 'response_transaction_mismatch'
               WHEN owner.terminal_observation_id IS NOT NULL
                 AND owner.terminal_matches_candidate IS NOT TRUE
                 THEN 'terminal_observation_collision'
               WHEN owner.owner_intent_id IS NULL
                 OR owner.refund_attempt_id IS DISTINCT FROM
                    owner.exact_attempt_id
                 OR NOT COALESCE((
                   (
                     owner.intent_state IN (
                       'refunding',
                       'refund_unknown',
                       'refund_review'
                     )
                     AND owner.attempt_state IN (
                       'in_flight',
                       'submitted',
                       'unknown',
                       'not_approved',
                       'needs_review'
                     )
                   )
                   OR (
                     owner.attempt_state = 'succeeded'
                     AND owner.terminal_matches_candidate IS TRUE
                     AND owner.refund_trans_id IS NOT DISTINCT FROM
                         owner.transaction_id
                     AND owner.intent_state IS NOT DISTINCT FROM CASE
                           WHEN owner.attempt_kind = 'refund'
                             THEN 'refunded'
                           ELSE 'voided'
                         END
                   )
                 ), FALSE)
                 THEN 'aggregate_ownership_mismatch'
               WHEN owner.exact_payment_id IS NULL
                 OR owner.payment_user_id IS DISTINCT FROM owner.user_id
                 OR owner.payment_account_id IS DISTINCT FROM
                    owner.account_id
                 OR owner.payment_amount IS DISTINCT FROM
                    owner.intent_amount_cents
                 OR LOWER(COALESCE(owner.payment_currency, '')) <>
                    LOWER(owner.intent_currency)
                 OR NOT COALESCE((
                   owner.payment_status IN (
                     'refunding',
                     'refund_unknown',
                     'refund_review'
                   )
                   OR (
                     owner.attempt_state = 'succeeded'
                     AND owner.terminal_matches_candidate IS TRUE
                     AND owner.payment_status IS NOT DISTINCT FROM
                         owner.intent_state
                   )
                 ), FALSE)
                 OR owner.payment_type IS DISTINCT FROM 'eval_reset'
                 OR LOWER(BTRIM(COALESCE(owner.provider, ''))) <>
                    'tradesea'
                 OR owner.order_id IS DISTINCT FROM owner.authnet_ref_id
                 OR owner.payment_authnet_ref_id IS DISTINCT FROM
                    owner.authnet_ref_id
                 OR owner.payment_authnet_trans_id IS DISTINCT FROM
                    owner.authnet_trans_id
                 THEN 'payment_ownership_mismatch'
               ELSE 'exact_attempt_match'
             END::VARCHAR AS reason_code,
             owner.exact_attempt_id::VARCHAR AS matched_attempt_id,
             owner.exact_intent_id::VARCHAR AS matched_intent_id,
             COALESCE(
               observation_id_conflict.id,
               source_event_conflict.id,
               transaction_conflict.id,
               transaction_family_conflict.id
             )::VARCHAR AS conflicting_candidate_id,
             COALESCE(
               observation_id_conflict.admitted_observation_id,
               source_event_conflict.admitted_observation_id,
               transaction_conflict.admitted_observation_id,
               transaction_family_conflict.admitted_observation_id
             )::VARCHAR AS conflicting_observation_id
        FROM owner
        LEFT JOIN own_claim ON TRUE
        LEFT JOIN observation_id_conflict ON TRUE
        LEFT JOIN source_event_conflict ON TRUE
        LEFT JOIN transaction_conflict ON TRUE
        LEFT JOIN transaction_family ON TRUE
        LEFT JOIN transaction_family_conflict ON TRUE
       WHERE (
            own_claim.candidate_id IS NOT NULL
            AND transaction_family.transaction_id IS NOT NULL
          )
          OR observation_id_conflict.id IS NOT NULL
          OR source_event_conflict.id IS NOT NULL
          OR transaction_conflict.id IS NOT NULL
          OR transaction_family_conflict.id IS NOT NULL
    )
    SELECT *
      FROM classified
  $$;

  CREATE OR REPLACE FUNCTION
    enforce_tradesea_reset_processor_outcome_admission()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    exact RECORD;
    digest CHAR(64);
    expected_id VARCHAR(69);
  BEGIN
    SELECT *
      INTO exact
      FROM classify_tradesea_reset_processor_candidate(
        NEW.candidate_id
      );
    SELECT candidate_sha256
      INTO digest
      FROM tradesea_reset_processor_candidates
     WHERE id = NEW.candidate_id;

    IF exact IS NULL OR digest IS NULL THEN
      RAISE EXCEPTION
        'TradeSea processor outcome has no durable candidate'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_outcome_admission';
    END IF;

    expected_id := CASE
      WHEN exact.disposition = 'accepted' THEN 'anok_'
      ELSE 'anq_'
    END || BTRIM(digest);

    IF NEW.id IS DISTINCT FROM expected_id
       OR NEW.disposition IS DISTINCT FROM exact.disposition
       OR NEW.reason_code IS DISTINCT FROM exact.reason_code
       OR NEW.matched_attempt_id IS DISTINCT FROM
            exact.matched_attempt_id
       OR NEW.matched_intent_id IS DISTINCT FROM
            exact.matched_intent_id
       OR NEW.conflicting_candidate_id IS DISTINCT FROM
            exact.conflicting_candidate_id
       OR NEW.conflicting_observation_id IS DISTINCT FROM
            exact.conflicting_observation_id THEN
      RAISE EXCEPTION
        'TradeSea processor outcome does not match deterministic classification'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_outcome_admission';
    END IF;

    NEW.decided_at := clock_timestamp();
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_outcomes_admission
    ON tradesea_reset_processor_candidate_outcomes;
  CREATE TRIGGER
    trg_tradesea_reset_processor_outcomes_admission
  BEFORE INSERT
  ON tradesea_reset_processor_candidate_outcomes
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_tradesea_reset_processor_outcome_admission();
  ALTER TABLE tradesea_reset_processor_candidate_outcomes
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_outcomes_admission;

  CREATE OR REPLACE FUNCTION
    enforce_tradesea_reset_processor_observation_admission()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    exact_observation BOOLEAN;
  BEGIN
    IF NEW.source NOT IN ('authnet_webhook', 'authnet_reporting') THEN
      RAISE EXCEPTION
        'TradeSea reset processor observation source is invalid'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_observation_source';
    END IF;
    IF NEW.evidence_json IS DISTINCT FROM '{}'::jsonb THEN
      RAISE EXCEPTION
        'TradeSea reset processor observation evidence is not redacted'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_observation_json';
    END IF;
    IF NEW.processor_environment NOT IN ('sandbox', 'production')
       OR NEW.source_event_id NOT LIKE
            NEW.processor_environment || ':%' THEN
      RAISE EXCEPTION
        'TradeSea reset processor observation environment is invalid'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_observation_environment';
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_processor_candidates AS candidate
        JOIN tradesea_reset_processor_candidate_outcomes AS outcome
          ON outcome.candidate_id = candidate.id
         AND outcome.disposition = 'accepted'
         AND outcome.reason_code = 'exact_attempt_match'
        JOIN tradesea_reset_refund_attempts AS attempt
          ON attempt.id = outcome.matched_attempt_id
         AND attempt.intent_id = outcome.matched_intent_id
       WHERE candidate.id = NEW.candidate_id
         AND candidate.normalized_observation_id = NEW.id
         AND candidate.processor_environment =
               NEW.processor_environment
         AND candidate.source = NEW.source
         AND candidate.source_event_id = NEW.source_event_id
         AND candidate.event_type = NEW.event_type
         AND candidate.transaction_id = NEW.transaction_id
         AND candidate.parent_transaction_id =
               NEW.parent_transaction_id
         AND candidate.merchant_reference_id =
               NEW.merchant_reference_id
         AND candidate.transaction_type = NEW.transaction_type
         AND candidate.transaction_status = NEW.transaction_status
         AND candidate.amount_cents = NEW.amount_cents
         AND candidate.currency = NEW.currency
         AND BTRIM(candidate.payload_sha256) =
               BTRIM(NEW.payload_sha256)
         AND candidate.evidence_json = NEW.evidence_json
         AND candidate.source_observed_at = NEW.source_observed_at
         AND attempt.id = NEW.attempt_id
         AND attempt.intent_id = NEW.intent_id
         AND attempt.processor_environment =
               NEW.processor_environment
         AND attempt.request_sha256 IS NOT NULL
         AND attempt.request_started_at IS NOT NULL
         AND attempt.parent_authnet_trans_id =
               NEW.parent_transaction_id
         AND attempt.amount_cents = NEW.amount_cents
         AND attempt.currency = NEW.currency
         AND (
           attempt.response_trans_id IS NULL
           OR attempt.response_trans_id = NEW.transaction_id
         )
    ) INTO exact_observation;

    IF exact_observation IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea reset processor observation lacks one accepted candidate'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_tradesea_reset_processor_observation_admission';
    END IF;
    NEW.received_at := clock_timestamp();
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_observation_admission
    ON tradesea_reset_processor_observations;
  CREATE TRIGGER
    trg_tradesea_reset_processor_observation_admission
  BEFORE INSERT
  ON tradesea_reset_processor_observations
  FOR EACH ROW
  EXECUTE FUNCTION
    enforce_tradesea_reset_processor_observation_admission();
  ALTER TABLE tradesea_reset_processor_observations
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_observation_admission;

  /**
   * Lock, classify, decide, and materialize one candidate in one database
   * transaction. The VOLATILE PL/pgSQL boundary is intentional: after a
   * conflicting writer releases the row locks, each statement in this
   * reducer takes a fresh READ COMMITTED snapshot before freezing an outcome.
   */
  CREATE OR REPLACE FUNCTION
    reduce_tradesea_reset_processor_candidate(
      target_candidate_id VARCHAR
    )
  RETURNS TABLE (
    outcome_id VARCHAR,
    disposition VARCHAR,
    reason_code VARCHAR,
    terminal_state VARCHAR,
    transitioned BOOLEAN
  )
  LANGUAGE plpgsql
  VOLATILE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  DECLARE
    candidate_digest CHAR(64);
    outcome_row RECORD;
    materialized_rows INTEGER := 0;
  BEGIN
    SELECT candidate.candidate_sha256
      INTO candidate_digest
      FROM tradesea_reset_processor_candidates AS candidate
     WHERE candidate.id = target_candidate_id;
    IF candidate_digest IS NULL THEN
      RETURN;
    END IF;

    -- A refund successor and a late terminal candidate for its historical
    -- no-effect void use the same lock order as claim/begin/containment:
    -- historical attempt advisory lock, current attempt, then aggregate.
    -- Whichever side waits takes a fresh READ COMMITTED snapshot before
    -- deciding whether the terminal refund may clear the live review fence.
    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'tradesea-reset-attempt:' || prior.id,
        0
      )
    )
      FROM (
        SELECT prior_void.id
          FROM tradesea_reset_processor_candidates AS candidate
          JOIN tradesea_reset_refund_attempts AS current_attempt
            ON current_attempt.id = candidate.merchant_reference_id
          JOIN tradesea_reset_refund_attempts AS prior_void
            ON prior_void.intent_id = current_attempt.intent_id
           AND prior_void.kind = 'void'
           AND prior_void.state = 'confirmed_no_effect'
         WHERE candidate.id = target_candidate_id
         ORDER BY prior_void.id
      ) AS prior;

    -- Every live mutation of this chain uses the same three row locks. If a
    -- response recorder wins first, classification below sees its committed
    -- response transaction. If this reducer wins, it settles before the
    -- recorder can re-check the now-terminal attempt.
    PERFORM 1
      FROM tradesea_reset_processor_candidates AS candidate
      JOIN tradesea_reset_refund_attempts AS attempt
        ON attempt.id = candidate.merchant_reference_id
      JOIN tradesea_reset_purchase_intents AS intent
        ON intent.id = attempt.intent_id
      JOIN payments AS payment
        ON payment.id = intent.payment_id
     WHERE candidate.id = target_candidate_id
       FOR UPDATE OF attempt, intent, payment;

    INSERT INTO tradesea_reset_processor_candidate_outcomes (
      id,
      candidate_id,
      disposition,
      reason_code,
      matched_attempt_id,
      matched_intent_id,
      conflicting_candidate_id,
      conflicting_observation_id
    )
    SELECT
      CASE
        WHEN classification.disposition = 'accepted'
          THEN 'anok_'
        ELSE 'anq_'
      END || BTRIM(candidate_digest),
      target_candidate_id,
      classification.disposition,
      classification.reason_code,
      classification.matched_attempt_id,
      classification.matched_intent_id,
      classification.conflicting_candidate_id,
      classification.conflicting_observation_id
      FROM classify_tradesea_reset_processor_candidate(
        target_candidate_id
      ) AS classification
    ON CONFLICT (candidate_id) DO NOTHING;

    SELECT outcome.*
      INTO outcome_row
      FROM tradesea_reset_processor_candidate_outcomes AS outcome
     WHERE outcome.candidate_id = target_candidate_id;
    IF outcome_row IS NULL THEN
      RETURN;
    END IF;

    IF outcome_row.disposition = 'quarantined' THEN
      RETURN QUERY
      SELECT outcome_row.id::VARCHAR,
             outcome_row.disposition::VARCHAR,
             outcome_row.reason_code::VARCHAR,
             NULL::VARCHAR,
             FALSE;
      RETURN;
    END IF;

    RETURN QUERY
    WITH exact AS MATERIALIZED (
      SELECT candidate.*,
             attempt.id AS exact_attempt_id,
             attempt.intent_id AS exact_intent_id,
             attempt.kind,
             intent.payment_id
        FROM tradesea_reset_processor_candidates AS candidate
        JOIN tradesea_reset_processor_candidate_outcomes AS outcome
          ON outcome.candidate_id = candidate.id
         AND outcome.disposition = 'accepted'
         AND outcome.reason_code = 'exact_attempt_match'
        JOIN tradesea_reset_refund_attempts AS attempt
          ON attempt.id = outcome.matched_attempt_id
         AND attempt.intent_id = outcome.matched_intent_id
         AND attempt.id = candidate.merchant_reference_id
         AND attempt.processor_environment =
               candidate.processor_environment
         AND attempt.parent_authnet_trans_id =
               candidate.parent_transaction_id
         AND attempt.amount_cents = candidate.amount_cents
         AND attempt.currency = candidate.currency
         AND attempt.request_sha256 IS NOT NULL
         AND attempt.request_started_at IS NOT NULL
         AND candidate.received_at >= attempt.request_started_at
         AND candidate.source_observed_at >=
               DATE_TRUNC('second', attempt.request_started_at)
         AND (
           attempt.response_trans_id IS NULL
           OR attempt.response_trans_id = candidate.transaction_id
         )
         AND (
           (
             attempt.kind = 'refund'
             AND candidate.transaction_type = 'refundTransaction'
           )
           OR (
             attempt.kind = 'void'
             AND candidate.transaction_type = 'voidTransaction'
           )
         )
        JOIN tradesea_reset_purchase_intents AS intent
          ON intent.id = attempt.intent_id
         AND intent.refund_attempt_id = attempt.id
         AND intent.authnet_trans_id =
               candidate.parent_transaction_id
         AND intent.amount_cents = candidate.amount_cents
         AND intent.currency = candidate.currency
        JOIN payments AS payment
          ON payment.id = intent.payment_id
         AND payment.user_id = intent.user_id
         AND payment.account_id = intent.account_id
         AND payment.amount = intent.amount_cents
         AND LOWER(COALESCE(payment.currency, '')) =
               LOWER(intent.currency)
         AND payment.payment_type = 'eval_reset'
         AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
         AND payment.order_id = intent.authnet_ref_id
         AND payment.authnet_ref_id = intent.authnet_ref_id
         AND payment.authnet_trans_id = intent.authnet_trans_id
       WHERE candidate.id = target_candidate_id
         AND (
           (
             attempt.state IN (
               'in_flight',
               'submitted',
               'unknown',
               'not_approved',
               'needs_review'
             )
             AND intent.state IN (
               'refunding',
               'refund_unknown',
               'refund_review'
             )
             AND payment.status IN (
               'refunding',
               'refund_unknown',
               'refund_review'
             )
           )
           OR (
             attempt.state = 'succeeded'
             AND (
               (
                 attempt.kind = 'refund'
                 AND intent.state IN ('refunded', 'refund_review')
                 AND payment.status = intent.state
               )
               OR (
                 attempt.kind = 'void'
                 AND intent.state = 'voided'
                 AND payment.status = 'voided'
               )
             )
           )
         )
       FOR UPDATE OF attempt, intent, payment
    ),
    late_void_conflict AS MATERIALIZED (
      SELECT late_candidate.id AS candidate_id,
             (
               'late terminal void contradicts settled-parent proof; '
               || 'candidate '
               || late_candidate.id
               || ' requires money review'
             )::TEXT AS review_reason
        FROM exact
        JOIN tradesea_reset_refund_attempts AS prior_void
          ON prior_void.intent_id = exact.exact_intent_id
         AND prior_void.id <> exact.exact_attempt_id
         AND prior_void.kind = 'void'
         AND prior_void.state = 'confirmed_no_effect'
         AND prior_void.negative_response_observation_id IS NOT NULL
         AND prior_void.no_effect_observation_id IS NOT NULL
         AND prior_void.reconciled_at IS NOT NULL
         AND prior_void.processor_environment =
               exact.processor_environment
         AND prior_void.parent_authnet_trans_id =
               exact.parent_transaction_id
         AND prior_void.amount_cents = exact.amount_cents
         AND prior_void.currency = exact.currency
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
       WHERE exact.kind = 'refund'
       ORDER BY late_candidate.received_at, late_candidate.id
       LIMIT 1
    ),
    inserted_observation AS (
      INSERT INTO tradesea_reset_processor_observations (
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
      SELECT
        exact.normalized_observation_id,
        exact.exact_intent_id,
        exact.exact_attempt_id,
        exact.source,
        exact.processor_environment,
        exact.id,
        exact.source_event_id,
        exact.event_type,
        exact.transaction_id,
        exact.parent_transaction_id,
        exact.merchant_reference_id,
        exact.transaction_type,
        exact.transaction_status,
        exact.amount_cents,
        exact.currency,
        exact.payload_sha256,
        exact.evidence_json,
        exact.source_observed_at
        FROM exact
      ON CONFLICT (candidate_id) DO NOTHING
      RETURNING *
    ),
    observation_ready AS MATERIALIZED (
      SELECT * FROM inserted_observation
      UNION ALL
      SELECT existing.*
        FROM tradesea_reset_processor_observations AS existing
        JOIN exact ON exact.id = existing.candidate_id
       WHERE existing.id = exact.normalized_observation_id
         AND existing.intent_id = exact.exact_intent_id
         AND existing.attempt_id = exact.exact_attempt_id
         AND NOT EXISTS (SELECT 1 FROM inserted_observation)
    ),
    attempt_transition AS (
      UPDATE tradesea_reset_refund_attempts AS attempt
         SET state = 'succeeded',
             terminal_observation_id = observation_ready.id,
             reconciled_at = NOW(),
             last_error = NULL,
             updated_at = NOW()
        FROM exact,
             observation_ready
       WHERE attempt.id = exact.exact_attempt_id
         AND attempt.state IN (
           'in_flight',
           'submitted',
           'unknown',
           'not_approved',
           'needs_review'
         )
      RETURNING attempt.intent_id, attempt.kind
    ),
    terminal_attempt_ready AS MATERIALIZED (
      SELECT attempt_transition.intent_id,
             attempt_transition.kind,
             TRUE AS did_transition
        FROM attempt_transition
      UNION ALL
      SELECT attempt.intent_id,
             attempt.kind,
             FALSE AS did_transition
        FROM exact
        JOIN tradesea_reset_refund_attempts AS attempt
          ON attempt.id = exact.exact_attempt_id
         AND attempt.intent_id = exact.exact_intent_id
        JOIN observation_ready
          ON observation_ready.attempt_id = attempt.id
       WHERE attempt.state = 'succeeded'
         AND (
           attempt.terminal_observation_id = observation_ready.id
           OR EXISTS (
             SELECT 1
               FROM tradesea_reset_processor_observations AS terminal
              WHERE terminal.id = attempt.terminal_observation_id
                AND terminal.transaction_id =
                      observation_ready.transaction_id
                AND terminal.parent_transaction_id =
                      observation_ready.parent_transaction_id
                AND terminal.transaction_type =
                      observation_ready.transaction_type
                AND terminal.transaction_status =
                      observation_ready.transaction_status
                AND terminal.amount_cents =
                      observation_ready.amount_cents
                AND terminal.currency = observation_ready.currency
           )
         )
         AND NOT EXISTS (SELECT 1 FROM attempt_transition)
       LIMIT 1
    ),
    desired_settlement AS MATERIALIZED (
      SELECT terminal_attempt_ready.intent_id,
             terminal_attempt_ready.kind,
             terminal_attempt_ready.did_transition,
             exact.payment_id,
             exact.transaction_id,
             CASE
               WHEN terminal_attempt_ready.kind = 'refund'
                 THEN 'refunded'
               ELSE 'voided'
             END::VARCHAR AS terminal_state,
             CASE
               WHEN terminal_attempt_ready.kind = 'refund'
                 AND late_void_conflict.candidate_id IS NOT NULL
                 THEN 'refund_review'
               WHEN terminal_attempt_ready.kind = 'refund'
                 THEN 'refunded'
               ELSE 'voided'
             END::VARCHAR AS aggregate_state,
             late_void_conflict.review_reason
        FROM terminal_attempt_ready
        JOIN exact
          ON exact.exact_intent_id =
               terminal_attempt_ready.intent_id
        LEFT JOIN late_void_conflict ON TRUE
    ),
    intent_transition AS (
      UPDATE tradesea_reset_purchase_intents AS intent
         SET state = desired_settlement.aggregate_state,
             live_key = CASE
               WHEN desired_settlement.aggregate_state = 'refund_review'
                 THEN intent.live_key
               ELSE NULL
             END,
             refund_trans_id = desired_settlement.transaction_id,
             refunded_at = CASE
               WHEN desired_settlement.kind = 'refund'
                 THEN COALESCE(intent.refunded_at, NOW())
               ELSE NULL
             END,
             voided_at = CASE
               WHEN desired_settlement.kind = 'void'
                 THEN COALESCE(intent.voided_at, NOW())
               ELSE NULL
             END,
             refund_unknown_at = NULL,
             money_review_reason = desired_settlement.review_reason,
             last_error = desired_settlement.review_reason,
             row_version = intent.row_version + 1,
             updated_at = NOW()
        FROM desired_settlement
       WHERE intent.id = desired_settlement.intent_id
         AND intent.state IN (
           'refunding',
           'refund_unknown',
           'refund_review',
           'refunded',
           'voided'
         )
         AND (
           desired_settlement.did_transition
           OR intent.state IS DISTINCT FROM
                desired_settlement.aggregate_state
           OR intent.refund_trans_id IS DISTINCT FROM
                desired_settlement.transaction_id
           OR intent.money_review_reason IS DISTINCT FROM
                desired_settlement.review_reason
         )
      RETURNING intent.id,
                intent.payment_id,
                intent.state,
                desired_settlement.terminal_state,
                desired_settlement.did_transition,
                desired_settlement.review_reason
    ),
    payment_transition AS (
      UPDATE payments AS payment
         SET status = intent_transition.state,
             updated_at = NOW() AT TIME ZONE 'UTC'
        FROM intent_transition
       WHERE payment.id = intent_transition.payment_id
         AND payment.status IN (
           'refunding',
           'refund_unknown',
           'refund_review',
           'refunded',
           'voided'
         )
      RETURNING payment.id
    ),
    settlement AS MATERIALIZED (
      SELECT intent_transition.terminal_state AS state,
             intent_transition.did_transition
        FROM intent_transition
        JOIN payment_transition
          ON payment_transition.id = intent_transition.payment_id
      UNION ALL
      SELECT desired_settlement.terminal_state AS state,
             desired_settlement.did_transition
        FROM desired_settlement
        JOIN tradesea_reset_purchase_intents AS intent
          ON intent.id = desired_settlement.intent_id
         AND intent.state = desired_settlement.aggregate_state
         AND intent.refund_trans_id =
               desired_settlement.transaction_id
         AND intent.money_review_reason IS NOT DISTINCT FROM
               desired_settlement.review_reason
        JOIN payments AS payment
          ON payment.id = desired_settlement.payment_id
         AND payment.status = desired_settlement.aggregate_state
        JOIN tradesea_reset_refund_attempts AS attempt
          ON attempt.intent_id = desired_settlement.intent_id
         AND attempt.id = intent.refund_attempt_id
         AND attempt.intent_id = intent.id
        JOIN observation_ready
          ON observation_ready.attempt_id = attempt.id
       WHERE attempt.state = 'succeeded'
         AND (
           attempt.terminal_observation_id = observation_ready.id
           OR EXISTS (
             SELECT 1
               FROM tradesea_reset_processor_observations AS terminal
              WHERE terminal.id = attempt.terminal_observation_id
                AND terminal.transaction_id =
                      observation_ready.transaction_id
                AND terminal.parent_transaction_id =
                      observation_ready.parent_transaction_id
                AND terminal.transaction_type =
                      observation_ready.transaction_type
                AND terminal.transaction_status =
                      observation_ready.transaction_status
                AND terminal.amount_cents =
                      observation_ready.amount_cents
                AND terminal.currency = observation_ready.currency
           )
         )
         AND NOT EXISTS (SELECT 1 FROM intent_transition)
       LIMIT 1
    )
    SELECT outcome_row.id::VARCHAR,
           outcome_row.disposition::VARCHAR,
           outcome_row.reason_code::VARCHAR,
           settlement.state::VARCHAR,
           settlement.did_transition
      FROM settlement;
    GET DIAGNOSTICS materialized_rows = ROW_COUNT;
    IF materialized_rows <> 1 THEN
      RAISE EXCEPTION
        'accepted TradeSea processor outcome did not materialize'
        USING
          ERRCODE = '55000',
          CONSTRAINT =
            'ck_tradesea_reset_processor_atomic_materialization';
    END IF;
  END
  $$;

  CREATE OR REPLACE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION
      'TradeSea reset processor evidence ledgers are append-only'
      USING ERRCODE = '55000';
  END
  $$;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_candidates_append_only
    ON tradesea_reset_processor_candidates;
  CREATE TRIGGER
    trg_tradesea_reset_processor_candidates_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_processor_candidates
  FOR EACH ROW
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_candidates
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_candidates_append_only;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_candidates_reject_truncate
    ON tradesea_reset_processor_candidates;
  CREATE TRIGGER
    trg_tradesea_reset_processor_candidates_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_processor_candidates
  FOR EACH STATEMENT
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_candidates
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_candidates_reject_truncate;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_identity_claims_append_only
    ON tradesea_reset_processor_identity_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_identity_claims_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_processor_identity_claims
  FOR EACH ROW
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_identity_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_identity_claims_append_only;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_identity_claims_reject_truncate
    ON tradesea_reset_processor_identity_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_identity_claims_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_processor_identity_claims
  FOR EACH STATEMENT
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_identity_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_identity_claims_reject_truncate;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_tx_claims_append_only
    ON tradesea_reset_processor_transaction_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_tx_claims_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_processor_transaction_claims
  FOR EACH ROW
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_transaction_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_tx_claims_append_only;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_tx_claims_reject_truncate
    ON tradesea_reset_processor_transaction_claims;
  CREATE TRIGGER
    trg_tradesea_reset_processor_tx_claims_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_processor_transaction_claims
  FOR EACH STATEMENT
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_transaction_claims
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_tx_claims_reject_truncate;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_outcomes_append_only
    ON tradesea_reset_processor_candidate_outcomes;
  CREATE TRIGGER
    trg_tradesea_reset_processor_outcomes_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_processor_candidate_outcomes
  FOR EACH ROW
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_candidate_outcomes
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_outcomes_append_only;

  DROP TRIGGER IF EXISTS
    trg_tradesea_reset_processor_outcomes_reject_truncate
    ON tradesea_reset_processor_candidate_outcomes;
  CREATE TRIGGER
    trg_tradesea_reset_processor_outcomes_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_processor_candidate_outcomes
  FOR EACH STATEMENT
  EXECUTE FUNCTION
    reject_tradesea_reset_processor_evidence_mutation();
  ALTER TABLE tradesea_reset_processor_candidate_outcomes
    ENABLE ALWAYS TRIGGER
      trg_tradesea_reset_processor_outcomes_reject_truncate;
`
