import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getDisputesNeedingResponse, type DisputeDeadlineRow } from '@/lib/chargebacks'
import { sendCustomAdminEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

const DIGEST_RECIPIENT =
  process.env.SUPPORT_EMAIL
  || 'support@example.com'

const WINDOW_DAYS = 3

const MAX_LINES = 60

const fmtUsd = (cents: number) =>
  `$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function disputeLine(d: DisputeDeadlineRow): string {
  const urgency = d.daysLeft < 0
    ? `OVERDUE ${-d.daysLeft}d`
    : d.daysLeft === 0
      ? 'DUE TODAY'
      : `due in ${d.daysLeft}d`
  const reason = [d.reasonCode, d.reasonDesc].filter(Boolean).join(' ')
  return [
    urgency,
    fmtUsd(d.originalAmountCents),
    `due ${d.responseDueDate}`,
    `case ${d.caseNumber || d.familyId}`,
    reason || null,
    d.matchedEmail || 'unmatched',
  ].filter(Boolean).join(' — ')
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const disputes = await getDisputesNeedingResponse(WINDOW_DAYS)
    const overdue = disputes.filter(d => d.daysLeft < 0).length
    const dueSoon = disputes.length - overdue

    if (disputes.length === 0) {
      return NextResponse.json({ ok: true, disputes: 0, emailed: false })
    }

    const dateLabel = new Date().toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles',
    })
    const subject = `${disputes.length} chargeback response${disputes.length === 1 ? '' : 's'} due within ${WINDOW_DAYS} days (${overdue} past due) — ${dateLabel}`

    const listed = disputes.slice(0, MAX_LINES)
    const paragraphs = [
      `${disputes.length} chargeback dispute${disputes.length === 1 ? '' : 's'} in the Mentom list ${disputes.length === 1 ? 'is' : 'are'} still waiting on a merchant response with a deadline inside the next ${WINDOW_DAYS} days${overdue > 0 ? ` — ${overdue} already past due` : ''}. An unanswered dispute auto-resolves to the cardholder, so respond in the processor portal before the deadline.`,
      listed.map(disputeLine).join('\n'),
    ]
    if (disputes.length > listed.length) {
      paragraphs.push(`…and ${disputes.length - listed.length} more — full list in the admin Chargebacks tab.`)
    }
    paragraphs.push('This digest repeats daily until the next chargebacks CSV upload shows the dispute as responded/resolved.')

    const send = await sendCustomAdminEmail({
      to: DIGEST_RECIPIENT,
      name: 'team',
      subject,
      message: paragraphs.join('\n\n'),
    })
    if (!send.success) {
      console.error("[cron/dispute-deadlines] digest email failed [dispute-deadlines/route.ts:72]")
    }

    return NextResponse.json({
      ok: true,
      disputes: disputes.length,
      overdue,
      dueSoon,
      emailed: send.success,
      emailedTo: DIGEST_RECIPIENT,
      ...(send.success ? {} : { emailError: send.error }),
    })
  } catch (err: any) {
    console.error('[cron/dispute-deadlines] failed:', err?.message)

    return NextResponse.json({ ok: false, error: err?.message ?? 'failed' }, { status: 200 })
  }
}
