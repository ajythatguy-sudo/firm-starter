import { sql } from '@vercel/postgres'
import {
  getCycleAnchorIsoBefore,
  getTradeseaFillsInWindow,
  getWealthchartsFillsInWindow,
} from './db'
import { futuresRootOf } from './payout-conduct-checks'
import { normalizeTradeseaFillsWithCoverage } from './tradesea-trade-normalize'
import { normalizeWealthchartsFillsWithCoverage } from './wealthcharts-trade-normalize'

const TWIN_TOLERANCE_MS = 90_000

const SIMILARITY_PCT = 0.5
const MIN_MATCHED = 6

export const TRADESEA_PROVIDER_FILL_LIMIT = 5000

export const WC_PROVIDER_FILL_LIMIT = 100_000

const MAX_PEER_CANDIDATES = 250
const PEER_RESOLVE_CONCURRENCY = 8

export interface CopyTradeMatch {
  peerPayoutId: string
  peerUserId: string
  peerEmail: string
  peerStatus: string
  matchedTrades: number
  ownTradeCount: number
  peerTradeCount: number

  similarity: number
}

export interface CopyTradePeerGap {
  peerPayoutId: string
  reason: string
}

export interface CopyTradeScreenCoverage {

  candidates: number

  viable: number

  resolved: number

  bestEffort: number

  unresolved: CopyTradePeerGap[]

  truncated: boolean

  complete: boolean
}

export interface CopyTradeScreenResult {
  matches: CopyTradeMatch[]
  coverage: CopyTradeScreenCoverage
}

interface NormTrade {
  sym: string
  entryMs: number
  exitMs: number
}

interface PayoutTradeSourceRow {
  id: string
  user_id: string
  account_id: string | null
  status: string
  trade_data_snapshot: any
  created_at: string | Date
  email?: string | null
  provider?: string | null
  external_account_id?: string | null
  account_created_at?: string | Date | null
}

type FillProvider = 'wealthcharts' | 'tradesea'

function snapshotObject(value: any): any {
  if (typeof value !== 'string') return value ?? {}
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

function nonEmptyString(value: unknown): string | null {
  const normalized = String(value ?? '').trim()
  return normalized || null
}

function fillProviderOf(row: PayoutTradeSourceRow): FillProvider | null {
  const snapshot = snapshotObject(row.trade_data_snapshot)
  const snapshotProvider = String(snapshot?.provider ?? '').trim().toLowerCase()
  if (snapshotProvider) {
    return snapshotProvider === 'wealthcharts' || snapshotProvider === 'tradesea'
      ? snapshotProvider
      : null
  }
  const accountProvider = String(row.provider ?? '').trim().toLowerCase()
  return accountProvider === 'wealthcharts' || accountProvider === 'tradesea'
    ? accountProvider
    : null
}

function immutableCycleStart(snapshot: any): unknown {
  return [
    snapshot?.cycleStartIso,
    snapshot?.cycleAnchorIso,
    snapshot?.cycleStartedAt,
    snapshot?.cycleStartUtc,
  ].find(value => nonEmptyString(value)) ?? null
}

function requiredIso(value: string | Date | null | undefined, label: string): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ''))
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`Copy-trade screen cannot resolve ${label}`)
  }
  return date.toISOString()
}

function symRoot(t: any): string {

  const raw = (typeof t?.contract === 'string' ? t.contract : t?.contract?.name) ?? t?.symbolName ?? t?.symbol ?? ''

  const token = String(raw)
    .trim()
    .replace(/^\//, '')
    .replace(/^[A-Za-z]{1,8}\./, '')
    .toUpperCase()
    .split(/[\s-]/, 1)[0]

  const compactFuture = token.match(/^([A-Z0-9]+?)[FGHJKMNQUVXZ]\d{1,4}$/)

  if (compactFuture) return futuresRootOf(compactFuture[1]) ?? compactFuture[1]
  const m = token.match(/^[A-Z0-9]+/)
  const root = m?.[0] ?? ''
  return root ? (futuresRootOf(root) ?? root) : ''
}

function epochOf(v: any): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const p = Date.parse(String(v ?? ''))
  return Number.isFinite(p) ? p : NaN
}

