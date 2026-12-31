export const ACCOUNT_LINK_IDENTITY_MIGRATION_KEY =
  '2026-08-01-account-link-identity-generation-foundation-v1'

export const ACCOUNT_IDENTITY_INCARNATION_SEQUENCE =
  'account_identity_incarnation_seq'
export const VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE =
  'volumetrica_identity_incarnation_seq'
export const IDENTITY_INCARNATION_ALLOCATION_TABLE =
  'provider_identity_incarnation_allocations'

export const KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY = `
  DECLARE
    target_user_id TEXT;
    identity_approved BOOLEAN;
  BEGIN
    IF TG_TABLE_NAME = 'users' THEN
      IF TG_OP <> 'UPDATE'
         OR (
           NEW.kyc_status IS NOT DISTINCT FROM OLD.kyc_status
           AND NEW.kyc_provider IS NOT DISTINCT FROM OLD.kyc_provider
           AND NEW.kyc_provider_id IS NOT DISTINCT FROM OLD.kyc_provider_id
         ) THEN
        RETURN NEW;
      END IF;
      target_user_id := NEW.id;
    ELSE
      IF LOWER(COALESCE(NEW.status, '')) NOT IN ('approved', 'processing') THEN
        RETURN NEW;
      END IF;
      IF TG_OP = 'UPDATE' THEN
        IF LOWER(COALESCE(OLD.status, '')) IN ('approved', 'processing')
           AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
          RETURN NEW;
        END IF;
      END IF;
      target_user_id := NEW.user_id;
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'kyc-payout-rail:' || target_user_id,
        0
      )
    );

    IF TG_TABLE_NAME = 'users' THEN
      IF EXISTS (
        SELECT 1
          FROM public.payout_requests AS rail
         WHERE rail.user_id = target_user_id
           AND LOWER(COALESCE(rail.status, '')) IN ('approved', 'processing')
      ) THEN
        RAISE EXCEPTION
          'KYC verdict cannot change while a payout is approved or processing'
          USING ERRCODE = '23514',
                CONSTRAINT = 'ck_kyc_reset_payout_rail_guard';
      END IF;
    ELSE
      SELECT (
        LOWER(COALESCE(identity.kyc_status, '')) = 'approved'
        AND LOWER(COALESCE(identity.kyc_provider, '')) = 'idenfy'
        AND NULLIF(BTRIM(COALESCE(identity.kyc_provider_id, '')), '') IS NOT NULL
      )
        INTO identity_approved
        FROM public.users AS identity
       WHERE identity.id = target_user_id
       LIMIT 1;

      IF identity_approved IS NOT TRUE THEN
        RAISE EXCEPTION
          'Payout cannot enter the approved rail without current iDenfy approval'
          USING ERRCODE = '23514',
                CONSTRAINT = 'ck_kyc_reset_payout_rail_guard';
      END IF;
    END IF;
    RETURN NEW;
  END
  `

export const ACCOUNT_LINK_IDENTITY_OBJECT_NAMES = {
  allocationTable: IDENTITY_INCARNATION_ALLOCATION_TABLE,
  sequences: [
    ACCOUNT_IDENTITY_INCARNATION_SEQUENCE,
    VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE,
  ],
  functions: [
    'allocate_account_identity_incarnation',
    'reject_account_identity_authority_update',
    'advance_account_link_generation',
    'allocate_user_volumetrica_identity_incarnation',
    'reject_user_volumetrica_identity_authority_update',
    'advance_user_volumetrica_identity_generation',
    'reject_provider_identity_allocation_mutation',
  ],
  triggers: [
    'trg_accounts_00_allocate_identity',
    'trg_accounts_00_reject_identity_authority_update',
    'trg_accounts_10_advance_link_generation',
    'trg_users_00_allocate_volumetrica_identity',
    'trg_users_00_reject_volumetrica_identity_authority_update',
    'trg_users_10_advance_volumetrica_identity_generation',
    'trg_provider_identity_allocations_00_append_only',
    'trg_provider_identity_allocations_00_reject_truncate',
  ],
  indexes: [
    'uq_accounts_account_identity_incarnation',
    'uq_users_volumetrica_identity_incarnation',
    'idx_accounts_normalized_volumetrica_account_id',
    'idx_users_normalized_volumetrica_user_id',
  ],
} as const

const ALLOCATE_ACCOUNT_IDENTITY_BODY = `
DECLARE
  allocated_incarnation pg_catalog.int8;
BEGIN
  allocated_incarnation :=
    pg_catalog.nextval(
      'public.account_identity_incarnation_seq'::pg_catalog.regclass
    );

  INSERT INTO public.provider_identity_incarnation_allocations (
    identity_kind,
    logical_id,
    incarnation
  )
  VALUES (
    'account',
    NEW.id::pg_catalog.text,
    allocated_incarnation
  );

  NEW.account_identity_incarnation := allocated_incarnation;
  NEW.account_link_generation := 0::pg_catalog.int8;
  RETURN NEW;
END
`.trim()

const REJECT_ACCOUNT_IDENTITY_AUTHORITY_UPDATE_BODY = `
BEGIN
  RAISE EXCEPTION
    'account identity incarnation and generation are database-owned'
    USING ERRCODE = '55000';
END
`.trim()

const ADVANCE_ACCOUNT_LINK_GENERATION_BODY = `
BEGIN
  IF NEW.account_identity_incarnation IS DISTINCT FROM
       OLD.account_identity_incarnation
     OR NEW.account_link_generation IS DISTINCT FROM
       OLD.account_link_generation
  THEN
    RAISE EXCEPTION
      'account identity authority was changed outside its database trigger'
      USING ERRCODE = '55000';
  END IF;

  IF ROW(
       pg_catalog.convert_to(NEW.user_id::pg_catalog.text, 'UTF8'),
       pg_catalog.convert_to(NEW.provider::pg_catalog.text, 'UTF8'),
       pg_catalog.convert_to(
         NEW.volumetrica_account_id::pg_catalog.text,
         'UTF8'
       ),
       pg_catalog.convert_to(
         NEW.external_account_id::pg_catalog.text,
         'UTF8'
       ),
       pg_catalog.convert_to(NEW.external_user_id::pg_catalog.text, 'UTF8')
     )
     IS DISTINCT FROM
     ROW(
       pg_catalog.convert_to(OLD.user_id::pg_catalog.text, 'UTF8'),
       pg_catalog.convert_to(OLD.provider::pg_catalog.text, 'UTF8'),
       pg_catalog.convert_to(
         OLD.volumetrica_account_id::pg_catalog.text,
         'UTF8'
       ),
       pg_catalog.convert_to(
         OLD.external_account_id::pg_catalog.text,
         'UTF8'
       ),
       pg_catalog.convert_to(OLD.external_user_id::pg_catalog.text, 'UTF8')
     )
  THEN
    IF OLD.account_link_generation =
         9223372036854775807::pg_catalog.int8
    THEN
      RAISE EXCEPTION
        'account link generation exhausted'
        USING ERRCODE = '22003';
    END IF;
    NEW.account_link_generation :=
      OLD.account_link_generation + 1::pg_catalog.int8;
  END IF;

  RETURN NEW;
END
`.trim()

const ALLOCATE_USER_VOLUMETRICA_IDENTITY_BODY = `
DECLARE
  allocated_incarnation pg_catalog.int8;
BEGIN
  allocated_incarnation :=
    pg_catalog.nextval(
      'public.volumetrica_identity_incarnation_seq'::pg_catalog.regclass
    );

  INSERT INTO public.provider_identity_incarnation_allocations (
    identity_kind,
    logical_id,
    incarnation
  )
  VALUES (
    'volumetrica_owner',
    NEW.id::pg_catalog.text,
    allocated_incarnation
  );

  NEW.volumetrica_identity_incarnation := allocated_incarnation;
  NEW.volumetrica_identity_generation := 0::pg_catalog.int8;
  RETURN NEW;
END
`.trim()

const REJECT_USER_VOLUMETRICA_IDENTITY_AUTHORITY_UPDATE_BODY = `
BEGIN
  RAISE EXCEPTION
    'Volumetrica owner incarnation and generation are database-owned'
    USING ERRCODE = '55000';
END
`.trim()

