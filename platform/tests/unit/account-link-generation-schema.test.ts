import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  ACCOUNT_IDENTITY_INCARNATION_SEQUENCE,
  ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
  ACCOUNT_LINK_IDENTITY_MIGRATION_KEY,
  ACCOUNT_LINK_IDENTITY_OBJECT_NAMES,
  ACCOUNT_LINK_IDENTITY_SCHEMA_SQL,
  APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
  IDENTITY_INCARNATION_ALLOCATION_TABLE,
  KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY,
  VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE,
} from '@/lib/account-link-generation-schema'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')
const compact = (source: string) =>
  source.replace(/\s+/g, ' ').trim()
const compactLower = (source: string) =>
  compact(source).toLowerCase()

const catalogOffset = ACCOUNT_LINK_IDENTITY_SCHEMA_SQL.lastIndexOf(
  ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
)
if (catalogOffset < 0) {
  throw new Error(
    'Account-link migration must finish with its catalog assertion',
  )
}
const installSql = ACCOUNT_LINK_IDENTITY_SCHEMA_SQL.slice(
  0,
  catalogOffset,
)

function countMatches(source: string, pattern: RegExp): number {
  return source.match(pattern)?.length ?? 0
}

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

function expectInOrder(source: string, tokens: readonly string[]): void {
  let previous = -1
  for (const token of tokens) {
    const current = source.indexOf(token, previous + 1)
    expect(current, `missing or out-of-order token: ${token}`)
      .toBeGreaterThan(previous)
    previous = current
  }
}

