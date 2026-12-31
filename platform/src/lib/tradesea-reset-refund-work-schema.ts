export const TRADESEA_RESET_REFUND_WORK_B3B2A_PREFLIGHT_SQL = `
  DO $$
  DECLARE
    legacy_count BIGINT;
    legacy_sample TEXT;
  BEGIN
    SELECT COUNT(*),
           STRING_AGG(id, ', ' ORDER BY id)
             FILTER (WHERE sample_ordinal <= 10)
      INTO legacy_count, legacy_sample
      FROM (
        SELECT intent.id,
               ROW_NUMBER() OVER (ORDER BY intent.id) AS sample_ordinal
          FROM tradesea_reset_purchase_intents AS intent
         WHERE intent.state NOT IN ('reserved', 'cancelled')
           AND intent.authnet_environment IS NULL
      ) AS legacy;

    IF legacy_count > 0 THEN
      RAISE EXCEPTION
        'TradeSea B3B2a migration refused % post-charge intent(s) without capture environment; sample IDs: %. Do not infer or backfill processor environment.',
        legacy_count,
        COALESCE(legacy_sample, '(none)')
        USING ERRCODE = '55000';
    END IF;
  END
  $$;
`

export const TRADESEA_RESET_REFUND_WORK_B3B2A_SCHEMA_SQL = `
  ALTER TABLE tradesea_reset_purchase_intents
    ADD COLUMN IF NOT EXISTS authnet_environment VARCHAR(10);

  ${TRADESEA_RESET_REFUND_WORK_B3B2A_PREFLIGHT_SQL}

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conrelid =
             'tradesea_reset_purchase_intents'::regclass
         AND conname =
             'ck_tradesea_reset_intent_authnet_environment'
    ) THEN
      ALTER TABLE tradesea_reset_purchase_intents
        ADD CONSTRAINT
          ck_tradesea_reset_intent_authnet_environment
        CHECK (
          authnet_environment IS NULL
          OR authnet_environment IN ('sandbox', 'production')
        );
    END IF;
  END
  $$;

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conrelid =
             'tradesea_reset_purchase_intents'::regclass
         AND conname =
             'ck_tradesea_reset_intent_authnet_environment_bound'
    ) THEN
      ALTER TABLE tradesea_reset_purchase_intents
        ADD CONSTRAINT
          ck_tradesea_reset_intent_authnet_environment_bound
        CHECK (
          state IN ('reserved', 'cancelled')
          OR authnet_environment IS NOT NULL
        );
    END IF;
  END
  $$;

  CREATE TABLE IF NOT EXISTS tradesea_reset_refund_work_items (
    id                          VARCHAR(37) PRIMARY KEY,
    intent_id                   VARCHAR(50) NOT NULL,
    ordinal                     INTEGER NOT NULL,
    expected_intent_row_version INTEGER NOT NULL,
    planned_attempt_id          VARCHAR(20) NOT NULL,
    processor_environment       VARCHAR(10) NOT NULL,
    parent_transaction_id       VARCHAR(64) NOT NULL,
    merchant_reference_id       VARCHAR(20) NOT NULL,
    amount_cents                INTEGER NOT NULL,
    currency                    VARCHAR(10) NOT NULL,
    state                       VARCHAR(20) NOT NULL DEFAULT 'pending',
    available_at                TIMESTAMPTZ NOT NULL
                                  DEFAULT clock_timestamp(),
    failure_count               INTEGER NOT NULL DEFAULT 0,
    worker_id                   VARCHAR(100),
    claim_token                 VARCHAR(64),
    claim_generation            INTEGER NOT NULL DEFAULT 0,
    claimed_at                  TIMESTAMPTZ,
    lease_expires_at            TIMESTAMPTZ,
    last_outcome_code           VARCHAR(80),
    resolved_at                 TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL
                                  DEFAULT clock_timestamp(),
    updated_at                  TIMESTAMPTZ NOT NULL
                                  DEFAULT clock_timestamp(),
    CONSTRAINT fk_trs_refund_work_intent
      FOREIGN KEY (intent_id)
      REFERENCES tradesea_reset_purchase_intents(id)
      ON DELETE RESTRICT,
    CONSTRAINT uq_trs_refund_work_ordinal
      UNIQUE (intent_id, ordinal),
    CONSTRAINT uq_trs_refund_work_planned_attempt
      UNIQUE (planned_attempt_id),
    CONSTRAINT uq_trs_refund_work_identity
      UNIQUE (id, intent_id),
    CONSTRAINT ck_trs_refund_work_id CHECK (
      id ~ '^tsrw_[0-9a-f]{32}$'
    ),
    CONSTRAINT ck_trs_refund_work_attempt_id CHECK (
      planned_attempt_id ~ '^tsrr[0-9a-f]{16}$'
    ),
    CONSTRAINT ck_trs_refund_work_ordinal CHECK (
      ordinal > 0
    ),
    CONSTRAINT ck_trs_refund_work_row_version CHECK (
      expected_intent_row_version > 0
    ),
    CONSTRAINT ck_trs_refund_work_processor CHECK (
      processor_environment IN ('sandbox', 'production')
      AND parent_transaction_id ~ '^[1-9][0-9]{0,19}$'
      AND merchant_reference_id ~ '^rs[0-9a-f]{18}$'
      AND amount_cents > 0
      AND currency = 'usd'
    ),
    CONSTRAINT ck_trs_refund_work_state CHECK (
      state IN (
        'pending',
        'claimed',
        'needs_review',
        'superseded'
      )
    ),
    CONSTRAINT ck_trs_refund_work_counters CHECK (
      failure_count >= 0
      AND failure_count <= 8
      AND claim_generation >= 0
    ),
    CONSTRAINT ck_trs_refund_work_lease CHECK (
      (
        state = 'claimed'
        AND claim_generation > 0
        AND worker_id IS NOT NULL
        AND BTRIM(worker_id) <> ''
        AND claim_token IS NOT NULL
        AND BTRIM(claim_token) <> ''
        AND claimed_at IS NOT NULL
        AND lease_expires_at IS NOT NULL
        AND lease_expires_at >=
              claimed_at + INTERVAL '60 seconds'
        AND lease_expires_at <=
              claimed_at + INTERVAL '600 seconds'
        AND last_outcome_code IS NULL
        AND resolved_at IS NULL
      )
      OR (
        state = 'pending'
        AND worker_id IS NULL
        AND claim_token IS NULL
        AND claimed_at IS NULL
        AND lease_expires_at IS NULL
        AND resolved_at IS NULL
      )
      OR (
        state IN ('needs_review', 'superseded')
        AND worker_id IS NULL
        AND claim_token IS NULL
        AND claimed_at IS NULL
        AND lease_expires_at IS NULL
        AND last_outcome_code IS NOT NULL
        AND BTRIM(last_outcome_code) <> ''
        AND resolved_at IS NOT NULL
      )
    ),
    CONSTRAINT ck_trs_refund_work_outcome CHECK (
      last_outcome_code IS NULL
      OR last_outcome_code ~ '^[a-z][a-z0-9_]{1,79}$'
    ),
    CONSTRAINT ck_trs_refund_work_time_order CHECK (
      available_at >= created_at
      AND updated_at >= created_at
      AND (
        resolved_at IS NULL
        OR resolved_at >= created_at
      )
    )
  );

  CREATE UNIQUE INDEX uq_trs_refund_work_active_intent
    ON tradesea_reset_refund_work_items(intent_id)
    WHERE state IN ('pending', 'claimed', 'needs_review');

  CREATE INDEX idx_trs_refund_work_claim
    ON tradesea_reset_refund_work_items(
      processor_environment,
      state,
      available_at,
      lease_expires_at,
      created_at,
      id
    );

  CREATE OR REPLACE FUNCTION public.admit_trs_refund_work_item()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $function$
  DECLARE
    exact_owner BOOLEAN;
  BEGIN
    IF NEW.state <> 'pending'
       OR NEW.claim_generation <> 0
       OR NEW.failure_count <> 0
       OR NEW.worker_id IS NOT NULL
       OR NEW.claim_token IS NOT NULL
       OR NEW.claimed_at IS NOT NULL
       OR NEW.lease_expires_at IS NOT NULL
       OR NEW.last_outcome_code IS NOT NULL
       OR NEW.resolved_at IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund work must begin pending and unleased'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_admission';
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'tradesea-reset-attempt:' || prior.id,
        0
      )
    )
      FROM tradesea_reset_refund_attempts AS prior
     WHERE prior.intent_id = NEW.intent_id
       AND prior.kind = 'void'
     ORDER BY prior.id;

    SELECT EXISTS (
      SELECT 1
        FROM tradesea_reset_purchase_intents AS intent
        JOIN payments AS payment
          ON payment.id = intent.payment_id
         AND payment.user_id = intent.user_id
         AND payment.account_id = intent.account_id
         AND payment.amount = intent.amount_cents
         AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
               intent.currency
         AND payment.status = 'refund_pending'
         AND payment.payment_type = 'eval_reset'
         AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
               'tradesea'
         AND payment.order_id = intent.authnet_ref_id
         AND payment.authnet_ref_id = intent.authnet_ref_id
         AND payment.authnet_trans_id = intent.authnet_trans_id
       WHERE intent.id = NEW.intent_id
         AND intent.state = 'refund_pending'
         AND intent.row_version = NEW.expected_intent_row_version
         AND intent.refund_required_at IS NOT NULL
         AND intent.refund_attempt_id IS NULL
         AND intent.refund_kind IS NULL
         AND intent.refund_trans_id IS NULL
         AND intent.authnet_trans_id = NEW.parent_transaction_id
         AND intent.authnet_ref_id = NEW.merchant_reference_id
         AND intent.authnet_environment =
               NEW.processor_environment
         AND intent.amount_cents = NEW.amount_cents
         AND intent.currency = NEW.currency
         AND intent.captured_at IS NOT NULL
         AND intent.dispute_state = 'none'
         AND NEW.ordinal = COALESCE((
           SELECT MAX(prior_work.ordinal)
             FROM tradesea_reset_refund_work_items AS prior_work
            WHERE prior_work.intent_id = intent.id
         ), 0) + 1
         AND NOT EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS reserved_attempt
            WHERE reserved_attempt.id = NEW.planned_attempt_id
         )
         AND NOT EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS active_attempt
            WHERE active_attempt.intent_id = intent.id
              AND active_attempt.state IN (
                'claimed',
                'in_flight',
                'submitted',
                'unknown',
                'not_approved',
                'needs_review'
              )
         )
         AND NOT EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS prior_void
             JOIN tradesea_reset_processor_candidates AS contradiction
               ON contradiction.merchant_reference_id = prior_void.id
            WHERE prior_void.intent_id = intent.id
              AND prior_void.kind = 'void'
              AND prior_void.state = 'confirmed_no_effect'
              AND contradiction.transaction_type = 'voidTransaction'
              AND contradiction.transaction_status = 'voided'
              AND contradiction.processor_environment =
                    prior_void.processor_environment
              AND contradiction.parent_transaction_id =
                    prior_void.parent_authnet_trans_id
              AND contradiction.amount_cents = prior_void.amount_cents
              AND contradiction.currency = prior_void.currency
              AND contradiction.received_at >= prior_void.reconciled_at
         )
    ) INTO exact_owner;

    IF exact_owner IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea reset refund work lacks exact pending-money ownership'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_admission';
    END IF;

    NEW.available_at := clock_timestamp();
    NEW.created_at := NEW.available_at;
    NEW.updated_at := NEW.available_at;
    RETURN NEW;
  END
  $function$;

  CREATE OR REPLACE FUNCTION public.guard_trs_refund_work_history()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $function$
  DECLARE
    authority_drift BOOLEAN;
    claim_duration INTERVAL;
    claim_now TIMESTAMPTZ;
    defer_now TIMESTAMPTZ;
    retry_jitter DOUBLE PRECISION;
    retry_seconds DOUBLE PRECISION;
  BEGIN
    IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
      RAISE EXCEPTION
        'TradeSea reset refund work history is append-only and immutable'
        USING
          ERRCODE = '55000',
          CONSTRAINT = 'ck_trs_refund_work_history';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.intent_id IS DISTINCT FROM OLD.intent_id
       OR NEW.ordinal IS DISTINCT FROM OLD.ordinal
       OR NEW.expected_intent_row_version IS DISTINCT FROM
            OLD.expected_intent_row_version
       OR NEW.planned_attempt_id IS DISTINCT FROM OLD.planned_attempt_id
       OR NEW.processor_environment IS DISTINCT FROM
            OLD.processor_environment
       OR NEW.parent_transaction_id IS DISTINCT FROM
            OLD.parent_transaction_id
       OR NEW.merchant_reference_id IS DISTINCT FROM
            OLD.merchant_reference_id
       OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION
        'TradeSea reset refund work identity is immutable'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_history';
    END IF;

    IF OLD.state = 'pending' AND NEW.state = 'claimed' THEN
      IF OLD.available_at > clock_timestamp()
         OR NEW.available_at IS DISTINCT FROM OLD.available_at
         OR NEW.claim_generation <> OLD.claim_generation + 1
         OR NEW.failure_count <> OLD.failure_count
         OR NEW.worker_id IS NULL
         OR NEW.claim_token IS NULL
         OR NEW.claimed_at IS NULL
         OR NEW.lease_expires_at IS NULL
         OR NEW.last_outcome_code IS NOT NULL
         OR NEW.resolved_at IS NOT NULL THEN
        RAISE EXCEPTION
          'TradeSea reset refund work claim is not generation fenced'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
      claim_duration := NEW.lease_expires_at - NEW.claimed_at;
      IF claim_duration < INTERVAL '60 seconds'
         OR claim_duration > INTERVAL '600 seconds' THEN
        RAISE EXCEPTION
          'TradeSea reset refund work claim lease is out of bounds'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_lease';
      END IF;
      claim_now := clock_timestamp();
      NEW.claimed_at := claim_now;
      NEW.lease_expires_at := claim_now + claim_duration;
    ELSIF OLD.state = 'claimed' AND NEW.state = 'claimed' THEN
      IF OLD.lease_expires_at > clock_timestamp()
         OR NEW.available_at IS DISTINCT FROM OLD.available_at
         OR NEW.claim_generation <> OLD.claim_generation + 1
         OR NEW.failure_count <> OLD.failure_count
         OR NEW.worker_id IS NULL
         OR NEW.claim_token IS NULL
         OR NEW.claimed_at IS NULL
         OR NEW.lease_expires_at IS NULL
         OR NEW.last_outcome_code IS NOT NULL
         OR NEW.resolved_at IS NOT NULL THEN
        RAISE EXCEPTION
          'TradeSea reset refund work reclaim is not expired and fenced'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
      claim_duration := NEW.lease_expires_at - NEW.claimed_at;
      IF claim_duration < INTERVAL '60 seconds'
         OR claim_duration > INTERVAL '600 seconds' THEN
        RAISE EXCEPTION
          'TradeSea reset refund work reclaim lease is out of bounds'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_lease';
      END IF;
      claim_now := clock_timestamp();
      NEW.claimed_at := claim_now;
      NEW.lease_expires_at := claim_now + claim_duration;
    ELSIF OLD.state = 'claimed' AND NEW.state = 'pending' THEN
      IF OLD.lease_expires_at <= clock_timestamp()
         OR NEW.claim_generation <> OLD.claim_generation
         OR NEW.worker_id IS NOT NULL
         OR NEW.claim_token IS NOT NULL
         OR NEW.claimed_at IS NOT NULL
         OR NEW.lease_expires_at IS NOT NULL
         OR NEW.last_outcome_code IS NULL
         OR NEW.resolved_at IS NOT NULL THEN
        RAISE EXCEPTION
          'TradeSea reset refund work defer lacks its live owner'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
      defer_now := clock_timestamp();
      IF NEW.last_outcome_code = 'pending_final_settlement' THEN
        IF NEW.failure_count <> OLD.failure_count THEN
          RAISE EXCEPTION
            'TradeSea final-settlement wait cannot consume retry budget'
            USING
              ERRCODE = '23514',
              CONSTRAINT = 'ck_trs_refund_work_history';
        END IF;
        NEW.available_at :=
          defer_now + INTERVAL '5 minutes';
      ELSE
        IF NEW.failure_count <> OLD.failure_count + 1
           OR NEW.failure_count >= 8 THEN
          RAISE EXCEPTION
            'TradeSea transient defer must consume bounded retry budget'
            USING
              ERRCODE = '23514',
              CONSTRAINT = 'ck_trs_refund_work_history';
        END IF;
        retry_jitter := MOD(
          (
            ('x' || SUBSTRING(
              MD5(OLD.id || ':' || OLD.claim_generation::text),
              1,
              8
            ))::bit(32)::bigint
          ),
          201
        )::double precision / 1000.0;
        retry_seconds :=
          LEAST(
            900.0,
            30.0 * POWER(
              2.0,
              OLD.failure_count::double precision
            )
          ) * (1.0 + retry_jitter);
        NEW.available_at :=
          defer_now + retry_seconds * INTERVAL '1 second';
      END IF;
    ELSIF OLD.state = 'claimed'
          AND NEW.state IN ('needs_review', 'superseded') THEN
      IF (
           NEW.state = 'needs_review'
           AND OLD.lease_expires_at <= clock_timestamp()
         )
         OR (
           NEW.state = 'superseded'
           AND OLD.lease_expires_at > clock_timestamp()
         )
         OR NEW.available_at IS DISTINCT FROM OLD.available_at
         OR NEW.claim_generation <> OLD.claim_generation
         OR (
           NEW.state = 'needs_review'
           AND NOT (
             NEW.failure_count = OLD.failure_count
             OR (
               NEW.failure_count = OLD.failure_count + 1
               AND NEW.failure_count = 8
               AND NEW.last_outcome_code <>
                     'pending_final_settlement'
             )
           )
         )
         OR (
           NEW.state = 'superseded'
           AND NEW.failure_count <> OLD.failure_count
         )
         OR NEW.worker_id IS NOT NULL
         OR NEW.claim_token IS NOT NULL
         OR NEW.claimed_at IS NOT NULL
         OR NEW.lease_expires_at IS NOT NULL
         OR NEW.last_outcome_code IS NULL
         OR NEW.resolved_at IS NULL THEN
        RAISE EXCEPTION
          'TradeSea reset refund work resolution lacks exact ownership'
          USING
            ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
      NEW.resolved_at := clock_timestamp();
    ELSIF OLD.state = 'pending' AND NEW.state = 'superseded' THEN
      IF NEW.available_at IS DISTINCT FROM OLD.available_at
         OR NEW.claim_generation <> OLD.claim_generation
         OR NEW.failure_count <> OLD.failure_count
         OR NEW.worker_id IS NOT NULL
         OR NEW.claim_token IS NOT NULL
         OR NEW.claimed_at IS NOT NULL
         OR NEW.lease_expires_at IS NOT NULL
         OR NEW.last_outcome_code IS NULL
         OR NEW.resolved_at IS NULL THEN
        RAISE EXCEPTION
          'TradeSea reset refund work supersession lacks drift proof'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
      NEW.resolved_at := clock_timestamp();
    ELSE
      RAISE EXCEPTION
        'illegal TradeSea reset refund work transition: % -> %',
        OLD.state,
        NEW.state
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_history';
    END IF;

    IF NEW.state = 'superseded' THEN
      SELECT NOT EXISTS (
        SELECT 1
          FROM tradesea_reset_purchase_intents AS intent
          JOIN payments AS payment
            ON payment.id = intent.payment_id
           AND payment.user_id = intent.user_id
           AND payment.account_id = intent.account_id
           AND payment.amount = OLD.amount_cents
           AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
                 OLD.currency
           AND payment.status = 'refund_pending'
           AND payment.payment_type = 'eval_reset'
           AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
                 'tradesea'
           AND payment.order_id = OLD.merchant_reference_id
           AND payment.authnet_ref_id = OLD.merchant_reference_id
           AND payment.authnet_trans_id =
                 OLD.parent_transaction_id
         WHERE intent.id = OLD.intent_id
           AND intent.state = 'refund_pending'
           AND intent.row_version = OLD.expected_intent_row_version
           AND intent.refund_required_at IS NOT NULL
           AND intent.refund_attempt_id IS NULL
           AND intent.refund_kind IS NULL
           AND intent.refund_trans_id IS NULL
           AND intent.authnet_trans_id = OLD.parent_transaction_id
           AND intent.authnet_ref_id = OLD.merchant_reference_id
           AND intent.authnet_environment =
                 OLD.processor_environment
           AND intent.amount_cents = OLD.amount_cents
           AND intent.currency = OLD.currency
           AND intent.captured_at IS NOT NULL
           AND intent.dispute_state = 'none'
           AND NOT EXISTS (
             SELECT 1
               FROM tradesea_reset_refund_attempts AS attempt
              WHERE attempt.id = OLD.planned_attempt_id
                 OR (
                   attempt.intent_id = OLD.intent_id
                   AND attempt.state IN (
                     'claimed',
                     'in_flight',
                     'submitted',
                     'unknown',
                     'not_approved',
                     'needs_review'
                   )
                 )
           )
           AND NOT EXISTS (
             SELECT 1
               FROM tradesea_reset_refund_attempts AS prior_void
               JOIN tradesea_reset_processor_candidates AS contradiction
                 ON contradiction.merchant_reference_id = prior_void.id
              WHERE prior_void.intent_id = OLD.intent_id
                AND prior_void.kind = 'void'
                AND prior_void.state = 'confirmed_no_effect'
                AND contradiction.transaction_type =
                      'voidTransaction'
                AND contradiction.transaction_status = 'voided'
                AND contradiction.processor_environment =
                      prior_void.processor_environment
                AND contradiction.parent_transaction_id =
                      prior_void.parent_authnet_trans_id
                AND contradiction.amount_cents =
                      prior_void.amount_cents
                AND contradiction.currency = prior_void.currency
                AND contradiction.received_at >=
                      prior_void.reconciled_at
           )
      ) INTO authority_drift;

      IF authority_drift IS NOT TRUE THEN
        RAISE EXCEPTION
          'TradeSea reset refund work supersession has no authority drift'
          USING
            ERRCODE = '23514',
            CONSTRAINT = 'ck_trs_refund_work_history';
      END IF;
    END IF;

    NEW.updated_at := clock_timestamp();
    IF NEW.updated_at < OLD.updated_at THEN
      RAISE EXCEPTION
        'TradeSea reset refund work time cannot move backward'
        USING
          ERRCODE = '23514',
          CONSTRAINT = 'ck_trs_refund_work_history';
    END IF;
    RETURN NEW;
  END
  $function$;

  CREATE OR REPLACE FUNCTION
    public.validate_trs_refund_work_supersession()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $function$
  DECLARE
    authority_drift BOOLEAN;
  BEGIN
    IF NEW.state <> 'superseded' THEN
      RETURN NEW;
    END IF;

    PERFORM 1
      FROM tradesea_reset_purchase_intents AS intent
     WHERE intent.id = NEW.intent_id
     FOR UPDATE;
    PERFORM 1
      FROM payments AS payment
     WHERE payment.id = (
       SELECT intent.payment_id
         FROM tradesea_reset_purchase_intents AS intent
        WHERE intent.id = NEW.intent_id
     )
     FOR UPDATE;

    SELECT NOT EXISTS (
      SELECT 1
        FROM tradesea_reset_purchase_intents AS intent
        JOIN payments AS payment
          ON payment.id = intent.payment_id
         AND payment.user_id = intent.user_id
         AND payment.account_id = intent.account_id
         AND payment.amount = NEW.amount_cents
         AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
               NEW.currency
         AND payment.status = 'refund_pending'
         AND payment.payment_type = 'eval_reset'
         AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
               'tradesea'
         AND payment.order_id = NEW.merchant_reference_id
         AND payment.authnet_ref_id = NEW.merchant_reference_id
         AND payment.authnet_trans_id =
               NEW.parent_transaction_id
       WHERE intent.id = NEW.intent_id
         AND intent.state = 'refund_pending'
         AND intent.row_version = NEW.expected_intent_row_version
         AND intent.refund_required_at IS NOT NULL
         AND intent.refund_attempt_id IS NULL
         AND intent.refund_kind IS NULL
         AND intent.refund_trans_id IS NULL
         AND intent.authnet_trans_id = NEW.parent_transaction_id
         AND intent.authnet_ref_id = NEW.merchant_reference_id
         AND intent.authnet_environment =
               NEW.processor_environment
         AND intent.amount_cents = NEW.amount_cents
         AND intent.currency = NEW.currency
         AND intent.captured_at IS NOT NULL
         AND intent.dispute_state = 'none'
         AND NOT EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS attempt
            WHERE attempt.id = NEW.planned_attempt_id
               OR (
                 attempt.intent_id = NEW.intent_id
                 AND attempt.state IN (
                   'claimed',
                   'in_flight',
                   'submitted',
                   'unknown',
                   'not_approved',
                   'needs_review'
                 )
               )
         )
         AND NOT EXISTS (
           SELECT 1
             FROM tradesea_reset_refund_attempts AS prior_void
             JOIN tradesea_reset_processor_candidates AS contradiction
               ON contradiction.merchant_reference_id = prior_void.id
            WHERE prior_void.intent_id = NEW.intent_id
              AND prior_void.kind = 'void'
              AND prior_void.state = 'confirmed_no_effect'
              AND contradiction.transaction_type =
                    'voidTransaction'
              AND contradiction.transaction_status = 'voided'
              AND contradiction.processor_environment =
                    prior_void.processor_environment
              AND contradiction.parent_transaction_id =
                    prior_void.parent_authnet_trans_id
              AND contradiction.amount_cents =
                    prior_void.amount_cents
              AND contradiction.currency = prior_void.currency
              AND contradiction.received_at >=
                    prior_void.reconciled_at
         )
    ) INTO authority_drift;

    IF authority_drift IS NOT TRUE THEN
      RAISE EXCEPTION
        'TradeSea reset refund work supersession drift was restored'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_trs_refund_work_supersession_commit';
    END IF;
    RETURN NEW;
  END
  $function$;

  CREATE OR REPLACE FUNCTION
    public.guard_trs_reset_intent_authnet_environment()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $function$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.authnet_environment IS NOT NULL THEN
        RAISE EXCEPTION
          'TradeSea reset capture environment has no pre-network claim'
          USING
            ERRCODE = '23514',
            CONSTRAINT =
              'ck_trs_reset_intent_authnet_environment_history';
      END IF;
      RETURN NEW;
    END IF;

    IF OLD.authnet_environment IS NOT NULL
       AND NEW.authnet_environment IS DISTINCT FROM
            OLD.authnet_environment THEN
      RAISE EXCEPTION
        'TradeSea reset capture environment is immutable'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_trs_reset_intent_authnet_environment_history';
    END IF;

    IF OLD.authnet_environment IS NULL
       AND NEW.authnet_environment IS NOT NULL
       AND NOT (
         OLD.state = 'reserved'
         AND NEW.state = 'charging'
         AND OLD.charge_claim_id IS NULL
         AND NEW.charge_claim_id IS NOT NULL
         AND BTRIM(NEW.charge_claim_id) <> ''
         AND OLD.authnet_trans_id IS NULL
         AND NEW.authnet_trans_id IS NULL
         AND OLD.captured_at IS NULL
         AND NEW.captured_at IS NULL
       ) THEN
      RAISE EXCEPTION
        'TradeSea reset capture environment lacks exact charge claim'
        USING
          ERRCODE = '23514',
          CONSTRAINT =
            'ck_trs_reset_intent_authnet_environment_history';
    END IF;
    RETURN NEW;
  END
  $function$;

  DROP TRIGGER IF EXISTS trg_trs_refund_work_admission
    ON tradesea_reset_refund_work_items;
  CREATE TRIGGER trg_trs_refund_work_admission
  BEFORE INSERT
  ON tradesea_reset_refund_work_items
  FOR EACH ROW
  EXECUTE FUNCTION public.admit_trs_refund_work_item();
  ALTER TABLE tradesea_reset_refund_work_items
    ENABLE ALWAYS TRIGGER trg_trs_refund_work_admission;

  DROP TRIGGER IF EXISTS trg_trs_refund_work_history
    ON tradesea_reset_refund_work_items;
  CREATE TRIGGER trg_trs_refund_work_history
  BEFORE UPDATE OR DELETE
  ON tradesea_reset_refund_work_items
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_trs_refund_work_history();
  ALTER TABLE tradesea_reset_refund_work_items
    ENABLE ALWAYS TRIGGER trg_trs_refund_work_history;

  DROP TRIGGER IF EXISTS
    trg_trs_refund_work_supersession_commit
    ON tradesea_reset_refund_work_items;
  CREATE CONSTRAINT TRIGGER
    trg_trs_refund_work_supersession_commit
  AFTER UPDATE
  ON tradesea_reset_refund_work_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION
    public.validate_trs_refund_work_supersession();
  ALTER TABLE tradesea_reset_refund_work_items
    ENABLE ALWAYS TRIGGER
      trg_trs_refund_work_supersession_commit;

  DROP TRIGGER IF EXISTS trg_trs_refund_work_reject_truncate
    ON tradesea_reset_refund_work_items;
  CREATE TRIGGER trg_trs_refund_work_reject_truncate
  BEFORE TRUNCATE
  ON tradesea_reset_refund_work_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_trs_refund_work_history();
  ALTER TABLE tradesea_reset_refund_work_items
    ENABLE ALWAYS TRIGGER trg_trs_refund_work_reject_truncate;

  DROP TRIGGER IF EXISTS
    trg_trs_reset_intent_authnet_environment
    ON tradesea_reset_purchase_intents;
  CREATE TRIGGER trg_trs_reset_intent_authnet_environment
  BEFORE INSERT OR UPDATE
  ON tradesea_reset_purchase_intents
  FOR EACH ROW
  EXECUTE FUNCTION
    public.guard_trs_reset_intent_authnet_environment();
  ALTER TABLE tradesea_reset_purchase_intents
    ENABLE ALWAYS TRIGGER
      trg_trs_reset_intent_authnet_environment;
`