function normalizeTradeRows(trades: readonly any[]): NormTrade[] {
  const out: NormTrade[] = []
  for (const t of trades) {
    const entryMs = epochOf(t?.entryDate ?? t?.openedAt)
    const exitMs = epochOf(t?.exitDate ?? t?.closedAt)
    const sym = symRoot(t)
    if (!sym || !Number.isFinite(entryMs) || !Number.isFinite(exitMs)) continue
    out.push({ sym, entryMs, exitMs })
  }
  return out
}

function normalizeSnapshotTrades(snapshotValue: any): NormTrade[] {
  const snapshot = snapshotObject(snapshotValue)
  const trades: any[] = Array.isArray(snapshot?.trades) ? snapshot.trades : []
  return normalizeTradeRows(trades)
}

async function resolvePayoutTrades(
  row: PayoutTradeSourceRow,
  suppliedTrades?: readonly any[],
): Promise<NormTrade[]> {
  const provider = fillProviderOf(row)
  if (suppliedTrades !== undefined) {
    const normalized = normalizeTradeRows(suppliedTrades)
    if (provider && normalized.length === 0) {
      throw new Error(`Copy-trade ${provider} supplied source has no usable trades for payout ${row.id}`)
    }
    return normalized
  }
  if (!provider) return normalizeSnapshotTrades(row.trade_data_snapshot)

  const snapshot = snapshotObject(row.trade_data_snapshot)

  const externalAccountId = nonEmptyString(snapshot?.accountId)
    ?? nonEmptyString(snapshot?.externalAccountId)
    ?? nonEmptyString(row.external_account_id)
  const databaseAccountId = nonEmptyString(snapshot?.databaseAccountId)
    ?? nonEmptyString(row.account_id)
  if (!databaseAccountId || !externalAccountId) {
    throw new Error(`Copy-trade ${provider} source is missing account metadata for payout ${row.id}`)
  }

  const payoutCreatedAt = requiredIso(row.created_at, `payout timestamp for ${row.id}`)
  const immutableAnchor = immutableCycleStart(snapshot)
  let cycleStartIso: string | null
  if (immutableAnchor != null && nonEmptyString(immutableAnchor)) {
    cycleStartIso = requiredIso(immutableAnchor as string | Date, `immutable cycle anchor for ${row.id}`)
  } else {
    const accountCreatedAt = requiredIso(
      snapshot?.accountCreatedAt ?? snapshot?.account?.createdAt ?? row.account_created_at,
      `account creation timestamp for ${row.id}`,
    )
    cycleStartIso = await getCycleAnchorIsoBefore(
      { id: databaseAccountId, createdAt: accountCreatedAt },
      payoutCreatedAt,
      { strict: true },
    )
  }
  if (!cycleStartIso) {
    throw new Error(`Copy-trade ${provider} cycle anchor is unavailable for payout ${row.id}`)
  }
  const normalizedCycleStart = requiredIso(cycleStartIso, `cycle anchor for ${row.id}`)
  if (new Date(normalizedCycleStart).getTime() > new Date(payoutCreatedAt).getTime()) {
    throw new Error(`Copy-trade ${provider} cycle anchor is after payout ${row.id}`)
  }

  try {
    if (provider === 'wealthcharts') {
      const evidenceWindow = snapshot?.wealthchartsEvidenceWindow
      const startExclusiveCursor = nonEmptyString(evidenceWindow?.startExclusive)
      const endInclusiveCursor = nonEmptyString(evidenceWindow?.endInclusive)
        ?? nonEmptyString(snapshot?.wealthchartsEvidenceEndCursor)

      if (
        !endInclusiveCursor
        || evidenceWindow?.startVerified !== true
        || evidenceWindow?.ingestPrefixVerified !== true
      ) {
        throw new Error(`WealthCharts immutable evidence cursor window is unavailable for payout ${row.id}`)
      }
      const immutableCycleEnd = snapshot?.cycleEndAt != null
        ? requiredIso(snapshot.cycleEndAt, `immutable cycle end for ${row.id}`)
        : payoutCreatedAt
      if (new Date(immutableCycleEnd).getTime() > new Date(payoutCreatedAt).getTime()) {
        throw new Error(`Copy-trade WealthCharts cycle end is after payout ${row.id}`)
      }
      const fills = await getWealthchartsFillsInWindow(
        externalAccountId,
        normalizedCycleStart,
        immutableCycleEnd,
        {
          startExclusiveCursor,
          endInclusiveCursor,
        },
      )
      if (fills.length >= WC_PROVIDER_FILL_LIMIT) {
        throw new Error(`WealthCharts fill window hit ${WC_PROVIDER_FILL_LIMIT}-row limit for payout ${row.id}`)
      }
      if (fills.length === 0) {
        throw new Error(`WealthCharts fill window returned no fills for historical payout ${row.id}`)
      }
      const reconstruction = normalizeWealthchartsFillsWithCoverage(fills)
      if (!reconstruction.coverage.complete) {
        throw new Error(`WealthCharts fill normalization is incomplete for historical payout ${row.id}`)
      }
      const normalized = normalizeTradeRows(reconstruction.trades)
      if (normalized.length === 0) {
        throw new Error(`WealthCharts fills produced no usable closed trades for historical payout ${row.id}`)
      }
      return normalized
    }

    const fills = await getTradeseaFillsInWindow(
      externalAccountId,
      normalizedCycleStart,
      payoutCreatedAt,
    )
    if (fills.length >= TRADESEA_PROVIDER_FILL_LIMIT) {
      throw new Error(`Tradesea fill window hit ${TRADESEA_PROVIDER_FILL_LIMIT}-row limit for payout ${row.id}`)
    }
    if (fills.length === 0) {
      throw new Error(`Tradesea fill window returned no fills for historical payout ${row.id}`)
    }
    const reconstruction = normalizeTradeseaFillsWithCoverage(fills)
    if (!reconstruction.coverage.complete) {
      throw new Error(`Tradesea fill normalization is incomplete for historical payout ${row.id}`)
    }
    const normalized = normalizeTradeRows(reconstruction.trades)
    if (normalized.length === 0) {
      throw new Error(`Tradesea fills produced no usable closed trades for historical payout ${row.id}`)
    }
    return normalized
  } catch (error: any) {
    throw new Error(
      `Copy-trade ${provider} fill reconstruction failed for payout ${row.id}: ${error?.message ?? 'unknown error'}`,
    )
  }
}

