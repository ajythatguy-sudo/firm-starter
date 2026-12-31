import type Client from 'ssh2-sftp-client'
import { listDir, getFile, SFTP_FOLDERS } from './sftp'

export const REPORT_ACCOUNTS_DOCUMENTED_COLUMN_COUNT = 135 as const
export const REPORT_ACCOUNTS_SUPPORTS_LIQUIDATING_ONLY = false as const

export interface ReportAccountRow {
  ibId: string
  accountId: string
  accountName: string
  currency: string
  accountType: string
  customerOrFirm: string
  status: string
  riskAlgorithm: string
  rms: string
}

export interface ReportAccountRiskRow {
  ibId: string
  accountId: string
  buyLimit: number | null
  sellLimit: number | null
  lossLimit: number | null
  maxOrderQuantity: number | null
  minAccountBalance: number | null
}

export interface ReportFileEntry {
  name: string
  size: number
  modifyTime: number
}

export async function listReportDumps(client: Client, folder: string): Promise<ReportFileEntry[]> {
  const entries = await listDir(client, folder)
  const dumps: ReportFileEntry[] = []
  for (const e of entries) {
    if (e.type !== '-') continue
    if (e.name.startsWith('marker.')) continue
    dumps.push({
      name: e.name,
      size: Number(e.size) || 0,
      modifyTime: Number(e.modifyTime) || 0,
    })
  }
  dumps.sort((a, b) => b.modifyTime - a.modifyTime)
  return dumps
}

export async function readLatestDump<T>(
  client: Client,
  folder: string,
  parse: (csv: string) => T | null,
): Promise<{ entry: ReportFileEntry | null; value: T | null }> {
  const dumps = await listReportDumps(client, folder)
  if (dumps.length === 0) return { entry: null, value: null }
  const newest = dumps[0]
  const buf = await getFile(client, `${folder}/${newest.name}`)

  const text = buf.toString('utf8')
  const value = parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text)
  return { entry: newest, value }
}

export function parseAccountsCsv(csv: string): ReportAccountRow[] {
  const rows: ReportAccountRow[] = []
  const lines = csv.split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    const cells = line.split(',')
    if (cells.length < 9) continue

    const c4 = (cells[3] || '').trim().toUpperCase()
    if (c4 === 'CURRENCY' || !/^[A-Z]{3}$/.test(c4)) continue
    rows.push({
      ibId: (cells[0] || '').trim(),
      accountId: (cells[1] || '').trim(),
      accountName: (cells[2] || '').trim(),
      currency: c4,
      accountType: (cells[4] || '').trim(),
      customerOrFirm: (cells[5] || '').trim(),
      status: (cells[6] || '').trim(),
      riskAlgorithm: (cells[7] || '').trim(),
      rms: (cells[8] || '').trim(),
    })
  }
  return rows
}

export function findAccountById(rows: ReportAccountRow[], accountId: string): ReportAccountRow | null {
  for (const r of rows) {
    if (r.accountId === accountId) return r
  }
  return null
}

export function parseAccountRiskCsv(csv: string): ReportAccountRiskRow[] {
  const rows: ReportAccountRiskRow[] = []
  const lines = csv.split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    const cells = line.split(',')
    if (cells.length < 2) continue

    const c1 = (cells[0] || '').trim().toLowerCase()
    if (c1 === 'ib id' || c1 === 'ib_id') continue
    rows.push({
      ibId: (cells[0] || '').trim(),
      accountId: (cells[1] || '').trim(),
      buyLimit: numOrNull(cells[2]),
      sellLimit: numOrNull(cells[3]),
      lossLimit: numOrNull(cells[4]),
      maxOrderQuantity: numOrNull(cells[5]),
      minAccountBalance: numOrNull(cells[6]),
    })
  }
  return rows
}

export function findRiskById(rows: ReportAccountRiskRow[], accountId: string): ReportAccountRiskRow | null {
  for (const r of rows) {
    if (r.accountId === accountId) return r
  }
  return null
}

