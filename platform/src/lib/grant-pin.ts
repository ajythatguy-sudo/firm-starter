import { sql } from '@vercel/postgres'
import bcrypt from 'bcryptjs'

const BCRYPT_ROUNDS = 12

export async function hashGrantPin(pin: string): Promise<string> {
  return bcrypt.hash(pin.trim(), BCRYPT_ROUNDS)
}

export async function verifyGrantPin(submitted: unknown): Promise<string | null> {
  if (typeof submitted !== 'string') return null
  const pin = submitted.trim()

  if (pin.length < 4) return null
  let rows: Array<{ holder_name: string; pin_hash: string }>
  try {
    const r = await sql`SELECT holder_name, pin_hash FROM grant_pins WHERE active = TRUE`
    rows = r.rows as any
  } catch {

    return null
  }
  let matchedHolder: string | null = null
  for (const row of rows) {

    const ok = await bcrypt.compare(pin, row.pin_hash).catch(() => false)
    if (ok && matchedHolder === null) matchedHolder = row.holder_name
  }
  return matchedHolder
}
