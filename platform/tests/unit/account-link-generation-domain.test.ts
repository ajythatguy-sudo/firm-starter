import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { mapDatabaseEpochString } from '@/lib/db'

const root = path.join(__dirname, '../..')
const dbSource = fs.readFileSync(
  path.join(root, 'src/lib/db.ts'),
  'utf8',
)

describe('account-link identity domain mapping', () => {
  it('preserves PostgreSQL BIGINT authority beyond Number.MAX_SAFE_INTEGER', () => {
    expect(
      mapDatabaseEpochString(
        '9007199254740993',
        'test.incarnation',
        false,
      ),
    ).toBe('9007199254740993')
    expect(
      mapDatabaseEpochString(
        '9223372036854775807',
        'test.generation',
        true,
      ),
    ).toBe('9223372036854775807')
    expect(
      mapDatabaseEpochString(
        9007199254740993n,
        'test.incarnation',
        false,
      ),
    ).toBe('9007199254740993')
  })

  it('allows canonical generation zero but never an incarnation zero', () => {
    expect(
      mapDatabaseEpochString('0', 'test.generation', true),
    ).toBe('0')
    expect(() =>
      mapDatabaseEpochString('0', 'test.incarnation', false),
    ).toThrow(/canonical PostgreSQL BIGINT authority/)
  })

  it.each([
    1,
    Number.MAX_SAFE_INTEGER,
    9007199254740992,
    -1,
    1.5,
    '',
    '00',
    '01',
    '-1',
    '+1',
    ' 1',
    '1 ',
    '9223372036854775808',
    {},
  ])('rejects a lossy or noncanonical authority value: %p', value => {
    expect(() =>
      mapDatabaseEpochString(value, 'test.epoch', true),
    ).toThrow(/canonical PostgreSQL BIGINT authority/)
  })

  it('allows absence only for rolling-schema compatibility', () => {
    expect(
      mapDatabaseEpochString(undefined, 'test.epoch', true),
    ).toBeUndefined()
    expect(
      mapDatabaseEpochString(null, 'test.epoch', false),
    ).toBeUndefined()
  })

  it('maps all four columns without Number, parseInt, or fallback-to-zero', () => {
    for (const token of [
      "row.volumetrica_identity_incarnation,\n      'users.volumetrica_identity_incarnation',\n      false",
      "row.volumetrica_identity_generation,\n      'users.volumetrica_identity_generation',\n      true",
      "row.account_identity_incarnation,\n      'accounts.account_identity_incarnation',\n      false",
      "row.account_link_generation,\n      'accounts.account_link_generation',\n      true",
    ]) {
      expect(dbSource).toContain(token)
    }

    const mapperStart = dbSource.indexOf('function mapUserRow(')
    const mapperEnd = dbSource.indexOf(
      'export async function setDailyWireOptOut',
      mapperStart,
    )
    const accountMapperStart = dbSource.indexOf('function mapAccountRow(')
    const accountMapperEnd = dbSource.indexOf(
      '/**\n * Set or clear admin trading-day',
      accountMapperStart,
    )
    const mapperSource =
      dbSource.slice(mapperStart, mapperEnd)
      + dbSource.slice(accountMapperStart, accountMapperEnd)

    expect(mapperSource).not.toMatch(
      /Number\s*\(\s*row\.(?:account|volumetrica)_identity_/,
    )
    expect(mapperSource).not.toMatch(
      /parseInt\s*\(\s*row\.(?:account|volumetrica)_identity_/,
    )
    expect(mapperSource).not.toMatch(
      /(?:account|volumetrica)_identity_(?:incarnation|generation)\s*\?\?\s*0/,
    )
  })

  it('returns inserted users/accounts through canonical row mappers', () => {
    const createUser = dbSource.slice(
      dbSource.indexOf('export async function createUser('),
      dbSource.indexOf('export async function getUsers('),
    )
    const createPasswordlessUser = dbSource.slice(
      dbSource.indexOf('export async function createPasswordlessUser('),
      dbSource.indexOf(
        '// ─────────────────────────────────────────────────────────────────────────',
        dbSource.indexOf('export async function createPasswordlessUser('),
      ),
    )
    const createAccount = dbSource.slice(
      dbSource.indexOf('export async function createAccount('),
      dbSource.indexOf(
        'export async function setAccountMarketing(',
        dbSource.indexOf('export async function createAccount('),
      ),
    )

    for (const source of [
      createUser,
      createPasswordlessUser,
      createAccount,
    ]) {
      expect(source).toContain('RETURNING *')
    }
    expect(createUser).toContain('return mapUserRow(inserted.rows[0])')
    expect(createPasswordlessUser).toContain(
      'return mapUserRow(inserted.rows[0])',
    )
    expect(createAccount).toContain(
      'return mapAccountRow(inserted.rows[0])',
    )
    expect(dbSource).toContain(
      'cartIndex: row.cart_index == null',
    )
    expect(dbSource).toContain(
      'cartTotalCount: row.cart_total_count == null',
    )
  })
})
