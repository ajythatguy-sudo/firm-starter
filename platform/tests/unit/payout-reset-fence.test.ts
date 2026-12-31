import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn(), sqlTag: vi.fn() }))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlTag(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})

import {
  beginPayoutVolResetAttempt,
  commitPayoutVolResetFired,
  getPayoutVolResetState,
  quarantineLegacyResetRows,
  quarantineApplied,
} from '@/lib/db'

describe('beginPayoutVolResetAttempt — only the FIRST caller may Reset', () => {
  beforeEach(() => { mocks.sqlQuery.mockReset(); mocks.sqlTag.mockReset() })

  it('CLAIMS when no attempt is recorded, via a CONDITIONAL update', () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 'p1' }], rowCount: 1 })
    return beginPayoutVolResetAttempt('p1').then(r => {
      expect(r).toBe('claimed')

      expect(String(mocks.sqlQuery.mock.calls[0][0])).toContain('vol_reset_attempt_at IS NULL')
    })
  })

  it('refuses a SECOND caller once an attempt exists', async () => {
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ vol_reset_attempt_at: '2026-07-27T10:00:00Z' }] })
    await expect(beginPayoutVolResetAttempt('p1')).resolves.toBe('already_attempted')
  })

  it('errors — never claims — when the marker cannot be written', async () => {

    mocks.sqlQuery.mockRejectedValue(new Error('pg down'))
    await expect(beginPayoutVolResetAttempt('p1')).resolves.toBe('error')
  })
})

describe('commitPayoutVolResetFired — reports whether the write landed', () => {
  beforeEach(() => { mocks.sqlQuery.mockReset() })

  it('returns TRUE only when a row was actually updated', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 'p1' }], rowCount: 1 })
    await expect(commitPayoutVolResetFired('p1', { status: 'verified' })).resolves.toBe(true)
  })

  it('returns FALSE when the database throws — never swallows into success', async () => {

    mocks.sqlQuery.mockRejectedValue(new Error('connection reset'))
    await expect(commitPayoutVolResetFired('p1', { status: 'verified' })).resolves.toBe(false)
  })

  it('returns FALSE when the update matches no row', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(commitPayoutVolResetFired('p1', { status: 'verified' })).resolves.toBe(false)
  })
})

describe('getPayoutVolResetState — evidence that vetoes a second Reset', () => {
  beforeEach(() => { mocks.sqlQuery.mockReset() })
  const row = (o: Record<string, any>) => mocks.sqlQuery.mockResolvedValue({ rows: [o], rowCount: 1 })

  it('is CONFIRMED on the flag alone (the healthy case)', async () => {
    row({ vol_reset_fired: true, vol_reset_at: null, vol_reset_state: null, vol_reset_attempt_at: null })
    const st = await getPayoutVolResetState('p1')
    expect(st?.confirmed).toBe(true)
  })

  it('is ATTEMPTED-but-unconfirmed when the post-call write was lost', async () => {

    row({ vol_reset_fired: null, vol_reset_at: null,
          vol_reset_state: 'attempt_started', vol_reset_attempt_at: '2026-07-27T10:00:00Z' })
    const st = await getPayoutVolResetState('p1')
    expect(st?.attempted).toBe(true)
    expect(st?.confirmed).toBe(false)
  })

  it('is NOT attempted for a fresh row', async () => {
    row({ vol_reset_fired: null, vol_reset_at: null, vol_reset_state: null, vol_reset_attempt_at: null })
    const st = await getPayoutVolResetState('p1')
    expect(st?.attempted).toBe(false)
    expect(st?.confirmed).toBe(false)
  })

  it('returns NULL when the read fails — UNKNOWN is not "no reset happened"', async () => {

    mocks.sqlQuery.mockRejectedValue(new Error('pg down'))
    expect(await getPayoutVolResetState('p1')).toBeNull()
  })
})

describe('the legacy quarantine is ATOMIC and positively verified', () => {
  beforeEach(() => { mocks.sqlQuery.mockReset() })

  it('claims the marker and updates the rows in ONE statement', async () => {
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [{ id: 'a' }, { id: 'b' }] })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })
    const r = await quarantineLegacyResetRows('v2')
    expect(r).toEqual({ ran: true, quarantined: 2 })

    const stmt = String(mocks.sqlQuery.mock.calls[0][0])
    expect(stmt).toContain('WITH claim AS')
    expect(stmt).toContain('INSERT INTO schema_one_shots')
    expect(stmt).toContain('UPDATE payout_requests')
    expect(stmt).toContain('EXISTS (SELECT 1 FROM claim)')
  })

  it('reports ran:false when the marker was already claimed and nothing matched', async () => {
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    expect(await quarantineLegacyResetRows('v2')).toEqual({ ran: false, quarantined: 0 })
  })

  it('returns NULL on failure rather than a misleading zero', async () => {
    mocks.sqlQuery.mockRejectedValue(new Error('pg down'))
    expect(await quarantineLegacyResetRows('v2')).toBeNull()
  })

  it('quarantineApplied distinguishes not-run from cannot-tell', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [] })
    expect(await quarantineApplied('v2')).toBe(false)
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })
    expect(await quarantineApplied('v2')).toBe(true)
    mocks.sqlQuery.mockRejectedValueOnce(new Error('pg down'))

    expect(await quarantineApplied('v2')).toBeNull()
  })
})

describe('source-level guarantees', () => {
  it('Reset is issued SINGLE-ATTEMPT', async () => {

    const { readFileSync } = await import('fs')
    const src = readFileSync(new URL('../../src/lib/volumetrica.ts', import.meta.url), 'utf8')
    const fn = src.slice(src.indexOf('export async function resetTradingAccount')).slice(0, 300)
    expect(fn).toContain("'/TradingAccount/Reset'")
    expect(fn).toMatch(/retries:\s*0/)
  })

  it('the aged-row alert does NOT tell operators to reset', async () => {
    const { readFileSync } = await import('fs')
    const cron = readFileSync(
      new URL('../../src/app/api/cron/retry-vol-resets/route.ts', import.meta.url), 'utf8')
    expect(cron).toContain('DO NOT RESET')

    expect(cron).not.toMatch(/reset these manually/i)
  })

  it('automatic Reset is GATED on both the flag and a verified quarantine', async () => {
    const { readFileSync } = await import('fs')
    const cron = readFileSync(
      new URL('../../src/app/api/cron/retry-vol-resets/route.ts', import.meta.url), 'utf8')
    expect(cron).toContain('auto_vol_reset_enabled')
    expect(cron).toContain('quarantineApplied')

    expect(cron).toMatch(/applied !== true/)
  })

  it('cutover COMPLETE: automatic Reset is on, and the quarantine gate that made it safe stays', async () => {

    const { readFileSync } = await import('fs')
    const yaml = readFileSync(
      new URL('../../config/bot/bot-policy.yaml', import.meta.url), 'utf8')
    expect(yaml).toMatch(/^auto_vol_reset_enabled: true$/m)
    const cron = readFileSync(
      new URL('../../src/app/api/cron/retry-vol-resets/route.ts', import.meta.url), 'utf8')
    expect(cron).toContain('quarantineApplied')
    expect(cron).toMatch(/applied !== true/)
  })
})
