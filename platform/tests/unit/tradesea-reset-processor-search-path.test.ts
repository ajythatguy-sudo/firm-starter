import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import releasePermitConfig from '../../config/tradesea-release-permits.json'
import { TRADESEA_PUBLIC_RELEASE_CEILING } from '@/lib/tradesea-flags'
import { TRADESEA_RESET_PROCESSOR_EVIDENCE_SCHEMA_SQL } from '@/lib/tradesea-reset-processor-evidence-schema'
import {
  getTradeseaResetProcessorHardeningCatalogAssertionsSql,
  TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL,
  TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY,
  TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL,
} from '@/lib/tradesea-reset-processor-hardening-schema'

const root = path.join(__dirname, '../..')
const safePath = 'pg_catalog, public, pg_temp'
const safePathStatement = `SET search_path = ${safePath}`
const safeLocalPathStatement = `SET LOCAL search_path = ${safePath};`

const expectedFunctionSignatures = [
  'public.classify_tradesea_reset_processor_candidate(character varying)',
  'public.enforce_tradesea_reset_processor_identity_claim()',
  'public.enforce_tradesea_reset_processor_observation_admission()',
  'public.enforce_tradesea_reset_processor_outcome_admission()',
  'public.enforce_tradesea_reset_processor_transaction_claim()',
  'public.reduce_tradesea_reset_processor_candidate(character varying)',
  'public.reject_tradesea_reset_processor_evidence_mutation()',
  'public.reject_tradesea_reset_processor_observation_mutation()',
  'public.stamp_tradesea_reset_processor_candidate()',
]

const expectedTriggerTopology = [
  [
    'tradesea_reset_processor_candidate_outcomes',
    'trg_tradesea_reset_processor_outcomes_admission',
    'public.enforce_tradesea_reset_processor_outcome_admission()',
    7,
  ],
  [
    'tradesea_reset_processor_candidate_outcomes',
    'trg_tradesea_reset_processor_outcomes_append_only',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    27,
  ],
  [
    'tradesea_reset_processor_candidate_outcomes',
    'trg_tradesea_reset_processor_outcomes_reject_truncate',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    34,
  ],
  [
    'tradesea_reset_processor_candidates',
    'trg_tradesea_reset_processor_candidates_admission',
    'public.stamp_tradesea_reset_processor_candidate()',
    7,
  ],
  [
    'tradesea_reset_processor_candidates',
    'trg_tradesea_reset_processor_candidates_append_only',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    27,
  ],
  [
    'tradesea_reset_processor_candidates',
    'trg_tradesea_reset_processor_candidates_reject_truncate',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    34,
  ],
  [
    'tradesea_reset_processor_identity_claims',
    'trg_tradesea_reset_processor_identity_claims_admission',
    'public.enforce_tradesea_reset_processor_identity_claim()',
    7,
  ],
  [
    'tradesea_reset_processor_identity_claims',
    'trg_tradesea_reset_processor_identity_claims_append_only',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    27,
  ],
  [
    'tradesea_reset_processor_identity_claims',
    'trg_tradesea_reset_processor_identity_claims_reject_truncate',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    34,
  ],
  [
    'tradesea_reset_processor_observations',
    'trg_tradesea_reset_processor_observation_admission',
    'public.enforce_tradesea_reset_processor_observation_admission()',
    7,
  ],
  [
    'tradesea_reset_processor_observations',
    'trg_tradesea_reset_processor_observations_append_only',
    'public.reject_tradesea_reset_processor_observation_mutation()',
    27,
  ],
  [
    'tradesea_reset_processor_observations',
    'trg_tradesea_reset_processor_observations_reject_truncate',
    'public.reject_tradesea_reset_processor_observation_mutation()',
    34,
  ],
  [
    'tradesea_reset_processor_transaction_claims',
    'trg_tradesea_reset_processor_tx_claims_admission',
    'public.enforce_tradesea_reset_processor_transaction_claim()',
    7,
  ],
  [
    'tradesea_reset_processor_transaction_claims',
    'trg_tradesea_reset_processor_tx_claims_append_only',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    27,
  ],
  [
    'tradesea_reset_processor_transaction_claims',
    'trg_tradesea_reset_processor_tx_claims_reject_truncate',
    'public.reject_tradesea_reset_processor_evidence_mutation()',
    34,
  ],
] as const

const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

