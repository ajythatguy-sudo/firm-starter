import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import {
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES,
} from '@/lib/account-link-generation-schema'
import {
  parseAccountLinkIdentityObserverArgs,
  resolveAccountLinkIdentityRehearsalTarget,
} from '../../scripts/tradesea/account-link-identity-rehearsal-observer'
import {
  ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION,
  ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES,
  ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS,
  accountLinkIdentityRehearsalSourceFingerprint,
  captureAccountLinkIdentityRehearsalSnapshot,
  compareAccountLinkIdentityRehearsalSnapshots,
  type AccountLinkIdentityRehearsalSnapshot,
  type AccountLinkIdentityRehearsalSource,
} from '../../scripts/tradesea/account-link-identity-rehearsal-snapshot'

const source: AccountLinkIdentityRehearsalSource = {
  commitSha: 'a'.repeat(40),
  treeSha: 'b'.repeat(40),
  clean: true,
  comingSoonVerified: true,
  publicCeiling: 'coming_soon',
  permitPosture: 'coming_soon',
  permitCount: 0,
  installCeiling: 'disabled',
  sourceDigestsSha256: Object.fromEntries(
    ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS.map(
      pathname => [pathname, 'c'.repeat(64)],
    ),
  ),
}

const target = {
  database: 'pilot_clone_identity_rehearsal',
  databaseOid: '16400',
  databaseUser: 'identity_observer',
  serverVersionNum: '170010',
  serverEncoding: 'UTF8',
  transactionReadOnly: true as const,
  inRecovery: false as const,
  targetFingerprintSha256: 'd'.repeat(64),
  clusterSystemIdentifierSha256: 'f'.repeat(64),
  serverAddressSha256: 'e'.repeat(64),
  serverPort: '5432',
  timelineId: '1',
  role: {
    login: true as const,
    superuser: false as const,
    createDatabase: false as const,
    createRole: false as const,
    replication: false as const,
    bypassRls: false as const,
    pgMonitor: true as const,
    pgReadAllData: true as const,
    databaseOwner: false as const,
    ownsProtectedRelation: false as const,
    databaseCreate: false as const,
    databaseTemporary: false as const,
    publicSchemaCreate: false as const,
    protectedRelationWrite: false as const,
    protectedSequenceWrite: false as const,
    directMemberships: [
      'pg_monitor',
      'pg_read_all_data',
    ] as ['pg_monitor', 'pg_read_all_data'],
  },
}

const drained = {
  otherSessions: '0',
  otherActiveSessions: '0',
  otherIdleInTransactionSessions: '0',
  longTransactions: '0',
  preparedTransactions: '0',
  lockWaiters: '0',
  walLsn: '0/100',
  walDeltaBytes: null,
}

const preflight: AccountLinkIdentityRehearsalSnapshot = {
  schemaVersion: ACCOUNT_LINK_IDENTITY_REHEARSAL_EVIDENCE_VERSION,
  phase: 'preflight',
  rehearsalId: 'alg-rehearsal-unit-0001',
  capturedAt: '2026-08-01 17:00:00+00',
  source,
  migrationKey: ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  preflightArtifactSha256: null,
  target,
  markerCount: '0',
  markerAppliedAt: null,
  catalogAssertionsPassed: false,
  footprint: {
    columns: [],
    constraints: [],
    relations: [],
    sequences: [],
    functions: [],
    triggers: [],
    indexes: [],
    reservedClassObjects: [],
  },
  data: {
    accountRows: '2',
    userRows: '1',
    accountRelationBytes: '1000',
    userRelationBytes: '800',
    databaseBytes: '10000',
    accountRawDigestMd5: '1'.repeat(32),
    userRawDigestMd5: '2'.repeat(32),
    normalizedAccountDuplicateGroups: '0',
    normalizedAccountLargestGroup: '0',
    normalizedOwnerDuplicateGroups: '0',
    normalizedOwnerLargestGroup: '0',
  },
  operations: drained,
  epochs: null,
}

