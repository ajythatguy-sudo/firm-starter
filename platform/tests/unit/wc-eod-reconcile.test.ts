import { existsSync, readdirSync, readFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { contractSpecFor } from '@/lib/futures-contract-specs'
import {
  EOD_FILLS_COLUMNS,
  EOD_QUARANTINE_RESOLUTION_TAG,
  eodSessionWindow,
  defaultEodReportDate,
  parseEodFillsCsv,
  parseEodTimestampToIso,
  planEodBackfill,
  quarantineOrderRef,
  reconcileEodDay,
  splitCsvLine,
  stripEodExchangePrefix,
  type EodFillRow,
  type EodReconcileDeps,
  type PlannedEodInsert,
  type QuarantineCandidate,
} from '@/lib/wc-eod-reconcile'

const ARCHIVE_CANDIDATES = [
  process.env.WC_EOD_ARCHIVE_DIR,
  path.join(process.cwd(), 'wc-eod-archive'),
  '/tmp/fixture',
].filter((p): p is string => typeof p === 'string' && p.length > 0)
const ARCHIVE_DIR = ARCHIVE_CANDIDATES.find(p => existsSync(p)) ?? null

function archiveCsv(date: string): string | null {
  if (!ARCHIVE_DIR) return null
  const dir = path.join(ARCHIVE_DIR, date)
  if (!existsSync(dir)) return null
  const file = readdirSync(dir).find(f => f.startsWith('Account_Fills_Report'))
  return file ? readFileSync(path.join(dir, file), 'utf8') : null
}

function archiveDates(): string[] {
  if (!ARCHIVE_DIR) return []
  return readdirSync(ARCHIVE_DIR)
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && archiveCsv(d) != null)
    .sort()
}

const HEADER = 'account,fill_id,oto_uuid,oco_uuid,status,remarks,buy_sell,sent_qty,'
  + 'done_qty,symbol,type,sent_price,done_price,stop_trigger_price,order_id,user_id,'
  + 'created_time_utc,update_time_utc,last_fill_time_utc,position_effect,commission'

interface RowSpec {
  account?: string
  fillId?: string
  oto?: string
  status?: string
  side?: 'B' | 'S'
  qty?: number
  symbol?: string
  price?: number
  orderId: string
  time?: string
  effect?: string
  commission?: number
}

function line(spec: RowSpec): string {
  const qty = spec.qty ?? (spec.side === 'S' ? -1 : 1)
  const t = spec.time ?? '2026-07-13 15:02:31.068'
  return [
    `"${spec.account ?? 'PILOT-EVAL-acct-1'}"`,
    spec.fillId ?? '233187331',
    spec.oto ?? 'NULL',
    'NULL',
    spec.status ?? 'Filled',
    'NULL',
    spec.side ?? 'B',
    String(qty),
    String(qty),
    `"${spec.symbol ?? 'CM.MNQU6'}"`,
    'M',
    '0',
    String(spec.price ?? 100),
    'NULL',
    spec.orderId,
    '4893111',
    `"${t}"`,
    `"${t}"`,
    `"${t}"`,
    spec.effect ?? 'opening',
    String(spec.commission ?? 0),
  ].join(',')
}

const csvOf = (...rows: RowSpec[]): string => [HEADER, ...rows.map(line)].join('\n')

const ownedMap = (...accounts: string[]): Map<string, Set<string>> =>
  new Map(accounts.map(a => [a, new Set<string>()]))

const planOf = (rows: EodFillRow[], owned: Map<string, Set<string>>) =>
  planEodBackfill({ eodRows: rows, existingFillIdsByAccount: owned, contractSpecFor, reportDate: '2026-07-13' })

