import { sql } from '@vercel/postgres'
import type { ReconstructionBar } from './mae-reconstruction'

const HIST_BASE = process.env.DATABENTO_HIST_BASE || 'https://hist.databento.com/v0'
const DATASET = 'GLBX.MDP3'

const PX_SCALE = 1e9

const NS_PER_MS = 1e6

const T_PLUS_ONE_MS = 24 * 3600_000

export type BarSchema = 'ohlcv-1s' | 'ohlcv-1m'
export const SCHEMA_SECONDS: Record<BarSchema, number> = { 'ohlcv-1s': 1, 'ohlcv-1m': 60 }

export interface BarsRequest {
  rawSymbol: string
  startIso: string
  endIso: string
  schema: BarSchema
}

export interface BarsResult {
  bars: ReconstructionBar[]
  schema: BarSchema
  resolutionSeconds: number

  source: 'cache' | 'vendor' | 'unavailable'
  reason?: string
}

export class BarsBudget {
  private readonly deadlineMs: number

  constructor(budgetMs: number) {
    this.deadlineMs = Date.now() + Math.max(0, Math.floor(budgetMs) || 0)
  }
  remainingMs(): number { return Math.max(0, Math.floor(this.deadlineMs - Date.now())) }
  expired(): boolean { return this.remainingMs() <= 0 }
}

async function underBudget<T>(p: Promise<T>, budget: BarsBudget, onTimeout: T): Promise<T> {

  const safe = p.catch(() => onTimeout)
  const remaining = budget.remainingMs()
  if (remaining <= 0) return onTimeout
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      safe,
      new Promise<T>(resolve => { timer = setTimeout(() => resolve(onTimeout), remaining) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function apiKey(): string | null {
  const k = process.env.DATABENTO_API_KEY
  return k && k.trim() ? k.trim() : null
}

async function fetchFromVendor(req: BarsRequest, budget: BarsBudget): Promise<BarsResult> {
  const key = apiKey()
  if (!key) return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 'no_api_key' }

  const endMs = Date.parse(req.endIso)
  if (!Number.isFinite(endMs)) {
    return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 'invalid_window' }
  }

  if (endMs > Date.now() - T_PLUS_ONE_MS) {
    return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 't_plus_one_guard' }
  }
  if (budget.expired()) {
    return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 'budget_exhausted' }
  }

  const qs = new URLSearchParams({
    dataset: DATASET,
    symbols: req.rawSymbol,
    schema: req.schema,
    start: req.startIso,
    end: req.endIso,
    stype_in: 'raw_symbol',
    encoding: 'json',
  })
  const auth = 'Basic ' + Buffer.from(`${key}:`).toString('base64')
  const fail = (reason: string) => ({
    bars: [] as ReconstructionBar[], schema: req.schema,
    resolutionSeconds: SCHEMA_SECONDS[req.schema],
    source: 'unavailable' as const, reason,
  })

  const MAX_ATTEMPTS = 3
  const RETRY_HEADROOM_MS = 6_000
  let lastReason = 'vendor_error'
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {

      const backoff = 300 * Math.pow(3, attempt - 2) + Math.floor(Math.random() * 200)
      if (budget.remainingMs() < backoff + RETRY_HEADROOM_MS) break
      await new Promise(r => setTimeout(r, backoff))
      if (budget.expired()) break
    }
    try {
      const res = await fetch(`${HIST_BASE}/timeseries.get_range?${qs}`, {
        headers: { Authorization: auth },

        signal: AbortSignal.timeout(Math.max(0, Math.floor(Math.min(budget.remainingMs(), 30_000)))),
        cache: 'no-store',
      })
      if (!res.ok) {
        lastReason = `vendor_http_${res.status}`

        if (res.status === 429 || res.status >= 500) {
          console.warn(`[mae-bars] ${lastReason} for ${req.rawSymbol} ${req.schema} (attempt ${attempt}/${MAX_ATTEMPTS})`)
          continue
        }
        return fail(lastReason)
      }
      const text = await res.text()
      const bars: ReconstructionBar[] = []

      let malformed = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          const r = JSON.parse(line)

          const num = (v: unknown): number | null => {
            if (v == null || v === '') return null
            const n = Number(v)
            return Number.isFinite(n) ? n : null
          }
          const tsNs = num(r?.hd?.ts_event)
          const rawO = num(r.open), rawH = num(r.high), rawL = num(r.low), rawC = num(r.close)
          if (tsNs == null || rawO == null || rawH == null || rawL == null || rawC == null) { malformed++; continue }
          const o = rawO / PX_SCALE, h = rawH / PX_SCALE, l = rawL / PX_SCALE, c = rawC / PX_SCALE

          if (!(l <= h && l <= o && o <= h && l <= c && c <= h) || l <= 0) { malformed++; continue }
          bars.push({ timeIso: new Date(tsNs / NS_PER_MS).toISOString(), open: o, high: h, low: l, close: c })
        } catch { malformed++ }
      }
      if (malformed > 0) {
        console.error(`[mae-bars] ${malformed} unparseable record(s) for ${req.rawSymbol} ${req.schema} — refusing the window (fail-closed)`)

        lastReason = 'vendor_partial_response'
        continue
      }
      bars.sort((a, b) => Date.parse(a.timeIso) - Date.parse(b.timeIso))
      if (attempt > 1) {
        console.log(`[mae-bars] recovered ${req.rawSymbol} ${req.schema} on attempt ${attempt}`)
      }
      return { bars, schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'vendor' as const }
    } catch (err: any) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return fail('budget_exhausted')
      }

      const cls = String(err?.name ?? 'Error').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32) || 'Error'
      lastReason = `vendor_error:${cls}`
      console.error(
        `[mae-bars] vendor fetch THREW ${cls} for ${req.rawSymbol} ${req.schema} `
        + `${req.startIso}..${req.endIso} (attempt ${attempt}/${MAX_ATTEMPTS}): `
        + `${String(err?.message ?? '').slice(0, 300)}`
        + (err?.cause ? ` | cause: ${String(err.cause?.message ?? err.cause).slice(0, 200)}` : ''))
    }
  }
  return fail(lastReason)
}

