import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.join(__dirname, '../..')
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8')

const tradeseaLanding = read('src/app/accounts/tradesea/page.tsx')
const dashboardCheckout = read('src/app/dashboard/checkout/page.tsx')

const UNSUPPORTED_TRADESEA_PROMISES = [
  {
    label: 'season/date launch promise',
    pattern: /\blaunch(?:ing|es)?\s+(?:this\s+)?(?:spring|summer|fall|autumn|winter)\b|\blaunch(?:ing|es)?\s+on\s+\w+/i,
  },
  {
    label: 'payout-time SLA',
    pattern: /\b24\s*[-–—]\s*48\s*(?:h|hr|hrs|hour|hours)\b/i,
  },
  {
    label: 'credential-delivery SLA',
    pattern: /\bcredentials?\b[^\n.]{0,80}\bwithin minutes\b/i,
  },
  {
    label: 'automatic funded provisioning',
    pattern: /\b(?:funded account\b[^\n.]{0,80}\bprovisioned automatically|automatically provisioned funded account|auto[- ]funded)\b/i,
  },
  {
    label: 'uncommitted waitlist discount',
    pattern: /\b(?:early[- ]access|launch[- ]day|launch)\s+pricing\b/i,
  },
] as const

describe('active TradeSea public copy remains honest during Coming Soon', () => {
  it.each(UNSUPPORTED_TRADESEA_PROMISES)(
    'does not publish a $label',
    ({ pattern }) => {
      expect(tradeseaLanding).not.toMatch(pattern)
    },
  )

  it('does not advertise R|Trader Pro or a Rithmic download host', () => {
    expect(tradeseaLanding).not.toMatch(/\bR\s*\|\s*Trader\b|\bRTrader\b/i)
    expect(tradeseaLanding.toLowerCase()).not.toContain('downloads.rithmic.com')
  })

  it('contains no dormant TradeSea checkout or registration rail', () => {
    expect(tradeseaLanding).not.toContain('/api/checkout/tradesea')
    expect(tradeseaLanding).not.toMatch(/\/register\?[^'"]*tradesea/i)
    expect(tradeseaLanding).not.toMatch(/\bstartCheckout\b/)
  })

  it('does not claim pre-launch popularity or present planned terms as final', () => {
    expect(tradeseaLanding).not.toMatch(/\bmost popular\b/i)
    expect(tradeseaLanding).not.toContain('You keep 90% of profits')
    expect(tradeseaLanding).not.toContain('All tiers include the same Rithmic features')
    expect(tradeseaLanding).toContain('Planned 90 / 10')
    expect(tradeseaLanding).toContain('Final product terms will be published')
  })

  it('keeps the dashboard TradeSea tile aligned with the Tradesea web app', () => {
    const tileLine = dashboardCheckout
      .split('\n')
      .find((line) => line.includes("name: 'Tradesea'"))

    expect(tileLine).toBeDefined()
    expect(tileLine).toContain('Tradesea web app')
    expect(tileLine).not.toMatch(/\bR\s*\|\s*Trader\b|\bRTrader\b/i)
  })
})
