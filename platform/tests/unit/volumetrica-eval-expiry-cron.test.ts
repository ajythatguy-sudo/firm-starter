import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  sqlQuery: vi.fn(),
  ensureSchema: vi.fn(),
  sqlConnect: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  recordLifecycleEventForCycle: vi.fn(),
  getUserById: vi.fn(),
  refreshUserBillingState: vi.fn(),
  getAccount: vi.fn(),
  disableAccountOnce: vi.fn(),
  sendEvaluationExpiredEmail: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery, connect: mocks.sqlConnect } }))
vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  recordLifecycleEventForCycle: mocks.recordLifecycleEventForCycle,
  getUserById: mocks.getUserById,
  refreshUserBillingState: mocks.refreshUserBillingState,
}))
vi.mock('@/lib/volumetrica', () => ({
  getAccount: mocks.getAccount,
  disableAccountOnce: mocks.disableAccountOnce,
}))
vi.mock('@/lib/email', () => ({
  sendEvaluationExpiredEmail: mocks.sendEvaluationExpiredEmail,
}))

import { GET } from '@/app/api/cron/volumetrica-eval-expiry/route'

const VID = '92ac038b-9be1-4390-9493-eb530e7b6e2d'
const ANCHOR = new Date('2026-08-18T19:29:42.484Z')

const candidate = {
  id: 'acc_dominik',
  volumetrica_account_id: VID,
  user_id: 'user-1',
  account_size: 50_000,
  account_style: 'street',
  billing_style: 'standard',
  status: 'active',
  vol_header: 'RED10803',
  lifespan_anchor: ANCHOR,
  lifespan_anchor_exact: '2026-08-18 19:29:42.484123+00',
  snap_balance: 50_412.5,
  snap_hwm: 50_900,
}

function live(status: number, balance = 50_412.5) {
  return { success: true, data: { accountId: VID, status, statusFieldPresent: true, balance } }
}

let databaseRow: typeof candidate | null
let lockedElsewhere: boolean

function localUpdates() {
  return mocks.clientQuery.mock.calls.filter(([text]) => String(text).startsWith('UPDATE accounts'))
}

async function run() {
  return GET(new NextRequest('https://pilot.test/api/cron/volumetrica-eval-expiry'))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureSchema.mockResolvedValue(undefined)
  databaseRow = { ...candidate }
  lockedElsewhere = false
  mocks.sqlQuery.mockImplementation(async () => ({ rows: databaseRow ? [{ ...databaseRow }] : [] }))
  mocks.sqlConnect.mockResolvedValue({ query: mocks.clientQuery, release: mocks.release })
  mocks.clientQuery.mockImplementation(async (query: string, values: unknown[] = []) => {
    if (query.startsWith('SELECT')) {

      const [, id, vendorId, status, anchor, userId] = values
      const matches = databaseRow && !lockedElsewhere
        && databaseRow.id === id && databaseRow.volumetrica_account_id === vendorId
        && databaseRow.status === status && databaseRow.lifespan_anchor_exact === anchor
        && databaseRow.user_id === userId
      return { rows: matches ? [{ ...databaseRow }] : [] }
    }
    if (query.startsWith('UPDATE accounts')) return { rows: [{ id: candidate.id }] }
    return { rows: [] }
  })
  mocks.getAccount.mockResolvedValue(live(1))
  mocks.disableAccountOnce.mockResolvedValue({ success: true, statusCode: 200 })
  mocks.recordLifecycleEventForCycle.mockResolvedValue({ fired: true })
  mocks.getUserById.mockResolvedValue({ email: 'krizsandominik93@example.com', name: 'Dominik' })
  mocks.refreshUserBillingState.mockResolvedValue(undefined)
  mocks.sendEvaluationExpiredEmail.mockResolvedValue({ success: true })
})

describe('volumetrica-eval-expiry — candidate selection', () => {
  it('rejects unauthenticated calls before touching the database', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)
    const res = await run()
    expect(res.status).toBe(401)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('selects by the cycle anchor, Volumetrica provider, expirable statuses and a real vendor id', async () => {
    await run()
    const [text, params] = mocks.sqlQuery.mock.calls[0]
    const sqlText = String(text)
    const anchor = 'GREATEST(COALESCE(a.cycle_started_at, a.created_at), a.created_at)'
    expect(sqlText).toContain(`${anchor} < NOW() - ($1 || ' days')::interval`)
    expect(sqlText).toContain(`ORDER BY ${anchor} ASC`)
    expect(sqlText).toContain(`${anchor} AS lifespan_anchor`)
    expect(sqlText).not.toMatch(/created_at < NOW\(\)/)
    expect(sqlText).toContain("LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'")
    expect(sqlText).toContain("a.account_type = 'evaluation'")
    expect(sqlText).toContain("a.status IN ('active', 'awaiting_agreement', 'provisioning', 'initialized')")
    expect(sqlText).toContain("a.volumetrica_account_id ~ '^[0-9a-f-]{36}$'")
    expect(sqlText).toContain('FROM daily_snapshots d')
    expect(params).toEqual(['25'])
  })
})

