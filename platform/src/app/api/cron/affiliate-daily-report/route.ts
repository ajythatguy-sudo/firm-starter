import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'
import { sendAffiliateDailyReportEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const LOOKBACK_DAYS = 3

const REPORT_DAY_OF_CREATED_AT =
  `(c.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Los_Angeles' + INTERVAL '7 hours')::date`
const REPORT_DAY_OF_NOW =
  `((NOW() AT TIME ZONE 'America/Los_Angeles') + INTERVAL '7 hours')::date`

const PRODUCT_LABELS: Record<string, string> = {
  standard_25k: '25K Evaluation', standard_50k: '50K Evaluation',
  standard_100k: '100K Evaluation', standard_150k: '150K Evaluation',
  activation_50k: '50K Activation', activation_100k: '100K Activation',
  activation_150k: '150K Activation', activation_fee: 'Activation Fee',
  instant_funded_25k: '25K Instant Funded', instant_funded_50k: '50K Instant Funded',
  instant_funded_100k: '100K Instant Funded', instant_funded_150k: '150K Instant Funded',
  eval_reset: 'Account Reset', account_reset: 'Account Reset',
  l2_subscription: 'Level 2 Data', backfill_recovery: 'Referral sale (recovered)',
}

function productLabel(paymentType: string | null, commissionType: string | null): string {
  let base: string
  if (!paymentType) base = 'Referral sale'
  else if (PRODUCT_LABELS[paymentType]) base = PRODUCT_LABELS[paymentType]
  else if (paymentType.startsWith('powerup_')) {

    const rest = paymentType.slice('powerup_'.length).replace(/_/g, ' ')
      .replace(/\b\w/g, ch => ch.toUpperCase())
    base = `${rest} Power-Up`
  } else base = paymentType.replace(/_/g, ' ')
  return commissionType === 'override' ? `${base} (partner override)` : base
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function dateLabelOf(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return day
  return `${MONTHS[Number(m[2]) - 1]} ${m[3]}, ${m[1]}`
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const dryRun = searchParams.get('dryRun') === '1'
  const dateOverride = searchParams.get('date')
  const toOverride = searchParams.get('to')

  const summary = {
    window: '' as string,
    reportsPlanned: 0,
    sent: 0,
    alreadySent: 0,
    failed: 0,
    dryRun,
    testRedirect: toOverride || null,
    reports: [] as Array<{ day: string; affiliate: string; sales: number; totalCents: number; status: string }>,
  }

  try {
    await ensureSchema()

    const { rows: [{ now_report_day: nowReportDay }] } = await sql.query(
      `SELECT ${REPORT_DAY_OF_NOW}::text AS now_report_day`,
    )

    if (dateOverride) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOverride)) {
        return NextResponse.json({ ...summary, error: `invalid date '${dateOverride}' — expected YYYY-MM-DD` })
      }
      if (dateOverride >= nowReportDay) {
        return NextResponse.json({ ...summary, error: `report day ${dateOverride} has not closed yet (current report day is ${nowReportDay}; days close at 5:00 PM PT)` })
      }
    }

    const { rows: anyRows } = await sql.query(`SELECT 1 FROM affiliate_daily_reports LIMIT 1`)
    const lookbackDays = anyRows.length === 0 ? 1 : LOOKBACK_DAYS

    summary.window = dateOverride ?? `last ${lookbackDays} closed report day(s), 17:00 PT boundary`

    const { rows } = await sql.query(
      `SELECT
         ${REPORT_DAY_OF_CREATED_AT}::text AS day_pt,
         c.affiliate_user_id,
         c.amount::int AS amount_cents,
         c.commission_type,
         c.created_at,
         p.payment_type,
         u.email AS affiliate_email,
         u.name  AS affiliate_name
       FROM commissions c
       JOIN users u ON u.id = c.affiliate_user_id
       LEFT JOIN payments p ON p.id = c.payment_id
       WHERE c.status <> 'clawed_back'
         AND c.affiliate_user_id IS NOT NULL

         AND c.id NOT LIKE 'creditrev_%'
         AND c.id NOT LIKE 'comm_split_%'
         AND ${dateOverride
           ? `${REPORT_DAY_OF_CREATED_AT} = $1::date`
           : `${REPORT_DAY_OF_CREATED_AT}
                BETWEEN (${REPORT_DAY_OF_NOW} - ${lookbackDays})
                AND (${REPORT_DAY_OF_NOW} - 1)`}
       ORDER BY c.created_at ASC`,
      dateOverride ? [dateOverride] : [],
    )

    const groups = new Map<string, {
      day: string; affiliateUserId: string; email: string; name: string
      lines: Array<{ amountCents: number; label: string }>; totalCents: number
    }>()
    for (const r of rows) {
      const key = `${r.day_pt}|${r.affiliate_user_id}`
      let g = groups.get(key)
      if (!g) {
        g = {
          day: r.day_pt, affiliateUserId: r.affiliate_user_id,
          email: r.affiliate_email, name: r.affiliate_name || 'there',
          lines: [], totalCents: 0,
        }
        groups.set(key, g)
      }
      const amountCents = Number(r.amount_cents) || 0
      g.lines.push({ amountCents, label: productLabel(r.payment_type, r.commission_type) })
      g.totalCents += amountCents
    }

    summary.reportsPlanned = groups.size

    for (const g of Array.from(groups.values())) {
      const report = { day: g.day, affiliate: g.email, sales: g.lines.length, totalCents: g.totalCents, status: 'planned' }
      summary.reports.push(report)
      if (dryRun) continue
      if (g.totalCents <= 0) { report.status = 'skipped_zero_total'; continue }

      let claimed = true
      if (!toOverride) {
        const claim = await sql.query(
          `INSERT INTO affiliate_daily_reports (affiliate_user_id, report_date, sale_count, total_cents, status)
           VALUES ($1, $2::date, $3, $4, 'claimed')
           ON CONFLICT (affiliate_user_id, report_date) DO UPDATE
             SET sale_count = EXCLUDED.sale_count,
                 total_cents = EXCLUDED.total_cents,
                 created_at = NOW()
             WHERE affiliate_daily_reports.status = 'claimed'
               AND affiliate_daily_reports.created_at < NOW() - INTERVAL '1 hour'
           RETURNING id`,
          [g.affiliateUserId, g.day, g.lines.length, g.totalCents],
        )
        claimed = claim.rows.length > 0
      }
      if (!claimed) { report.status = 'already_sent'; summary.alreadySent++; continue }

      const result = await sendAffiliateDailyReportEmail(toOverride || g.email, {
        name: g.name,
        dateLabel: dateLabelOf(g.day),
        saleCount: g.lines.length,
        totalCents: g.totalCents,
        lines: g.lines,
      })

      if (result.success) {
        report.status = 'sent'
        summary.sent++
        if (!toOverride) {
          await sql.query(
            `UPDATE affiliate_daily_reports SET status = 'sent', sent_at = NOW()
             WHERE affiliate_user_id = $1 AND report_date = $2::date`,
            [g.affiliateUserId, g.day],
          ).catch(() => null)
        }
      } else {
        report.status = `failed: ${result.error || 'unknown'}`
        summary.failed++

        if (!toOverride) {
          await sql.query(
            `DELETE FROM affiliate_daily_reports
             WHERE affiliate_user_id = $1 AND report_date = $2::date AND status = 'claimed'`,
            [g.affiliateUserId, g.day],
          ).catch(() => null)
        }
      }
    }

    console.log(`[AffiliateDailyReport] window=${summary.window} planned=${summary.reportsPlanned} sent=${summary.sent} alreadySent=${summary.alreadySent} failed=${summary.failed} dryRun=${dryRun}`)
    return NextResponse.json(summary)
  } catch (error: any) {

    console.error('[AffiliateDailyReport] error:', error)
    return NextResponse.json({ ...summary, error: error?.message || 'failed' })
  }
}
