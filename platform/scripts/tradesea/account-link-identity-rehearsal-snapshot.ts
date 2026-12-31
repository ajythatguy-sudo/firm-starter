import { createHash } from 'node:crypto'

import {
  ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES,
  APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
} from '../../src/lib/account-link-generation-schema'

export const ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION = 1

export const ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS = [
  '.github/workflows/test.yml',
  'package.json',
  'package-lock.json',
  'config/bot/bot-policy.yaml',
  'config/tradesea-release-permits.json',
  'src/lib/tradesea-flags.ts',
  'src/lib/account-link-generation-install-policy.ts',
  'src/lib/account-link-generation-schema.ts',
  'src/lib/db.ts',
  'scripts/tradesea/verify-coming-soon-posture.mjs',
  'scripts/tradesea/account-link-identity-rehearsal-snapshot.ts',
  'scripts/tradesea/account-link-identity-rehearsal-observer.ts',
] as const

export type AccountLinkIdentityRehearsalPhase =
  | 'identify'
  | 'preflight'
  | 'postflight'

interface QueryResultLike {
  rows: Array<Record<string, unknown>>
}

export interface AccountLinkIdentityRehearsalClient {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResultLike>
}

export interface AccountLinkIdentityRehearsalSource {
  commitSha: string
  treeSha: string
  clean: true
  comingSoonVerified: true
  publicCeiling: 'coming_soon'
  permitPosture: 'coming_soon'
  permitCount: 0
  installCeiling: 'disabled'
  sourceDigestsSha256: Record<string, string>
}

export interface AccountLinkIdentityRehearsalRequest {
  phase: AccountLinkIdentityRehearsalPhase
  rehearsalId: string
  expectedDatabase: string
  expectedTargetFingerprint?: string
  preflightWalLsn?: string
  preflightArtifactSha256?: string
  source: AccountLinkIdentityRehearsalSource
}

export interface AccountLinkIdentityTargetEvidence {
  database: string
  databaseOid: string
  databaseUser: string
  serverVersionNum: string
  serverEncoding: string
  transactionReadOnly: true
  inRecovery: false
  targetFingerprintSha256: string
  clusterSystemIdentifierSha256: string
  serverAddressSha256: string
  serverPort: string
  timelineId: string
  role: {
    login: true
    superuser: false
    createDatabase: false
    createRole: false
    replication: false
    bypassRls: false
    pgMonitor: true
    pgReadAllData: true
    databaseOwner: false
    ownsProtectedRelation: false
    databaseCreate: false
    databaseTemporary: false
    publicSchemaCreate: false
    protectedRelationWrite: false
    protectedSequenceWrite: false
    directMemberships: ['pg_monitor', 'pg_read_all_data']
  }
}

export interface AccountLinkIdentityFootprintEvidence {
  columns: string[]
  constraints: string[]
  relations: string[]
  sequences: string[]
  functions: string[]
  triggers: string[]
  indexes: string[]
  reservedClassObjects: string[]
}

export interface AccountLinkIdentityDataEvidence {
  accountRows: string
  userRows: string
  accountRelationBytes: string
  userRelationBytes: string
  databaseBytes: string
  accountRawDigestMd5: string
  userRawDigestMd5: string
  normalizedAccountDuplicateGroups: string
  normalizedAccountLargestGroup: string
  normalizedOwnerDuplicateGroups: string
  normalizedOwnerLargestGroup: string
}

export interface AccountLinkIdentityOperationalEvidence {
  otherSessions: string
  otherActiveSessions: string
  otherIdleInTransactionSessions: string
  longTransactions: string
  preparedTransactions: string
  lockWaiters: string
  walLsn: string
  walDeltaBytes: string | null
}

export interface AccountLinkIdentityEpochEvidence {
  accountRows: string
  accountNullIncarnations: string
  accountNullGenerations: string
  accountNonpositiveIncarnations: string
  accountNonzeroGenerations: string
  accountDistinctIncarnations: string
  userRows: string
  userNullIncarnations: string
  userNullGenerations: string
  userNonpositiveIncarnations: string
  userNonzeroGenerations: string
  userDistinctIncarnations: string
  accountAllocationRows: string
  ownerAllocationRows: string
  accountAllocationHighWater: string
  ownerAllocationHighWater: string
  accountSequenceLast: string
  accountSequenceCalled: boolean
  ownerSequenceLast: string
  ownerSequenceCalled: boolean
}

export interface AccountLinkIdentityRehearsalSnapshot {
  schemaVersion: typeof ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION
  phase: AccountLinkIdentityRehearsalPhase
  rehearsalId: string
  capturedAt: string
  source: AccountLinkIdentityRehearsalSource
  migrationKey: typeof ACCOUNT_LINK_IDENTITY_MIGRATION_KEY
  preflightArtifactSha256: string | null
  target: AccountLinkIdentityTargetEvidence
  markerCount: string | null
  markerAppliedAt: string | null
  catalogAssertionsPassed: boolean | null
  footprint: AccountLinkIdentityFootprintEvidence | null
  data: AccountLinkIdentityDataEvidence | null
  operations: AccountLinkIdentityOperationalEvidence | null
  epochs: AccountLinkIdentityEpochEvidence | null
}

const EXPECTED_FOOTPRINT: AccountLinkIdentityFootprintEvidence = {
  columns: [
    'accounts.account_identity_incarnation',
    'accounts.account_link_generation',
    'users.volumetrica_identity_generation',
    'users.volumetrica_identity_incarnation',
  ],
  constraints: [
    'accounts.ck_accounts_identity_incarnation_positive',
    'accounts.ck_accounts_link_generation_nonnegative',
    'users.ck_users_volumetrica_identity_generation_nonnegative',
    'users.ck_users_volumetrica_identity_incarnation_positive',
  ],
  relations: [
    ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.allocationTable,
  ],
  sequences: [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences].sort(),
  functions: [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions].sort(),
  triggers: [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers].sort(),
  indexes: [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes].sort(),
  reservedClassObjects: [
    `${ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.allocationTable}:r`,
    ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences.map(
      name => `${name}:S`,
    ),
    ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes.map(
      name => `${name}:i`,
    ),
    'provider_identity_incarnation_allocations_pkey:i',
  ].sort(),
}

const REHEARSAL_ID_PATTERN = /^alg-rehearsal-[a-z0-9][a-z0-9-]{7,79}$/
const DATABASE_PATTERN = /^[a-zA-Z0-9_]+_identity_rehearsal$/
const SHA1_PATTERN = /^[a-f0-9]{40}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/
const LSN_PATTERN = /^[0-9A-F]+\/[0-9A-F]+$/i

const CONTROL_SQL = {
  begin: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  setSearchPath: 'SET LOCAL search_path = pg_catalog, pg_temp',
  setStatementTimeout: `SET LOCAL statement_timeout = '30s'`,
  setLockTimeout: `SET LOCAL lock_timeout = '2s'`,
  setIdleTimeout:
    `SET LOCAL idle_in_transaction_session_timeout = '30s'`,
  commit: 'COMMIT',
  rollback: 'ROLLBACK',
} as const