describe('parseEodFillsCsv', () => {
  it('maps by header name and normalises the vendor NULL sentinel', () => {
    const rows = parseEodFillsCsv(csvOf({ orderId: 'AAA', oto: 'NULL' }))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      account: 'PILOT-EVAL-acct-1',
      orderId: 'AAA',
      otoUuid: null,
      status: 'Filled',
      symbol: 'CM.MNQU6',
      positionEffect: 'opening',
      buySell: 'B',
      doneQty: 1,
      donePrice: 100,
      commission: 0,
    })

    expect(rows[0].eodFillId).toBe('233187331')
    expect(rows[0].raw.order_id).toBe('AAA')
  })

  it('survives CRLF, blank trailing lines and quoted cells containing commas', () => {
    const csv = `${HEADER}\r\n`
      + `"PILOT-EVAL-a, LLC",1,NULL,NULL,Filled,NULL,B,1,1,"CM.MNQU6",M,0,100,NULL,ORD-1,4,`
      + `"2026-07-13 15:02:31.068","2026-07-13 15:02:31.068","2026-07-13 15:02:31.068",opening,0\r\n\r\n`
    const rows = parseEodFillsCsv(csv)
    expect(rows).toHaveLength(1)
    expect(rows[0].account).toBe('PILOT-EVAL-a, LLC')
    expect(rows[0].orderId).toBe('ORD-1')
  })

  it('refuses a report missing a column this module reads', () => {
    const broken = csvOf({ orderId: 'AAA' }).replace('done_price,', '')
    expect(() => parseEodFillsCsv(broken)).toThrow(/missing column/i)
  })

  it('returns [] for an empty body', () => {
    expect(parseEodFillsCsv('')).toEqual([])
  })

  it('splitCsvLine unescapes doubled quotes', () => {
    expect(splitCsvLine('"a""b",c')).toEqual(['a"b', 'c'])
  })
})

describe('parseEodTimestampToIso', () => {
  it('reads the zone-less vendor stamp as UTC, never local', () => {
    expect(parseEodTimestampToIso('2026-07-13 15:02:31.068')).toBe('2026-07-13T15:02:31.068Z')
  })
  it('accepts an already-zoned value unchanged', () => {
    expect(parseEodTimestampToIso('2026-07-13T15:02:31.068Z')).toBe('2026-07-13T15:02:31.068Z')
  })
  it('refuses garbage rather than inventing an instant', () => {
    expect(parseEodTimestampToIso('not a time')).toBeNull()
    expect(parseEodTimestampToIso('')).toBeNull()
    expect(parseEodTimestampToIso(null)).toBeNull()
  })
  it('strips the exchange prefix for the spec lookup', () => {
    expect(stripEodExchangePrefix('CM.MNQU6')).toBe('MNQU6')
    expect(stripEodExchangePrefix('MNQU6')).toBe('MNQU6')
  })
})