const ADVANCE_USER_VOLUMETRICA_IDENTITY_GENERATION_BODY = `
BEGIN
  IF NEW.volumetrica_identity_incarnation IS DISTINCT FROM
       OLD.volumetrica_identity_incarnation
     OR NEW.volumetrica_identity_generation IS DISTINCT FROM
       OLD.volumetrica_identity_generation
  THEN
    RAISE EXCEPTION
      'Volumetrica owner identity authority was changed outside its database trigger'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.convert_to(
       NEW.volumetrica_user_id::pg_catalog.text,
       'UTF8'
     )
     IS DISTINCT FROM
     pg_catalog.convert_to(
       OLD.volumetrica_user_id::pg_catalog.text,
       'UTF8'
     )
  THEN
    IF OLD.volumetrica_identity_generation =
         9223372036854775807::pg_catalog.int8
    THEN
      RAISE EXCEPTION
        'Volumetrica owner identity generation exhausted'
        USING ERRCODE = '22003';
    END IF;
    NEW.volumetrica_identity_generation :=
      OLD.volumetrica_identity_generation + 1::pg_catalog.int8;
  END IF;

  RETURN NEW;
END
`.trim()

const REJECT_IDENTITY_ALLOCATION_MUTATION_BODY = `
BEGIN
  RAISE EXCEPTION
    'provider identity incarnation allocations are append-only'
    USING ERRCODE = '55000';
END
`.trim()

export const APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, pg_temp;

  DO $app_schema_migrations_catalog$
  DECLARE
    invalid_columns pg_catalog.text;
    valid_primary_key pg_catalog.int4;
  BEGIN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = relation.relnamespace
       WHERE relation.oid =
             pg_catalog.to_regclass('public.app_schema_migrations')
         AND namespace.nspname = 'public'
         AND relation.relname = 'app_schema_migrations'
         AND relation.relkind = 'r'
         AND relation.relpersistence = 'p'
         AND relation.relrowsecurity IS FALSE
         AND relation.relforcerowsecurity IS FALSE
         AND relation.relhasrules IS FALSE
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations relation catalog is invalid'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_inherits AS inheritance
       WHERE inheritance.inhrelid =
               pg_catalog.to_regclass('public.app_schema_migrations')
          OR inheritance.inhparent =
               pg_catalog.to_regclass('public.app_schema_migrations')
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.pg_rewrite AS rewrite_rule
       WHERE rewrite_rule.ev_class =
             pg_catalog.to_regclass('public.app_schema_migrations')
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations inheritance or rewrite rules are invalid'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_class AS installed
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(
            installed.relacl,
            pg_catalog.acldefault('r', installed.relowner)
          )
        ) AS privilege
       WHERE installed.oid =
             pg_catalog.to_regclass('public.app_schema_migrations')
         AND privilege.grantee <> installed.relowner
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.pg_attribute AS installed_column
        JOIN pg_catalog.pg_class AS installed
          ON installed.oid = installed_column.attrelid
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          installed_column.attacl
        ) AS privilege
       WHERE installed.oid =
             pg_catalog.to_regclass('public.app_schema_migrations')
         AND installed_column.attnum > 0
         AND installed_column.attisdropped IS FALSE
         AND installed_column.attacl IS NOT NULL
         AND privilege.grantee <> installed.relowner
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations privileges are invalid'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      column_name,
      type_oid,
      type_modifier,
      default_expression,
      collation_oid
    ) AS (
      VALUES
        (
          'migration_key'::pg_catalog.text,
          pg_catalog.to_regtype(
            'pg_catalog.varchar'
          )::pg_catalog.oid,
          164::pg_catalog.int4,
          NULL::pg_catalog.text,
          pg_catalog.to_regcollation(
            'pg_catalog."default"'
          )::pg_catalog.oid
        ),
        (
          'applied_at'::pg_catalog.text,
          pg_catalog.to_regtype(
            'pg_catalog.timestamptz'
          )::pg_catalog.oid,
          (-1)::pg_catalog.int4,
          'now()'::pg_catalog.text,
          0::pg_catalog.oid
        )
    )
    SELECT pg_catalog.string_agg(expected.column_name, ', ')
      INTO invalid_columns
      FROM expected
      LEFT JOIN pg_catalog.pg_attribute AS installed
        ON installed.attrelid =
             pg_catalog.to_regclass('public.app_schema_migrations')
       AND installed.attname = expected.column_name
       AND installed.attnum > 0
       AND installed.attisdropped IS FALSE
      LEFT JOIN pg_catalog.pg_attrdef AS installed_default
        ON installed_default.adrelid = installed.attrelid
       AND installed_default.adnum = installed.attnum
     WHERE installed.attnum IS NULL
        OR installed.atttypid IS DISTINCT FROM expected.type_oid
        OR installed.atttypmod IS DISTINCT FROM expected.type_modifier
        OR installed.attcollation IS DISTINCT FROM
             expected.collation_oid
        OR installed.attnotnull IS FALSE
        OR installed.attidentity <> ''
        OR installed.attgenerated <> ''
        OR (
          expected.default_expression IS NULL
          AND (
            installed.atthasdef IS TRUE
            OR installed_default.oid IS NOT NULL
          )
        )
        OR (
          expected.default_expression IS NOT NULL
          AND (
            installed.atthasdef IS FALSE
            OR installed_default.oid IS NULL
            OR pg_catalog.pg_get_expr(
                 installed_default.adbin,
                 installed_default.adrelid
               ) IS DISTINCT FROM expected.default_expression
          )
        );

    IF invalid_columns IS NOT NULL THEN
      RAISE EXCEPTION
        'app_schema_migrations columns are invalid: %',
        invalid_columns
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 2
        FROM pg_catalog.pg_attribute AS installed
       WHERE installed.attrelid =
             pg_catalog.to_regclass('public.app_schema_migrations')
         AND installed.attnum > 0
         AND installed.attisdropped IS FALSE
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations has unexpected columns'
        USING ERRCODE = '55000';
    END IF;

    SELECT pg_catalog.count(*)::pg_catalog.int4
      INTO valid_primary_key
      FROM pg_catalog.pg_constraint AS installed
      JOIN pg_catalog.pg_class AS marker_relation
        ON marker_relation.oid = installed.conrelid
      JOIN pg_catalog.pg_attribute AS migration_key
        ON migration_key.attrelid = installed.conrelid
       AND migration_key.attname = 'migration_key'
       AND migration_key.attnum > 0
       AND migration_key.attisdropped IS FALSE
      JOIN pg_catalog.pg_class AS primary_index
        ON primary_index.oid = installed.conindid
      JOIN pg_catalog.pg_namespace AS index_namespace
        ON index_namespace.oid = primary_index.relnamespace
      JOIN pg_catalog.pg_index AS primary_index_shape
        ON primary_index_shape.indexrelid = primary_index.oid
       AND primary_index_shape.indrelid = installed.conrelid
      JOIN pg_catalog.pg_am AS access_method
        ON access_method.oid = primary_index.relam
      JOIN pg_catalog.pg_opclass AS operator_class
        ON operator_class.oid = primary_index_shape.indclass[0]
      JOIN pg_catalog.pg_namespace AS operator_namespace
        ON operator_namespace.oid = operator_class.opcnamespace
      JOIN pg_catalog.pg_collation AS key_collation
        ON key_collation.oid = primary_index_shape.indcollation[0]
      JOIN pg_catalog.pg_namespace AS collation_namespace
        ON collation_namespace.oid = key_collation.collnamespace
     WHERE installed.conrelid =
           pg_catalog.to_regclass('public.app_schema_migrations')
       AND installed.conname = 'app_schema_migrations_pkey'
       AND installed.contype = 'p'
       AND installed.conkey =
           ARRAY[migration_key.attnum]::pg_catalog.int2[]
       AND installed.condeferrable IS FALSE
       AND installed.condeferred IS FALSE
       AND installed.convalidated IS TRUE
       AND index_namespace.nspname = 'public'
       AND primary_index.relname = 'app_schema_migrations_pkey'
       AND primary_index.relkind = 'i'
       AND primary_index.relpersistence = 'p'
       AND primary_index.relowner = marker_relation.relowner
       AND access_method.amname = 'btree'
       AND primary_index_shape.indisunique IS TRUE
       AND primary_index_shape.indisprimary IS TRUE
       AND primary_index_shape.indnullsnotdistinct IS FALSE
       AND primary_index_shape.indisexclusion IS FALSE
       AND primary_index_shape.indimmediate IS TRUE
       AND primary_index_shape.indisvalid IS TRUE
       AND primary_index_shape.indisready IS TRUE
       AND primary_index_shape.indislive IS TRUE
       AND primary_index_shape.indnkeyatts = 1
       AND primary_index_shape.indnatts = 1
       AND primary_index_shape.indkey::pg_catalog.text =
             migration_key.attnum::pg_catalog.text
       AND primary_index_shape.indexprs IS NULL
       AND primary_index_shape.indpred IS NULL
       AND operator_namespace.nspname = 'pg_catalog'
       AND operator_class.opcname = 'text_ops'
       AND collation_namespace.nspname = 'pg_catalog'
       AND key_collation.collname = 'default'
       AND primary_index_shape.indoption::pg_catalog.text = '0';

    IF valid_primary_key <> 1 THEN
      RAISE EXCEPTION
        'app_schema_migrations primary key is invalid'
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 1
        FROM pg_catalog.pg_constraint AS installed
       WHERE installed.conrelid =
             pg_catalog.to_regclass('public.app_schema_migrations')
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations has unexpected constraints'
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 1
        FROM pg_catalog.pg_index AS installed
       WHERE installed.indrelid =
             pg_catalog.to_regclass('public.app_schema_migrations')
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations has unexpected indexes'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_trigger AS installed
       WHERE installed.tgrelid =
             pg_catalog.to_regclass('public.app_schema_migrations')
         AND installed.tgisinternal IS FALSE
    ) THEN
      RAISE EXCEPTION
        'app_schema_migrations has an unexpected user trigger'
        USING ERRCODE = '55000';
    END IF;
  END
  $app_schema_migrations_catalog$;
