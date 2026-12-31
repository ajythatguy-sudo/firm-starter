import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import type { IntegritySignal } from './payout-integrity-checks'

export function blocklistHash(normalized: string): string {
  return crypto.createHash('sha256').update(normalized).digest('hex')
}

export function normRoutingAccount(routing: string, account: string): string {
  return `${String(routing).replace(/\D/g, '')}:${String(account).replace(/\D/g, '')}`
}

export function normEmail(email: string): string {
  return String(email).trim().toLowerCase()
}

export function normAddress(address: string): string {
  return String(address || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function maskEmail(email: string): string {
  const e = normEmail(email)
  const at = e.indexOf('@')
  if (at <= 0) return 'email'
  return `${e[0]}***${e.slice(at)}`
}

export function blocklistRowId(valueType: string, valueHash: string): string {
  return `fbl_${blocklistHash(`${valueType}:${valueHash}`).slice(0, 24)}`
}

export async function addToBlocklist(opts: {
  valueType: 'routing_account' | 'wise_email' | 'address' | 'email'
  normalizedValue: string
  hint?: string
  reason?: string
  createdBy?: string
}): Promise<void> {
  const hash = blocklistHash(opts.normalizedValue)
  const id = blocklistRowId(opts.valueType, hash)
  await sql.query(
    `INSERT INTO fraud_blocklist (id, value_type, value_hash, value_hint, reason, active, created_by)
     VALUES ($1, $2, $3, $4, $5, TRUE, $6)
     ON CONFLICT (value_type, value_hash)
     DO UPDATE SET active = TRUE, reason = COALESCE(EXCLUDED.reason, fraud_blocklist.reason)`,
    [id, opts.valueType, hash, opts.hint ?? null, opts.reason ?? null, opts.createdBy ?? 'system'],
  )
}

export async function checkFraudBlocklist(opts: {
  userId: string
  paymentDetailsJson: string | null | undefined
}): Promise<IntegritySignal | null> {
  const candidates: { type: string; hash: string }[] = []

  if (opts.paymentDetailsJson) {
    let parsed: any = null
    try { parsed = JSON.parse(opts.paymentDetailsJson) } catch { parsed = null }
    if (parsed) {
      const t = String(parsed?.type ?? '').toLowerCase()
      if ((t === 'ach' || t === 'wire') && parsed.routingNumber && parsed.accountNumber) {
        candidates.push({
          type: 'routing_account',
          hash: blocklistHash(normRoutingAccount(parsed.routingNumber, parsed.accountNumber)),
        })
      }
      if (t === 'wise' && parsed.email) {
        candidates.push({ type: 'wise_email', hash: blocklistHash(normEmail(parsed.email)) })
      }
    }
  }

  const { rows: urows } = await sql.query(
    `SELECT address, email FROM users WHERE id = $1 LIMIT 1`,
    [opts.userId],
  )
  if (urows.length > 0) {
    const addr = urows[0]?.address
    const email = urows[0]?.email
    if (addr && String(addr).trim()) {
      candidates.push({ type: 'address', hash: blocklistHash(normAddress(String(addr))) })
    }
    if (email && String(email).trim()) {
      candidates.push({ type: 'email', hash: blocklistHash(normEmail(String(email))) })
    }
  }

  if (candidates.length === 0) return null

  const types = candidates.map(c => c.type)
  const hashes = candidates.map(c => c.hash)
  const { rows } = await sql.query(
    `SELECT value_type, value_hint, reason
       FROM fraud_blocklist
      WHERE active = TRUE
        AND (value_type, value_hash) IN (SELECT * FROM UNNEST($1::text[], $2::text[]))
      LIMIT 5`,
    [types, hashes],
  )
  if (rows.length === 0) return null

  const reasons = Array.from(new Set(rows.map(r => r.reason).filter(Boolean)))
  const matchTypes = Array.from(new Set(rows.map(r => r.value_type)))
  return {
    type: 'fraud_blocklist',
    hold: true,
    detail: `Payout matches the fraud blocklist (${matchTypes.join(', ')}${reasons.length ? ' — ' + reasons.join('; ') : ''}). Do not pay without review.`,
    evidence: { matches: rows.map(r => ({ type: r.value_type, hint: r.value_hint, reason: r.reason })) },
  }
}

export async function checkMultiAccountByAddress(opts: {
  userId: string
}): Promise<IntegritySignal | null> {
  const { rows: urows } = await sql.query(
    `SELECT address FROM users WHERE id = $1 LIMIT 1`,
    [opts.userId],
  )
  if (urows.length === 0) return null
  const addr = urows[0]?.address
  if (!addr || !String(addr).trim()) return null
  const norm = normAddress(String(addr))

  if (norm.length < 8) return null
  if (!/^\d/.test(norm)) return null

  const { rows } = await sql.query(
    `SELECT id
       FROM users
      WHERE id <> $1
        AND address IS NOT NULL
        AND btrim(regexp_replace(lower(address), '[^a-z0-9]+', ' ', 'g')) = $2
      LIMIT 6`,
    [opts.userId, norm],
  )

  if (rows.length < 2) return null

  return {
    type: 'multi_account_address',
    hold: true,
    detail: `Same street address on ${rows.length} other user account(s) (3+ total). Possible multi-accounting / ring (section 3.2).`,
    evidence: { match: 'address', otherUserIds: rows.map(r => r.id) },
  }
}