describe('planEodBackfill — movement mapping and P&L', () => {
  const OWNED = 'PILOT-EVAL-acct-1'

  it('opening rows carry NULL netPnl and the right movement type', () => {
    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'O-LONG', side: 'B', effect: 'opening' },
      { orderId: 'O-SHORT', side: 'S', effect: 'opening' },
    ))
    const plan = planOf(rows, ownedMap(OWNED))
    expect(plan.inserts).toHaveLength(2)
    expect(plan.inserts[0]).toMatchObject({ movementType: 'EnterLong', side: 'EnterLong', netPnl: null, grossPnl: null, isClosing: false })
    expect(plan.inserts[1]).toMatchObject({ movementType: 'EnterShort', netPnl: null, grossPnl: null, isClosing: false })

    expect(plan.inserts[1].quantity).toBe(1)
  })

  it('prices a sell-to-close (ExitLong) off its oto group and nets commission', () => {

    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'OPEN', oto: 'G1', side: 'B', qty: 2, price: 100, effect: 'opening' },
      { orderId: 'CLOSE', oto: 'G1', side: 'S', qty: -2, price: 110, effect: 'closing', commission: 1.5 },
    ))
    const plan = planOf(rows, ownedMap(OWNED))
    const close = plan.inserts.find(i => i.fillId === 'CLOSE')!
    expect(close).toMatchObject({ movementType: 'ExitLong', isClosing: true, grossPnl: 40, netPnl: 38.5 })
  })

  it('prices a buy-to-close (ExitShort) with the inverted sign', () => {

    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'OPEN', oto: 'G2', side: 'S', qty: -1, price: 110, effect: 'opening' },
      { orderId: 'CLOSE', oto: 'G2', side: 'B', qty: 1, price: 100, effect: 'closing' },
    ))
    const close = planOf(rows, ownedMap(OWNED)).inserts.find(i => i.fillId === 'CLOSE')!
    expect(close).toMatchObject({ movementType: 'ExitShort', grossPnl: 20, netPnl: 20 })

    const losing = parseEodFillsCsv(csvOf(
      { orderId: 'OPEN', oto: 'G3', side: 'S', qty: -1, price: 100, effect: 'opening' },
      { orderId: 'CLOSE', oto: 'G3', side: 'B', qty: 1, price: 110, effect: 'closing' },
    ))
    expect(planOf(losing, ownedMap(OWNED)).inserts.find(i => i.fillId === 'CLOSE')!.netPnl).toBe(-20)
  })

  it('stores the symbol WITH the vendor exchange prefix (readers strip it)', () => {
    const plan = planOf(parseEodFillsCsv(csvOf({ orderId: 'O1' })), ownedMap(OWNED))
    expect(plan.inserts[0].symbol).toBe('CM.MNQU6')
  })

  it('tags raw_row with the backfill source and report date, and never fakes a trade block', () => {
    const plan = planOf(parseEodFillsCsv(csvOf({ orderId: 'O1' })), ownedMap(OWNED))
    const raw = plan.inserts[0].rawRow as Record<string, unknown>
    expect(raw.source).toBe('eod_report_backfill')
    expect(raw.report_date).toBe('2026-07-13')

    expect(raw.trade).toBeUndefined()
    expect(raw.last_time).toBeUndefined()
    expect(raw.order_date).toBeUndefined()
  })
})