async function reconstructPeerTradesBestEffort(
  row: PayoutTradeSourceRow,
  provider: FillProvider,
): Promise<NormTrade[]> {
  const snapshot = snapshotObject(row.trade_data_snapshot)
  const externalAccountId = nonEmptyString(snapshot?.accountId)
    ?? nonEmptyString(snapshot?.externalAccountId)
    ?? nonEmptyString(row.external_account_id)
  const databaseAccountId = nonEmptyString(snapshot?.databaseAccountId)
    ?? nonEmptyString(row.account_id)
  if (!databaseAccountId || !externalAccountId) {
    throw new Error(`Copy-trade ${provider} source is missing account metadata for payout ${row.id}`)
  }
  const payoutCreatedAt = requiredIso(row.created_at, `payout timestamp for ${row.id}`)
  const payoutCreatedMs = new Date(payoutCreatedAt).getTime()

  const accountCreatedRaw = snapshot?.accountCreatedAt ?? snapshot?.account?.createdAt ?? row.account_created_at
  const accountCreatedMs = accountCreatedRaw instanceof Date
    ? accountCreatedRaw.getTime()
    : Date.parse(String(accountCreatedRaw ?? ''))
  const accountCreatedIso = Number.isFinite(accountCreatedMs) ? new Date(accountCreatedMs).toISOString() : null

  let windowStartIso: string | null = null
  const immutableAnchor = immutableCycleStart(snapshot)
  if (immutableAnchor != null && nonEmptyString(immutableAnchor)) {
    const anchorMs = Date.parse(String(immutableAnchor))
    if (Number.isFinite(anchorMs) && anchorMs <= payoutCreatedMs) {
      windowStartIso = new Date(anchorMs).toISOString()
    }
  }
  if (!windowStartIso) {
    const anchor = await getCycleAnchorIsoBefore(
      { id: databaseAccountId, createdAt: accountCreatedIso ?? undefined },
      payoutCreatedAt,
      { strict: true },
    ).catch(() => null)
    const anchorMs = anchor ? Date.parse(anchor) : NaN
    if (Number.isFinite(anchorMs) && anchorMs <= payoutCreatedMs) {
      windowStartIso = new Date(anchorMs).toISOString()
    }
  }
  if (!windowStartIso) windowStartIso = accountCreatedIso
  if (!windowStartIso) {
    throw new Error(`Copy-trade ${provider} scan window is unresolvable for payout ${row.id}`)
  }

  if (provider === 'wealthcharts') {
    const fills = await getWealthchartsFillsInWindow(externalAccountId, windowStartIso, payoutCreatedAt)
    if (fills.length >= WC_PROVIDER_FILL_LIMIT) {
      throw new Error(`WealthCharts best-effort fill window hit the ${WC_PROVIDER_FILL_LIMIT}-row limit for payout ${row.id}`)
    }
    if (fills.length === 0) {
      throw new Error(`WealthCharts best-effort fill window returned no fills for payout ${row.id}`)
    }
    return normalizeTradeRows(normalizeWealthchartsFillsWithCoverage(fills).trades)
  }
  const fills = await getTradeseaFillsInWindow(externalAccountId, windowStartIso, payoutCreatedAt)
  if (fills.length >= TRADESEA_PROVIDER_FILL_LIMIT) {
    throw new Error(`Tradesea best-effort fill window hit the ${TRADESEA_PROVIDER_FILL_LIMIT}-row limit for payout ${row.id}`)
  }
  if (fills.length === 0) {
    throw new Error(`Tradesea best-effort fill window returned no fills for payout ${row.id}`)
  }
  return normalizeTradeRows(normalizeTradeseaFillsWithCoverage(fills).trades)
}

