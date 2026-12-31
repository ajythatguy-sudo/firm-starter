import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

const ACCOUNT_GRANT_ROUTES = [
  'src/app/api/admin/accounts/grant/route.ts',
  'src/app/api/admin/wealthcharts/grant/route.ts',
  'src/app/api/admin/tradesea/grant/route.ts',
  'src/app/api/admin/tradesea/grant-bulk/route.ts',
  'src/app/api/support/accounts/grant/route.ts',
]

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('account-grant routes gate on the fail-closed PIN', () => {
  it('every grant route exists (the list is not silently stale)', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      expect(existsSync(join(ROOT, rel)), `${rel} missing`).toBe(true)
    }
  })

  it('no grant route reads ADMIN_GRANT_PIN from the environment', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      const code = stripComments(read(rel))
      expect(code, `${rel} still reads process.env.ADMIN_GRANT_PIN`)
        .not.toMatch(/process\s*\.\s*env\s*\.\s*ADMIN_GRANT_PIN/)
    }
  })

  it('no grant route compares a PIN with a bare equality operator', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      const code = stripComments(read(rel))

      expect(code, `${rel} compares grantPin directly`)
        .not.toMatch(/grantPin\s*(===|!==|==|!=)/)
    }
  })

  it('every grant route calls verifyGrantPin and refuses on a falsy result', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      const code = stripComments(read(rel))
      expect(code, `${rel} does not import verifyGrantPin`)
        .toContain("from '@/lib/grant-pin'")
      expect(code, `${rel} does not call verifyGrantPin`)
        .toMatch(/await\s+verifyGrantPin\(/)

      expect(code, `${rel} does not refuse on a falsy PIN result`)
        .toMatch(/if\s*\(\s*!\s*grantedByName\s*\)/)
    }
  })

  it('the PIN is verified BEFORE the target lookup, so a bad PIN cannot probe emails', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      const code = stripComments(read(rel))
      const pinAt = code.search(/await\s+verifyGrantPin\(/)
      const lookupAt = code.search(/await\s+getUserByEmail\(/)
      if (lookupAt === -1) continue
      expect(pinAt, `${rel} looks up the target before verifying the PIN`)
        .toBeLessThan(lookupAt)
    }
  })

  it('the verified grantor is recorded, not just the shared admin login', () => {
    for (const rel of ACCOUNT_GRANT_ROUTES) {
      const code = stripComments(read(rel))

      const records = /setAccountGrantAudit\(/.test(code)
        || /grantedBy:\s*grantedByName/.test(code)
        || /grantedBy=\$\{grantedByName\}/.test(code)
      expect(records, `${rel} never records the verified grantor`).toBe(true)
    }
  })
})

describe('verifyGrantPin itself fails closed', () => {
  const src = read('src/lib/grant-pin.ts')

  it('returns null rather than throwing when the lookup fails', () => {

    expect(src).toMatch(/catch[\s\S]{0,120}return null/)
  })

  it('rejects a non-string or too-short PIN before any bcrypt work', () => {
    expect(src).toMatch(/typeof\s+submitted\s*!==\s*'string'[\s\S]{0,60}return null/)
  })
})
