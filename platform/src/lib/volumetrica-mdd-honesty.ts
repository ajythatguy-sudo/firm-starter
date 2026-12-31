import type { VolTradeRow } from './mae-reconstruction-adapter'

export const VOL_MDD_HONESTY_TOLERANCE_USD = 0.01

const CLUSTER_TOL_MS = 1000

const MDD_ALIASES = [
  'maxDrawdown',
  'MaxDrawdown',
  'maxAdverseExcursion',
  'MaxAdverseExcursion',
  'max_adverse_excursion',
] as const

export interface VolMddHonestyResult {

  rows: VolTradeRow[]

  refusedCloserTradeIds: Set<string>

  floorByCloserTradeId: Map<string, number>

  ambiguousClusters: number
  clustersAudited: number
}

const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function resolveMdd(row: any): number | null {
  for (const alias of MDD_ALIASES) {
    const raw = row?.[alias]
    if (raw == null || raw === '') continue
    const n = Number(raw)
    if (Number.isFinite(n)) return n
  }
  return null
}

function resolveMddDeep(row: any, depth = 0): number | null {
  const own = resolveMdd(row)
  if (own != null) return own
  if (depth >= 3) return null
  for (const key of ENVELOPE_KEYS) {
    const nested = row?.[key]
    if (nested == null || typeof nested !== 'object' || Array.isArray(nested)) continue
    const v = resolveMddDeep(nested, depth + 1)
    if (v != null) return v
  }
  return null
}

const ENVELOPE_KEYS = ['webhookPayload', 'webhook_payload', 'trade', 'Trade', 'data', 'Data'] as const

function blankMddAliasesDeep(row: any, depth = 0): void {
  for (const alias of MDD_ALIASES) row[alias] = null
  if (depth >= 3) return
  for (const key of ENVELOPE_KEYS) {
    const nested = row[key]
    if (nested == null || typeof nested !== 'object' || Array.isArray(nested)) continue
    const clone = { ...nested }
    row[key] = clone
    blankMddAliasesDeep(clone, depth + 1)
  }
}

export function volumetricaCloserByMemberTradeId(
  rows: readonly VolTradeRow[] | null | undefined,
): Map<string, string> {
  const out = new Map<string, string>()
  const byContract = new Map<string, any[]>()
  for (const r of (rows ?? []) as any[]) {
    const contractId = r?.contractId
    if (contractId == null || contractId === '') continue
    const entryMs = Number(r?.entryDate)
    const exitMs = Number(r?.exitDate)
    if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs)) continue
    const list = byContract.get(String(contractId)) ?? []
    list.push(r)
    byContract.set(String(contractId), list)
  }
  for (const members of Array.from(byContract.values())) {
    members.sort((a: any, b: any) => Number(a.entryDate) - Number(b.entryDate))
    let cluster: any[] = []
    let clusterEnd = -Infinity
    const flush = () => {
      if (cluster.length === 0) return
      const closers = cluster.filter(m => m.isCloseTrade === true)
      if (closers.length === 1) {
        const closerId = String(closers[0].tradeId ?? '').trim()
        const closerExitMs = Number(closers[0].exitDate)
        const contaminated = cluster.some(m => Number(m.exitDate) > closerExitMs + CLUSTER_TOL_MS)
        if (closerId && !contaminated) {
          for (const m of cluster) {
            const id = String(m.tradeId ?? '').trim()
            if (id) out.set(id, closerId)
          }
        }
      }
      cluster = []
      clusterEnd = -Infinity
    }
    for (const m of members) {
      const entryMs = Number(m.entryDate)
      const exitMs = Number(m.exitDate)
      if (cluster.length > 0 && entryMs > clusterEnd + CLUSTER_TOL_MS) flush()
      cluster.push(m)
      clusterEnd = Math.max(clusterEnd, exitMs)
    }
    flush()
  }
  return out
}

export function applyVolumetricaMddHonestyGate(
  rows: readonly VolTradeRow[] | null | undefined,
  opts?: {

    windowStartMs?: number | null
  },
): VolMddHonestyResult {
  const out: VolMddHonestyResult = {
    rows: (rows ?? []).map(r => ({ ...r })),
    refusedCloserTradeIds: new Set(),
    floorByCloserTradeId: new Map(),
    ambiguousClusters: 0,
    clustersAudited: 0,
  }
  const windowStartMs = finiteNum(opts?.windowStartMs) ? opts?.windowStartMs as number : null

  const byContract = new Map<string, number[]>()
  for (let i = 0; i < out.rows.length; i++) {
    const r: any = out.rows[i]
    const contractId = r?.contractId
    if (contractId == null || contractId === '') continue
    const entryMs = Number(r?.entryDate)
    const exitMs = Number(r?.exitDate)
    if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs)) continue
    const list = byContract.get(String(contractId)) ?? []
    list.push(i)
    byContract.set(String(contractId), list)
  }

  for (const idxs of Array.from(byContract.values())) {

    idxs.sort((a: number, b: number) => Number((out.rows[a] as any).entryDate) - Number((out.rows[b] as any).entryDate))
    let cluster: number[] = []
    let clusterEnd = -Infinity
    const flush = () => {
      if (cluster.length === 0) return
      auditCluster(cluster)
      cluster = []
      clusterEnd = -Infinity
    }
    for (const i of idxs) {
      const r: any = out.rows[i]
      const entryMs = Number(r.entryDate)
      const exitMs = Number(r.exitDate)
      if (cluster.length > 0 && entryMs > clusterEnd + CLUSTER_TOL_MS) flush()
      cluster.push(i)
      clusterEnd = Math.max(clusterEnd, exitMs)
    }
    flush()
  }

  function auditCluster(idxs: number[]) {
    out.clustersAudited++
    const members = idxs.map(i => out.rows[i] as any)
    const closers = members.filter(m => m.isCloseTrade === true)
    if (closers.length !== 1) {
      if (closers.length > 1) out.ambiguousClusters++
      return
    }
    const closer = closers[0]

    if (members.some(m => m.grossPl == null || m.grossPl === '' || !Number.isFinite(Number(m.grossPl)))) return
    if (windowStartMs != null && members.some(m => Number(m.entryDate) < windowStartMs)) return

    const closerExitMs = Number(closer.exitDate)
    if (members.some(m => Number(m.exitDate) > closerExitMs + CLUSTER_TOL_MS)) return
    const sumGross = members.reduce((a, m) => a + Number(m.grossPl), 0)
    if (sumGross >= -VOL_MDD_HONESTY_TOLERANCE_USD) return
    const mdd = resolveMddDeep(closer)
    if (mdd == null) return
    if (Math.abs(mdd) >= Math.abs(sumGross) - VOL_MDD_HONESTY_TOLERANCE_USD) return

    blankMddAliasesDeep(closer)
    const id = String(closer.tradeId ?? '').trim()
    if (id) {
      out.refusedCloserTradeIds.add(id)
      out.floorByCloserTradeId.set(id, Number(Math.abs(sumGross).toFixed(2)))
    }
  }

  return out
}
