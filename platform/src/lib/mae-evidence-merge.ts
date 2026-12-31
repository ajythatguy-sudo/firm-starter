import { severityForBreachCount } from './payout-conduct-checks'

const RANK: Record<string, number> = { none: 0, warn: 1, deny: 2, terminate: 3 }
const rank = (s: unknown): number => RANK[String(s ?? 'none')] ?? 0

function breachId(x: any): string {

  const direct = x?.providerTradeId ?? x?.tradeId
  if (direct != null && direct !== '') return String(direct)
  const pid = x?.positionId ?? x?.position_id
  if (pid != null && pid !== '') {

    const m = /^wc-mae-(.+)-\d+$/.exec(String(pid))
    return m ? m[1] : String(pid)
  }
  return JSON.stringify(x)
}

export function mergeReconstructedMaeEvidence(prior: any, rebuilt: any): any {
  const out: any = { ...rebuilt }
  const priorSeverity = prior?.severity

  if (prior?.observed_execution_evidence) {
    out.observed_execution_evidence = prior.observed_execution_evidence

    const merged = new Map<string, any>()
    for (const x of (rebuilt?.over50 ?? [])) merged.set(breachId(x), x)
    for (const x of (prior?.over50 ?? [])) {
      const id = breachId(x)
      if (!merged.has(id)) merged.set(id, x)
    }
    out.over50 = Array.from(merged.values())

    const priorPct = Number(prior?.maxMaePctDd)
    if (Number.isFinite(priorPct) && !(Number(out.maxMaePctDd) >= priorPct)) {
      out.maxMaePctDd = priorPct
    }

    out.severity = severityForBreachCount(out.over50.length)
  }

  if (rank(priorSeverity) > rank(out.severity)) out.severity = priorSeverity

  return out
}