export const ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES = {
  appSchemaCatalogAssertions:
    APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
  identityCatalogAssertions:
    ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  target: `
    WITH current_database_row AS (
      SELECT database_row.oid, database_row.datdba
      FROM pg_catalog.pg_database AS database_row
      WHERE database_row.datname OPERATOR(pg_catalog.=)
            pg_catalog.current_database()
    ),
    direct_memberships AS (
      SELECT COALESCE(
        pg_catalog.array_agg(
          granted_role.rolname::pg_catalog.text
          ORDER BY granted_role.rolname
        ),
        ARRAY[]::pg_catalog.text[]
      ) AS role_names
      FROM pg_catalog.pg_auth_members AS membership
      JOIN pg_catalog.pg_roles AS member_role
        ON member_role.oid OPERATOR(pg_catalog.=) membership.member
      JOIN pg_catalog.pg_roles AS granted_role
        ON granted_role.oid OPERATOR(pg_catalog.=) membership.roleid
      WHERE member_role.rolname OPERATOR(pg_catalog.=) CURRENT_USER
    ),
    protected_relations AS (
      SELECT relation.oid, relation.relowner, relation.relkind
      FROM pg_catalog.pg_class AS relation
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
      WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
        AND relation.relname OPERATOR(pg_catalog.=) ANY(
          ARRAY[
            'accounts',
            'users',
            'app_schema_migrations',
            'provider_identity_incarnation_allocations',
            'account_identity_incarnation_seq',
            'volumetrica_identity_incarnation_seq'
          ]::pg_catalog.text[]
        )
    )
    SELECT
      pg_catalog.current_database()::pg_catalog.text AS database_name,
      database_row.oid::pg_catalog.text AS database_oid,
      CURRENT_USER::pg_catalog.text AS database_user,
      pg_catalog.current_setting(
        'server_version_num'
      )::pg_catalog.text AS server_version_num,
      pg_catalog.current_setting(
        'server_encoding'
      )::pg_catalog.text AS server_encoding,
      pg_catalog.current_setting(
        'transaction_read_only'
      )::pg_catalog.text AS transaction_read_only,
      pg_catalog.pg_is_in_recovery() AS in_recovery,
      COALESCE(
        pg_catalog.inet_server_addr()::pg_catalog.text,
        'local'
      ) AS server_address,
      COALESCE(
        pg_catalog.inet_server_port()::pg_catalog.text,
        '0'
      ) AS server_port,
      control_system.system_identifier::pg_catalog.text
        AS cluster_system_identifier,
      checkpoint.timeline_id::pg_catalog.text AS timeline_id,
      pg_catalog.clock_timestamp()::pg_catalog.text AS captured_at,
      role.rolcanlogin AS role_login,
      role.rolsuper AS role_superuser,
      role.rolcreatedb AS role_create_database,
      role.rolcreaterole AS role_create_role,
      role.rolreplication AS role_replication,
      role.rolbypassrls AS role_bypass_rls,
      pg_catalog.pg_has_role(
        CURRENT_USER,
        'pg_monitor',
        'MEMBER'
      ) AS role_pg_monitor,
      pg_catalog.pg_has_role(
        CURRENT_USER,
        'pg_read_all_data',
        'MEMBER'
      ) AS role_pg_read_all_data,
      (
        database_row.datdba OPERATOR(pg_catalog.=) role.oid
        OR pg_catalog.pg_has_role(
             CURRENT_USER,
             database_row.datdba,
             'MEMBER'
           )
      ) AS role_database_owner,
      EXISTS (
        SELECT 1
        FROM protected_relations AS protected_relation
        WHERE protected_relation.relowner OPERATOR(pg_catalog.=) role.oid
           OR pg_catalog.pg_has_role(
                CURRENT_USER,
                protected_relation.relowner,
                'MEMBER'
              )
      ) AS role_owns_protected_relation,
      pg_catalog.has_database_privilege(
        CURRENT_USER,
        pg_catalog.current_database(),
        'CREATE'
      ) AS role_database_create,
      pg_catalog.has_database_privilege(
        CURRENT_USER,
        pg_catalog.current_database(),
        'TEMPORARY'
      ) AS role_database_temporary,
      pg_catalog.has_schema_privilege(
        CURRENT_USER,
        'public',
        'CREATE'
      ) AS role_public_schema_create,
      EXISTS (
        SELECT 1
        FROM protected_relations AS protected_relation
        WHERE protected_relation.relkind OPERATOR(pg_catalog.<>) 'S'
          AND (
            pg_catalog.has_table_privilege(
              CURRENT_USER,
              protected_relation.oid,
              'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
            )
            OR pg_catalog.has_any_column_privilege(
              CURRENT_USER,
              protected_relation.oid,
              'INSERT,UPDATE,REFERENCES'
            )
          )
      ) AS role_protected_relation_write,
      EXISTS (
        SELECT 1
        FROM protected_relations AS protected_relation
        WHERE protected_relation.relkind OPERATOR(pg_catalog.=) 'S'
          AND pg_catalog.has_sequence_privilege(
            CURRENT_USER,
            protected_relation.oid,
            'USAGE,UPDATE'
          )
      ) AS role_protected_sequence_write,
      direct_memberships.role_names AS role_direct_memberships
    FROM pg_catalog.pg_roles AS role
    CROSS JOIN current_database_row AS database_row
    CROSS JOIN direct_memberships
    CROSS JOIN LATERAL pg_catalog.pg_control_system()
      AS control_system
    CROSS JOIN LATERAL pg_catalog.pg_control_checkpoint()
      AS checkpoint
    WHERE role.rolname OPERATOR(pg_catalog.=)
          CURRENT_USER
  `,
  marker: `
    SELECT
      pg_catalog.count(*)::pg_catalog.text AS marker_count,
      pg_catalog.max(applied_at)::pg_catalog.text AS marker_applied_at
    FROM ONLY public.app_schema_migrations
    WHERE pg_catalog.convert_to(
            migration_key::pg_catalog.text,
            'UTF8'
          )
          OPERATOR(pg_catalog.=)
          pg_catalog.convert_to(
            $1::pg_catalog.text,
            'UTF8'
          )
  `,
  footprint: `
    SELECT
      ARRAY(
        SELECT pg_catalog.format(
                 '%s.%s',
                 relation.relname,
                 attribute.attname
               )::pg_catalog.text
        FROM pg_catalog.pg_attribute AS attribute
        JOIN pg_catalog.pg_class AS relation
          ON relation.oid OPERATOR(pg_catalog.=) attribute.attrelid
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND (
            (
              relation.relname OPERATOR(pg_catalog.=) 'accounts'
              AND attribute.attname OPERATOR(pg_catalog.=) ANY(
                ARRAY[
                  'account_identity_incarnation',
                  'account_link_generation'
                ]::pg_catalog.text[]
              )
            )
            OR (
              relation.relname OPERATOR(pg_catalog.=) 'users'
              AND attribute.attname OPERATOR(pg_catalog.=) ANY(
                ARRAY[
                  'volumetrica_identity_incarnation',
                  'volumetrica_identity_generation'
                ]::pg_catalog.text[]
              )
            )
          )
        ORDER BY relation.relname, attribute.attname
      ) AS columns,
      ARRAY(
        SELECT pg_catalog.format(
                 '%s.%s',
                 relation.relname,
                 installed_constraint.conname
               )::pg_catalog.text
        FROM pg_catalog.pg_constraint AS installed_constraint
        JOIN pg_catalog.pg_class AS relation
          ON relation.oid OPERATOR(pg_catalog.=)
             installed_constraint.conrelid
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND (
            (
              relation.relname OPERATOR(pg_catalog.=) 'accounts'
              AND installed_constraint.conname OPERATOR(pg_catalog.=) ANY(
                ARRAY[
                  'ck_accounts_identity_incarnation_positive',
                  'ck_accounts_link_generation_nonnegative'
                ]::pg_catalog.text[]
              )
            )
            OR (
              relation.relname OPERATOR(pg_catalog.=) 'users'
              AND installed_constraint.conname OPERATOR(pg_catalog.=) ANY(
                ARRAY[
                  'ck_users_volumetrica_identity_incarnation_positive',
                  'ck_users_volumetrica_identity_generation_nonnegative'
                ]::pg_catalog.text[]
              )
            )
          )
        ORDER BY relation.relname, installed_constraint.conname
      ) AS constraints,
      ARRAY(
        SELECT relation.relname::pg_catalog.text
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND relation.relkind OPERATOR(pg_catalog.=) 'r'
          AND relation.relname OPERATOR(pg_catalog.=) ANY(
                $1::pg_catalog.text[]
              )
        ORDER BY relation.relname
      ) AS relations,
      ARRAY(
        SELECT relation.relname::pg_catalog.text
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND relation.relkind OPERATOR(pg_catalog.=) 'S'
          AND relation.relname OPERATOR(pg_catalog.=) ANY(
                $2::pg_catalog.text[]
              )
        ORDER BY relation.relname
      ) AS sequences,
      ARRAY(
        SELECT routine.proname::pg_catalog.text
        FROM pg_catalog.pg_proc AS routine
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) routine.pronamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND routine.proname OPERATOR(pg_catalog.=) ANY(
                $3::pg_catalog.text[]
              )
        ORDER BY routine.proname
      ) AS functions,
      ARRAY(
        SELECT trigger.tgname::pg_catalog.text
        FROM pg_catalog.pg_trigger AS trigger
        JOIN pg_catalog.pg_class AS relation
          ON relation.oid OPERATOR(pg_catalog.=) trigger.tgrelid
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND NOT trigger.tgisinternal
          AND trigger.tgname OPERATOR(pg_catalog.=) ANY(
                $4::pg_catalog.text[]
              )
        ORDER BY trigger.tgname
      ) AS triggers,
      ARRAY(
        SELECT relation.relname::pg_catalog.text
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND relation.relkind OPERATOR(pg_catalog.=) 'i'
          AND relation.relname OPERATOR(pg_catalog.=) ANY(
                $5::pg_catalog.text[]
              )
        ORDER BY relation.relname
      ) AS indexes,
      ARRAY(
        SELECT pg_catalog.format(
                 '%s:%s',
                 relation.relname,
                 relation.relkind
               )::pg_catalog.text
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid OPERATOR(pg_catalog.=) relation.relnamespace
        WHERE namespace.nspname OPERATOR(pg_catalog.=) 'public'
          AND relation.relname OPERATOR(pg_catalog.=) ANY(
                $6::pg_catalog.text[]
              )
        ORDER BY relation.relname, relation.relkind
      ) AS reserved_class_objects
  `,
  data: `
    SELECT
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
      ) AS account_rows,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
      ) AS user_rows,
      pg_catalog.pg_total_relation_size(
        'public.accounts'::pg_catalog.regclass
      )::pg_catalog.text AS account_relation_bytes,
      pg_catalog.pg_total_relation_size(
        'public.users'::pg_catalog.regclass
      )::pg_catalog.text AS user_relation_bytes,
      pg_catalog.pg_database_size(
        pg_catalog.current_database()
      )::pg_catalog.text AS database_bytes,
      (
        SELECT pg_catalog.md5(
          COALESCE(
            pg_catalog.string_agg(
              pg_catalog.md5(
                (
                  pg_catalog.to_jsonb(account_row)
                  - ARRAY[
                      'account_identity_incarnation',
                      'account_link_generation'
                    ]::pg_catalog.text[]
                )::pg_catalog.text
              ),
              ''::pg_catalog.text
              ORDER BY account_row.id::pg_catalog.text
            ),
            ''::pg_catalog.text
          )
        )
        FROM ONLY public.accounts AS account_row
      ) AS account_raw_digest_md5,
      (
        SELECT pg_catalog.md5(
          COALESCE(
            pg_catalog.string_agg(
              pg_catalog.md5(
                (
                  pg_catalog.to_jsonb(user_row)
                  - ARRAY[
                      'volumetrica_identity_incarnation',
                      'volumetrica_identity_generation'
                    ]::pg_catalog.text[]
                )::pg_catalog.text
              ),
              ''::pg_catalog.text
              ORDER BY user_row.id::pg_catalog.text
            ),
            ''::pg_catalog.text
          )
        )
        FROM ONLY public.users AS user_row
      ) AS user_raw_digest_md5,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM (
          SELECT 1
          FROM ONLY public.accounts
          WHERE NULLIF(
                  pg_catalog.btrim(
                    volumetrica_account_id::pg_catalog.text
                  ),
                  ''::pg_catalog.text
                ) IS NOT NULL
          GROUP BY pg_catalog.lower(
            pg_catalog.btrim(
              volumetrica_account_id::pg_catalog.text
            )
            COLLATE pg_catalog."C"
          )
          HAVING pg_catalog.count(*) > 1
        ) AS duplicate_groups
      ) AS normalized_account_duplicate_groups,
      COALESCE(
        (
          SELECT pg_catalog.max(group_size)::pg_catalog.text
          FROM (
            SELECT pg_catalog.count(*) AS group_size
            FROM ONLY public.accounts
            WHERE NULLIF(
                    pg_catalog.btrim(
                      volumetrica_account_id::pg_catalog.text
                    ),
                    ''::pg_catalog.text
                  ) IS NOT NULL
            GROUP BY pg_catalog.lower(
              pg_catalog.btrim(
                volumetrica_account_id::pg_catalog.text
              )
              COLLATE pg_catalog."C"
            )
            HAVING pg_catalog.count(*) > 1
          ) AS duplicate_groups
        ),
        '0'::pg_catalog.text
      ) AS normalized_account_largest_group,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM (
          SELECT 1
          FROM ONLY public.users
          WHERE NULLIF(
                  pg_catalog.btrim(
                    volumetrica_user_id::pg_catalog.text
                  ),
                  ''::pg_catalog.text
                ) IS NOT NULL
          GROUP BY pg_catalog.lower(
            pg_catalog.btrim(
              volumetrica_user_id::pg_catalog.text
            )
            COLLATE pg_catalog."C"
          )
          HAVING pg_catalog.count(*) > 1
        ) AS duplicate_groups
      ) AS normalized_owner_duplicate_groups,
      COALESCE(
        (
          SELECT pg_catalog.max(group_size)::pg_catalog.text
          FROM (
            SELECT pg_catalog.count(*) AS group_size
            FROM ONLY public.users
            WHERE NULLIF(
                    pg_catalog.btrim(
                      volumetrica_user_id::pg_catalog.text
                    ),
                    ''::pg_catalog.text
                  ) IS NOT NULL
            GROUP BY pg_catalog.lower(
              pg_catalog.btrim(
                volumetrica_user_id::pg_catalog.text
              )
              COLLATE pg_catalog."C"
            )
            HAVING pg_catalog.count(*) > 1
          ) AS duplicate_groups
        ),
        '0'::pg_catalog.text
      ) AS normalized_owner_largest_group
  `,
  operations: `
    WITH captured_wal AS MATERIALIZED (
      SELECT pg_catalog.pg_current_wal_lsn() AS wal_lsn
    )
    SELECT
      pg_catalog.count(*) FILTER (
        WHERE activity.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
      )::pg_catalog.text AS other_sessions,
      pg_catalog.count(*) FILTER (
        WHERE activity.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
          AND activity.state IS DISTINCT FROM 'idle'
      )::pg_catalog.text AS other_active_sessions,
      pg_catalog.count(*) FILTER (
        WHERE activity.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
          AND activity.state LIKE 'idle in transaction%'
      )::pg_catalog.text AS other_idle_in_transaction_sessions,
      pg_catalog.count(*) FILTER (
        WHERE activity.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
          AND activity.xact_start
              OPERATOR(pg_catalog.<)
              pg_catalog.clock_timestamp()
                - pg_catalog.make_interval(secs => 30)
      )::pg_catalog.text AS long_transactions,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM pg_catalog.pg_prepared_xacts
        WHERE database OPERATOR(pg_catalog.=)
              pg_catalog.current_database()
      ) AS prepared_transactions,
      pg_catalog.count(*) FILTER (
        WHERE activity.pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
          AND activity.wait_event_type OPERATOR(pg_catalog.=) 'Lock'
      )::pg_catalog.text AS lock_waiters,
      (
        SELECT captured_wal.wal_lsn::pg_catalog.text
        FROM captured_wal
      ) AS wal_lsn,
      CASE
        WHEN $1::pg_catalog.text IS NULL THEN NULL
        ELSE pg_catalog.pg_wal_lsn_diff(
               (
                 SELECT captured_wal.wal_lsn
                 FROM captured_wal
               ),
               $1::pg_catalog.pg_lsn
             )::pg_catalog.text
      END AS wal_delta_bytes
    FROM pg_catalog.pg_stat_activity AS activity
    WHERE activity.datname OPERATOR(pg_catalog.=)
          pg_catalog.current_database()
  `,
  epochs: `
    SELECT
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
      ) AS account_rows,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
        WHERE account_identity_incarnation IS NULL
      ) AS account_null_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
        WHERE account_link_generation IS NULL
      ) AS account_null_generations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
        WHERE account_identity_incarnation <= 0
      ) AS account_nonpositive_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.accounts
        WHERE account_link_generation OPERATOR(pg_catalog.<>) 0
      ) AS account_nonzero_generations,
      (
        SELECT pg_catalog.count(
          DISTINCT account_identity_incarnation
        )::pg_catalog.text
        FROM ONLY public.accounts
      ) AS account_distinct_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
      ) AS user_rows,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
        WHERE volumetrica_identity_incarnation IS NULL
      ) AS user_null_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
        WHERE volumetrica_identity_generation IS NULL
      ) AS user_null_generations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
        WHERE volumetrica_identity_incarnation <= 0
      ) AS user_nonpositive_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.users
        WHERE volumetrica_identity_generation OPERATOR(pg_catalog.<>) 0
      ) AS user_nonzero_generations,
      (
        SELECT pg_catalog.count(
          DISTINCT volumetrica_identity_incarnation
        )::pg_catalog.text
        FROM ONLY public.users
      ) AS user_distinct_incarnations,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.provider_identity_incarnation_allocations
        WHERE identity_kind OPERATOR(pg_catalog.=) 'account'
      ) AS account_allocation_rows,
      (
        SELECT pg_catalog.count(*)::pg_catalog.text
        FROM ONLY public.provider_identity_incarnation_allocations
        WHERE identity_kind OPERATOR(pg_catalog.=) 'volumetrica_owner'
      ) AS owner_allocation_rows,
      COALESCE(
        (
          SELECT pg_catalog.max(incarnation)::pg_catalog.text
          FROM ONLY public.provider_identity_incarnation_allocations
          WHERE identity_kind OPERATOR(pg_catalog.=) 'account'
        ),
        '0'::pg_catalog.text
      ) AS account_allocation_high_water,
      COALESCE(
        (
          SELECT pg_catalog.max(incarnation)::pg_catalog.text
          FROM ONLY public.provider_identity_incarnation_allocations
          WHERE identity_kind OPERATOR(pg_catalog.=) 'volumetrica_owner'
        ),
        '0'::pg_catalog.text
      ) AS owner_allocation_high_water,
      account_sequence.last_value::pg_catalog.text AS account_sequence_last,
      account_sequence.is_called AS account_sequence_called,
      owner_sequence.last_value::pg_catalog.text AS owner_sequence_last,
      owner_sequence.is_called AS owner_sequence_called
    FROM public.account_identity_incarnation_seq AS account_sequence,
         public.volumetrica_identity_incarnation_seq AS owner_sequence
  `,
} as const

