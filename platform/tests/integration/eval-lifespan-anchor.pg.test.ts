import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { evalLifespanAnchorSql } from '@/lib/eval-lifespan'

const DEDICATED_URL_VAR = 'EVAL_LIFESPAN_TEST_PG_URL'
const CI_URL_VAR = 'PAYOUT_RACE_TEST_PG_URL'
const configuredUrl =
  process.env[DEDICATED_URL_VAR]
  ?? process.env[CI_URL_VAR]
const configuredUrlVar = process.env[DEDICATED_URL_VAR] ? DEDICATED_URL_VAR : CI_URL_VAR

function isDisposableLocal(url: string): boolean {
  try {
    const parsed = new URL(url)
    const database = parsed.pathname.replace(/^\//, '')
    return (
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && /_ci$/.test(database)
    )
  } catch {
    return false
  }
}

const enabled = !!configuredUrl && isDisposableLocal(configuredUrl)
if (configuredUrl && !enabled) {
  throw new Error(
    `${configuredUrlVar} must point at localhost/127.0.0.1 with a database `
    + 'whose name ends in _ci. This suite creates and drops a child database.',
  )
}

const isolatedDatabaseName =
  `eval_lifespan_${process.pid}_${randomBytes(4).toString('hex')}_ci`
if (!/^[a-z0-9_]+_ci$/.test(isolatedDatabaseName)) {
  throw new Error('generated PostgreSQL test database name is unsafe')
}

const isolatedUrl = enabled
  ? (() => {
      const parsed = new URL(configuredUrl!)
      parsed.pathname = `/${isolatedDatabaseName}`
      return parsed.toString()
    })()
  : null

const bootstrapPool = enabled
  ? new Pool({ connectionString: configuredUrl, max: 2, application_name: 'eval_lifespan_bootstrap' })
  : null
const applicationPool = enabled
  ? new Pool({
      connectionString: isolatedUrl!,
      max: 4,
      application_name: 'eval_lifespan_integration',
      options: '-c timezone=UTC',
    })
  : null

if (enabled) {
  const queryApplication = (text: string, values?: unknown[]) =>
    applicationPool!.query(text, values)
  const taggedSql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = strings[0] ?? ''
      for (let index = 0; index < values.length; index += 1) {
        text += `$${index + 1}${strings[index + 1] ?? ''}`
      }
      return queryApplication(text, values)
    },
    {
      query: queryApplication,
      connect: () => applicationPool!.connect(),
    },
  )
  vi.doMock('@vercel/postgres', () => ({ sql: taggedSql, db: taggedSql }))
}

let dbActual: typeof import('@/lib/db')

async function query(text: string, values?: unknown[]) {
  if (!applicationPool) throw new Error('PostgreSQL integration is disabled')
  return applicationPool.query(text, values)
}

const CANDIDATES = `
  SELECT id FROM accounts
   WHERE provider = 'wealthcharts'
     AND account_type = 'evaluation'
     AND status IN ('active', 'awaiting_agreement', 'provisioning', 'initialized')
     AND external_account_id IS NOT NULL
     AND ${evalLifespanAnchorSql()} < NOW() - ($1 || ' days')::interval
   ORDER BY ${evalLifespanAnchorSql()} ASC`