const CACHE_PARSER_VERSION = 'v2'

function cacheKey(req: BarsRequest): string {
  return `${CACHE_PARSER_VERSION}|${DATASET}|${req.rawSymbol}|${req.schema}|${req.startIso}|${req.endIso}`
}

function cachedBarsValid(parsed: unknown, req: BarsRequest): parsed is ReconstructionBar[] {
  if (!Array.isArray(parsed) || parsed.length === 0) return false
  const winStart = Date.parse(req.startIso)
  const winEnd = Date.parse(req.endIso)
  const resMs = SCHEMA_SECONDS[req.schema] * 1000
  let prev = -Infinity
  for (const b of parsed) {
    if (!b || typeof b !== 'object') return false
    const t = Date.parse((b as any).timeIso)
    if (!Number.isFinite(t)) return false

    if (Number.isFinite(winStart) && Number.isFinite(winEnd)
        && (t + resMs <= winStart || t >= winEnd)) return false
    if (t < prev) return false
    prev = t
    const { open: o, high: h, low: l, close: c } = b as any
    if (![o, h, l, c].every(v => typeof v === 'number' && Number.isFinite(v))) return false
    if (!(l <= h && l <= o && o <= h && l <= c && c <= h) || l <= 0) return false
  }
  return true
}

export async function getBars(req: BarsRequest, budget: BarsBudget): Promise<BarsResult> {

  const endMsGuard = Date.parse(req.endIso)
  if (!Number.isFinite(endMsGuard)) {
    return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 'invalid_window' }
  }
  if (endMsGuard > Date.now() - T_PLUS_ONE_MS) {
    return { bars: [], schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'unavailable', reason: 't_plus_one_guard' }
  }

  const key = cacheKey(req)
  try {
    const { rows } = await underBudget(
      sql.query(`SELECT bars_json FROM mae_bars_cache WHERE cache_key = $1 LIMIT 1`, [key]),
      budget, { rows: [] } as any)
    if (rows.length > 0 && rows[0].bars_json) {
      const parsed = typeof rows[0].bars_json === 'string' ? JSON.parse(rows[0].bars_json) : rows[0].bars_json

      if (cachedBarsValid(parsed, req)) {
        return { bars: parsed, schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'cache' }
      }
      console.error(`[mae-bars] cached rows for ${key} failed structural validation — ignoring the cache row`)
    }
  } catch {   }

  try {
    const { rows } = await underBudget(
      sql.query(
        `SELECT bars_json FROM mae_bars_cache
          WHERE dataset = $1 AND raw_symbol = $2 AND schema = $3
            AND window_start <= $4::timestamptz AND window_end >= $5::timestamptz
            AND cache_key LIKE $6
          ORDER BY bar_count ASC
          LIMIT 1`,
        [DATASET, req.rawSymbol, req.schema, req.startIso, req.endIso, `${CACHE_PARSER_VERSION}|%`],
      ),
      budget, { rows: [] } as any)
    if (rows.length > 0 && rows[0].bars_json) {
      const parsed = typeof rows[0].bars_json === 'string' ? JSON.parse(rows[0].bars_json) : rows[0].bars_json
      if (Array.isArray(parsed)) {
        const winStart = Date.parse(req.startIso)
        const winEnd = Date.parse(req.endIso)
        const resMs = SCHEMA_SECONDS[req.schema] * 1000
        const trimmed = parsed.filter((b: any) => {
          const t = Date.parse(b?.timeIso)
          return Number.isFinite(t) && !(t + resMs <= winStart || t >= winEnd)
        })
        if (cachedBarsValid(trimmed, req)) {
          return { bars: trimmed, schema: req.schema, resolutionSeconds: SCHEMA_SECONDS[req.schema], source: 'cache' }
        }
      }
    }
  } catch {   }

  const fresh = await fetchFromVendor(req, budget)
  if (fresh.source === 'vendor' && fresh.bars.length > 0) {

    await underBudget(sql.query(
      `INSERT INTO mae_bars_cache (cache_key, dataset, raw_symbol, schema, window_start, window_end, bar_count, bars_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       ON CONFLICT (cache_key) DO NOTHING`,
      [key, DATASET, req.rawSymbol, req.schema, req.startIso, req.endIso, fresh.bars.length, JSON.stringify(fresh.bars)],
    ), budget, undefined as any)
  }
  return fresh
}

const MONTH_CODES: Record<string, string> = {
  '01': 'F', '02': 'G', '03': 'H', '04': 'J', '05': 'K', '06': 'M',
  '07': 'N', '08': 'Q', '09': 'U', '10': 'V', '11': 'X', '12': 'Z',
}
export function toDatabentoRawSymbol(symbol: string | null | undefined): string | null {
  const s = String(symbol ?? '').trim().toUpperCase()
  if (!s) return null

  const spaced = s.match(/^([A-Z0-9]{1,4})\s+(\d{2})-(\d{2,4})$/)
  if (spaced) {
    const code = MONTH_CODES[spaced[2]]
    if (!code) return null
    const yr = spaced[3].slice(-1)
    return `${spaced[1]}${code}${yr}`
  }

  const compact = s.replace(/^[A-Z]{1,4}[.:]/, '')
  const m = compact.match(/^([A-Z0-9]{1,4}?)([FGHJKMNQUVXZ])(\d{1,2})$/)
  if (m) return `${m[1]}${m[2]}${m[3].slice(-1)}`
  return null
}
