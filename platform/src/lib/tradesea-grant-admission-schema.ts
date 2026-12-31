export const TRADESEA_UNRESOLVED_GRANT_STATUSES = [
  'pending',
  'submitted',
  'completing',
  'unknown_outcome',
  'needs_review',
] as const

const unresolvedGrantStatusSql = TRADESEA_UNRESOLVED_GRANT_STATUSES
  .map(status => `'${status}'::text`)
  .join(', ')

const allGrantStatusSql = [
  ...TRADESEA_UNRESOLVED_GRANT_STATUSES,
  'completed',
  'failed',
]
  .map(status => `'${status}'::text`)
  .join(', ')

export const TRADESEA_GRANT_SHAPE_INSTALL_MIGRATION_KEY =
  '2026-07-31-tradesea-grant-shape-install-v1'

export const TRADESEA_GRANT_SHAPE_VALIDATE_MIGRATION_KEY =
  '2026-07-31-tradesea-grant-shape-validate-v1'

export const TRADESEA_GRANT_SHAPE_CANONICAL_EXPRESSION =
  "(((op_type)::text <> 'grant_account'::text) OR " +
  '((user_id IS NOT NULL) AND (status IS NOT NULL) AND ' +
  "((status)::text = ANY (ARRAY['pending'::text, " +
  "'submitted'::text, 'completing'::text, " +
  "'unknown_outcome'::text, 'needs_review'::text, " +
  "'completed'::text, 'failed'::text]))))"

export const TRADESEA_GRANT_SHAPE_CANONICAL_DEFINITION =
  `CHECK (${TRADESEA_GRANT_SHAPE_CANONICAL_EXPRESSION})`

export const TRADESEA_GRANT_SHAPE_INSTALL_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;

  DO $tradesea_grant_shape_install$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM PG_CATALOG.pg_constraint AS installed
       WHERE installed.conrelid =
             PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
         AND installed.conname = 'ck_rithmic_batch_grant_shape'
    ) THEN
      ALTER TABLE public.rithmic_batch_queue
        ADD CONSTRAINT ck_rithmic_batch_grant_shape
        CHECK (
          op_type::text <> 'grant_account'::text
          OR (
            user_id IS NOT NULL
            AND status IS NOT NULL
            AND status::text = ANY (ARRAY[${allGrantStatusSql}])
          )
        )
        NOT VALID;
    END IF;
  END
  $tradesea_grant_shape_install$;
`

const tradeseaGrantShapePreflightSql = `
  DO $tradesea_grant_shape_preflight$
  DECLARE
    malformed_grants TEXT;
  BEGIN
    SELECT PG_CATALOG.LEFT(
             PG_CATALOG.STRING_AGG(
               queue.id ||
                 '[owner=' || COALESCE(queue.user_id, 'NULL') ||
                 ',status=' || COALESCE(queue.status, 'NULL') ||
                 ']',
               '; '
               ORDER BY queue.created_at, queue.id
             ),
             6000
           )
      INTO malformed_grants
      FROM public.rithmic_batch_queue AS queue
     WHERE queue.op_type::text = 'grant_account'::text
       AND (
         queue.user_id IS NULL
         OR queue.status IS NULL
         OR NOT (
           queue.status::text = ANY (ARRAY[${allGrantStatusSql}])
         )
       );

    IF malformed_grants IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea grant-shape guard found unattributed or malformed grant rows'
        USING
          ERRCODE = '55000',
          DETAIL = malformed_grants,
          HINT =
            'Attribute every grant row and reconcile unknown statuses from vendor evidence before retrying.';
    END IF;
  END
  $tradesea_grant_shape_preflight$;
