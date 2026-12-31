import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, setDailyWireOptOut } from '@/lib/db'
import { verifyDailyWireToken } from '@/lib/daily-wire-token'

export const dynamic = 'force-dynamic'

function htmlPage(opts: { title: string; body: string; tone: 'ok' | 'err' }): string {
  const accent = opts.tone === 'ok' ? '#2ee6a6' : '#ff5d5d'
  return `<!DOCTYPE html><html lang="en"><head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${opts.title}</title>
</head>
<body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#d0d0d0;">
  <div style="max-width:520px;margin:80px auto;padding:36px;background:#161616;border:1px solid #1e1e1e;border-radius:16px;text-align:center;">
    <div style="color:${accent};font-size:12px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;margin-bottom:14px;">Daily Wire</div>
    <h1 style="margin:0 0 14px;color:#ffffff;font-size:24px;font-weight:700;">${opts.title}</h1>
    <p style="margin:0 0 24px;color:#b8b8b8;font-size:15px;line-height:1.6;">${opts.body}</p>
    <a href="/dashboard" style="display:inline-block;background:#DC143C;color:#ffffff;padding:12px 28px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px;">Go to dashboard</a>
  </div>
</body></html>`
}

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token')
  const userId = token ? verifyDailyWireToken(token) : null
  if (!userId) {
    return new NextResponse(
      htmlPage({
        title: 'Unsubscribe link invalid',
        body: 'This unsubscribe link is invalid or expired. Sign in to your dashboard to manage email preferences.',
        tone: 'err',
      }),
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    )
  }

  try {
    await ensureSchema()
    const ok = await setDailyWireOptOut(userId, true)
    if (!ok) {
      return new NextResponse(
        htmlPage({
          title: 'Could not update preferences',
          body: 'We could not find your account. Please contact support if you keep receiving these emails.',
          tone: 'err',
        }),
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      )
    }
    return new NextResponse(
      htmlPage({
        title: 'You’re unsubscribed',
        body: 'You will no longer receive the Daily Wire snapshot email. Account, payout, and KYC notifications are unaffected.',
        tone: 'ok',
      }),
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    )
  } catch (err: any) {
    console.error('[unsubscribe/daily-wire] error:', err)
    return new NextResponse(
      htmlPage({
        title: 'Something went wrong',
        body: 'Please try the link again or contact support.',
        tone: 'err',
      }),
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    )
  }
}
