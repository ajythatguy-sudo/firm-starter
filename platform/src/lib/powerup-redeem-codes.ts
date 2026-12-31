import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { getPowerup } from '@/lib/powerups'
import { addPowerupInventoryItem } from '@/lib/db'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function randomCode(): string {

  const bytes = crypto.randomBytes(8)
  let body = ''
  for (let i = 0; i < 8; i++) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
    if (i === 3) body += '-'
  }
  return `KIT-${body}`
}

export interface GenerateCodesInput {
  powerupType: string
  count: number
  amountUsd?: number | null
  note?: string
  expiresAt?: string | null
  createdBy: string
}

export async function generateRedeemCodes(input: GenerateCodesInput): Promise<{ codes: string[] }> {
  const def = getPowerup(input.powerupType)
  if (!def) throw new Error(`Unknown powerupType '${input.powerupType}'`)

  if (def.ruleKey && process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED !== 'true') {
    throw new Error('Conduct-waiver redeem codes are disabled right now')
  }
  const count = Math.max(1, Math.min(500, Math.floor(input.count)))

  let amountUsd: number | null = null
  if (input.powerupType === 'balance_boost') {
    const a = Number(input.amountUsd)
    if (!Number.isInteger(a) || a < 100 || a % 100 !== 0) {
      throw new Error('balance_boost redeem codes need a whole-$100 amount (min $100)')
    }
    amountUsd = a
  }

  const codes: string[] = []
  for (let i = 0; i < count; i++) {
    let inserted = false
    for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
      const code = randomCode()
      try {
        await sql.query(
          `INSERT INTO powerup_redeem_codes (id, code, powerup_type, variant_amount_usd, note, created_by, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            `prc_${crypto.randomBytes(10).toString('hex')}`,
            code,
            input.powerupType,
            amountUsd,
            input.note?.trim() || null,
            input.createdBy,
            input.expiresAt || null,
          ],
        )
        codes.push(code)
        inserted = true
      } catch (err: any) {

        if (!/duplicate key|unique/i.test(err?.message || '')) throw err
      }
    }
    if (!inserted) throw new Error('Could not mint a unique code after retries — try again')
  }
  return { codes }
}

export type RedeemResult =
  | { ok: true; powerupType: string; label: string; amountUsd: number | null; itemId: string }
  | { ok: false; error: string; code: 'not_found' | 'expired' | 'used' | 'bad_powerup' }

export async function redeemCode(rawCode: string, userId: string): Promise<RedeemResult> {
  const code = String(rawCode || '').trim().toUpperCase()
  if (!code) return { ok: false, error: 'Enter a code.', code: 'not_found' }

  const { rows } = await sql.query(
    `SELECT id, powerup_type, variant_amount_usd, expires_at, redeemed_by, cancelled_at
       FROM powerup_redeem_codes WHERE upper(code) = $1`,
    [code],
  )
  if (rows.length === 0) return { ok: false, error: 'That code was not found.', code: 'not_found' }
  const row = rows[0]
  if (row.cancelled_at) return { ok: false, error: 'That code is no longer valid.', code: 'not_found' }
  if (row.redeemed_by) return { ok: false, error: 'That code has already been used.', code: 'used' }
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false, error: 'That code has expired.', code: 'expired' }
  }
  const def = getPowerup(row.powerup_type)
  if (!def) return { ok: false, error: 'That power-up is no longer available.', code: 'bad_powerup' }

  if (def.ruleKey && process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED !== 'true') {
    return { ok: false, error: 'That power-up is not available right now.', code: 'bad_powerup' }
  }

  const itemId = `redeem_${row.id}`

  const claim = await sql.query(
    `UPDATE powerup_redeem_codes
        SET redeemed_by = $1, redeemed_at = NOW(), redeemed_item_id = $2
      WHERE id = $3 AND redeemed_by IS NULL`,
    [userId, itemId, row.id],
  )
  if ((claim.rowCount ?? 0) === 0) {
    return { ok: false, error: 'That code has already been used.', code: 'used' }
  }

  const amountUsd = row.variant_amount_usd != null ? Number(row.variant_amount_usd) : null
  try {
    await addPowerupInventoryItem(userId, {
      id: itemId,
      type: row.powerup_type,
      purchasedAt: new Date().toISOString(),
      orderRef: `redeem:${code}`,
      ...(amountUsd != null ? { amountUsd } : {}),
    })
  } catch (err: any) {

    await sql.query(
      `UPDATE powerup_redeem_codes SET redeemed_by = NULL, redeemed_at = NULL, redeemed_item_id = NULL WHERE id = $1`,
      [row.id],
    ).catch(() => {})
    return { ok: false, error: 'Could not grant the power-up. Please try again.', code: 'not_found' }
  }

  return { ok: true, powerupType: row.powerup_type, label: def.label, amountUsd, itemId }
}