const postflight: AccountLinkIdentityRehearsalSnapshot = {
  ...preflight,
  phase: 'postflight',
  capturedAt: '2026-08-01 17:01:00+00',
  markerCount: '1',
  markerAppliedAt: '2026-08-01 17:00:30+00',
  preflightArtifactSha256: '9'.repeat(64),
  catalogAssertionsPassed: true,
  footprint: {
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
    sequences: [
      ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.sequences,
    ].sort(),
    functions: [
      ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.functions,
    ].sort(),
    triggers: [
      ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.triggers,
    ].sort(),
    indexes: [
      ...ACCOUNT_LINK_IDENTITY_OBJECT_NAMES.indexes,
    ].sort(),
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
  },
  data: {
    ...preflight.data!,
    accountRelationBytes: '1200',
    userRelationBytes: '900',
    databaseBytes: '12000',
  },
  operations: {
    ...drained,
    walLsn: '0/1100',
    walDeltaBytes: '4096',
  },
  epochs: {
    accountRows: '2',
    accountNullIncarnations: '0',
    accountNullGenerations: '0',
    accountNonpositiveIncarnations: '0',
    accountNonzeroGenerations: '0',
    accountDistinctIncarnations: '2',
    userRows: '1',
    userNullIncarnations: '0',
    userNullGenerations: '0',
    userNonpositiveIncarnations: '0',
    userNonzeroGenerations: '0',
    userDistinctIncarnations: '1',
    accountAllocationRows: '2',
    ownerAllocationRows: '1',
    accountAllocationHighWater: '2',
    ownerAllocationHighWater: '1',
    accountSequenceLast: '2',
    accountSequenceCalled: true,
    ownerSequenceLast: '1',
    ownerSequenceCalled: true,
  },
}

