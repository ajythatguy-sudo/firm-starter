import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('admin reactivation stamp coverage', () => {
  it('the generic enable exit of the admin Volumetrica route stamps admin_reactivated_at', () => {
    const route = source('src/app/api/admin/accounts/volumetrica/route.ts')

    const genericAt = route.indexOf('// Generic result handling for enable/disable')
    expect(genericAt).toBeGreaterThan(-1)
    const stampSites = [...route.matchAll(/stampAdminReactivated\(localAccount\.id\)/g)].map(m => m.index ?? -1)
    expect(stampSites.length).toBeGreaterThanOrEqual(2)
    expect(stampSites.some(i => i > genericAt)).toBe(true)

    const activeGates = (route.match(/(newLocalStatus|resolvedLocalStatus) === 'active'/g) ?? []).length
    expect(activeGates).toBeGreaterThanOrEqual(2)
  })

  it('the admin status PUT stamps on manual active', () => {
    const route = source('src/app/api/admin/accounts/route.ts')
    expect(route).toContain("if (status === 'active')")
    expect(route).toContain('stampAdminReactivated(accountId)')
  })

  it('the stamp helper grants the fresh window AND clears the inactivity-closure marker', () => {
    const lib = source('src/lib/admin-reactivation.ts')

    expect(lib).toMatch(/UPDATE accounts SET admin_reactivated_at = NOW\(\), inactivity_closed_at = NULL WHERE id = \$1/)

    expect(lib).toContain('ADD COLUMN IF NOT EXISTS admin_reactivated_at TIMESTAMPTZ')
    expect(lib).toContain('ADD COLUMN IF NOT EXISTS inactivity_closed_at TIMESTAMPTZ')
  })

  it('the Vol ENABLED webhook echo stamps (back-office enable must not re-loop)', () => {
    const hook = source('src/app/api/webhooks/volumetrica/route.ts')

    const enabledAt = hook.indexOf('── Enabled (status 1) ──')
    expect(enabledAt).toBeGreaterThan(-1)
    const stampAt = hook.indexOf('stampAdminReactivated(account.id)')
    expect(stampAt).toBeGreaterThan(enabledAt)
  })

  it('the close-inactive cron anchors the idle window on admin_reactivated_at', () => {
    const cron = source('src/app/api/cron/close-inactive-accounts/route.ts')
    expect(cron).toContain('a.admin_reactivated_at')
    expect(cron).toContain('r.admin_reactivated_at ? new Date(r.admin_reactivated_at).getTime() : 0')
  })
})