function sourceBetween(
  source: string,
  startToken: string,
  endToken: string,
): string {
  const start = source.indexOf(startToken)
  const end = source.indexOf(endToken, start + startToken.length)
  if (start < 0 || end < 0) {
    throw new Error(
      `Could not isolate source between ${startToken} and ${endToken}`,
    )
  }
  return source.slice(start, end)
}

function normalizeSignature(signature: string): string {
  return signature
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim()
}

function createFunctionBlocks(source: string): Array<{
  name: string
  source: string
}> {

  const starts = [
    ...source.matchAll(
      /CREATE OR REPLACE FUNCTION\s+(?:public\.)?([a-z0-9_]+)\s*\(/g,
    ),
  ]
  return starts.map((match, index) => ({
    name: match[1],
    source: source.slice(
      match.index,
      starts[index + 1]?.index ?? source.length,
    ),
  }))
}

function expectOneExactSafePath(functionSource: string): void {
  expect(
    functionSource.match(/\bSET\s+search_path\s*=/gi),
  ).toHaveLength(1)
  expect(
    functionSource.match(new RegExp(safePathStatement, 'g')),
  ).toHaveLength(1)
}

function listRouteFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        return listRouteFiles(absolute)
      }
      return /^route\.(?:ts|tsx)$/.test(entry.name) ? [absolute] : []
    })
}