function fail(message: string): never {
  throw new Error(`account_link_identity_rehearsal_blocked: ${message}`)
}

function recordField(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (
    value == null
    || typeof value !== 'object'
    || Array.isArray(value)
  ) {
    fail(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function assertExactKeys(
  value: unknown,
  expectedKeys: readonly string[],
  label: string,
): Record<string, unknown> {
  const record = recordField(value, label)
  const actual = Object.keys(record).sort()
  const expected = [...expectedKeys].sort()
  if (!equalStringArrays(actual, expected)) {
    fail(`${label} keys are not exact`)
  }
  return record
}

function assertExactBoolean(
  value: unknown,
  expected: boolean,
  label: string,
): void {
  if (typeof value !== 'boolean' || value !== expected) {
    fail(`${label} must be exactly ${String(expected)}`)
  }
}

function textField(
  row: Record<string, unknown>,
  key: string,
): string {
  const value = row[key]
  if (typeof value !== 'string' || value.length === 0) {
    fail(`expected non-empty text field ${key}`)
  }
  return value
}

function nullableTextField(
  row: Record<string, unknown>,
  key: string,
): string | null {
  const value = row[key]
  if (value == null) return null
  if (typeof value !== 'string' || value.length === 0) {
    fail(`expected nullable text field ${key}`)
  }
  return value
}

function booleanField(
  row: Record<string, unknown>,
  key: string,
): boolean {
  const value = row[key]
  if (typeof value !== 'boolean') {
    fail(`expected boolean field ${key}`)
  }
  return value
}

function decimalField(
  row: Record<string, unknown>,
  key: string,
): string {
  const value = textField(row, key)
  if (!DECIMAL_PATTERN.test(value)) {
    fail(`expected unsigned decimal field ${key}`)
  }
  return value
}

function nullableDecimalField(
  row: Record<string, unknown>,
  key: string,
): string | null {
  const value = nullableTextField(row, key)
  if (value != null && !/^-?(?:0|[1-9][0-9]*)$/.test(value)) {
    fail(`expected nullable decimal field ${key}`)
  }
  return value
}

function textArrayField(
  row: Record<string, unknown>,
  key: string,
): string[] {
  const value = row[key]
  if (
    !Array.isArray(value)
    || value.some(entry => typeof entry !== 'string')
  ) {
    fail(`expected text-array field ${key}`)
  }
  return [...value].sort()
}

function oneRow(
  result: QueryResultLike,
  label: string,
): Record<string, unknown> {
  if (result.rows.length !== 1) {
    fail(`${label} must return exactly one row`)
  }
  return result.rows[0]
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function accountLinkIdentityRehearsalSourceFingerprint(
  source: AccountLinkIdentityRehearsalSource,
): string {
  return sha256([
    source.commitSha,
    source.treeSha,
    String(source.clean),
    String(source.comingSoonVerified),
    source.publicCeiling,
    source.permitPosture,
    String(source.permitCount),
    source.installCeiling,
    ...ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS.map(
      pathname => `${pathname}:${source.sourceDigestsSha256[pathname]}`,
    ),
  ].join('\u0000'))
}

function equalStringArrays(left: string[], right: string[]): boolean {
  return (
    left.length === right.length
    && left.every((value, index) => value === right[index])
  )
}

function assertRequest(
  request: AccountLinkIdentityRehearsalRequest,
): void {
  assertExactKeys(
    request.source,
    [
      'commitSha',
      'treeSha',
      'clean',
      'comingSoonVerified',
      'publicCeiling',
      'permitPosture',
      'permitCount',
      'installCeiling',
      'sourceDigestsSha256',
    ],
    'source evidence',
  )
  if (!REHEARSAL_ID_PATTERN.test(request.rehearsalId)) {
    fail('rehearsal id must be an alg-rehearsal-* identifier')
  }
  if (!DATABASE_PATTERN.test(request.expectedDatabase)) {
    fail('database must end in _identity_rehearsal')
  }
  if (!SHA1_PATTERN.test(request.source.commitSha)) {
    fail('source commit must be a lowercase 40-character SHA')
  }
  if (!SHA1_PATTERN.test(request.source.treeSha)) {
    fail('source tree must be a lowercase 40-character SHA')
  }
  if (
    request.expectedTargetFingerprint != null
    && !SHA256_PATTERN.test(request.expectedTargetFingerprint)
  ) {
    fail('expected target fingerprint must be a lowercase SHA-256')
  }
  if (
    request.phase !== 'identify'
    && request.expectedTargetFingerprint == null
  ) {
    fail('preflight and postflight require the identified target fingerprint')
  }
  if (
    request.preflightWalLsn != null
    && !LSN_PATTERN.test(request.preflightWalLsn)
  ) {
    fail('preflight WAL LSN is malformed')
  }
  if (
    request.phase !== 'postflight'
    && request.preflightWalLsn != null
  ) {
    fail('only postflight may compare a preflight WAL LSN')
  }
  if (
    request.preflightArtifactSha256 != null
    && !SHA256_PATTERN.test(request.preflightArtifactSha256)
  ) {
    fail('preflight artifact SHA-256 is malformed')
  }
  if (
    request.phase === 'postflight'
      ? request.preflightArtifactSha256 == null
      : request.preflightArtifactSha256 != null
  ) {
    fail('only postflight requires a preflight artifact SHA-256')
  }
  if (
    request.source.clean !== true
    || request.source.comingSoonVerified !== true
    || request.source.publicCeiling !== 'coming_soon'
    || request.source.permitPosture !== 'coming_soon'
    || request.source.permitCount !== 0
    || request.source.installCeiling !== 'disabled'
  ) {
    fail('source release and install gates are not closed')
  }
  const sourceDigests = assertExactKeys(
    request.source.sourceDigestsSha256,
    ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS,
    'source digest inventory',
  )
  const digestEntries = Object.entries(sourceDigests)
  if (
    digestEntries.some(
      ([name, digest]) =>
        !name
        || typeof digest !== 'string'
        || !SHA256_PATTERN.test(digest),
    )
  ) {
    fail('source digest inventory is missing or malformed')
  }
}

function assertTarget(
  target: AccountLinkIdentityTargetEvidence,
  request: AccountLinkIdentityRehearsalRequest,
): void {
  assertExactKeys(
    target,
    [
      'database',
      'databaseOid',
      'databaseUser',
      'serverVersionNum',
      'serverEncoding',
      'transactionReadOnly',
      'inRecovery',
      'targetFingerprintSha256',
      'clusterSystemIdentifierSha256',
      'serverAddressSha256',
      'serverPort',
      'timelineId',
      'role',
    ],
    'target evidence',
  )
  assertExactKeys(
    target.role,
    [
      'login',
      'superuser',
      'createDatabase',
      'createRole',
      'replication',
      'bypassRls',
      'pgMonitor',
      'pgReadAllData',
      'databaseOwner',
      'ownsProtectedRelation',
      'databaseCreate',
      'databaseTemporary',
      'publicSchemaCreate',
      'protectedRelationWrite',
      'protectedSequenceWrite',
      'directMemberships',
    ],
    'observer role evidence',
  )
  if (
    !SHA256_PATTERN.test(target.targetFingerprintSha256)
    || !SHA256_PATTERN.test(
      target.clusterSystemIdentifierSha256,
    )
    || !SHA256_PATTERN.test(target.serverAddressSha256)
    || !DECIMAL_PATTERN.test(target.databaseOid)
    || !DECIMAL_PATTERN.test(target.serverPort)
    || !DECIMAL_PATTERN.test(target.timelineId)
    || !target.databaseUser
  ) {
    fail('target identity fields are malformed')
  }
  if (target.database !== request.expectedDatabase) {
    fail(
      `connected database ${target.database} does not match `
      + request.expectedDatabase,
    )
  }
  if (
    Number.parseInt(target.serverVersionNum, 10) < 150000
    || !DECIMAL_PATTERN.test(target.serverVersionNum)
  ) {
    fail('PostgreSQL 15 or newer is required')
  }
  if (target.serverEncoding !== 'UTF8') {
    fail('target database encoding must be UTF8')
  }
  assertExactBoolean(
    target.transactionReadOnly,
    true,
    'observer transaction read-only evidence',
  )
  assertExactBoolean(
    target.inRecovery,
    false,
    'target recovery evidence',
  )
  for (const [name, expected] of Object.entries({
    login: true,
    superuser: false,
    createDatabase: false,
    createRole: false,
    replication: false,
    bypassRls: false,
    pgMonitor: true,
    pgReadAllData: true,
    databaseOwner: false,
    ownsProtectedRelation: false,
    databaseCreate: false,
    databaseTemporary: false,
    publicSchemaCreate: false,
    protectedRelationWrite: false,
    protectedSequenceWrite: false,
  })) {
    assertExactBoolean(
      target.role[name as keyof typeof target.role],
      expected,
      `observer role ${name}`,
    )
  }
  if (
    !Array.isArray(target.role.directMemberships)
    || !equalStringArrays(
      [...target.role.directMemberships],
      ['pg_monitor', 'pg_read_all_data'],
    )
  ) {
    fail(
      'observer role must have only the two required direct memberships',
    )
  }
  if (
    request.expectedTargetFingerprint != null
    && target.targetFingerprintSha256
      !== request.expectedTargetFingerprint
  ) {
    fail('identified target fingerprint does not match')
  }
}

function assertOperationsDrained(
  operations: AccountLinkIdentityOperationalEvidence,
): void {
  for (const [name, value] of Object.entries({
    otherSessions: operations.otherSessions,
    otherActiveSessions: operations.otherActiveSessions,
    otherIdleInTransactionSessions:
      operations.otherIdleInTransactionSessions,
    longTransactions: operations.longTransactions,
    preparedTransactions: operations.preparedTransactions,
    lockWaiters: operations.lockWaiters,
  })) {
    if (value !== '0') {
      fail(`maintenance drain is not clean: ${name}=${value}`)
    }
  }
}

function assertPreflight(
  markerCount: string,
  footprint: AccountLinkIdentityFootprintEvidence,
): void {
  if (markerCount !== '0') {
    fail('preflight requires the identity foundation marker to be absent')
  }
  for (const [kind, names] of Object.entries(footprint)) {
    if (names.length !== 0) {
      fail(`preflight found reserved ${kind}: ${names.join(', ')}`)
    }
  }
}

function assertPostflight(
  markerCount: string,
  footprint: AccountLinkIdentityFootprintEvidence,
  epochs: AccountLinkIdentityEpochEvidence,
): void {
  if (markerCount !== '1') {
    fail('postflight requires exactly one identity foundation marker')
  }
  const footprintKinds = Object.keys(EXPECTED_FOOTPRINT) as Array<
    keyof AccountLinkIdentityFootprintEvidence
  >
  for (const kind of footprintKinds) {
    if (
      !equalStringArrays(
        footprint[kind],
        EXPECTED_FOOTPRINT[kind],
      )
    ) {
      fail(`postflight ${kind} do not match the exact foundation`)
    }
  }
  for (const [name, value] of Object.entries({
    accountNullIncarnations: epochs.accountNullIncarnations,
    accountNullGenerations: epochs.accountNullGenerations,
    accountNonpositiveIncarnations:
      epochs.accountNonpositiveIncarnations,
    accountNonzeroGenerations: epochs.accountNonzeroGenerations,
    userNullIncarnations: epochs.userNullIncarnations,
    userNullGenerations: epochs.userNullGenerations,
    userNonpositiveIncarnations: epochs.userNonpositiveIncarnations,
    userNonzeroGenerations: epochs.userNonzeroGenerations,
  })) {
    if (value !== '0') {
      fail(`postflight epoch invariant failed: ${name}=${value}`)
    }
  }
  if (
    epochs.accountRows !== epochs.accountDistinctIncarnations
    || epochs.accountRows !== epochs.accountAllocationRows
  ) {
    fail('account incarnations and allocation ledger are not one-to-one')
  }
  if (
    epochs.userRows !== epochs.userDistinctIncarnations
    || epochs.userRows !== epochs.ownerAllocationRows
  ) {
    fail('owner incarnations and allocation ledger are not one-to-one')
  }
  for (const [label, values] of Object.entries({
    account: {
      rows: epochs.accountRows,
      highWater: epochs.accountAllocationHighWater,
      sequenceLast: epochs.accountSequenceLast,
      sequenceCalled: epochs.accountSequenceCalled,
    },
    owner: {
      rows: epochs.userRows,
      highWater: epochs.ownerAllocationHighWater,
      sequenceLast: epochs.ownerSequenceLast,
      sequenceCalled: epochs.ownerSequenceCalled,
    },
  })) {
    if (values.highWater !== values.rows) {
      fail(`${label} allocation high-water is not a fresh exact backfill`)
    }
    if (values.rows === '0') {
      if (
        values.sequenceCalled !== false
        || values.sequenceLast !== '1'
      ) {
        fail(`${label} empty backfill sequence is not pristine`)
      }
    } else if (
      values.sequenceCalled !== true
      || values.sequenceLast !== values.highWater
    ) {
      fail(`${label} sequence is not the exact fresh backfill high-water`)
    }
  }
}

function targetEvidence(
  row: Record<string, unknown>,
): AccountLinkIdentityTargetEvidence {
  const database = textField(row, 'database_name')
  const databaseOid = decimalField(row, 'database_oid')
  const databaseUser = textField(row, 'database_user')
  const serverVersionNum = textField(row, 'server_version_num')
  const serverEncoding = textField(row, 'server_encoding')
  const transactionReadOnly =
    textField(row, 'transaction_read_only') === 'on'
  const inRecovery = booleanField(row, 'in_recovery')
  const serverAddress = textField(row, 'server_address')
  const serverPort = textField(row, 'server_port')
  const clusterSystemIdentifier = textField(
    row,
    'cluster_system_identifier',
  )
  const timelineId = decimalField(row, 'timeline_id')
  const directMemberships = textArrayField(
    row,
    'role_direct_memberships',
  )
  const targetFingerprintSha256 = sha256([
    database,
    databaseOid,
    databaseUser,
    serverAddress,
    serverPort,
    serverVersionNum,
    serverEncoding,
    clusterSystemIdentifier,
    timelineId,
  ].join('\u0000'))

  return {
    database,
    databaseOid,
    databaseUser,
    serverVersionNum,
    serverEncoding,
    transactionReadOnly: transactionReadOnly as true,
    inRecovery: inRecovery as false,
    targetFingerprintSha256,
    clusterSystemIdentifierSha256:
      sha256(clusterSystemIdentifier),
    serverAddressSha256: sha256(serverAddress),
    serverPort,
    timelineId,
    role: {
      login: booleanField(row, 'role_login') as true,
      superuser: booleanField(row, 'role_superuser') as false,
      createDatabase: booleanField(
        row,
        'role_create_database',
      ) as false,
      createRole: booleanField(row, 'role_create_role') as false,
      replication: booleanField(
        row,
        'role_replication',
      ) as false,
      bypassRls: booleanField(row, 'role_bypass_rls') as false,
      pgMonitor: booleanField(row, 'role_pg_monitor') as true,
      pgReadAllData: booleanField(
        row,
        'role_pg_read_all_data',
      ) as true,
      databaseOwner: booleanField(
        row,
        'role_database_owner',
      ) as false,
      ownsProtectedRelation: booleanField(
        row,
        'role_owns_protected_relation',
      ) as false,
      databaseCreate: booleanField(
        row,
        'role_database_create',
      ) as false,
      databaseTemporary: booleanField(
        row,
        'role_database_temporary',
      ) as false,
      publicSchemaCreate: booleanField(
        row,
        'role_public_schema_create',
      ) as false,
      protectedRelationWrite: booleanField(
        row,
        'role_protected_relation_write',
      ) as false,
      protectedSequenceWrite: booleanField(
        row,
        'role_protected_sequence_write',
      ) as false,
      directMemberships:
        directMemberships as ['pg_monitor', 'pg_read_all_data'],
    },
  }
}

function footprintEvidence(
  row: Record<string, unknown>,
): AccountLinkIdentityFootprintEvidence {
  return {
    columns: textArrayField(row, 'columns'),
    constraints: textArrayField(row, 'constraints'),
    relations: textArrayField(row, 'relations'),
    sequences: textArrayField(row, 'sequences'),
    functions: textArrayField(row, 'functions'),
    triggers: textArrayField(row, 'triggers'),
    indexes: textArrayField(row, 'indexes'),
    reservedClassObjects: textArrayField(
      row,
      'reserved_class_objects',
    ),
  }
}

function dataEvidence(
  row: Record<string, unknown>,
): AccountLinkIdentityDataEvidence {
  const accountDigest = textField(row, 'account_raw_digest_md5')
  const userDigest = textField(row, 'user_raw_digest_md5')
  if (
    !/^[a-f0-9]{32}$/.test(accountDigest)
    || !/^[a-f0-9]{32}$/.test(userDigest)
  ) {
    fail('raw-data digest is malformed')
  }
  return {
    accountRows: decimalField(row, 'account_rows'),
    userRows: decimalField(row, 'user_rows'),
    accountRelationBytes: decimalField(
      row,
      'account_relation_bytes',
    ),
    userRelationBytes: decimalField(row, 'user_relation_bytes'),
    databaseBytes: decimalField(row, 'database_bytes'),
    accountRawDigestMd5: accountDigest,
    userRawDigestMd5: userDigest,
    normalizedAccountDuplicateGroups: decimalField(
      row,
      'normalized_account_duplicate_groups',
    ),
    normalizedAccountLargestGroup: decimalField(
      row,
      'normalized_account_largest_group',
    ),
    normalizedOwnerDuplicateGroups: decimalField(
      row,
      'normalized_owner_duplicate_groups',
    ),
    normalizedOwnerLargestGroup: decimalField(
      row,
      'normalized_owner_largest_group',
    ),
  }
}

function operationalEvidence(
  row: Record<string, unknown>,
): AccountLinkIdentityOperationalEvidence {
  const walLsn = textField(row, 'wal_lsn')
  if (!LSN_PATTERN.test(walLsn)) {
    fail('WAL LSN is malformed')
  }
  return {
    otherSessions: decimalField(row, 'other_sessions'),
    otherActiveSessions: decimalField(
      row,
      'other_active_sessions',
    ),
    otherIdleInTransactionSessions: decimalField(
      row,
      'other_idle_in_transaction_sessions',
    ),
    longTransactions: decimalField(row, 'long_transactions'),
    preparedTransactions: decimalField(
      row,
      'prepared_transactions',
    ),
    lockWaiters: decimalField(row, 'lock_waiters'),
    walLsn,
    walDeltaBytes: nullableDecimalField(row, 'wal_delta_bytes'),
  }
}

function epochEvidence(
  row: Record<string, unknown>,
): AccountLinkIdentityEpochEvidence {
  return {
    accountRows: decimalField(row, 'account_rows'),
    accountNullIncarnations: decimalField(
      row,
      'account_null_incarnations',
    ),
    accountNullGenerations: decimalField(
      row,
      'account_null_generations',
    ),
    accountNonpositiveIncarnations: decimalField(
      row,
      'account_nonpositive_incarnations',
    ),
    accountNonzeroGenerations: decimalField(
      row,
      'account_nonzero_generations',
    ),
    accountDistinctIncarnations: decimalField(
      row,
      'account_distinct_incarnations',
    ),
    userRows: decimalField(row, 'user_rows'),
    userNullIncarnations: decimalField(
      row,
      'user_null_incarnations',
    ),
    userNullGenerations: decimalField(
      row,
      'user_null_generations',
    ),
    userNonpositiveIncarnations: decimalField(
      row,
      'user_nonpositive_incarnations',
    ),
    userNonzeroGenerations: decimalField(
      row,
      'user_nonzero_generations',
    ),
    userDistinctIncarnations: decimalField(
      row,
      'user_distinct_incarnations',
    ),
    accountAllocationRows: decimalField(
      row,
      'account_allocation_rows',
    ),
    ownerAllocationRows: decimalField(
      row,
      'owner_allocation_rows',
    ),
    accountAllocationHighWater: decimalField(
      row,
      'account_allocation_high_water',
    ),
    ownerAllocationHighWater: decimalField(
      row,
      'owner_allocation_high_water',
    ),
    accountSequenceLast: decimalField(
      row,
      'account_sequence_last',
    ),
    accountSequenceCalled: booleanField(
      row,
      'account_sequence_called',
    ),
    ownerSequenceLast: decimalField(row, 'owner_sequence_last'),
    ownerSequenceCalled: booleanField(
      row,
      'owner_sequence_called',
    ),
  }
}

export async function captureAccountLinkIdentityRehearsalSnapshot(
  client: AccountLinkIdentityRehearsalClient,
  request: AccountLinkIdentityRehearsalRequest,
): Promise<AccountLinkIdentityRehearsalSnapshot> {
  assertRequest(request)
  let transactionOpen = false
  try {
    await client.query(CONTROL_SQL.begin)
    transactionOpen = true
    await client.query(CONTROL_SQL.setSearchPath)
    await client.query(CONTROL_SQL.setStatementTimeout)
    await client.query(CONTROL_SQL.setLockTimeout)
    await client.query(CONTROL_SQL.setIdleTimeout)

    const targetRow = oneRow(
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.target,
      ),
      'target identity',
    )
    const target = targetEvidence(targetRow)
    assertTarget(target, request)
    const capturedAt = textField(targetRow, 'captured_at')

    if (request.phase === 'identify') {
      await client.query(CONTROL_SQL.commit)
      transactionOpen = false
      return {
        schemaVersion:
          ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION,
        phase: request.phase,
        rehearsalId: request.rehearsalId,
        capturedAt,
        source: request.source,
        migrationKey: ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
        preflightArtifactSha256: null,
        target,
        markerCount: null,
        markerAppliedAt: null,
        catalogAssertionsPassed: null,
        footprint: null,
        data: null,
        operations: null,
        epochs: null,
      }
    }

    await client.query(
      ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES
        .appSchemaCatalogAssertions,
    )
    const markerRow = oneRow(
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.marker,
        [ACCOUNT_LINK_IDENTITY_MIGRATION_KEY],
      ),
      'migration marker',
    )
    const markerCount = decimalField(markerRow, 'marker_count')
    const markerAppliedAt = nullableTextField(
      markerRow,
      'marker_applied_at',
    )
    const footprint = footprintEvidence(oneRow(
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.footprint,
        [
          [ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.allocationTable],
          [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences],
          [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions],
          [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers],
          [...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes],
          [
            ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.allocationTable,
            ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences,
            ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes,
            'provider_identity_incarnation_allocations_pkey',
          ],
        ],
      ),
      'identity footprint',
    ))
    const data = dataEvidence(oneRow(
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.data,
      ),
      'identity data',
    ))
    const operations = operationalEvidence(oneRow(
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.operations,
        [request.preflightWalLsn ?? null],
      ),
      'operational state',
    ))
    assertOperationsDrained(operations)

    let epochs: AccountLinkIdentityEpochEvidence | null = null
    if (request.phase === 'preflight') {
      assertPreflight(markerCount, footprint)
    } else {
      if (markerCount !== '1') {
        fail(
          'postflight refuses catalog inspection without exactly one marker',
        )
      }
      await client.query(
        ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES
          .identityCatalogAssertions,
      )
      epochs = epochEvidence(oneRow(
        await client.query(
          ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.epochs,
        ),
        'identity epochs',
      ))
      assertPostflight(markerCount, footprint, epochs)
    }

    await client.query(CONTROL_SQL.commit)
    transactionOpen = false
    return {
      schemaVersion:
        ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION,
      phase: request.phase,
      rehearsalId: request.rehearsalId,
      capturedAt,
      source: request.source,
      migrationKey: ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
      preflightArtifactSha256:
        request.preflightArtifactSha256 ?? null,
      target,
      markerCount,
      markerAppliedAt,
      catalogAssertionsPassed: request.phase === 'postflight',
      footprint,
      data,
      operations,
      epochs,
    }
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query(CONTROL_SQL.rollback)
      } catch {

      }
    }
    throw error
  }
}

