import { NextRequest, NextResponse } from 'next/server'
import { Resend } from 'resend'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { checkRateLimit, recordRateLimit } from '@/lib/db'

export const dynamic = 'force-dynamic'

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null
const FROM_EMAIL =
  process.env.FROM_EMAIL ||
  process.env.EMAIL_FROM ||
  'Pilot Firm <noreply@example.com>'

const CONTACT_EMAIL =
  process.env.AFFILIATE_CONTACT_EMAIL || 'support@example.com'

function esc(str: unknown): string {
  if (str === null || str === undefined) return ''
  return String(str).replace(/[<>&"']/g, c =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] ?? c)
  )
}

interface ApplicationBody {
  fullName?: string
  email?: string
  country?: string
  discord?: string
  primaryPlatform?: string
  channelLinks?: string
  audienceSize?: string
  avgViews?: string | number
  tradingPercent?: string
  analyticsLinks?: string
  whyPilot?: string
  otherFirms?: string
  promotionMethods?: string[]
  isCurrentTrader?: string
  accountEmail?: string
  age18?: boolean
  understandsFunded?: boolean
  noPaidAds?: boolean
  ftcDisclosure?: boolean
  riskDisclaimer?: boolean
  agreeTerms?: boolean
}

async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  if (!resend) {
    console.warn('[affiliate-apply] Email skipped - RESEND_API_KEY not configured')
    return
  }
  try {
    await resend.emails.send({ from: FROM_EMAIL, to, subject, html })
  } catch (err) {
    console.error("[affiliate-apply] Failed to send email [affiliate-apply/route.ts:56]")
  }
}

function buildNotificationHtml(body: ApplicationBody): string {
  const methods = Array.isArray(body.promotionMethods)
    ? body.promotionMethods.join(', ') || 'None selected'
    : 'None selected'

  const agreements = [
    body.age18 && 'Age 18+',
    body.understandsFunded && 'Understands funded program',
    body.noPaidAds && 'No branded paid ads',
    body.ftcDisclosure && 'FTC disclosure',
    body.riskDisclaimer && 'Risk disclaimer',
    body.agreeTerms && 'Agreed to terms',
  ]
    .filter(Boolean)
    .join(', ') || 'None'

  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:10px 16px;background:#f8fafc;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:200px;vertical-align:top;font-size:13px;">${label}</td>
      <td style="padding:10px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:13px;white-space:pre-wrap;word-break:break-word;">${value}</td>
    </tr>`

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>New Partner Application</title></head>
<body style="margin:0;padding:24px;font-family:Inter,system-ui,sans-serif;background:#f3f4f6;">
  <div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="background:linear-gradient(135deg,#DC143C 0%,#B91C1C 100%);padding:24px 28px;">
      <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:700;">New Partner Application</h1>
      <p style="margin:6px 0 0;color:rgba(255,255,255,0.8);font-size:13px;">
        ${esc(body.primaryPlatform)} creator - ${esc(body.audienceSize)} audience
      </p>
    </div>
    <table style="width:100%;border-collapse:collapse;">
      <tbody>
        <tr><td colspan="2" style="padding:12px 16px;background:#fef2f2;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#DC143C;">Contact</td></tr>
        ${row('Full Name', esc(body.fullName))}
        ${row('Email', esc(body.email))}
        ${row('Country', esc(body.country))}
        ${row('Discord', esc(body.discord) || 'Not provided')}

        <tr><td colspan="2" style="padding:12px 16px;background:#fef2f2;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#DC143C;">Audience</td></tr>
        ${row('Primary Platform', esc(body.primaryPlatform))}
        ${row('Channel/Profile Links', esc(body.channelLinks))}
        ${row('Audience Size', esc(body.audienceSize))}
        ${row('Avg Views / Post (30d)', esc(body.avgViews))}
        ${row('% Trading Content', esc(body.tradingPercent))}
        ${row('Analytics Links', esc(body.analyticsLinks) || 'Not provided')}

        <tr><td colspan="2" style="padding:12px 16px;background:#fef2f2;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#DC143C;">Fit</td></tr>
        ${row('Why Pilot', esc(body.whyPilot))}
        ${row('Other Firms', esc(body.otherFirms) || 'Not provided')}
        ${row('Promotion Methods', esc(methods))}
        ${row('Current Trader?', esc(body.isCurrentTrader))}
        ${body.accountEmail ? row('Trader Account Email', esc(body.accountEmail)) : ''}

        <tr><td colspan="2" style="padding:12px 16px;background:#fef2f2;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#DC143C;">Agreements Checked</td></tr>
        ${row('Agreements', esc(agreements))}
      </tbody>
    </table>
    <div style="padding:20px 28px;background:#f8fafc;border-top:1px solid #e5e7eb;">
      <p style="margin:0;color:#6b7280;font-size:12px;">Reply directly to this email to contact the applicant.</p>
    </div>
  </div>
</body>
</html>`
}

