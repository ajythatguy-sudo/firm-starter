export const TRADESEA_RESET_VOID_NO_EFFECT_SCHEMA_SQL = `
  -- Versioned B3A migration: rebuild the money arbiters once, before the
  -- release gate can ever admit a customer purchase. Cold starts only assert
  -- these definitions after the migration marker commits.
  DROP INDEX IF EXISTS uq_tradesea_reset_refund_attempt_live;
  CREATE UNIQUE INDEX uq_tradesea_reset_refund_attempt_live
    ON tradesea_reset_refund_attempts(intent_id)
    WHERE state IN (
      'claimed',
      'in_flight',
      'submitted',
      'unknown',
      'not_approved',
      'needs_review'
    );

  DROP INDEX IF EXISTS
    uq_tradesea_reset_refund_attempt_issued_kind;
  CREATE UNIQUE INDEX
    uq_tradesea_reset_refund_attempt_issued_kind
    ON tradesea_reset_refund_attempts(
      processor_environment,
      parent_authnet_trans_id,
      kind
    )
    WHERE request_started_at IS NOT NULL;

  DROP INDEX IF EXISTS
    uq_tradesea_reset_refund_attempt_local_resolution;
  CREATE UNIQUE INDEX
    uq_tradesea_reset_refund_attempt_local_resolution
    ON tradesea_reset_refund_attempts(local_resolution_id)
    WHERE local_resolution_id IS NOT NULL;

  DROP INDEX IF EXISTS
    uq_tradesea_reset_refund_attempt_negative_response;
  CREATE UNIQUE INDEX
    uq_tradesea_reset_refund_attempt_negative_response
    ON tradesea_reset_refund_attempts(
      negative_response_observation_id
    )
    WHERE negative_response_observation_id IS NOT NULL;

  DROP INDEX IF EXISTS
    uq_tradesea_reset_refund_attempt_no_effect;
  CREATE UNIQUE INDEX
    uq_tradesea_reset_refund_attempt_no_effect
    ON tradesea_reset_refund_attempts(no_effect_observation_id)
    WHERE no_effect_observation_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS
    tradesea_reset_void_refusal_observations (
      id                       VARCHAR(71) PRIMARY KEY,
      intent_id                VARCHAR(50) NOT NULL,
      attempt_id               VARCHAR(20) NOT NULL,
      processor_environment    VARCHAR(10) NOT NULL,
      request_sha256           CHAR(64) NOT NULL,
      parent_transaction_id    VARCHAR(64) NOT NULL,
      merchant_reference_id    VARCHAR(20) NOT NULL,
      amount_cents             INTEGER NOT NULL,
      currency                 VARCHAR(10) NOT NULL,
      source                   VARCHAR(20) NOT NULL,
      event_type               VARCHAR(50) NOT NULL,
      response_code            VARCHAR(20) NOT NULL,
      response_transaction_id  VARCHAR(64),
      reason_code              VARCHAR(6) NOT NULL,
      response_sha256          CHAR(64) NOT NULL,
      evidence_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
      recorded_txid            BIGINT NOT NULL DEFAULT txid_current(),
      received_at              TIMESTAMPTZ NOT NULL
                                 DEFAULT clock_timestamp(),
      CONSTRAINT fk_trs_void_refusal_attempt
        FOREIGN KEY (attempt_id, intent_id)
        REFERENCES tradesea_reset_refund_attempts(id, intent_id)
        ON DELETE RESTRICT,
      CONSTRAINT fk_trs_void_refusal_intent
        FOREIGN KEY (intent_id)
        REFERENCES tradesea_reset_purchase_intents(id)
        ON DELETE RESTRICT,
      CONSTRAINT uq_trs_void_refusal_attempt
        UNIQUE (attempt_id),
      CONSTRAINT uq_trs_void_refusal_attempt_binding
        UNIQUE (id, attempt_id, intent_id),
      CONSTRAINT uq_trs_void_refusal_exact
        UNIQUE (
          id,
          intent_id,
          attempt_id,
          processor_environment,
          request_sha256,
          parent_transaction_id,
          merchant_reference_id,
          amount_cents,
          currency,
          recorded_txid
        ),
      CONSTRAINT ck_trs_void_refusal_id CHECK (
        id ~ '^anvrsp_[0-9a-f]{64}$'
      ),
      CONSTRAINT ck_trs_void_refusal_binding CHECK (
        processor_environment IN ('sandbox', 'production')
        AND request_sha256 ~ '^[0-9a-f]{64}$'
        AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
        AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
        AND amount_cents > 0
        AND currency = 'usd'
        AND recorded_txid > 0
      ),
      CONSTRAINT ck_trs_void_refusal_response CHECK (
        source = 'authnet_sync'
        AND event_type = 'authnet.sync.void.not_approved'
        AND response_code IN ('2', '3')
        AND (
          response_transaction_id IS NULL
          OR response_transaction_id ~ '^[1-9][0-9]{0,19}$'
        )
        AND reason_code ~ '^[0-9]{1,6}$'
        AND response_sha256 ~ '^[0-9a-f]{64}$'
      ),
      CONSTRAINT ck_trs_void_refusal_payload CHECK (
        evidence_json = '{}'::jsonb
      )
    );

  CREATE TABLE IF NOT EXISTS tradesea_reset_void_no_effect_probes (
    id                      VARCHAR(38) PRIMARY KEY,
    refusal_observation_id  VARCHAR(71) NOT NULL,
    intent_id               VARCHAR(50) NOT NULL,
    attempt_id              VARCHAR(20) NOT NULL,
    processor_environment   VARCHAR(10) NOT NULL,
    request_sha256          CHAR(64) NOT NULL,
    parent_transaction_id   VARCHAR(64) NOT NULL,
    merchant_reference_id   VARCHAR(20) NOT NULL,
    amount_cents            INTEGER NOT NULL,
    currency                VARCHAR(10) NOT NULL,
    refusal_recorded_txid   BIGINT NOT NULL,
    issued_txid             BIGINT NOT NULL DEFAULT txid_current(),
    started_at              TIMESTAMPTZ NOT NULL
                              DEFAULT clock_timestamp(),
    CONSTRAINT fk_trs_void_probe_refusal
      FOREIGN KEY (
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid
      )
      REFERENCES tradesea_reset_void_refusal_observations(
        id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        recorded_txid
      )
      ON DELETE RESTRICT,
    CONSTRAINT uq_trs_void_probe_refusal
      UNIQUE (refusal_observation_id),
    CONSTRAINT uq_trs_void_probe_attempt
      UNIQUE (attempt_id),
    CONSTRAINT uq_trs_void_probe_exact
      UNIQUE (
        id,
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid,
        issued_txid
      ),
    CONSTRAINT ck_trs_void_probe_id CHECK (
      id ~ '^anprb_[0-9a-f]{32}$'
    ),
    CONSTRAINT ck_trs_void_probe_binding CHECK (
      processor_environment IN ('sandbox', 'production')
      AND request_sha256 ~ '^[0-9a-f]{64}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
      AND amount_cents > 0
      AND currency = 'usd'
      AND refusal_recorded_txid > 0
      AND issued_txid > 0
      AND issued_txid <> refusal_recorded_txid
    )
  );

  CREATE TABLE IF NOT EXISTS
    tradesea_reset_settled_parent_observations (
      id                       VARCHAR(70) PRIMARY KEY,
      probe_id                 VARCHAR(38) NOT NULL,
      refusal_observation_id   VARCHAR(71) NOT NULL,
      intent_id                VARCHAR(50) NOT NULL,
      attempt_id               VARCHAR(20) NOT NULL,
      processor_environment    VARCHAR(10) NOT NULL,
      request_sha256           CHAR(64) NOT NULL,
      parent_transaction_id    VARCHAR(64) NOT NULL,
      merchant_reference_id    VARCHAR(20) NOT NULL,
      amount_cents             INTEGER NOT NULL,
      currency                 VARCHAR(10) NOT NULL,
      refusal_recorded_txid    BIGINT NOT NULL,
      probe_issued_txid        BIGINT NOT NULL,
      source                   VARCHAR(30) NOT NULL,
      event_type               VARCHAR(60) NOT NULL,
      transaction_id           VARCHAR(64) NOT NULL,
      transaction_type         VARCHAR(40) NOT NULL,
      transaction_status       VARCHAR(60) NOT NULL,
      response_code            SMALLINT NOT NULL,
      batch_id                 VARCHAR(64) NOT NULL,
      batch_settlement_time    TIMESTAMPTZ NOT NULL,
      payload_sha256           CHAR(64) NOT NULL,
      evidence_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
      recorded_txid            BIGINT NOT NULL DEFAULT txid_current(),
      received_at              TIMESTAMPTZ NOT NULL
                                 DEFAULT clock_timestamp(),
      CONSTRAINT fk_trs_settled_parent_probe
        FOREIGN KEY (
          probe_id,
          refusal_observation_id,
          intent_id,
          attempt_id,
          processor_environment,
          request_sha256,
          parent_transaction_id,
          merchant_reference_id,
          amount_cents,
          currency,
          refusal_recorded_txid,
          probe_issued_txid
        )
        REFERENCES tradesea_reset_void_no_effect_probes(
          id,
          refusal_observation_id,
          intent_id,
          attempt_id,
          processor_environment,
          request_sha256,
          parent_transaction_id,
          merchant_reference_id,
          amount_cents,
          currency,
          refusal_recorded_txid,
          issued_txid
        )
        ON DELETE RESTRICT,
      CONSTRAINT uq_trs_settled_parent_probe
        UNIQUE (probe_id),
      CONSTRAINT uq_trs_settled_attempt_binding
        UNIQUE (id, attempt_id, intent_id),
      CONSTRAINT ck_trs_settled_parent_id CHECK (
        id ~ '^anstl_[0-9a-f]{64}$'
      ),
      CONSTRAINT ck_trs_settled_parent_binding CHECK (
        processor_environment IN ('sandbox', 'production')
        AND request_sha256 ~ '^[0-9a-f]{64}$'
        AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
        AND transaction_id = parent_transaction_id
        AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
        AND amount_cents > 0
        AND currency = 'usd'
        AND refusal_recorded_txid > 0
        AND probe_issued_txid > 0
        AND recorded_txid > 0
        AND recorded_txid <> probe_issued_txid
      ),
      CONSTRAINT ck_trs_settled_parent_result CHECK (
        source = 'authnet_reporting'
        AND event_type = 'authnet.reporting.parent.settled'
        AND transaction_type = 'authCaptureTransaction'
        AND transaction_status = 'settledSuccessfully'
        AND response_code = 1
        AND batch_id ~ '^[1-9][0-9]{0,19}$'
        AND batch_settlement_time <= received_at
      ),
      CONSTRAINT ck_trs_settled_parent_payload CHECK (
        payload_sha256 ~ '^[0-9a-f]{64}$'
        AND evidence_json = '{}'::jsonb
      )
    );

  -- Remove child foreign keys before rebuilding the exact parent arbiters.
  -- This makes a schema rerun repair altered constraints without CASCADE.
  ALTER TABLE tradesea_reset_refund_attempts
    DROP CONSTRAINT IF EXISTS fk_trs_attempt_void_refusal,
    DROP CONSTRAINT IF EXISTS fk_trs_attempt_settled_parent;
  ALTER TABLE tradesea_reset_settled_parent_observations
    DROP CONSTRAINT IF EXISTS fk_trs_settled_parent_probe;
  ALTER TABLE tradesea_reset_void_no_effect_probes
    DROP CONSTRAINT IF EXISTS fk_trs_void_probe_refusal;

  ALTER TABLE tradesea_reset_void_refusal_observations
    DROP CONSTRAINT IF EXISTS fk_trs_void_refusal_attempt,
    DROP CONSTRAINT IF EXISTS fk_trs_void_refusal_intent,
    DROP CONSTRAINT IF EXISTS uq_trs_void_refusal_attempt,
    DROP CONSTRAINT IF EXISTS uq_trs_void_refusal_attempt_binding,
    DROP CONSTRAINT IF EXISTS uq_trs_void_refusal_exact,
    DROP CONSTRAINT IF EXISTS ck_trs_void_refusal_id,
    DROP CONSTRAINT IF EXISTS ck_trs_void_refusal_binding,
    DROP CONSTRAINT IF EXISTS ck_trs_void_refusal_response,
    DROP CONSTRAINT IF EXISTS ck_trs_void_refusal_payload,
    ADD CONSTRAINT fk_trs_void_refusal_attempt
      FOREIGN KEY (attempt_id, intent_id)
      REFERENCES tradesea_reset_refund_attempts(id, intent_id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT fk_trs_void_refusal_intent
      FOREIGN KEY (intent_id)
      REFERENCES tradesea_reset_purchase_intents(id)
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_trs_void_refusal_attempt
      UNIQUE (attempt_id),
    ADD CONSTRAINT uq_trs_void_refusal_attempt_binding
      UNIQUE (id, attempt_id, intent_id),
    ADD CONSTRAINT uq_trs_void_refusal_exact
      UNIQUE (
        id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        recorded_txid
      ),
    ADD CONSTRAINT ck_trs_void_refusal_id CHECK (
      id ~ '^anvrsp_[0-9a-f]{64}$'
    ),
    ADD CONSTRAINT ck_trs_void_refusal_binding CHECK (
      processor_environment IN ('sandbox', 'production')
      AND request_sha256 ~ '^[0-9a-f]{64}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
      AND amount_cents > 0
      AND currency = 'usd'
      AND recorded_txid > 0
    ),
    ADD CONSTRAINT ck_trs_void_refusal_response CHECK (
      source = 'authnet_sync'
      AND event_type = 'authnet.sync.void.not_approved'
      AND response_code IN ('2', '3')
      AND (
        response_transaction_id IS NULL
        OR response_transaction_id ~ '^[1-9][0-9]{0,19}$'
      )
      AND reason_code ~ '^[0-9]{1,6}$'
      AND response_sha256 ~ '^[0-9a-f]{64}$'
    ),
    ADD CONSTRAINT ck_trs_void_refusal_payload CHECK (
      evidence_json = '{}'::jsonb
    );

  ALTER TABLE tradesea_reset_void_no_effect_probes
    DROP CONSTRAINT IF EXISTS uq_trs_void_probe_refusal,
    DROP CONSTRAINT IF EXISTS uq_trs_void_probe_attempt,
    DROP CONSTRAINT IF EXISTS uq_trs_void_probe_exact,
    DROP CONSTRAINT IF EXISTS ck_trs_void_probe_id,
    DROP CONSTRAINT IF EXISTS ck_trs_void_probe_binding,
    ADD CONSTRAINT fk_trs_void_probe_refusal
      FOREIGN KEY (
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid
      )
      REFERENCES tradesea_reset_void_refusal_observations(
        id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        recorded_txid
      )
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_trs_void_probe_refusal
      UNIQUE (refusal_observation_id),
    ADD CONSTRAINT uq_trs_void_probe_attempt
      UNIQUE (attempt_id),
    ADD CONSTRAINT uq_trs_void_probe_exact
      UNIQUE (
        id,
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid,
        issued_txid
      ),
    ADD CONSTRAINT ck_trs_void_probe_id CHECK (
      id ~ '^anprb_[0-9a-f]{32}$'
    ),
    ADD CONSTRAINT ck_trs_void_probe_binding CHECK (
      processor_environment IN ('sandbox', 'production')
      AND request_sha256 ~ '^[0-9a-f]{64}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
      AND amount_cents > 0
      AND currency = 'usd'
      AND refusal_recorded_txid > 0
      AND issued_txid > 0
      AND issued_txid <> refusal_recorded_txid
    );

  ALTER TABLE tradesea_reset_settled_parent_observations
    DROP CONSTRAINT IF EXISTS uq_trs_settled_parent_probe,
    DROP CONSTRAINT IF EXISTS uq_trs_settled_attempt_binding,
    DROP CONSTRAINT IF EXISTS ck_trs_settled_parent_id,
    DROP CONSTRAINT IF EXISTS ck_trs_settled_parent_binding,
    DROP CONSTRAINT IF EXISTS ck_trs_settled_parent_result,
    DROP CONSTRAINT IF EXISTS ck_trs_settled_parent_payload,
    ADD CONSTRAINT fk_trs_settled_parent_probe
      FOREIGN KEY (
        probe_id,
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid,
        probe_issued_txid
      )
      REFERENCES tradesea_reset_void_no_effect_probes(
        id,
        refusal_observation_id,
        intent_id,
        attempt_id,
        processor_environment,
        request_sha256,
        parent_transaction_id,
        merchant_reference_id,
        amount_cents,
        currency,
        refusal_recorded_txid,
        issued_txid
      )
      ON DELETE RESTRICT,
    ADD CONSTRAINT uq_trs_settled_parent_probe
      UNIQUE (probe_id),
    ADD CONSTRAINT uq_trs_settled_attempt_binding
      UNIQUE (id, attempt_id, intent_id),
    ADD CONSTRAINT ck_trs_settled_parent_id CHECK (
      id ~ '^anstl_[0-9a-f]{64}$'
    ),
    ADD CONSTRAINT ck_trs_settled_parent_binding CHECK (
      processor_environment IN ('sandbox', 'production')
      AND request_sha256 ~ '^[0-9a-f]{64}$'
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND transaction_id = parent_transaction_id
      AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
      AND amount_cents > 0
      AND currency = 'usd'
      AND refusal_recorded_txid > 0
      AND probe_issued_txid > 0
      AND recorded_txid > 0
      AND recorded_txid <> probe_issued_txid
    ),
    ADD CONSTRAINT ck_trs_settled_parent_result CHECK (
      source = 'authnet_reporting'
      AND event_type = 'authnet.reporting.parent.settled'
      AND transaction_type = 'authCaptureTransaction'
      AND transaction_status = 'settledSuccessfully'
      AND response_code = 1
      AND batch_id ~ '^[1-9][0-9]{0,19}$'
      AND batch_settlement_time <= received_at
    ),
    ADD CONSTRAINT ck_trs_settled_parent_payload CHECK (
      payload_sha256 ~ '^[0-9a-f]{64}$'
      AND evidence_json = '{}'::jsonb
    );

  ALTER TABLE tradesea_reset_refund_attempts
    ADD CONSTRAINT fk_trs_attempt_void_refusal
      FOREIGN KEY (
        negative_response_observation_id,
        id,
        intent_id
      )
      REFERENCES tradesea_reset_void_refusal_observations(
        id,
        attempt_id,
        intent_id
      )
      ON DELETE RESTRICT,
    ADD CONSTRAINT fk_trs_attempt_settled_parent
      FOREIGN KEY (
        no_effect_observation_id,
        id,
        intent_id
      )
      REFERENCES tradesea_reset_settled_parent_observations(
        id,
        attempt_id,
        intent_id
      )
      ON DELETE RESTRICT;

  CREATE INDEX IF NOT EXISTS idx_trs_void_refusal_received
    ON tradesea_reset_void_refusal_observations(
      processor_environment,
      received_at
    );
  CREATE INDEX IF NOT EXISTS idx_trs_void_probe_started
    ON tradesea_reset_void_no_effect_probes(
      processor_environment,
      started_at
    );
  CREATE INDEX IF NOT EXISTS idx_trs_settled_parent_received
    ON tradesea_reset_settled_parent_observations(
      processor_environment,
      parent_transaction_id,
      received_at
    );

  CREATE OR REPLACE FUNCTION stamp_trs_void_refusal_observation()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  DECLARE
    exact_chain BOOLEAN;
  BEGIN
    NEW.recorded_txid := txid_current();
    NEW.received_at := clock_timestamp();

    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_refund_attempts AS attempt
        JOIN tradesea_reset_purchase_intents AS intent
          ON intent.id = attempt.intent_id
         AND intent.id = NEW.intent_id
         AND intent.refund_attempt_id = attempt.id
         AND intent.refund_kind = 'void'
         AND intent.authnet_trans_id = NEW.parent_transaction_id
         AND intent.authnet_ref_id = NEW.merchant_reference_id
         AND intent.amount_cents = NEW.amount_cents
         AND intent.currency = NEW.currency
                AND intent.state = 'refunding'
       WHERE attempt.id = NEW.attempt_id
         AND attempt.intent_id = NEW.intent_id
         AND attempt.kind = 'void'
         AND attempt.state = 'in_flight'
         AND attempt.negative_response_observation_id IS NULL
         AND attempt.no_effect_observation_id IS NULL
         AND attempt.terminal_observation_id IS NULL
         AND attempt.local_resolution_id IS NULL
         AND attempt.reconciled_at IS NULL
         AND attempt.processor_environment =
               NEW.processor_environment
         AND attempt.request_sha256 = NEW.request_sha256
         AND attempt.parent_authnet_trans_id =
               NEW.parent_transaction_id
         AND attempt.amount_cents = NEW.amount_cents
         AND attempt.currency = NEW.currency
         AND attempt.request_started_at IS NOT NULL
         AND NEW.received_at >= attempt.request_started_at
    ) INTO exact_chain;

    IF exact_chain IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea void refusal does not match one unresolved void call'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_void_refusal_exact_chain';
    END IF;
    RETURN NEW;
  END
  $$;

  CREATE OR REPLACE FUNCTION stamp_trs_void_no_effect_probe()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  DECLARE
    exact_chain BOOLEAN;
    refusal_received_at TIMESTAMPTZ;
  BEGIN
    NEW.issued_txid := txid_current();
    NEW.started_at := clock_timestamp();

    SELECT refusal.received_at,
           EXISTS (
             SELECT 1
               FROM tradesea_reset_refund_attempts AS attempt
               JOIN tradesea_reset_purchase_intents AS intent
                 ON intent.id = attempt.intent_id
                AND intent.id = NEW.intent_id
                AND intent.refund_attempt_id = attempt.id
                AND intent.refund_kind = 'void'
                AND intent.authnet_trans_id =
                      NEW.parent_transaction_id
                AND intent.authnet_ref_id =
                      NEW.merchant_reference_id
                AND intent.amount_cents = NEW.amount_cents
                AND intent.currency = NEW.currency
                AND intent.state = 'refund_review'
              WHERE attempt.id = NEW.attempt_id
                AND attempt.intent_id = NEW.intent_id
                AND attempt.kind = 'void'
                AND attempt.state = 'not_approved'
                AND attempt.negative_response_observation_id =
                      NEW.refusal_observation_id
                AND attempt.no_effect_observation_id IS NULL
                AND attempt.terminal_observation_id IS NULL
                AND attempt.local_resolution_id IS NULL
                AND attempt.reconciled_at IS NULL
                AND attempt.processor_environment =
                      NEW.processor_environment
                AND attempt.request_sha256 = NEW.request_sha256
                AND attempt.parent_authnet_trans_id =
                      NEW.parent_transaction_id
                AND attempt.amount_cents = NEW.amount_cents
                AND attempt.currency = NEW.currency
           )
      INTO refusal_received_at, exact_chain
      FROM tradesea_reset_void_refusal_observations AS refusal
     WHERE refusal.id = NEW.refusal_observation_id
       AND refusal.intent_id = NEW.intent_id
       AND refusal.attempt_id = NEW.attempt_id
       AND refusal.processor_environment =
             NEW.processor_environment
       AND refusal.request_sha256 = NEW.request_sha256
       AND refusal.parent_transaction_id =
             NEW.parent_transaction_id
       AND refusal.merchant_reference_id =
             NEW.merchant_reference_id
       AND refusal.amount_cents = NEW.amount_cents
       AND refusal.currency = NEW.currency
       AND refusal.recorded_txid = NEW.refusal_recorded_txid;

    IF exact_chain IS NOT TRUE
       OR refusal_received_at IS NULL
       OR NEW.issued_txid = NEW.refusal_recorded_txid
       OR NEW.started_at < refusal_received_at THEN
      RAISE EXCEPTION
        'TradeSea void no-effect probe lacks a committed refusal boundary'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_void_probe_exact_chain';
    END IF;
    RETURN NEW;
  END
  $$;

  CREATE OR REPLACE FUNCTION stamp_trs_settled_parent_observation()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  DECLARE
    exact_chain BOOLEAN;
    probe_started_at TIMESTAMPTZ;
  BEGIN
    NEW.recorded_txid := txid_current();
    NEW.received_at := clock_timestamp();

    SELECT probe.started_at,
           EXISTS (
             SELECT 1
               FROM tradesea_reset_refund_attempts AS attempt
               JOIN tradesea_reset_purchase_intents AS intent
                 ON intent.id = attempt.intent_id
                AND intent.id = NEW.intent_id
                AND intent.refund_attempt_id = attempt.id
                AND intent.refund_kind = 'void'
                AND intent.authnet_trans_id = NEW.transaction_id
                AND intent.authnet_ref_id =
                      NEW.merchant_reference_id
                AND intent.amount_cents = NEW.amount_cents
                AND intent.currency = NEW.currency
                AND intent.state = 'refund_review'
              WHERE attempt.id = NEW.attempt_id
                AND attempt.intent_id = NEW.intent_id
                AND attempt.kind = 'void'
                AND attempt.state = 'not_approved'
                AND attempt.negative_response_observation_id =
                      NEW.refusal_observation_id
                AND attempt.no_effect_observation_id IS NULL
                AND attempt.terminal_observation_id IS NULL
                AND attempt.local_resolution_id IS NULL
                AND attempt.reconciled_at IS NULL
                AND attempt.processor_environment =
                      NEW.processor_environment
                AND attempt.request_sha256 = NEW.request_sha256
                AND attempt.parent_authnet_trans_id =
                      NEW.transaction_id
                AND attempt.amount_cents = NEW.amount_cents
                AND attempt.currency = NEW.currency
           )
      INTO probe_started_at, exact_chain
      FROM tradesea_reset_void_no_effect_probes AS probe
     WHERE probe.id = NEW.probe_id
       AND probe.refusal_observation_id =
             NEW.refusal_observation_id
       AND probe.intent_id = NEW.intent_id
       AND probe.attempt_id = NEW.attempt_id
       AND probe.processor_environment =
             NEW.processor_environment
       AND probe.request_sha256 = NEW.request_sha256
       AND probe.parent_transaction_id =
             NEW.parent_transaction_id
       AND probe.merchant_reference_id =
             NEW.merchant_reference_id
       AND probe.amount_cents = NEW.amount_cents
       AND probe.currency = NEW.currency
       AND probe.refusal_recorded_txid =
             NEW.refusal_recorded_txid
       AND probe.issued_txid = NEW.probe_issued_txid;

    IF exact_chain IS NOT TRUE
       OR probe_started_at IS NULL
       OR NEW.recorded_txid = NEW.probe_issued_txid
       OR NEW.received_at < probe_started_at THEN
      RAISE EXCEPTION
        'TradeSea settled-parent observation lacks an issued probe boundary'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_settled_parent_exact_chain';
    END IF;
    RETURN NEW;
  END
  $$;

  CREATE OR REPLACE FUNCTION reject_trs_void_no_effect_mutation()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION
      'TradeSea void no-effect evidence ledgers are append-only'
      USING ERRCODE = '55000';
  END
  $$;

  CREATE OR REPLACE FUNCTION enforce_trs_void_refusal_materialization()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  DECLARE
    exact_materialization BOOLEAN;
  BEGIN
    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_refund_attempts AS attempt
       WHERE attempt.id = NEW.attempt_id
         AND attempt.intent_id = NEW.intent_id
         AND attempt.negative_response_observation_id = NEW.id
         AND attempt.state IN (
           'not_approved',
           'needs_review',
           'succeeded',
           'confirmed_no_effect'
         )
    ) INTO exact_materialization;

    IF exact_materialization IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea void refusal was not atomically materialized'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_void_refusal_materialized';
    END IF;
    RETURN NEW;
  END
  $$;

  CREATE OR REPLACE FUNCTION enforce_trs_settled_parent_materialization()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  AS $$
  DECLARE
    exact_materialization BOOLEAN;
  BEGIN
    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_refund_attempts AS attempt
       WHERE attempt.id = NEW.attempt_id
         AND attempt.intent_id = NEW.intent_id
         AND attempt.state = 'confirmed_no_effect'
         AND attempt.negative_response_observation_id =
               NEW.refusal_observation_id
         AND attempt.no_effect_observation_id = NEW.id
         AND attempt.terminal_observation_id IS NULL
         AND attempt.local_resolution_id IS NULL
         AND attempt.reconciled_at IS NOT NULL
    ) INTO exact_materialization;

    IF exact_materialization IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea settled-parent proof was not atomically materialized'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_settled_parent_materialized';
    END IF;
    RETURN NEW;
  END
  $$;

  DROP TRIGGER IF EXISTS trg_trs_void_refusals_admit
    ON tradesea_reset_void_refusal_observations;
  CREATE TRIGGER trg_trs_void_refusals_admit
  BEFORE INSERT
  ON tradesea_reset_void_refusal_observations
  FOR EACH ROW
  EXECUTE FUNCTION stamp_trs_void_refusal_observation();
  ALTER TABLE tradesea_reset_void_refusal_observations
    ENABLE ALWAYS TRIGGER trg_trs_void_refusals_admit;

  DROP TRIGGER IF EXISTS trg_trs_void_refusals_materialized
    ON tradesea_reset_void_refusal_observations;
  CREATE CONSTRAINT TRIGGER trg_trs_void_refusals_materialized
  AFTER INSERT
  ON tradesea_reset_void_refusal_observations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_trs_void_refusal_materialization();
  ALTER TABLE tradesea_reset_void_refusal_observations
    ENABLE ALWAYS TRIGGER trg_trs_void_refusals_materialized;

  DROP TRIGGER IF EXISTS trg_trs_void_refusals_append_only
    ON tradesea_reset_void_refusal_observations;
  CREATE TRIGGER trg_trs_void_refusals_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_void_refusal_observations
  FOR EACH ROW
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_void_refusal_observations
    ENABLE ALWAYS TRIGGER trg_trs_void_refusals_append_only;

  DROP TRIGGER IF EXISTS trg_trs_void_refusals_reject_truncate
    ON tradesea_reset_void_refusal_observations;
  CREATE TRIGGER trg_trs_void_refusals_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_void_refusal_observations
  FOR EACH STATEMENT
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_void_refusal_observations
    ENABLE ALWAYS TRIGGER trg_trs_void_refusals_reject_truncate;

  DROP TRIGGER IF EXISTS trg_trs_void_probes_admit
    ON tradesea_reset_void_no_effect_probes;
  CREATE TRIGGER trg_trs_void_probes_admit
  BEFORE INSERT
  ON tradesea_reset_void_no_effect_probes
  FOR EACH ROW
  EXECUTE FUNCTION stamp_trs_void_no_effect_probe();
  ALTER TABLE tradesea_reset_void_no_effect_probes
    ENABLE ALWAYS TRIGGER trg_trs_void_probes_admit;

  DROP TRIGGER IF EXISTS trg_trs_void_probes_append_only
    ON tradesea_reset_void_no_effect_probes;
  CREATE TRIGGER trg_trs_void_probes_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_void_no_effect_probes
  FOR EACH ROW
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_void_no_effect_probes
    ENABLE ALWAYS TRIGGER trg_trs_void_probes_append_only;

  DROP TRIGGER IF EXISTS trg_trs_void_probes_reject_truncate
    ON tradesea_reset_void_no_effect_probes;
  CREATE TRIGGER trg_trs_void_probes_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_void_no_effect_probes
  FOR EACH STATEMENT
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_void_no_effect_probes
    ENABLE ALWAYS TRIGGER trg_trs_void_probes_reject_truncate;

  DROP TRIGGER IF EXISTS trg_trs_settled_parents_admit
    ON tradesea_reset_settled_parent_observations;
  CREATE TRIGGER trg_trs_settled_parents_admit
  BEFORE INSERT
  ON tradesea_reset_settled_parent_observations
  FOR EACH ROW
  EXECUTE FUNCTION stamp_trs_settled_parent_observation();
  ALTER TABLE tradesea_reset_settled_parent_observations
    ENABLE ALWAYS TRIGGER trg_trs_settled_parents_admit;

  DROP TRIGGER IF EXISTS trg_trs_settled_parents_materialized
    ON tradesea_reset_settled_parent_observations;
  CREATE CONSTRAINT TRIGGER trg_trs_settled_parents_materialized
  AFTER INSERT
  ON tradesea_reset_settled_parent_observations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_trs_settled_parent_materialization();
  ALTER TABLE tradesea_reset_settled_parent_observations
    ENABLE ALWAYS TRIGGER trg_trs_settled_parents_materialized;

  DROP TRIGGER IF EXISTS trg_trs_settled_parents_append_only
    ON tradesea_reset_settled_parent_observations;
  CREATE TRIGGER trg_trs_settled_parents_append_only
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_settled_parent_observations
  FOR EACH ROW
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_settled_parent_observations
    ENABLE ALWAYS TRIGGER trg_trs_settled_parents_append_only;

  DROP TRIGGER IF EXISTS trg_trs_settled_parents_reject_truncate
    ON tradesea_reset_settled_parent_observations;
  CREATE TRIGGER trg_trs_settled_parents_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_settled_parent_observations
  FOR EACH STATEMENT
  EXECUTE FUNCTION reject_trs_void_no_effect_mutation();
  ALTER TABLE tradesea_reset_settled_parent_observations
    ENABLE ALWAYS TRIGGER trg_trs_settled_parents_reject_truncate;
`