`

function getTradeseaGrantShapeCatalogAssertionsSql(
  requireValidated: boolean,
): string {
  return `
    SET LOCAL search_path = pg_catalog, public, pg_temp;

    DO $tradesea_grant_shape_catalog$
    DECLARE
      valid_guard_count INTEGER;
    BEGIN
      SELECT PG_CATALOG.COUNT(*)::integer
        INTO valid_guard_count
        FROM PG_CATALOG.pg_constraint AS installed
        JOIN PG_CATALOG.pg_class AS guarded_relation
          ON guarded_relation.oid = installed.conrelid
        JOIN PG_CATALOG.pg_namespace AS guarded_namespace
          ON guarded_namespace.oid = guarded_relation.relnamespace
        JOIN PG_CATALOG.pg_namespace AS constraint_namespace
          ON constraint_namespace.oid = installed.connamespace
        JOIN PG_CATALOG.pg_attribute AS op_type_attribute
          ON op_type_attribute.attrelid = guarded_relation.oid
         AND op_type_attribute.attname = 'op_type'
         AND op_type_attribute.attnum > 0
         AND op_type_attribute.attisdropped IS FALSE
        JOIN PG_CATALOG.pg_attribute AS user_id_attribute
          ON user_id_attribute.attrelid = guarded_relation.oid
         AND user_id_attribute.attname = 'user_id'
         AND user_id_attribute.attnum > 0
         AND user_id_attribute.attisdropped IS FALSE
        JOIN PG_CATALOG.pg_attribute AS status_attribute
          ON status_attribute.attrelid = guarded_relation.oid
         AND status_attribute.attname = 'status'
         AND status_attribute.attnum > 0
         AND status_attribute.attisdropped IS FALSE
       WHERE installed.conrelid =
             PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
         AND installed.conname = 'ck_rithmic_batch_grant_shape'
         AND installed.contype = 'c'
         AND guarded_namespace.nspname = 'public'
         AND constraint_namespace.nspname = 'public'
         AND guarded_relation.relname = 'rithmic_batch_queue'
         AND guarded_relation.relkind = 'r'
         AND guarded_relation.relpersistence = 'p'
         AND installed.condeferrable IS FALSE
         AND installed.condeferred IS FALSE
         AND installed.conislocal IS TRUE
         AND installed.coninhcount = 0
         AND installed.connoinherit IS FALSE
         AND installed.conparentid = 0
         AND installed.contypid = 0
         AND installed.conindid = 0
         AND installed.confrelid = 0
         AND installed.conkey = ARRAY[
               op_type_attribute.attnum,
               user_id_attribute.attnum,
               status_attribute.attnum
             ]::smallint[]
         AND installed.conbin IS NOT NULL
         ${requireValidated ? 'AND installed.convalidated IS TRUE' : ''}
         AND PG_CATALOG.PG_GET_EXPR(
               installed.conbin,
               installed.conrelid,
               FALSE
             ) = $grant_shape_expression$${TRADESEA_GRANT_SHAPE_CANONICAL_EXPRESSION}$grant_shape_expression$
         AND PG_CATALOG.PG_GET_CONSTRAINTDEF(
               installed.oid,
               FALSE
             ) =
             $grant_shape_definition$${TRADESEA_GRANT_SHAPE_CANONICAL_DEFINITION}$grant_shape_definition$
             || CASE
                  WHEN installed.convalidated THEN ''
                  ELSE ' NOT VALID'
                END;

      IF valid_guard_count <> 1 THEN
        RAISE EXCEPTION
          'TradeSea grant-shape guard is missing or non-canonical'
          USING
            ERRCODE = '55000',
            HINT =
              'Restore the exact public grant-only CHECK before admitting grants.';
      END IF;
    END
    $tradesea_grant_shape_catalog$;
  `
}

export const TRADESEA_GRANT_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL =
  getTradeseaGrantShapeCatalogAssertionsSql(false)

export const TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL =
  getTradeseaGrantShapeCatalogAssertionsSql(true)

export const TRADESEA_GRANT_SHAPE_VALIDATE_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;
  ${tradeseaGrantShapePreflightSql}

  ALTER TABLE public.rithmic_batch_queue
    VALIDATE CONSTRAINT ck_rithmic_batch_grant_shape;

  ${TRADESEA_GRANT_SHAPE_CATALOG_ASSERTIONS_SQL}
`

export const TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_MIGRATION_KEY =
  '2026-07-31-tradesea-funded-eval-shape-install-v1'

export const TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_MIGRATION_KEY =
  '2026-07-31-tradesea-funded-eval-shape-validate-v1'

export const TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME =
  'ck_rithmic_batch_funded_eval_shape'

export const TRADESEA_FUNDED_EVAL_SHAPE_CANONICAL_EXPRESSION =
  "(((op_type)::text <> 'grant_account'::text) OR " +
  "(COALESCE((payload_json ->> 'releaseCapability'::text), ''::text) " +
  "<> ALL (ARRAY['activation_purchase'::text, " +
  "'funded_auto_grant'::text])) OR " +
  "((COALESCE((payload_json ->> 'accountType'::text), ''::text) = " +
  "'funded'::text) AND " +
  "(NULLIF(btrim((payload_json ->> 'evalAccountId'::text)), ''::text) " +
  'IS NOT NULL)))'