describe('planEodBackfill — the refusals', () => {
  const OWNED = 'PILOT-EVAL-acct-1'
  const reasons = (rows: EodFillRow[], owned = ownedMap(OWNED)) =>
    planOf(rows, owned).skipped.map(s => s.reason)

  it('a blank oto_uuid on a closing row is UNPAIRABLE — never grouped with other blanks', () => {
    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'OPEN-A', oto: 'NULL', side: 'B', price: 100, effect: 'opening' },
      { orderId: 'OPEN-B', oto: 'NULL', side: 'B', price: 200, effect: 'opening' },
      { orderId: 'CLOSE', oto: 'NULL', side: 'S', qty: -1, price: 150, effect: 'closing' },
    ))
    const plan = planOf(rows, ownedMap(OWNED))
    expect(plan.inserts.map(i => i.fillId)).toEqual(['OPEN-A', 'OPEN-B'])
    expect(plan.skipped).toEqual([
      { account: OWNED, orderId: 'CLOSE', reason: 'ambiguous_open_pairing', detail: 'blank_oto_uuid' },
    ])
  })

  it('two distinct opening prices in one group refuse the close', () => {
    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'OPEN-A', oto: 'G1', side: 'B', price: 100, effect: 'opening' },
      { orderId: 'OPEN-B', oto: 'G1', side: 'B', price: 101, effect: 'opening' },
      { orderId: 'CLOSE', oto: 'G1', side: 'S', qty: -2, price: 110, effect: 'closing' },
    ))
    expect(reasons(rows)).toEqual(['ambiguous_open_pairing'])
    expect(planOf(rows, ownedMap(OWNED)).skipped[0].detail).toBe('open_prices=2')
  })

  it('a close whose group has no opening at all refuses (open landed on another day)', () => {
    const rows = parseEodFillsCsv(csvOf(
      { orderId: 'CLOSE', oto: 'G9', side: 'S', qty: -1, price: 110, effect: 'closing' },
    ))
    expect(reasons(rows)).toEqual(['ambiguous_open_pairing'])
  })

  it('an oto group is scoped PER ACCOUNT — another account\'s open cannot price my close', () => {
    const rows = parseEodFillsCsv(csvOf(
      { account: 'PILOT-EVAL-acct-2', orderId: 'OPEN', oto: 'G1', side: 'B', price: 100, effect: 'opening' },
      { account: OWNED, orderId: 'CLOSE', oto: 'G1', side: 'S', qty: -1, price: 110, effect: 'closing' },
    ))
    expect(reasons(rows, ownedMap(OWNED, 'PILOT-EVAL-acct-2'))).toEqual(['ambiguous_open_pairing'])
  })

  it('a canceled order is not a fill', () => {
    expect(reasons(parseEodFillsCsv(csvOf({ orderId: 'O1', status: 'Canceled' })))).toEqual(['not_filled'])
  })

  it('an account we do not own is skipped, and its rows are never inserted', () => {
    const rows = parseEodFillsCsv(csvOf({ account: 'SOMEONE-ELSE', orderId: 'O1' }))
    const plan = planOf(rows, ownedMap(OWNED))
    expect(plan.inserts).toHaveLength(0)
    expect(plan.skipped.map(s => s.reason)).toEqual(['unknown_account'])
  })

  it('an unknown contract symbol skips rather than guessing a point value', () => {
    expect(reasons(parseEodFillsCsv(csvOf({ orderId: 'O1', symbol: 'CM.XYZU6' })))).toEqual(['unknown_symbol'])
  })

  it("the third position_effect ('reversing') is refused, not split into two movements", () => {
    expect(reasons(parseEodFillsCsv(csvOf({ orderId: 'O1', effect: 'reversing' })))).toEqual(['unsupported_position_effect'])
  })

  it('an unparsable execution time skips', () => {
    const csv = csvOf({ orderId: 'O1' }).replace(/"2026-07-13 15:02:31\.068"/g, 'NULL')
    expect(reasons(parseEodFillsCsv(csv))).toEqual(['unparsable_time'])
  })

  it('zero/negative quantity and non-positive price skip', () => {
    expect(reasons(parseEodFillsCsv(csvOf({ orderId: 'O1', qty: 0 })))).toEqual(['invalid_quantity'])
    expect(reasons(parseEodFillsCsv(csvOf({ orderId: 'O1', price: 0 })))).toEqual(['invalid_price'])
  })

  it('a fill we already hold is skipped as already_present (idempotency at the plan layer)', () => {
    const rows = parseEodFillsCsv(csvOf({ orderId: 'O1' }))
    const owned = new Map([[OWNED, new Set(['O1'])]])
    const plan = planOf(rows, owned)
    expect(plan.inserts).toHaveLength(0)
    expect(plan.skippedByReason).toEqual({ already_present: 1 })
  })
})

describe('quarantineOrderRef', () => {
  it('parses the order_id out of the raw Redis field map (data is a JSON STRING)', () => {
    const rawFields = {
      data: JSON.stringify({
        cmd: 'order', order_state: 'completed',
        account_name: 'PILOT-FUNDED-acc_1', order_id: 'AHWPK810WMRJCPTWC',
      }),
    }
    expect(quarantineOrderRef(rawFields)).toEqual({
      orderId: 'AHWPK810WMRJCPTWC',
      accountName: 'PILOT-FUNDED-acc_1',
    })
  })
  it('returns nulls for malformed / missing payloads instead of throwing', () => {
    expect(quarantineOrderRef({ data: 'not json' })).toEqual({ orderId: null, accountName: null })
    expect(quarantineOrderRef(null)).toEqual({ orderId: null, accountName: null })
    expect(quarantineOrderRef({ data: JSON.stringify({ cmd: 'order' }) })).toEqual({ orderId: null, accountName: null })
  })
})