function parseSnapshot(
  value: unknown,
  expectedPhase: 'preflight' | 'postflight',
): AccountLinkIdentityRehearsalSnapshot {
  const snapshot = assertExactKeys(
    value,
    [
      'schemaVersion',
      'phase',
      'rehearsalId',
      'capturedAt',
      'source',
      'migrationKey',
      'preflightArtifactSha256',
      'target',
      'markerCount',
      'markerAppliedAt',
      'catalogAssertionsPassed',
      'footprint',
      'data',
      'operations',
      'epochs',
    ],
    `${expectedPhase} evidence`,
  ) as unknown as Partial<AccountLinkIdentityRehearsalSnapshot>
  if (
    snapshot.schemaVersion
      !== ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION
    || snapshot.phase !== expectedPhase
    || typeof snapshot.rehearsalId !== 'string'
    || typeof snapshot.capturedAt !== 'string'
    || snapshot.target == null
    || snapshot.data == null
    || snapshot.operations == null
    || snapshot.footprint == null
    || snapshot.source == null
  ) {
    fail(`${expectedPhase} evidence shape is incomplete`)
  }
  const parsed = snapshot as AccountLinkIdentityRehearsalSnapshot
  assertExactKeys(
    parsed.target,
    [
      'database',
      'databaseOid',
      'databaseUser',
      'serverVersionNum',
      'serverEncoding',
      'transactionReadOnly',
      'inRecovery',
      'targetFingerprintSha256',
      'clusterSystemIdentifierSha256',
      'serverAddressSha256',
      'serverPort',
      'timelineId',
      'role',
    ],
    `${expectedPhase} target`,
  )
  assertExactKeys(
    parsed.footprint,
    [
      'columns',
      'constraints',
      'relations',
      'sequences',
      'functions',
      'triggers',
      'indexes',
      'reservedClassObjects',
    ],
    `${expectedPhase} footprint`,
  )
  assertExactKeys(
    parsed.data,
    [
      'accountRows',
      'userRows',
      'accountRelationBytes',
      'userRelationBytes',
      'databaseBytes',
      'accountRawDigestMd5',
      'userRawDigestMd5',
      'normalizedAccountDuplicateGroups',
      'normalizedAccountLargestGroup',
      'normalizedOwnerDuplicateGroups',
      'normalizedOwnerLargestGroup',
    ],
    `${expectedPhase} data`,
  )
  assertExactKeys(
    parsed.operations,
    [
      'otherSessions',
      'otherActiveSessions',
      'otherIdleInTransactionSessions',
      'longTransactions',
      'preparedTransactions',
      'lockWaiters',
      'walLsn',
      'walDeltaBytes',
    ],
    `${expectedPhase} operations`,
  )
  if (
    parsed.migrationKey !== ACCOUNT_LINK_IDENTITY_MIGRATION_KEY
    || !REHEARSAL_ID_PATTERN.test(parsed.rehearsalId)
    || Number.isNaN(Date.parse(parsed.capturedAt))
  ) {
    fail(`${expectedPhase} evidence identity is invalid`)
  }
  assertRequest({
    phase: expectedPhase,
    rehearsalId: parsed.rehearsalId,
    expectedDatabase: parsed.target.database,
    expectedTargetFingerprint:
      parsed.target.targetFingerprintSha256,
    preflightWalLsn: expectedPhase === 'postflight'
      ? parsed.operations.walLsn
      : undefined,
    preflightArtifactSha256: expectedPhase === 'postflight'
      ? parsed.preflightArtifactSha256 ?? undefined
      : undefined,
    source: parsed.source,
  })
  assertTarget(parsed.target, {
    phase: expectedPhase,
    rehearsalId: parsed.rehearsalId,
    expectedDatabase: parsed.target.database,
    expectedTargetFingerprint:
      parsed.target.targetFingerprintSha256,
    preflightWalLsn: expectedPhase === 'postflight'
      ? parsed.operations.walLsn
      : undefined,
    preflightArtifactSha256: expectedPhase === 'postflight'
      ? parsed.preflightArtifactSha256 ?? undefined
      : undefined,
    source: parsed.source,
  })
  for (const [kind, names] of Object.entries(parsed.footprint)) {
    if (
      !Array.isArray(names)
      || names.some(name => typeof name !== 'string')
    ) {
      fail(`${expectedPhase} footprint ${kind} is malformed`)
    }
  }
  for (const [name, field] of Object.entries({
    accountRows: parsed.data.accountRows,
    userRows: parsed.data.userRows,
    accountRelationBytes: parsed.data.accountRelationBytes,
    userRelationBytes: parsed.data.userRelationBytes,
    databaseBytes: parsed.data.databaseBytes,
    normalizedAccountDuplicateGroups:
      parsed.data.normalizedAccountDuplicateGroups,
    normalizedAccountLargestGroup:
      parsed.data.normalizedAccountLargestGroup,
    normalizedOwnerDuplicateGroups:
      parsed.data.normalizedOwnerDuplicateGroups,
    normalizedOwnerLargestGroup:
      parsed.data.normalizedOwnerLargestGroup,
    otherSessions: parsed.operations.otherSessions,
    otherActiveSessions: parsed.operations.otherActiveSessions,
    otherIdleInTransactionSessions:
      parsed.operations.otherIdleInTransactionSessions,
    longTransactions: parsed.operations.longTransactions,
    preparedTransactions: parsed.operations.preparedTransactions,
    lockWaiters: parsed.operations.lockWaiters,
  })) {
    if (typeof field !== 'string' || !DECIMAL_PATTERN.test(field)) {
      fail(`${expectedPhase} decimal field ${name} is malformed`)
    }
  }
  if (
    !/^[a-f0-9]{32}$/.test(parsed.data.accountRawDigestMd5)
    || !/^[a-f0-9]{32}$/.test(parsed.data.userRawDigestMd5)
    || !LSN_PATTERN.test(parsed.operations.walLsn)
  ) {
    fail(`${expectedPhase} digest or WAL evidence is malformed`)
  }
  if (
    parsed.operations.walDeltaBytes != null
    && !/^-?(?:0|[1-9][0-9]*)$/.test(
      parsed.operations.walDeltaBytes,
    )
  ) {
    fail(`${expectedPhase} WAL delta is malformed`)
  }
  if (
    expectedPhase === 'preflight'
    && (
      parsed.markerCount !== '0'
      || parsed.markerAppliedAt !== null
      || parsed.catalogAssertionsPassed !== false
      || parsed.preflightArtifactSha256 !== null
      || parsed.epochs !== null
      || parsed.operations.walDeltaBytes !== null
    )
  ) {
    fail('preflight evidence carries postflight state')
  }
  if (
    expectedPhase === 'postflight'
    && (
      parsed.markerCount !== '1'
      || typeof parsed.markerAppliedAt !== 'string'
      || Number.isNaN(Date.parse(parsed.markerAppliedAt))
      || parsed.catalogAssertionsPassed !== true
      || typeof parsed.preflightArtifactSha256 !== 'string'
      || !SHA256_PATTERN.test(parsed.preflightArtifactSha256)
      || parsed.epochs == null
      || parsed.operations.walDeltaBytes == null
    )
  ) {
    fail('postflight evidence is incomplete')
  }
  if (parsed.epochs != null) {
    assertExactKeys(
      parsed.epochs,
      [
        'accountRows',
        'accountNullIncarnations',
        'accountNullGenerations',
        'accountNonpositiveIncarnations',
        'accountNonzeroGenerations',
        'accountDistinctIncarnations',
        'userRows',
        'userNullIncarnations',
        'userNullGenerations',
        'userNonpositiveIncarnations',
        'userNonzeroGenerations',
        'userDistinctIncarnations',
        'accountAllocationRows',
        'ownerAllocationRows',
        'accountAllocationHighWater',
        'ownerAllocationHighWater',
        'accountSequenceLast',
        'accountSequenceCalled',
        'ownerSequenceLast',
        'ownerSequenceCalled',
      ],
      'postflight epoch evidence',
    )
    if (
      typeof parsed.epochs.accountSequenceCalled !== 'boolean'
      || typeof parsed.epochs.ownerSequenceCalled !== 'boolean'
    ) {
      fail('postflight sequence called evidence must be boolean')
    }
    for (const [name, field] of Object.entries({
      accountRows: parsed.epochs.accountRows,
      accountNullIncarnations:
        parsed.epochs.accountNullIncarnations,
      accountNullGenerations: parsed.epochs.accountNullGenerations,
      accountNonpositiveIncarnations:
        parsed.epochs.accountNonpositiveIncarnations,
      accountNonzeroGenerations:
        parsed.epochs.accountNonzeroGenerations,
      accountDistinctIncarnations:
        parsed.epochs.accountDistinctIncarnations,
      userRows: parsed.epochs.userRows,
      userNullIncarnations: parsed.epochs.userNullIncarnations,
      userNullGenerations: parsed.epochs.userNullGenerations,
      userNonpositiveIncarnations:
        parsed.epochs.userNonpositiveIncarnations,
      userNonzeroGenerations:
        parsed.epochs.userNonzeroGenerations,
      userDistinctIncarnations:
        parsed.epochs.userDistinctIncarnations,
      accountAllocationRows: parsed.epochs.accountAllocationRows,
      ownerAllocationRows: parsed.epochs.ownerAllocationRows,
      accountAllocationHighWater:
        parsed.epochs.accountAllocationHighWater,
      ownerAllocationHighWater:
        parsed.epochs.ownerAllocationHighWater,
      accountSequenceLast: parsed.epochs.accountSequenceLast,
      ownerSequenceLast: parsed.epochs.ownerSequenceLast,
    })) {
      if (typeof field !== 'string' || !DECIMAL_PATTERN.test(field)) {
        fail(`postflight epoch field ${name} is malformed`)
      }
    }
  }
  return parsed
}