export const TRADESEA_FUNDED_EVAL_SHAPE_CANONICAL_DEFINITION =
  `CHECK (${TRADESEA_FUNDED_EVAL_SHAPE_CANONICAL_EXPRESSION})`

export const TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;

  DO $tradesea_funded_eval_shape_install$
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM PG_CATALOG.pg_constraint AS installed
       WHERE installed.conrelid =
             PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
         AND installed.conname =
             '${TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME}'
    ) THEN
      ALTER TABLE public.rithmic_batch_queue
        ADD CONSTRAINT ${TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME}
        CHECK (
          op_type::text <> 'grant_account'::text
          OR COALESCE(
            payload_json ->> 'releaseCapability'::text,
            ''::text
          ) NOT IN (
            'activation_purchase'::text,
            'funded_auto_grant'::text
          )
          OR (
            COALESCE(
              payload_json ->> 'accountType'::text,
              ''::text
            ) = 'funded'::text
            AND NULLIF(
              BTRIM(payload_json ->> 'evalAccountId'::text),
              ''::text
            ) IS NOT NULL
          )
        )
        NOT VALID;
    END IF;
  END
  $tradesea_funded_eval_shape_install$;
`

const tradeseaFundedEvalShapePreflightSql = `
  DO $tradesea_funded_eval_shape_preflight$
  DECLARE
    malformed_conversions TEXT;
  BEGIN
    SELECT PG_CATALOG.LEFT(
             PG_CATALOG.STRING_AGG(
               queue.id ||
                 '[capability=' ||
                   COALESCE(
                     queue.payload_json ->> 'releaseCapability',
                     'NULL'
                   ) ||
                 ',accountType=' ||
                   COALESCE(queue.payload_json ->> 'accountType', 'NULL') ||
                 ',evalAccountId=' ||
                   COALESCE(queue.payload_json ->> 'evalAccountId', 'NULL') ||
                 ']',
               '; '
               ORDER BY queue.created_at, queue.id
             ),
             6000
           )
      INTO malformed_conversions
      FROM public.rithmic_batch_queue AS queue
     WHERE queue.op_type::text = 'grant_account'::text
       AND queue.payload_json ->> 'releaseCapability'::text IN (
             'activation_purchase'::text,
             'funded_auto_grant'::text
           )
       AND (
         queue.payload_json ->> 'accountType'::text
           IS DISTINCT FROM 'funded'::text
         OR NULLIF(
              BTRIM(queue.payload_json ->> 'evalAccountId'::text),
              ''::text
            ) IS NULL
       );

    IF malformed_conversions IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea funded-eval shape guard found malformed automatic conversions'
        USING
          ERRCODE = '55000',
          DETAIL = malformed_conversions,
          HINT =
            'Reconcile automatic funded grants and restore their canonical funded account type and eval lineage before validation.';
    END IF;
  END
  $tradesea_funded_eval_shape_preflight$;