describe('volumetrica-eval-expiry — one expired eval', () => {
  it('disables at the vendor FIRST, then flips local, records the cycle event, emails, refreshes billing', async () => {
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({
      ok: true, scanned: 1, processed: 1, expired: ['acc_dominik'], skippedPassed: [], failed: [], remaining: 0,
    })
    expect(mocks.getAccount).toHaveBeenCalledWith(VID, { retries: 0 })
    expect(mocks.disableAccountOnce).toHaveBeenCalledTimes(1)
    expect(mocks.disableAccountOnce).toHaveBeenCalledWith(VID, 'Evaluation expired (25-day window)')
    expect(localUpdates()).toHaveLength(1)
    expect(localUpdates()[0][1]).toEqual(['acc_dominik', VID, 'active', candidate.lifespan_anchor_exact])
    const disableOrder = mocks.disableAccountOnce.mock.invocationCallOrder[0]
    const flipIndex = mocks.clientQuery.mock.calls.findIndex(([text]) => String(text).startsWith('UPDATE accounts'))
    const flipOrder = mocks.clientQuery.mock.invocationCallOrder[flipIndex]
    expect(disableOrder).toBeLessThan(flipOrder)
    expect(mocks.recordLifecycleEventForCycle).toHaveBeenCalledWith({
      accountId: 'acc_dominik',
      eventType: 'eval_expired',
      provider: 'volumetrica',
      cycleStartedAt: ANCHOR.toISOString(),
      payload: {
        handler: 'volumetrica-eval-expiry',
        lifespanDays: 25,
        lifespanAnchor: ANCHOR.toISOString(),
        localStatusBefore: 'active',
        volStatusBefore: 1,
      },
    })
    expect(mocks.sendEvaluationExpiredEmail).toHaveBeenCalledWith(
      'krizsandominik93@example.com',
      'Dominik',
      'RED10803',
      { accountSize: 50_000, accountStyle: 'street', billingStyle: 'standard', lifespanDays: 25, provider: 'volumetrica' },
    )
    expect(mocks.refreshUserBillingState).toHaveBeenCalledWith('user-1')
  })

  it('expires an UNSIGNED (awaiting_agreement) eval the same way — owner directive', async () => {
    databaseRow = { ...candidate, status: 'awaiting_agreement' }
    mocks.getAccount.mockResolvedValue(live(0))
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: ['acc_dominik'] })
    expect(mocks.disableAccountOnce).toHaveBeenCalledTimes(1)
    expect(mocks.recordLifecycleEventForCycle).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ localStatusBefore: 'awaiting_agreement', volStatusBefore: 0 }) }),
    )
  })

  it('does not email twice in the same cycle but still expires', async () => {
    mocks.recordLifecycleEventForCycle.mockResolvedValue({ fired: false })
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: ['acc_dominik'] })
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
  })
})

describe('volumetrica-eval-expiry — never kill a passed eval', () => {
  it('skips when the local snapshot high-water mark reached the target (no vendor calls at all)', async () => {
    databaseRow = { ...candidate, snap_hwm: 52_750 }
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: [], skippedPassed: ['acc_dominik'] })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
  })

  it('skips when the LIVE balance is at target even though the local snapshot lags', async () => {
    mocks.getAccount.mockResolvedValue(live(1, 52_750))
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: [], skippedPassed: ['acc_dominik'] })
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
  })

  it('leaves ChallengeSuccess / ChallengeFailed vendor states to the webhook', async () => {
    mocks.getAccount.mockResolvedValue(live(2))
    let res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: [], skippedVendorState: [{ id: 'acc_dominik', volStatus: 2 }] })
    mocks.getAccount.mockResolvedValue(live(4))
    res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: [], skippedVendorState: [{ id: 'acc_dominik', volStatus: 4 }] })
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
  })
})