`

export const ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL = `
  SET LOCAL search_path = pg_catalog, pg_temp;

  DO $account_link_identity_catalog$
  DECLARE
    invalid_relations pg_catalog.text;
    invalid_columns pg_catalog.text;
    invalid_constraints pg_catalog.text;
    invalid_sequences pg_catalog.text;
    invalid_functions pg_catalog.text;
    invalid_triggers pg_catalog.text;
    invalid_indexes pg_catalog.text;
    account_high_water pg_catalog.int8;
    account_sequence_last pg_catalog.int8;
    account_sequence_called pg_catalog.bool;
    owner_high_water pg_catalog.int8;
    owner_sequence_last pg_catalog.int8;
    owner_sequence_called pg_catalog.bool;
  BEGIN
    WITH expected(relation_name) AS (
      VALUES
        ('accounts'::pg_catalog.text),
        ('users'::pg_catalog.text),
        ('provider_identity_incarnation_allocations'::pg_catalog.text)
    )
    SELECT pg_catalog.string_agg(expected.relation_name, ', ')
      INTO invalid_relations
      FROM expected
      LEFT JOIN pg_catalog.pg_class AS installed
        ON installed.oid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
      LEFT JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = installed.relnamespace
     WHERE installed.oid IS NULL
        OR namespace.nspname IS DISTINCT FROM 'public'
        OR installed.relname IS DISTINCT FROM expected.relation_name
        OR installed.relkind IS DISTINCT FROM 'r'
        OR installed.relpersistence IS DISTINCT FROM 'p'
        OR installed.relrowsecurity IS TRUE
        OR installed.relforcerowsecurity IS TRUE
        OR installed.relhasrules IS TRUE;

    IF invalid_relations IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity relations are invalid: %',
        invalid_relations
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_inherits AS inheritance
       WHERE inheritance.inhrelid = ANY (
               ARRAY[
                 pg_catalog.to_regclass('public.accounts'),
                 pg_catalog.to_regclass('public.users'),
                 pg_catalog.to_regclass(
                   'public.provider_identity_incarnation_allocations'
                 )
               ]::pg_catalog.oid[]
             )
          OR inheritance.inhparent = ANY (
               ARRAY[
                 pg_catalog.to_regclass('public.accounts'),
                 pg_catalog.to_regclass('public.users'),
                 pg_catalog.to_regclass(
                   'public.provider_identity_incarnation_allocations'
                 )
               ]::pg_catalog.oid[]
             )
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.pg_rewrite AS rewrite_rule
       WHERE rewrite_rule.ev_class = ANY (
               ARRAY[
                 pg_catalog.to_regclass('public.accounts'),
                 pg_catalog.to_regclass('public.users'),
                 pg_catalog.to_regclass(
                   'public.provider_identity_incarnation_allocations'
                 )
               ]::pg_catalog.oid[]
             )
    ) THEN
      RAISE EXCEPTION
        'account-link identity inheritance or rewrite rules are invalid'
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT allocation.relowner IS DISTINCT FROM accounts.relowner
             OR allocation.relowner IS DISTINCT FROM users.relowner
        FROM pg_catalog.pg_class AS allocation
        CROSS JOIN pg_catalog.pg_class AS accounts
        CROSS JOIN pg_catalog.pg_class AS users
       WHERE allocation.oid =
               pg_catalog.to_regclass(
                 'public.provider_identity_incarnation_allocations'
               )
         AND accounts.oid =
               pg_catalog.to_regclass('public.accounts')
         AND users.oid =
               pg_catalog.to_regclass('public.users')
    ) THEN
      RAISE EXCEPTION
        'account-link identity relations have different owners'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_class AS installed
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(
            installed.relacl,
            pg_catalog.acldefault('r', installed.relowner)
          )
        ) AS privilege
       WHERE installed.oid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND privilege.grantee <> installed.relowner
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.pg_attribute AS installed_column
        JOIN pg_catalog.pg_class AS installed
          ON installed.oid = installed_column.attrelid
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          installed_column.attacl
        ) AS privilege
       WHERE installed.oid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND installed_column.attnum > 0
         AND installed_column.attisdropped IS FALSE
         AND installed_column.attacl IS NOT NULL
         AND privilege.grantee <> installed.relowner
    ) THEN
      RAISE EXCEPTION
        'identity-allocation ledger privileges are invalid'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      column_name,
      has_default,
      default_expression
    ) AS (
      VALUES
        (
          'accounts'::pg_catalog.text,
          'account_identity_incarnation'::pg_catalog.text,
          FALSE,
          NULL::pg_catalog.text
        ),
        (
          'accounts',
          'account_link_generation',
          TRUE,
          '0'
        ),
        (
          'users',
          'volumetrica_identity_incarnation',
          FALSE,
          NULL
        ),
        (
          'users',
          'volumetrica_identity_generation',
          TRUE,
          '0'
        )
    )
    SELECT pg_catalog.string_agg(
             expected.relation_name || '.' || expected.column_name,
             ', '
           )
      INTO invalid_columns
      FROM expected
      LEFT JOIN pg_catalog.pg_attribute AS installed
        ON installed.attrelid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
       AND installed.attname = expected.column_name
       AND installed.attnum > 0
       AND installed.attisdropped IS FALSE
      LEFT JOIN pg_catalog.pg_attrdef AS installed_default
        ON installed_default.adrelid = installed.attrelid
       AND installed_default.adnum = installed.attnum
     WHERE installed.attnum IS NULL
        OR installed.atttypid IS DISTINCT FROM
             'pg_catalog.int8'::pg_catalog.regtype
        OR installed.atttypmod IS DISTINCT FROM (-1)
        OR installed.attnotnull IS FALSE
        OR installed.attidentity <> ''
        OR installed.attgenerated <> ''
        OR installed.attndims <> 0
        OR installed.attinhcount <> 0
        OR installed.attislocal IS FALSE
        OR installed.atthasmissing IS TRUE
        OR (
          expected.has_default IS FALSE
          AND (
            installed.atthasdef IS TRUE
            OR installed_default.oid IS NOT NULL
          )
        )
        OR (
          expected.has_default IS TRUE
          AND (
            installed.atthasdef IS FALSE
            OR installed_default.oid IS NULL
            OR pg_catalog.pg_get_expr(
                 installed_default.adbin,
                 installed_default.adrelid
               ) IS DISTINCT FROM expected.default_expression
          )
        );

    IF invalid_columns IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity columns are invalid: %',
        invalid_columns
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      column_name,
      type_oid,
      default_expression
    ) AS (
      VALUES
        (
          'identity_kind'::pg_catalog.text,
          'pg_catalog.text'::pg_catalog.regtype,
          NULL::pg_catalog.text
        ),
        (
          'logical_id',
          'pg_catalog.text'::pg_catalog.regtype,
          NULL
        ),
        (
          'incarnation',
          'pg_catalog.int8'::pg_catalog.regtype,
          NULL
        ),
        (
          'allocated_at',
          'pg_catalog.timestamptz'::pg_catalog.regtype,
          'clock_timestamp()'
        )
    )
    SELECT pg_catalog.string_agg(expected.column_name, ', ')
      INTO invalid_columns
      FROM expected
      LEFT JOIN pg_catalog.pg_attribute AS installed
        ON installed.attrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
       AND installed.attname = expected.column_name
       AND installed.attnum > 0
       AND installed.attisdropped IS FALSE
      LEFT JOIN pg_catalog.pg_attrdef AS installed_default
        ON installed_default.adrelid = installed.attrelid
       AND installed_default.adnum = installed.attnum
     WHERE installed.attnum IS NULL
        OR installed.atttypid IS DISTINCT FROM expected.type_oid
        OR installed.atttypmod IS DISTINCT FROM (-1)
        OR installed.attnotnull IS FALSE
        OR installed.attidentity <> ''
        OR installed.attgenerated <> ''
        OR installed.attndims <> 0
        OR installed.attinhcount <> 0
        OR installed.attislocal IS FALSE
        OR installed.atthasmissing IS TRUE
        OR (
          expected.default_expression IS NULL
          AND (
            installed.atthasdef IS TRUE
            OR installed_default.oid IS NOT NULL
          )
        )
        OR (
          expected.default_expression IS NOT NULL
          AND (
            installed.atthasdef IS FALSE
            OR installed_default.oid IS NULL
            OR pg_catalog.pg_get_expr(
                 installed_default.adbin,
                 installed_default.adrelid
               ) IS DISTINCT FROM expected.default_expression
          )
        );

    IF invalid_columns IS NOT NULL THEN
      RAISE EXCEPTION
        'identity-allocation ledger columns are invalid: %',
        invalid_columns
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 4
        FROM pg_catalog.pg_attribute AS installed
       WHERE installed.attrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND installed.attnum > 0
         AND installed.attisdropped IS FALSE
    ) THEN
      RAISE EXCEPTION
        'identity-allocation ledger has unexpected columns'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      constraint_name,
      expression,
      definition
    ) AS (
      VALUES
        (
          'accounts'::pg_catalog.text,
          'ck_accounts_identity_incarnation_positive'::pg_catalog.text,
          '(account_identity_incarnation > 0)'::pg_catalog.text,
          'CHECK ((account_identity_incarnation > 0))'::pg_catalog.text
        ),
        (
          'accounts',
          'ck_accounts_link_generation_nonnegative',
          '(account_link_generation >= 0)',
          'CHECK ((account_link_generation >= 0))'
        ),
        (
          'users',
          'ck_users_volumetrica_identity_incarnation_positive',
          '(volumetrica_identity_incarnation > 0)',
          'CHECK ((volumetrica_identity_incarnation > 0))'
        ),
        (
          'users',
          'ck_users_volumetrica_identity_generation_nonnegative',
          '(volumetrica_identity_generation >= 0)',
          'CHECK ((volumetrica_identity_generation >= 0))'
        ),
        (
          'provider_identity_incarnation_allocations',
          'ck_provider_identity_allocation_kind',
          '(identity_kind = ANY (ARRAY[''account''::text, ''volumetrica_owner''::text]))',
          'CHECK ((identity_kind = ANY (ARRAY[''account''::text, ''volumetrica_owner''::text])))'
        ),
        (
          'provider_identity_incarnation_allocations',
          'ck_provider_identity_allocation_positive',
          '(incarnation > 0)',
          'CHECK ((incarnation > 0))'
        )
    )
    SELECT pg_catalog.string_agg(expected.constraint_name, ', ')
      INTO invalid_constraints
      FROM expected
      LEFT JOIN pg_catalog.pg_constraint AS installed
        ON installed.conrelid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
       AND installed.conname = expected.constraint_name
     WHERE installed.oid IS NULL
        OR installed.contype <> 'c'
        OR installed.condeferrable IS TRUE
        OR installed.condeferred IS TRUE
        OR installed.convalidated IS FALSE
        OR installed.conislocal IS FALSE
        OR installed.coninhcount <> 0
        OR installed.connoinherit IS TRUE
        OR installed.conparentid <> 0
        OR installed.conbin IS NULL
        OR pg_catalog.pg_get_expr(
             installed.conbin,
             installed.conrelid
           ) IS DISTINCT FROM expected.expression
        OR pg_catalog.pg_get_constraintdef(
             installed.oid,
             FALSE
           ) IS DISTINCT FROM expected.definition;

    IF invalid_constraints IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity checks are invalid: %',
        invalid_constraints
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 1
        FROM pg_catalog.pg_constraint AS installed
        JOIN pg_catalog.pg_attribute AS identity_kind
          ON identity_kind.attrelid = installed.conrelid
         AND identity_kind.attname = 'identity_kind'
         AND identity_kind.attnum > 0
         AND identity_kind.attisdropped IS FALSE
        JOIN pg_catalog.pg_attribute AS incarnation
          ON incarnation.attrelid = installed.conrelid
         AND incarnation.attname = 'incarnation'
         AND incarnation.attnum > 0
         AND incarnation.attisdropped IS FALSE
       WHERE installed.conrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND installed.conname =
               'provider_identity_incarnation_allocations_pkey'
         AND installed.contype = 'p'
         AND installed.conkey =
               ARRAY[
                 identity_kind.attnum,
                 incarnation.attnum
               ]::pg_catalog.int2[]
         AND installed.condeferrable IS FALSE
         AND installed.condeferred IS FALSE
         AND installed.convalidated IS TRUE
    ) THEN
      RAISE EXCEPTION
        'identity-allocation ledger primary key is invalid'
        USING ERRCODE = '55000';
    END IF;

    IF (
      SELECT pg_catalog.count(*) <> 3
        FROM pg_catalog.pg_constraint AS installed
       WHERE installed.conrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
    ) OR EXISTS (
      SELECT 1
        FROM pg_catalog.pg_constraint AS installed
       WHERE installed.conrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND (
           installed.contype = 'f'
           OR installed.confrelid IN (
             pg_catalog.to_regclass('public.accounts'),
             pg_catalog.to_regclass('public.users')
           )
         )
    ) THEN
      RAISE EXCEPTION
        'identity-allocation ledger has an unexpected dependency'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(sequence_name) AS (
      VALUES
        ('account_identity_incarnation_seq'::pg_catalog.text),
        ('volumetrica_identity_incarnation_seq'::pg_catalog.text)
    )
    SELECT pg_catalog.string_agg(expected.sequence_name, ', ')
      INTO invalid_sequences
      FROM expected
      LEFT JOIN pg_catalog.pg_class AS installed_relation
        ON installed_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.sequence_name
             )
      LEFT JOIN pg_catalog.pg_namespace AS installed_namespace
        ON installed_namespace.oid =
             installed_relation.relnamespace
      LEFT JOIN pg_catalog.pg_sequence AS installed
        ON installed.seqrelid = installed_relation.oid
      LEFT JOIN pg_catalog.pg_class AS allocation
        ON allocation.oid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
     WHERE installed_relation.oid IS NULL
        OR installed_namespace.nspname IS DISTINCT FROM 'public'
        OR installed_relation.relname IS DISTINCT FROM
             expected.sequence_name
        OR installed_relation.relkind IS DISTINCT FROM 'S'
        OR installed_relation.relpersistence IS DISTINCT FROM 'p'
        OR installed_relation.relowner IS DISTINCT FROM allocation.relowner
        OR installed.seqrelid IS NULL
        OR installed.seqtypid IS DISTINCT FROM
             'pg_catalog.int8'::pg_catalog.regtype
        OR installed.seqstart IS DISTINCT FROM 1
        OR installed.seqincrement IS DISTINCT FROM 1
        OR installed.seqmax IS DISTINCT FROM
             9223372036854775807::pg_catalog.int8
        OR installed.seqmin IS DISTINCT FROM 1
        OR installed.seqcache IS DISTINCT FROM 1
        OR installed.seqcycle IS TRUE
        OR EXISTS (
          SELECT 1
            FROM pg_catalog.pg_depend AS ownership
           WHERE ownership.classid =
                 'pg_catalog.pg_class'::pg_catalog.regclass
             AND ownership.objid = installed_relation.oid
             AND ownership.objsubid = 0
             AND ownership.refclassid =
                 'pg_catalog.pg_class'::pg_catalog.regclass
             AND ownership.deptype IN ('a', 'i')
        )
        OR EXISTS (
          SELECT 1
           FROM pg_catalog.aclexplode(
                   COALESCE(
                     installed_relation.relacl,
                     pg_catalog.acldefault(
                       'S',
                       installed_relation.relowner
                     )
                   )
                 ) AS privilege
           WHERE privilege.grantee <>
                 installed_relation.relowner
        );

    IF invalid_sequences IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity sequences are invalid: %',
        invalid_sequences
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      function_name,
      owner_relation,
      function_source,
      security_definer
    ) AS (
      VALUES
        (
          'allocate_account_identity_incarnation'::pg_catalog.text,
          'accounts'::pg_catalog.text,
          $expected_allocate_account$${ALLOCATE_ACCOUNT_IDENTITY_BODY}$expected_allocate_account$::pg_catalog.text,
          TRUE
        ),
        (
          'reject_account_identity_authority_update',
          'accounts',
          $expected_reject_account$${REJECT_ACCOUNT_IDENTITY_AUTHORITY_UPDATE_BODY}$expected_reject_account$::pg_catalog.text,
          FALSE
        ),
        (
          'advance_account_link_generation',
          'accounts',
          $expected_advance_account$${ADVANCE_ACCOUNT_LINK_GENERATION_BODY}$expected_advance_account$::pg_catalog.text,
          FALSE
        ),
        (
          'allocate_user_volumetrica_identity_incarnation',
          'users',
          $expected_allocate_user$${ALLOCATE_USER_VOLUMETRICA_IDENTITY_BODY}$expected_allocate_user$::pg_catalog.text,
          TRUE
        ),
        (
          'reject_user_volumetrica_identity_authority_update',
          'users',
          $expected_reject_user$${REJECT_USER_VOLUMETRICA_IDENTITY_AUTHORITY_UPDATE_BODY}$expected_reject_user$::pg_catalog.text,
          FALSE
        ),
        (
          'advance_user_volumetrica_identity_generation',
          'users',
          $expected_advance_user$${ADVANCE_USER_VOLUMETRICA_IDENTITY_GENERATION_BODY}$expected_advance_user$::pg_catalog.text,
          FALSE
        ),
        (
          'reject_provider_identity_allocation_mutation',
          'provider_identity_incarnation_allocations',
          $expected_reject_allocation$${REJECT_IDENTITY_ALLOCATION_MUTATION_BODY}$expected_reject_allocation$::pg_catalog.text,
          FALSE
        )
    )
    SELECT pg_catalog.string_agg(expected.function_name, ', ')
      INTO invalid_functions
      FROM expected
      LEFT JOIN pg_catalog.pg_proc AS installed
        ON installed.oid =
             pg_catalog.to_regprocedure(
               'public.' || expected.function_name || '()'
             )
      LEFT JOIN pg_catalog.pg_namespace AS installed_namespace
        ON installed_namespace.oid = installed.pronamespace
      LEFT JOIN pg_catalog.pg_language AS installed_language
        ON installed_language.oid = installed.prolang
      LEFT JOIN pg_catalog.pg_class AS owner_relation
        ON owner_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.owner_relation
             )
     WHERE installed.oid IS NULL
        OR installed_namespace.nspname IS DISTINCT FROM 'public'
        OR installed.proname IS DISTINCT FROM expected.function_name
        OR installed.proowner IS DISTINCT FROM owner_relation.relowner
        OR installed_language.lanname IS DISTINCT FROM 'plpgsql'
        OR installed.prokind <> 'f'
        OR installed.prorettype IS DISTINCT FROM
             'pg_catalog.trigger'::pg_catalog.regtype
        OR installed.pronargs <> 0
        OR installed.pronargdefaults <> 0
        OR installed.proretset IS TRUE
        OR installed.provolatile <> 'v'
        OR installed.proparallel <> 'u'
        OR installed.prosecdef IS DISTINCT FROM
             expected.security_definer
        OR installed.proleakproof IS TRUE
        OR installed.proisstrict IS TRUE
        OR installed.proconfig IS DISTINCT FROM
             ARRAY[
               'search_path=pg_catalog, pg_temp'
             ]::pg_catalog.text[]
        OR installed.prosrc IS DISTINCT FROM expected.function_source
        OR EXISTS (
          SELECT 1
           FROM pg_catalog.aclexplode(
                   COALESCE(
                     installed.proacl,
                     pg_catalog.acldefault('f', installed.proowner)
                   )
                 ) AS privilege
           WHERE privilege.grantee <> installed.proowner
        );

    IF invalid_functions IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity trigger functions are invalid: %',
        invalid_functions
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT installed.proname
        FROM pg_catalog.pg_proc AS installed
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = installed.pronamespace
       WHERE namespace.nspname = 'public'
         AND installed.proname = ANY (
               ARRAY[
                 'allocate_account_identity_incarnation',
                 'reject_account_identity_authority_update',
                 'advance_account_link_generation',
                 'allocate_user_volumetrica_identity_incarnation',
                 'reject_user_volumetrica_identity_authority_update',
                 'advance_user_volumetrica_identity_generation',
                 'reject_provider_identity_allocation_mutation'
               ]::pg_catalog.text[]
             )
       GROUP BY installed.proname
      HAVING pg_catalog.count(*) <> 1
    ) THEN
      RAISE EXCEPTION
        'account-link identity trigger function overload is invalid'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      trigger_name,
      function_name,
      trigger_type,
      protected_columns
    ) AS (
      VALUES
        (
          'accounts'::pg_catalog.text,
          'trg_accounts_00_allocate_identity'::pg_catalog.text,
          'allocate_account_identity_incarnation'::pg_catalog.text,
          7::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        ),
        (
          'accounts',
          'trg_accounts_00_reject_identity_authority_update',
          'reject_account_identity_authority_update',
          19::pg_catalog.int2,
          ARRAY[
            'account_identity_incarnation',
            'account_link_generation'
          ]::pg_catalog.text[]
        ),
        (
          'accounts',
          'trg_accounts_10_advance_link_generation',
          'advance_account_link_generation',
          19::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        ),
        (
          'users',
          'trg_users_00_allocate_volumetrica_identity',
          'allocate_user_volumetrica_identity_incarnation',
          7::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        ),
        (
          'users',
          'trg_users_00_reject_volumetrica_identity_authority_update',
          'reject_user_volumetrica_identity_authority_update',
          19::pg_catalog.int2,
          ARRAY[
            'volumetrica_identity_incarnation',
            'volumetrica_identity_generation'
          ]::pg_catalog.text[]
        ),
        (
          'users',
          'trg_users_10_advance_volumetrica_identity_generation',
          'advance_user_volumetrica_identity_generation',
          19::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        ),
        (
          'provider_identity_incarnation_allocations',
          'trg_provider_identity_allocations_00_append_only',
          'reject_provider_identity_allocation_mutation',
          27::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        ),
        (
          'provider_identity_incarnation_allocations',
          'trg_provider_identity_allocations_00_reject_truncate',
          'reject_provider_identity_allocation_mutation',
          34::pg_catalog.int2,
          ARRAY[]::pg_catalog.text[]
        )
    )
    SELECT pg_catalog.string_agg(expected.trigger_name, ', ')
      INTO invalid_triggers
      FROM expected
      LEFT JOIN pg_catalog.pg_trigger AS installed
        ON installed.tgrelid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
       AND installed.tgname = expected.trigger_name
      LEFT JOIN pg_catalog.pg_proc AS installed_function
        ON installed_function.oid = installed.tgfoid
      LEFT JOIN LATERAL (
        SELECT COALESCE(
                 pg_catalog.string_agg(
                   attribute.attnum::pg_catalog.text,
                   ' '
                   ORDER BY protected.ordinality
                 ),
                 ''
               ) AS attribute_numbers
          FROM pg_catalog.unnest(expected.protected_columns)
               WITH ORDINALITY AS protected(column_name, ordinality)
          JOIN pg_catalog.pg_attribute AS attribute
            ON attribute.attrelid = installed.tgrelid
           AND attribute.attname = protected.column_name
           AND attribute.attnum > 0
           AND attribute.attisdropped IS FALSE
      ) AS protected ON TRUE
     WHERE installed.oid IS NULL
        OR installed.tgisinternal IS TRUE
        OR installed_function.oid IS DISTINCT FROM
             pg_catalog.to_regprocedure(
               'public.' || expected.function_name || '()'
             )
        OR installed.tgtype IS DISTINCT FROM expected.trigger_type
        OR installed.tgenabled <> 'A'
        OR installed.tgconstraint <> 0
        OR installed.tgdeferrable IS TRUE
        OR installed.tginitdeferred IS TRUE
        OR installed.tgnargs <> 0
        OR installed.tgqual IS NOT NULL
        OR installed.tgoldtable IS NOT NULL
        OR installed.tgnewtable IS NOT NULL
        OR installed.tgparentid <> 0
        OR installed.tgattr::pg_catalog.text IS DISTINCT FROM
             protected.attribute_numbers;

    IF invalid_triggers IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link identity triggers are invalid: %',
        invalid_triggers
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_trigger AS installed
       WHERE installed.tgrelid IN (
               pg_catalog.to_regclass('public.accounts'),
               pg_catalog.to_regclass('public.users')
             )
         AND installed.tgisinternal IS FALSE
         AND (installed.tgtype::pg_catalog.int4 & 1) = 1
         AND (installed.tgtype::pg_catalog.int4 & 2) = 2
         AND (
           (installed.tgtype::pg_catalog.int4 & 4) = 4
           OR (installed.tgtype::pg_catalog.int4 & 16) = 16
         )
         AND NOT (
           (
             installed.tgrelid =
               pg_catalog.to_regclass('public.accounts')
             AND installed.tgname = ANY (
               ARRAY[
                 'trg_accounts_00_allocate_identity',
                 'trg_accounts_00_reject_identity_authority_update',
                 'trg_accounts_10_advance_link_generation'
               ]::pg_catalog.text[]
             )
           )
           OR (
             installed.tgrelid =
               pg_catalog.to_regclass('public.users')
             AND installed.tgname = ANY (
               ARRAY[
                 'trg_users_00_allocate_volumetrica_identity',
                 'trg_users_00_reject_volumetrica_identity_authority_update',
                 'trg_users_10_advance_volumetrica_identity_generation'
               ]::pg_catalog.text[]
             )
           )
           OR (
             -- The KYC/payout-rail serializer is unrelated to provider
             -- identity, but it is deliberately a BEFORE UPDATE ROW trigger
             -- on users. Permit only its fully certified topology here; a
             -- same-name trigger with broader columns, another function, or
             -- weaker enablement must still fail the identity preflight.
             installed.tgrelid =
               pg_catalog.to_regclass('public.users')
             AND installed.tgname =
                   'trg_users_kyc_payout_rail_guard'
             AND installed.tgfoid = pg_catalog.to_regprocedure(
                   'public.enforce_kyc_reset_payout_rail_guard()'
                 )
             AND installed.tgtype = 19
             AND installed.tgenabled = 'A'
             AND installed.tgconstraint = 0
             AND installed.tgdeferrable IS FALSE
             AND installed.tginitdeferred IS FALSE
             AND installed.tgnargs = 0
             AND installed.tgqual IS NULL
             AND installed.tgoldtable IS NULL
             AND installed.tgnewtable IS NULL
             AND installed.tgparentid = 0
             AND installed.tgattr::pg_catalog.text IS NOT DISTINCT FROM (
               SELECT pg_catalog.string_agg(
                        attribute.attnum::pg_catalog.text,
                        ' '
                        ORDER BY protected.ordinality
                      )
                 FROM pg_catalog.unnest(
                        ARRAY[
                          'kyc_status',
                          'kyc_provider',
                          'kyc_provider_id'
                        ]::pg_catalog.text[]
                      ) WITH ORDINALITY
                      AS protected(column_name, ordinality)
                 JOIN pg_catalog.pg_attribute AS attribute
                   ON attribute.attrelid = installed.tgrelid
                  AND attribute.attname = protected.column_name
                  AND attribute.attnum > 0
                  AND attribute.attisdropped IS FALSE
             )
             AND EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_proc AS guard_function
                 JOIN pg_catalog.pg_namespace AS guard_namespace
                   ON guard_namespace.oid = guard_function.pronamespace
                 JOIN pg_catalog.pg_language AS guard_language
                   ON guard_language.oid = guard_function.prolang
                WHERE guard_function.oid = installed.tgfoid
                  AND guard_namespace.nspname = 'public'
                  AND guard_function.proname =
                        'enforce_kyc_reset_payout_rail_guard'
                  AND guard_function.proowner = (
                        SELECT guard_relation.relowner
                          FROM pg_catalog.pg_class AS guard_relation
                         WHERE guard_relation.oid = installed.tgrelid
                      )
                  AND guard_language.lanname = 'plpgsql'
                  AND guard_function.prokind = 'f'
                  AND guard_function.pronargs = 0
                  AND guard_function.pronargdefaults = 0
                  AND guard_function.prorettype =
                        'pg_catalog.trigger'::pg_catalog.regtype
                  AND guard_function.proretset IS FALSE
                  AND guard_function.provolatile = 'v'
                  AND guard_function.proparallel = 'u'
                  AND guard_function.prosecdef IS FALSE
                  AND guard_function.proleakproof IS FALSE
                  AND guard_function.proisstrict IS FALSE
                  AND guard_function.proacl IS NULL
                  AND guard_function.proconfig = ARRAY[
                        'search_path=pg_catalog, public, pg_temp'
                      ]::pg_catalog.text[]
                  AND guard_function.prosrc IS NOT DISTINCT FROM
                        $expected_kyc_payout_rail_guard$${KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY}$expected_kyc_payout_rail_guard$
             )
           )
         )
    ) THEN
      RAISE EXCEPTION
        'accounts or users has an unexpected BEFORE ROW identity trigger'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.pg_trigger AS installed
       WHERE installed.tgrelid =
             pg_catalog.to_regclass(
               'public.provider_identity_incarnation_allocations'
             )
         AND installed.tgisinternal IS FALSE
         AND installed.tgname <> ALL (
               ARRAY[
                 'trg_provider_identity_allocations_00_append_only',
                 'trg_provider_identity_allocations_00_reject_truncate'
               ]::pg_catalog.text[]
             )
    ) THEN
      RAISE EXCEPTION
        'identity-allocation ledger has an unexpected trigger'
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      index_name,
      column_name
    ) AS (
      VALUES
        (
          'accounts'::pg_catalog.text,
          'uq_accounts_account_identity_incarnation'::pg_catalog.text,
          'account_identity_incarnation'::pg_catalog.text
        ),
        (
          'users',
          'uq_users_volumetrica_identity_incarnation',
          'volumetrica_identity_incarnation'
        )
    )
    SELECT pg_catalog.string_agg(expected.index_name, ', ')
      INTO invalid_indexes
      FROM expected
      LEFT JOIN pg_catalog.pg_class AS table_relation
        ON table_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
      LEFT JOIN pg_catalog.pg_attribute AS key_attribute
        ON key_attribute.attrelid = table_relation.oid
       AND key_attribute.attname = expected.column_name
       AND key_attribute.attnum > 0
       AND key_attribute.attisdropped IS FALSE
      LEFT JOIN pg_catalog.pg_class AS index_relation
        ON index_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.index_name
             )
      LEFT JOIN pg_catalog.pg_namespace AS index_namespace
        ON index_namespace.oid = index_relation.relnamespace
      LEFT JOIN pg_catalog.pg_index AS installed
        ON installed.indexrelid = index_relation.oid
       AND installed.indrelid = table_relation.oid
      LEFT JOIN pg_catalog.pg_am AS access_method
        ON access_method.oid = index_relation.relam
      LEFT JOIN pg_catalog.pg_opclass AS operator_class
        ON operator_class.oid =
             installed.indclass[0]
      LEFT JOIN pg_catalog.pg_namespace AS operator_namespace
        ON operator_namespace.oid = operator_class.opcnamespace
     WHERE index_relation.oid IS NULL
        OR index_namespace.nspname IS DISTINCT FROM 'public'
        OR index_relation.relkind IS DISTINCT FROM 'i'
        OR index_relation.relpersistence IS DISTINCT FROM 'p'
        OR index_relation.relowner IS DISTINCT FROM
             table_relation.relowner
        OR access_method.amname IS DISTINCT FROM 'btree'
        OR installed.indexrelid IS NULL
        OR installed.indisunique IS FALSE
        OR installed.indnullsnotdistinct IS TRUE
        OR installed.indisprimary IS TRUE
        OR installed.indisexclusion IS TRUE
        OR installed.indimmediate IS FALSE
        OR installed.indisvalid IS FALSE
        OR installed.indisready IS FALSE
        OR installed.indislive IS FALSE
        OR installed.indnkeyatts <> 1
        OR installed.indnatts <> 1
        OR installed.indkey::pg_catalog.text IS DISTINCT FROM
             key_attribute.attnum::pg_catalog.text
        OR installed.indexprs IS NOT NULL
        OR installed.indpred IS NOT NULL
        OR installed.indcollation::pg_catalog.text <> '0'
        OR operator_namespace.nspname IS DISTINCT FROM 'pg_catalog'
        OR operator_class.opcname IS DISTINCT FROM 'int8_ops'
        OR installed.indoption::pg_catalog.text IS DISTINCT FROM '0';

    IF invalid_indexes IS NOT NULL THEN
      RAISE EXCEPTION
        'account-link incarnation indexes are invalid: %',
        invalid_indexes
        USING ERRCODE = '55000';
    END IF;

    WITH expected(
      relation_name,
      index_name,
      expression,
      predicate
    ) AS (
      VALUES
        (
          'accounts'::pg_catalog.text,
          'idx_accounts_normalized_volumetrica_account_id'::pg_catalog.text,
          'lower((btrim((volumetrica_account_id)::text) COLLATE "C"))'::pg_catalog.text,
          '(NULLIF(btrim((volumetrica_account_id)::text), ''''::text) IS NOT NULL)'::pg_catalog.text
        ),
        (
          'users',
          'idx_users_normalized_volumetrica_user_id',
          'lower((btrim((volumetrica_user_id)::text) COLLATE "C"))',
          '(NULLIF(btrim((volumetrica_user_id)::text), ''''::text) IS NOT NULL)'
        )
    )
    SELECT pg_catalog.string_agg(expected.index_name, ', ')
      INTO invalid_indexes
      FROM expected
      LEFT JOIN pg_catalog.pg_class AS table_relation
        ON table_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.relation_name
             )
      LEFT JOIN pg_catalog.pg_class AS index_relation
        ON index_relation.oid =
             pg_catalog.to_regclass(
               'public.' || expected.index_name
             )
      LEFT JOIN pg_catalog.pg_namespace AS index_namespace
        ON index_namespace.oid = index_relation.relnamespace
      LEFT JOIN pg_catalog.pg_index AS installed
        ON installed.indexrelid = index_relation.oid
       AND installed.indrelid = table_relation.oid
      LEFT JOIN pg_catalog.pg_am AS access_method
        ON access_method.oid = index_relation.relam
      LEFT JOIN pg_catalog.pg_opclass AS operator_class
        ON operator_class.oid = installed.indclass[0]
      LEFT JOIN pg_catalog.pg_namespace AS operator_namespace
        ON operator_namespace.oid = operator_class.opcnamespace
      LEFT JOIN pg_catalog.pg_collation AS key_collation
        ON key_collation.oid = installed.indcollation[0]
      LEFT JOIN pg_catalog.pg_namespace AS collation_namespace
        ON collation_namespace.oid = key_collation.collnamespace
     WHERE index_relation.oid IS NULL
        OR index_namespace.nspname IS DISTINCT FROM 'public'
        OR index_relation.relkind IS DISTINCT FROM 'i'
        OR index_relation.relpersistence IS DISTINCT FROM 'p'
        OR index_relation.relowner IS DISTINCT FROM
             table_relation.relowner
        OR access_method.amname IS DISTINCT FROM 'btree'
        OR installed.indexrelid IS NULL
        OR installed.indisunique IS TRUE
        OR installed.indnullsnotdistinct IS TRUE
        OR installed.indisprimary IS TRUE
        OR installed.indisexclusion IS TRUE
        OR installed.indimmediate IS FALSE
        OR installed.indisvalid IS FALSE
        OR installed.indisready IS FALSE
        OR installed.indislive IS FALSE
        OR installed.indnkeyatts <> 1
        OR installed.indnatts <> 1
        OR installed.indkey::pg_catalog.text IS DISTINCT FROM '0'
        OR installed.indexprs IS NULL
        OR installed.indpred IS NULL
        OR pg_catalog.pg_get_expr(
             installed.indexprs,
             installed.indrelid
           ) IS DISTINCT FROM expected.expression
        OR pg_catalog.pg_get_expr(
             installed.indpred,
             installed.indrelid
           ) IS DISTINCT FROM expected.predicate
        OR operator_namespace.nspname IS DISTINCT FROM 'pg_catalog'
        OR operator_class.opcname IS DISTINCT FROM 'text_ops'
        OR collation_namespace.nspname IS DISTINCT FROM 'pg_catalog'
        OR key_collation.collname IS DISTINCT FROM 'C'
        OR installed.indoption::pg_catalog.text IS DISTINCT FROM '0';

    IF invalid_indexes IS NOT NULL THEN
      RAISE EXCEPTION
        'normalized provider-identity indexes are invalid: %',
        invalid_indexes
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.accounts AS account
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.provider_identity_incarnation_allocations AS allocation
          WHERE allocation.identity_kind = 'account'
            AND allocation.logical_id = account.id::pg_catalog.text
            AND allocation.incarnation =
                  account.account_identity_incarnation
       )
    ) THEN
      RAISE EXCEPTION
        'a live account lacks its committed incarnation allocation'
        USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.users AS app_user
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.provider_identity_incarnation_allocations AS allocation
          WHERE allocation.identity_kind = 'volumetrica_owner'
            AND allocation.logical_id = app_user.id::pg_catalog.text
            AND allocation.incarnation =
                  app_user.volumetrica_identity_incarnation
       )
    ) THEN
      RAISE EXCEPTION
        'a live user lacks its committed Volumetrica incarnation allocation'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(
             pg_catalog.max(allocation.incarnation),
             0::pg_catalog.int8
           )
      INTO account_high_water
      FROM public.provider_identity_incarnation_allocations AS allocation
     WHERE allocation.identity_kind = 'account';

    SELECT last_value, is_called
      INTO account_sequence_last, account_sequence_called
      FROM public.account_identity_incarnation_seq;

    IF (
      account_sequence_called
      AND account_sequence_last < account_high_water
    ) OR (
      account_sequence_called IS FALSE
      AND account_sequence_last <= account_high_water
    ) THEN
      RAISE EXCEPTION
        'account incarnation sequence is not ahead of allocation history'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(
             pg_catalog.max(allocation.incarnation),
             0::pg_catalog.int8
           )
      INTO owner_high_water
      FROM public.provider_identity_incarnation_allocations AS allocation
     WHERE allocation.identity_kind = 'volumetrica_owner';

    SELECT last_value, is_called
      INTO owner_sequence_last, owner_sequence_called
      FROM public.volumetrica_identity_incarnation_seq;

    IF (
      owner_sequence_called
      AND owner_sequence_last < owner_high_water
    ) OR (
      owner_sequence_called IS FALSE
      AND owner_sequence_last <= owner_high_water
    ) THEN
      RAISE EXCEPTION
        'Volumetrica owner incarnation sequence is not ahead of allocation history'
        USING ERRCODE = '55000';
    END IF;
  END
  $account_link_identity_catalog$;
