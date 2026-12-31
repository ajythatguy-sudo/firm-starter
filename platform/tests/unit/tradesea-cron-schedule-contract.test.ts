import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

const EXPECTED_SCHEDULES = {
  '/api/cron/affiliate-auto-payouts': '0 22,23 1 * *',
  '/api/cron/affiliate-daily-report': '10 0,1 * * *',
  '/api/cron/apply-fraud-locks': '*/2 * * * *',
  '/api/cron/backfill-affiliates': '0 0 * * *',
  '/api/cron/backfill-conduct-numerics': '30 3 * * *',
  '/api/cron/bot-liveness-check': '*/10 * * * *',
  '/api/cron/cleanup': '*/15 * * * *',
  '/api/cron/close-inactive-accounts': '0 16 * * *',
  '/api/cron/compute-payout-proximity': '*/20 * * * *',
  '/api/cron/daily-business-health': '0 8 * * *',
  '/api/cron/daily-wire': '15 21 * * 1-5',
  '/api/cron/detect-missed-passes': '*/5 * * * *',
  '/api/cron/detect-multi-cart-undergrants': '17 * * * *',
  '/api/cron/dispute-deadlines': '0 14 * * *',
  '/api/cron/error-fix-sweep': '*/30 * * * *',
  '/api/cron/expire-subscriptions': '0 */6 * * *',
  '/api/cron/gen2-bump': '*/30 * * * *',
  '/api/cron/gmail-poll': '*/2 * * * *',
  '/api/cron/l2-renew': '0 8 * * *',
  '/api/cron/mae-bars-prewarm': '7,27,47 * * * *',
  '/api/cron/payout-conduct-audit': '0 15 * * *',
  '/api/cron/poll-mercury-sends': '*/5 * * * *',
  '/api/cron/poll-wise-sends': '*/5 * * * *',
  '/api/cron/payout-payment-digest': '*/15 0,1 * * *',
  '/api/cron/process-provisioning': '* * * * *',
  '/api/cron/profit-bonus-credit': '*/15 * * * *',
  '/api/cron/promote-waiting-slots': '*/10 * * * *',
  '/api/cron/purge-kyc-payloads': '45 3 * * *',
  '/api/cron/reconcile-orphans': '0 */6 * * *',
  '/api/cron/repair-stuck-initialized': '*/15 * * * *',
  '/api/cron/retry-vol-resets': '*/5 * * * *',
  '/api/cron/rithmic-cleanup': '0 */6 * * *',
  '/api/cron/rithmic-poll': '*/5 * * * *',
  '/api/cron/rithmic-sync': '*/15 * * * *',
  '/api/cron/run-discord-automations': '*/15 * * * *',
  '/api/cron/run-payout-evals': '*/5 * * * *',
  '/api/cron/sweep-stuck-credit-redemptions': '*/10 * * * *',
  '/api/cron/sync-mercury-transactions': '0 * * * *',
  '/api/cron/sync-payout-interviews': '0 9 * * *',
  '/api/cron/sync-payout-proofs': '*/30 * * * *',
  '/api/cron/sync-trades': '*/15 * * * *',
  '/api/cron/tradesea-case-controls': '*/2 * * * *',
  '/api/cron/tradesea-snapshot-freshness': '0 * * * *',
  '/api/cron/unverified-sweep': '0 10 * * *',
  '/api/cron/vol-account-reconcile': '7,22,37,52 * * * *',
  '/api/cron/vol-archive': '40 * * * *',
  '/api/cron/wc-eod-reconcile': '30 2 * * *',
  '/api/cron/wc-eval-expiry': '0 */6 * * *',
  '/api/cron/volumetrica-eval-expiry': '30 * * * *',
  '/api/cron/wc-floor-reanchor-sweep': '25 * * * *',
  '/api/cron/kyc-reconcile-stranded': '*/10 * * * *',
  '/api/cron/wc-evidence-checkpoints': '*/10 * * * *',
  '/api/cron/wc-equity-reset-reconcile': '*/5 * * * *',
  '/api/cron/wc-lifecycle': '*/10 * * * *',
  '/api/cron/wc-provisioning-recovery': '*/10 * * * *',
  '/api/cron/wc-risk-reset-confirmations': '*/5 * * * *',
  '/api/cron/wc-snapshot-freshness': '0 * * * *',
  '/api/cron/wc-support-reactivation-reconcile': '* * * * *',
  '/api/cron/wc-paid-reset-reconcile': '* * * * *',
  '/api/cron/weekly-bug-rollup': '0 14 * * 1',
  '/api/cron/withdrawal-failure-monitor': '0 * * * *',
} as const