function fakeDeps(csv: string, opts?: {
  owned?: string[]
  existing?: Array<[string, string]>
  quarantine?: QuarantineCandidate[]
}) {
  const stored = new Set((opts?.existing ?? []).map(([a, f]) => `${a} ${f}`))
  const written: PlannedEodInsert[] = []
  const resolved: Array<{ id: string; note: string }> = []
  const quarantine = [...(opts?.quarantine ?? [])]
  const deps: EodReconcileDeps = {
    async fetchReportCsv() { return csv },
    async loadAccountFillIds(accounts) {
      const owned = new Set(opts?.owned ?? accounts)
      const out = new Map<string, Set<string>>()
      for (const a of accounts) {
        if (!owned.has(a)) continue
        out.set(a, new Set(Array.from(stored)
          .filter(k => k.startsWith(`${a} `))
          .map(k => k.slice(a.length + 1))))
      }
      return out
    },
    async insertBackfilledFill(insert) {

      const key = `${insert.externalAccountId} ${insert.fillId}`
      if (stored.has(key)) return false
      stored.add(key)
      written.push(insert)
      return true
    },
    async listUnresolvedQuarantine() {
      return quarantine.filter(q => !resolved.some(r => r.id === q.redisMessageId))
    },
    async resolveQuarantine(redisMessageId, note) {
      if (resolved.some(r => r.id === redisMessageId)) return false
      resolved.push({ id: redisMessageId, note })
      return true
    },
  }
  return { deps, written, resolved, stored }
}

const quarantineRow = (id: string, account: string, orderId: string): QuarantineCandidate => ({
  redisMessageId: id,
  externalAccountId: account,
  rawFields: {
    data: JSON.stringify({
      cmd: 'order', order_state: 'completed', account_name: account, order_id: orderId,
    }),
  },
})

describe('reconcileEodDay', () => {
  const ACCT = 'PILOT-EVAL-acct-1'
  const CSV = csvOf(
    { orderId: 'OPEN', oto: 'G1', side: 'B', price: 100, effect: 'opening' },
    { orderId: 'CLOSE', oto: 'G1', side: 'S', qty: -1, price: 110, effect: 'closing' },
    { orderId: 'ORPHAN', oto: 'NULL', side: 'S', qty: -1, price: 110, effect: 'closing' },
  )

  it('inserts the priceable rows and resolves ONLY the quarantine rows they cover', async () => {
    const fake = fakeDeps(CSV, {
      quarantine: [
        quarantineRow('1-0', ACCT, 'CLOSE'),
        quarantineRow('2-0', ACCT, 'ORPHAN'),
        quarantineRow('3-0', ACCT, 'NEVER-IN-REPORT'),
      ],
    })
    const res = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor })
    expect(res.inserted).toBe(2)
    expect(res.skippedByReason).toEqual({ ambiguous_open_pairing: 1 })
    expect(res.quarantineExamined).toBe(3)
    expect(res.quarantineResolved).toBe(1)
    expect(res.quarantineUnresolved).toBe(2)
    expect(fake.resolved).toHaveLength(1)
    expect(fake.resolved[0].id).toBe('1-0')
    expect(fake.resolved[0].note).toContain(EOD_QUARANTINE_RESOLUTION_TAG)
    expect(fake.resolved[0].note).toContain('2026-07-13')
  })

  it('is idempotent: a second run over the same day writes nothing new', async () => {
    const fake = fakeDeps(CSV, { quarantine: [quarantineRow('1-0', ACCT, 'CLOSE')] })
    const first = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor })
    const second = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor })
    expect(first.inserted).toBe(2)
    expect(second.inserted).toBe(0)
    expect(second.skippedByReason.already_present).toBe(2)
    expect(fake.written).toHaveLength(2)

    expect(second.quarantineResolved).toBe(0)
    expect(fake.resolved).toHaveLength(1)
  })

  it('a quarantine row is resolved even when a PREVIOUS run wrote the fill (crash-safe ordering)', async () => {

    const fake = fakeDeps(CSV, {
      existing: [[ACCT, 'OPEN'], [ACCT, 'CLOSE']],
      quarantine: [quarantineRow('1-0', ACCT, 'CLOSE')],
    })
    const res = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor })
    expect(res.inserted).toBe(0)
    expect(res.quarantineResolved).toBe(1)
  })

  it('dryRun writes nothing at all', async () => {
    const fake = fakeDeps(CSV, { quarantine: [quarantineRow('1-0', ACCT, 'CLOSE')] })
    const res = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor, dryRun: true })
    expect(res.dryRun).toBe(true)
    expect(fake.written).toHaveLength(0)
    expect(fake.resolved).toHaveLength(0)
  })

  it('an insert failure is collected, never thrown (the cron must still answer 200)', async () => {
    const fake = fakeDeps(CSV)
    fake.deps.insertBackfilledFill = async () => { throw new Error('boom') }
    const res = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor })
    expect(res.inserted).toBe(0)
    expect(res.errors).toHaveLength(2)
  })

  it('caps the work per run and flags it', async () => {
    const fake = fakeDeps(CSV)
    const res = await reconcileEodDay('2026-07-13', { deps: fake.deps, contractSpecFor, maxInserts: 1 })
    expect(res.truncated).toBe(true)
    expect(res.inserted).toBe(1)
  })
})

