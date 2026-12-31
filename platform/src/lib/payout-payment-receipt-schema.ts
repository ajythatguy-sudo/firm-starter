export const PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL = `
  ALTER TABLE public.payout_requests
    ADD COLUMN IF NOT EXISTS approval_mode VARCHAR(32);

  ALTER TABLE public.payout_requests
    ADD COLUMN IF NOT EXISTS manual_approval_generation INTEGER NOT NULL DEFAULT 0;

  DO $approval_mode_constraint$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_requests'::pg_catalog.regclass
         AND conname = 'payout_requests_approval_mode_check'
    ) THEN
      ALTER TABLE public.payout_requests
        ADD CONSTRAINT payout_requests_approval_mode_check
        CHECK (
          approval_mode IS NULL
          OR approval_mode IN ('external_manual', 'automatic_release')
        );
    END IF;
  END
  $approval_mode_constraint$;

  DO $manual_approval_generation_constraint$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_requests'::pg_catalog.regclass
         AND conname = 'payout_requests_manual_approval_generation_check'
    ) THEN
      ALTER TABLE public.payout_requests
        ADD CONSTRAINT payout_requests_manual_approval_generation_check
        CHECK (manual_approval_generation >= 0);
    END IF;
  END
  $manual_approval_generation_constraint$;

  CREATE TABLE IF NOT EXISTS public.payout_external_approval_authorities (
    id VARCHAR(50) PRIMARY KEY,
    payout_request_id VARCHAR(50) NOT NULL
      REFERENCES public.payout_requests(id),
    authority_generation INTEGER NOT NULL
      CHECK (authority_generation > 0),
    from_status VARCHAR(50) NOT NULL
      CHECK (from_status IN ('pending', 'pending_review', 'rejected')),
    approved_by VARCHAR(50) NOT NULL
      CHECK (LENGTH(BTRIM(approved_by)) > 0),
    approved_by_email VARCHAR(255) NOT NULL
      CHECK (LENGTH(BTRIM(approved_by_email)) > 0),
    approval_reason TEXT NOT NULL
      CHECK (LENGTH(BTRIM(approval_reason)) BETWEEN 8 AND 2000),
    payment_terms_source VARCHAR(32) NOT NULL
      CHECK (payment_terms_source IN ('immutable_snapshot', 'legacy_split_basis')),
    payment_rail VARCHAR(20) NOT NULL
      CHECK (payment_rail IN ('mercury', 'wise')),
    gross_amount_cents BIGINT NOT NULL CHECK (gross_amount_cents > 0),
    net_amount_cents BIGINT NOT NULL CHECK (net_amount_cents > 0),
    trader_share_bps INTEGER NOT NULL
      CHECK (trader_share_bps BETWEEN 1 AND 10000),
    payment_terms_sha256 CHAR(64),
    authority_evidence_sha256 CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT payout_external_approval_authority_terms_hash_check CHECK (
      payment_terms_sha256 IS NULL
      OR payment_terms_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT payout_external_approval_authority_evidence_hash_check CHECK (
      authority_evidence_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT payout_external_approval_authority_source_hash_check CHECK (
      (payment_terms_source = 'immutable_snapshot' AND payment_terms_sha256 IS NOT NULL)
      OR (payment_terms_source = 'legacy_split_basis' AND payment_terms_sha256 IS NULL)
    ),
    UNIQUE (payout_request_id, authority_generation)
  );

  CREATE INDEX IF NOT EXISTS idx_payout_external_approval_authorities_created_at
    ON public.payout_external_approval_authorities (created_at DESC);

  CREATE OR REPLACE FUNCTION public.refuse_payout_external_approval_authority_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $payout_external_approval_authority_immutable$
  BEGIN
    RAISE EXCEPTION 'payout external approval authorities are append-only and immutable'
      USING ERRCODE = '55000';
  END
  $payout_external_approval_authority_immutable$;

  DROP TRIGGER IF EXISTS trg_payout_external_approval_authorities_append_only
    ON public.payout_external_approval_authorities;
  CREATE TRIGGER trg_payout_external_approval_authorities_append_only
  BEFORE UPDATE OR DELETE
  ON public.payout_external_approval_authorities
  FOR EACH ROW
  EXECUTE FUNCTION public.refuse_payout_external_approval_authority_mutation();
  ALTER TABLE public.payout_external_approval_authorities
    ENABLE ALWAYS TRIGGER trg_payout_external_approval_authorities_append_only;

  DROP TRIGGER IF EXISTS trg_payout_external_approval_authorities_reject_truncate
    ON public.payout_external_approval_authorities;
  CREATE TRIGGER trg_payout_external_approval_authorities_reject_truncate
  BEFORE TRUNCATE
  ON public.payout_external_approval_authorities
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.refuse_payout_external_approval_authority_mutation();
  ALTER TABLE public.payout_external_approval_authorities
    ENABLE ALWAYS TRIGGER trg_payout_external_approval_authorities_reject_truncate;

  CREATE TABLE IF NOT EXISTS public.payout_payment_receipts (
    id VARCHAR(50) PRIMARY KEY,
    payout_request_id VARCHAR(50) NOT NULL
      REFERENCES public.payout_requests(id),
    receipt_kind VARCHAR(32) NOT NULL
      CHECK (receipt_kind IN ('external_manual', 'automatic_release_manual')),
    approval_mode VARCHAR(32) NOT NULL
      CHECK (approval_mode IN ('external_manual', 'automatic_release', 'legacy')),
    payment_rail VARCHAR(20) NOT NULL
      CHECK (payment_rail IN ('mercury', 'wise')),
    provider_reference VARCHAR(200) NOT NULL
      CHECK (
        LENGTH(BTRIM(provider_reference)) BETWEEN 6 AND 200
        AND provider_reference = BTRIM(provider_reference)
      ),
    provider_status VARCHAR(40) NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency CHAR(3) NOT NULL CHECK (currency = 'USD'),
    sent_at TIMESTAMPTZ NOT NULL,
    recorded_by VARCHAR(255) NOT NULL,
    operator_attested BOOLEAN NOT NULL,
    evidence_source VARCHAR(40) NOT NULL,
    payment_terms_sha256 CHAR(64),
    external_approval_generation INTEGER,
    evidence_sha256 CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT payout_payment_receipts_terminal_status_check CHECK (
      (
        payment_rail = 'mercury'
        AND provider_status IN ('completed', 'paid', 'sent')
      )
      OR (
        payment_rail = 'wise'
        AND provider_status = 'outgoing_payment_sent'
      )
    ),
    CONSTRAINT payout_payment_receipts_terms_hash_check CHECK (
      payment_terms_sha256 IS NULL
      OR payment_terms_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT payout_payment_receipts_evidence_hash_check CHECK (
      evidence_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT payout_payment_receipts_external_authority_check CHECK (
      (approval_mode = 'external_manual' AND external_approval_generation > 0)
      OR (
        approval_mode IN ('automatic_release', 'legacy')
        AND external_approval_generation IS NULL
      )
    ),
    CONSTRAINT payout_payment_receipts_operator_attested_check CHECK (
      operator_attested IS TRUE
    ),
    CONSTRAINT payout_payment_receipts_evidence_source_check CHECK (
      evidence_source IN ('mercury_dashboard', 'wise_dashboard')
    ),
    CONSTRAINT payout_payment_receipts_external_authority_fk FOREIGN KEY (
      payout_request_id, external_approval_generation
    ) REFERENCES public.payout_external_approval_authorities (
      payout_request_id, authority_generation
    ),
    UNIQUE (payout_request_id),
    UNIQUE (payment_rail, provider_reference)
  );

  ALTER TABLE public.payout_payment_receipts
    ADD COLUMN IF NOT EXISTS operator_attested BOOLEAN;
  ALTER TABLE public.payout_payment_receipts
    ADD COLUMN IF NOT EXISTS evidence_source VARCHAR(40);
  ALTER TABLE public.payout_payment_receipts
    ADD COLUMN IF NOT EXISTS external_approval_generation INTEGER;

  DO $automatic_release_manual_receipt_contract$
  DECLARE
    receipt_kind_definition TEXT;
    approval_mode_definition TEXT;
    authority_definition TEXT;
  BEGIN
    SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
      INTO receipt_kind_definition
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid =
             'public.payout_payment_receipts'::pg_catalog.regclass
       AND constraint_row.conname =
             'payout_payment_receipts_receipt_kind_check';
    IF receipt_kind_definition IS NULL
       OR pg_catalog.strpos(
            receipt_kind_definition,
            'automatic_release_manual'
          ) = 0 THEN
      ALTER TABLE public.payout_payment_receipts
        DROP CONSTRAINT IF EXISTS payout_payment_receipts_receipt_kind_check;
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_receipt_kind_check
        CHECK (
          receipt_kind IN ('external_manual', 'automatic_release_manual')
        );
    END IF;

    SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
      INTO approval_mode_definition
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid =
             'public.payout_payment_receipts'::pg_catalog.regclass
       AND constraint_row.conname =
             'payout_payment_receipts_approval_mode_check';
    IF approval_mode_definition IS NULL
       OR pg_catalog.strpos(
            approval_mode_definition,
            'automatic_release'
          ) = 0 THEN
      ALTER TABLE public.payout_payment_receipts
        DROP CONSTRAINT IF EXISTS payout_payment_receipts_approval_mode_check;
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_approval_mode_check
        CHECK (
          approval_mode IN (
            'external_manual',
            'automatic_release',
            'legacy'
          )
        );
    END IF;

    SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
      INTO authority_definition
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid =
             'public.payout_payment_receipts'::pg_catalog.regclass
       AND constraint_row.conname =
             'payout_payment_receipts_external_authority_check';
    IF authority_definition IS NULL
       OR pg_catalog.strpos(
            authority_definition,
            'automatic_release'
          ) = 0 THEN
      ALTER TABLE public.payout_payment_receipts
        DROP CONSTRAINT IF EXISTS payout_payment_receipts_external_authority_check;
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_external_authority_check
        CHECK (
          (
            approval_mode = 'external_manual'
            AND external_approval_generation > 0
          )
          OR (
            approval_mode IN ('automatic_release', 'legacy')
            AND external_approval_generation IS NULL
          )
        );
    END IF;
  END
  $automatic_release_manual_receipt_contract$;

  DO $receipt_attestation_contract$
  BEGIN
    IF EXISTS (
      SELECT 1
        FROM public.payout_payment_receipts
       WHERE operator_attested IS DISTINCT FROM TRUE
          OR evidence_source IS NULL
          OR (
            approval_mode = 'external_manual'
            AND external_approval_generation IS NULL
          )
    ) THEN
      RAISE EXCEPTION 'existing payout receipt lacks attestation or approval authority; manual reconciliation required';
    END IF;

    ALTER TABLE public.payout_payment_receipts
      ALTER COLUMN operator_attested SET NOT NULL;
    ALTER TABLE public.payout_payment_receipts
      ALTER COLUMN evidence_source SET NOT NULL;

    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_payment_receipts'::pg_catalog.regclass
         AND conname = 'payout_payment_receipts_operator_attested_check'
    ) THEN
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_operator_attested_check
        CHECK (operator_attested IS TRUE);
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_payment_receipts'::pg_catalog.regclass
         AND conname = 'payout_payment_receipts_evidence_source_check'
    ) THEN
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_evidence_source_check
        CHECK (evidence_source IN ('mercury_dashboard', 'wise_dashboard'));
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_payment_receipts'::pg_catalog.regclass
         AND conname = 'payout_payment_receipts_external_authority_check'
    ) THEN
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_external_authority_check
        CHECK (
          (approval_mode = 'external_manual' AND external_approval_generation > 0)
          OR (
            approval_mode IN ('automatic_release', 'legacy')
            AND external_approval_generation IS NULL
          )
        );
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.payout_payment_receipts'::pg_catalog.regclass
         AND conname = 'payout_payment_receipts_external_authority_fk'
    ) THEN
      ALTER TABLE public.payout_payment_receipts
        ADD CONSTRAINT payout_payment_receipts_external_authority_fk
        FOREIGN KEY (payout_request_id, external_approval_generation)
        REFERENCES public.payout_external_approval_authorities (
          payout_request_id, authority_generation
        );
    END IF;
  END
  $receipt_attestation_contract$;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_payment_receipts_provider_reference_ci
    ON public.payout_payment_receipts (payment_rail, LOWER(provider_reference));

  CREATE INDEX IF NOT EXISTS idx_payout_payment_receipts_created_at
    ON public.payout_payment_receipts (created_at DESC);

  CREATE TABLE IF NOT EXISTS public.payout_provider_reference_registry (
    payment_rail VARCHAR(20) NOT NULL
      CHECK (payment_rail IN ('mercury', 'wise')),
    normalized_reference VARCHAR(255) NOT NULL
      CHECK (
        normalized_reference = LOWER(BTRIM(normalized_reference))
        AND LENGTH(normalized_reference) > 0
      ),
    source_kind VARCHAR(32) NOT NULL
      CONSTRAINT payout_provider_reference_registry_source_kind_check
      CHECK (
        source_kind IN (
          'payout_request',
          'payment_receipt',
          'affiliate_payout',
          'affiliate_legacy_reference'
        )
      ),
    source_column VARCHAR(64) NOT NULL,
    payout_request_id VARCHAR(50) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_payout_provider_reference_global_ci
      PRIMARY KEY (payment_rail, normalized_reference)
  );

  DO $payout_provider_reference_source_preflight$
  BEGIN
    IF EXISTS (
      WITH normalized_sources AS (
        SELECT 'wise'::text AS payment_rail,
               LOWER(BTRIM(payout.wise_transfer_id)) AS normalized_reference,
               'payout_request'::text AS source_kind,
               'wise_transfer_id'::text AS source_column,
               payout.id::text AS payout_request_id
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
        UNION ALL
        SELECT 'mercury', LOWER(BTRIM(payout.mercury_request_id)),
               'payout_request', 'mercury_request_id', payout.id::text
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
        UNION ALL
        SELECT 'mercury', LOWER(BTRIM(payout.mercury_transaction_id)),
               'payout_request', 'mercury_transaction_id', payout.id::text
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.mercury_transaction_id), '') IS NOT NULL
        UNION ALL
        SELECT receipt.payment_rail, LOWER(receipt.provider_reference),
               'payment_receipt', 'provider_reference',
               receipt.payout_request_id::text
          FROM public.payout_payment_receipts AS receipt
      )
      SELECT 1
        FROM normalized_sources
       GROUP BY payment_rail, normalized_reference
      HAVING COUNT(DISTINCT (source_kind, payout_request_id)) > 1
    ) THEN
      RAISE EXCEPTION 'payout provider reference is already reused across historical money records'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $payout_provider_reference_source_preflight$;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT 'wise', LOWER(BTRIM(payout.wise_transfer_id)), 'payout_request',
         'wise_transfer_id', payout.id
    FROM public.payout_requests AS payout
   WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT 'mercury', LOWER(BTRIM(payout.mercury_request_id)), 'payout_request',
         'mercury_request_id', payout.id
    FROM public.payout_requests AS payout
   WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT 'mercury', LOWER(BTRIM(payout.mercury_transaction_id)),
         'payout_request', 'mercury_transaction_id', payout.id
    FROM public.payout_requests AS payout
   WHERE NULLIF(BTRIM(payout.mercury_transaction_id), '') IS NOT NULL
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT receipt.payment_rail, LOWER(receipt.provider_reference),
         'payment_receipt', 'provider_reference', receipt.payout_request_id
    FROM public.payout_payment_receipts AS receipt
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  DO $assert_payout_provider_reference_registry_backfill$
  BEGIN
    IF EXISTS (
      WITH normalized_sources AS (
        SELECT 'wise'::text AS payment_rail,
               LOWER(BTRIM(payout.wise_transfer_id)) AS normalized_reference,
               'payout_request'::text AS source_kind,
               'wise_transfer_id'::text AS source_column,
               payout.id::text AS payout_request_id
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
        UNION ALL
        SELECT 'mercury', LOWER(BTRIM(payout.mercury_request_id)),
               'payout_request', 'mercury_request_id', payout.id::text
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
        UNION ALL
        SELECT 'mercury', LOWER(BTRIM(payout.mercury_transaction_id)),
               'payout_request', 'mercury_transaction_id', payout.id::text
          FROM public.payout_requests AS payout
         WHERE NULLIF(BTRIM(payout.mercury_transaction_id), '') IS NOT NULL
        UNION ALL
        SELECT receipt.payment_rail, LOWER(receipt.provider_reference),
               'payment_receipt', 'provider_reference',
               receipt.payout_request_id::text
          FROM public.payout_payment_receipts AS receipt
      )
      SELECT 1
        FROM normalized_sources AS source
        LEFT JOIN public.payout_provider_reference_registry AS registry
          ON registry.payment_rail = source.payment_rail
         AND registry.normalized_reference = source.normalized_reference
         AND registry.source_kind = source.source_kind
         AND registry.payout_request_id = source.payout_request_id
       WHERE registry.normalized_reference IS NULL
    ) THEN
      RAISE EXCEPTION 'payout provider reference registry backfill is incomplete or conflicted'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $assert_payout_provider_reference_registry_backfill$;

  CREATE OR REPLACE FUNCTION public.reserve_payout_provider_reference(
    reserved_rail TEXT,
    reserved_reference TEXT,
    reserved_source_kind TEXT,
    reserved_source_column TEXT,
    reserved_payout_request_id TEXT
  )
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $reserve_payout_provider_reference$
  DECLARE
    normalized TEXT := LOWER(BTRIM(reserved_reference));
    existing public.payout_provider_reference_registry%ROWTYPE;
  BEGIN
    IF normalized IS NULL OR normalized = '' THEN
      RETURN;
    END IF;

    INSERT INTO public.payout_provider_reference_registry (
      payment_rail, normalized_reference, source_kind, source_column,
      payout_request_id
    ) VALUES (
      reserved_rail, normalized, reserved_source_kind,
      reserved_source_column, reserved_payout_request_id
    )
    ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

    IF FOUND THEN
      RETURN;
    END IF;

    SELECT *
      INTO existing
      FROM public.payout_provider_reference_registry AS registry
     WHERE registry.payment_rail = reserved_rail
       AND registry.normalized_reference = normalized;

    IF existing.source_kind IS DISTINCT FROM reserved_source_kind
       OR existing.payout_request_id IS DISTINCT FROM reserved_payout_request_id THEN
      RAISE EXCEPTION 'payout provider reference is already bound to another money record'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $reserve_payout_provider_reference$;

  CREATE OR REPLACE FUNCTION public.reserve_payout_receipt_provider_reference()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $reserve_payout_receipt_provider_reference$
  BEGIN
    PERFORM public.reserve_payout_provider_reference(
      NEW.payment_rail,
      NEW.provider_reference,
      'payment_receipt',
      'provider_reference',
      NEW.payout_request_id
    );
    RETURN NEW;
  END
  $reserve_payout_receipt_provider_reference$;

  DROP TRIGGER IF EXISTS trg_payout_payment_receipts_reserve_provider_reference
    ON public.payout_payment_receipts;
  CREATE TRIGGER trg_payout_payment_receipts_reserve_provider_reference
  BEFORE INSERT
  ON public.payout_payment_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.reserve_payout_receipt_provider_reference();
  ALTER TABLE public.payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_payout_payment_receipts_reserve_provider_reference;

  CREATE OR REPLACE FUNCTION public.reserve_payout_request_provider_references()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $reserve_payout_request_provider_references$
  BEGIN
    PERFORM public.reserve_payout_provider_reference(
      'wise', NEW.wise_transfer_id, 'payout_request',
      'wise_transfer_id', NEW.id
    );
    PERFORM public.reserve_payout_provider_reference(
      'mercury', NEW.mercury_request_id, 'payout_request',
      'mercury_request_id', NEW.id
    );
    PERFORM public.reserve_payout_provider_reference(
      'mercury', NEW.mercury_transaction_id, 'payout_request',
      'mercury_transaction_id', NEW.id
    );
    RETURN NEW;
  END
  $reserve_payout_request_provider_references$;

  DROP TRIGGER IF EXISTS trg_payout_requests_reserve_provider_references
    ON public.payout_requests;
  CREATE TRIGGER trg_payout_requests_reserve_provider_references
  BEFORE INSERT OR UPDATE OF wise_transfer_id, mercury_request_id,
    mercury_transaction_id
  ON public.payout_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.reserve_payout_request_provider_references();
  ALTER TABLE public.payout_requests
    ENABLE ALWAYS TRIGGER trg_payout_requests_reserve_provider_references;

  CREATE OR REPLACE FUNCTION public.refuse_payout_provider_reference_registry_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $payout_provider_reference_registry_immutable$
  BEGIN
    RAISE EXCEPTION 'payout provider reference reservations are append-only and immutable'
      USING ERRCODE = '55000';
  END
  $payout_provider_reference_registry_immutable$;

  DROP TRIGGER IF EXISTS trg_payout_provider_reference_registry_append_only
    ON public.payout_provider_reference_registry;
  CREATE TRIGGER trg_payout_provider_reference_registry_append_only
  BEFORE UPDATE OR DELETE
  ON public.payout_provider_reference_registry
  FOR EACH ROW
  EXECUTE FUNCTION public.refuse_payout_provider_reference_registry_mutation();
  ALTER TABLE public.payout_provider_reference_registry
    ENABLE ALWAYS TRIGGER trg_payout_provider_reference_registry_append_only;

  DROP TRIGGER IF EXISTS trg_payout_provider_reference_registry_reject_truncate
    ON public.payout_provider_reference_registry;
  CREATE TRIGGER trg_payout_provider_reference_registry_reject_truncate
  BEFORE TRUNCATE
  ON public.payout_provider_reference_registry
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.refuse_payout_provider_reference_registry_mutation();
  ALTER TABLE public.payout_provider_reference_registry
    ENABLE ALWAYS TRIGGER trg_payout_provider_reference_registry_reject_truncate;

  CREATE OR REPLACE FUNCTION public.refuse_payout_payment_receipt_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $payout_receipt_immutable$
  BEGIN
    RAISE EXCEPTION 'payout payment receipts are append-only and immutable'
      USING ERRCODE = '55000';
  END
  $payout_receipt_immutable$;

  DROP TRIGGER IF EXISTS trg_payout_payment_receipts_append_only
    ON public.payout_payment_receipts;
  CREATE TRIGGER trg_payout_payment_receipts_append_only
  BEFORE UPDATE OR DELETE
  ON public.payout_payment_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.refuse_payout_payment_receipt_mutation();
  ALTER TABLE public.payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_payout_payment_receipts_append_only;

  DROP TRIGGER IF EXISTS trg_payout_payment_receipts_reject_truncate
    ON public.payout_payment_receipts;
  CREATE TRIGGER trg_payout_payment_receipts_reject_truncate
  BEFORE TRUNCATE
  ON public.payout_payment_receipts
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.refuse_payout_payment_receipt_mutation();
  ALTER TABLE public.payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_payout_payment_receipts_reject_truncate;

  CREATE OR REPLACE FUNCTION public.reject_inserted_payout_money_status()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $reject_inserted_payout_money_status$
  BEGIN
    IF NEW.status IN ('approved', 'paid') THEN
      RAISE EXCEPTION
        'payout money status must be entered through a typed transition'
        USING ERRCODE = '23514',
              CONSTRAINT = 'ck_payout_money_status_authority';
    END IF;
    RETURN NEW;
  END
  $reject_inserted_payout_money_status$;

  DROP TRIGGER IF EXISTS trg_payout_money_status_insert_authority
    ON public.payout_requests;
  CREATE TRIGGER trg_payout_money_status_insert_authority
  BEFORE INSERT
  ON public.payout_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_inserted_payout_money_status();
  ALTER TABLE public.payout_requests
    ENABLE ALWAYS TRIGGER trg_payout_money_status_insert_authority;

  CREATE OR REPLACE FUNCTION public.enforce_payout_money_status_authority()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $payout_money_status_authority$
  DECLARE
    current_payout public.payout_requests%ROWTYPE;
    authority_present BOOLEAN := FALSE;
    provider_terminal BOOLEAN := FALSE;
    automatic_rail TEXT := NULL;
    automatic_attempt TEXT := NULL;
    payment_terms JSONB := NULL;
  BEGIN
    SELECT *
      INTO current_payout
      FROM public.payout_requests
     WHERE id = NEW.id;

    IF NOT FOUND
       OR current_payout.status IS DISTINCT FROM NEW.status
       OR current_payout.status NOT IN ('approved', 'paid') THEN
      RETURN NULL;
    END IF;

    IF current_payout.status = 'approved' THEN
      IF current_payout.approval_mode = 'external_manual' THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.payout_external_approval_authorities AS authority
           WHERE authority.payout_request_id = current_payout.id
             AND authority.authority_generation =
                   current_payout.manual_approval_generation
             AND authority.authority_generation =
                   COALESCE(OLD.manual_approval_generation, 0) + 1
             AND authority.from_status = OLD.status
             AND OLD.status IN ('pending', 'pending_review', 'rejected')
             AND authority.approved_by = current_payout.reviewed_by
        ) INTO authority_present;
      ELSIF current_payout.approval_mode = 'automatic_release' THEN
        payment_terms := current_payout.trade_data_snapshot
          -> 'payoutPaymentTerms';
        automatic_rail := CASE
          WHEN current_payout.payment_method = 'wise' THEN 'wise'
          WHEN current_payout.payment_method IN ('ach', 'wire') THEN 'mercury'
          ELSE NULL
        END;
        SELECT EXISTS (
          SELECT 1
            FROM public.payout_action_commands AS command
            JOIN public.payout_events AS approval_event
              ON approval_event.payout_request_id = current_payout.id
             AND approval_event.event_type = 'status_change'
             AND approval_event.stage = 'approved'
             AND approval_event.from_status = OLD.status
             AND approval_event.to_status = 'approved'
             AND approval_event.payload->>'eval_generation' =
                   current_payout.ai_eval_generation::text
             AND approval_event.payload->>'dispatch_command_id' =
                   command.id::text
             AND approval_event.payload->>'payment_rail' =
                   command.payment_rail
             AND approval_event.payload->>'payment_terms_sha256' =
                   command.payment_terms_sha256
             AND approval_event.payload->>'approval_evidence_sha256' =
                   command.approval_evidence_sha256
             AND approval_event.payload->>'gross_amount_cents' =
                   command.gross_amount_cents::text
             AND approval_event.payload->>'net_amount_cents' =
                   command.net_amount_cents::text
           WHERE command.payout_request_id = current_payout.id
             AND command.eval_generation = current_payout.ai_eval_generation
             AND command.action = 'dispatch_payment'
             AND command.status IN ('pending', 'applied')
             AND OLD.status IN ('pending', 'pending_review')
             AND current_payout.ai_eval_status = 'complete'
             AND UPPER(COALESCE(current_payout.ai_eval_decision, '')) = 'APPROVE'
             AND current_payout.ai_eval_reason_code IS DISTINCT FROM
                   'fraud_confirmed'
             AND automatic_rail IS NOT NULL
             AND command.payment_rail = automatic_rail
             AND command.execution_attempt_id IS NOT NULL
             AND command.payment_method = current_payout.payment_method
             AND command.payment_method = payment_terms->>'paymentMethod'
             AND command.payment_rail = payment_terms->>'paymentRail'
             AND command.payment_terms_sha256 ~ '^[0-9a-f]{64}$'
             AND command.payment_terms_sha256 = payment_terms->>'termsSha256'
             AND command.approval_evidence_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 =
                   payment_terms->>'destinationFingerprintSha256'
             AND CASE
                   WHEN payment_terms->>'grossAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.gross_amount_cents =
                        (payment_terms->>'grossAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'netAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.net_amount_cents =
                        (payment_terms->>'netAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'traderShareBps' ~ '^[1-9][0-9]*$'
                   THEN command.trader_share_bps =
                        (payment_terms->>'traderShareBps')::integer
                   ELSE FALSE
                 END
        ) INTO authority_present;
      END IF;
    ELSIF current_payout.status = 'paid' THEN
      IF OLD.status = 'approved'
            AND current_payout.approval_mode = 'external_manual'
            AND OLD.approval_mode = 'external_manual'
            AND current_payout.manual_approval_generation =
                  OLD.manual_approval_generation THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.payout_payment_receipts AS receipt
            JOIN public.payout_external_approval_authorities AS authority
              ON authority.payout_request_id = receipt.payout_request_id
             AND authority.authority_generation =
                   receipt.external_approval_generation
           WHERE receipt.payout_request_id = current_payout.id
             AND receipt.approval_mode = 'external_manual'
             AND receipt.external_approval_generation =
                   current_payout.manual_approval_generation
             AND receipt.operator_attested IS TRUE
             AND receipt.payment_rail = authority.payment_rail
             AND receipt.amount_cents = authority.net_amount_cents
             AND authority.gross_amount_cents =
                   ROUND(current_payout.amount * 100)::bigint
             AND authority.net_amount_cents = FLOOR(
                   authority.gross_amount_cents
                   * authority.trader_share_bps::numeric
                   / 10000
                 )::bigint
             AND authority.payment_rail = CASE
                   WHEN current_payout.payment_method = 'wise' THEN 'wise'
                   WHEN current_payout.payment_method IN (
                     'ach',
                     'wire',
                     'international_wire'
                   )
                     THEN 'mercury'
                   ELSE NULL
                 END
             AND receipt.payment_terms_sha256 IS NOT DISTINCT FROM
                   authority.payment_terms_sha256
             AND (
               (
                 authority.payment_terms_source = 'immutable_snapshot'
                 AND authority.payment_terms_sha256 =
                       current_payout.trade_data_snapshot
                         -> 'payoutPaymentTerms' ->> 'termsSha256'
                 AND authority.gross_amount_cents::text =
                       current_payout.trade_data_snapshot
                         -> 'payoutPaymentTerms' ->> 'grossAmountCents'
                 AND authority.net_amount_cents::text =
                       current_payout.trade_data_snapshot
                         -> 'payoutPaymentTerms' ->> 'netAmountCents'
                 AND authority.trader_share_bps::text =
                       current_payout.trade_data_snapshot
                         -> 'payoutPaymentTerms' ->> 'traderShareBps'
               )
               OR (
                 authority.payment_terms_source = 'legacy_split_basis'
                 AND current_payout.trade_data_snapshot IS NULL
               )
             )
             AND receipt.currency = 'USD'
             AND receipt.provider_reference = BTRIM(receipt.provider_reference)
             AND LENGTH(receipt.provider_reference) > 0
             AND receipt.sent_at >= authority.created_at
             AND receipt.evidence_source = CASE authority.payment_rail
                   WHEN 'wise' THEN 'wise_dashboard'
                   ELSE 'mercury_dashboard'
                 END
             AND current_payout.paid_at = receipt.sent_at
        ) INTO authority_present;
      ELSIF OLD.status = 'approved'
            AND current_payout.approval_mode = 'automatic_release'
            AND OLD.approval_mode = 'automatic_release'
            AND current_payout.manual_approval_generation =
                  OLD.manual_approval_generation THEN
        payment_terms := current_payout.trade_data_snapshot
          -> 'payoutPaymentTerms';
        SELECT EXISTS (
          SELECT 1
            FROM public.payout_payment_receipts AS receipt
            JOIN public.payout_action_commands AS command
              ON command.payout_request_id = receipt.payout_request_id
             AND command.eval_generation = current_payout.ai_eval_generation
             AND command.action = 'dispatch_payment'
            JOIN public.payout_events AS approval_event
              ON approval_event.payout_request_id = current_payout.id
             AND approval_event.event_type = 'status_change'
             AND approval_event.stage = 'approved'
             AND approval_event.from_status IN ('pending', 'pending_review')
             AND approval_event.to_status = 'approved'
             AND approval_event.payload->>'eval_generation' =
                   current_payout.ai_eval_generation::text
             AND approval_event.payload->>'dispatch_command_id' =
                   command.id::text
             AND approval_event.payload->>'payment_rail' =
                   command.payment_rail
             AND approval_event.payload->>'payment_terms_sha256' =
                   command.payment_terms_sha256
             AND approval_event.payload->>'approval_evidence_sha256' =
                   command.approval_evidence_sha256
             AND approval_event.payload->>'gross_amount_cents' =
                   command.gross_amount_cents::text
             AND approval_event.payload->>'net_amount_cents' =
                   command.net_amount_cents::text
           WHERE receipt.payout_request_id = current_payout.id
             AND receipt.receipt_kind = 'automatic_release_manual'
             AND receipt.approval_mode = 'automatic_release'
             AND receipt.external_approval_generation IS NULL
             AND receipt.operator_attested IS TRUE
             AND receipt.currency = 'USD'
             AND receipt.payment_rail = CASE
                   WHEN current_payout.payment_method = 'wise' THEN 'wise'
                   WHEN current_payout.payment_method IN (
                     'ach',
                     'wire',
                     'international_wire'
                   ) THEN 'mercury'
                   ELSE NULL
                 END
             AND receipt.evidence_source = CASE receipt.payment_rail
                   WHEN 'wise' THEN 'wise_dashboard'
                   ELSE 'mercury_dashboard'
                 END
             AND receipt.provider_reference = BTRIM(receipt.provider_reference)
             AND LENGTH(receipt.provider_reference) > 0
             AND receipt.sent_at >= approval_event.created_at
             AND receipt.amount_cents = command.net_amount_cents
             AND receipt.payment_terms_sha256 = command.payment_terms_sha256
             AND current_payout.paid_at = receipt.sent_at
             AND command.status = 'superseded'
             AND command.claimed_at IS NULL
             AND command.attempts = 0
             AND command.payment_method = current_payout.payment_method
             AND command.payment_method = payment_terms->>'paymentMethod'
             AND command.payment_rail = payment_terms->>'paymentRail'
             AND command.payment_terms_sha256 ~ '^[0-9a-f]{64}$'
             AND command.payment_terms_sha256 = payment_terms->>'termsSha256'
             AND command.approval_evidence_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 =
                   payment_terms->>'destinationFingerprintSha256'
             AND CASE
                   WHEN payment_terms->>'grossAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.gross_amount_cents =
                        (payment_terms->>'grossAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'netAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.net_amount_cents =
                        (payment_terms->>'netAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'traderShareBps' ~ '^[1-9][0-9]*$'
                   THEN command.trader_share_bps =
                        (payment_terms->>'traderShareBps')::integer
                   ELSE FALSE
                 END
        ) INTO authority_present;
      ELSE
        IF current_payout.payment_method = 'wise' THEN
          automatic_rail := 'wise';
          automatic_attempt := OLD.wise_execution_attempt_id;
          provider_terminal := (
            NULLIF(BTRIM(COALESCE(OLD.wise_transfer_id, '')), '')
              IS NOT NULL
            AND current_payout.wise_transfer_id = OLD.wise_transfer_id
            AND current_payout.wise_execution_attempt_id IS NOT DISTINCT FROM
                  OLD.wise_execution_attempt_id
            AND current_payout.wise_send_status = 'outgoing_payment_sent'
            AND current_payout.wise_send_terminal_at IS NOT NULL
            AND current_payout.paid_at IS NOT NULL
          );
        ELSIF current_payout.payment_method IN (
          'ach',
          'wire',
          'international_wire'
        ) AND (
          current_payout.approval_mode IS NULL
          OR current_payout.payment_method IN ('ach', 'wire')
        ) THEN
          automatic_rail := 'mercury';
          automatic_attempt := OLD.mercury_execution_attempt_id;
          provider_terminal := (
            NULLIF(BTRIM(COALESCE(OLD.mercury_request_id, '')), '')
              IS NOT NULL
            AND current_payout.mercury_request_id = OLD.mercury_request_id
            AND current_payout.mercury_execution_attempt_id IS NOT DISTINCT FROM
                  OLD.mercury_execution_attempt_id
            AND current_payout.mercury_send_status = 'approved'
            AND current_payout.mercury_send_terminal_at IS NOT NULL
            AND current_payout.paid_at IS NOT NULL
          );
        END IF;
      END IF;

      IF current_payout.approval_mode IS NULL
         AND OLD.approval_mode IS NULL
         AND current_payout.manual_approval_generation =
               OLD.manual_approval_generation THEN
        IF OLD.status = 'approved' THEN
          SELECT EXISTS (
            SELECT 1
              FROM public.payout_payment_receipts AS receipt
              LEFT JOIN public.accounts AS paid_account
                ON paid_account.id = current_payout.account_id
             WHERE receipt.payout_request_id = current_payout.id
               AND receipt.approval_mode = 'legacy'
               AND receipt.operator_attested IS TRUE
               AND receipt.currency = 'USD'
               AND receipt.payment_rail = CASE
                     WHEN current_payout.payment_method = 'wise' THEN 'wise'
                     WHEN current_payout.payment_method IN (
                       'ach',
                       'wire',
                       'international_wire'
                     ) THEN 'mercury'
                     ELSE NULL
                   END
               AND receipt.evidence_source = CASE receipt.payment_rail
                     WHEN 'wise' THEN 'wise_dashboard'
                     ELSE 'mercury_dashboard'
                   END
               AND receipt.provider_reference = BTRIM(receipt.provider_reference)
               AND LENGTH(receipt.provider_reference) > 0
               AND receipt.sent_at >= current_payout.created_at
               AND (
                 (
                   CASE
                     WHEN current_payout.trade_data_snapshot
                       -> 'payoutPaymentTerms' ->> 'grossAmountCents'
                         ~ '^[1-9][0-9]*$'
                      AND current_payout.trade_data_snapshot
                       -> 'payoutPaymentTerms' ->> 'netAmountCents'
                         ~ '^[1-9][0-9]*$'
                      AND current_payout.trade_data_snapshot
                       -> 'payoutPaymentTerms' ->> 'termsSha256'
                         ~ '^[0-9a-f]{64}$'
                     THEN current_payout.trade_data_snapshot
                       -> 'payoutPaymentTerms' ->> 'paymentRail' =
                           receipt.payment_rail
                      AND ROUND(current_payout.amount * 100)::bigint =
                           (current_payout.trade_data_snapshot
                             -> 'payoutPaymentTerms' ->> 'grossAmountCents')::bigint
                      AND receipt.amount_cents =
                           (current_payout.trade_data_snapshot
                             -> 'payoutPaymentTerms' ->> 'netAmountCents')::bigint
                      AND receipt.payment_terms_sha256 =
                           current_payout.trade_data_snapshot
                             -> 'payoutPaymentTerms' ->> 'termsSha256'
                     ELSE FALSE
                   END
                 )
                 OR (
                   current_payout.trade_data_snapshot IS NULL
                   AND paid_account.id IS NOT NULL
                   AND receipt.payment_terms_sha256 IS NULL
                   AND receipt.amount_cents = FLOOR(
                     ROUND(current_payout.amount * 100)::bigint
                     * CASE
                         WHEN COALESCE(
                           paid_account.split_basis_at,
                           paid_account.created_at
                         ) >= '2026-06-08T01:00:00Z'::timestamptz
                         THEN 9000
                         ELSE 8000
                       END::numeric
                     / 10000
                   )::bigint
                 )
               )
               AND current_payout.paid_at = receipt.sent_at
          ) INTO authority_present;
        END IF;

        authority_present := authority_present OR provider_terminal;
      ELSIF current_payout.approval_mode = 'automatic_release'
            AND OLD.approval_mode = 'automatic_release'
            AND current_payout.manual_approval_generation =
                  OLD.manual_approval_generation
            AND authority_present IS NOT TRUE THEN
        payment_terms := current_payout.trade_data_snapshot
          -> 'payoutPaymentTerms';
        SELECT provider_terminal AND EXISTS (
          SELECT 1
            FROM public.payout_action_commands AS command
            JOIN public.payout_events AS approval_event
              ON approval_event.payout_request_id = current_payout.id
             AND approval_event.event_type = 'status_change'
             AND approval_event.stage = 'approved'
             AND approval_event.from_status IN ('pending', 'pending_review')
             AND approval_event.to_status = 'approved'
             AND approval_event.payload->>'eval_generation' =
                   current_payout.ai_eval_generation::text
             AND approval_event.payload->>'dispatch_command_id' =
                   command.id::text
             AND approval_event.payload->>'payment_rail' =
                   command.payment_rail
             AND approval_event.payload->>'payment_terms_sha256' =
                   command.payment_terms_sha256
             AND approval_event.payload->>'approval_evidence_sha256' =
                   command.approval_evidence_sha256
             AND approval_event.payload->>'gross_amount_cents' =
                   command.gross_amount_cents::text
             AND approval_event.payload->>'net_amount_cents' =
                   command.net_amount_cents::text
           WHERE command.payout_request_id = current_payout.id
             AND command.eval_generation = current_payout.ai_eval_generation
             AND command.action = 'dispatch_payment'
             AND command.status IN ('pending', 'applied')
             AND automatic_rail IS NOT NULL
             AND automatic_attempt IS NOT NULL
             AND command.payment_rail = automatic_rail
             AND command.execution_attempt_id = automatic_attempt
             AND command.payment_method = current_payout.payment_method
             AND command.payment_method = payment_terms->>'paymentMethod'
             AND command.payment_rail = payment_terms->>'paymentRail'
             AND command.payment_terms_sha256 ~ '^[0-9a-f]{64}$'
             AND command.payment_terms_sha256 = payment_terms->>'termsSha256'
             AND command.approval_evidence_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 ~ '^[0-9a-f]{64}$'
             AND command.destination_fingerprint_sha256 =
                   payment_terms->>'destinationFingerprintSha256'
             AND CASE
                   WHEN payment_terms->>'grossAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.gross_amount_cents =
                        (payment_terms->>'grossAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'netAmountCents' ~ '^[1-9][0-9]*$'
                   THEN command.net_amount_cents =
                        (payment_terms->>'netAmountCents')::bigint
                   ELSE FALSE
                 END
             AND CASE
                   WHEN payment_terms->>'traderShareBps' ~ '^[1-9][0-9]*$'
                   THEN command.trader_share_bps =
                        (payment_terms->>'traderShareBps')::integer
                   ELSE FALSE
                 END
        ) INTO authority_present;
      END IF;
    END IF;

    IF authority_present IS NOT TRUE THEN
      RAISE EXCEPTION
        'payout money status requires current typed authority'
        USING ERRCODE = '23514',
              CONSTRAINT = 'ck_payout_money_status_authority';
    END IF;
    RETURN NULL;
  END
  $payout_money_status_authority$;

  DROP TRIGGER IF EXISTS trg_payout_money_status_authority
    ON public.payout_requests;
  CREATE CONSTRAINT TRIGGER trg_payout_money_status_authority
  AFTER UPDATE OF status
  ON public.payout_requests
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.status IS DISTINCT FROM NEW.status
    AND NEW.status IN ('approved', 'paid')
  )
  EXECUTE FUNCTION public.enforce_payout_money_status_authority();
  ALTER TABLE public.payout_requests
    ENABLE ALWAYS TRIGGER trg_payout_money_status_authority;
`