export const TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL = `
  DO $$
  DECLARE
    invalid_columns TEXT;
    invalid_constraints TEXT;
    invalid_checks TEXT;
    invalid_indexes TEXT;
    invalid_functions TEXT;
    invalid_triggers TEXT;
  BEGIN
    WITH expected(relation_name, signature) AS (
      VALUES
        (
          'tradesea_reset_void_refusal_observations',
          $sig$id:character varying(71):true:|intent_id:character varying(50):true:|attempt_id:character varying(20):true:|processor_environment:character varying(10):true:|request_sha256:character(64):true:|parent_transaction_id:character varying(64):true:|merchant_reference_id:character varying(20):true:|amount_cents:integer:true:|currency:character varying(10):true:|source:character varying(20):true:|event_type:character varying(50):true:|response_code:character varying(20):true:|response_transaction_id:character varying(64):false:|reason_code:character varying(6):true:|response_sha256:character(64):true:|evidence_json:jsonb:true:'{}'::jsonb|recorded_txid:bigint:true:txid_current()|received_at:timestamp with time zone:true:clock_timestamp()$sig$
        ),
        (
          'tradesea_reset_void_no_effect_probes',
          $sig$id:character varying(38):true:|refusal_observation_id:character varying(71):true:|intent_id:character varying(50):true:|attempt_id:character varying(20):true:|processor_environment:character varying(10):true:|request_sha256:character(64):true:|parent_transaction_id:character varying(64):true:|merchant_reference_id:character varying(20):true:|amount_cents:integer:true:|currency:character varying(10):true:|refusal_recorded_txid:bigint:true:|issued_txid:bigint:true:txid_current()|started_at:timestamp with time zone:true:clock_timestamp()$sig$
        ),
        (
          'tradesea_reset_settled_parent_observations',
          $sig$id:character varying(70):true:|probe_id:character varying(38):true:|refusal_observation_id:character varying(71):true:|intent_id:character varying(50):true:|attempt_id:character varying(20):true:|processor_environment:character varying(10):true:|request_sha256:character(64):true:|parent_transaction_id:character varying(64):true:|merchant_reference_id:character varying(20):true:|amount_cents:integer:true:|currency:character varying(10):true:|refusal_recorded_txid:bigint:true:|probe_issued_txid:bigint:true:|source:character varying(30):true:|event_type:character varying(60):true:|transaction_id:character varying(64):true:|transaction_type:character varying(40):true:|transaction_status:character varying(60):true:|response_code:smallint:true:|batch_id:character varying(64):true:|batch_settlement_time:timestamp with time zone:true:|payload_sha256:character(64):true:|evidence_json:jsonb:true:'{}'::jsonb|recorded_txid:bigint:true:txid_current()|received_at:timestamp with time zone:true:clock_timestamp()$sig$
        )
    )
    SELECT STRING_AGG(expected.relation_name, ', ')
      INTO invalid_columns
      FROM expected
      LEFT JOIN LATERAL (
        SELECT STRING_AGG(
                 attribute.attname || ':' ||
                 FORMAT_TYPE(attribute.atttypid, attribute.atttypmod) || ':' ||
                 attribute.attnotnull::TEXT || ':' ||
                 COALESCE(
                   PG_GET_EXPR(default_value.adbin, default_value.adrelid),
                   ''
                 ),
                 '|'
                 ORDER BY attribute.attnum
               ) AS signature
          FROM pg_attribute AS attribute
          LEFT JOIN pg_attrdef AS default_value
            ON default_value.adrelid = attribute.attrelid
           AND default_value.adnum = attribute.attnum
         WHERE attribute.attrelid = TO_REGCLASS(expected.relation_name)
           AND attribute.attnum > 0
           AND NOT attribute.attisdropped
      ) AS installed ON TRUE
     WHERE installed.signature IS DISTINCT FROM expected.signature;

    IF invalid_columns IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect column contracts are invalid: %',
        invalid_columns
        USING ERRCODE = '55000';
    END IF;

    WITH expected(column_name, type_name, is_not_null, default_expression) AS (
      VALUES
        (
          'negative_response_observation_id',
          'character varying(100)',
          FALSE,
          NULL
        ),
        (
          'no_effect_observation_id',
          'character varying(100)',
          FALSE,
          NULL
        )
    )
    SELECT STRING_AGG(expected.column_name, ', ')
      INTO invalid_columns
      FROM expected
      LEFT JOIN pg_attribute AS installed
        ON installed.attrelid =
             TO_REGCLASS('tradesea_reset_refund_attempts')
       AND installed.attname = expected.column_name
       AND installed.attnum > 0
       AND NOT installed.attisdropped
      LEFT JOIN pg_attrdef AS default_value
        ON default_value.adrelid = installed.attrelid
       AND default_value.adnum = installed.attnum
     WHERE installed.attnum IS NULL
        OR FORMAT_TYPE(installed.atttypid, installed.atttypmod) <>
             expected.type_name
        OR installed.attnotnull IS DISTINCT FROM expected.is_not_null
        OR PG_GET_EXPR(default_value.adbin, default_value.adrelid)
             IS DISTINCT FROM expected.default_expression;

    IF invalid_columns IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect attempt columns are invalid: %',
        invalid_columns
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      constraint_name,
      constraint_type,
      local_columns,
      foreign_relation,
      foreign_columns
    ) AS (
      VALUES
        ('tradesea_reset_void_refusal_observations',
         'tradesea_reset_void_refusal_observations_pkey',
         'p', ARRAY['id'], NULL, NULL),
        ('tradesea_reset_void_refusal_observations',
         'fk_trs_void_refusal_attempt',
         'f', ARRAY['attempt_id', 'intent_id'],
         'tradesea_reset_refund_attempts', ARRAY['id', 'intent_id']),
        ('tradesea_reset_void_refusal_observations',
         'fk_trs_void_refusal_intent',
         'f', ARRAY['intent_id'],
         'tradesea_reset_purchase_intents', ARRAY['id']),
        ('tradesea_reset_void_refusal_observations',
         'uq_trs_void_refusal_attempt',
         'u', ARRAY['attempt_id'], NULL, NULL),
        ('tradesea_reset_void_refusal_observations',
         'uq_trs_void_refusal_attempt_binding',
         'u', ARRAY['id', 'attempt_id', 'intent_id'], NULL, NULL),
        ('tradesea_reset_void_refusal_observations',
         'uq_trs_void_refusal_exact',
         'u', ARRAY[
           'id', 'intent_id', 'attempt_id', 'processor_environment',
           'request_sha256', 'parent_transaction_id',
           'merchant_reference_id', 'amount_cents', 'currency',
           'recorded_txid'
         ], NULL, NULL),
        ('tradesea_reset_void_no_effect_probes',
         'tradesea_reset_void_no_effect_probes_pkey',
         'p', ARRAY['id'], NULL, NULL),
        ('tradesea_reset_void_no_effect_probes',
         'fk_trs_void_probe_refusal',
         'f', ARRAY[
           'refusal_observation_id', 'intent_id', 'attempt_id',
           'processor_environment', 'request_sha256',
           'parent_transaction_id', 'merchant_reference_id',
           'amount_cents', 'currency', 'refusal_recorded_txid'
         ], 'tradesea_reset_void_refusal_observations', ARRAY[
           'id', 'intent_id', 'attempt_id', 'processor_environment',
           'request_sha256', 'parent_transaction_id',
           'merchant_reference_id', 'amount_cents', 'currency',
           'recorded_txid'
         ]),
        ('tradesea_reset_void_no_effect_probes',
         'uq_trs_void_probe_refusal',
         'u', ARRAY['refusal_observation_id'], NULL, NULL),
        ('tradesea_reset_void_no_effect_probes',
         'uq_trs_void_probe_attempt',
         'u', ARRAY['attempt_id'], NULL, NULL),
        ('tradesea_reset_void_no_effect_probes',
         'uq_trs_void_probe_exact',
         'u', ARRAY[
           'id', 'refusal_observation_id', 'intent_id', 'attempt_id',
           'processor_environment', 'request_sha256',
           'parent_transaction_id', 'merchant_reference_id',
           'amount_cents', 'currency', 'refusal_recorded_txid',
           'issued_txid'
         ], NULL, NULL),
        ('tradesea_reset_settled_parent_observations',
         'tradesea_reset_settled_parent_observations_pkey',
         'p', ARRAY['id'], NULL, NULL),
        ('tradesea_reset_settled_parent_observations',
         'fk_trs_settled_parent_probe',
         'f', ARRAY[
           'probe_id', 'refusal_observation_id', 'intent_id', 'attempt_id',
           'processor_environment', 'request_sha256',
           'parent_transaction_id', 'merchant_reference_id',
           'amount_cents', 'currency', 'refusal_recorded_txid',
           'probe_issued_txid'
         ], 'tradesea_reset_void_no_effect_probes', ARRAY[
           'id', 'refusal_observation_id', 'intent_id', 'attempt_id',
           'processor_environment', 'request_sha256',
           'parent_transaction_id', 'merchant_reference_id',
           'amount_cents', 'currency', 'refusal_recorded_txid',
           'issued_txid'
         ]),
        ('tradesea_reset_settled_parent_observations',
         'uq_trs_settled_parent_probe',
         'u', ARRAY['probe_id'], NULL, NULL),
        ('tradesea_reset_settled_parent_observations',
         'uq_trs_settled_attempt_binding',
         'u', ARRAY['id', 'attempt_id', 'intent_id'], NULL, NULL),
        ('tradesea_reset_refund_attempts',
         'fk_trs_attempt_void_refusal',
         'f', ARRAY[
           'negative_response_observation_id', 'id', 'intent_id'
         ], 'tradesea_reset_void_refusal_observations', ARRAY[
           'id', 'attempt_id', 'intent_id'
         ]),
        ('tradesea_reset_refund_attempts',
         'fk_trs_attempt_settled_parent',
         'f', ARRAY[
           'no_effect_observation_id', 'id', 'intent_id'
         ], 'tradesea_reset_settled_parent_observations', ARRAY[
           'id', 'attempt_id', 'intent_id'
         ])
    )
    SELECT STRING_AGG(
             expected.relation_name || '.' || expected.constraint_name,
             ', '
           )
      INTO invalid_constraints
      FROM expected
      LEFT JOIN pg_constraint AS installed
        ON installed.conrelid = TO_REGCLASS(expected.relation_name)
       AND installed.conname = expected.constraint_name
      LEFT JOIN LATERAL (
        SELECT ARRAY_AGG(attribute.attname ORDER BY key.ordinality)::TEXT[]
                 AS columns
          FROM UNNEST(installed.conkey)
               WITH ORDINALITY AS key(attnum, ordinality)
          JOIN pg_attribute AS attribute
            ON attribute.attrelid = installed.conrelid
           AND attribute.attnum = key.attnum
      ) AS local_key ON TRUE
      LEFT JOIN LATERAL (
        SELECT ARRAY_AGG(attribute.attname ORDER BY key.ordinality)::TEXT[]
                 AS columns
          FROM UNNEST(installed.confkey)
               WITH ORDINALITY AS key(attnum, ordinality)
          JOIN pg_attribute AS attribute
            ON attribute.attrelid = installed.confrelid
           AND attribute.attnum = key.attnum
      ) AS foreign_key ON TRUE
      LEFT JOIN pg_index AS arbiter
        ON arbiter.indexrelid = installed.conindid
     WHERE installed.oid IS NULL
        OR installed.contype::TEXT <> expected.constraint_type
        OR installed.convalidated IS NOT TRUE
        OR installed.condeferrable
        OR installed.condeferred
        OR local_key.columns IS DISTINCT FROM expected.local_columns
        OR (
          expected.constraint_type = 'f'
          AND (
            installed.confrelid IS DISTINCT FROM
                  TO_REGCLASS(expected.foreign_relation)
            OR foreign_key.columns IS DISTINCT FROM
                  expected.foreign_columns
            OR installed.confdeltype <> 'r'
            OR installed.confupdtype <> 'a'
          )
        )
        OR (
          expected.constraint_type IN ('p', 'u')
          AND (
            installed.conindid = 0
            OR arbiter.indisunique IS NOT TRUE
            OR arbiter.indisvalid IS NOT TRUE
            OR arbiter.indisready IS NOT TRUE
            OR arbiter.indislive IS NOT TRUE
          )
        );

    IF invalid_constraints IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect key constraints are invalid: %',
        invalid_constraints
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      constraint_name,
      definition_sha256
    ) AS (
      VALUES
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_request',
         '0870c898c668cb278c1cd0ce31dbabb6a841ae44db2e69bb210ac99bfd05b387'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_response',
         'd5cab322bf61d200b69459e0d378068dcd25def439a4ea038d7f0e59ef7aac79'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_review',
         'e510b7e339afcc0989449e4b2fd91c2bce3b1a9a80b697064d7d11a159a6807b'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_state',
         '640ccf769cfbf235ad752e2907b00eb94fc7bf7c6b513b73ffb0b08432244261'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_terminal',
         'bd655b9fc46b0cdae483d71821a797fef0042771cf0ea0eabfdd5da9c676a00f'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_time_order',
         'b7a596e09924c61ec73194b3b5071911287d22f9c3102bd74ef311b8f134bca5'),
        ('tradesea_reset_refund_attempts',
         'ck_tradesea_reset_refund_attempt_unknown',
         '358de9964321f97080dcbaab371f184b34e7abc51a0f4371d6bd5399ee29cc87'),
        ('tradesea_reset_void_refusal_observations',
         'ck_trs_void_refusal_id',
         'd317b24a854caa68586c84bc946c53f25b94f975d2ed20a1c1468e0ff426bc87'),
        ('tradesea_reset_void_refusal_observations',
         'ck_trs_void_refusal_binding',
         'e250b6f38f50d439d79db8eac6f0af0765f79f1dd4317ead3b88c54c9ac9837d'),
        ('tradesea_reset_void_refusal_observations',
         'ck_trs_void_refusal_response',
         '05e264a34fb0d317def84df607e403b2cd8c9ad724e9a1d22030194fd640f7df'),
        ('tradesea_reset_void_refusal_observations',
         'ck_trs_void_refusal_payload',
         'f17b5d83c5efa864f2ddc5e6a474de7a616d2204238dfcd378180e277b963bc0'),
        ('tradesea_reset_void_no_effect_probes',
         'ck_trs_void_probe_id',
         '90ac058846e3057682617d3ddbc12602a9eef996cb02778673d28a3663d7041b'),
        ('tradesea_reset_void_no_effect_probes',
         'ck_trs_void_probe_binding',
         '4945efb12e21fff5e976c35674367d08e606766a558e2f63c8dd4fa218b4e446'),
        ('tradesea_reset_settled_parent_observations',
         'ck_trs_settled_parent_id',
         '1f1b288d9f031a20252f8f83ced4c88cdb753126883eb694f32067dd12ecbe83'),
        ('tradesea_reset_settled_parent_observations',
         'ck_trs_settled_parent_binding',
         'e39a182c123f84c3dd86d1dab175783a43140be3af710aa1d93e678a2a5d6f95'),
        ('tradesea_reset_settled_parent_observations',
         'ck_trs_settled_parent_result',
         '5a30b1a7510105e40e7f42b3f2dfafa33f437e93f91b29b42f97cd2d512cc08d'),
        ('tradesea_reset_settled_parent_observations',
         'ck_trs_settled_parent_payload',
         '1bebc6a499e9fe5e88623bf174633cf03a3853ad9aa1c3bb5086a59043d0ab03')
    )
    SELECT STRING_AGG(
             expected.relation_name || '.' || expected.constraint_name,
             ', '
           )
      INTO invalid_checks
      FROM expected
      LEFT JOIN pg_constraint AS installed
        ON installed.conrelid = TO_REGCLASS(expected.relation_name)
       AND installed.conname = expected.constraint_name
      LEFT JOIN LATERAL (
        SELECT ENCODE(
                 SHA256(
                   CONVERT_TO(
                     PG_GET_CONSTRAINTDEF(installed.oid),
                     'UTF8'
                   )
                 ),
                 'hex'
               ) AS definition_sha256
      ) AS rendered ON TRUE
     WHERE installed.oid IS NULL
        OR installed.contype <> 'c'
        OR installed.convalidated IS NOT TRUE
        OR installed.condeferrable
        OR installed.condeferred
        OR rendered.definition_sha256 IS DISTINCT FROM
             expected.definition_sha256;

    IF invalid_checks IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect check constraints are invalid: %',
        invalid_checks
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      index_name,
      relation_name,
      must_be_unique,
      key_columns,
      predicate_sha256
    ) AS (
      VALUES
        ('uq_tradesea_reset_refund_attempt_live',
         'tradesea_reset_refund_attempts', TRUE,
         ARRAY['intent_id'],
         '4f6b3bedf9e5f8af8af168055f8f72fdd7060e910520fe92cf355196ef38e5e4'),
        ('uq_tradesea_reset_refund_attempt_issued_kind',
         'tradesea_reset_refund_attempts', TRUE,
         ARRAY[
           'processor_environment', 'parent_authnet_trans_id', 'kind'
         ],
         '516e475b30dc4d970e0873a43ec38f9dc91823453a1eeb7f1c7b091f1c584076'),
        ('uq_tradesea_reset_refund_attempt_local_resolution',
         'tradesea_reset_refund_attempts', TRUE,
         ARRAY['local_resolution_id'],
         '9b6964df79ca2ac9358b5490fc0e99ee4e076ca450880ef71b7dd367f1cf1d68'),
        ('uq_tradesea_reset_refund_attempt_negative_response',
         'tradesea_reset_refund_attempts', TRUE,
         ARRAY['negative_response_observation_id'],
         '41af1bdb017a61c41453e410de373bda05168689468a9f79b4f3b002a32adb53'),
        ('uq_tradesea_reset_refund_attempt_no_effect',
         'tradesea_reset_refund_attempts', TRUE,
         ARRAY['no_effect_observation_id'],
         'c104b55451beb92828d4c5c6811b24335800b8d6668195015a2e21e1d79998c6'),
        ('idx_trs_void_refusal_received',
         'tradesea_reset_void_refusal_observations', FALSE,
         ARRAY['processor_environment', 'received_at'],
         'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'),
        ('idx_trs_void_probe_started',
         'tradesea_reset_void_no_effect_probes', FALSE,
         ARRAY['processor_environment', 'started_at'],
         'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'),
        ('idx_trs_settled_parent_received',
         'tradesea_reset_settled_parent_observations', FALSE,
         ARRAY[
           'processor_environment', 'parent_transaction_id', 'received_at'
         ],
         'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    )
    SELECT STRING_AGG(expected.index_name, ', ')
      INTO invalid_indexes
      FROM expected
      LEFT JOIN pg_class AS index_relation
        ON index_relation.oid = TO_REGCLASS(expected.index_name)
      LEFT JOIN pg_index AS installed
        ON installed.indexrelid = index_relation.oid
      LEFT JOIN LATERAL (
        SELECT ARRAY_AGG(attribute.attname ORDER BY key.ordinality)::TEXT[]
                 AS columns
          FROM UNNEST(installed.indkey)
               WITH ORDINALITY AS key(attnum, ordinality)
          JOIN pg_attribute AS attribute
            ON attribute.attrelid = installed.indrelid
           AND attribute.attnum = key.attnum
         WHERE key.ordinality <= installed.indnkeyatts
      ) AS installed_key ON TRUE
      LEFT JOIN LATERAL (
        SELECT ENCODE(
                 SHA256(
                   CONVERT_TO(
                     COALESCE(
                       PG_GET_EXPR(installed.indpred, installed.indrelid),
                       ''
                     ),
                     'UTF8'
                   )
                 ),
                 'hex'
               ) AS predicate_sha256
      ) AS rendered ON TRUE
     WHERE installed.indexrelid IS NULL
        OR installed.indrelid IS DISTINCT FROM
              TO_REGCLASS(expected.relation_name)
        OR installed.indisunique IS DISTINCT FROM expected.must_be_unique
        OR installed.indisvalid IS NOT TRUE
        OR installed.indisready IS NOT TRUE
        OR installed.indislive IS NOT TRUE
        OR installed.indexprs IS NOT NULL
        OR installed.indnkeyatts <> CARDINALITY(expected.key_columns)
        OR installed_key.columns IS DISTINCT FROM expected.key_columns
        OR rendered.predicate_sha256 IS DISTINCT FROM
             expected.predicate_sha256;

    IF invalid_indexes IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect indexes are invalid: %',
        invalid_indexes
        USING ERRCODE = '55000';
    END IF;

    WITH expected(function_signature, source_sha256) AS (
      VALUES
        (
          'enforce_tradesea_reset_refund_attempt_admission()',
          'a82e022e2ee7500c7b508a41af6ac5c3988b0759fa338ea7081d46244edcdb78'
        ),
        (
          'enforce_tradesea_reset_refund_attempt_history()',
          '1653d990e0dc59957278421a24ece417482d1df5a0b71989fd1ca3af289fc96f'
        ),
        (
          'enforce_tradesea_reset_refund_chain()',
          '25d32e42edcd16f95aef7cf626e0d8aa0d1496356defaba4087fcc70bbdaee9f'
        ),
        (
          'enforce_trs_settled_parent_materialization()',
          '404c5b38c6cdcee212a22c9f5c80cb0593990161f927462d2497f407f835ab77'
        ),
        (
          'enforce_trs_void_refusal_materialization()',
          '0c7218c3157fdf1f5a7a33344777cb5c012e378d859d75f990752617946a431b'
        ),
        (
          'reject_trs_void_no_effect_mutation()',
          '0b04eddc00ca52bc04332d9a581e321ad3f44b23cb9f2ed89f72a8a0acae5b2a'
        ),
        (
          'stamp_trs_settled_parent_observation()',
          'fa23068d9309b744fd0ef755eea5df42535b4a4ef39f26928c15a50dfa9ec2bc'
        ),
        (
          'stamp_trs_void_no_effect_probe()',
          '81f944cfaecb95353f47a21239a2f9116ce0b65051c7d236963a2d7c2fc9d090'
        ),
        (
          'stamp_trs_void_refusal_observation()',
          'e90652ad982f0f96d39468e7a613bd01e72c99fa284bdf25fdc016b68542bb26'
        )
    )
    SELECT STRING_AGG(expected.function_signature, ', ')
      INTO invalid_functions
      FROM expected
      LEFT JOIN pg_proc AS installed
        ON installed.oid = TO_REGPROCEDURE(expected.function_signature)
      LEFT JOIN pg_language AS language
        ON language.oid = installed.prolang
     WHERE installed.oid IS NULL
        OR language.lanname <> 'plpgsql'
        OR installed.prokind <> 'f'
        OR installed.prorettype <> 'trigger'::REGTYPE
        OR installed.pronargs <> 0
        OR installed.proretset
        OR installed.provolatile <> 'v'
        OR installed.prosecdef
        OR installed.proleakproof
        OR installed.proparallel <> 'u'
        OR installed.proconfig IS NOT NULL
        OR ENCODE(
             SHA256(CONVERT_TO(installed.prosrc, 'UTF8')),
             'hex'
           ) IS DISTINCT FROM expected.source_sha256;

    IF invalid_functions IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect function contracts are invalid: %',
        invalid_functions
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      trigger_name,
      relation_name,
      function_signature,
      trigger_type,
      must_be_deferred
    ) AS (
      VALUES
        ('trg_tradesea_reset_refund_attempt_admission',
         'tradesea_reset_refund_attempts',
         'enforce_tradesea_reset_refund_attempt_admission()', 7, FALSE),
        ('trg_tradesea_reset_refund_attempt_history',
         'tradesea_reset_refund_attempts',
         'enforce_tradesea_reset_refund_attempt_history()', 27, FALSE),
        ('trg_tradesea_reset_refund_attempts_reject_truncate',
         'tradesea_reset_refund_attempts',
         'enforce_tradesea_reset_refund_attempt_history()', 34, FALSE),
        ('trg_tradesea_reset_intent_refund_chain',
         'tradesea_reset_purchase_intents',
         'enforce_tradesea_reset_refund_chain()', 21, TRUE),
        ('trg_tradesea_reset_attempt_refund_chain',
         'tradesea_reset_refund_attempts',
         'enforce_tradesea_reset_refund_chain()', 29, TRUE),
        ('trg_trs_void_refusals_admit',
         'tradesea_reset_void_refusal_observations',
         'stamp_trs_void_refusal_observation()', 7, FALSE),
        ('trg_trs_void_refusals_materialized',
         'tradesea_reset_void_refusal_observations',
         'enforce_trs_void_refusal_materialization()', 5, TRUE),
        ('trg_trs_void_refusals_append_only',
         'tradesea_reset_void_refusal_observations',
         'reject_trs_void_no_effect_mutation()', 27, FALSE),
        ('trg_trs_void_refusals_reject_truncate',
         'tradesea_reset_void_refusal_observations',
         'reject_trs_void_no_effect_mutation()', 34, FALSE),
        ('trg_trs_void_probes_admit',
         'tradesea_reset_void_no_effect_probes',
         'stamp_trs_void_no_effect_probe()', 7, FALSE),
        ('trg_trs_void_probes_append_only',
         'tradesea_reset_void_no_effect_probes',
         'reject_trs_void_no_effect_mutation()', 27, FALSE),
        ('trg_trs_void_probes_reject_truncate',
         'tradesea_reset_void_no_effect_probes',
         'reject_trs_void_no_effect_mutation()', 34, FALSE),
        ('trg_trs_settled_parents_admit',
         'tradesea_reset_settled_parent_observations',
         'stamp_trs_settled_parent_observation()', 7, FALSE),
        ('trg_trs_settled_parents_materialized',
         'tradesea_reset_settled_parent_observations',
         'enforce_trs_settled_parent_materialization()', 5, TRUE),
        ('trg_trs_settled_parents_append_only',
         'tradesea_reset_settled_parent_observations',
         'reject_trs_void_no_effect_mutation()', 27, FALSE),
        ('trg_trs_settled_parents_reject_truncate',
         'tradesea_reset_settled_parent_observations',
         'reject_trs_void_no_effect_mutation()', 34, FALSE)
    )
    SELECT STRING_AGG(expected.trigger_name, ', ')
      INTO invalid_triggers
      FROM expected
      LEFT JOIN pg_trigger AS installed
        ON installed.tgname = expected.trigger_name
       AND installed.tgrelid = TO_REGCLASS(expected.relation_name)
       AND NOT installed.tgisinternal
     WHERE installed.oid IS NULL
        OR installed.tgenabled <> 'A'
        OR installed.tgfoid IS DISTINCT FROM
              TO_REGPROCEDURE(expected.function_signature)
        OR installed.tgtype <> expected.trigger_type
        OR installed.tgdeferrable IS DISTINCT FROM
              expected.must_be_deferred
        OR installed.tginitdeferred IS DISTINCT FROM
              expected.must_be_deferred;

    IF invalid_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea void no-effect trigger contracts are invalid: %',
        invalid_triggers
        USING ERRCODE = '55000';
    END IF;
  END
  $$
`