`

function getTradeseaFundedEvalShapeCatalogAssertionsSql(
  requireValidated: boolean,
): string {
  return `
    SET LOCAL search_path = pg_catalog, public, pg_temp;

    DO $tradesea_funded_eval_shape_catalog$
    DECLARE
      valid_guard_count INTEGER;
    BEGIN
      SELECT PG_CATALOG.COUNT(*)::integer
        INTO valid_guard_count
        FROM PG_CATALOG.pg_constraint AS installed
        JOIN PG_CATALOG.pg_class AS guarded_relation
          ON guarded_relation.oid = installed.conrelid
        JOIN PG_CATALOG.pg_namespace AS guarded_namespace
          ON guarded_namespace.oid = guarded_relation.relnamespace
        JOIN PG_CATALOG.pg_namespace AS constraint_namespace
          ON constraint_namespace.oid = installed.connamespace
        JOIN PG_CATALOG.pg_attribute AS op_type_attribute
          ON op_type_attribute.attrelid = guarded_relation.oid
         AND op_type_attribute.attname = 'op_type'
         AND op_type_attribute.attnum > 0
         AND op_type_attribute.attisdropped IS FALSE
        JOIN PG_CATALOG.pg_attribute AS payload_attribute
          ON payload_attribute.attrelid = guarded_relation.oid
         AND payload_attribute.attname = 'payload_json'
         AND payload_attribute.attnum > 0
         AND payload_attribute.attisdropped IS FALSE
       WHERE installed.conrelid =
             PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
         AND installed.conname =
             '${TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME}'
         AND installed.contype = 'c'
         AND guarded_namespace.nspname = 'public'
         AND constraint_namespace.nspname = 'public'
         AND guarded_relation.relname = 'rithmic_batch_queue'
         AND guarded_relation.relkind = 'r'
         AND guarded_relation.relpersistence = 'p'
         AND installed.condeferrable IS FALSE
         AND installed.condeferred IS FALSE
         AND installed.conislocal IS TRUE
         AND installed.coninhcount = 0
         AND installed.connoinherit IS FALSE
         AND installed.conparentid = 0
         AND installed.contypid = 0
         AND installed.conindid = 0
         AND installed.confrelid = 0
         AND installed.conkey = ARRAY[
               op_type_attribute.attnum,
               payload_attribute.attnum
             ]::smallint[]
         AND installed.conbin IS NOT NULL
         ${requireValidated ? 'AND installed.convalidated IS TRUE' : ''}
         AND PG_CATALOG.PG_GET_EXPR(
               installed.conbin,
               installed.conrelid,
               FALSE
             ) =
             $funded_eval_shape_expression$${TRADESEA_FUNDED_EVAL_SHAPE_CANONICAL_EXPRESSION}$funded_eval_shape_expression$
         AND PG_CATALOG.PG_GET_CONSTRAINTDEF(
               installed.oid,
               FALSE
             ) =
             $funded_eval_shape_definition$${TRADESEA_FUNDED_EVAL_SHAPE_CANONICAL_DEFINITION}$funded_eval_shape_definition$
             || CASE
                  WHEN installed.convalidated THEN ''
                  ELSE ' NOT VALID'
                END;

      IF valid_guard_count <> 1 THEN
        RAISE EXCEPTION
          'TradeSea funded-eval shape guard is missing or non-canonical'
          USING
            ERRCODE = '55000',
            HINT =
              'Restore the exact public automatic funded-conversion CHECK before admitting grants.';
      END IF;
    END
    $tradesea_funded_eval_shape_catalog$;
  `
}

export const TRADESEA_FUNDED_EVAL_SHAPE_INSTALL_CATALOG_ASSERTIONS_SQL =
  getTradeseaFundedEvalShapeCatalogAssertionsSql(false)

export const TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL =
  getTradeseaFundedEvalShapeCatalogAssertionsSql(true)

export const TRADESEA_FUNDED_EVAL_SHAPE_VALIDATE_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;
  ${tradeseaFundedEvalShapePreflightSql}

  ALTER TABLE public.rithmic_batch_queue
    VALIDATE CONSTRAINT ${TRADESEA_FUNDED_EVAL_SHAPE_CONSTRAINT_NAME};

  ${TRADESEA_FUNDED_EVAL_SHAPE_CATALOG_ASSERTIONS_SQL}
`

export const TRADESEA_ACTIVE_GRANT_PREDICATE_SQL = [
  'user_id IS NOT NULL',
  "op_type::text = 'grant_account'::text",
  `status::text = ANY (ARRAY[${unresolvedGrantStatusSql}])`,
].join('\n         AND ')

export const TRADESEA_ACTIVE_GRANT_MIGRATION_KEY =
  '2026-07-31-tradesea-active-grant-owner-v1'

export const TRADESEA_ACTIVE_GRANT_ARBITER_SQL =
  `ON CONFLICT (user_id)
       WHERE ${TRADESEA_ACTIVE_GRANT_PREDICATE_SQL}
       DO NOTHING`