function lsnToBigInt(value: string): bigint {
  if (!LSN_PATTERN.test(value)) {
    fail('WAL LSN is malformed')
  }
  const [high, low] = value.split('/')
  return (BigInt(`0x${high}`) << 32n) + BigInt(`0x${low}`)
}

export function validateAccountLinkIdentityPreflightSnapshot(
  value: unknown,
): AccountLinkIdentityRehearsalSnapshot {
  const snapshot = parseSnapshot(value, 'preflight')
  assertPreflight(snapshot.markerCount!, snapshot.footprint!)
  assertOperationsDrained(snapshot.operations!)
  return snapshot
}

export function validateAccountLinkIdentityPostflightSnapshot(
  value: unknown,
): AccountLinkIdentityRehearsalSnapshot {
  const snapshot = parseSnapshot(value, 'postflight')
  assertPostflight(
    snapshot.markerCount!,
    snapshot.footprint!,
    snapshot.epochs!,
  )
  assertOperationsDrained(snapshot.operations!)
  return snapshot
}

export interface AccountLinkIdentityRehearsalComparison {
  schemaVersion: typeof ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION
  decision: 'evidence_complete_not_production_activation_authority'
  rehearsalId: string
  preflightSourceSha: string
  postflightSourceSha: string
  sourceFingerprintSha256: string
  targetFingerprintSha256: string
  migrationKey: typeof ACCOUNT_LINK_IDENTITY_MIGRATION_KEY
  accountRows: string
  userRows: string
  walDeltaBytes: string
  databaseGrowthBytes: string
  accountRelationGrowthBytes: string
  userRelationGrowthBytes: string
}