export const PAYOUT_AFFILIATE_PROVIDER_REFERENCE_SCHEMA_SQL = `
  -- Bound every lock wait: a busy table must fail this migration fast (safeExec
  -- logs it; the next cold start retries) instead of queueing all writers
  -- behind an unbounded LOCK TABLE wait. SET LOCAL scopes the setting to the
  -- enclosing single-query implicit transaction — verified: it applies here
  -- and does not leak to the pooled session.
  SET LOCAL lock_timeout = '10s';

  -- Drain old writers before taking the registry DDL/backfill snapshot. These
  -- locks are held through trigger installation by the enclosing single-query
  -- transaction, so a rolling-deploy writer cannot commit an unreserved
  -- provider reference between the final assertion and CREATE TRIGGER.
  -- Lock order MUST stay commissions -> affiliate_payouts: the redeem path
  -- (consumeAffiliateCommissionForCredit) locks commissions before
  -- affiliate_payouts inside one CTE statement, and this migration later runs
  -- trigger DDL on commissions — taking commissions first keeps every
  -- transaction on one ordering, so a concurrent redeem waits instead of
  -- deadlocking the deploy. SHARE ROW EXCLUSIVE conflicts with the redeem's
  -- ROW EXCLUSIVE and matches what CREATE TRIGGER itself acquires.
  LOCK TABLE public.commissions IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.affiliate_payouts IN EXCLUSIVE MODE;

  DO $affiliate_provider_reference_source_kind$
  DECLARE
    current_definition TEXT;
  BEGIN
    SELECT pg_catalog.regexp_replace(
             pg_catalog.pg_get_constraintdef(constraint_row.oid),
             '\\s+', '', 'g'
           )
      INTO current_definition
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid =
             'public.payout_provider_reference_registry'::pg_catalog.regclass
       AND constraint_row.conname =
             'payout_provider_reference_registry_source_kind_check';

    IF current_definition IS DISTINCT FROM
         'CHECK(((source_kind)::text=ANY((ARRAY[''payout_request''::charactervarying,''payment_receipt''::charactervarying,''affiliate_payout''::charactervarying,''affiliate_legacy_reference''::charactervarying])::text[])))' THEN
      ALTER TABLE public.payout_provider_reference_registry
        DROP CONSTRAINT IF EXISTS
          payout_provider_reference_registry_source_kind_check;
      ALTER TABLE public.payout_provider_reference_registry
        ADD CONSTRAINT
          payout_provider_reference_registry_source_kind_check
        CHECK (
          source_kind IN (
            'payout_request',
            'payment_receipt',
            'affiliate_payout',
            'affiliate_legacy_reference'
          )
        );
    END IF;
  END
  $affiliate_provider_reference_source_kind$;

  -- Fail the migration before ON CONFLICT can hide dirty canonical provider
  -- data. Legacy txn_reference values were free-form operator notes, so they
  -- are not provider identities and are intentionally excluded. New operator
  -- evidence is reserved by the immutable receipt trigger below.
  DO $affiliate_provider_reference_preflight$
  BEGIN
    IF EXISTS (
      WITH affiliate_sources AS (
        SELECT 'mercury'::text AS payment_rail,
               LOWER(BTRIM(payout.mercury_request_id)) AS normalized_reference,
               'affiliate_payout'::text AS source_kind,
               payout.id::text AS payout_request_id
          FROM public.affiliate_payouts AS payout
         WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
        UNION ALL
        SELECT 'wise', LOWER(BTRIM(payout.wise_transfer_id)),
               'affiliate_payout', payout.id::text
          FROM public.affiliate_payouts AS payout
         WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
      ), all_bindings AS (
        SELECT registry.payment_rail,
               registry.normalized_reference,
               registry.source_kind,
               registry.payout_request_id
          FROM public.payout_provider_reference_registry AS registry
        UNION ALL
        SELECT source.payment_rail,
               source.normalized_reference,
               source.source_kind,
               source.payout_request_id
          FROM affiliate_sources AS source
      )
      SELECT 1
        FROM all_bindings
       GROUP BY payment_rail, normalized_reference
      HAVING COUNT(DISTINCT (source_kind, payout_request_id)) > 1
    ) THEN
      RAISE EXCEPTION
        'affiliate provider reference is already reused across money records'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $affiliate_provider_reference_preflight$;

  -- Re-declare the reservation function for upgrades from the first registry
  -- revision. Same-record aliases are legitimate; another record never is.
  CREATE OR REPLACE FUNCTION public.reserve_payout_provider_reference(
    reserved_rail TEXT,
    reserved_reference TEXT,
    reserved_source_kind TEXT,
    reserved_source_column TEXT,
    reserved_payout_request_id TEXT
  )
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $reserve_payout_provider_reference$
  DECLARE
    normalized TEXT := LOWER(BTRIM(reserved_reference));
    existing public.payout_provider_reference_registry%ROWTYPE;
  BEGIN
    IF normalized IS NULL OR normalized = '' THEN
      RETURN;
    END IF;

    INSERT INTO public.payout_provider_reference_registry (
      payment_rail, normalized_reference, source_kind, source_column,
      payout_request_id
    ) VALUES (
      reserved_rail, normalized, reserved_source_kind,
      reserved_source_column, reserved_payout_request_id
    )
    ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

    IF FOUND THEN
      RETURN;
    END IF;

    SELECT *
      INTO existing
      FROM public.payout_provider_reference_registry AS registry
     WHERE registry.payment_rail = reserved_rail
       AND registry.normalized_reference = normalized;

    IF existing.source_kind IS DISTINCT FROM reserved_source_kind
       OR existing.payout_request_id IS DISTINCT FROM reserved_payout_request_id THEN
      RAISE EXCEPTION
        'payout provider reference is already bound to another money record'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $reserve_payout_provider_reference$;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT 'mercury', LOWER(BTRIM(payout.mercury_request_id)),
         'affiliate_payout', 'mercury_request_id', payout.id
    FROM public.affiliate_payouts AS payout
   WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT 'wise', LOWER(BTRIM(payout.wise_transfer_id)),
         'affiliate_payout', 'wise_transfer_id', payout.id
    FROM public.affiliate_payouts AS payout
   WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  DO $affiliate_legacy_reference_overlap_preflight$
  BEGIN
    IF EXISTS (
      WITH legacy_references AS (
        SELECT CASE
                 WHEN LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury')
                   THEN 'mercury'
                 ELSE 'wise'
               END AS payment_rail,
               LOWER(BTRIM(payout.txn_reference)) AS normalized_reference,
               payout.id::text AS payout_request_id
          FROM public.affiliate_payouts AS payout
         WHERE COALESCE(payout.payout_kind, 'cash') = 'cash'
           AND NULLIF(BTRIM(payout.txn_reference), '') IS NOT NULL
           AND LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury', 'wise')
      )
      SELECT 1
        FROM legacy_references AS legacy
        JOIN public.payout_provider_reference_registry AS registry
          ON registry.payment_rail = legacy.payment_rail
         AND registry.normalized_reference = legacy.normalized_reference
       WHERE NOT (
         (
           registry.source_kind = 'affiliate_payout'
           AND registry.payout_request_id = legacy.payout_request_id
         )
         OR (
           registry.source_kind = 'affiliate_legacy_reference'
           AND registry.payout_request_id =
                 'legacy:' || pg_catalog.md5(
                   legacy.payment_rail || ':' || legacy.normalized_reference
                 )
         )
       )
    ) THEN
      RAISE EXCEPTION
        'affiliate legacy reference overlaps a different provider owner'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $affiliate_legacy_reference_overlap_preflight$;

  -- Historical txn_reference was a mutable memo/batch field. Preserve every
  -- distinct value as an unowned tombstone: it cannot be presented later as
  -- fresh typed evidence, but shared legacy text is never falsely assigned to
  -- one of the historical payouts that happened to contain it.
  INSERT INTO public.payout_provider_reference_registry (
    payment_rail, normalized_reference, source_kind, source_column,
    payout_request_id
  )
  SELECT DISTINCT
         CASE
           WHEN LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury')
             THEN 'mercury'
           ELSE 'wise'
         END,
         LOWER(BTRIM(payout.txn_reference)),
         'affiliate_legacy_reference', 'legacy_untyped_txn_reference',
         'legacy:' || pg_catalog.md5(
           CASE
             WHEN LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury')
               THEN 'mercury'
             ELSE 'wise'
           END || ':' || LOWER(BTRIM(payout.txn_reference))
         )
    FROM public.affiliate_payouts AS payout
   WHERE COALESCE(payout.payout_kind, 'cash') = 'cash'
     AND NULLIF(BTRIM(payout.txn_reference), '') IS NOT NULL
     AND LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury', 'wise')
  ON CONFLICT (payment_rail, normalized_reference) DO NOTHING;

  DO $assert_affiliate_provider_reference_backfill$
  BEGIN
    IF EXISTS (
      WITH affiliate_sources AS (
        SELECT 'mercury'::text AS payment_rail,
               LOWER(BTRIM(payout.mercury_request_id)) AS normalized_reference,
               payout.id::text AS payout_request_id
          FROM public.affiliate_payouts AS payout
         WHERE NULLIF(BTRIM(payout.mercury_request_id), '') IS NOT NULL
        UNION ALL
        SELECT 'wise', LOWER(BTRIM(payout.wise_transfer_id)), payout.id::text
          FROM public.affiliate_payouts AS payout
         WHERE NULLIF(BTRIM(payout.wise_transfer_id), '') IS NOT NULL
      )
      SELECT 1
        FROM affiliate_sources AS source
        LEFT JOIN public.payout_provider_reference_registry AS registry
          ON registry.payment_rail = source.payment_rail
         AND registry.normalized_reference = source.normalized_reference
         AND registry.source_kind = 'affiliate_payout'
         AND registry.payout_request_id = source.payout_request_id
       WHERE registry.normalized_reference IS NULL
    ) THEN
      RAISE EXCEPTION
        'affiliate provider reference registry backfill is incomplete or conflicted'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $assert_affiliate_provider_reference_backfill$;

  DO $assert_affiliate_legacy_reference_tombstones$
  BEGIN
    IF EXISTS (
      WITH legacy_references AS (
        SELECT CASE
                 WHEN LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury')
                   THEN 'mercury'
                 ELSE 'wise'
               END AS payment_rail,
               LOWER(BTRIM(payout.txn_reference)) AS normalized_reference,
               payout.id::text AS payout_request_id
          FROM public.affiliate_payouts AS payout
         WHERE COALESCE(payout.payout_kind, 'cash') = 'cash'
           AND NULLIF(BTRIM(payout.txn_reference), '') IS NOT NULL
           AND LOWER(BTRIM(payout.payout_method)) IN ('ach', 'mercury', 'wise')
      )
      SELECT 1
        FROM legacy_references AS legacy
        LEFT JOIN public.payout_provider_reference_registry AS registry
          ON registry.payment_rail = legacy.payment_rail
         AND registry.normalized_reference = legacy.normalized_reference
       WHERE registry.normalized_reference IS NULL
          OR NOT (
            (
              registry.source_kind = 'affiliate_payout'
              AND registry.payout_request_id = legacy.payout_request_id
            )
            OR (
              registry.source_kind = 'affiliate_legacy_reference'
              AND registry.payout_request_id =
                    'legacy:' || pg_catalog.md5(
                      legacy.payment_rail || ':' || legacy.normalized_reference
                    )
            )
          )
    ) THEN
      RAISE EXCEPTION
        'affiliate legacy provider-reference tombstone backfill is incomplete'
        USING ERRCODE = '23505',
              CONSTRAINT = 'uq_payout_provider_reference_global_ci';
    END IF;
  END
  $assert_affiliate_legacy_reference_tombstones$;

  CREATE OR REPLACE FUNCTION public.reserve_affiliate_payout_provider_references()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $reserve_affiliate_payout_provider_references$
  DECLARE
    typed_rail TEXT := CASE
      WHEN LOWER(BTRIM(NEW.payout_method)) IN ('ach', 'mercury') THEN 'mercury'
      WHEN LOWER(BTRIM(NEW.payout_method)) = 'wise' THEN 'wise'
      ELSE NULL
    END;
  BEGIN
    PERFORM public.reserve_payout_provider_reference(
      'mercury', NEW.mercury_request_id, 'affiliate_payout',
      'mercury_request_id', NEW.id
    );
    PERFORM public.reserve_payout_provider_reference(
      'wise', NEW.wise_transfer_id, 'affiliate_payout',
      'wise_transfer_id', NEW.id
    );
    IF COALESCE(NEW.payout_kind, 'cash') = 'cash'
       AND typed_rail IS NOT NULL THEN
      PERFORM public.reserve_payout_provider_reference(
        typed_rail, NEW.txn_reference, 'affiliate_payout',
        'txn_reference', NEW.id
      );
    END IF;
    RETURN NEW;
  END
  $reserve_affiliate_payout_provider_references$;

  DROP TRIGGER IF EXISTS trg_affiliate_payouts_reserve_provider_references
    ON public.affiliate_payouts;
  CREATE TRIGGER trg_affiliate_payouts_reserve_provider_references
  BEFORE INSERT OR UPDATE OF mercury_request_id, wise_transfer_id,
    txn_reference, payout_method, payout_kind
  ON public.affiliate_payouts
  FOR EACH ROW
  EXECUTE FUNCTION public.reserve_affiliate_payout_provider_references();
  ALTER TABLE public.affiliate_payouts
    ENABLE ALWAYS TRIGGER trg_affiliate_payouts_reserve_provider_references;

  -- Keep affiliate provider traffic in typed audit relations with an exact FK
  -- to affiliate_payouts. The trader audit tables retain their existing
  -- payout_requests FK and are not generalized or weakened.
  CREATE TABLE IF NOT EXISTS public.affiliate_mercury_send_audit (
    id BIGSERIAL PRIMARY KEY,
    affiliate_payout_id VARCHAR(50) NOT NULL
      REFERENCES public.affiliate_payouts(id),
    endpoint VARCHAR(64) NOT NULL,
    request_body JSONB,
    response_status INTEGER,
    response_body JSONB,
    mercury_request_id VARCHAR(255),
    mercury_recipient_id VARCHAR(255),
    initiated_by VARCHAR(32) NOT NULL DEFAULT 'bot',
    initiated_via VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_affiliate_mercury_send_audit_payout
    ON public.affiliate_mercury_send_audit
      (affiliate_payout_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_affiliate_mercury_send_audit_request
    ON public.affiliate_mercury_send_audit (LOWER(mercury_request_id))
    WHERE mercury_request_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS public.affiliate_wise_send_audit (
    id BIGSERIAL PRIMARY KEY,
    affiliate_payout_id VARCHAR(50) NOT NULL
      REFERENCES public.affiliate_payouts(id),
    endpoint VARCHAR(128) NOT NULL,
    request_body JSONB,
    response_status INTEGER,
    response_body JSONB,
    wise_transfer_id VARCHAR(64),
    wise_recipient_id VARCHAR(64),
    wise_quote_id VARCHAR(64),
    sca_challenged BOOLEAN NOT NULL DEFAULT FALSE,
    initiated_by VARCHAR(32) NOT NULL DEFAULT 'bot',
    initiated_via VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_affiliate_wise_send_audit_payout
    ON public.affiliate_wise_send_audit
      (affiliate_payout_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_affiliate_wise_send_audit_transfer
    ON public.affiliate_wise_send_audit (LOWER(wise_transfer_id))
    WHERE wise_transfer_id IS NOT NULL;

  -- Force mutations from every generation of the web app and bot onto the same
  -- per-affiliate money mutex. New application transactions take this lock
  -- before eligibility reads. These triggers close write/write races, while
  -- provider rails remain dark during rolling deploy because an old
  -- read-before-write statement can retain a pre-lock READ COMMITTED snapshot.
  CREATE OR REPLACE FUNCTION public.lock_commission_affiliate_money_ledger()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $lock_commission_affiliate_money_ledger$
  DECLARE
    owner_id TEXT;
  BEGIN
    FOR owner_id IN
      SELECT DISTINCT candidate
        FROM pg_catalog.unnest(ARRAY[
          CASE WHEN TG_OP <> 'INSERT'
            THEN OLD.affiliate_user_id END,
          CASE WHEN TG_OP <> 'DELETE'
            THEN NEW.affiliate_user_id END
        ]) AS candidate
       WHERE candidate IS NOT NULL AND BTRIM(candidate) <> ''
       ORDER BY candidate
    LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('affiliate-money:' || owner_id, 0)
      );
    END LOOP;

    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END
  $lock_commission_affiliate_money_ledger$;

  CREATE OR REPLACE FUNCTION public.lock_affiliate_payout_money_ledger()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $lock_affiliate_payout_money_ledger$
  DECLARE
    owner_id TEXT;
  BEGIN
    FOR owner_id IN
      SELECT DISTINCT candidate
        FROM pg_catalog.unnest(ARRAY[
          CASE WHEN TG_OP <> 'INSERT' THEN OLD.affiliate_user_id END,
          CASE WHEN TG_OP <> 'DELETE' THEN NEW.affiliate_user_id END
        ]) AS candidate
       WHERE candidate IS NOT NULL AND BTRIM(candidate) <> ''
       ORDER BY candidate
    LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('affiliate-money:' || owner_id, 0)
      );
    END LOOP;

    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END
  $lock_affiliate_payout_money_ledger$;

  DROP TRIGGER IF EXISTS trg_commissions_affiliate_money_lock
    ON public.commissions;
  CREATE TRIGGER trg_commissions_affiliate_money_lock
  BEFORE INSERT OR UPDATE OR DELETE
  ON public.commissions
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_commission_affiliate_money_ledger();
  ALTER TABLE public.commissions
    ENABLE ALWAYS TRIGGER trg_commissions_affiliate_money_lock;

  DROP TRIGGER IF EXISTS trg_affiliate_payouts_money_lock
    ON public.affiliate_payouts;
  CREATE TRIGGER trg_affiliate_payouts_money_lock
  BEFORE INSERT OR UPDATE OR DELETE
  ON public.affiliate_payouts
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_affiliate_payout_money_ledger();
  ALTER TABLE public.affiliate_payouts
    ENABLE ALWAYS TRIGGER trg_affiliate_payouts_money_lock;

  CREATE TABLE IF NOT EXISTS public.affiliate_payout_payment_receipts (
    id VARCHAR(50) PRIMARY KEY,
    affiliate_payout_id VARCHAR(50) NOT NULL
      REFERENCES public.affiliate_payouts(id),
    from_status VARCHAR(32) NOT NULL
      CHECK (
        from_status IN (
          'new_manual', 'pending', 'approved', 'processing', 'rejected'
        )
      ),
    attestation_kind VARCHAR(24) NOT NULL
      CHECK (attestation_kind IN ('operator', 'provider')),
    actor_id VARCHAR(100) NOT NULL CHECK (LENGTH(BTRIM(actor_id)) > 0),
    actor_email VARCHAR(255) NOT NULL CHECK (LENGTH(BTRIM(actor_email)) > 0),
    payment_rail VARCHAR(20) NOT NULL
      CHECK (payment_rail IN ('mercury', 'wise')),
    provider_reference VARCHAR(255) NOT NULL
      CHECK (
        provider_reference = BTRIM(provider_reference)
        AND LENGTH(provider_reference) > 0
      ),
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency CHAR(3) NOT NULL CHECK (currency = 'USD'),
    provider_terminal_state VARCHAR(48) NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL,
    evidence_source VARCHAR(40) NOT NULL
      CHECK (
        evidence_source IN (
          'mercury_dashboard', 'wise_dashboard',
          'mercury_callback', 'wise_callback',
          'mercury_poll', 'wise_poll'
        )
      ),
    evidence_sha256 CHAR(64) NOT NULL
      CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
    affirmatively_attested BOOLEAN NOT NULL CHECK (affirmatively_attested),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT affiliate_payout_payment_receipt_rail_state_check CHECK (
      (
        payment_rail = 'mercury'
        AND provider_terminal_state = 'approved'
        AND evidence_source IN (
          'mercury_dashboard', 'mercury_callback', 'mercury_poll'
        )
      )
      OR (
        payment_rail = 'wise'
        AND provider_terminal_state = 'outgoing_payment_sent'
        AND evidence_source IN (
          'wise_dashboard', 'wise_callback', 'wise_poll'
        )
      )
    ),
    CONSTRAINT affiliate_payout_payment_receipt_kind_source_check CHECK (
      (attestation_kind = 'operator' AND evidence_source IN (
        'mercury_dashboard', 'wise_dashboard'
      ))
      OR (attestation_kind = 'provider' AND evidence_source IN (
        'mercury_callback', 'wise_callback', 'mercury_poll', 'wise_poll'
      ))
    ),
    UNIQUE (affiliate_payout_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS
    uq_affiliate_payout_payment_receipt_provider_ci
    ON public.affiliate_payout_payment_receipts (
      payment_rail, LOWER(provider_reference)
    );

  CREATE OR REPLACE FUNCTION public.reserve_affiliate_receipt_provider_reference()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $reserve_affiliate_receipt_provider_reference$
  BEGIN
    PERFORM public.reserve_payout_provider_reference(
      NEW.payment_rail,
      NEW.provider_reference,
      'affiliate_payout',
      'affiliate_payment_receipt.provider_reference',
      NEW.affiliate_payout_id
    );
    RETURN NEW;
  END
  $reserve_affiliate_receipt_provider_reference$;

  DROP TRIGGER IF EXISTS trg_affiliate_receipts_reserve_provider_reference
    ON public.affiliate_payout_payment_receipts;
  CREATE TRIGGER trg_affiliate_receipts_reserve_provider_reference
  BEFORE INSERT
  ON public.affiliate_payout_payment_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.reserve_affiliate_receipt_provider_reference();
  ALTER TABLE public.affiliate_payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_affiliate_receipts_reserve_provider_reference;

  CREATE OR REPLACE FUNCTION public.refuse_affiliate_payment_receipt_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $affiliate_payment_receipt_immutable$
  BEGIN
    RAISE EXCEPTION
      'affiliate payout payment receipts are append-only and immutable'
      USING ERRCODE = '55000';
  END
  $affiliate_payment_receipt_immutable$;

  DROP TRIGGER IF EXISTS trg_affiliate_payment_receipts_append_only
    ON public.affiliate_payout_payment_receipts;
  CREATE TRIGGER trg_affiliate_payment_receipts_append_only
  BEFORE UPDATE OR DELETE
  ON public.affiliate_payout_payment_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.refuse_affiliate_payment_receipt_mutation();
  ALTER TABLE public.affiliate_payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_affiliate_payment_receipts_append_only;

  DROP TRIGGER IF EXISTS trg_affiliate_payment_receipts_reject_truncate
    ON public.affiliate_payout_payment_receipts;
  CREATE TRIGGER trg_affiliate_payment_receipts_reject_truncate
  BEFORE TRUNCATE
  ON public.affiliate_payout_payment_receipts
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.refuse_affiliate_payment_receipt_mutation();
  ALTER TABLE public.affiliate_payout_payment_receipts
    ENABLE ALWAYS TRIGGER trg_affiliate_payment_receipts_reject_truncate;

  -- Releasing an active cash reservation after a provider handoff is itself a
  -- money-authority transition: a late successful callback may still arrive.
  -- Old/admin writers may cancel a pre-provider row, but once any provider
  -- attempt is visible they need exact durable terminal NOT-SENT evidence.
  CREATE OR REPLACE FUNCTION public.enforce_affiliate_cash_reservation_release()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $affiliate_cash_reservation_release$
  DECLARE
    provider_advanced BOOLEAN := FALSE;
    terminal_not_sent BOOLEAN := FALSE;
  BEGIN
    IF COALESCE(OLD.payout_kind, 'cash') <> 'cash'
       OR OLD.status NOT IN ('pending', 'approved', 'processing')
       OR NEW.status NOT IN ('rejected', 'failed') THEN
      RETURN NEW;
    END IF;

    provider_advanced :=
      NULLIF(BTRIM(COALESCE(OLD.mercury_request_id, '')), '') IS NOT NULL
      OR NULLIF(BTRIM(COALESCE(OLD.wise_transfer_id, '')), '') IS NOT NULL
      OR OLD.mercury_send_status IS NOT NULL
      OR OLD.wise_send_status IS NOT NULL;

    IF provider_advanced IS NOT TRUE THEN
      RETURN NEW;
    END IF;

    terminal_not_sent := (
      OLD.mercury_request_id IS NOT NULL
      AND NEW.mercury_request_id = OLD.mercury_request_id
      AND NEW.mercury_send_status IN ('rejected', 'cancelled')
      AND NEW.mercury_send_terminal_at IS NOT NULL
      AND EXISTS (
        SELECT 1
          FROM public.affiliate_mercury_send_audit AS audit
         WHERE audit.affiliate_payout_id = OLD.id
           AND audit.response_status IN (200, 409)
           AND audit.endpoint LIKE 'POST /account/%/transactions'
           AND LOWER(BTRIM(audit.mercury_request_id)) =
                 LOWER(BTRIM(OLD.mercury_request_id))
           AND (
             (
               NEW.mercury_send_status = 'rejected'
               AND LOWER(BTRIM(COALESCE(
                     audit.response_body->>'status', ''
                   ))) = 'failed'
             )
             OR (
               NEW.mercury_send_status = 'cancelled'
               AND LOWER(BTRIM(COALESCE(
                     audit.response_body->>'status', ''
                   ))) = 'cancelled'
             )
           )
      )
    ) OR (
      OLD.wise_transfer_id IS NOT NULL
      AND NEW.wise_transfer_id = OLD.wise_transfer_id
      AND NEW.wise_send_status IN (
        'cancelled', 'funds_refunded', 'charged_back'
      )
      AND NEW.wise_send_terminal_at IS NOT NULL
      AND EXISTS (
        SELECT 1
          FROM public.affiliate_wise_send_audit AS audit
         WHERE audit.affiliate_payout_id = OLD.id
           AND audit.response_status BETWEEN 200 AND 299
           AND LOWER(BTRIM(audit.wise_transfer_id)) =
                 LOWER(BTRIM(OLD.wise_transfer_id))
           AND LOWER(BTRIM(COALESCE(audit.response_body->>'status', ''))) =
                 LOWER(NEW.wise_send_status)
      )
    );

    IF terminal_not_sent IS NOT TRUE THEN
      RAISE EXCEPTION
        'affiliate cash reservation cannot be released after provider handoff without exact terminal not-sent evidence'
        USING ERRCODE = '23514',
              CONSTRAINT = 'ck_affiliate_cash_reservation_release_authority';
    END IF;
    RETURN NEW;
  END
  $affiliate_cash_reservation_release$;

  DROP TRIGGER IF EXISTS trg_affiliate_cash_reservation_release
    ON public.affiliate_payouts;
  CREATE TRIGGER trg_affiliate_cash_reservation_release
  BEFORE UPDATE OF status
  ON public.affiliate_payouts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_affiliate_cash_reservation_release();
  ALTER TABLE public.affiliate_payouts
    ENABLE ALWAYS TRIGGER trg_affiliate_cash_reservation_release;

  -- Once a provider handoff is visible, amount and rail are immutable even for
  -- old/raw writers. Otherwise a stale admin edit could change the authority
  -- terms after the provider received the original amount or destination rail.
  CREATE OR REPLACE FUNCTION public.enforce_affiliate_provider_bound_terms()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $affiliate_provider_bound_terms$
  DECLARE
    provider_advanced BOOLEAN := FALSE;
  BEGIN
    provider_advanced :=
      NULLIF(BTRIM(COALESCE(OLD.mercury_request_id, '')), '') IS NOT NULL
      OR NULLIF(BTRIM(COALESCE(OLD.wise_transfer_id, '')), '') IS NOT NULL
      OR OLD.mercury_send_status IS NOT NULL
      OR OLD.mercury_send_terminal_at IS NOT NULL
      OR OLD.wise_send_status IS NOT NULL
      OR OLD.wise_send_terminal_at IS NOT NULL;

    IF COALESCE(OLD.payout_kind, 'cash') = 'cash'
       AND provider_advanced
       AND (
         NEW.amount IS DISTINCT FROM OLD.amount
         OR NEW.payout_method IS DISTINCT FROM OLD.payout_method
       ) THEN
      RAISE EXCEPTION
        'affiliate payout amount and rail are immutable after provider handoff'
        USING ERRCODE = '23514',
              CONSTRAINT = 'ck_affiliate_provider_bound_terms';
    END IF;
    RETURN NEW;
  END
  $affiliate_provider_bound_terms$;

  DROP TRIGGER IF EXISTS trg_affiliate_provider_bound_terms
    ON public.affiliate_payouts;
  CREATE TRIGGER trg_affiliate_provider_bound_terms
  BEFORE UPDATE OF amount, payout_method
  ON public.affiliate_payouts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_affiliate_provider_bound_terms();
  ALTER TABLE public.affiliate_payouts
    ENABLE ALWAYS TRIGGER trg_affiliate_provider_bound_terms;

  CREATE OR REPLACE FUNCTION public.enforce_affiliate_paid_authority()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $affiliate_paid_authority$
  DECLARE
    current_payout public.affiliate_payouts%ROWTYPE;
    prior_payout public.affiliate_payouts%ROWTYPE;
    expected_from_status TEXT;
    authority_present BOOLEAN := FALSE;
    operator_transition_allowed BOOLEAN := FALSE;
    mercury_provider_authority BOOLEAN := FALSE;
    wise_provider_authority BOOLEAN := FALSE;
  BEGIN
    SELECT *
      INTO current_payout
      FROM public.affiliate_payouts
     WHERE id = NEW.id;

    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
      prior_payout := OLD;
      IF COALESCE(OLD.payout_kind, 'cash') = 'cash'
         AND OLD.status = 'paid' THEN
        IF current_payout.status <> 'paid'
           OR current_payout.affiliate_user_id IS DISTINCT FROM OLD.affiliate_user_id
           OR current_payout.amount IS DISTINCT FROM OLD.amount
           OR current_payout.payout_method IS DISTINCT FROM OLD.payout_method
           OR current_payout.txn_reference IS DISTINCT FROM OLD.txn_reference
           OR current_payout.processed_at IS DISTINCT FROM OLD.processed_at
           OR current_payout.approved_at IS DISTINCT FROM OLD.approved_at
           OR current_payout.approved_by IS DISTINCT FROM OLD.approved_by
           OR current_payout.source IS DISTINCT FROM OLD.source
           OR current_payout.payout_kind IS DISTINCT FROM OLD.payout_kind
           OR current_payout.mercury_request_id IS DISTINCT FROM OLD.mercury_request_id
           OR current_payout.mercury_send_status IS DISTINCT FROM OLD.mercury_send_status
           OR current_payout.mercury_send_terminal_at IS DISTINCT FROM OLD.mercury_send_terminal_at
           OR current_payout.wise_transfer_id IS DISTINCT FROM OLD.wise_transfer_id
           OR current_payout.wise_send_status IS DISTINCT FROM OLD.wise_send_status
           OR current_payout.wise_send_terminal_at IS DISTINCT FROM OLD.wise_send_terminal_at THEN
          RAISE EXCEPTION
            'paid affiliate cash payout evidence is immutable and terminal'
            USING ERRCODE = '23514',
                  CONSTRAINT = 'ck_affiliate_paid_evidence_immutable';
        END IF;
        RETURN NULL;
      END IF;

      expected_from_status := OLD.status;
      operator_transition_allowed :=
        OLD.status = 'approved'
        AND OLD.mercury_request_id IS NULL
        AND OLD.mercury_send_status IS NULL
        AND OLD.mercury_send_terminal_at IS NULL
        AND OLD.wise_transfer_id IS NULL
        AND OLD.wise_send_status IS NULL
        AND OLD.wise_send_terminal_at IS NULL
        AND current_payout.mercury_request_id IS NULL
        AND current_payout.mercury_send_status IS NULL
        AND current_payout.mercury_send_terminal_at IS NULL
        AND current_payout.wise_transfer_id IS NULL
        AND current_payout.wise_send_status IS NULL
        AND current_payout.wise_send_terminal_at IS NULL;
      mercury_provider_authority :=
        OLD.status IN ('approved', 'processing', 'rejected')
        AND OLD.mercury_request_id IS NOT NULL
        AND current_payout.mercury_request_id = OLD.mercury_request_id
        AND OLD.mercury_send_status = 'approved'
        AND current_payout.mercury_send_status = 'approved'
        AND OLD.mercury_send_terminal_at IS NOT NULL
        AND current_payout.mercury_send_terminal_at = OLD.mercury_send_terminal_at;
      wise_provider_authority :=
        OLD.status IN ('approved', 'processing', 'rejected')
        AND OLD.wise_transfer_id IS NOT NULL
        AND current_payout.wise_transfer_id = OLD.wise_transfer_id
        AND OLD.wise_send_status = 'outgoing_payment_sent'
        AND current_payout.wise_send_status = 'outgoing_payment_sent'
        AND OLD.wise_send_terminal_at IS NOT NULL
        AND current_payout.wise_send_terminal_at = OLD.wise_send_terminal_at;
    ELSE
      expected_from_status := 'new_manual';
      operator_transition_allowed :=
        current_payout.source = 'manual'
        AND current_payout.mercury_request_id IS NULL
        AND current_payout.mercury_send_status IS NULL
        AND current_payout.mercury_send_terminal_at IS NULL
        AND current_payout.wise_transfer_id IS NULL
        AND current_payout.wise_send_status IS NULL
        AND current_payout.wise_send_terminal_at IS NULL;
    END IF;

    IF current_payout.status <> 'paid'
       OR current_payout.payout_kind = 'commission_credit' THEN
      RETURN NULL;
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.affiliate_payout_payment_receipts AS receipt
       WHERE receipt.affiliate_payout_id = current_payout.id
         AND receipt.from_status = expected_from_status
         AND receipt.affirmatively_attested IS TRUE
         AND receipt.amount_cents = current_payout.amount
         AND receipt.currency = 'USD'
         AND COALESCE(current_payout.payout_kind, 'cash') = 'cash'
         AND current_payout.processed_at = receipt.sent_at
         AND current_payout.txn_reference IS NOT NULL
         AND LOWER(BTRIM(current_payout.txn_reference)) =
               LOWER(receipt.provider_reference)
         AND (
           expected_from_status = 'new_manual'
           OR receipt.sent_at >= (
             COALESCE(current_payout.approved_at, current_payout.created_at)
             AT TIME ZONE 'UTC'
           )
         )
         AND (
           (
             receipt.attestation_kind = 'operator'
             AND operator_transition_allowed
             AND (
               (
                 LOWER(BTRIM(current_payout.payout_method)) IN (
                   'ach', 'mercury'
                 )
                 AND receipt.payment_rail = 'mercury'
                 AND receipt.evidence_source = 'mercury_dashboard'
               )
               OR (
                 LOWER(BTRIM(current_payout.payout_method)) = 'wise'
                 AND receipt.payment_rail = 'wise'
                 AND receipt.evidence_source = 'wise_dashboard'
               )
             )
           )
           OR (
             receipt.attestation_kind = 'provider'
             AND (
               (
                 receipt.payment_rail = 'mercury'
                 AND mercury_provider_authority
                 AND LOWER(BTRIM(prior_payout.mercury_request_id)) =
                       LOWER(receipt.provider_reference)
                 AND receipt.sent_at = prior_payout.mercury_send_terminal_at
                 AND EXISTS (
                   SELECT 1
                     FROM public.affiliate_mercury_send_audit AS audit
                    WHERE audit.affiliate_payout_id = current_payout.id
                      AND audit.response_status IN (200, 409)
                      AND audit.endpoint LIKE 'POST /account/%/transactions'
                      AND LOWER(BTRIM(audit.mercury_request_id)) =
                            LOWER(receipt.provider_reference)
                      AND LOWER(BTRIM(COALESCE(
                            audit.response_body->>'status', ''
                          ))) = 'sent'
                 )
               )
               OR (
                 receipt.payment_rail = 'wise'
                 AND wise_provider_authority
                 AND LOWER(BTRIM(prior_payout.wise_transfer_id)) =
                       LOWER(receipt.provider_reference)
                 AND receipt.sent_at = prior_payout.wise_send_terminal_at
                 AND EXISTS (
                   SELECT 1
                     FROM public.affiliate_wise_send_audit AS audit
                    WHERE audit.affiliate_payout_id = current_payout.id
                      AND audit.response_status BETWEEN 200 AND 299
                      AND audit.endpoint LIKE 'GET /v1/transfers/%'
                      AND LOWER(BTRIM(audit.wise_transfer_id)) =
                            LOWER(receipt.provider_reference)
                      AND LOWER(BTRIM(COALESCE(
                            audit.response_body->>'status', ''
                          ))) = 'outgoing_payment_sent'
                 )
               )
             )
           )
         )
    ) INTO authority_present;

    IF authority_present IS NOT TRUE THEN
      RAISE EXCEPTION
        'affiliate paid status requires current typed payment authority'
        USING ERRCODE = '23514',
              CONSTRAINT = 'ck_affiliate_paid_authority';
    END IF;
    RETURN NULL;
  END
  $affiliate_paid_authority$;

  DROP TRIGGER IF EXISTS trg_affiliate_paid_authority
    ON public.affiliate_payouts;
  CREATE CONSTRAINT TRIGGER trg_affiliate_paid_authority
  AFTER INSERT OR UPDATE OF status, affiliate_user_id, amount, payout_method,
    txn_reference, processed_at, approved_at, approved_by, source, payout_kind,
    mercury_request_id, mercury_send_status, mercury_send_terminal_at,
    wise_transfer_id, wise_send_status, wise_send_terminal_at
  ON public.affiliate_payouts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_affiliate_paid_authority();
  ALTER TABLE public.affiliate_payouts
    ENABLE ALWAYS TRIGGER trg_affiliate_paid_authority;
`