function numOrNull(cell: string | undefined): number | null {
  if (cell === undefined) return null
  const trimmed = cell.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

export interface ReportFillRow {
  fillId: string | null
  accountId: string
  fillTime: string
  symbol: string | null
  exchange: string | null
  side: string | null
  quantity: number | null
  price: number | null
  grossPnl: number | null
  netPnl: number | null
  commission: number | null
  isClosing: boolean | null
  raw: Record<string, string>
}

export interface ReportPerformanceRow {
  accountId: string
  periodStart: string | null
  periodEnd: string | null
  startingBalance: number | null
  endingBalance: number | null
  netPnl: number | null
  grossPnl: number | null
  commission: number | null
  peakBalance: number | null
  raw: Record<string, string>
}

function normName(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_\-]/g, '')
}

function pickCol(map: Map<string, number>, candidates: string[]): number {
  for (const c of candidates) {
    const idx = map.get(normName(c))
    if (idx !== undefined) return idx
  }
  return -1
}

function safeRow(line: string): string[] | null {
  if (!line.trim()) return null
  return line.split(',').map((c) => c.trim())
}

function cellAt(row: string[], idx: number): string | undefined {
  if (idx < 0) return undefined
  return row[idx]
}

function parseDateLoose(raw: string | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const m = trimmed.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`
  }

  const d = new Date(trimmed)
  if (!isNaN(d.getTime())) return d.toISOString()
  return null
}

export function parseFillsCsv(csv: string): ReportFillRow[] {
  const lines = csv.split(/\r?\n/)
  if (lines.length === 0) return []
  const firstRow = safeRow(lines[0])
  if (!firstRow) return []

  const map = new Map<string, number>()
  firstRow.forEach((cell, i) => {
    const n = normName(cell)
    if (n) map.set(n, i)
  })
  const colFillId      = pickCol(map, ['Fill Id', 'FillId', 'fill_id', 'Fill #', 'Trade Id', 'TradeId'])
  const colAccountId   = pickCol(map, ['Account ID', 'Account Id', 'AccountId', 'account_id', 'Account'])
  const colFillTime    = pickCol(map, ['Fill Time', 'FillTime', 'fill_time', 'Time', 'Timestamp', 'Trade Time'])
  const colSymbol      = pickCol(map, ['Symbol', 'Instrument', 'Product Symbol', 'Product'])
  const colExchange    = pickCol(map, ['Exchange', 'Market'])
  const colSide        = pickCol(map, ['Side', 'B/S', 'Buy/Sell', 'Order Side'])
  const colQuantity    = pickCol(map, ['Quantity', 'Qty', 'Filled Quantity', 'Fill Quantity', 'Size'])
  const colPrice       = pickCol(map, ['Price', 'Fill Price', 'Avg Fill Price', 'Average Price'])
  const colGrossPnl    = pickCol(map, ['Gross P&L', 'Gross PnL', 'gross_pnl', 'GrossPnl', 'Gross Profit'])
  const colNetPnl      = pickCol(map, ['Net P&L', 'Net PnL', 'net_pnl', 'NetPnl', 'Net Profit', 'P&L'])
  const colCommission  = pickCol(map, ['Commission', 'Total Commission', 'Fees'])
  const colIsClosing   = pickCol(map, ['Closing', 'Is Closing', 'Open/Close', 'Order Type'])

  const out: ReportFillRow[] = []
  for (let i = 1; i < lines.length; i++) {
    const row = safeRow(lines[i])
    if (!row) continue
    const accountId = cellAt(row, colAccountId)?.trim()
    if (!accountId) continue
    const fillTime = parseDateLoose(cellAt(row, colFillTime))
    if (!fillTime) continue
    const raw: Record<string, string> = {}
    firstRow.forEach((header, idx) => {
      const v = row[idx]
      if (v !== undefined) raw[header] = v
    })
    const closingRaw = (cellAt(row, colIsClosing) || '').trim().toLowerCase()
    const isClosing = closingRaw
      ? /close|exit|c$|liquidat/.test(closingRaw)
      : null
    out.push({
      fillId: (cellAt(row, colFillId) || '').trim() || null,
      accountId,
      fillTime,
      symbol: (cellAt(row, colSymbol) || '').trim() || null,
      exchange: (cellAt(row, colExchange) || '').trim() || null,
      side: (cellAt(row, colSide) || '').trim() || null,
      quantity: numOrNull(cellAt(row, colQuantity)),
      price: numOrNull(cellAt(row, colPrice)),
      grossPnl: numOrNull(cellAt(row, colGrossPnl)),
      netPnl: numOrNull(cellAt(row, colNetPnl)),
      commission: numOrNull(cellAt(row, colCommission)),
      isClosing,
      raw,
    })
  }
  return out
}

export function parsePerformanceReportCsv(csv: string): ReportPerformanceRow[] {
  const lines = csv.split(/\r?\n/)
  if (lines.length === 0) return []
  const firstRow = safeRow(lines[0])
  if (!firstRow) return []
  const map = new Map<string, number>()
  firstRow.forEach((cell, i) => {
    const n = normName(cell)
    if (n) map.set(n, i)
  })
  const colAccountId       = pickCol(map, ['Account ID', 'Account Id', 'AccountId', 'account_id', 'Account'])
  const colPeriodStart     = pickCol(map, ['Period Start', 'Start Time', 'From', 'Start Date', 'Begin Date'])
  const colPeriodEnd       = pickCol(map, ['Period End', 'End Time', 'To', 'End Date', 'Date'])
  const colStartingBalance = pickCol(map, ['Starting Balance', 'Begin Balance', 'Opening Balance'])
  const colEndingBalance   = pickCol(map, ['Ending Balance', 'End Balance', 'Closing Balance', 'Balance'])
  const colNetPnl          = pickCol(map, ['Net P&L', 'Net PnL', 'net_pnl', 'NetPnl', 'Net Profit'])
  const colGrossPnl        = pickCol(map, ['Gross P&L', 'Gross PnL', 'gross_pnl', 'GrossPnl', 'Gross Profit'])
  const colCommission      = pickCol(map, ['Commission', 'Total Commission', 'Fees'])
  const colPeakBalance     = pickCol(map, ['Peak Balance', 'Maximum Balance', 'Max Balance', 'High Water Mark'])

  const out: ReportPerformanceRow[] = []
  for (let i = 1; i < lines.length; i++) {
    const row = safeRow(lines[i])
    if (!row) continue
    const accountId = cellAt(row, colAccountId)?.trim()
    if (!accountId) continue
    const raw: Record<string, string> = {}
    firstRow.forEach((header, idx) => {
      const v = row[idx]
      if (v !== undefined) raw[header] = v
    })
    out.push({
      accountId,
      periodStart: parseDateLoose(cellAt(row, colPeriodStart)),
      periodEnd: parseDateLoose(cellAt(row, colPeriodEnd)),
      startingBalance: numOrNull(cellAt(row, colStartingBalance)),
      endingBalance: numOrNull(cellAt(row, colEndingBalance)),
      netPnl: numOrNull(cellAt(row, colNetPnl)),
      grossPnl: numOrNull(cellAt(row, colGrossPnl)),
      commission: numOrNull(cellAt(row, colCommission)),
      peakBalance: numOrNull(cellAt(row, colPeakBalance)),
      raw,
    })
  }
  return out
}

export function findPerformanceById(
  rows: ReportPerformanceRow[],
  accountId: string,
): ReportPerformanceRow | null {
  for (const r of rows) {
    if (r.accountId === accountId) return r
  }
  return null
}

export function filterFillsByAccount(
  rows: ReportFillRow[],
  accountId: string,
): ReportFillRow[] {
  return rows.filter((r) => r.accountId === accountId)
}

export { SFTP_FOLDERS }