describe('account-link identity rehearsal observer CLI', () => {
  it('parses only the four read-only phases', () => {
    expect(parseAccountLinkIdentityObserverArgs([
      '--phase',
      'identify',
      '--rehearsal-id',
      'alg-rehearsal-unit-0001',
      '--expected-database',
      'pilot_clone_identity_rehearsal',
      '--expected-source-sha',
      'a'.repeat(40),
    ])).toMatchObject({
      phase: 'identify',
      expectedDatabase: 'pilot_clone_identity_rehearsal',
    })

    expect(parseAccountLinkIdentityObserverArgs([
      '--phase=verify-evidence',
      '--rehearsal-id=alg-rehearsal-unit-0001',
      `--expected-source-sha=${'a'.repeat(40)}`,
      '--preflight=/secure/preflight.json',
      '--postflight=/secure/postflight.json',
    ])).toMatchObject({
      phase: 'verify-evidence',
      preflightPath: '/secure/preflight.json',
      postflightPath: '/secure/postflight.json',
    })
  })

  it.each([
    '--force',
    '--apply',
    '--activate',
    '--install',
    '--target-url',
    '--sql',
  ])('refuses unsafe option %s', option => {
    expect(() => parseAccountLinkIdentityObserverArgs([
      '--phase=identify',
      '--rehearsal-id=alg-rehearsal-unit-0001',
      `--expected-source-sha=${'a'.repeat(40)}`,
      '--expected-database=pilot_clone_identity_rehearsal',
      `${option}=anything`,
    ])).toThrow(/unknown or unsafe option/)
  })

  it('accepts only an exact loopback rehearsal database', () => {
    expect(resolveAccountLinkIdentityRehearsalTarget(
      'postgres://observer:secret@127.0.0.1:5444/'
        + 'pilot_clone_identity_rehearsal',
      'pilot_clone_identity_rehearsal',
    )).toContain('127.0.0.1:5444')

    expect(() => resolveAccountLinkIdentityRehearsalTarget(
      'postgres://observer:secret@production.example.com/'
        + 'pilot_clone_identity_rehearsal',
      'pilot_clone_identity_rehearsal',
    )).toThrow(/loopback tunnel/)
    expect(() => resolveAccountLinkIdentityRehearsalTarget(
      'postgres://observer:secret@localhost:5444/'
        + 'pilot_clone_identity_rehearsal',
      'pilot_clone_identity_rehearsal',
    )).toThrow(/loopback tunnel/)
    expect(() => resolveAccountLinkIdentityRehearsalTarget(
      'postgres://observer:secret@127.0.0.1/'
        + 'pilot_clone_identity_rehearsal',
      'pilot_clone_identity_rehearsal',
    )).toThrow(/explicit valid tunnel port/)
    expect(() => resolveAccountLinkIdentityRehearsalTarget(
      'postgres://observer:secret@127.0.0.1:5444/pilot_production',
      'pilot_clone_identity_rehearsal',
    )).toThrow(/does not match/)
    expect(() => resolveAccountLinkIdentityRehearsalTarget(
      undefined,
      'pilot_clone_identity_rehearsal',
    )).toThrow(/is required/)
    for (const suffix of [
      '?host=production.example.com',
      '?host=%2Fvar%2Frun%2Fpostgresql',
      '?port=5432',
      '?user=postgres',
      '#host=production.example.com',
    ]) {
      expect(() => resolveAccountLinkIdentityRehearsalTarget(
        'postgres://observer:secret@127.0.0.1:5444/'
          + `pilot_clone_identity_rehearsal${suffix}`,
        'pilot_clone_identity_rehearsal',
      )).toThrow(/must not contain parameters or a fragment/)
    }
  })

  it('contains no alternate installer or application init path', () => {
    const observer = readFileSync(
      'scripts/tradesea/account-link-identity-rehearsal-observer.ts',
      'utf8',
    )
    const snapshot = readFileSync(
      'scripts/tradesea/account-link-identity-rehearsal-snapshot.ts',
      'utf8',
    )
    for (const sourceText of [observer, snapshot]) {
      expect(sourceText).not.toContain(
        'ACCOUNT_LINK_IDENTITY_SCHEMA_SQL',
      )
      expect(sourceText).not.toMatch(/\binitDatabase\b/)
      expect(sourceText).not.toMatch(/from ['"].*\/db['"]/)
      expect(sourceText).not.toMatch(/\bnextval\s*\(/i)
      expect(sourceText).not.toMatch(/\bsetval\s*\(/i)
    }
  })

  it('keeps the fixed query registry free of database mutations', () => {
    for (
      const [queryId, text]
      of Object.entries(ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES)
    ) {
      if (
        queryId === 'appSchemaCatalogAssertions'
        || queryId === 'identityCatalogAssertions'
      ) {

        continue
      }
      const executableText = text.replace(/'(?:''|[^'])*'/g, "''")
      expect(executableText, queryId).not.toMatch(
        /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|CALL|COPY)\b/i,
      )
      expect(executableText, queryId).not.toMatch(
        /\b(?:nextval|setval|pg_advisory_lock|pg_advisory_xact_lock)\s*\(/i,
      )
    }
    const operationsSql =
      ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.operations
    expect(operationsSql).toMatch(
      /WITH captured_wal AS MATERIALIZED/,
    )
    expect(
      operationsSql.match(/\bpg_current_wal_lsn\s*\(/g),
    ).toHaveLength(1)
  })
})

describe('account-link identity rehearsal snapshots', () => {
  it('identifies through a read-only transaction and emits no address', async () => {
    const seen: string[] = []
    const client = {
      query: vi.fn(async (text: string) => {
        seen.push(text)
        if (
          text
          === ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.target
        ) {
          return {
            rows: [{
              database_name: 'pilot_clone_identity_rehearsal',
              database_oid: '16400',
              database_user: 'identity_observer',
              server_version_num: '170010',
              server_encoding: 'UTF8',
              transaction_read_only: 'on',
              in_recovery: false,
              server_address: '127.0.0.1',
              server_port: '5432',
              cluster_system_identifier: '7669019775356343368',
              timeline_id: '1',
              captured_at: '2026-08-01 17:00:00+00',
              role_login: true,
              role_superuser: false,
              role_create_database: false,
              role_create_role: false,
              role_replication: false,
              role_bypass_rls: false,
              role_pg_monitor: true,
              role_pg_read_all_data: true,
              role_database_owner: false,
              role_owns_protected_relation: false,
              role_database_create: false,
              role_database_temporary: false,
              role_public_schema_create: false,
              role_protected_relation_write: false,
              role_protected_sequence_write: false,
              role_direct_memberships: [
                'pg_monitor',
                'pg_read_all_data',
              ],
            }],
          }
        }
        return { rows: [] }
      }),
    }

    const result =
      await captureAccountLinkIdentityRehearsalSnapshot(
        client,
        {
          phase: 'identify',
          rehearsalId: 'alg-rehearsal-unit-0001',
          expectedDatabase: 'pilot_clone_identity_rehearsal',
          source,
        },
      )

    expect(result.phase).toBe('identify')
    expect(result.target.serverAddressSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(result)).not.toContain('127.0.0.1')
    expect(seen[0]).toMatch(
      /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/,
    )
    expect(seen.at(-1)).toBe('COMMIT')
  })

  it('rolls back before evidence when the observer role is privileged', async () => {
    const seen: string[] = []
    const client = {
      query: vi.fn(async (text: string) => {
        seen.push(text)
        if (
          text
          === ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.target
        ) {
          return {
            rows: [{
              database_name: 'pilot_clone_identity_rehearsal',
              database_oid: '16400',
              database_user: 'postgres',
              server_version_num: '170010',
              server_encoding: 'UTF8',
              transaction_read_only: 'on',
              in_recovery: false,
              server_address: '127.0.0.1',
              server_port: '5432',
              cluster_system_identifier: '7669019775356343368',
              timeline_id: '1',
              captured_at: '2026-08-01 17:00:00+00',
              role_login: true,
              role_superuser: true,
              role_create_database: true,
              role_create_role: true,
              role_replication: true,
              role_bypass_rls: true,
              role_pg_monitor: true,
              role_pg_read_all_data: true,
              role_database_owner: true,
              role_owns_protected_relation: true,
              role_database_create: true,
              role_database_temporary: true,
              role_public_schema_create: true,
              role_protected_relation_write: true,
              role_protected_sequence_write: true,
              role_direct_memberships: [
                'pg_monitor',
                'pg_read_all_data',
              ],
            }],
          }
        }
        return { rows: [] }
      }),
    }

    await expect(
      captureAccountLinkIdentityRehearsalSnapshot(
        client,
        {
          phase: 'identify',
          rehearsalId: 'alg-rehearsal-unit-0001',
          expectedDatabase: 'pilot_clone_identity_rehearsal',
          source,
        },
      ),
    ).rejects.toThrow(/observer role superuser/)
    expect(seen.at(-1)).toBe('ROLLBACK')
    expect(seen).not.toContain('COMMIT')
  })

  it('compares exact before/after evidence without granting activation', () => {
    expect(compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      postflight,
    )).toEqual({
      schemaVersion: 1,
      decision: 'evidence_complete_not_production_activation_authority',
      rehearsalId: 'alg-rehearsal-unit-0001',
      preflightSourceSha: 'a'.repeat(40),
      postflightSourceSha: 'a'.repeat(40),
      sourceFingerprintSha256:
        accountLinkIdentityRehearsalSourceFingerprint(source),
      targetFingerprintSha256: 'd'.repeat(64),
      migrationKey: ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
      accountRows: '2',
      userRows: '1',
      walDeltaBytes: '4096',
      databaseGrowthBytes: '2000',
      accountRelationGrowthBytes: '200',
      userRelationGrowthBytes: '100',
    })
  })

  it.each([
    {
      name: 'row count drift',
      patch: {
        data: { ...postflight.data!, accountRows: '3' },
      },
      error: /row count changed/,
    },
    {
      name: 'raw data drift',
      patch: {
        data: {
          ...postflight.data!,
          accountRawDigestMd5: 'f'.repeat(32),
        },
      },
      error: /pre-existing account or user data changed/,
    },
    {
      name: 'live traffic',
      patch: {
        operations: {
          ...postflight.operations!,
          otherSessions: '1',
        },
      },
      error: /maintenance drain is not clean/,
    },
    {
      name: 'missing allocation',
      patch: {
        epochs: {
          ...postflight.epochs!,
          accountAllocationRows: '1',
        },
      },
      error: /allocation ledger/,
    },
    {
      name: 'nonzero generation',
      patch: {
        epochs: {
          ...postflight.epochs!,
          accountNonzeroGenerations: '1',
        },
      },
      error: /epoch invariant failed/,
    },
  ])('rejects $name', ({ patch, error }) => {
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      { ...postflight, ...patch },
    )).toThrow(error)
  })

  it('rejects missing fail-closed evidence fields', () => {
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      {
        ...preflight,
        footprint: {},
      },
      postflight,
    )).toThrow(/preflight footprint keys are not exact/)

    const incompleteRole = Object.fromEntries(
      Object.entries(preflight.target.role).filter(
        ([name]) => name !== 'databaseOwner',
      ),
    )
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      {
        ...preflight,
        target: {
          ...preflight.target,
          role: incompleteRole,
        },
      },
      postflight,
    )).toThrow(/observer role evidence keys are not exact/)

    const incompleteDigests = Object.fromEntries(
      Object.entries(
        preflight.source.sourceDigestsSha256,
      ).filter(
        ([name]) =>
          name
          !== ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS[0],
      ),
    )
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      {
        ...preflight,
        source: {
          ...preflight.source,
          sourceDigestsSha256: incompleteDigests,
        },
      },
      postflight,
    )).toThrow(/source digest inventory keys are not exact/)
  })

  it('binds both artifacts to one exact source contract', () => {
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      {
        ...postflight,
        source: {
          ...postflight.source,
          treeSha: '8'.repeat(40),
        },
      },
    )).toThrow(/source identities differ/)
  })

  it('rejects a sequence advanced beyond the fresh backfill', () => {
    expect(() => compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      {
        ...postflight,
        epochs: {
          ...postflight.epochs!,
          accountSequenceLast: '3',
        },
      },
    )).toThrow(/exact fresh backfill high-water/)
  })
})