export const TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY =
  '2026-07-31-tradesea-reset-void-no-effect-search-path-v1'

export const TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_SCHEMA_SQL = `
  ALTER FUNCTION
    public.enforce_tradesea_reset_refund_attempt_admission()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_refund_attempt_history()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_refund_chain()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_trs_settled_parent_materialization()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_trs_void_refusal_materialization()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.reject_trs_void_no_effect_mutation()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.stamp_trs_settled_parent_observation()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.stamp_trs_void_no_effect_probe()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.stamp_trs_void_refusal_observation()
    SET search_path = pg_catalog, public, pg_temp;
`

const FROZEN_FUNCTION_CONFIG_PREDICATE =
  'OR installed.proconfig IS NOT NULL'

function withB3aFunctionConfigPredicate(
  predicate: string,
): string {
  const first = TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL
    .indexOf(FROZEN_FUNCTION_CONFIG_PREDICATE)
  const last = TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL
    .lastIndexOf(FROZEN_FUNCTION_CONFIG_PREDICATE)
  if (first < 0 || first !== last) {
    throw new Error(
      'TradeSea B3A function-config assertion template is ambiguous',
    )
  }
  return (
    TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL
      .slice(0, first)
    + predicate
    + TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL
      .slice(first + FROZEN_FUNCTION_CONFIG_PREDICATE.length)
  )
}

const HARDENED_FUNCTION_CONFIG_PREDICATE = `
OR installed.proconfig IS DISTINCT FROM
             ARRAY[
               'search_path=pg_catalog, public, pg_temp'
             ]::TEXT[]`.trim()

const RUNTIME_FUNCTION_CONFIG_PREDICATE = `
OR installed.proconfig IS DISTINCT FROM
             CASE
               WHEN EXISTS (
                 SELECT 1
                   FROM public.app_schema_migrations
                  WHERE migration_key =
                        '${TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY}'
               )
                 THEN ARRAY[
                   'search_path=pg_catalog, public, pg_temp'
                 ]::TEXT[]
               ELSE NULL::TEXT[]
             END`.trim()

export const TRADESEA_RESET_VOID_NO_EFFECT_HARDENED_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;
  ${withB3aFunctionConfigPredicate(
    HARDENED_FUNCTION_CONFIG_PREDICATE,
  )}
`

export const TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;
  ${withB3aFunctionConfigPredicate(
    RUNTIME_FUNCTION_CONFIG_PREDICATE,
  )}
`

export function getTradeseaResetVoidNoEffectCatalogAssertionsSql(): string {
  return TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL
}