describe('date helpers', () => {
  it('defaults to yesterday (UTC) — WC reports settle a day late', () => {
    expect(defaultEodReportDate(new Date('2026-07-30T02:30:00Z'))).toBe('2026-07-29')
    expect(defaultEodReportDate(new Date('2026-01-01T02:30:00Z'))).toBe('2025-12-31')
  })
  it('the existing-fills lookup window covers the whole CME session date', () => {

    const { startIso, endIso } = eodSessionWindow('2026-07-13')
    expect(Date.parse(startIso)).toBeLessThanOrEqual(Date.parse('2026-07-12T22:00:00Z'))
    expect(Date.parse(endIso)).toBeGreaterThanOrEqual(Date.parse('2026-07-13T21:00:00Z'))
  })
})

describe.skipIf(ARCHIVE_DIR == null)('archived vendor reports', () => {
  const dates = archiveDates()

  it('the archive was found and holds fills reports', () => {
    expect(dates.length).toBeGreaterThan(0)
  })

  it('every archived report has the SAME header we documented (vendor drift alarm)', () => {
    for (const date of dates) {
      const header = archiveCsv(date)!.split(/\r?\n/)[0].trim()
      expect(`${date}: ${header}`).toBe(`${date}: ${EOD_FILLS_COLUMNS.join(',')}`)
    }
  })

  for (const date of dates) {
    it(`${date}: parses, and every planned row is fully accounted for`, () => {
      const rows = parseEodFillsCsv(archiveCsv(date)!)
      expect(rows.length).toBeGreaterThan(0)
      const owned = new Map(rows.map(r => [r.account, new Set<string>()]))
      const plan = planEodBackfill({
        eodRows: rows,
        existingFillIdsByAccount: owned,
        contractSpecFor,
        reportDate: date,
      })

      expect(plan.inserts.length + plan.skipped.length).toBe(rows.length)
      for (const insert of plan.inserts) {
        expect(insert.fillId).toBeTruthy()
        expect(insert.fillTimeIso.endsWith('Z')).toBe(true)
        expect(insert.quantity).toBeGreaterThan(0)
        expect(insert.price).toBeGreaterThan(0)

        if (insert.isClosing) {
          expect(insert.movementType.startsWith('Exit')).toBe(true)
          expect(Number.isFinite(insert.netPnl as number)).toBe(true)
        } else {
          expect(insert.movementType.startsWith('Enter')).toBe(true)
          expect(insert.netPnl).toBeNull()
        }

        expect((insert.rawRow as any).trade).toBeUndefined()
      }
    })
  }

  it('2026-07-13 (the blackout day) plans exactly what the vendor file supports', () => {
    const rows = parseEodFillsCsv(archiveCsv('2026-07-13')!)
    const owned = new Map(rows.map(r => [r.account, new Set<string>()]))
    const plan = planEodBackfill({ eodRows: rows, existingFillIdsByAccount: owned, contractSpecFor, reportDate: '2026-07-13' })
    expect(rows).toHaveLength(6102)
    expect(plan.inserts).toHaveLength(2199)
    expect(plan.skippedByReason).toEqual({
      not_filled: 3282,
      ambiguous_open_pairing: 601,
      unsupported_position_effect: 20,
    })
  })

  it('2026-07-13 blackout window: 148 fills, all accounted for, none guessed', () => {
    const rows = parseEodFillsCsv(archiveCsv('2026-07-13')!)
    const filled = rows
      .filter(r => r.status === 'Filled')
      .sort((a, b) => String(a.lastFillTimeUtc).localeCompare(String(b.lastFillTimeUtc)))
    const blackout = filled.slice(0, 148)
    expect(blackout[0].lastFillTimeUtc).toBe('2026-07-12 22:00:31.290')
    expect(blackout[147].lastFillTimeUtc).toBe('2026-07-12 22:49:08.358')
    const accounts = new Set(blackout.map(r => r.account))
    expect(accounts.size).toBe(19)

    const blackoutIds = new Set(blackout.map(r => r.orderId))
    const existing = new Map<string, Set<string>>()
    for (const a of accounts) existing.set(a, new Set<string>())
    for (const r of filled) {
      if (accounts.has(r.account) && !blackoutIds.has(r.orderId)) existing.get(r.account)!.add(r.orderId)
    }
    const plan = planEodBackfill({ eodRows: rows, existingFillIdsByAccount: existing, contractSpecFor, reportDate: '2026-07-13' })
    expect(plan.inserts).toHaveLength(120)
    expect(plan.skippedByReason.ambiguous_open_pairing).toBe(27)
    expect(plan.skippedByReason.unsupported_position_effect).toBe(1)
    expect(120 + 27 + 1).toBe(blackout.length)

    const restricted = planEodBackfill({
      eodRows: blackout,
      existingFillIdsByAccount: new Map([...accounts].map(a => [a, new Set<string>()])),
      contractSpecFor,
      reportDate: '2026-07-13',
    })
    expect(restricted.inserts).toHaveLength(120)
    expect(restricted.skippedByReason.ambiguous_open_pairing).toBe(27)
  })

  it('a second pass over 2026-07-13 plans ZERO new inserts', () => {
    const rows = parseEodFillsCsv(archiveCsv('2026-07-13')!)
    const owned = new Map(rows.map(r => [r.account, new Set<string>()]))
    const first = planEodBackfill({ eodRows: rows, existingFillIdsByAccount: owned, contractSpecFor })
    const after = new Map<string, Set<string>>()
    for (const [account] of owned) after.set(account, new Set<string>())
    for (const i of first.inserts) after.get(i.externalAccountId)!.add(i.fillId)
    const second = planEodBackfill({ eodRows: rows, existingFillIdsByAccount: after, contractSpecFor })
    expect(second.inserts).toHaveLength(0)
    expect(second.skippedByReason.already_present).toBe(first.inserts.length)
  })

  it('blank oto_uuid is the dominant refusal and is never grouped (56k blank rows in the archive)', () => {
    let blank = 0
    for (const date of dates) {
      const rows = parseEodFillsCsv(archiveCsv(date)!)
      blank += rows.filter(r => r.status === 'Filled' && r.otoUuid == null).length
    }
    expect(blank).toBeGreaterThan(50_000)
  })
})

