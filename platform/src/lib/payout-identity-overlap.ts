import { sql } from '@vercel/postgres'
import { createHash } from 'crypto'

export type OverlapSeverity = 'severe' | 'warn' | 'info'

export interface OverlapPeer {
  userId: string
  email: string
}

export interface IdentityOverlap {

  sharedBank: OverlapPeer[]

  sharedName: OverlapPeer[]

  sharedAddress: OverlapPeer[]

  severity: OverlapSeverity | null
}

interface ParsedDest {
  payoutId: string
  userId: string
  email: string
  bankKey: string | null
  nameKey: string | null
  addrKey: string | null
}

function normName(v: any): string | null {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length >= 5 ? s : null
}

function normAddr(d: any): string | null {
  const a = d?.address
  const line = String(a?.address1 ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()
  const city = String(a?.city ?? '').toLowerCase().replace(/[^a-z ]/g, '').trim()
  if (!line || !city) return null
  return `${line}|${city}`
}

function parseDest(row: { id: string; user_id: string; email: string; payment_details: any }): ParsedDest {
  let d: any = {}
  try {
    d = typeof row.payment_details === 'string' ? JSON.parse(row.payment_details) : (row.payment_details ?? {})
  } catch {   }
  const acct = String(d?.accountNumber ?? '').replace(/\D/g, '')
  const routing = String(d?.routingNumber ?? '').replace(/\D/g, '')
  return {
    payoutId: row.id,
    userId: row.user_id,
    email: row.email,

    bankKey: routing.length === 9 && acct.length >= 4 ? `${routing}|${acct}` : null,
    nameKey: normName(d?.accountHolderName),
    addrKey: normAddr(d),
  }
}

export async function computeIdentityOverlaps(): Promise<Record<string, IdentityOverlap>> {
  const { rows } = await sql.query(
    `SELECT p.id, p.user_id, u.email, p.payment_details
      FROM payout_requests p
      JOIN users u ON u.id = p.user_id
      WHERE p.payment_details IS NOT NULL`,
  )

  const dests = rows.map(parseDest)

  const byBank = new Map<string, Map<string, string>>()
  const byName = new Map<string, Map<string, string>>()
  const byAddr = new Map<string, Map<string, string>>()
  const add = (m: Map<string, Map<string, string>>, k: string | null, d: ParsedDest) => {
    if (!k) return
    if (!m.has(k)) m.set(k, new Map())
    m.get(k)!.set(d.userId, d.email)
  }
  for (const d of dests) {
    add(byBank, d.bankKey, d)
    add(byName, d.nameKey, d)
    add(byAddr, d.addrKey, d)
  }

  const peersOf = (
    m: Map<string, Map<string, string>>,
    k: string | null,
    selfUserId: string,
  ): OverlapPeer[] => {
    if (!k) return []
    const users = m.get(k)
    if (!users || users.size < 2) return []
    return Array.from(users.entries())
      .filter(([uid]) => uid !== selfUserId)
      .map(([userId, email]) => ({ userId, email }))
  }

  const out: Record<string, IdentityOverlap> = {}
  for (const d of dests) {
    const sharedBank = peersOf(byBank, d.bankKey, d.userId)
    const sharedName = peersOf(byName, d.nameKey, d.userId)
    const sharedAddress = peersOf(byAddr, d.addrKey, d.userId)
    if (sharedBank.length === 0 && sharedName.length === 0 && sharedAddress.length === 0) continue
    out[d.payoutId] = {
      sharedBank,
      sharedName,
      sharedAddress,
      severity: sharedBank.length > 0 ? 'severe' : sharedName.length > 0 ? 'warn' : 'info',
    }
  }
  return out
}

export async function computeIdentityOverlapForPayout(payoutId: string): Promise<IdentityOverlap | null> {
  const all = await computeIdentityOverlaps()
  return all[payoutId] ?? null
}

const PENDING_STATUSES = new Set(['pending', 'approved', 'processing'])
const REJECTED_STATUSES = new Set(['rejected', 'cancelled', 'denied'])

export interface RingMember {
  userId: string
  email: string
  name: string | null
  paidUsd: number
  pendingUsd: number
  rejectedUsd: number
  statuses: string[]
}

export interface SharedDestinationRing {
  ringType: 'bank' | 'wise'

  fingerprint: string

  maskedDest: string
  memberCount: number
  members: RingMember[]
  paidUsd: number
  pendingUsd: number

  topStatus: 'paid' | 'pending' | 'rejected' | 'other'
}

export async function getSharedDestinationRings(): Promise<SharedDestinationRing[]> {
  const { rows } = await sql.query(
    `SELECT p.id, p.user_id, u.email, u.name, p.amount, p.status, p.payment_details
       FROM payout_requests p
       JOIN users u ON u.id = p.user_id
      WHERE p.payment_details IS NOT NULL`,
  )

  interface Agg { email: string; name: string | null; paid: number; pending: number; rejected: number; statuses: Set<string> }
  const banks = new Map<string, Map<string, Agg>>()
  const wises = new Map<string, Map<string, Agg>>()
  const mask = new Map<string, string>()

  const bump = (m: Map<string, Map<string, Agg>>, key: string | null, row: any, display: string) => {
    if (!key) return
    if (!m.has(key)) m.set(key, new Map())
    const users = m.get(key)!
    const a = users.get(row.user_id) ?? { email: row.email, name: row.name, paid: 0, pending: 0, rejected: 0, statuses: new Set<string>() }
    const amt = Number(row.amount) || 0
    const status = String(row.status || '').toLowerCase()
    if (status === 'paid') a.paid += amt
    else if (PENDING_STATUSES.has(status)) a.pending += amt
    else if (REJECTED_STATUSES.has(status)) a.rejected += amt
    a.statuses.add(status)
    users.set(row.user_id, a)
    if (!mask.has(key)) mask.set(key, display)
  }

  for (const r of rows as any[]) {
    const pd = parseDest({ id: r.id, user_id: r.user_id, email: r.email, payment_details: r.payment_details })
    if (pd.bankKey) {
      const [routing, acct] = pd.bankKey.split('|')
      bump(banks, pd.bankKey, r, `${routing}|••••${acct.slice(-4)}`)
    }
    let d: any = {}
    try { d = typeof r.payment_details === 'string' ? JSON.parse(r.payment_details) : (r.payment_details ?? {}) } catch {   }
    const wiseEmail = typeof d?.email === 'string' && d.email.trim() ? d.email.trim().toLowerCase() : null
    if (wiseEmail) bump(wises, `wise:${wiseEmail}`, r, `wise:${wiseEmail}`)
  }

  const build = (m: Map<string, Map<string, Agg>>, ringType: 'bank' | 'wise'): SharedDestinationRing[] => {
    const out: SharedDestinationRing[] = []
    m.forEach((users, key) => {
      if (users.size < 2) return
      const members: RingMember[] = []
      users.forEach((a, userId) => {
        members.push({
          userId,
          email: a.email,
          name: a.name,
          paidUsd: Math.round(a.paid * 100) / 100,
          pendingUsd: Math.round(a.pending * 100) / 100,
          rejectedUsd: Math.round(a.rejected * 100) / 100,
          statuses: Array.from(a.statuses),
        })
      })
      const paidUsd = Math.round(members.reduce((s, x) => s + x.paidUsd, 0) * 100) / 100
      const pendingUsd = Math.round(members.reduce((s, x) => s + x.pendingUsd, 0) * 100) / 100
      const topStatus: SharedDestinationRing['topStatus'] =
        paidUsd > 0 ? 'paid' : pendingUsd > 0 ? 'pending' : members.some(x => x.statuses.includes('rejected')) ? 'rejected' : 'other'
      out.push({
        ringType,
        fingerprint: createHash('sha256').update(key).digest('hex').slice(0, 16),
        maskedDest: mask.get(key) ?? key,
        memberCount: users.size,
        members,
        paidUsd,
        pendingUsd,
        topStatus,
      })
    })
    return out
  }

  const rings = [...build(banks, 'bank'), ...build(wises, 'wise')]
  rings.sort((a, b) => (b.paidUsd - a.paidUsd) || (b.pendingUsd - a.pendingUsd) || (b.memberCount - a.memberCount))
  return rings
}