export const TRADESEA_ACTIVE_GRANT_INDEX_SQL = `
  DO $tradesea_active_grant_preflight$
  DECLARE
    duplicate_owners TEXT;
    malformed_grants TEXT;
  BEGIN
    SELECT PG_CATALOG.LEFT(
             PG_CATALOG.STRING_AGG(
               queue.id ||
                 '[owner=' || COALESCE(queue.user_id, 'NULL') ||
                 ',status=' || COALESCE(queue.status, 'NULL') ||
                 ']',
               '; '
               ORDER BY queue.created_at, queue.id
             ),
             6000
           )
      INTO malformed_grants
      FROM public.rithmic_batch_queue AS queue
     WHERE queue.op_type::text = 'grant_account'::text
       AND (
         queue.user_id IS NULL
         OR queue.status IS NULL
         OR NOT (
           queue.status::text = ANY (ARRAY[${allGrantStatusSql}])
         )
       );

    IF malformed_grants IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea active-grant arbiter found unattributed or malformed grant rows'
        USING
          ERRCODE = '55000',
          DETAIL = malformed_grants,
          HINT =
            'Attribute unresolved rows and reconcile unknown statuses from vendor evidence before retrying.';
    END IF;

    SELECT PG_CATALOG.LEFT(
             PG_CATALOG.STRING_AGG(
               duplicate.user_id || ': ' || duplicate.batches,
               '; '
               ORDER BY duplicate.user_id
             ),
             6000
           )
      INTO duplicate_owners
      FROM (
        SELECT queue.user_id,
               PG_CATALOG.STRING_AGG(
                 queue.id || '[' || queue.status || ']',
                 ', '
                 ORDER BY queue.created_at, queue.id
               ) AS batches
          FROM public.rithmic_batch_queue AS queue
         WHERE ${TRADESEA_ACTIVE_GRANT_PREDICATE_SQL}
         GROUP BY queue.user_id
        HAVING PG_CATALOG.COUNT(*) > 1
      ) AS duplicate;

    IF duplicate_owners IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea active-grant arbiter cannot be installed over duplicate unresolved grants'
        USING
          ERRCODE = '55000',
          DETAIL = duplicate_owners,
          HINT =
            'Reconcile each vendor outcome; do not delete or terminalize a batch without evidence.';
    END IF;
  END
  $tradesea_active_grant_preflight$;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_rithmic_batch_active_grant_user
    ON public.rithmic_batch_queue USING btree (user_id)
    WHERE ${TRADESEA_ACTIVE_GRANT_PREDICATE_SQL};
`

export const TRADESEA_ACTIVE_GRANT_CANONICAL_PREDICATE =
  "((user_id IS NOT NULL) AND ((op_type)::text = 'grant_account'::text) " +
  "AND ((status)::text = ANY (ARRAY['pending'::text, " +
  "'submitted'::text, 'completing'::text, " +
  "'unknown_outcome'::text, 'needs_review'::text])))"

export const TRADESEA_ACTIVE_GRANT_CANONICAL_INDEX_DEFINITION =
  'CREATE UNIQUE INDEX uq_rithmic_batch_active_grant_user ON ' +
  'public.rithmic_batch_queue USING btree (user_id) WHERE ' +
  TRADESEA_ACTIVE_GRANT_CANONICAL_PREDICATE