const readRepo = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('the INSERT stays idempotent and fully cast', () => {
  const src = readRepo('src/lib/wc-eod-reconcile.ts')
  const insertSql = src.slice(src.indexOf('INSERT INTO wc_fills'), src.indexOf('RETURNING id'))

  it('is guarded by WHERE NOT EXISTS on (external_account_id, fill_id)', () => {

    expect(insertSql).toMatch(/WHERE NOT EXISTS/)
    expect(insertSql).toMatch(/external_account_id = \$1::text/)
    expect(insertSql).toMatch(/fill_id = \$2::text/)
  })

  it('casts EVERY placeholder ($1/$2 appear twice — Postgres cannot deduce them)', () => {
    const placeholders = insertSql.match(/\$\d+(::[a-z]+)?/g) ?? []
    expect(placeholders.length).toBeGreaterThan(0)
    const uncast = placeholders.filter(p => !p.includes('::'))
    expect(uncast).toEqual([])
    expect(insertSql).toMatch(/\$14::jsonb/)
    expect(insertSql).toMatch(/\$13::boolean/)
  })

  it('never writes a redis_message_id or a provider_trade_id', () => {
    expect(insertSql).toMatch(/provider_trade_id,/)
    expect(insertSql).toMatch(/NULL, \$3::text/)
  })
})

