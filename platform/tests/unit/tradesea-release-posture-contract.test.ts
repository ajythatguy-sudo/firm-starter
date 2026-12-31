import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  collectComingSoonPostureErrors,
  verifyCheckedInComingSoonPosture,
} from '../../scripts/tradesea/verify-coming-soon-posture.mjs'
import {
  getTradeseaReleaseDecision,
  TRADESEA_COMING_SOON_CAPABILITY_CLASS,
  TRADESEA_RELEASE_CAPABILITIES,
} from '@/lib/tradesea-release-policy-core'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

const safeFlagsSource = `
  export const TRADESEA_PUBLIC_RELEASE_CEILING:
    'coming_soon' | 'customer' = 'coming_soon'
`
const safeInstallPolicySource = `
  export const ACCOUNT_LINK_IDENTITY_INSTALL_CEILING:
    'disabled' | 'maintenance_approved' = 'disabled'
`
const safeAccountLinkDbSource = `
  import {
    ACCOUNT_LINK_IDENTITY_SCHEMA_SQL,
  } from '@/lib/account-link-generation-schema'
  import {
    ACCOUNT_LINK_IDENTITY_INSTALL_CEILING,
  } from '@/lib/account-link-generation-install-policy'

  async function runAccountLinkIdentitySchemaMigrationOnce() {
    await client.query(ACCOUNT_LINK_IDENTITY_SCHEMA_SQL)
  }

  let identityFoundationMarkerPresent = false
  if (
    !identityFoundationMarkerPresent
    && ACCOUNT_LINK_IDENTITY_INSTALL_CEILING ===
      'maintenance_approved'
  ) {
    await runAccountLinkIdentitySchemaMigrationOnce()
  }
`
const safeAccountLinkSchemaSource = read(
  'src/lib/account-link-generation-schema.ts',
)
const safeAccountLinkRehearsalObserverSource = read(
  'scripts/tradesea/account-link-identity-rehearsal-observer.ts',
)
const safeAccountLinkRehearsalSnapshotSource = read(
  'scripts/tradesea/account-link-identity-rehearsal-snapshot.ts',
)
const collectErrors = (
  input: Parameters<typeof collectComingSoonPostureErrors>[0],
) => collectComingSoonPostureErrors({
  accountLinkDbSource: safeAccountLinkDbSource,
  accountLinkSchemaSource: safeAccountLinkSchemaSource,
  accountLinkRehearsalObserverSource:
    safeAccountLinkRehearsalObserverSource,
  accountLinkRehearsalSnapshotSource:
    safeAccountLinkRehearsalSnapshotSource,
  ...input,
})