async function candidateIds(): Promise<string[]> {
  const { rows } = await query(CANDIDATES, ['25'])
  return rows.map((r: { id: string }) => r.id)
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

async function seedEval(id: string, createdAt: string, cycleStartedAt: string | null) {
  await query(
    `INSERT INTO accounts (id, user_id, provider, account_type, status, external_account_id,
                           external_user_id, volumetrica_account_id, account_size, account_style,
                           billing_style, created_at, cycle_started_at)
     VALUES ($1::text, 'u-' || $1::text, 'wealthcharts', 'evaluation', 'active', 'WC-' || $1::text,
             'pf-' || $1::text, 'wealthcharts:WC-' || $1::text, 50000, 'street', 'standard',
             $2::timestamptz, $3::timestamptz)`,
    [id, createdAt, cycleStartedAt],
  )
}

describe.skipIf(!enabled)('eval lifespan anchor — real PostgreSQL', () => {
  beforeAll(async () => {
    await bootstrapPool!.query(`CREATE DATABASE "${isolatedDatabaseName}"`)

    await query(`
      CREATE TABLE accounts (
        id VARCHAR(50) PRIMARY KEY,
        user_id VARCHAR(50),
        provider VARCHAR(20),
        account_type VARCHAR(20),
        status VARCHAR(30),
        external_account_id VARCHAR(255),
        external_user_id VARCHAR(255),
        volumetrica_account_id VARCHAR(255),
        account_size INTEGER,
        account_style VARCHAR(20),
        billing_style VARCHAR(20),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        cycle_started_at TIMESTAMPTZ
      )`)
    await query(`
      CREATE TABLE lifecycle_event_log (
        id                    SERIAL PRIMARY KEY,
        account_id            VARCHAR(50) NOT NULL,
        event_type            VARCHAR(40) NOT NULL,
        provider              VARCHAR(20) NOT NULL,
        payload               JSONB,
        fired_at              TIMESTAMPTZ DEFAULT NOW()
      )`)
    await query(`
      CREATE UNIQUE INDEX uq_lifecycle_event_log_event
        ON lifecycle_event_log(account_id, event_type)`)
    await query(`
      CREATE TABLE daily_snapshots (
        id SERIAL PRIMARY KEY,
        account_id VARCHAR(50) NOT NULL,
        snapshot_date DATE NOT NULL
      )`)
    dbActual = await import('@/lib/db')
  }, 180_000)

  afterAll(async () => {
    await applicationPool?.end()
    if (bootstrapPool) {
      await bootstrapPool.query(`DROP DATABASE IF EXISTS "${isolatedDatabaseName}"`)
      await bootstrapPool.end()
    }
  }, 60_000)

  it('a paid reset near day 25 is NOT a candidate; purchase-only rows still are', async () => {
    await seedEval('joshua', daysAgo(40), daysAgo(2))
    await seedEval('never_reset', daysAgo(30), daysAgo(30))
    await seedEval('legacy_null', daysAgo(30), null)
    await seedEval('young', daysAgo(3), daysAgo(3))
    await seedEval('anchor_behind', daysAgo(1), daysAgo(60))

    expect([...(await candidateIds())].sort()).toEqual(['legacy_null', 'never_reset'])
  })

  it('an admin restore (setAccountCycleStartedAt) lifts an expired-by-age row out of the candidate set', async () => {
    await seedEval('restored', daysAgo(50), daysAgo(50))
    expect(await candidateIds()).toContain('restored')

    await dbActual.setAccountCycleStartedAt('restored')

    expect(await candidateIds()).not.toContain('restored')
    const { rows } = await query(
      `SELECT cycle_started_at > NOW() - interval '1 minute' AS fresh FROM accounts WHERE id = 'restored'`,
    )
    expect(rows[0].fresh).toBe(true)
  })

  it('recordLifecycleEventForCycle fires once per CYCLE, never twice in a cycle, never on a null anchor', async () => {
    const first = await dbActual.recordLifecycleEventForCycle({
      accountId: 'joshua',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: daysAgo(40),
      payload: { n: 1 },
    })
    expect(first).toEqual({ fired: true })

    const sameCycle = await dbActual.recordLifecycleEventForCycle({
      accountId: 'joshua',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: daysAgo(40),
      payload: { n: 2 },
    })
    expect(sameCycle).toEqual({ fired: false })

    const nextCycle = await dbActual.recordLifecycleEventForCycle({
      accountId: 'joshua',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: new Date(Date.now() + 3_600_000).toISOString(),
      payload: { n: 3 },
    })
    expect(nextCycle).toEqual({ fired: true })

    const unknownAnchor = await dbActual.recordLifecycleEventForCycle({
      accountId: 'joshua',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: null,
      payload: { n: 4 },
    })
    expect(unknownAnchor).toEqual({ fired: false })

    const { rows } = await query(
      `SELECT payload, fired_at > NOW() - interval '1 minute' AS recent
         FROM lifecycle_event_log WHERE account_id = 'joshua' AND event_type = 'eval_expired'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].payload).toEqual({ n: 3 })
    expect(rows[0].recent).toBe(true)
  })
}, 240_000)