const INTENTIONALLY_UNSCHEDULED = {
  '/api/cron/daily-security-audit':
    'daily digest email disabled by owner 2026-08-18 — route kept for manual runs',
  '/api/cron/ops-digest': 'manual/internal operations digest',
  '/api/cron/tradesea-eval-expiry':
    'TradeSea lifecycle transition remains disabled until Sequence 5',
  '/api/cron/verify-crypto': 'manual legacy crypto verification sweep',
  '/api/cron/wc-eod-report': 'manual WealthCharts report endpoint',
} as const

const TRADESEA_AFFECTING_SCHEDULES = {
  '/api/cron/apply-fraud-locks': '*/2 * * * *',
  '/api/cron/cleanup': '*/15 * * * *',
  '/api/cron/compute-payout-proximity': '*/20 * * * *',
  '/api/cron/daily-wire': '15 21 * * 1-5',
  '/api/cron/detect-multi-cart-undergrants': '17 * * * *',
  '/api/cron/mae-bars-prewarm': '7,27,47 * * * *',
  '/api/cron/payout-conduct-audit': '0 15 * * *',
  '/api/cron/poll-mercury-sends': '*/5 * * * *',
  '/api/cron/poll-wise-sends': '*/5 * * * *',
  '/api/cron/process-provisioning': '* * * * *',
  '/api/cron/profit-bonus-credit': '*/15 * * * *',
  '/api/cron/repair-stuck-initialized': '*/15 * * * *',
  '/api/cron/rithmic-cleanup': '0 */6 * * *',
  '/api/cron/rithmic-poll': '*/5 * * * *',
  '/api/cron/rithmic-sync': '*/15 * * * *',
  '/api/cron/run-payout-evals': '*/5 * * * *',
  '/api/cron/tradesea-case-controls': '*/2 * * * *',
  '/api/cron/tradesea-snapshot-freshness': '0 * * * *',
  '/api/cron/vol-account-reconcile': '7,22,37,52 * * * *',
  '/api/cron/withdrawal-failure-monitor': '0 * * * *',
} as const

function cronRoutePaths(directory: string): string[] {
  const routes: string[] = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      routes.push(...cronRoutePaths(absolute))
    } else if (entry.isFile() && entry.name === 'route.ts') {
      routes.push(
        `/${path.relative(path.join(root, 'src/app'), path.dirname(absolute))
          .split(path.sep)
          .join('/')}`,
      )
    }
  }
  return routes.sort()
}

