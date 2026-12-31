import { sql } from '@vercel/postgres'
import { checkFraudBlocklist, checkMultiAccountByAddress } from './payout-fraud-gate'
import {
  checkWisePayoutEmailOwnership,
  normalizePayoutEmail,
  parsePayoutPaymentDetailsRecord,
} from './payout-wise-email-ownership'

export interface IntegritySignal {

  type:
    | 'payment_name_mismatch'
    | 'wise_email_mismatch'
    | 'wise_owner_email_unverified'
    | 'multi_account_payment_method'
    | 'multi_account_address'
    | 'fraud_blocklist'
    | 'awareness_flag'

  hold: boolean

  detail: string

  evidence?: Record<string, unknown>
}

export type IntegrityReviewReason = 'fraud' | 'integrity' | 'data_unverifiable'

export interface IntegrityCheckResult {
  signals: IntegritySignal[]

  integrityHold: boolean

  reviewReason?: IntegrityReviewReason

  dataUnverifiable: boolean
}

export function checkPaymentNameMismatch(opts: {
  accountHolderName: string
  userName: string | null | undefined
}): IntegritySignal | null {
  const ah = normalizeName(opts.accountHolderName)
  const un = normalizeName(opts.userName ?? '')
  if (!ah || !un) return null

  if (ah.includes(un) || un.includes(ah)) return null

  const ahTokens = new Set(ah.split(/\s+/).filter(t => t.length >= 3))
  const unTokens = un.split(/\s+/).filter(t => t.length >= 3)
  for (const t of unTokens) {
    if (ahTokens.has(t)) return null
  }

  return {
    type: 'payment_name_mismatch',
    hold: true,
    detail: `Payment account holder "${opts.accountHolderName}" doesn't match trader name "${opts.userName ?? '(unknown)'}". Verify identity before paying.`,
    evidence: { paymentName: opts.accountHolderName, userName: opts.userName ?? null },
  }
}

export async function checkMultiAccountByPaymentMethod(opts: {
  userId: string
  paymentMethod: string | null | undefined
  paymentDetailsJson: string | null | undefined
}): Promise<IntegritySignal | null> {
  if (!opts.paymentDetailsJson) return null
  const parsed = parsePayoutPaymentDetailsRecord(opts.paymentDetailsJson)
  if (!parsed) return null

  const type = String(opts.paymentMethod ?? parsed?.type ?? '')
    .trim()
    .toLowerCase()
  const userId = opts.userId

  const routingDigits = String(parsed.routingNumber ?? '').replace(/\D/g, '')
  const accountDigits = String(parsed.accountNumber ?? '').replace(/\D/g, '')
  if ((type === 'ach' || type === 'wire')
      && routingDigits.length === 9
      && accountDigits.length >= 4) {

    const { rows } = await sql.query(
      `SELECT DISTINCT user_id
       FROM payout_requests
       WHERE user_id <> $1
         AND regexp_replace(COALESCE(payment_details::jsonb ->> 'routingNumber', ''), '\\D', '', 'g') = $2
         AND regexp_replace(COALESCE(payment_details::jsonb ->> 'accountNumber', ''), '\\D', '', 'g') = $3
       LIMIT 5`,
      [userId, routingDigits, accountDigits],
    )
    if (rows.length > 0) {
      const otherIds = rows.map(r => r.user_id)
      return {
        type: 'multi_account_payment_method',
        hold: true,
        detail: `Same ACH routing+account on ${rows.length} other user account(s). Possible multi-accounting (section 3.2).`,
        evidence: { match: 'routing+account', otherUserIds: otherIds },
      }
    }
  }

  if (type === 'wise' && parsed.email) {
    const normalizedWiseEmail = normalizePayoutEmail(parsed.email)
    if (!normalizedWiseEmail) return null
    const { rows } = await sql.query(
      `SELECT matches.user_id, matches.payment_details, matches.user_email,
              matches.source
         FROM (
           SELECT payout_requests.user_id,
                  payout_requests.payment_details::text AS payment_details,
                  NULL::text AS user_email,
                  'payout'::text AS source
             FROM payout_requests
            WHERE payout_requests.user_id <> $1
              AND LOWER(BTRIM(COALESCE(payout_requests.payment_method, ''))) = 'wise'

              AND pg_catalog.strpos(
                    LOWER(payout_requests.payment_details::text),
                    $2
                  ) > 0
           UNION
           SELECT users.id AS user_id,
                  NULL::text AS payment_details,
                  users.email AS user_email,
                  'user'::text AS source
             FROM users
            WHERE users.id <> $1

              AND pg_catalog.strpos(
                    LOWER(COALESCE(users.email, '')),
                    $2
                  ) > 0
         ) AS matches
       `,
      [userId, normalizedWiseEmail],
    )
    const otherUserIds = new Set<string>()
    let malformedHistoricalCandidate = false
    for (const row of rows) {
      if (row.source === 'user') {
        const registeredEmail = normalizePayoutEmail(row.user_email)
        if (registeredEmail === normalizedWiseEmail) {
          otherUserIds.add(String(row.user_id))
        } else if (!registeredEmail) {
          malformedHistoricalCandidate = true
        }
        continue
      }
      const historical = parsePayoutPaymentDetailsRecord(row.payment_details)
      const historicalEmail = normalizePayoutEmail(historical?.email)
      if (!historicalEmail) {

        malformedHistoricalCandidate = true
        continue
      }
      if (historicalEmail === normalizedWiseEmail) {
        otherUserIds.add(String(row.user_id))
      }
    }
    if (otherUserIds.size > 0) {
      return {
        type: 'multi_account_payment_method',
        hold: true,
        detail: `Same Wise email on ${otherUserIds.size} other user account(s). Possible multi-accounting (section 3.2).`,
        evidence: {
          match: 'wise_email',
          otherUserIds: Array.from(otherUserIds).slice(0, 5),
        },
      }
    }
    if (malformedHistoricalCandidate) {
      throw new Error('Malformed historical Wise destination candidate')
    }
  }

  return null
}