interface PeerTradeResolution {
  trades: NormTrade[]
  bestEffort: boolean
}

async function resolvePeerTrades(row: PayoutTradeSourceRow): Promise<PeerTradeResolution> {
  try {
    return { trades: await resolvePayoutTrades(row), bestEffort: false }
  } catch (strictError: any) {
    const provider = fillProviderOf(row)
    if (!provider) throw strictError
    try {
      return { trades: await reconstructPeerTradesBestEffort(row, provider), bestEffort: true }
    } catch (fallbackError: any) {
      throw new Error(
        `${strictError?.message ?? strictError}; best-effort fallback also failed: ${fallbackError?.message ?? fallbackError}`,
      )
    }
  }
}

function minimumPeerPayoutMs(own: readonly NormTrade[]): number {

  const exits = own.map(trade => trade.exitMs).sort((a, b) => a - b)
  return exits[MIN_MATCHED - 1] - TWIN_TOLERANCE_MS
}

function peerCanStillMatch(
  peer: PayoutTradeSourceRow,
  minimumPayoutMs: number,
  latestOwnExitMs: number,
): boolean {
  const peerPayoutMs = new Date(peer.created_at).getTime()
  if (!Number.isFinite(peerPayoutMs)) {
    throw new Error(`Copy-trade screen cannot resolve payout timestamp for ${peer.id}`)
  }
  if (peerPayoutMs < minimumPayoutMs) return false

  const snapshot = snapshotObject(peer.trade_data_snapshot)
  const directAnchor = immutableCycleStart(snapshot)
  if (directAnchor != null && nonEmptyString(directAnchor)) {
    const cycleStartMs = new Date(String(directAnchor)).getTime()
    if (!Number.isFinite(cycleStartMs)) {
      throw new Error(`Copy-trade screen cannot resolve immutable cycle anchor for ${peer.id}`)
    }
    if (cycleStartMs > latestOwnExitMs + TWIN_TOLERANCE_MS) return false
  }
  return true
}