describe('volumetrica-eval-expiry — fail closed on vendor trouble', () => {
  it('a failed live read fails the row, touching nothing', async () => {
    mocks.getAccount.mockResolvedValue({ success: false, message: 'timeout' })
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({
      expired: [], failed: [{ id: 'acc_dominik', error: expect.stringContaining('Vol account read failed') }],
    })
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
  })

  it('a failed vendor disable leaves the local row and the trader untouched', async () => {
    mocks.disableAccountOnce.mockResolvedValue({ success: false, message: '503' })
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({
      expired: [], failed: [{ id: 'acc_dominik', error: expect.stringContaining('Vol disable failed') }],
    })
    expect(localUpdates()).toHaveLength(0)
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
    expect(mocks.refreshUserBillingState).not.toHaveBeenCalled()
  })

  it('an already-Disabled vendor row converges locally without a second destructive POST', async () => {
    mocks.getAccount.mockResolvedValue(live(8))
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: ['acc_dominik'] })
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(1)
    expect(mocks.sendEvaluationExpiredEmail).toHaveBeenCalledTimes(1)
  })

  it('a thrown vendor error is reported per row and never 500s the cron', async () => {
    mocks.getAccount.mockRejectedValue(new Error('boom'))
    const res = await run()
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, failed: [{ id: 'acc_dominik', error: expect.stringContaining('boom') }] })
  })

  it('a database failure returns 200 with ok:false', async () => {
    mocks.sqlQuery.mockRejectedValue(new Error('db down'))
    const res = await run()
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: 'db down' })
  })
})