export const TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL = `
  DO $$
  DECLARE
    installed_columns TEXT;
    installed_intent_column TEXT;
    invalid_constraints TEXT;
    invalid_indexes TEXT;
    invalid_functions TEXT;
    invalid_triggers TEXT;
    unexpected_triggers TEXT;
  BEGIN
    SELECT attribute.attname || ':' ||
           FORMAT_TYPE(attribute.atttypid, attribute.atttypmod) || ':' ||
           attribute.attnotnull::TEXT || ':' ||
           COALESCE(
             PG_GET_EXPR(default_value.adbin, default_value.adrelid),
             ''
           )
      INTO installed_intent_column
     FROM pg_attribute AS attribute
      LEFT JOIN pg_attrdef AS default_value
        ON default_value.adrelid = attribute.attrelid
       AND default_value.adnum = attribute.attnum
     WHERE attribute.attrelid =
           TO_REGCLASS('public.tradesea_reset_purchase_intents')
       AND attribute.attname = 'authnet_environment'
       AND attribute.attnum > 0
       AND NOT attribute.attisdropped;

    IF installed_intent_column IS DISTINCT FROM
      'authnet_environment:character varying(10):false:'
    THEN
      RAISE EXCEPTION
        'TradeSea reset capture environment column is invalid'
        USING ERRCODE = '55000';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM pg_class AS relation
        JOIN pg_namespace AS namespace
          ON namespace.oid = relation.relnamespace
       WHERE relation.oid =
             TO_REGCLASS(
               'public.tradesea_reset_refund_work_items'
             )
         AND namespace.nspname = 'public'
         AND relation.relkind = 'r'
         AND relation.relpersistence = 'p'
         AND relation.relispartition IS FALSE
         AND relation.relrowsecurity IS FALSE
         AND relation.relforcerowsecurity IS FALSE
    ) THEN
      RAISE EXCEPTION
        'TradeSea reset refund work relation is not durable'
        USING ERRCODE = '55000';
    END IF;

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
           )
      INTO installed_columns
      FROM pg_attribute AS attribute
      LEFT JOIN pg_attrdef AS default_value
        ON default_value.adrelid = attribute.attrelid
       AND default_value.adnum = attribute.attnum
     WHERE attribute.attrelid =
           TO_REGCLASS(
             'public.tradesea_reset_refund_work_items'
           )
       AND attribute.attnum > 0
       AND NOT attribute.attisdropped;

    IF installed_columns IS DISTINCT FROM
      $sig$id:character varying(37):true:|intent_id:character varying(50):true:|ordinal:integer:true:|expected_intent_row_version:integer:true:|planned_attempt_id:character varying(20):true:|processor_environment:character varying(10):true:|parent_transaction_id:character varying(64):true:|merchant_reference_id:character varying(20):true:|amount_cents:integer:true:|currency:character varying(10):true:|state:character varying(20):true:'pending'::character varying|available_at:timestamp with time zone:true:clock_timestamp()|failure_count:integer:true:0|worker_id:character varying(100):false:|claim_token:character varying(64):false:|claim_generation:integer:true:0|claimed_at:timestamp with time zone:false:|lease_expires_at:timestamp with time zone:false:|last_outcome_code:character varying(80):false:|resolved_at:timestamp with time zone:false:|created_at:timestamp with time zone:true:clock_timestamp()|updated_at:timestamp with time zone:true:clock_timestamp()$sig$
    THEN
      RAISE EXCEPTION
        'TradeSea reset refund work column contract is invalid'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      constraint_name,
      constraint_type,
      local_columns,
      foreign_relation,
      foreign_columns,
      delete_action,
      update_action,
      definition_md5
    ) AS (
      VALUES
        (
          'tradesea_reset_purchase_intents',
          'ck_tradesea_reset_intent_authnet_environment',
          'c',
          ARRAY['authnet_environment'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '3e2038f48b16ee24e2ecae608ff1f73b'
        ),
        (
          'tradesea_reset_purchase_intents',
          'ck_tradesea_reset_intent_authnet_environment_bound',
          'c',
          ARRAY['state', 'authnet_environment'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          'dd5180ad2ef0f605d6d1b6f828e18abd'
        ),
        (
          'tradesea_reset_refund_work_items',
          'tradesea_reset_refund_work_items_pkey',
          'p',
          ARRAY['id'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '4c6419b3704337bbfe50f018842a9ad3'
        ),
        (
          'tradesea_reset_refund_work_items',
          'fk_trs_refund_work_intent',
          'f',
          ARRAY['intent_id'],
          'tradesea_reset_purchase_intents',
          ARRAY['id'],
          'r',
          'a',
          '56c449fa7ecdb95290ff5a856ba29a43'
        ),
        (
          'tradesea_reset_refund_work_items',
          'uq_trs_refund_work_ordinal',
          'u',
          ARRAY['intent_id', 'ordinal'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          'c0a156320e9ecd5029c84747a254c493'
        ),
        (
          'tradesea_reset_refund_work_items',
          'uq_trs_refund_work_planned_attempt',
          'u',
          ARRAY['planned_attempt_id'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '726a26b9601554cbf198cbb9bae02587'
        ),
        (
          'tradesea_reset_refund_work_items',
          'uq_trs_refund_work_identity',
          'u',
          ARRAY['id', 'intent_id'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '40fe0d0926f55ead9fac8936ee5591f9'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_id',
          'c',
          ARRAY['id'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '2f865e30fbbbb07c9f00e6901455ed65'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_attempt_id',
          'c',
          ARRAY['planned_attempt_id'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '07ca04e406e78a1540b51726af0731b2'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_ordinal',
          'c',
          ARRAY['ordinal'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '6c14587ae953e6ecd695b53ef4bc3602'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_row_version',
          'c',
          ARRAY['expected_intent_row_version'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          'e9c20b26d7115e1c5f329f6d88482d97'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_processor',
          'c',
          ARRAY[
            'processor_environment',
            'parent_transaction_id',
            'merchant_reference_id',
            'amount_cents',
            'currency'
          ],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '1057bc3791ba2803b53a5b69c55f56ac'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_state',
          'c',
          ARRAY['state'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '079079ccd3221c7059cf2e3b3b5f6543'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_counters',
          'c',
          ARRAY['failure_count', 'claim_generation'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '2cbda35c0cacb556d5b413a4ee215d7c'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_lease',
          'c',
          ARRAY[
            'state',
            'claim_generation',
            'worker_id',
            'claim_token',
            'claimed_at',
            'lease_expires_at',
            'last_outcome_code',
            'resolved_at'
          ],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '8dbbfaca13897e83eeed577683d59711'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_outcome',
          'c',
          ARRAY['last_outcome_code'],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          'f40dc361ee3295696cf1c4038d363c2e'
        ),
        (
          'tradesea_reset_refund_work_items',
          'ck_trs_refund_work_time_order',
          'c',
          ARRAY[
            'available_at',
            'created_at',
            'updated_at',
            'resolved_at'
          ],
          NULL,
          NULL::TEXT[],
          NULL,
          NULL,
          '32ca9359da49ec45e6dce0b0d5fc2326'
        )
    )
    SELECT STRING_AGG(
             expected.relation_name || '.' ||
             expected.constraint_name,
             ', '
             ORDER BY expected.relation_name,
                      expected.constraint_name
           )
      INTO invalid_constraints
      FROM expected
      LEFT JOIN pg_constraint AS installed
        ON installed.conrelid =
             TO_REGCLASS('public.' || expected.relation_name)
       AND installed.conname = expected.constraint_name
       AND installed.contype::TEXT = expected.constraint_type
     WHERE installed.oid IS NULL
        OR installed.convalidated IS NOT TRUE
        OR ARRAY(
             SELECT attribute.attname::TEXT
               FROM UNNEST(installed.conkey)
                    WITH ORDINALITY AS key(attnum, ordinal)
               JOIN pg_attribute AS attribute
                 ON attribute.attrelid = installed.conrelid
                AND attribute.attnum = key.attnum
              ORDER BY key.ordinal
           ) IS DISTINCT FROM expected.local_columns
        OR MD5(PG_GET_CONSTRAINTDEF(installed.oid, TRUE))
             IS DISTINCT FROM expected.definition_md5
        OR (
          expected.constraint_type = 'f'
          AND (
            installed.confrelid IS DISTINCT FROM
              TO_REGCLASS(
                'public.' || expected.foreign_relation
              )
            OR ARRAY(
                 SELECT attribute.attname::TEXT
                   FROM UNNEST(installed.confkey)
                        WITH ORDINALITY AS key(attnum, ordinal)
                   JOIN pg_attribute AS attribute
                     ON attribute.attrelid = installed.confrelid
                    AND attribute.attnum = key.attnum
                  ORDER BY key.ordinal
               ) IS DISTINCT FROM expected.foreign_columns
            OR installed.confdeltype::TEXT IS DISTINCT FROM
                 expected.delete_action
            OR installed.confupdtype::TEXT IS DISTINCT FROM
                 expected.update_action
            OR installed.condeferrable IS TRUE
            OR installed.condeferred IS TRUE
          )
        );

    IF invalid_constraints IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund work constraints are invalid: %',
        invalid_constraints
        USING ERRCODE = '55000';
    END IF;

    SELECT STRING_AGG(expected.index_name, ', ')
      INTO invalid_indexes
      FROM (
        VALUES
          (
            'uq_trs_refund_work_active_intent',
            TRUE,
            'CREATE UNIQUE INDEX uq_trs_refund_work_active_intent ON public.tradesea_reset_refund_work_items USING btree (intent_id) WHERE ((state)::text = ANY ((ARRAY[''pending''::character varying, ''claimed''::character varying, ''needs_review''::character varying])::text[]))'
          ),
          (
            'idx_trs_refund_work_claim',
            FALSE,
            'CREATE INDEX idx_trs_refund_work_claim ON public.tradesea_reset_refund_work_items USING btree (processor_environment, state, available_at, lease_expires_at, created_at, id)'
          )
      ) AS expected(index_name, is_unique, index_definition)
      LEFT JOIN pg_class AS index_relation
        ON index_relation.oid =
             TO_REGCLASS('public.' || expected.index_name)
      LEFT JOIN pg_index AS installed
        ON installed.indexrelid = index_relation.oid
     WHERE installed.indexrelid IS NULL
        OR installed.indisunique IS DISTINCT FROM expected.is_unique
        OR installed.indisvalid IS NOT TRUE
        OR installed.indisready IS NOT TRUE
        OR PG_GET_INDEXDEF(installed.indexrelid)
             IS DISTINCT FROM expected.index_definition;

    IF invalid_indexes IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund work indexes are invalid: %',
        invalid_indexes
        USING ERRCODE = '55000';
    END IF;

    SELECT STRING_AGG(expected.function_name, ', ')
      INTO invalid_functions
      FROM (
        VALUES
          (
            'admit_trs_refund_work_item',
            '94280fbfc4a59077a8c6543f312f05d8'
          ),
          (
            'guard_trs_refund_work_history',
            '0b291bb4ca52e1197cd0e676c67d40ea'
          ),
          (
            'validate_trs_refund_work_supersession',
            '865e363999119989ef3e3c9ab978282e'
          ),
          (
            'guard_trs_reset_intent_authnet_environment',
            '2b460db824b6989f244c6d8db7acdfeb'
          )
      ) AS expected(function_name, source_md5)
      LEFT JOIN pg_proc AS installed
        ON installed.oid = TO_REGPROCEDURE(
             'public.' || expected.function_name || '()'
           )
      LEFT JOIN pg_language AS language
        ON language.oid = installed.prolang
     WHERE installed.oid IS NULL
        OR language.lanname <> 'plpgsql'
        OR installed.prorettype <>
             'trigger'::regtype
        OR installed.pronargs <> 0
        OR installed.provolatile <> 'v'
        OR installed.prosecdef IS TRUE
        OR installed.proconfig IS DISTINCT FROM
             ARRAY[
               'search_path=pg_catalog, public, pg_temp'
             ]::TEXT[]
        OR MD5(installed.prosrc) <> expected.source_md5;

    IF invalid_functions IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund work functions are invalid: %',
        invalid_functions
        USING ERRCODE = '55000';
    END IF;

    SELECT STRING_AGG(expected.trigger_name, ', ')
      INTO invalid_triggers
      FROM (
        VALUES
          (
            'tradesea_reset_refund_work_items',
            'trg_trs_refund_work_admission',
            'admit_trs_refund_work_item',
            7,
            FALSE,
            FALSE,
            FALSE
          ),
          (
            'tradesea_reset_refund_work_items',
            'trg_trs_refund_work_history',
            'guard_trs_refund_work_history',
            27,
            FALSE,
            FALSE,
            FALSE
          ),
          (
            'tradesea_reset_refund_work_items',
            'trg_trs_refund_work_supersession_commit',
            'validate_trs_refund_work_supersession',
            17,
            TRUE,
            TRUE,
            TRUE
          ),
          (
            'tradesea_reset_refund_work_items',
            'trg_trs_refund_work_reject_truncate',
            'guard_trs_refund_work_history',
            34,
            FALSE,
            FALSE,
            FALSE
          ),
          (
            'tradesea_reset_purchase_intents',
            'trg_tradesea_reset_intent_refund_chain',
            'enforce_tradesea_reset_refund_chain',
            21,
            TRUE,
            TRUE,
            TRUE
          ),
          (
            'tradesea_reset_purchase_intents',
            'trg_trs_reset_intent_authnet_environment',
            'guard_trs_reset_intent_authnet_environment',
            23,
            FALSE,
            FALSE,
            FALSE
          )
      ) AS expected(
        relation_name,
        trigger_name,
        function_name,
        trigger_type,
        is_constraint,
        is_deferrable,
        initially_deferred
      )
      LEFT JOIN pg_trigger AS installed
        ON installed.tgrelid =
             TO_REGCLASS('public.' || expected.relation_name)
       AND installed.tgname = expected.trigger_name
       AND NOT installed.tgisinternal
     WHERE installed.oid IS NULL
        OR installed.tgfoid IS DISTINCT FROM
             TO_REGPROCEDURE(
               'public.' || expected.function_name || '()'
             )
        OR installed.tgtype <> expected.trigger_type
        OR installed.tgenabled <> 'A'
        OR installed.tgdeferrable IS DISTINCT FROM
             expected.is_deferrable
        OR installed.tginitdeferred IS DISTINCT FROM
             expected.initially_deferred
        OR installed.tgqual IS NOT NULL
        OR installed.tgattr::TEXT <> ''
        OR installed.tgnargs <> 0
        OR OCTET_LENGTH(installed.tgargs) <> 0
        OR (installed.tgconstraint <> 0) IS DISTINCT FROM
             expected.is_constraint
        OR installed.tgconstrrelid <> 0
        OR installed.tgconstrindid <> 0
        OR installed.tgoldtable IS NOT NULL
        OR installed.tgnewtable IS NOT NULL;

    IF invalid_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund work triggers are invalid: %',
        invalid_triggers
        USING ERRCODE = '55000';
    END IF;

    SELECT STRING_AGG(
             relation.relname || '.' || installed.tgname,
             ', '
             ORDER BY relation.relname, installed.tgname
           )
      INTO unexpected_triggers
      FROM pg_trigger AS installed
      JOIN pg_class AS relation ON relation.oid = installed.tgrelid
     WHERE installed.tgisinternal IS FALSE
       AND (
         (
           relation.oid = TO_REGCLASS(
             'public.tradesea_reset_refund_work_items'
           )
           AND installed.tgname NOT IN (
             'trg_trs_refund_work_admission',
             'trg_trs_refund_work_history',
             'trg_trs_refund_work_supersession_commit',
             'trg_trs_refund_work_reject_truncate'
           )
         )
         OR (
           relation.oid = TO_REGCLASS(
             'public.tradesea_reset_purchase_intents'
           )
           AND installed.tgname NOT IN (
             'trg_tradesea_reset_intent_refund_chain',
             'trg_trs_reset_intent_authnet_environment'
           )
         )
       );

    IF unexpected_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea reset refund authority has unexpected triggers: %',
        unexpected_triggers
        USING ERRCODE = '55000';
    END IF;
  END
  $$;
`

export function getTradeseaResetRefundWorkCatalogAssertionsSql(): string {
  return TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL
}
