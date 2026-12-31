import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sqlTag: any = vi.fn(async () => ({ rows: [] }))
  sqlTag.query = vi.fn(async () => ({ rows: [] }))
  return { sql: sqlTag }
})

vi.mock('@vercel/postgres', () => ({
  sql: mocks.sql,
  db: { connect: vi.fn() },
  createPool: vi.fn(),
  createClient: vi.fn(),
}))

import { parseQuarantinedWcOrderFill } from '@/lib/wc-quarantine-resolve'
import {
  resolveWcStreamQuarantineRow,
  upsertWcFillFromQuarantine,
} from '@/lib/db'

const validOrderPayload = {
  cmd: 'order',
  account_name: 'wc-1',
  order_state: 'Completed',
  order_id: 'ord-9',
  symbol: 'CM.ESU6',
  qty_done: '3',
  price_done: '6400.25',
  last_time: '2026-07-20T18:14:22.000Z',
  trade: {
    trade: 'uuid-1',
    profit: 100,
    comm: 2.5,
    mov_type: 'ExitLong',
    exec_qty: -2,
    mov_time: '2026-07-20T18:13:42.000Z',
  },
}

const wrap = (payload: any) => ({ data: JSON.stringify(payload) })

beforeEach(() => {
  mocks.sql.mockClear()
  mocks.sql.query.mockClear()
  mocks.sql.query.mockImplementation(async () => ({ rows: [] }))
})

describe('parseQuarantinedWcOrderFill', () => {
  it('maps a now-valid completed order exactly like the consumer', () => {
    const parsed = parseQuarantinedWcOrderFill({
      redisMessageId: '1700000000000-0',
      externalAccountId: 'wc-1',
      rawFields: wrap(validOrderPayload),
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.fill).toMatchObject({
      externalAccountId: 'wc-1',
      redisMessageId: '1700000000000-0',
      fillId: 'ord-9',
      providerTradeId: 'uuid-1',
      movementType: 'ExitLong',

      movementQuantity: 2,
      quantity: 2,

      fillTimeIso: '2026-07-20T18:13:42.000Z',
      symbol: 'CM.ESU6',
      side: 'ExitLong',
      price: 6400.25,

      grossPnl: 102.5,
      netPnl: 100,
      commission: 2.5,
      isClosing: true,
    })
  })

  it('accepts a flat (unwrapped) field map and the plural cmd form', () => {
    const parsed = parseQuarantinedWcOrderFill({
      redisMessageId: '1-0',
      externalAccountId: 'wc-1',
      rawFields: { ...validOrderPayload, cmd: 'orders' } as any,
    })
    expect(parsed.ok).toBe(true)
  })

  it('fails closed while the trade block is still missing', () => {
    const { trade: _trade, ...noTrade } = validOrderPayload
    const parsed = parseQuarantinedWcOrderFill({
      redisMessageId: '1-0',
      externalAccountId: 'wc-1',
      rawFields: wrap(noTrade),
    })
    expect(parsed).toEqual({ ok: false, reason: 'still_missing_trade_block' })
  })

  it('fails closed on every other consumer gate', () => {
    const cases: Array<[Record<string, unknown>, string, string?]> = [
      [wrap({ ...validOrderPayload, order_state: 'working' }), 'order_not_completed'],
      [wrap({ ...validOrderPayload, cmd: 'balance' }), 'not_an_order_frame_cmd_balance'],
      [{ data: '{not json' }, 'malformed_json_in_field_data'],
      [wrap({ ...validOrderPayload, account_name: 'other-acct' }), 'account_name_mismatch_with_quarantine_row'],
      [wrap({
        ...validOrderPayload,
        last_time: undefined,
        trade: { ...validOrderPayload.trade, mov_time: 'not-a-time' },
      }), 'no_valid_fill_timestamp'],
      [wrap({ ...validOrderPayload, account_name: '' }), 'no_valid_account_name'],
    ]
    for (const [rawFields, reason] of cases) {
      const parsed = parseQuarantinedWcOrderFill({
        redisMessageId: '1-0',
        externalAccountId: 'wc-1',
        rawFields: rawFields as any,
      })
      expect(parsed, reason).toEqual({ ok: false, reason })
    }
  })

  it('stays in literal lockstep with the Fly consumer on the load-bearing rules', () => {
    const consumer = readFileSync(
      resolve(process.cwd(), 'services/discord-bot/src/wc-stream-consumer.ts'),
      'utf8',
    )
    const web = readFileSync(resolve(process.cwd(), 'src/lib/wc-quarantine-resolve.ts'), 'utf8')
    for (const marker of [

      'trade.mov_time ?? payload.last_time ?? payload.order_date',

      'movementQty ?? orderQty',

      '(netPnl + comm).toFixed(2)',
    ]) {
      expect(consumer, `consumer: ${marker}`).toContain(marker)
      expect(web, `web: ${marker}`).toContain(marker)
    }
  })
})

describe('db rail', () => {
  it('stamps resolution only on unresolved rows and returns null otherwise', async () => {
    mocks.sql.query.mockImplementation(async (text: string) => {
      if (text.includes('UPDATE wc_stream_quarantine')) {
        expect(text).toContain('resolved_at IS NULL')
        return { rows: [] }
      }
      return { rows: [] }
    })
    const resolved = await resolveWcStreamQuarantineRow({
      redisMessageId: '1-0',
      resolution: 'dismissed',
      resolvedBy: 'admin-1',
      note: 'Duplicate of an already-ingested execution.',
    })
    expect(resolved).toBeNull()
    const updateCalls = mocks.sql.query.mock.calls.filter(([t]: [string]) =>
      t.includes('UPDATE wc_stream_quarantine'))
    expect(updateCalls).toHaveLength(1)
    expect(updateCalls[0][1]).toEqual(['1-0', 'admin-1', 'dismissed', 'Duplicate of an already-ingested execution.'])
  })

  it('re-ingests through the exact consumer conflict target (idempotent)', async () => {
    await upsertWcFillFromQuarantine({
      externalAccountId: 'wc-1',
      redisMessageId: '1-0',
      fillId: 'ord-9',
      providerTradeId: 'uuid-1',
      movementType: 'ExitLong',
      movementQuantity: 2,
      fillTimeIso: '2026-07-20T18:13:42.000Z',
      symbol: 'CM.ESU6',
      side: 'ExitLong',
      quantity: 2,
      price: 6400.25,
      grossPnl: 102.5,
      netPnl: 100,
      commission: 2.5,
      isClosing: true,
      mae: null,
      mfe: null,
      holdSeconds: null,
      rawRow: { cmd: 'order' },
    })
    const insertCalls = mocks.sql.query.mock.calls.filter(([t]: [string]) =>
      t.includes('INSERT INTO wc_fills'))
    expect(insertCalls).toHaveLength(1)
    expect(insertCalls[0][0]).toContain(
      'ON CONFLICT (external_account_id, redis_message_id) WHERE redis_message_id IS NOT NULL',
    )
  })

  it('orders the route fill-upsert BEFORE the resolved stamp (no-transaction safety)', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/wc-quarantine/route.ts'),
      'utf8',
    )
    const upsertAt = route.indexOf('await upsertWcFillFromQuarantine(')
    const stampAt = route.indexOf('await resolveWcStreamQuarantineRow(')
    expect(upsertAt).toBeGreaterThan(-1)
    expect(stampAt).toBeGreaterThan(upsertAt)

    expect(route).not.toContain('INSERT INTO wc_stream_quarantine')
  })
})