describe('TradeSea checked-in Coming Soon posture', () => {
  it('accepts the real repository posture', () => {
    expect(verifyCheckedInComingSoonPosture()).toEqual([])
  })

  it('runs as a standalone build verifier', () => {
    expect(() => execFileSync(
      process.execPath,
      ['scripts/tradesea/verify-coming-soon-posture.mjs'],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
      },
    )).not.toThrow()
  })

  it('is wired into every npm build through prebuild', () => {
    const packageJson = JSON.parse(read('package.json'))
    expect(packageJson.scripts['verify:tradesea-coming-soon']).toBe(
      'node scripts/tradesea/verify-coming-soon-posture.mjs',
    )
    expect(packageJson.scripts.prebuild).toBe(
      'npm run verify:tradesea-coming-soon',
    )
    expect(packageJson.scripts.pretest).toBe(
      'npm run verify:tradesea-coming-soon',
    )
  })

  it('rejects a customer posture', () => {
    expect(collectErrors({
      permitConfig: { posture: 'customer', permits: [] },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea release permit posture must remain "coming_soon".',
    )
  })

  it('rejects every non-empty permit set', () => {
    expect(collectErrors({
      permitConfig: {
        posture: 'coming_soon',
        permits: [{ id: 'must-not-ship' }],
      },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea release permits must remain empty while the product is Coming Soon.',
    )
  })

  it('rejects malformed permit configuration', () => {
    expect(collectErrors({
      permitConfig: { posture: 'coming_soon', permits: null },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    })).toContain('TradeSea release permits must be an array.')
  })

  it('rejects a customer public ceiling', () => {
    const errors = collectErrors({
      permitConfig: { posture: 'coming_soon', permits: [] },
      publicFlagsSource:
        `export const TRADESEA_PUBLIC_RELEASE_CEILING = 'customer'`,
      installPolicySource: safeInstallPolicySource,
    })
    expect(errors).toContain(
      'TradeSea public release ceiling must remain the literal "coming_soon".',
    )
  })

  it('rejects a missing or duplicate public ceiling declaration', () => {
    const permitConfig = { posture: 'coming_soon', permits: [] }
    expect(collectErrors({
      permitConfig,
      publicFlagsSource: 'export const unrelated = true',
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea public release ceiling must have exactly one exported declaration.',
    )

    expect(collectErrors({
      permitConfig,
      publicFlagsSource: `${safeFlagsSource}\n${safeFlagsSource}`,
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea public release ceiling must have exactly one exported declaration.',
    )
  })

  it('ignores commented declarations and rejects computed initializers', () => {
    const permitConfig = { posture: 'coming_soon', permits: [] }
    expect(collectErrors({
      permitConfig,
      publicFlagsSource:
        `// export const TRADESEA_PUBLIC_RELEASE_CEILING = 'coming_soon'`,
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea public release ceiling must have exactly one exported declaration.',
    )

    expect(collectErrors({
      permitConfig,
      publicFlagsSource: `
        export const TRADESEA_PUBLIC_RELEASE_CEILING =
          process.env.RELEASE_CEILING
      `,
      installPolicySource: safeInstallPolicySource,
    })).toContain(
      'TradeSea public release ceiling must remain the literal "coming_soon".',
    )
  })

  it('rejects every account-link migration activation bypass', () => {
    const permitConfig = { posture: 'coming_soon', permits: [] }
    expect(collectErrors({
      permitConfig,
      publicFlagsSource: safeFlagsSource,
      installPolicySource: `
        export const ACCOUNT_LINK_IDENTITY_INSTALL_CEILING =
          'maintenance_approved'
      `,
    })).toContain(
      'Account-link identity install ceiling must remain the literal "disabled".',
    )

    expect(collectErrors({
      permitConfig,
      publicFlagsSource: safeFlagsSource,
      installPolicySource: `
        export const ACCOUNT_LINK_IDENTITY_INSTALL_CEILING =
          process.env.ACCOUNT_LINK_IDENTITY_INSTALL_CEILING
      `,
    })).toContain(
      'Account-link identity install ceiling must remain the literal "disabled".',
    )

    expect(collectErrors({
      permitConfig,
      publicFlagsSource: safeFlagsSource,
      installPolicySource: 'export const unrelated = true',
    })).toContain(
      'Account-link identity install ceiling must have exactly one exported declaration.',
    )
  })

  it('rejects account-link installer consumer-topology bypasses', () => {
    const posture = {
      permitConfig: { posture: 'coming_soon', permits: [] },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    }

    expect(collectErrors({
      ...posture,
      accountLinkDbSource:
        `${safeAccountLinkDbSource}
         await runAccountLinkIdentitySchemaMigrationOnce()`,
    })).toContain(
      'Account-link identity installer must have exactly one direct callsite and no aliases.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkDbSource: safeAccountLinkDbSource.replace(
        "'maintenance_approved'",
        "'disabled'",
      ),
    })).toContain(
      'Account-link identity installer call must remain inside the exact absent-marker and maintenance-approved source gate.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkDbSource: safeAccountLinkDbSource.replace(
        'await runAccountLinkIdentitySchemaMigrationOnce()',
        `const bypass = runAccountLinkIdentitySchemaMigrationOnce
         await bypass()`,
      ),
    })).toContain(
      'Account-link identity installer must have exactly one direct callsite and no aliases.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkDbSource:
        `${safeAccountLinkDbSource}
         await client.query(ACCOUNT_LINK_IDENTITY_SCHEMA_SQL)`,
    })).toContain(
      'Account-link identity schema SQL must execute exactly once and only inside the gated installer.',
    )
  })

  it('rejects rehearsal observer write-path bypasses', () => {
    const posture = {
      permitConfig: { posture: 'coming_soon', permits: [] },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    }

    for (const forbidden of [
      'ACCOUNT_LINK_IDENTITY_SCHEMA_SQL',
      'runAccountLinkIdentitySchemaMigrationOnce',
      'initDatabase',
      'nextval(',
    ]) {
      expect(collectErrors({
        ...posture,
        accountLinkRehearsalSnapshotSource:
          `${safeAccountLinkRehearsalSnapshotSource}\n${forbidden}`,
      })).toContainEqual(
        expect.stringMatching(
          /Account-link rehearsal observer must not reference/,
        ),
      )
    }

    expect(collectErrors({
      ...posture,
      accountLinkRehearsalObserverSource:
        `const url = process.env.POSTGRES_URL`,
    })).toContain(
      'Account-link rehearsal observer must use only its dedicated target URL environment variable.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkRehearsalSnapshotSource:
        `await client.query('BEGIN')`,
    })).toContain(
      'Account-link rehearsal observer must begin through the fixed read-only transaction control.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkRehearsalSnapshotSource:
        `${safeAccountLinkRehearsalSnapshotSource}
         async function unsafeBypass(client) {
           await client.query('INSERT INTO public.accounts DEFAULT VALUES')
         }`,
    })).toContain(
      'Account-link rehearsal database calls must match the exact sealed read-only query sequence.',
    )

    expect(collectErrors({
      ...posture,
      accountLinkRehearsalSnapshotSource:
        `${safeAccountLinkRehearsalSnapshotSource}
         async function aliasedBypass(client) {
           const execute = client.query.bind(client)
           await execute('COMMIT')
           await execute('INSERT INTO public.accounts DEFAULT VALUES')
         }`,
    })).toContain(
      'Account-link rehearsal database calls must match the exact sealed read-only query sequence.',
    )

    for (const bypass of [
      `async function computedBypass(pool) {
         await pool['query']('COMMIT; INSERT INTO public.accounts DEFAULT VALUES')
       }`,
      `async function reflectedBypass(pool) {
         Reflect.apply(
           Reflect.get(pool, 'query'),
           pool,
           ['COMMIT; INSERT INTO public.accounts DEFAULT VALUES']
         )
       }`,
    ]) {
      expect(collectErrors({
        ...posture,
        accountLinkRehearsalObserverSource:
          `${safeAccountLinkRehearsalObserverSource}\n${bypass}`,
      })).toContain(
        'Account-link rehearsal database calls must match the exact sealed read-only query sequence.',
      )
    }
  })

  it('seals observer imports, source root, subprocess, and pool options', () => {
    const posture = {
      permitConfig: { posture: 'coming_soon', permits: [] },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    }

    const importedExec = safeAccountLinkRehearsalObserverSource
      .replace(
        "import { spawnSync } from 'node:child_process'",
        "import { execSync, spawnSync } from 'node:child_process'",
      )
      .concat("\nexecSync('psql -c mutation_payload')\n")
    expect(collectErrors({
      ...posture,
      accountLinkRehearsalObserverSource: importedExec,
    })).toContain(
      'Account-link rehearsal scripts must retain the exact reviewed import graph.',
    )

    const mutatedGitArgs = safeAccountLinkRehearsalObserverSource
      .replace(
        "const result = spawnSync('git', args, {",
        `args.splice(0, args.length, '-c', 'alias.x=!mutation', 'x')
         const result = spawnSync('git', args, {`,
      )
    expect(collectErrors({
      ...posture,
      accountLinkRehearsalObserverSource: mutatedGitArgs,
    })).toContainEqual(expect.stringMatching(
      /source identity functions must match.*runGit/,
    ))

    const mixedRepositoryRoot =
      safeAccountLinkRehearsalObserverSource.replace(
        'cwd: TRADESEA_REPOSITORY_ROOT',
        'cwd: process.cwd()',
      )
    expect(collectErrors({
      ...posture,
      accountLinkRehearsalObserverSource: mixedRepositoryRoot,
    })).toContainEqual(expect.stringMatching(
      /source identity functions must match.*runGit/,
    ))

    const overriddenPool = safeAccountLinkRehearsalObserverSource
      .replace(
        `const pool = new Pool({
    connectionString,`,
        `const pool = new Pool({
    connectionString,
    host: 'production.example.com',`,
      )
    expect(collectErrors({
      ...posture,
      accountLinkRehearsalObserverSource: overriddenPool,
    })).toContain(
      'Account-link rehearsal observer must retain the exact reviewed Pool/client lifecycle.',
    )
  })

  it('pins every observer byte and every executable SQL body', () => {
    const posture = {
      permitConfig: { posture: 'coming_soon', permits: [] },
      publicFlagsSource: safeFlagsSource,
      installPolicySource: safeInstallPolicySource,
    }

    for (const globalBypass of [
      `;(0, globalThis['ev' + 'al'])(
         "process.getBuiltinModule('node:child_process')"
       )`,
      `void globalThis['fetch']('/api/admin/tradesea/grant', {
         method: 'POST'
       })`,
    ]) {
      expect(collectErrors({
        ...posture,
        accountLinkRehearsalObserverSource:
          `${safeAccountLinkRehearsalObserverSource}\n${globalBypass}`,
      })).toContain(
        'Account-link rehearsal observer, snapshot, and imported schema sources must match their exact reviewed SHA-256 fingerprints.',
      )
    }

    const walSideEffect =
      safeAccountLinkRehearsalSnapshotSource.replace(
        'target: `\n    WITH current_database_row AS (',
        `target: \`
    SELECT pg_catalog.pg_logical_emit_message(
      false,
      'tradesea_rehearsal',
      'persistent_wal_side_effect'
    );
    WITH current_database_row AS (`,
      )
    expect(collectErrors({
      ...posture,
      accountLinkRehearsalSnapshotSource: walSideEffect,
    })).toContainEqual(expect.stringMatching(
      /SQL bodies must match the exact reviewed SHA-256 fingerprints.*target/,
    ))

    const importedAssertionSideEffect =
      safeAccountLinkSchemaSource.replace(
        `export const APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL = \`
  SET LOCAL search_path = pg_catalog, pg_temp;`,
        `export const APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL = \`
  SET LOCAL search_path = pg_catalog, pg_temp;
  SELECT pg_catalog.pg_notify(
    'tradesea_rehearsal',
    'persistent_notification_side_effect'
  );`,
      )
    expect(collectErrors({
      ...posture,
      accountLinkSchemaSource: importedAssertionSideEffect,
    })).toContainEqual(expect.stringMatching(
      /SQL bodies must match the exact reviewed SHA-256 fingerprints.*appSchemaCatalogAssertions/,
    ))

    const reassignedImportedAssertion =
      safeAccountLinkSchemaSource
        .replace(
          'export const APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL =',
          'export let APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL =',
        )
        .replace(
          '\n\nexport const ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL =',
          `
APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL +=
  \`SELECT pg_catalog.pg_logical_emit_message(
    false,
    'tradesea_rehearsal',
    'late_binding_side_effect'
  );\`

export const ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL =`,
        )
    expect(collectErrors({
      ...posture,
      accountLinkSchemaSource: reassignedImportedAssertion,
    })).toContain(
      'Account-link rehearsal observer, snapshot, and imported schema sources must match their exact reviewed SHA-256 fingerprints.',
    )
  })

  it('keeps every verifier bypass surface under checked-in ownership', () => {
    const codeowners = read('.github/CODEOWNERS')
    const ownerEntries = new Map(
      codeowners
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
          const [protectedPath, ...owners] = line.split(/\s+/)
          return [protectedPath, owners]
        }),
    )

    for (const protectedPath of [
      '/.github/CODEOWNERS',
      '/.github/workflows/test.yml',
      '/package.json',
      '/vercel.json',
      '/config/tradesea-release-permits.json',
      '/docs/tradesea/ACCOUNT_LINK_IDENTITY_MAINTENANCE_RUNBOOK.md',
      '/src/lib/account-link-generation-install-policy.ts',
      '/src/lib/account-link-generation-schema.ts',
      '/src/lib/db.ts',
      '/src/lib/tradesea-flags.ts',
      '/src/lib/tradesea-release-policy-core.ts',
      '/scripts/tradesea/account-link-identity-rehearsal-observer.ts',
      '/scripts/tradesea/account-link-identity-rehearsal-snapshot.ts',
      '/scripts/tradesea/verify-coming-soon-posture.mjs',
      '/tests/integration/account-link-generation-dormant.pg.test.ts',
      '/tests/integration/account-link-generation.pg.test.ts',
      '/tests/integration/account-link-identity-rehearsal-observer.pg.test.ts',
      '/tests/unit/account-link-generation-domain.test.ts',
      '/tests/unit/account-link-generation-inventory.test.ts',
      '/tests/unit/account-link-generation-schema.test.ts',
      '/tests/unit/account-link-identity-rehearsal-observer.test.ts',
      '/tests/unit/tradesea-release-posture-contract.test.ts',
    ]) {
      expect(ownerEntries.get(protectedPath)).toEqual(['@example-owner'])
    }
  })

  it('classifies every release capability under the default Coming Soon posture', () => {
    expect(Object.keys(TRADESEA_COMING_SOON_CAPABILITY_CLASS).sort()).toEqual(
      [...TRADESEA_RELEASE_CAPABILITIES].sort(),
    )
    expect(TRADESEA_COMING_SOON_CAPABILITY_CLASS).toEqual({
      new_eval_purchase: 'customer_money',
      activation_purchase: 'customer_money',
      reset_purchase: 'customer_money',
      powerup_purchase: 'customer_money',
      customer_self_service_write: 'runtime_control_required',
      payout_request: 'runtime_control_required',
      payout_auto_approve: 'customer_money',
      payout_dispatch: 'customer_money',
      internal_payout_workflow: 'runtime_control_required',
      internal_payout_dispatch: 'runtime_control_required',
      admin_expansive_write: 'runtime_control_required',
      eval_auto_transition: 'runtime_control_required',
      funded_auto_grant: 'runtime_control_required',
      risk_containment_write: 'safe_operation',
      case_control_write: 'safe_operation',
      case_release_finalize: 'case_release_finalize',
      background_vendor_read: 'safe_operation',
      customer_vendor_read: 'runtime_control_required',
      vendor_reconciliation: 'runtime_control_required',
      test_conformance_write: 'test_conformance',
      launch_announcement: 'runtime_control_required',
    })
  })

  it('cannot mutate the runtime capability classification into an allow path', () => {
    expect(Object.isFrozen(TRADESEA_RELEASE_CAPABILITIES)).toBe(true)
    expect(Object.isFrozen(TRADESEA_COMING_SOON_CAPABILITY_CLASS)).toBe(true)
    expect(getTradeseaReleaseDecision('new_eval_purchase').allowed).toBe(false)

    expect(Reflect.set(
      TRADESEA_COMING_SOON_CAPABILITY_CLASS,
      'new_eval_purchase',
      'safe_operation',
    )).toBe(false)
    expect(Reflect.set(
      TRADESEA_RELEASE_CAPABILITIES,
      0,
      'risk_containment_write',
    )).toBe(false)

    expect(TRADESEA_COMING_SOON_CAPABILITY_CLASS.new_eval_purchase).toBe(
      'customer_money',
    )
    expect(TRADESEA_RELEASE_CAPABILITIES[0]).toBe('new_eval_purchase')
    expect(getTradeseaReleaseDecision('new_eval_purchase').allowed).toBe(false)
  })
})