export const TRADESEA_ACTIVE_GRANT_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;

  DO $tradesea_active_grant_catalog$
  DECLARE
    valid_guard_count INTEGER;
  BEGIN
    SELECT PG_CATALOG.COUNT(*)::integer
      INTO valid_guard_count
      FROM PG_CATALOG.pg_index AS installed
      JOIN PG_CATALOG.pg_class AS index_relation
        ON index_relation.oid = installed.indexrelid
      JOIN PG_CATALOG.pg_namespace AS index_namespace
        ON index_namespace.oid = index_relation.relnamespace
      JOIN PG_CATALOG.pg_class AS guarded_relation
        ON guarded_relation.oid = installed.indrelid
      JOIN PG_CATALOG.pg_namespace AS guarded_namespace
        ON guarded_namespace.oid = guarded_relation.relnamespace
      JOIN PG_CATALOG.pg_am AS access_method
        ON access_method.oid = index_relation.relam
      JOIN PG_CATALOG.pg_attribute AS key_attribute
        ON key_attribute.attrelid = guarded_relation.oid
       AND key_attribute.attname = 'user_id'
       AND key_attribute.attnum > 0
       AND key_attribute.attisdropped IS FALSE
      JOIN PG_CATALOG.pg_opclass AS key_opclass
        ON key_opclass.oid = installed.indclass[0]
     WHERE installed.indexrelid =
           PG_CATALOG.TO_REGCLASS(
             'public.uq_rithmic_batch_active_grant_user'
           )
       AND installed.indrelid =
           PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
       AND index_namespace.nspname = 'public'
       AND index_relation.relname =
             'uq_rithmic_batch_active_grant_user'
       AND index_relation.relkind = 'i'
       AND index_relation.relpersistence = 'p'
       AND guarded_namespace.nspname = 'public'
       AND guarded_relation.relname = 'rithmic_batch_queue'
       AND guarded_relation.relkind IN ('r', 'p')
       AND access_method.amname = 'btree'
       AND installed.indisunique IS TRUE
       AND installed.indnullsnotdistinct IS FALSE
       AND installed.indisprimary IS FALSE
       AND installed.indisexclusion IS FALSE
       AND installed.indimmediate IS TRUE
       AND installed.indisclustered IS FALSE
       AND installed.indisvalid IS TRUE
       AND installed.indcheckxmin IS FALSE
       AND installed.indisready IS TRUE
       AND installed.indislive IS TRUE
       AND installed.indnkeyatts = 1
       AND installed.indnatts = 1
       AND installed.indkey::text = key_attribute.attnum::text
       AND installed.indexprs IS NULL
       AND installed.indpred IS NOT NULL
       AND key_opclass.opcname = 'text_ops'
       AND PG_CATALOG.PG_GET_INDEXDEF(
             installed.indexrelid,
             1,
             TRUE
           ) = 'user_id'
       AND PG_CATALOG.PG_GET_EXPR(
             installed.indpred,
             installed.indrelid,
             FALSE
           ) = $active_grant_predicate$${TRADESEA_ACTIVE_GRANT_CANONICAL_PREDICATE}$active_grant_predicate$
       AND PG_CATALOG.PG_GET_INDEXDEF(installed.indexrelid) =
           $active_grant_index$${TRADESEA_ACTIVE_GRANT_CANONICAL_INDEX_DEFINITION}$active_grant_index$;

    IF valid_guard_count <> 1 THEN
      RAISE EXCEPTION
        'TradeSea active-grant arbiter is missing or non-canonical'
        USING
          ERRCODE = '55000',
          HINT =
            'Restore the exact public partial UNIQUE(user_id) guard before admitting grants.';
    END IF;
  END
  $tradesea_active_grant_catalog$;
`

export const TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL = [
  "op_type::text = 'grant_account'::text",
  "status::text <> 'failed'::text",
  "NULLIF(BTRIM(payload_json ->> 'evalAccountId'::text), ''::text) IS NOT NULL",
].join('\n         AND ')

export const TRADESEA_FUNDED_EVAL_GRANT_MIGRATION_KEY =
  '2026-07-31-tradesea-funded-eval-grant-lineage-v1'

export const TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME =
  'uq_rithmic_batch_funded_eval_lineage'

export const TRADESEA_FUNDED_EVAL_GRANT_INDEX_SQL = `
  DO $tradesea_funded_eval_grant_preflight$
  DECLARE
    duplicate_evals TEXT;
  BEGIN
    SELECT PG_CATALOG.LEFT(
             PG_CATALOG.STRING_AGG(
               duplicate.eval_account_id || ': ' || duplicate.batches,
               '; '
               ORDER BY duplicate.eval_account_id
             ),
             6000
           )
      INTO duplicate_evals
      FROM (
        SELECT BTRIM(
                 queue.payload_json ->> 'evalAccountId'::text
               ) AS eval_account_id,
               PG_CATALOG.STRING_AGG(
                 queue.id || '[' || queue.status || ']',
                 ', '
                 ORDER BY queue.created_at, queue.id
               ) AS batches
          FROM public.rithmic_batch_queue AS queue
         WHERE ${TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL}
         GROUP BY BTRIM(
                    queue.payload_json ->> 'evalAccountId'::text
                  )
        HAVING PG_CATALOG.COUNT(*) > 1
      ) AS duplicate;

    IF duplicate_evals IS NOT NULL THEN
      RAISE EXCEPTION
        'TradeSea funded-eval grant arbiter cannot be installed over duplicate conversion lineages'
        USING
          ERRCODE = '55000',
          DETAIL = duplicate_evals,
          HINT =
            'Reconcile each funded conversion from vendor evidence; only a definitive failed batch may release a lineage.';
    END IF;
  END
  $tradesea_funded_eval_grant_preflight$;

  CREATE UNIQUE INDEX IF NOT EXISTS
    ${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}
    ON public.rithmic_batch_queue USING btree (
      BTRIM(payload_json ->> 'evalAccountId'::text)
    )
    WHERE ${TRADESEA_FUNDED_EVAL_GRANT_PREDICATE_SQL};