describe('volumetrica-eval-expiry — current-cycle transaction fence', () => {
  it.each([
    ['reset to a new cycle', { lifespan_anchor_exact: '2026-09-14 12:00:00.123456+00' }],
    ['cycle advanced within the same JS millisecond', { lifespan_anchor_exact: '2026-08-18 19:29:42.484124+00' }],
    ['status changed', { status: 'failed' }],
    ['vendor identity changed', { volumetrica_account_id: '92ac038b-9be1-4390-9493-eb530e7b6e2e' }],
    ['owner changed', { user_id: 'user-2' }],
  ])('skips a stale batch candidate when %s before its turn', async (_label, change) => {
    mocks.sqlQuery.mockImplementationOnce(async () => {
      databaseRow = { ...candidate, ...change }
      return { rows: [{ ...candidate }] }
    })
    const res = await run()
    await expect(res.json()).resolves.toMatchObject({ expired: [], skippedChanged: ['acc_dominik'], failed: [] })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
    expect(mocks.clientQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
  })

  it('rechecks local pass evidence collected after the batch was selected', async () => {
    mocks.sqlQuery.mockImplementationOnce(async () => {
      databaseRow = { ...candidate, snap_hwm: 52_750 }
      return { rows: [{ ...candidate }] }
    })
    await expect((await run()).json()).resolves.toMatchObject({ expired: [], skippedPassed: ['acc_dominik'] })
    expect(mocks.getAccount).not.toHaveBeenCalled()
  })

  it('skips an account already locked by another operation', async () => {
    lockedElsewhere = true
    await expect((await run()).json()).resolves.toMatchObject({ expired: [], skippedChanged: ['acc_dominik'] })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expect(mocks.clientQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('holds one pinned row lock through vendor disable, and commits/releases before lifecycle effects', async () => {
    let finishDisable!: (result: { success: boolean }) => void
    let markEntered!: () => void
    const enteredDisable = new Promise<void>((resolve) => { markEntered = resolve })
    mocks.disableAccountOnce.mockImplementation(() => {
      markEntered()
      return new Promise((resolve) => { finishDisable = resolve })
    })
    const pending = run()
    await enteredDisable
    const lockIndex = mocks.clientQuery.mock.calls.findIndex(([text]) => String(text).startsWith('SELECT'))
    const [lockSql, lockParams] = mocks.clientQuery.mock.calls[lockIndex]
    expect(lockSql).toContain('FOR UPDATE OF a SKIP LOCKED')
    expect(lockSql).toContain("a.status IN ('active', 'awaiting_agreement', 'provisioning', 'initialized')")
    expect(lockSql).toContain("LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'")
    expect(lockSql).toContain("< NOW() - ($1 || ' days')::interval")
    expect(lockSql).toContain('= $5::timestamptz')
    expect(lockParams).toEqual(['25', candidate.id, VID, 'active', candidate.lifespan_anchor_exact, candidate.user_id])
    expect(mocks.sqlConnect).toHaveBeenCalledTimes(1)
    expect(mocks.clientQuery).toHaveBeenCalledWith('BEGIN')
    expect(mocks.clientQuery).toHaveBeenCalledWith("SET LOCAL idle_in_transaction_session_timeout = '45s'")
    expect(mocks.clientQuery.mock.invocationCallOrder[lockIndex]).toBeLessThan(mocks.getAccount.mock.invocationCallOrder[0])
    expect(mocks.clientQuery).not.toHaveBeenCalledWith('COMMIT')
    expect(mocks.release).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)

    finishDisable({ success: true })
    await pending
    const commitIndex = mocks.clientQuery.mock.calls.findIndex(([text]) => text === 'COMMIT')
    expect(commitIndex).toBeGreaterThan(lockIndex)
    expect(localUpdates()[0][0]).toContain('AND a.status = $3')
    expect(localUpdates()[0][0]).toContain('= $4::timestamptz')
    expect(mocks.clientQuery.mock.invocationCallOrder[commitIndex]).toBeLessThan(mocks.release.mock.invocationCallOrder[0])
    expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.recordLifecycleEventForCycle.mock.invocationCallOrder[0])
    expect(mocks.clientQuery).not.toHaveBeenCalledWith('ROLLBACK')

    expect(mocks.sqlQuery).toHaveBeenCalledTimes(1)
  })

  it('rolls back and withholds lifecycle effects if the local conditional update cannot commit', async () => {
    const original = mocks.clientQuery.getMockImplementation()!
    mocks.clientQuery.mockImplementation(async (query, values) => query.startsWith('UPDATE accounts')
      ? { rows: [] }
      : original(query, values))
    await expect((await run()).json()).resolves.toMatchObject({
      expired: [], failed: [{ id: candidate.id, error: 'Local expiry state changed before commit' }],
    })
    expect(mocks.disableAccountOnce).toHaveBeenCalledTimes(1)
    expect(mocks.clientQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(mocks.clientQuery).not.toHaveBeenCalledWith('COMMIT')
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
    expect(mocks.refreshUserBillingState).not.toHaveBeenCalled()
  })
})

describe('volumetrica-eval-expiry — malformed live account is never destructive', () => {
  it('accepts the documented numeric snapshot identity when its canonical header matches the locked local account', async () => {
    mocks.getAccount.mockResolvedValue({ success: true, data: { ...live(1).data, accountId: '10803', header: 'RED10803' } })
    await expect((await run()).json()).resolves.toMatchObject({ expired: [candidate.id], failed: [] })
    expect(mocks.disableAccountOnce).toHaveBeenCalledWith(VID, 'Evaluation expired (25-day window)')
  })

  it('requires the canonical zero-padded header for a short numeric account identity', async () => {
    databaseRow = { ...candidate, vol_header: 'RED00123' }
    mocks.getAccount.mockResolvedValue({ success: true, data: { ...live(1).data, accountId: '123', header: 'RED00123' } })
    await expect((await run()).json()).resolves.toMatchObject({ expired: [candidate.id], failed: [] })
  })

  it.each([
    ['missing identity', { accountId: undefined }],
    ['empty identity', { accountId: '' }],
    ['numeric identity', { accountId: 10803 }],
    ['malformed UUID', { accountId: '-'.repeat(36) }],
    ['mismatched UUID', { accountId: '92ac038b-9be1-4390-9493-eb530e7b6e2e' }],
    ['mismatched UUID with matching header', { accountId: '92ac038b-9be1-4390-9493-eb530e7b6e2e', header: 'RED10803' }],
    ['numeric ID without a header', { accountId: '10803' }],
    ['numeric ID with a different header', { accountId: '10803', header: 'RED10804' }],
    ['numeric ID with wrong prefix', { accountId: '10803', header: 'OTHER10803' }],
    ['numeric ID and header for another account', { accountId: '10804', header: 'RED10804' }],
    ['matching header without identity', { accountId: undefined, header: 'RED10803' }],
    ['missing balance', { balance: undefined }],
    ['null balance', { balance: null }],
    ['empty balance', { balance: '' }],
    ['numeric-string balance', { balance: '50412.5' }],
    ['boolean balance', { balance: false }],
    ['NaN balance', { balance: NaN }],
    ['infinite balance', { balance: Infinity }],
    ['missing status', { status: undefined }],
    ['null status', { status: null }],
    ['empty status', { status: '' }],
    ['numeric-string status', { status: '1' }],
    ['boolean status', { status: false }],
    ['invalid enum status', { status: 3 }],
    ['NaN status', { status: NaN }],
    ['normalizer-defaulted status', { status: 0, statusFieldPresent: false }],
    ['unproven status', { status: 0, statusFieldPresent: undefined }],
  ])('rejects %s without a disable, local write, or email', async (_label, fields) => {
    mocks.getAccount.mockResolvedValue({ success: true, data: { ...live(1).data, ...fields } })
    await expect((await run()).json()).resolves.toMatchObject({
      expired: [], failed: [{ id: candidate.id, error: expect.stringContaining('Vol account read failed') }],
    })
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(localUpdates()).toHaveLength(0)
    expect(mocks.clientQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(mocks.clientQuery).not.toHaveBeenCalledWith('COMMIT')
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
    expect(mocks.refreshUserBillingState).not.toHaveBeenCalled()
  })
})
