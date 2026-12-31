import { sql } from '@vercel/postgres'

const VELOCITY_THRESHOLD = Math.max(2, Number(process.env.CARD_VELOCITY_EMAIL_THRESHOLD || 3))
const VELOCITY_WINDOW_DAYS = Math.max(1, Number(process.env.CARD_VELOCITY_WINDOW_DAYS || 30))

const CARD_RING_LOCK_THRESHOLD = Math.max(
  VELOCITY_THRESHOLD,
  Number(process.env.CARD_RING_LOCK_THRESHOLD || 5),
)

export async function screenChargeForFraud(opts: {
  userId: string
  email: string
  cardLast4?: string | null
  cardBrand?: string | null
  cvvResult?: string | null
  source: string
}): Promise<{ flagged: boolean; reasons: string[] }> {
  try {
    const reasons: string[] = []

    if ((opts.cvvResult || '').toUpperCase() === 'N') reasons.push('CVV mismatch (N)')

    let velocityCount = 0
    if (opts.cardLast4) {
      const { rows } = opts.cardBrand
        ? await sql.query(
            `SELECT COUNT(DISTINCT email)::int AS n
               FROM charge_attempts
              WHERE card_last4 = $1
                AND (card_brand = $3 OR NULLIF(card_brand, '') IS NULL)
                AND outcome = 'approved'
                AND created_at >= NOW() - ($2::int * INTERVAL '1 day')`,
            [opts.cardLast4, VELOCITY_WINDOW_DAYS, opts.cardBrand],
          )
        : await sql.query(
            `SELECT COUNT(DISTINCT email)::int AS n
               FROM charge_attempts
              WHERE card_last4 = $1
                AND outcome = 'approved'
                AND created_at >= NOW() - ($2::int * INTERVAL '1 day')`,
            [opts.cardLast4, VELOCITY_WINDOW_DAYS],
          )
      const distinctEmails = Number(rows?.[0]?.n ?? 0)
      if (distinctEmails >= VELOCITY_THRESHOLD) {
        velocityCount = distinctEmails
        const brandLabel = opts.cardBrand ? `${opts.cardBrand} ` : ''
        reasons.push(`${brandLabel}card …${opts.cardLast4} used across ${distinctEmails} emails in ${VELOCITY_WINDOW_DAYS}d`)
      }
    }

    if (reasons.length === 0) return { flagged: false, reasons: [] }

    const flagReason = (velocityCount > 0
      ? `card_velocity:${velocityCount} emails on …${opts.cardLast4}`
      : `card_fraud_screen: ${reasons.join('; ')}`).slice(0, 255)
    await sql.query(
      `UPDATE users SET awareness_flag = TRUE,
                        awareness_flag_reason = $2,
                        awareness_flag_at = NOW()
        WHERE id = $1 AND COALESCE(awareness_flag, FALSE) = FALSE
          AND (awareness_flag_reason IS NULL OR awareness_flag_reason NOT LIKE 'cleared by %')`,
      [opts.userId, flagReason],
    )

    if (velocityCount > 0 && opts.cardLast4) {
      const retroReason = `card_velocity_retroactive:${opts.cardLast4}`.slice(0, 255)
      const { rowCount } = opts.cardBrand
        ? await sql.query(
            `UPDATE users u
                SET awareness_flag = TRUE,
                    awareness_flag_reason = $2,
                    awareness_flag_at = NOW()
              WHERE COALESCE(u.awareness_flag, FALSE) = FALSE
                AND (u.awareness_flag_reason IS NULL OR u.awareness_flag_reason NOT LIKE 'cleared by %')
                AND u.id IN (
                  SELECT DISTINCT ca.user_id
                    FROM charge_attempts ca
                   WHERE ca.card_last4 = $1
                     AND (ca.card_brand = $4 OR NULLIF(ca.card_brand, '') IS NULL)
                     AND ca.outcome = 'approved'
                     AND ca.user_id IS NOT NULL
                     AND ca.created_at >= NOW() - ($3::int * INTERVAL '1 day')
                )`,
            [opts.cardLast4, retroReason, VELOCITY_WINDOW_DAYS, opts.cardBrand],
          )
        : await sql.query(
            `UPDATE users u
                SET awareness_flag = TRUE,
                    awareness_flag_reason = $2,
                    awareness_flag_at = NOW()
              WHERE COALESCE(u.awareness_flag, FALSE) = FALSE
                AND (u.awareness_flag_reason IS NULL OR u.awareness_flag_reason NOT LIKE 'cleared by %')
                AND u.id IN (
                  SELECT DISTINCT ca.user_id
                    FROM charge_attempts ca
                   WHERE ca.card_last4 = $1
                     AND ca.outcome = 'approved'
                     AND ca.user_id IS NOT NULL
                     AND ca.created_at >= NOW() - ($3::int * INTERVAL '1 day')
                )`,
            [opts.cardLast4, retroReason, VELOCITY_WINDOW_DAYS],
          )
      if (rowCount && rowCount > 0) {
        console.warn(
          `[card-fraud-screen] RETROACTIVE ring hold on card …${opts.cardLast4}: flagged ${rowCount} additional prior buyer(s), payouts held for review`,
        )
      }
    }

    if (opts.cardBrand && opts.cardLast4 && velocityCount >= CARD_RING_LOCK_THRESHOLD) {
      try {
        const { rows: ringUserRows } = await sql.query(
          `SELECT DISTINCT ca.user_id
             FROM charge_attempts ca
            WHERE ca.card_last4 = $1
              AND ca.card_brand = $3
              AND ca.outcome = 'approved'
              AND ca.user_id IS NOT NULL
              AND ca.created_at >= NOW() - ($2::int * INTERVAL '1 day')`,
          [opts.cardLast4, VELOCITY_WINDOW_DAYS, opts.cardBrand],
        )
        const ringUserIds = ringUserRows.map((r: any) => r.user_id).filter(Boolean)
        if (ringUserIds.length > 0) {
          const { lockUsersForReview } = await import('@/lib/fraud-lock')
          await lockUsersForReview(ringUserIds, { reason: 'card_ring', actor: 'system:card-screen' })
          console.warn("[card-fraud-screen] CARD RING LOCK on [lib/card-fraud-screen.ts:127]"
          )
        }
      } catch (lockErr: any) {
        console.warn('[card-fraud-screen] card-ring auto-lock failed (non-fatal, charge unaffected):', lockErr?.message)
      }
    }

    console.warn("[card-fraud-screen] FLAGGED user [lib/card-fraud-screen.ts:136]"
    )
    return { flagged: true, reasons }
  } catch (e: any) {

    console.warn('[card-fraud-screen] non-fatal error (charge unaffected):', e?.message)
    return { flagged: false, reasons: [] }
  }
}