describe('account-link identity schema foundation', () => {
  it('pins the versioned object inventory', () => {
    expect(ACCOUNT_LINK_IDENTITY_MIGRATION_KEY).toBe(
      '2026-08-01-account-link-identity-generation-foundation-v1',
    )
    expect(ACCOUNT_IDENTITY_INCARNATION_SEQUENCE).toBe(
      'account_identity_incarnation_seq',
    )
    expect(VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE).toBe(
      'volumetrica_identity_incarnation_seq',
    )
    expect(IDENTITY_INCARNATION_ALLOCATION_TABLE).toBe(
      'provider_identity_incarnation_allocations',
    )
    expect(ACCOUNT_LINK_IDENTITY_OBJECT_NAMES).toEqual({
      allocationTable: 'provider_identity_incarnation_allocations',
      sequences: [
        'account_identity_incarnation_seq',
        'volumetrica_identity_incarnation_seq',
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
    })
  })

  it('installs one fail-closed, least-privilege authority topology', () => {
    const installed = compactLower(installSql)

    expect(installed).toContain(
      'set local search_path = pg_catalog, pg_temp;',
    )
    expect(installed).toContain(
      'lock table public.users, public.accounts in access exclusive mode;',
    )
    expect(installed).not.toContain('if not exists')
    expect(installed).not.toContain('create or replace')
    expect(installed).not.toMatch(/\bgrant\b/)

    expect(countMatches(installSql, /\bCREATE FUNCTION\b/g)).toBe(7)
    expect(countMatches(installSql, /\bCREATE TRIGGER\b/g)).toBe(8)
    expect(
      countMatches(installSql, /\bENABLE ALWAYS TRIGGER\b/g),
    ).toBe(8)
    expect(
      countMatches(installSql, /\bREVOKE ALL ON FUNCTION\b/g),
    ).toBe(7)
    expect(
      countMatches(installSql, /\bREVOKE ALL ON SEQUENCE\b/g),
    ).toBe(2)
    expect(countMatches(installSql, /\bSECURITY DEFINER\b/g)).toBe(2)
    expect(countMatches(installSql, /\bSECURITY INVOKER\b/g)).toBe(5)
    expect(
      countMatches(
        installSql,
        /\bSET search_path = pg_catalog, pg_temp\b/g,
      ),
    ).toBe(7)

    const accountAllocator = sourceBetween(
      installSql,
      'CREATE FUNCTION public.allocate_account_identity_incarnation()',
      'CREATE FUNCTION public.reject_account_identity_authority_update()',
    )
    const ownerAllocator = sourceBetween(
      installSql,
      'CREATE FUNCTION public.allocate_user_volumetrica_identity_incarnation()',
      'CREATE FUNCTION\n    public.reject_user_volumetrica_identity_authority_update()',
    )
    expect(accountAllocator).toContain('SECURITY DEFINER')
    expect(ownerAllocator).toContain('SECURITY DEFINER')
    expect(accountAllocator).not.toContain('SECURITY INVOKER')
    expect(ownerAllocator).not.toContain('SECURITY INVOKER')
  })

  it('allocates persistent incarnations and backfills the ledger atomically', () => {
    const installed = compactLower(installSql)

    for (const sequence of [
      ACCOUNT_IDENTITY_INCARNATION_SEQUENCE,
      VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE,
    ]) {
      expect(installed).toContain(
        `create sequence public.${sequence} as pg_catalog.int8 `
        + 'increment by 1 minvalue 1 maxvalue 9223372036854775807 '
        + 'start with 1 cache 1 no cycle owned by none;',
      )
    }

    for (const token of [
      'add column account_identity_incarnation pg_catalog.int8',
      'add column account_link_generation pg_catalog.int8',
      'add column volumetrica_identity_incarnation pg_catalog.int8',
      'add column volumetrica_identity_generation pg_catalog.int8',
      'primary key (identity_kind, incarnation)',
      "identity_kind in ('account', 'volumetrica_owner')",
      'check (incarnation > 0)',
      'alter column account_identity_incarnation set not null',
      'alter column account_identity_incarnation drop default',
      'alter column account_link_generation set default 0',
      'check (account_link_generation >= 0)',
      'alter column volumetrica_identity_incarnation set not null',
      'alter column volumetrica_identity_incarnation drop default',
      'alter column volumetrica_identity_generation set default 0',
      'check (volumetrica_identity_generation >= 0)',
    ]) {
      expect(installed).toContain(token)
    }

    expectInOrder(installed, [
      'create table public.provider_identity_incarnation_allocations',
      'update public.accounts set account_identity_incarnation',
      "select 'account', account.id::pg_catalog.text",
      'update public.users set volumetrica_identity_incarnation',
      "select 'volumetrica_owner', app_user.id::pg_catalog.text",
      'alter table public.accounts alter column account_identity_incarnation set not null',
      'alter table public.users alter column volumetrica_identity_incarnation set not null',
    ])

    const accountAllocator = compactLower(sourceBetween(
      installSql,
      'CREATE FUNCTION public.allocate_account_identity_incarnation()',
      'CREATE FUNCTION public.reject_account_identity_authority_update()',
    ))
    const ownerAllocator = compactLower(sourceBetween(
      installSql,
      'CREATE FUNCTION public.allocate_user_volumetrica_identity_incarnation()',
      'CREATE FUNCTION\n    public.reject_user_volumetrica_identity_authority_update()',
    ))
    for (const [allocator, sequence, kind] of [
      [
        accountAllocator,
        ACCOUNT_IDENTITY_INCARNATION_SEQUENCE,
        'account',
      ],
      [
        ownerAllocator,
        VOLUMETRICA_IDENTITY_INCARNATION_SEQUENCE,
        'volumetrica_owner',
      ],
    ] as const) {
      expect(allocator).toContain(
        `pg_catalog.nextval( 'public.${sequence}'::pg_catalog.regclass )`,
      )
      expect(allocator).toContain(
        'insert into public.provider_identity_incarnation_allocations',
      )
      expect(allocator).toContain(`values ( '${kind}', new.id::pg_catalog.text`)
    }

    expect(installed).toContain(
      'before update or delete on public.provider_identity_incarnation_allocations',
    )
    expect(installed).toContain(
      'before truncate on public.provider_identity_incarnation_allocations',
    )
  })

  it('advances generations on byte-exact raw identity changes only', () => {
    const accountAdvance = compactLower(sourceBetween(
      installSql,
      'CREATE FUNCTION public.advance_account_link_generation()',
      'CREATE FUNCTION public.allocate_user_volumetrica_identity_incarnation()',
    ))
    const ownerAdvance = compactLower(sourceBetween(
      installSql,
      'CREATE FUNCTION public.advance_user_volumetrica_identity_generation()',
      'CREATE FUNCTION public.reject_provider_identity_allocation_mutation()',
    ))

    expect(accountAdvance).toContain(
      'new.account_identity_incarnation is distinct from old.account_identity_incarnation',
    )
    expect(accountAdvance).toContain(
      'new.account_link_generation is distinct from old.account_link_generation',
    )
    for (const column of [
      'user_id',
      'provider',
      'volumetrica_account_id',
      'external_account_id',
      'external_user_id',
    ]) {
      expect(accountAdvance).toMatch(
        new RegExp(
          `pg_catalog\\.convert_to\\(\\s*new\\.${column}`
          + `::pg_catalog\\.text,\\s*'utf8'\\s*\\)`,
        ),
      )
      expect(accountAdvance).toMatch(
        new RegExp(
          `pg_catalog\\.convert_to\\(\\s*old\\.${column}`
          + `::pg_catalog\\.text,\\s*'utf8'\\s*\\)`,
        ),
      )
    }
    expect(accountAdvance).toContain(
      'new.account_link_generation := old.account_link_generation + 1::pg_catalog.int8',
    )

    expect(ownerAdvance).toContain(
      'new.volumetrica_identity_incarnation is distinct from old.volumetrica_identity_incarnation',
    )
    expect(ownerAdvance).toContain(
      'new.volumetrica_identity_generation is distinct from old.volumetrica_identity_generation',
    )
    expect(ownerAdvance).toContain(
      "pg_catalog.convert_to( new.volumetrica_user_id::pg_catalog.text, 'utf8' ) is distinct from pg_catalog.convert_to( old.volumetrica_user_id::pg_catalog.text, 'utf8' )",
    )
    for (const unrelated of [
      'volumetrica_account_id',
      'external_account_id',
      'external_user_id',
      'new.provider',
      'new.user_id',
    ]) {
      expect(ownerAdvance).not.toContain(unrelated)
    }

    for (const advance of [accountAdvance, ownerAdvance]) {
      expect(advance).toContain(
        '9223372036854775807::pg_catalog.int8',
      )
      expect(advance).toContain("using errcode = '22003'")
    }

    expect(compactLower(installSql)).toContain(
      'before update of account_identity_incarnation, account_link_generation on public.accounts',
    )
    expect(compactLower(installSql)).toContain(
      'before update of volumetrica_identity_incarnation, volumetrica_identity_generation on public.users',
    )
  })

  it('keeps normalized provider lookup indexes deliberately nonunique', () => {
    const installed = compactLower(installSql)

    for (const indexName of [
      'idx_accounts_normalized_volumetrica_account_id',
      'idx_users_normalized_volumetrica_user_id',
    ]) {
      expect(installed).toContain(`create index ${indexName}`)
      expect(installed).not.toContain(`create unique index ${indexName}`)
    }
    expect(installed).toContain(
      'pg_catalog.lower( pg_catalog.btrim(volumetrica_account_id::pg_catalog.text) collate pg_catalog."c" )',
    )
    expect(installed).toContain(
      'pg_catalog.lower( pg_catalog.btrim(volumetrica_user_id::pg_catalog.text) collate pg_catalog."c" )',
    )
    expect(installed).toContain(
      "nullif( pg_catalog.btrim( volumetrica_account_id::pg_catalog.text ), ''::pg_catalog.text ) is not null",
    )
    expect(installed).toContain(
      "nullif( pg_catalog.btrim(volumetrica_user_id::pg_catalog.text), ''::pg_catalog.text ) is not null",
    )

    const normalizedCatalog = compactLower(sourceBetween(
      ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
      'WITH expected(\n      relation_name,\n      index_name,\n      expression,\n      predicate',
      'IF EXISTS (\n      SELECT 1\n        FROM public.accounts',
    ))
    for (const token of [
      'installed.indisunique is true',
      'installed.indnullsnotdistinct is true',
      'installed.indisvalid is false',
      'installed.indisready is false',
      'installed.indislive is false',
      "installed.indkey::pg_catalog.text is distinct from '0'",
      'installed.indexprs is null',
      'installed.indpred is null',
      'pg_catalog.pg_get_expr( installed.indexprs, installed.indrelid ) is distinct from expected.expression',
      'pg_catalog.pg_get_expr( installed.indpred, installed.indrelid ) is distinct from expected.predicate',
      "operator_class.opcname is distinct from 'text_ops'",
      "key_collation.collname is distinct from 'c'",
    ]) {
      expect(normalizedCatalog).toContain(token)
    }

    expect(installed).toContain(
      'create unique index uq_accounts_account_identity_incarnation',
    )
    expect(installed).toContain(
      'create unique index uq_users_volumetrica_identity_incarnation',
    )
  })

  it('recertifies exact mutable catalog state and allocation high-water marks', () => {
    const catalog = compactLower(
      ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL,
    )

    for (const token of [
      'relation.relpersistence',
      'installed.attnotnull is false',
      "installed.atttypid is distinct from 'pg_catalog.int8'::pg_catalog.regtype",
      'pg_catalog.pg_get_expr( installed_default.adbin, installed_default.adrelid )',
      'pg_catalog.pg_get_constraintdef( installed.oid, false )',
      'installed.convalidated is false',
      'installed.seqtypid is distinct from',
      'installed.seqcache is distinct from 1',
      'installed.seqcycle is true',
      "ownership.deptype in ('a', 'i')",
      'privilege.grantee <> installed_relation.relowner',
      'installed.prosrc is distinct from expected.function_source',
      'installed.proconfig is distinct from',
      'installed.prosecdef is distinct from expected.security_definer',
      'privilege.grantee <> installed.proowner',
      'identity-allocation ledger privileges are invalid',
      'account-link identity inheritance or rewrite rules are invalid',
      'from pg_catalog.pg_inherits as inheritance',
      'from pg_catalog.pg_rewrite as rewrite_rule',
      "installed.tgenabled <> 'a'",
      'installed.tgtype is distinct from expected.trigger_type',
      'installed.tgattr::pg_catalog.text is distinct from protected.attribute_numbers',
      'accounts or users has an unexpected before row identity trigger',
      "installed.tgname = 'trg_users_kyc_payout_rail_guard'",
      "'public.enforce_kyc_reset_payout_rail_guard()'",
      "'kyc_status', 'kyc_provider', 'kyc_provider_id'",
      "guard_language.lanname = 'plpgsql'",
      "guard_function.proowner = ( select guard_relation.relowner",
      "guard_function.provolatile = 'v'",
      "guard_function.proparallel = 'u'",
      'guard_function.proacl is null',
      'guard_function.prosrc is not distinct from',
      compactLower(KYC_PAYOUT_RAIL_GUARD_FUNCTION_BODY),
      'identity-allocation ledger has an unexpected trigger',
      'a live account lacks its committed incarnation allocation',
      'a live user lacks its committed volumetrica incarnation allocation',
      'select last_value, is_called',
      'account_sequence_last < account_high_water',
      'owner_sequence_last < owner_high_water',
    ]) {
      expect(catalog).toContain(token)
    }

    expect(catalog).toContain(
      'provider_identity_incarnation_allocations_pkey',
    )
    expect(catalog).toContain(
      'identity-allocation ledger has an unexpected dependency',
    )
    expect(
      ACCOUNT_LINK_IDENTITY_SCHEMA_SQL.trimEnd().endsWith(
        ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL.trim(),
      ),
    ).toBe(true)
  })

  it('takes the fixed global migration lock before trusting any marker', () => {
    const db = read('src/lib/db.ts')
    const helper = sourceBetween(
      db,
      'async function runAccountLinkIdentitySchemaMigrationOnce(',
      'export async function ensureSchema(',
    )

    expect(countMatches(
      helper,
      /app-schema-migration:global:v1/g,
    )).toBe(1)
    expectInOrder(helper, [
      "client.query('BEGIN ISOLATION LEVEL READ COMMITTED')",
      "['app-schema-migration:global:v1']",
      'client.query(APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL)',
      '[`app-schema-migration:${ACCOUNT_LINK_IDENTITY_MIGRATION_KEY}`]',
      'FROM ONLY public.app_schema_migrations',
      'client.query(ACCOUNT_LINK_IDENTITY_SCHEMA_SQL)',
      "client.query(\n        'SET LOCAL search_path = pg_catalog, pg_temp'",
      'INSERT INTO public.app_schema_migrations (migration_key)',
      "client.query('COMMIT')",
    ])
    expect(helper).toContain("client.query('ROLLBACK')")
    expect(helper).toContain('client.release(discardClient)')
    expect(countMatches(
      helper,
      /pg_catalog\.convert_to\(/g,
    )).toBe(2)
    expect(helper).toMatch(
      /pg_catalog\.convert_to\(\s*migration_key::pg_catalog\.text,\s*'UTF8'\s*\)\s*OPERATOR\(pg_catalog\.=\)\s*pg_catalog\.convert_to\(\s*\$1::pg_catalog\.text,\s*'UTF8'\s*\)/,
    )
    expect(countMatches(
      db,
      /pg_catalog\.convert_to\(\s*migration_key::pg_catalog\.text,\s*'UTF8'\s*\)\s*OPERATOR\(pg_catalog\.=\)\s*pg_catalog\.convert_to\(\s*\$1::pg_catalog\.text,\s*'UTF8'\s*\)/g,
    )).toBe(2)

    const historicalHelper = sourceBetween(
      db,
      'async function runSchemaMigrationOnce(',
      'async function runAccountLinkIdentitySchemaMigrationOnce(',
    )
    expect(historicalHelper).not.toContain(
      'app-schema-migration:global:v1',
    )
    expect(historicalHelper).not.toContain(
      'APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
    )
    expect(historicalHelper).toContain(
      "'app-schema-migration:' || $1::text",
    )

    const markerCatalog = compactLower(
      APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL,
    )
    for (const token of [
      'set local search_path = pg_catalog, pg_temp',
      "pg_catalog.to_regclass('public.app_schema_migrations')",
      "relation.relkind = 'r'",
      "relation.relpersistence = 'p'",
      'relation.relrowsecurity is false',
      'relation.relhasrules is false',
      'app_schema_migrations inheritance or rewrite rules are invalid',
      'app_schema_migrations privileges are invalid',
      'app_schema_migrations has unexpected columns',
      'privilege.grantee <> installed.relowner',
      "'migration_key'::pg_catalog.text",
      "'applied_at'::pg_catalog.text",
      "pg_catalog.to_regtype( 'pg_catalog.varchar' )::pg_catalog.oid",
      "pg_catalog.to_regtype( 'pg_catalog.timestamptz' )::pg_catalog.oid",
      'installed.atttypid is distinct from expected.type_oid',
      "'now()'::pg_catalog.text",
      'pg_catalog.to_regcollation(',
      'installed.attcollation is distinct from expected.collation_oid',
      "installed.contype = 'p'",
      'installed.convalidated is true',
      "access_method.amname = 'btree'",
      "operator_class.opcname = 'text_ops'",
      "key_collation.collname = 'default'",
      'primary_index_shape.indoption::pg_catalog.text = \'0\'',
      'app_schema_migrations has unexpected constraints',
      'app_schema_migrations has unexpected indexes',
      'app_schema_migrations has an unexpected user trigger',
    ]) {
      expect(markerCatalog).toContain(token)
    }
  })

  it('keeps install dormant unless source-approved and recertifies a marker', () => {
    const db = read('src/lib/db.ts')
    const init = sourceBetween(
      db,
      "await safeExec('app_schema_migrations'",
      "'tradesea_grant_shape_install_v1'",
    )

    expectInOrder(init, [
      'CREATE TABLE IF NOT EXISTS public.app_schema_migrations',
      '!identityFoundationMarkerPresent',
      'ACCOUNT_LINK_IDENTITY_INSTALL_CEILING ===',
      "'maintenance_approved'",
      "'account_link_identity_generation_foundation_v1'",
      'runAccountLinkIdentitySchemaMigrationOnce()',
      'if (identityFoundationMarkerPresent)',
      "'account_link_identity_generation_catalog'",
      'sql.query(ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL)',
    ])
    expect(init).toMatch(
      /if \(\s*!identityFoundationMarkerPresent\s*&&\s*ACCOUNT_LINK_IDENTITY_INSTALL_CEILING\s*===\s*'maintenance_approved'\s*\) \{/,
    )
    expect(init).not.toContain('process.env')
    for (const imported of [
      'ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL',
      'ACCOUNT_LINK_IDENTITY_MIGRATION_KEY',
      'ACCOUNT_LINK_IDENTITY_SCHEMA_SQL',
      'APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
      'ACCOUNT_LINK_IDENTITY_INSTALL_CEILING',
    ]) {
      expect(db).toContain(imported)
    }

    const policy = read(
      'src/lib/account-link-generation-install-policy.ts',
    )
    expect(compact(policy)).toContain(
      'export const ACCOUNT_LINK_IDENTITY_INSTALL_CEILING: '
      + "AccountLinkIdentityInstallCeiling = 'disabled'",
    )
    expect(policy).not.toContain('process.env')
    expect(policy).not.toContain('globalThis')
  })

  it('does not widen the checked-in TradeSea release posture', () => {
    expect(JSON.parse(read('config/tradesea-release-permits.json')))
      .toEqual({ posture: 'coming_soon', permits: [] })
    expect(compact(read('src/lib/tradesea-flags.ts'))).toContain(
      "export const TRADESEA_PUBLIC_RELEASE_CEILING: "
      + "'coming_soon' | 'customer' = 'coming_soon'",
    )
  })
})
