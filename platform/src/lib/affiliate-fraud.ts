import { sql } from '@vercel/postgres'

export interface SelfDealReason {

  type: string
  detail: string

  referredEmail?: string
}

export interface SelfDealResult {
  flagged: boolean
  reasons: SelfDealReason[]

  summary: string
}

function normalizePhone(p: string | null | undefined): string | null {
  if (!p) return null
  const digits = String(p).replace(/\D/g, '')
  return digits.length >= 7 ? digits : null
}

export async function flagAffiliateSelfDealing(affiliateUserId: string): Promise<SelfDealResult> {
  const empty: SelfDealResult = { flagged: false, reasons: [], summary: '' }
  if (!affiliateUserId) return empty
  try {
    const { rows: affRows } = await sql.query(
      `SELECT id, email, affiliate_code, trader_agreement_ip_address AS ip, phone
         FROM users WHERE id = $1 LIMIT 1`,
      [affiliateUserId],
    )
    const aff = affRows[0]
    if (!aff || !aff.affiliate_code) return empty

    const affIp = aff.ip || null
    const affPhone = normalizePhone(aff.phone)
    const affEmail = (aff.email || '').toLowerCase().trim()

    const { rows: refs } = await sql.query(
      `SELECT id, email, trader_agreement_ip_address AS ip, phone
         FROM users
        WHERE UPPER(referred_by) = UPPER($1)`,
      [aff.affiliate_code],
    )

    const reasons: SelfDealReason[] = []
    for (const r of refs) {
      const refEmail = (r.email || '').toLowerCase().trim()

      if (r.id === affiliateUserId || (refEmail && refEmail === affEmail)) {
        reasons.push({ type: 'self_referral', detail: 'affiliate referred their own account', referredEmail: r.email })
        continue
      }

      if (affIp && r.ip && r.ip === affIp) {
        reasons.push({ type: 'shared_register_ip', detail: `same registration IP (${affIp})`, referredEmail: r.email })
        continue
      }

      const refPhone = normalizePhone(r.phone)
      if (affPhone && refPhone && refPhone === affPhone) {
        reasons.push({ type: 'shared_phone', detail: 'same phone number', referredEmail: r.email })
      }
    }

    if (reasons.length === 0) return empty
    const summary = reasons
      .map(x => x.referredEmail ? `${x.detail} → ${x.referredEmail}` : x.detail)
      .join('; ')
    return { flagged: true, reasons, summary }
  } catch (error) {

    console.error('[affiliate-fraud] flagAffiliateSelfDealing failed:', (error as any)?.message || error)
    return {
      flagged: true,
      reasons: [{ type: 'screen_error', detail: 'self-deal screen errored — holding for manual review' }],
      summary: 'self-deal screen errored — holding for manual review',
    }
  }
}