interface PeerResolution {
  peer: PayoutTradeSourceRow
  trades: NormTrade[]
  bestEffort: boolean
}

interface BoundedPeerResolutions {
  resolved: PeerResolution[]
  unresolved: CopyTradePeerGap[]
}

async function resolvePeersBounded(peers: readonly PayoutTradeSourceRow[]): Promise<BoundedPeerResolutions> {
  const resolved: PeerResolution[] = []
  const unresolved: CopyTradePeerGap[] = []

  for (let offset = 0; offset < peers.length; offset += PEER_RESOLVE_CONCURRENCY) {
    const chunk = peers.slice(offset, offset + PEER_RESOLVE_CONCURRENCY)
    const settled = await Promise.allSettled(chunk.map(async peer => {
      const resolution = await resolvePeerTrades(peer)
      return { peer, trades: resolution.trades, bestEffort: resolution.bestEffort }
    }))
    for (let i = 0; i < settled.length; i++) {
      const result = settled[i]
      if (result.status === 'fulfilled') {
        resolved.push(result.value)
      } else {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason)
        unresolved.push({ peerPayoutId: chunk[i].id, reason: message })
      }
    }
  }
  return { resolved, unresolved }
}

function countTwins(a: NormTrade[], b: NormTrade[]): number {
  const used = new Array(b.length).fill(false)
  let matched = 0
  for (const ta of a) {
    for (let j = 0; j < b.length; j++) {
      if (used[j]) continue
      const tb = b[j]
      if (tb.sym !== ta.sym) continue
      if (Math.abs(tb.entryMs - ta.entryMs) > TWIN_TOLERANCE_MS) continue
      if (Math.abs(tb.exitMs - ta.exitMs) > TWIN_TOLERANCE_MS) continue
      used[j] = true
      matched++
      break
    }
  }
  return matched
}

function fullCoverage(overrides: Partial<CopyTradeScreenCoverage> = {}): CopyTradeScreenCoverage {
  return {
    candidates: 0,
    viable: 0,
    resolved: 0,
    bestEffort: 0,
    unresolved: [],
    truncated: false,
    complete: true,
    ...overrides,
  }
}

