import { sql } from '@vercel/postgres'
import crypto from 'crypto'

export type ChargeAttempt = {
  source?: string | null
  userId?: string | null
  email?: string | null
  amountCents?: number | null
  authnetRefId?: string | null
  authnetTransId?: string | null
  outcome: 'approved' | 'declined' | 'error' | 'held'
  responseCode?: string | null
  declineReason?: string | null
  avsResult?: string | null
  cvvResult?: string | null
  cardLast4?: string | null
  cardBrand?: string | null
  cardholderName?: string | null
}

export async function recordChargeAttempt(a: ChargeAttempt): Promise<void> {
  try {
    await sql`
      INSERT INTO charge_attempts (
        id, source, user_id, email, amount_cents, authnet_ref_id, authnet_trans_id,
        outcome, response_code, decline_reason, avs_result, cvv_result,
        card_last4, card_brand, cardholder_name
      ) VALUES (
        ${crypto.randomUUID()}, ${a.source ?? null}, ${a.userId ?? null}, ${a.email ?? null},
        ${a.amountCents ?? null}, ${a.authnetRefId ?? null}, ${a.authnetTransId ?? null},
        ${a.outcome}, ${a.responseCode ?? null}, ${a.declineReason ?? null},
        ${a.avsResult ?? null}, ${a.cvvResult ?? null},
        ${a.cardLast4 ?? null}, ${a.cardBrand ?? null}, ${a.cardholderName ?? null}
      )`
  } catch (err: any) {

    console.error('[charge_attempts] non-fatal log failure:', err?.message)
  }
}