describe('TradeSea cron schedule contract', () => {
  it('pins every deployed cron path and schedule exactly', () => {
    const vercel = JSON.parse(read('vercel.json')) as {
      crons: Array<{ path: string; schedule: string }>
    }
    expect(new Set(vercel.crons.map((cron) => cron.path)).size).toBe(
      vercel.crons.length,
    )
    expect(Object.fromEntries(
      vercel.crons
        .map((cron) => [cron.path, cron.schedule] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    )).toEqual(EXPECTED_SCHEDULES)
  })

  it('classifies every cron route as scheduled or intentionally unscheduled', () => {
    const allClassified = [
      ...Object.keys(EXPECTED_SCHEDULES),
      ...Object.keys(INTENTIONALLY_UNSCHEDULED),
    ].sort()
    expect(cronRoutePaths(path.join(root, 'src/app/api/cron'))).toEqual(
      allClassified,
    )
    expect(INTENTIONALLY_UNSCHEDULED['/api/cron/tradesea-eval-expiry'])
      .toContain('disabled until Sequence 5')
  })

  it('pins every scheduled job currently capable of touching TradeSea data', () => {
    for (const [cronPath, schedule] of Object.entries(
      TRADESEA_AFFECTING_SCHEDULES,
    )) {
      expect(EXPECTED_SCHEDULES[cronPath as keyof typeof EXPECTED_SCHEDULES])
        .toBe(schedule)
    }
    for (const absentRoute of [
      '/api/cron/rithmic-dispatch',
      '/api/cron/reconcile-tradesea-purchases',
      '/api/cron/tradesea-refund-recovery',
    ]) {
      expect(EXPECTED_SCHEDULES).not.toHaveProperty(absentRoute)
      expect(INTENTIONALLY_UNSCHEDULED).not.toHaveProperty(absentRoute)
    }
  })

  it('keeps shared Volumetrica jobs from selecting TradeSea sentinels', () => {
    const exclusions: Record<string, string[]> = {
      'src/app/api/cron/close-inactive-accounts/route.ts': [
        "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
        'a.external_account_id IS NULL',
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
      ],
      'src/app/api/cron/sync-trades/route.ts': [
        "OR LOWER(BTRIM(a.provider)) = 'volumetrica'",
        'a.external_account_id IS NULL',
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
      ],
      'src/app/api/cron/retry-vol-resets/route.ts': [
        "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
        'a.external_account_id IS NULL',
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
      ],
      'src/app/api/cron/detect-missed-passes/route.ts': [
        "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
        'a.external_account_id IS NULL',
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
      ],
      'src/app/api/cron/detect-multi-cart-undergrants/route.ts': [
        "COALESCE(o.provider, 'volumetrica') = 'volumetrica'",
        "o.product_id NOT LIKE 'tradesea:%'",
      ],
    }

    for (const [sourcePath, predicates] of Object.entries(exclusions)) {
      const source = read(sourcePath)
      for (const predicate of predicates) {
        expect(source).toContain(predicate)
      }
    }
  })

  it('fences both close-inactive Volumetrica selectors with all stored signals', () => {
    const source = read(
      'src/app/api/cron/close-inactive-accounts/route.ts',
    )
    const selfHealSelector = source.slice(
      source.indexOf('const healCandidates = await sql.query(`'),
      source.indexOf('for (const h of healCandidates.rows'),
    )
    const activeSelector = source.slice(
      source.indexOf('const { rows } = await sql.query(`'),
      source.indexOf('const now = Date.now()'),
    )
    const strictPredicates = [
      "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
      'a.external_account_id IS NULL',
      "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
      "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
    ]

    expect(selfHealSelector).not.toBe('')
    expect(activeSelector).not.toBe('')
    for (const predicate of strictPredicates) {
      expect(selfHealSelector).toContain(predicate)
      expect(activeSelector).toContain(predicate)
    }
  })

  it('requires strict provider resolution before promoted or proximity rows reach Vol', () => {
    const promotion = read(
      'src/app/api/cron/promote-waiting-slots/route.ts',
    )
    expect(promotion).toContain('resolveStoredAccountProvider(acc)')
    expect(promotion).toContain("provider.provider === 'volumetrica'")
    expect(promotion.indexOf('resolveStoredAccountProvider(acc)'))
      .toBeLessThan(promotion.indexOf('await enableAccount('))

    const proximity = read(
      'src/app/api/cron/compute-payout-proximity/route.ts',
    )
    expect(proximity).toContain('resolveStoredAccountProvider(account)')
    expect(proximity).toContain("provider.provider === 'volumetrica'")
    expect(proximity).toContain(
      'volumetricaAccountIds.has(r.accountId)',
    )
    expect(proximity.indexOf('volumetricaAccountIds.has(r.accountId)'))
      .toBeLessThan(proximity.indexOf('await volumetrica.getAccount('))
  })
})