`

export const TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_KEY =
  "btrim(payload_json ->> 'evalAccountId'::text)"

const TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_DEFINITION_KEY =
  "btrim((payload_json ->> 'evalAccountId'::text))"

export const TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE =
  "(((op_type)::text = 'grant_account'::text) AND " +
  "((status)::text <> 'failed'::text) AND " +
  "(NULLIF(btrim((payload_json ->> 'evalAccountId'::text)), ''::text) " +
  'IS NOT NULL))'

export const TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_INDEX_DEFINITION =
  `CREATE UNIQUE INDEX ${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME} ON ` +
  'public.rithmic_batch_queue USING btree ' +
  `(${TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_DEFINITION_KEY}) WHERE ` +
  TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE

export const TRADESEA_FUNDED_EVAL_GRANT_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, public, pg_temp;

  DO $tradesea_funded_eval_grant_catalog$
  DECLARE
    valid_guard_count INTEGER;
  BEGIN
    SELECT PG_CATALOG.COUNT(*)::integer
      INTO valid_guard_count
      FROM PG_CATALOG.pg_index AS installed
      JOIN PG_CATALOG.pg_class AS index_relation
        ON index_relation.oid = installed.indexrelid
      JOIN PG_CATALOG.pg_namespace AS index_namespace
        ON index_namespace.oid = index_relation.relnamespace
      JOIN PG_CATALOG.pg_class AS guarded_relation
        ON guarded_relation.oid = installed.indrelid
      JOIN PG_CATALOG.pg_namespace AS guarded_namespace
        ON guarded_namespace.oid = guarded_relation.relnamespace
      JOIN PG_CATALOG.pg_am AS access_method
        ON access_method.oid = index_relation.relam
      JOIN PG_CATALOG.pg_opclass AS key_opclass
        ON key_opclass.oid = installed.indclass[0]
     WHERE installed.indexrelid =
           PG_CATALOG.TO_REGCLASS(
             'public.${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}'
           )
       AND installed.indrelid =
           PG_CATALOG.TO_REGCLASS('public.rithmic_batch_queue')
       AND index_namespace.nspname = 'public'
       AND index_relation.relname =
             '${TRADESEA_FUNDED_EVAL_GRANT_INDEX_NAME}'
       AND index_relation.relkind = 'i'
       AND index_relation.relpersistence = 'p'
       AND guarded_namespace.nspname = 'public'
       AND guarded_relation.relname = 'rithmic_batch_queue'
       AND guarded_relation.relkind IN ('r', 'p')
       AND access_method.amname = 'btree'
       AND installed.indisunique IS TRUE
       AND installed.indnullsnotdistinct IS FALSE
       AND installed.indisprimary IS FALSE
       AND installed.indisexclusion IS FALSE
       AND installed.indimmediate IS TRUE
       AND installed.indisclustered IS FALSE
       AND installed.indisvalid IS TRUE
       AND installed.indcheckxmin IS FALSE
       AND installed.indisready IS TRUE
       AND installed.indislive IS TRUE
       AND installed.indnkeyatts = 1
       AND installed.indnatts = 1
       AND installed.indkey::text = '0'
       AND installed.indexprs IS NOT NULL
       AND installed.indpred IS NOT NULL
       AND key_opclass.opcname = 'text_ops'
       AND PG_CATALOG.PG_GET_INDEXDEF(
             installed.indexrelid,
             1,
             TRUE
           ) =
           $funded_eval_key$${TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_KEY}$funded_eval_key$
       AND PG_CATALOG.PG_GET_EXPR(
             installed.indpred,
             installed.indrelid,
             FALSE
           ) =
           $funded_eval_predicate$${TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_PREDICATE}$funded_eval_predicate$
       AND PG_CATALOG.PG_GET_INDEXDEF(installed.indexrelid) =
           $funded_eval_index$${TRADESEA_FUNDED_EVAL_GRANT_CANONICAL_INDEX_DEFINITION}$funded_eval_index$;

    IF valid_guard_count <> 1 THEN
      RAISE EXCEPTION
        'TradeSea funded-eval grant arbiter is missing or non-canonical'
        USING
          ERRCODE = '55000',
          HINT =
            'Restore the exact public funded-eval lineage UNIQUE index before admitting grants.';
    END IF;
  END
  $tradesea_funded_eval_grant_catalog$;
`