describe('cron wiring', () => {
  it('the route is cron-authed, dynamic, long-running and migrates first', () => {
    const route = readRepo('src/app/api/cron/wc-eod-reconcile/route.ts')
    expect(route).toMatch(/verifyCronAuth\(request\)/)
    expect(route).toMatch(/export const dynamic = 'force-dynamic'/)
    expect(route).toMatch(/export const maxDuration = 300/)
    expect(route).toMatch(/await ensureSchema\(\)/)
  })

  it('vendor failures answer 200, not 500 (hard rule 4)', () => {
    const route = readRepo('src/app/api/cron/wc-eod-reconcile/route.ts')
    const catchBlock = route.slice(route.lastIndexOf('} catch'))
    expect(catchBlock).toMatch(/NextResponse\.json\(\{/)
    expect(catchBlock).not.toMatch(/status:\s*5\d\d/)
  })

  it('calls a session irrecoverable only after the retention floor and an explicit 404/410', () => {
    const route = readRepo('src/app/api/cron/wc-eod-reconcile/route.ts')
    const catchBlock = route.slice(route.indexOf('// Hard rule 4: vendor/parse failures'))
    expect(catchBlock).toContain('30 * 24 * 60 * 60_000')
    expect(catchBlock).toContain('/\\bHTTP (404|410)\\b/')
    expect(catchBlock).toContain("? 'retention_expired' as const")
    expect(catchBlock).toContain(": 'vendor_error' as const")

    const db = readRepo('src/lib/db.ts')
    const ledgerWriter = db.slice(
      db.indexOf('export async function recordWcEodReconcileRun'),
      db.indexOf('export async function persistWcEodAccountCoverage'),
    )
    expect(ledgerWriter).toContain("WHEN 'retention_expired' THEN 3")
    expect(ledgerWriter).toContain("WHEN 'truncated' THEN 2")
    expect(ledgerWriter).toContain("WHEN 'vendor_error' THEN 1")
    expect(catchBlock).toContain('recoveryOutcome')
  })

  it('vercel.json schedules it daily after the vendor settle job', () => {
    const cfg = JSON.parse(readRepo('vercel.json'))
    const entry = cfg.crons.find((c: any) => c.path === '/api/cron/wc-eod-reconcile')
    expect(entry).toEqual({ path: '/api/cron/wc-eod-reconcile', schedule: '30 2 * * *' })
  })
})
