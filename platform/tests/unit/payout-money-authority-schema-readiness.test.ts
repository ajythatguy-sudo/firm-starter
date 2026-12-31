import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const dbSource = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
const readinessStart = dbSource.indexOf(
  'export async function assertPayoutMoneyAuthoritySchemaReady',
)
const readinessEnd = dbSource.indexOf(
  'export async function withKycSessionSideEffectLease',
  readinessStart,
)
const readinessSource = dbSource.slice(readinessStart, readinessEnd)

describe('payout money-authority schema readiness', () => {
  it('certifies payout objects without coupling settlement to unrelated migrations', () => {
    expect(readinessStart).toBeGreaterThan(-1)
    expect(readinessEnd).toBeGreaterThan(readinessStart)
    expect(readinessSource).toContain('await ensureSchema()')
    expect(readinessSource).not.toContain('await ensureSchemaStrict()')

    expect(readinessSource).toContain('expected_triggers')
    expect(readinessSource).toContain('constraint_certification')
    expect(readinessSource).toContain('index_certification')
    expect(readinessSource).toContain('function_certification')
    expect(readinessSource).toContain('payout money authority catalog certification failed')
  })

  it('certifies the exact raw Mercury terminal evidence mapping', () => {
    expect(readinessSource).toContain("= ''sent''")
    expect(readinessSource).toContain("new.mercury_send_status = ''rejected''")
    expect(readinessSource).toContain("= ''failed''")
    expect(readinessSource).toContain("new.mercury_send_status = ''cancelled''")
    expect(readinessSource).toContain("endpoint like ''post /account/%/transactions''")
  })
})