describe('TradeSea processor search-path hardening contract', () => {
  it('pins all eight cold-start evidence definitions and only the two transient processor definitions', () => {
    const evidenceFunctions = createFunctionBlocks(
      TRADESEA_RESET_PROCESSOR_EVIDENCE_SCHEMA_SQL,
    )
    const expectedEvidenceNames = [
      'stamp_tradesea_reset_processor_candidate',
      'enforce_tradesea_reset_processor_identity_claim',
      'enforce_tradesea_reset_processor_transaction_claim',
      'classify_tradesea_reset_processor_candidate',
      'enforce_tradesea_reset_processor_outcome_admission',
      'enforce_tradesea_reset_processor_observation_admission',
      'reduce_tradesea_reset_processor_candidate',
      'reject_tradesea_reset_processor_evidence_mutation',
    ]

    expect(evidenceFunctions.map(({ name }) => name))
      .toEqual(expectedEvidenceNames)
    expect(evidenceFunctions).toHaveLength(8)
    for (const definition of evidenceFunctions) {
      expectOneExactSafePath(definition.source)
    }
    expect(
      TRADESEA_RESET_PROCESSOR_EVIDENCE_SCHEMA_SQL
        .match(/\bSET\s+search_path\s*=/gi),
    ).toHaveLength(8)
    expect(
      TRADESEA_RESET_PROCESSOR_EVIDENCE_SCHEMA_SQL
        .match(new RegExp(safePathStatement, 'g')),
    ).toHaveLength(8)

    const dbFunctions = createFunctionBlocks(read('src/lib/db.ts'))
    const transientProcessorFunctions = dbFunctions.filter(({ name }) =>
      name.startsWith('enforce_tradesea_reset_processor_')
      || name.startsWith('reject_tradesea_reset_processor_'),
    )
    expect(transientProcessorFunctions.map(({ name }) => name)).toEqual([
      'enforce_tradesea_reset_processor_observation_admission',
      'reject_tradesea_reset_processor_observation_mutation',
    ])
    for (const definition of transientProcessorFunctions) {
      expectOneExactSafePath(definition.source)
    }

    const frozenB3aFunctions = dbFunctions.filter(({ name }) =>
      [
        'enforce_tradesea_reset_refund_attempt_admission',
        'enforce_tradesea_reset_refund_attempt_history',
        'enforce_tradesea_reset_refund_chain',
      ].includes(name),
    )
    expect(frozenB3aFunctions).toHaveLength(3)
    for (const definition of frozenB3aFunctions) {
      expect(definition.source).not.toMatch(/\bSET\s+search_path\s*=/i)
    }

    expect(
      read('src/lib/db.ts').match(/\bSET\s+search_path\s*=/gi),
    ).toHaveLength(4)
    const proofContractFn = dbFunctions.find(({ name }) =>
      name === 'enforce_payout_provider_proof_contract',
    )
    expect(proofContractFn).toBeDefined()
    expectOneExactSafePath(proofContractFn!.source)
    const kycRailGuardFn = dbFunctions.find(({ name }) =>
      name === 'enforce_kyc_reset_payout_rail_guard',
    )
    expect(kycRailGuardFn).toBeDefined()
    expectOneExactSafePath(kycRailGuardFn!.source)
  })

  it('recertifies the KYC rail trigger against the exact public function and search path', () => {
    const db = read('src/lib/db.ts')
    const catalogAssertion = sourceBetween(
      db,
      'const KYC_PAYOUT_RAIL_GUARD_CATALOG_ASSERTIONS_SQL = `',
      'const PAYOUT_PROVIDER_PROOF_CONTRACT_FUNCTION_SQL = `',
    )

    expect(catalogAssertion).toContain(
      'JOIN pg_catalog.pg_namespace AS function_namespace',
    )
    expect(catalogAssertion).toContain(
      'ON function_namespace.oid = function.pronamespace',
    )
    expect(catalogAssertion).toContain(
      "function_namespace.nspname = 'public'",
    )
    expect(catalogAssertion).toMatch(
      /function\.proconfig\s*=\s*ARRAY\[\s*'search_path=pg_catalog, public, pg_temp'\s*\]::pg_catalog\.text\[\]/,
    )
    expect(catalogAssertion).toContain('trigger.tgqual IS NULL')
    expect(catalogAssertion).toContain('trigger.tgnargs = 0')
    expect(catalogAssertion).toContain('function.pronargs = 0')
    expect(catalogAssertion).toContain("function.prokind = 'f'")
    expect(catalogAssertion).toContain("function.provolatile = 'v'")
    expect(catalogAssertion).toContain("function.proparallel = 'u'")
    expect(catalogAssertion).toContain('function.proacl IS NULL')
    expect(catalogAssertion).toContain(
      "function.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype",
    )
    expect(catalogAssertion).toContain('function.prosecdef = FALSE')
    expect(catalogAssertion).toContain(
      'function.prosrc IS NOT DISTINCT FROM',
    )
    expect(catalogAssertion).toContain(
      '${KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY}',
    )

    const usersTrigger = sourceBetween(
      catalogAssertion,
      "relation.relname = 'users'",
      "relation.relname = 'payout_requests'",
    )
    const payoutsTrigger = catalogAssertion.slice(
      catalogAssertion.indexOf("relation.relname = 'payout_requests'"),
    )
    expect(usersTrigger).toContain('trigger.tgtype = 19')
    expect(payoutsTrigger).toContain('trigger.tgtype = 23')
  })

  it('alters exactly the nine expected processor function signatures', () => {
    const alters = [
      ...TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL.matchAll(
        /ALTER FUNCTION\s+([\s\S]*?\))\s+SET search_path = pg_catalog, public, pg_temp;/g,
      ),
    ].map((match) => normalizeSignature(match[1]))

    expect(TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY)
      .toBe('2026-07-31-tradesea-reset-processor-search-path-v1')
    expect(alters).toEqual(expectedFunctionSignatures)
    expect(new Set(alters).size).toBe(9)
    expect(
      TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL
        .match(/\bALTER FUNCTION\b/g),
    ).toHaveLength(9)
    expect(
      TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL
        .match(/\bSET\s+search_path\s*=/g),
    ).toHaveLength(9)
  })

  it('asserts exact relation and function posture with hash and overload closure', () => {
    const assertion =
      TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL
    expect(assertion.trimStart().startsWith(safeLocalPathStatement))
      .toBe(true)
    expect(assertion.match(/SET LOCAL search_path/g)).toHaveLength(1)
    expect(
      getTradeseaResetProcessorHardeningCatalogAssertionsSql(),
    ).toBe(assertion)

    const relationSection = sourceBetween(
      assertion,
      'WITH expected(relation_name) AS (',
      'IF invalid_relations IS NOT NULL',
    )
    const relations = [
      ...relationSection.matchAll(/^\s*\('([^']+)'\),?$/gm),
    ].map((match) => match[1])
    expect(relations).toEqual([
      'tradesea_reset_processor_candidate_outcomes',
      'tradesea_reset_processor_candidates',
      'tradesea_reset_processor_identity_claims',
      'tradesea_reset_processor_observations',
      'tradesea_reset_processor_transaction_claims',
    ])
    for (const postureCheck of [
      "relation_schema.nspname IS DISTINCT FROM 'public'",
      `installed.relkind IS DISTINCT FROM 'r'::"char"`,
      `installed.relpersistence IS DISTINCT FROM 'p'::"char"`,
      'installed.relispartition',
      'installed.relrowsecurity',
      'installed.relforcerowsecurity',
      'inheritance.inhrelid = installed.oid',
      'inheritance.inhparent = installed.oid',
    ]) {
      expect(relationSection).toContain(postureCheck)
    }

    const functionSection = sourceBetween(
      assertion,
      'WITH expected(\n      function_signature,',
      'IF invalid_functions IS NOT NULL',
    )
    const functionEntries = [
      ...functionSection.matchAll(
        /\(\s*'(public\.[^']+\))',\s*'([a-z0-9_]+)',[\s\S]*?'([0-9a-f]{64})'\s*\)/g,
      ),
    ].map((match) => ({
      signature: match[1],
      name: match[2],
      hash: match[3],
    }))
    expect(functionEntries.map(({ signature }) => signature))
      .toEqual(expectedFunctionSignatures)
    expect(functionEntries.map(({ name }) => name)).toEqual(
      expectedFunctionSignatures.map((signature) =>
        signature.slice('public.'.length, signature.indexOf('(')),
      ),
    )
    expect(functionEntries).toHaveLength(9)
    expect(new Set(functionEntries.map(({ hash }) => hash)).size).toBe(9)
    expect(functionSection).toContain(
      "ARRAY[\n               'search_path=pg_catalog, public, pg_temp'\n             ]::TEXT[]",
    )
    expect(functionSection).toContain(
      'pg_catalog.sha256(',
    )
    expect(functionSection).toContain(
      'pg_catalog.pg_get_function_result(installed.oid)',
    )

    const functionClosure = sourceBetween(
      assertion,
      'WITH expected(function_signature) AS (',
      'IF unexpected_functions IS NOT NULL',
    )
    const closedSignatures = [
      ...functionClosure.matchAll(/^\s*\('(public\.[^']+\))'\),?$/gm),
    ].map((match) => match[1])
    expect(closedSignatures).toEqual(expectedFunctionSignatures)
    expect(functionClosure).toContain(
      "function_schema.nspname = 'public'",
    )
    expect(functionClosure).toContain('installed.proname IN (')
    expect(functionClosure).toContain('installed.oid NOT IN (')
    expect(functionClosure).toContain('FROM expected_oids')
    expect(assertion).toContain(
      'Unexpected TradeSea processor evidence functions',
    )
  })

  it('asserts the exact fifteen-trigger topology and rejects trigger drift', () => {
    const assertion =
      TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL
    const triggerSection = sourceBetween(
      assertion,
      'WITH expected(\n      relation_name,\n      trigger_name,',
      'IF invalid_triggers IS NOT NULL',
    )
    const topology = [
      ...triggerSection.matchAll(
        /\(\s*'([^']+)',\s*'([^']+)',\s*'(public\.[^']+\(\))',\s*(\d+)::SMALLINT\s*\)/g,
      ),
    ].map((match) => [
      match[1],
      match[2],
      match[3],
      Number(match[4]),
    ])
    expect(topology).toEqual(expectedTriggerTopology)
    expect(topology).toHaveLength(15)
    expect(new Set(topology.map((entry) => entry[1])).size).toBe(15)
    for (const topologyCheck of [
      'installed.tgfoid IS DISTINCT FROM',
      'installed.tgtype IS DISTINCT FROM expected.trigger_type',
      `installed.tgenabled IS DISTINCT FROM 'A'::"char"`,
      'installed.tgdeferrable',
      'installed.tginitdeferred',
      'installed.tgconstraint <> 0::OID',
      'installed.tgconstrrelid <> 0::OID',
      'installed.tgconstrindid <> 0::OID',
      'installed.tgparentid <> 0::OID',
      'installed.tgqual IS NOT NULL',
      `installed.tgattr::TEXT <> ''`,
      'pg_catalog.octet_length(installed.tgargs) <> 0',
      'installed.tgoldtable IS NOT NULL',
      'installed.tgnewtable IS NOT NULL',
    ]) {
      expect(triggerSection).toContain(topologyCheck)
    }

    const triggerClosure = sourceBetween(
      assertion,
      'WITH expected(relation_name, trigger_name) AS (',
      'IF unexpected_triggers IS NOT NULL',
    )
    const closedTriggers = [
      ...triggerClosure.matchAll(
        /\(\s*'([^']+)',\s*'([^']+)'\s*\)/g,
      ),
    ].map((match) => [match[1], match[2]])
    expect(closedTriggers).toEqual(
      expectedTriggerTopology.map(([relation, trigger]) => [
        relation,
        trigger,
      ]),
    )
    expect(triggerClosure).toContain(
      "relation_schema.nspname = 'public'",
    )
    expect(triggerClosure).toContain('AND relation.relname IN (')
    expect(triggerClosure).toContain('AND NOT EXISTS (')
    expect(triggerClosure).toContain(
      'expected.relation_name = relation.relname',
    )
    expect(triggerClosure).toContain(
      'expected.trigger_name = installed.tgname',
    )
    expect(assertion).toContain(
      'Unexpected TradeSea processor evidence triggers',
    )
  })

  it('runs after B3A.1, requires its marker, and always certifies latest state before the legacy assertion', () => {
    const db = read('src/lib/db.ts')
    const migrationHelper = sourceBetween(
      db,
      'async function runSchemaMigrationOnce(',
      'export async function ensureSchema',
    )
    const helperOrder = [
      "'BEGIN ISOLATION LEVEL READ COMMITTED'",
      'pg_catalog.pg_advisory_xact_lock(',
      'pg_catalog.hashtextextended(',
      'FROM public.app_schema_migrations',
      'await client.query(ddl)',
      'INSERT INTO public.app_schema_migrations',
      "await client.query('COMMIT')",
    ].map((token) => migrationHelper.indexOf(token))
    expect(helperOrder.every((position) => position >= 0)).toBe(true)
    expect(helperOrder).toEqual(
      [...helperOrder].sort((a, b) => a - b),
    )
    expect(migrationHelper).not.toMatch(
      /\bFROM\s+app_schema_migrations\b/,
    )
    expect(migrationHelper).not.toMatch(
      /\bINSERT\s+INTO\s+app_schema_migrations\b/,
    )

    const orderedTokens = [
      "'tradesea_reset_void_no_effect_search_path_v1'",
      "'tradesea_reset_processor_hardening_v1'",
      "'tradesea_reset_processor_hardening_catalog_assertions'",
      "'tradesea_reset_processor_evidence_catalog_assertions'",
    ]
    const positions = orderedTokens.map((token) => db.indexOf(token))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))

    const migration = sourceBetween(
      db,
      "'tradesea_reset_processor_hardening_v1'",
      "'tradesea_reset_processor_hardening_catalog_assertions'",
    )
    expect(migration).toContain('runSchemaMigrationOnce(')
    expect(migration).toContain(
      'TRADESEA_RESET_PROCESSOR_HARDENING_MIGRATION_KEY',
    )
    expect(migration).toContain(
      "'SET LOCAL search_path = pg_catalog, public, pg_temp;'",
    )
    expect(migration).toContain(
      'FROM public.app_schema_migrations',
    )
    expect(migration).toContain(
      'TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY',
    )
    expect(migration).toContain(
      'TradeSea processor hardening requires B3A.1',
    )
    const migrationOrder = [
      'TRADESEA_RESET_VOID_NO_EFFECT_SEARCH_PATH_MIGRATION_KEY',
      'TRADESEA_RESET_VOID_NO_EFFECT_RUNTIME_CATALOG_ASSERTIONS_SQL',
      'TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL',
      'TRADESEA_RESET_PROCESSOR_SEARCH_PATH_SCHEMA_SQL',
      'TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL',
    ].map((token) => migration.indexOf(token))
    expect(migrationOrder.every((position) => position >= 0)).toBe(true)
    expect(migrationOrder).toEqual(
      [...migrationOrder].sort((a, b) => a - b),
    )

    const latestAssertion = sourceBetween(
      db,
      "'tradesea_reset_processor_hardening_catalog_assertions'",
      "'tradesea_reset_processor_evidence_catalog_assertions'",
    )
    expect(latestAssertion).toContain(
      '() => sql.query(\n      TRADESEA_RESET_PROCESSOR_HARDENED_CATALOG_ASSERTIONS_SQL',
    )
    expect(latestAssertion).not.toContain('runSchemaMigrationOnce(')
    expect(latestAssertion).not.toContain('IF NOT EXISTS')
  })

  it('keeps production dark and keeps hardening authority out of every route', () => {
    expect(releasePermitConfig).toEqual({
      posture: 'coming_soon',
      permits: [],
    })
    expect(TRADESEA_PUBLIC_RELEASE_CEILING).toBe('coming_soon')

    const routeFiles = listRouteFiles(path.join(root, 'src/app'))
    expect(routeFiles.length).toBeGreaterThan(0)
    const routeImports = routeFiles.filter((file) =>
      read(path.relative(root, file))
        .includes('tradesea-reset-processor-hardening-schema'),
    )
    expect(routeImports).toEqual([])
  })
})