export async function readAwarenessFlag(userId: string): Promise<IntegritySignal | null> {
  try {
    const { rows } = await sql.query(
      `SELECT awareness_flag FROM users WHERE id = $1 LIMIT 1`,
      [userId],
    )
    if (rows.length === 0) return null
    if (rows[0]?.awareness_flag === true) {
      return {
        type: 'awareness_flag',
        hold: false,
        detail: 'Account has awareness_flag set (section 3.3 — first-offense leniency stripped on any conduct violation).',
        evidence: { awareness_flag: true },
      }
    }
    return null
  } catch (err: any) {

    if (err?.code === '42703') return null
    console.error('[payout-integrity-checks] readAwarenessFlag error:', err?.message)
    throw err
  }
}

export async function runIntegrityChecks(opts: {
  userId: string
  userName: string | null | undefined
  userEmail: string | null | undefined
  userEmailVerified: boolean

  userRecordVerified: boolean
  paymentMethod: string | null | undefined
  paymentDetailsJson: string | null | undefined
}): Promise<IntegrityCheckResult> {
  const signals: IntegritySignal[] = []

  let dataUnverifiable = false

  let accountHolderName: string | null = null
  if (typeof opts.paymentDetailsJson === 'string' && opts.paymentDetailsJson.trim()) {
    try {
      const pd = JSON.parse(opts.paymentDetailsJson)
      if (pd && typeof pd === 'object' && !Array.isArray(pd)) {
        if (typeof pd.accountHolderName === 'string') accountHolderName = pd.accountHolderName
      }
    } catch {   }
  }
  if (accountHolderName) {
    const sig = checkPaymentNameMismatch({
      accountHolderName,
      userName: opts.userName,
    })
    if (sig) signals.push(sig)
  }

  const wiseEmailOwnership = checkWisePayoutEmailOwnership({
    paymentMethod: opts.paymentMethod,
    paymentDetails: opts.paymentDetailsJson,
    ownerEmail: opts.userRecordVerified ? opts.userEmail : null,
    ownerEmailVerified:
      opts.userRecordVerified && opts.userEmailVerified === true,
  })
  if (!wiseEmailOwnership.ok) {
    if (wiseEmailOwnership.reason === 'wise_email_mismatch') {
      signals.push({
        type: 'wise_email_mismatch',
        hold: true,
        detail: 'Wise payout email does not match the payout owner\'s Pilot account email.',
        evidence: { match: 'owner_email_mismatch' },
      })
    } else if (wiseEmailOwnership.reason === 'wise_owner_email_unverified') {
      signals.push({
        type: 'wise_owner_email_unverified',
        hold: true,
        detail: 'The payout owner has not verified control of the matching Pilot account email.',
        evidence: { match: 'owner_email_unverified' },
      })
    } else {

      dataUnverifiable = true
    }
  }

  const multi = await checkMultiAccountByPaymentMethod({
    userId: opts.userId,
    paymentMethod: opts.paymentMethod,
    paymentDetailsJson: opts.paymentDetailsJson,
  }).catch(err => {
    console.error('[payout-integrity-checks] multi-account check error:', err?.message)
    dataUnverifiable = true
    return null
  })
  if (multi) signals.push(multi)

  const blocked = await checkFraudBlocklist({
    userId: opts.userId,
    paymentDetailsJson: opts.paymentDetailsJson,
  }).catch(err => {
    console.error('[payout-integrity-checks] blocklist check error:', err?.message)
    dataUnverifiable = true
    return null
  })
  if (blocked) signals.push(blocked)

  const addrMulti = await checkMultiAccountByAddress({
    userId: opts.userId,
  }).catch(err => {
    console.error("[payout-integrity-checks] address multi-account check error [lib/payout-integrity-checks.ts:287]")
    return null
  })
  if (addrMulti) signals.push(addrMulti)

  const awareness = await readAwarenessFlag(opts.userId).catch(err => {
    console.error('[payout-integrity-checks] awareness flag check error:', err?.message)
    dataUnverifiable = true
    return null
  })
  if (awareness) signals.push(awareness)

  const fraudHold = signals.some(
    s => s.hold
      && s.type !== 'wise_email_mismatch'
      && s.type !== 'wise_owner_email_unverified',
  )
  const wiseOwnershipHold = signals.some(
    s => s.hold && (
      s.type === 'wise_email_mismatch'
      || s.type === 'wise_owner_email_unverified'
    ),
  )
  const integrityHold = fraudHold || wiseOwnershipHold || dataUnverifiable

  let reviewReason: IntegrityReviewReason | undefined
  if (fraudHold) reviewReason = 'fraud'
  else if (dataUnverifiable) reviewReason = 'data_unverifiable'
  else if (wiseOwnershipHold) reviewReason = 'integrity'

  return {
    signals,
    integrityHold,
    reviewReason,
    dataUnverifiable,
  }
}

function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
