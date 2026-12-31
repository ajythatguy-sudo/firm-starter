import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

describe('manual payout payment authority retirement', () => {
  const proposeRoutes = [
    'src/app/api/admin/payouts/[payoutId]/mercury-propose/route.ts',
    'src/app/api/admin/payouts/[payoutId]/wise-propose/route.ts',
  ]
  const retryRoutes = [
    'src/app/api/admin/payouts/[payoutId]/mercury-retry/route.ts',
    'src/app/api/admin/payouts/[payoutId]/wise-retry/route.ts',
  ]

  it.each(proposeRoutes)('%s returns 410 before schema/data work for every non-cron call', route => {
    const routeSource = source(route)
    const retired = routeSource.indexOf("code: 'manual_payout_dispatch_retired'")
    const schemaWork = routeSource.indexOf(
      'await assertPayoutMoneyAuthoritySchemaReady()',
    )

    expect(retired).toBeGreaterThan(-1)
    expect(routeSource).toContain('{ status: 410 }')
    expect(schemaWork).toBeGreaterThan(retired)
    expect(routeSource).not.toContain('await ensureSchema()')
    expect(routeSource).not.toContain("from '@/lib/auth'")
    expect(routeSource).not.toContain('verifyToken(')
    expect(routeSource).not.toContain('crypto.randomUUID')
    expect(routeSource).not.toContain('manual_propose_enabled')
  })

  it.each(retryRoutes)('%s is a side-effect-free permanent 410 tombstone', route => {
    const routeSource = source(route)

    expect(routeSource).toContain("code: 'manual_payout_retry_retired'")
    expect(routeSource).toContain('{ status: 410 }')
    expect(routeSource).not.toContain('@vercel/postgres')
    expect(routeSource).not.toContain("from '@/lib/db'")
    expect(routeSource).not.toContain('await ensureSchema')
    expect(routeSource).not.toContain('fetch(')
    expect(routeSource).not.toContain('sql.query')
  })

  it('keeps the compatibility key false but removes it from every authority path', () => {
    expect(source('config/bot/bot-policy.yaml')).toContain('manual_propose_enabled: false')
    expect(source('src/lib/claude-config.ts')).toContain('manual_propose_enabled')

    const api = source('src/app/api/admin/payouts/route.ts')
    const ui = source('src/components/admin/LegacyAdminPage.tsx')
    expect(api).not.toContain('manualProposeEnabled')
    expect(api).not.toContain('manual_propose_enabled')
    expect(ui).not.toContain('manualProposeEnabled')
    expect(ui).not.toContain('mercury-retry')
    expect(ui).not.toContain('wise-retry')
  })
})