`

export const ACCOUNT_LINK_IDENTITY_SCHEMA_SQL = `
  SET LOCAL search_path = pg_catalog, pg_temp;

  LOCK TABLE public.users, public.accounts
    IN ACCESS EXCLUSIVE MODE;

  CREATE SEQUENCE public.account_identity_incarnation_seq
    AS pg_catalog.int8
    INCREMENT BY 1
    MINVALUE 1
    MAXVALUE 9223372036854775807
    START WITH 1
    CACHE 1
    NO CYCLE
    OWNED BY NONE;

  CREATE SEQUENCE public.volumetrica_identity_incarnation_seq
    AS pg_catalog.int8
    INCREMENT BY 1
    MINVALUE 1
    MAXVALUE 9223372036854775807
    START WITH 1
    CACHE 1
    NO CYCLE
    OWNED BY NONE;

  REVOKE ALL ON SEQUENCE
    public.account_identity_incarnation_seq
    FROM PUBLIC;
  REVOKE ALL ON SEQUENCE
    public.volumetrica_identity_incarnation_seq
    FROM PUBLIC;

  ALTER TABLE public.accounts
    ADD COLUMN account_identity_incarnation pg_catalog.int8,
    ADD COLUMN account_link_generation pg_catalog.int8;

  ALTER TABLE public.users
    ADD COLUMN volumetrica_identity_incarnation pg_catalog.int8,
    ADD COLUMN volumetrica_identity_generation pg_catalog.int8;

  CREATE TABLE public.provider_identity_incarnation_allocations (
    identity_kind pg_catalog.text NOT NULL,
    logical_id pg_catalog.text NOT NULL,
    incarnation pg_catalog.int8 NOT NULL,
    allocated_at pg_catalog.timestamptz NOT NULL
      DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT provider_identity_incarnation_allocations_pkey
      PRIMARY KEY (identity_kind, incarnation),
    CONSTRAINT ck_provider_identity_allocation_kind
      CHECK (
        identity_kind IN ('account', 'volumetrica_owner')
      ),
    CONSTRAINT ck_provider_identity_allocation_positive
      CHECK (incarnation > 0)
  );

  UPDATE public.accounts
     SET account_identity_incarnation =
           pg_catalog.nextval(
             'public.account_identity_incarnation_seq'::pg_catalog.regclass
           ),
         account_link_generation = 0;

  INSERT INTO public.provider_identity_incarnation_allocations (
    identity_kind,
    logical_id,
    incarnation
  )
  SELECT
    'account',
    account.id::pg_catalog.text,
    account.account_identity_incarnation
  FROM public.accounts AS account;

  UPDATE public.users
     SET volumetrica_identity_incarnation =
           pg_catalog.nextval(
             'public.volumetrica_identity_incarnation_seq'::pg_catalog.regclass
           ),
         volumetrica_identity_generation = 0;

  INSERT INTO public.provider_identity_incarnation_allocations (
    identity_kind,
    logical_id,
    incarnation
  )
  SELECT
    'volumetrica_owner',
    app_user.id::pg_catalog.text,
    app_user.volumetrica_identity_incarnation
  FROM public.users AS app_user;

  ALTER TABLE public.accounts
    ALTER COLUMN account_identity_incarnation SET NOT NULL,
    ALTER COLUMN account_identity_incarnation DROP DEFAULT,
    ALTER COLUMN account_link_generation SET DEFAULT 0,
    ALTER COLUMN account_link_generation SET NOT NULL,
    ADD CONSTRAINT ck_accounts_identity_incarnation_positive
      CHECK (account_identity_incarnation > 0),
    ADD CONSTRAINT ck_accounts_link_generation_nonnegative
      CHECK (account_link_generation >= 0);

  ALTER TABLE public.users
    ALTER COLUMN volumetrica_identity_incarnation SET NOT NULL,
    ALTER COLUMN volumetrica_identity_incarnation DROP DEFAULT,
    ALTER COLUMN volumetrica_identity_generation
      SET DEFAULT 0,
    ALTER COLUMN volumetrica_identity_generation SET NOT NULL,
    ADD CONSTRAINT ck_users_volumetrica_identity_incarnation_positive
      CHECK (volumetrica_identity_incarnation > 0),
    ADD CONSTRAINT ck_users_volumetrica_identity_generation_nonnegative
      CHECK (volumetrica_identity_generation >= 0);

  CREATE FUNCTION public.allocate_account_identity_incarnation()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $allocate_account_identity$${ALLOCATE_ACCOUNT_IDENTITY_BODY}$allocate_account_identity$;

  CREATE FUNCTION public.reject_account_identity_authority_update()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $reject_account_identity_update$${REJECT_ACCOUNT_IDENTITY_AUTHORITY_UPDATE_BODY}$reject_account_identity_update$;

  CREATE FUNCTION public.advance_account_link_generation()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $advance_account_link_generation$${ADVANCE_ACCOUNT_LINK_GENERATION_BODY}$advance_account_link_generation$;

  CREATE FUNCTION public.allocate_user_volumetrica_identity_incarnation()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $allocate_user_volumetrica_identity$${ALLOCATE_USER_VOLUMETRICA_IDENTITY_BODY}$allocate_user_volumetrica_identity$;

  CREATE FUNCTION
    public.reject_user_volumetrica_identity_authority_update()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $reject_user_volumetrica_identity_update$${REJECT_USER_VOLUMETRICA_IDENTITY_AUTHORITY_UPDATE_BODY}$reject_user_volumetrica_identity_update$;

  CREATE FUNCTION public.advance_user_volumetrica_identity_generation()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $advance_user_volumetrica_identity_generation$${ADVANCE_USER_VOLUMETRICA_IDENTITY_GENERATION_BODY}$advance_user_volumetrica_identity_generation$;

  CREATE FUNCTION public.reject_provider_identity_allocation_mutation()
  RETURNS pg_catalog.trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $reject_provider_identity_allocation_mutation$${REJECT_IDENTITY_ALLOCATION_MUTATION_BODY}$reject_provider_identity_allocation_mutation$;

  REVOKE ALL ON FUNCTION
    public.allocate_account_identity_incarnation()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.reject_account_identity_authority_update()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.advance_account_link_generation()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.allocate_user_volumetrica_identity_incarnation()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.reject_user_volumetrica_identity_authority_update()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.advance_user_volumetrica_identity_generation()
    FROM PUBLIC;
  REVOKE ALL ON FUNCTION
    public.reject_provider_identity_allocation_mutation()
    FROM PUBLIC;

  CREATE TRIGGER trg_accounts_00_allocate_identity
  BEFORE INSERT
  ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.allocate_account_identity_incarnation();
  ALTER TABLE public.accounts
    ENABLE ALWAYS TRIGGER trg_accounts_00_allocate_identity;

  CREATE TRIGGER trg_accounts_00_reject_identity_authority_update
  BEFORE UPDATE OF
    account_identity_incarnation,
    account_link_generation
  ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_account_identity_authority_update();
  ALTER TABLE public.accounts
    ENABLE ALWAYS TRIGGER
      trg_accounts_00_reject_identity_authority_update;

  CREATE TRIGGER trg_accounts_10_advance_link_generation
  BEFORE UPDATE
  ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.advance_account_link_generation();
  ALTER TABLE public.accounts
    ENABLE ALWAYS TRIGGER trg_accounts_10_advance_link_generation;

  CREATE TRIGGER trg_users_00_allocate_volumetrica_identity
  BEFORE INSERT
  ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION
    public.allocate_user_volumetrica_identity_incarnation();
  ALTER TABLE public.users
    ENABLE ALWAYS TRIGGER
      trg_users_00_allocate_volumetrica_identity;

  CREATE TRIGGER
    trg_users_00_reject_volumetrica_identity_authority_update
  BEFORE UPDATE OF
    volumetrica_identity_incarnation,
    volumetrica_identity_generation
  ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION
    public.reject_user_volumetrica_identity_authority_update();
  ALTER TABLE public.users
    ENABLE ALWAYS TRIGGER
      trg_users_00_reject_volumetrica_identity_authority_update;

  CREATE TRIGGER
    trg_users_10_advance_volumetrica_identity_generation
  BEFORE UPDATE
  ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION
    public.advance_user_volumetrica_identity_generation();
  ALTER TABLE public.users
    ENABLE ALWAYS TRIGGER
      trg_users_10_advance_volumetrica_identity_generation;

  CREATE TRIGGER
    trg_provider_identity_allocations_00_append_only
  BEFORE UPDATE OR DELETE
  ON public.provider_identity_incarnation_allocations
  FOR EACH ROW
  EXECUTE FUNCTION
    public.reject_provider_identity_allocation_mutation();
  ALTER TABLE public.provider_identity_incarnation_allocations
    ENABLE ALWAYS TRIGGER
      trg_provider_identity_allocations_00_append_only;

  CREATE TRIGGER
    trg_provider_identity_allocations_00_reject_truncate
  BEFORE TRUNCATE
  ON public.provider_identity_incarnation_allocations
  FOR EACH STATEMENT
  EXECUTE FUNCTION
    public.reject_provider_identity_allocation_mutation();
  ALTER TABLE public.provider_identity_incarnation_allocations
    ENABLE ALWAYS TRIGGER
      trg_provider_identity_allocations_00_reject_truncate;

  CREATE UNIQUE INDEX
    uq_accounts_account_identity_incarnation
    ON public.accounts
    USING btree (account_identity_incarnation);

  CREATE UNIQUE INDEX
    uq_users_volumetrica_identity_incarnation
    ON public.users
    USING btree (volumetrica_identity_incarnation);

  CREATE INDEX
    idx_accounts_normalized_volumetrica_account_id
    ON public.accounts
    USING btree (
      (
        pg_catalog.lower(
          pg_catalog.btrim(volumetrica_account_id::pg_catalog.text)
          COLLATE pg_catalog."C"
        )
      )
    )
    WHERE NULLIF(
            pg_catalog.btrim(
              volumetrica_account_id::pg_catalog.text
            ),
            ''::pg_catalog.text
          ) IS NOT NULL;

  CREATE INDEX
    idx_users_normalized_volumetrica_user_id
    ON public.users
    USING btree (
      (
        pg_catalog.lower(
          pg_catalog.btrim(volumetrica_user_id::pg_catalog.text)
          COLLATE pg_catalog."C"
        )
      )
    )
    WHERE NULLIF(
            pg_catalog.btrim(volumetrica_user_id::pg_catalog.text),
            ''::pg_catalog.text
          ) IS NOT NULL;

  ${ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL}
`