export function compareAccountLinkIdentityRehearsalSnapshots(
  preflightValue: unknown,
  postflightValue: unknown,
): AccountLinkIdentityRehearsalComparison {
  const preflight = validateAccountLinkIdentityPreflightSnapshot(
    preflightValue,
  )
  const postflight = validateAccountLinkIdentityPostflightSnapshot(
    postflightValue,
  )
  if (preflight.rehearsalId !== postflight.rehearsalId) {
    fail('preflight and postflight rehearsal ids differ')
  }
  const preflightSourceFingerprint =
    accountLinkIdentityRehearsalSourceFingerprint(preflight.source)
  const postflightSourceFingerprint =
    accountLinkIdentityRehearsalSourceFingerprint(postflight.source)
  if (preflightSourceFingerprint !== postflightSourceFingerprint) {
    fail('preflight and postflight source identities differ')
  }
  if (
    preflight.target.targetFingerprintSha256
      !== postflight.target.targetFingerprintSha256
    || preflight.target.database !== postflight.target.database
    || preflight.target.serverVersionNum
      !== postflight.target.serverVersionNum
    || preflight.target.serverEncoding
      !== postflight.target.serverEncoding
  ) {
    fail('preflight and postflight target identities differ')
  }
  if (
    preflight.source.comingSoonVerified !== true
    || postflight.source.comingSoonVerified !== true
    || preflight.source.installCeiling !== 'disabled'
    || postflight.source.installCeiling !== 'disabled'
  ) {
    fail('both evidence captures must come from closed source posture')
  }
  const preflightAt = Date.parse(preflight.capturedAt)
  const markerAppliedAt = Date.parse(postflight.markerAppliedAt!)
  const postflightAt = Date.parse(postflight.capturedAt)
  if (
    postflightAt < preflightAt
    || markerAppliedAt < preflightAt
    || markerAppliedAt > postflightAt
  ) {
    fail('marker timestamp is outside the observed rehearsal window')
  }
  if (
    preflight.data!.accountRows !== postflight.data!.accountRows
    || preflight.data!.userRows !== postflight.data!.userRows
  ) {
    fail('account or user row count changed while traffic was drained')
  }
  if (
    preflight.data!.accountRawDigestMd5
      !== postflight.data!.accountRawDigestMd5
    || preflight.data!.userRawDigestMd5
      !== postflight.data!.userRawDigestMd5
  ) {
    fail('pre-existing account or user data changed')
  }
  if (
    preflight.data!.normalizedAccountDuplicateGroups
      !== postflight.data!.normalizedAccountDuplicateGroups
    || preflight.data!.normalizedAccountLargestGroup
      !== postflight.data!.normalizedAccountLargestGroup
    || preflight.data!.normalizedOwnerDuplicateGroups
      !== postflight.data!.normalizedOwnerDuplicateGroups
    || preflight.data!.normalizedOwnerLargestGroup
      !== postflight.data!.normalizedOwnerLargestGroup
  ) {
    fail('normalized duplicate inventory changed')
  }
  const walDeltaBytes = postflight.operations!.walDeltaBytes
  if (walDeltaBytes == null || BigInt(walDeltaBytes) <= 0n) {
    fail('postflight WAL delta is missing or nonpositive')
  }
  const calculatedWalDelta =
    lsnToBigInt(postflight.operations!.walLsn)
    - lsnToBigInt(preflight.operations!.walLsn)
  if (calculatedWalDelta !== BigInt(walDeltaBytes)) {
    fail('postflight WAL delta does not match the captured LSNs')
  }
  if (
    postflight.epochs!.accountRows !== preflight.data!.accountRows
    || postflight.epochs!.userRows !== preflight.data!.userRows
  ) {
    fail('postflight epoch census does not match frozen preflight rows')
  }

  const databaseGrowth =
    BigInt(postflight.data!.databaseBytes)
    - BigInt(preflight.data!.databaseBytes)
  const accountRelationGrowth =
    BigInt(postflight.data!.accountRelationBytes)
    - BigInt(preflight.data!.accountRelationBytes)
  const userRelationGrowth =
    BigInt(postflight.data!.userRelationBytes)
    - BigInt(preflight.data!.userRelationBytes)
  if (
    databaseGrowth < 0n
    || accountRelationGrowth < 0n
    || userRelationGrowth < 0n
  ) {
    fail('rehearsal storage evidence unexpectedly shrank')
  }

  return {
    schemaVersion:
      ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION,
    decision: 'evidence_complete_not_production_activation_authority',
    rehearsalId: preflight.rehearsalId,
    preflightSourceSha: preflight.source.commitSha,
    postflightSourceSha: postflight.source.commitSha,
    sourceFingerprintSha256: preflightSourceFingerprint,
    targetFingerprintSha256:
      preflight.target.targetFingerprintSha256,
    migrationKey: ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
    accountRows: preflight.data!.accountRows,
    userRows: preflight.data!.userRows,
    walDeltaBytes,
    databaseGrowthBytes: databaseGrowth.toString(),
    accountRelationGrowthBytes: accountRelationGrowth.toString(),
    userRelationGrowthBytes: userRelationGrowth.toString(),
  }
}
