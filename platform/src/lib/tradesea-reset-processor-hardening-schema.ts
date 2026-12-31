export const TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY =
  '2026-07-31-tradesea-reset-processor-search-path-v1'

export const TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL = `
  ALTER FUNCTION
    public.classify_tradesea_reset_processor_candidate(
      character varying
    )
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_processor_identity_claim()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_processor_observation_admission()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_processor_outcome_admission()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.enforce_tradesea_reset_processor_transaction_claim()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.reduce_tradesea_reset_processor_candidate(
      character varying
    )
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.reject_tradesea_reset_processor_evidence_mutation()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.reject_tradesea_reset_processor_observation_mutation()
    SET search_path = pg_catalog, public, pg_temp;
  ALTER FUNCTION
    public.stamp_tradesea_reset_processor_candidate()
    SET search_path = pg_catalog, public, pg_temp;
`

export const TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;
  DO $$
  DECLARE
    invalid_relations TEXT;
    invalid_functions TEXT;
    unexpected_functions TEXT;
    invalid_triggers TEXT;
    unexpected_triggers TEXT;
  BEGIN
    WITH expected(relation_name) AS (
      VALUES
        ('tradesea_reset_processor_candidate_outcomes'),
        ('tradesea_reset_processor_candidates'),
        ('tradesea_reset_processor_identity_claims'),
        ('tradesea_reset_processor_observations'),
        ('tradesea_reset_processor_transaction_claims')
    )
    SELECT STRING_AGG(expected.relation_name, ', ')
      INTO invalid_relations
      FROM expected
      LEFT JOIN pg_catalog.pg_class AS installed
        ON installed.oid = pg_catalog.to_regclass(
             'public.' || expected.relation_name
           )
      LEFT JOIN pg_catalog.pg_namespace AS relation_schema
        ON relation_schema.oid = installed.relnamespace
     WHERE installed.oid IS NULL
        OR relation_schema.nspname IS DISTINCT FROM 'public'
        OR installed.relkind IS DISTINCT FROM 'r'::"char"
        OR installed.relpersistence IS DISTINCT FROM 'p'::"char"
        OR installed.relispartition
        OR installed.relrowsecurity
        OR installed.relforcerowsecurity
        OR EXISTS (
             SELECT 1
               FROM pg_catalog.pg_inherits AS inheritance
              WHERE inheritance.inhrelid = installed.oid
                 OR inheritance.inhparent = installed.oid
           );

    IF invalid_relations IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea processor evidence relation contracts are invalid: %',
        invalid_relations
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      function_signature,
      function_name,
      language_name,
      volatility,
      returns_set,
      argument_count,
      result_type,
      source_sha256
    ) AS (
      VALUES
        (
          'public.classify_tradesea_reset_processor_candidate(character varying)',
          'classify_tradesea_reset_processor_candidate',
          'sql',
          's'::"char",
          TRUE,
          1::SMALLINT,
          'TABLE(disposition character varying, reason_code character varying, matched_attempt_id character varying, matched_intent_id character varying, conflicting_candidate_id character varying, conflicting_observation_id character varying)',
          'cde5885186c54715dcaeb08cf97c29a76770047611c5a7154e9df7c94bd534fd'
        ),
        (
          'public.enforce_tradesea_reset_processor_identity_claim()',
          'enforce_tradesea_reset_processor_identity_claim',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          'f2674820eb35df4af39621d903fe6ef97cb44dbba47a49b80aff014fa7d0b9ca'
        ),
        (
          'public.enforce_tradesea_reset_processor_observation_admission()',
          'enforce_tradesea_reset_processor_observation_admission',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          '777599d8bda3be1c0f19b4a982cc6ebb74bd6bc0669489cdf181abb1b620314a'
        ),
        (
          'public.enforce_tradesea_reset_processor_outcome_admission()',
          'enforce_tradesea_reset_processor_outcome_admission',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          '21495527b1c53e99378106eb0aa590ffcd4d35188e45a6bebe6aec3dc095fa06'
        ),
        (
          'public.enforce_tradesea_reset_processor_transaction_claim()',
          'enforce_tradesea_reset_processor_transaction_claim',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          '3c1e9a350d66cf67b1a7db0b87be3d742eaba4c2a7252a961175dc6cff168fa6'
        ),
        (
          'public.reduce_tradesea_reset_processor_candidate(character varying)',
          'reduce_tradesea_reset_processor_candidate',
          'plpgsql',
          'v'::"char",
          TRUE,
          1::SMALLINT,
          'TABLE(outcome_id character varying, disposition character varying, reason_code character varying, terminal_state character varying, transitioned boolean)',
          '976c677e781c9e444b5148a2bf12a32df5aa3cd7e99977d975dad44f715e4a0e'
        ),
        (
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          'reject_tradesea_reset_processor_evidence_mutation',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          '80aec25f9a6edc67220c87bb1d87631aa646bdf965e7070f2724c56f170dd6d8'
        ),
        (
          'public.reject_tradesea_reset_processor_observation_mutation()',
          'reject_tradesea_reset_processor_observation_mutation',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          '9caa6e27730fe163f475c5b192555728dae6a00bb8d195c61eb0eabcb3ce9e04'
        ),
        (
          'public.stamp_tradesea_reset_processor_candidate()',
          'stamp_tradesea_reset_processor_candidate',
          'plpgsql',
          'v'::"char",
          FALSE,
          0::SMALLINT,
          'trigger',
          'a1147cdfb2045debfb527d068c84486211a6cd84b70616659079ada4dd2a10a4'
        )
    )
    SELECT STRING_AGG(expected.function_signature, ', ')
      INTO invalid_functions
      FROM expected
      LEFT JOIN pg_catalog.pg_proc AS installed
        ON installed.oid =
             pg_catalog.to_regprocedure(expected.function_signature)
      LEFT JOIN pg_catalog.pg_namespace AS function_schema
        ON function_schema.oid = installed.pronamespace
      LEFT JOIN pg_catalog.pg_language AS function_language
        ON function_language.oid = installed.prolang
     WHERE installed.oid IS NULL
        OR function_schema.nspname IS DISTINCT FROM 'public'
        OR installed.proname IS DISTINCT FROM expected.function_name
        OR function_language.lanname IS DISTINCT FROM expected.language_name
        OR installed.prokind IS DISTINCT FROM 'f'::"char"
        OR installed.provolatile IS DISTINCT FROM expected.volatility
        OR installed.proretset IS DISTINCT FROM expected.returns_set
        OR installed.pronargs IS DISTINCT FROM expected.argument_count
        OR installed.pronargdefaults <> 0
        OR installed.provariadic <> 0::OID
        OR installed.proisstrict
        OR installed.prosecdef
        OR installed.proleakproof
        OR installed.proparallel IS DISTINCT FROM 'u'::"char"
        OR installed.proconfig IS DISTINCT FROM
             ARRAY[
               'search_path=pg_catalog, public, pg_temp'
             ]::TEXT[]
        OR pg_catalog.pg_get_function_result(installed.oid)
             IS DISTINCT FROM expected.result_type
        OR pg_catalog.encode(
             pg_catalog.sha256(
               pg_catalog.convert_to(installed.prosrc, 'UTF8')
             ),
             'hex'
           ) IS DISTINCT FROM expected.source_sha256;

    IF invalid_functions IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea processor evidence function contracts are invalid: %',
        invalid_functions
        USING ERRCODE = '55000';
    END IF;

    WITH expected(function_signature) AS (
      VALUES
        ('public.classify_tradesea_reset_processor_candidate(character varying)'),
        ('public.enforce_tradesea_reset_processor_identity_claim()'),
        ('public.enforce_tradesea_reset_processor_observation_admission()'),
        ('public.enforce_tradesea_reset_processor_outcome_admission()'),
        ('public.enforce_tradesea_reset_processor_transaction_claim()'),
        ('public.reduce_tradesea_reset_processor_candidate(character varying)'),
        ('public.reject_tradesea_reset_processor_evidence_mutation()'),
        ('public.reject_tradesea_reset_processor_observation_mutation()'),
        ('public.stamp_tradesea_reset_processor_candidate()')
    ),
    expected_oids AS (
      SELECT pg_catalog.to_regprocedure(function_signature) AS function_oid
        FROM expected
    )
    SELECT STRING_AGG(
             installed.oid::REGPROCEDURE::TEXT,
             ', '
             ORDER BY installed.oid::REGPROCEDURE::TEXT
           )
      INTO unexpected_functions
      FROM pg_catalog.pg_proc AS installed
      JOIN pg_catalog.pg_namespace AS function_schema
        ON function_schema.oid = installed.pronamespace
     WHERE function_schema.nspname = 'public'
       AND installed.proname IN (
         'classify_tradesea_reset_processor_candidate',
         'enforce_tradesea_reset_processor_identity_claim',
         'enforce_tradesea_reset_processor_observation_admission',
         'enforce_tradesea_reset_processor_outcome_admission',
         'enforce_tradesea_reset_processor_transaction_claim',
         'reduce_tradesea_reset_processor_candidate',
         'reject_tradesea_reset_processor_evidence_mutation',
         'reject_tradesea_reset_processor_observation_mutation',
         'stamp_tradesea_reset_processor_candidate'
       )
       AND installed.oid NOT IN (
         SELECT function_oid
           FROM expected_oids
          WHERE function_oid IS NOT NULL
       );

    IF unexpected_functions IS NOT NULL THEN
      RAISE EXCEPTION
        'Unexpected TradeSea processor evidence functions: %',
        unexpected_functions
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      trigger_name,
      function_signature,
      trigger_type
    ) AS (
      VALUES
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_admission',
          'public.enforce_tradesea_reset_processor_outcome_admission()',
          7::SMALLINT
        ),
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_append_only',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          27::SMALLINT
        ),
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_reject_truncate',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          34::SMALLINT
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_admission',
          'public.stamp_tradesea_reset_processor_candidate()',
          7::SMALLINT
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_append_only',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          27::SMALLINT
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_reject_truncate',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          34::SMALLINT
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_admission',
          'public.enforce_tradesea_reset_processor_identity_claim()',
          7::SMALLINT
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_append_only',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          27::SMALLINT
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_reject_truncate',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          34::SMALLINT
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observation_admission',
          'public.enforce_tradesea_reset_processor_observation_admission()',
          7::SMALLINT
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observations_append_only',
          'public.reject_tradesea_reset_processor_observation_mutation()',
          27::SMALLINT
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observations_reject_truncate',
          'public.reject_tradesea_reset_processor_observation_mutation()',
          34::SMALLINT
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_admission',
          'public.enforce_tradesea_reset_processor_transaction_claim()',
          7::SMALLINT
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_append_only',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          27::SMALLINT
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_reject_truncate',
          'public.reject_tradesea_reset_processor_evidence_mutation()',
          34::SMALLINT
        )
    )
    SELECT STRING_AGG(expected.trigger_name, ', ')
      INTO invalid_triggers
      FROM expected
      LEFT JOIN pg_catalog.pg_trigger AS installed
        ON installed.tgname = expected.trigger_name
       AND installed.tgrelid = pg_catalog.to_regclass(
             'public.' || expected.relation_name
           )
       AND NOT installed.tgisinternal
     WHERE installed.oid IS NULL
        OR installed.tgfoid IS DISTINCT FROM
             pg_catalog.to_regprocedure(expected.function_signature)
        OR installed.tgtype IS DISTINCT FROM expected.trigger_type
        OR installed.tgenabled IS DISTINCT FROM 'A'::"char"
        OR installed.tgdeferrable
        OR installed.tginitdeferred
        OR installed.tgconstraint <> 0::OID
        OR installed.tgconstrrelid <> 0::OID
        OR installed.tgconstrindid <> 0::OID
        OR installed.tgparentid <> 0::OID
        OR installed.tgqual IS NOT NULL
        OR installed.tgattr::TEXT <> ''
        OR pg_catalog.octet_length(installed.tgargs) <> 0
        OR installed.tgoldtable IS NOT NULL
        OR installed.tgnewtable IS NOT NULL;

    IF invalid_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea processor evidence trigger contracts are invalid: %',
        invalid_triggers
        USING ERRCODE = '55000';
    END IF;

    WITH expected(relation_name, trigger_name) AS (
      VALUES
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_admission'
        ),
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_append_only'
        ),
        (
          'tradesea_reset_processor_candidate_outcomes',
          'trg_tradesea_reset_processor_outcomes_reject_truncate'
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_admission'
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_append_only'
        ),
        (
          'tradesea_reset_processor_candidates',
          'trg_tradesea_reset_processor_candidates_reject_truncate'
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_admission'
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_append_only'
        ),
        (
          'tradesea_reset_processor_identity_claims',
          'trg_tradesea_reset_processor_identity_claims_reject_truncate'
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observation_admission'
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observations_append_only'
        ),
        (
          'tradesea_reset_processor_observations',
          'trg_tradesea_reset_processor_observations_reject_truncate'
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_admission'
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_append_only'
        ),
        (
          'tradesea_reset_processor_transaction_claims',
          'trg_tradesea_reset_processor_tx_claims_reject_truncate'
        )
    )
    SELECT STRING_AGG(
             relation.relname || '.' || installed.tgname,
             ', '
             ORDER BY relation.relname, installed.tgname
           )
      INTO unexpected_triggers
      FROM pg_catalog.pg_trigger AS installed
      JOIN pg_catalog.pg_class AS relation
        ON relation.oid = installed.tgrelid
      JOIN pg_catalog.pg_namespace AS relation_schema
        ON relation_schema.oid = relation.relnamespace
     WHERE NOT installed.tgisinternal
       AND relation_schema.nspname = 'public'
       AND relation.relname IN (
         'tradesea_reset_processor_candidate_outcomes',
         'tradesea_reset_processor_candidates',
         'tradesea_reset_processor_identity_claims',
         'tradesea_reset_processor_observations',
         'tradesea_reset_processor_transaction_claims'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM expected
          WHERE expected.relation_name = relation.relname
            AND expected.trigger_name = installed.tgname
       );

    IF unexpected_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'Unexpected TradeSea processor evidence triggers: %',
        unexpected_triggers
        USING ERRCODE = '55000';
    END IF;
  END
  $$;
`

export function getTradeseaResetProcessorHardeningCatalogAssertionsSql(): string {
  return TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL
}