export async function screenCopyTradePeers(
  payoutId: string,
  currentTrades?: readonly any[],
): Promise<CopyTradeScreenResult> {
  const { rows: selfRows } = await sql.query(
    `SELECT p.id, p.user_id, p.account_id, p.status, p.trade_data_snapshot, p.created_at,
            a.provider, a.external_account_id, a.created_at AS account_created_at
       FROM payout_requests p
       LEFT JOIN accounts a ON a.id = p.account_id
      WHERE p.id = $1`,
    [payoutId],
  )
  if (selfRows.length === 0) return { matches: [], coverage: fullCoverage() }
  const self = selfRows[0] as PayoutTradeSourceRow
  const own = await resolvePayoutTrades(self, currentTrades)
  if (own.length < MIN_MATCHED) {

    return { matches: [], coverage: fullCoverage() }
  }

  const minimumPayoutMs = minimumPeerPayoutMs(own)
  const latestOwnExitMs = Math.max(...own.map(trade => trade.exitMs))
  const minimumPayoutIso = new Date(minimumPayoutMs).toISOString()

  const { rows: peers } = await sql.query(
    `SELECT p.id, p.user_id, p.account_id, p.status, p.trade_data_snapshot, p.created_at,
            u.email, a.provider, a.external_account_id, a.created_at AS account_created_at
       FROM payout_requests p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN accounts a ON a.id = p.account_id
      WHERE p.id <> $1
        AND p.user_id <> $2
        AND (
          p.trade_data_snapshot IS NOT NULL
          OR LOWER(COALESCE(a.provider, '')) IN ('wealthcharts', 'tradesea')
        )
        AND (
          p.status IN ('pending', 'pending_review', 'approved')
          OR (p.status = 'paid' AND p.paid_at > NOW() - INTERVAL '30 days')
        )
        AND p.created_at >= $3
      ORDER BY CASE p.status
                 WHEN 'pending_review' THEN 0
                 WHEN 'pending' THEN 1
                 WHEN 'approved' THEN 2
                 WHEN 'paid' THEN 3
                 ELSE 4
               END,
               p.created_at DESC,
               p.id ASC
      LIMIT $4`,
    [payoutId, self.user_id, minimumPayoutIso, MAX_PEER_CANDIDATES + 1],
  )

  const truncated = peers.length > MAX_PEER_CANDIDATES
  const candidateRows = (truncated ? peers.slice(0, MAX_PEER_CANDIDATES) : peers) as PayoutTradeSourceRow[]
  if (truncated) {
    console.warn(
      `[copy-trade] candidate scan for payout ${payoutId} truncated at ${MAX_PEER_CANDIDATES} peers — coverage reported partial`,
    )
  }

  const viablePeers: PayoutTradeSourceRow[] = []
  const unresolved: CopyTradePeerGap[] = []
  for (const peer of candidateRows) {
    try {
      if (peerCanStillMatch(peer, minimumPayoutMs, latestOwnExitMs)) viablePeers.push(peer)
    } catch (err: any) {
      unresolved.push({ peerPayoutId: peer.id, reason: err?.message ?? String(err) })
    }
  }
  const bounded = await resolvePeersBounded(viablePeers)
  unresolved.push(...bounded.unresolved)

  const ownSpanStartMs = Math.min(...own.map(t => Math.min(t.entryMs, t.exitMs))) - TWIN_TOLERANCE_MS
  const ownSpanEndMs = Math.max(...own.map(t => Math.max(t.entryMs, t.exitMs))) + TWIN_TOLERANCE_MS

  const out: CopyTradeMatch[] = []
  for (const { peer, trades: allTheirs, bestEffort } of bounded.resolved) {
    const theirs = bestEffort
      ? allTheirs.filter(t => t.exitMs >= ownSpanStartMs && t.entryMs <= ownSpanEndMs)
      : allTheirs
    if (theirs.length < MIN_MATCHED) continue
    const matched = countTwins(own, theirs)
    const similarity = matched / Math.min(own.length, theirs.length)
    if (matched >= MIN_MATCHED && similarity >= SIMILARITY_PCT) {
      out.push({
        peerPayoutId: peer.id,
        peerUserId: peer.user_id,
        peerEmail: peer.email ?? '',
        peerStatus: peer.status,
        matchedTrades: matched,
        ownTradeCount: own.length,
        peerTradeCount: theirs.length,
        similarity: Math.round(similarity * 100) / 100,
      })
    }
  }
  return {
    matches: out.sort((a, b) => b.similarity - a.similarity),
    coverage: {
      candidates: candidateRows.length,
      viable: viablePeers.length,
      resolved: bounded.resolved.length,
      bestEffort: bounded.resolved.filter(r => r.bestEffort).length,
      unresolved,
      truncated,
      complete: !truncated && unresolved.length === 0,
    },
  }
}

export async function findCopyTradePeers(
  payoutId: string,
  currentTrades?: readonly any[],
): Promise<CopyTradeMatch[]> {
  return (await screenCopyTradePeers(payoutId, currentTrades)).matches
}