function buildConfirmationHtml(name: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /><title>Application Received</title></head>
<body style="margin:0;padding:24px;font-family:Inter,system-ui,sans-serif;background:#f3f4f6;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="background:linear-gradient(135deg,#DC143C 0%,#B91C1C 100%);padding:28px;">
      <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:700;">Application Received</h1>
    </div>
    <div style="padding:28px;">
      <p style="margin:0 0 16px;color:#111827;font-size:15px;">Hi ${esc(name)},</p>
      <p style="margin:0 0 16px;color:#374151;font-size:15px;line-height:1.6;">
        Thanks for applying to the Pilot Partner Program. We received your application and will review it within 48 hours.
      </p>
      <p style="margin:0 0 16px;color:#374151;font-size:15px;line-height:1.6;">
        If you have questions in the meantime, reach out at
        <a href="mailto:support@example.com" style="color:#DC143C;text-decoration:none;">support@example.com</a>.
      </p>
      <p style="margin:0;color:#374151;font-size:15px;">- The Pilot Team</p>
    </div>
    <div style="padding:16px 28px;background:#f8fafc;border-top:1px solid #e5e7eb;">
      <p style="margin:0;color:#9ca3af;font-size:11px;line-height:1.5;">
        Trading futures involves substantial risk and is not suitable for all investors. Past performance is not indicative of future results.<br />
        Partners may receive free evaluation accounts as compensation for referrals.
      </p>
    </div>
  </div>
</body>
</html>`
}

export async function POST(request: NextRequest): Promise<NextResponse> {

  const limited = await rateLimit(request, RateLimitPresets.EMAIL_SENDING)
  if (limited) return limited

  const contentLength = request.headers.get('content-length')
  if (contentLength && parseInt(contentLength, 10) > 50_000) {
    return NextResponse.json({ error: 'Request too large.' }, { status: 413 })
  }

  let body: ApplicationBody
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  const name = typeof body.fullName === 'string' ? body.fullName.trim() : ''
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const country = typeof body.country === 'string' ? body.country.trim() : ''
  const primaryPlatform = typeof body.primaryPlatform === 'string' ? body.primaryPlatform.trim() : ''
  const channelLinks = typeof body.channelLinks === 'string' ? body.channelLinks.trim() : ''
  const audienceSize = typeof body.audienceSize === 'string' ? body.audienceSize.trim() : ''
  const avgViews = typeof body.avgViews !== 'undefined' ? String(body.avgViews).trim() : ''
  const whyPilot = typeof body.whyPilot === 'string' ? body.whyPilot.trim() : ''
  const isCurrentTrader = typeof body.isCurrentTrader === 'string' ? body.isCurrentTrader.trim() : ''

  if (!name) return NextResponse.json({ error: 'Full name is required.' }, { status: 400 })
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'A valid email address is required.' }, { status: 400 })
  }
  if (!country) return NextResponse.json({ error: 'Country is required.' }, { status: 400 })
  if (!primaryPlatform) return NextResponse.json({ error: 'Primary platform is required.' }, { status: 400 })
  if (!channelLinks) return NextResponse.json({ error: 'Channel/profile links are required.' }, { status: 400 })
  if (!audienceSize) return NextResponse.json({ error: 'Audience size is required.' }, { status: 400 })
  if (!avgViews) return NextResponse.json({ error: 'Average views is required.' }, { status: 400 })
  if (!whyPilot || whyPilot.length < 50) {
    return NextResponse.json({ error: 'Please tell us why Pilot specifically (50 characters minimum).' }, { status: 400 })
  }
  if (!isCurrentTrader) return NextResponse.json({ error: 'Please indicate if you are a current Pilot trader.' }, { status: 400 })

  if (!body.age18) return NextResponse.json({ error: 'You must be 18 or older to apply.' }, { status: 400 })
  if (!body.understandsFunded) return NextResponse.json({ error: 'Please confirm you understand what Pilot is.' }, { status: 400 })
  if (!body.noPaidAds) return NextResponse.json({ error: 'Please agree to the paid ads restriction.' }, { status: 400 })
  if (!body.ftcDisclosure) return NextResponse.json({ error: 'FTC disclosure agreement is required.' }, { status: 400 })
  if (!body.riskDisclaimer) return NextResponse.json({ error: 'Risk disclaimer agreement is required.' }, { status: 400 })
  if (!body.agreeTerms) return NextResponse.json({ error: 'Please agree to the Partner Program Terms.' }, { status: 400 })

  const discordWebhookUrl = process.env.DISCORD_AFFILIATE_WEBHOOK_URL
  const discordUsername = body.discord ? `@${esc(body.discord)}` : '_Not provided_'
  const methods = Array.isArray(body.promotionMethods) && body.promotionMethods.length
    ? body.promotionMethods.join(', ')
    : 'None selected'

  const discordPayload = discordWebhookUrl ? {
    embeds: [
      {
        title: 'New Partner Application',
        color: 14423100,
        fields: [
          { name: 'Name', value: esc(name), inline: true },
          { name: 'Email', value: esc(email), inline: true },
          { name: 'Discord', value: discordUsername, inline: true },
          { name: 'Platform', value: esc(primaryPlatform), inline: true },
          { name: 'Audience', value: esc(audienceSize), inline: true },
          { name: 'Avg Views', value: esc(avgViews), inline: true },
          { name: 'Country', value: esc(country), inline: true },
          { name: '% Trading Content', value: esc(typeof body.tradingPercent === 'string' ? body.tradingPercent : ''), inline: true },
          { name: 'Current Trader?', value: esc(isCurrentTrader), inline: true },
          { name: 'Channel Links', value: esc(channelLinks).substring(0, 1024), inline: false },
          { name: 'Why Pilot?', value: esc(whyPilot).substring(0, 1024), inline: false },
          { name: 'Promotion Methods', value: esc(methods), inline: false },
          ...(body.otherFirms ? [{ name: 'Other Firms', value: esc(body.otherFirms).substring(0, 512), inline: false }] : []),
        ],
        footer: { text: 'Pilot Partner Program - support@example.com' },
        timestamp: new Date().toISOString(),
      },
    ],
  } : null

  const subject = `New Partner Application - ${esc(primaryPlatform)} - ${esc(audienceSize)}`

  const applicantMailKey = `mail:affapply:${String(email).toLowerCase()}`
  const applicantMailAllowed = await checkRateLimit(applicantMailKey, 24 * 60 * 60 * 1000, 2)
  if (applicantMailAllowed) await recordRateLimit(applicantMailKey, 24 * 60 * 60 * 1000)

  await Promise.allSettled([
    sendEmail(CONTACT_EMAIL, subject, buildNotificationHtml(body)),
    applicantMailAllowed
      ? sendEmail(email, 'Thanks for applying to the Pilot Partner Program', buildConfirmationHtml(name))
      : Promise.resolve(),
    discordWebhookUrl && discordPayload
      ? fetch(discordWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(discordPayload),
        }).then(async r => {
          if (!r.ok) console.error((void ['[affiliate-apply] Discord webhook returned', r.status, await r.text()], "[affiliate-apply] Discord webhook returned [affiliate-apply/route.ts:256]"))
        }).catch(err => console.error('[affiliate-apply] Discord webhook failed:', err))
      : Promise.resolve(),
  ])

  return NextResponse.json({ ok: true })
}
