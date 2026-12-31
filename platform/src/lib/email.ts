import { Resend } from 'resend'
import {
  renderCertificatePdf,
  certificateFilename,
  renderPayoutCertificatePdf,
  payoutCertificateFilename,
  renderPayoutAchievementPdf,
  payoutAchievementFilename,
  renderLifetimeAchievementPdf,
  lifetimeAchievementFilename,
} from './cert-render'
import { ACCOUNT_RULES, PAYOUT_RULES, accountTraderSharePct, accountMaxPayoutGross, getAccountRules, maeDenyPct, isLegacyAccount, formatContractLimit, streetAccountUsesEodDrawdown, type Generation } from './accountRules'
import type { PayoutPaymentAmounts } from './payout-dispatch-terms'
import type {
  PayoutPaymentDigestBlockedEntry,
  PayoutPaymentDigestEntry,
} from './payout-payment-digest'
import {
  PAYOUT_PAYMENT_DIGEST_SLA_BUSINESS_DAYS,
  PAYOUT_PAYMENT_DIGEST_TIME_ZONE,
  isPayoutPaymentDigestEntryOverdue,
} from './payout-payment-digest'

import { TRADESEA_STANDARD_EVAL_PRICING, tradeseaPremiumNote } from './tradesea-pricing'

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null

const FROM_EMAIL = process.env.FROM_EMAIL || process.env.EMAIL_FROM || 'Pilot Firm <noreply@example.com>'
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://example.com'

function escapeHtml(str: string): string {
  return str.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] || c))
}

function profitSplitLabel(accountCreatedAt?: string | null): string {
  const ts = accountCreatedAt ?? new Date().toISOString()
  const traderPct = Math.round(accountTraderSharePct(ts) * 100)
  return `${traderPct}% you / ${100 - traderPct}% firm`
}

function payoutEmailAmounts(terms: PayoutPaymentAmounts): {
  grossAmount: number
  sharePctLabel: string
  grossLabel: string
  netLabel: string
} {
  if (
    !Number.isSafeInteger(terms.grossAmountCents)
    || !Number.isSafeInteger(terms.netAmountCents)
    || !Number.isSafeInteger(terms.traderShareBps)
    || terms.grossAmountCents <= 0
    || terms.netAmountCents <= 0
    || terms.traderShareBps <= 0
    || terms.traderShareBps > 10_000
    || terms.grossAmountCents * terms.traderShareBps
      !== terms.netAmountCents * 10_000
  ) {
    throw new Error('Immutable payout email payment terms are malformed')
  }
  const grossAmount = terms.grossAmountCents / 100
  const formatCents = (cents: number): string =>
    (cents / 100).toLocaleString('en-US', {
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })
  return {
    grossAmount,
    sharePctLabel: (terms.traderShareBps / 100).toLocaleString('en-US', {
      maximumFractionDigits: 2,
    }),
    grossLabel: formatCents(terms.grossAmountCents),
    netLabel: formatCents(terms.netAmountCents),
  }
}

export type EmailProvider = 'volumetrica' | 'tradesea' | 'wealthcharts'

export interface PlatformContext {
  name: string
  loginHint: string
  ctaLabel: string
  ctaUrl: string
}

export function platformContext(provider?: EmailProvider | string | null): PlatformContext {
  const p = (provider || '').toLowerCase()
  if (p === 'tradesea') {
    return {
      name: 'R|Trader Pro / Tradesea',
      loginHint: 'Log in via R|Trader Pro (download from rithmic.com) or Tradesea.ai with your Rithmic credentials.',
      ctaLabel: 'Get R|Trader Pro',
      ctaUrl: 'https://rithmic.com',
    }
  }
  if (p === 'wealthcharts') {
    return {
      name: 'WealthCharts',
      loginHint: 'Log in on the WealthCharts platform — WealthCharts emails your sign-in credentials directly (check spam). WealthCharts accounts do not work in DeepCharts.',
      ctaLabel: 'Open WealthCharts',
      ctaUrl: process.env.WEALTHCHARTS_PLATFORM_URL || 'https://app.wealthcharts.com/login',
    }
  }
  return {
    name: 'DeepCharts',
    loginHint: 'Log in via DeepCharts with your account credentials.',
    ctaLabel: 'Open DeepCharts',
    ctaUrl: process.env.DEEPCHARTS_LOGIN_URL || APP_URL,
  }
}

export interface EmailAttachment {
  filename: string
  content: Buffer
}

function htmlToPlainText(html: string): string {
  if (!html) return ''
  let s = html
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')

    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const text = String(label).replace(/<[^>]+>/g, '').trim()
      const url = String(href).trim()
      if (!url || url.startsWith('mailto:')) return text
      return text && text !== url ? `${text} (${url})` : url
    })
    .replace(/<\/(p|div|tr|h[1-6]|li|table|ul|ol|section)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  s = s
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&(?:mdash|#8212);/gi, '-').replace(/&(?:rsquo|#8217);/gi, "'")
    .replace(/&(?:quot|#34);/gi, '"').replace(/&(?:ldquo|rdquo|#8220|#8221);/gi, '"')
  return s
    .split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()
}

async function safeSendEmail(options: {
  to: string | string[]
  subject: string
  html: string
  attachments?: EmailAttachment[]

  from?: string

  replyTo?: string

  headers?: Record<string, string>

  tags?: Array<{ name: string; value: string }>

  idempotencyKey?: string
}): Promise<{ success: boolean; error?: string }> {
  if (!resend) {
    console.warn('Email not sent - RESEND_API_KEY not configured')
    return { success: false, error: 'Email service not configured' }
  }

  try {

    const payload = {
      from: options.from ?? FROM_EMAIL,
      to: options.to,
      subject: options.subject,
      html: options.html,
      text: htmlToPlainText(options.html),
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      headers: {
        'List-Unsubscribe': `<mailto:unsubscribe@example.com>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        ...(options.headers || {}),
      },
      ...(options.tags ? { tags: options.tags } : {}),
      ...(options.attachments && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
    }

    const requestOptions = options.idempotencyKey
      ? {
          headers: new Headers({
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            'User-Agent': 'pilot-transactional-email',
            'Content-Type': 'application/json',
            'Idempotency-Key': options.idempotencyKey,
          }),
        }
      : undefined
    const { error } = await (resend.emails.send as any)(payload, requestOptions)
    if (error) {
      console.error("Failed to send email (Resend API) [lib/email.ts:194]")
      return { success: false, error: error.message || error.name || 'Resend API error' }
    }
    return { success: true }
  } catch (error) {
    console.error("Failed to send email [lib/email.ts:199]")
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

const ALERT_FROM_EMAIL = process.env.ALERT_FROM_EMAIL
  || 'Pilot Alerts <alerts@example.com>'
const ALERT_UNSUB_MAILTO = process.env.ALERT_UNSUBSCRIBE_MAILTO
  || 'mailto:unsubscribe@example.com'

function alertDeliveryOpts(opts: {
  entityId?: string | number | null
  tags?: Array<{ name: string; value: string }>
  replyTo?: string
}): {
  from: string
  replyTo: string
  headers: Record<string, string>
  tags: Array<{ name: string; value: string }>
} {
  const replyTo = opts.replyTo
    || process.env.SUPPORT_EMAIL
    || 'support@example.com'
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${ALERT_UNSUB_MAILTO}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'Auto-Submitted': 'auto-generated',
    'X-Auto-Response-Suppress': 'All',
    'Precedence': 'bulk',
  }
  if (opts.entityId != null && String(opts.entityId).length > 0) {
    headers['X-Entity-Ref-ID'] = String(opts.entityId).slice(0, 200)
  }
  return {
    from: ALERT_FROM_EMAIL,
    replyTo,
    headers,
    tags: opts.tags ?? [],
  }
}

function deriveCertId(accountId: string | undefined): string | undefined {
  if (!accountId) return undefined

  return `KIT-${String(accountId).slice(-8).toUpperCase()}`
}

async function resolveCertAccountInfo(accountId?: string): Promise<{ issuanceDate?: string; accountSize?: number }> {
  if (!accountId) return {}
  try {
    const { getAccountById, getAccountByVolumetricaId, getAccountByExternalAccountId } = await import('./db')

    const account =
      (await getAccountById(accountId))
      ?? (await getAccountByVolumetricaId(accountId))
      ?? (await getAccountByExternalAccountId(accountId))
    if (!account) return {}
    const issuanceDate = account.createdAt
      ? new Date(account.createdAt).toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : undefined
    const accountSize = typeof account.accountSize === 'number' && account.accountSize > 0
      ? account.accountSize
      : undefined
    return { issuanceDate, accountSize }
  } catch {
    return {}
  }
}

async function tryAttachCertificate(traderName: string, accountId?: string): Promise<EmailAttachment[]> {
  const { issuanceDate, accountSize } = await resolveCertAccountInfo(accountId)
  const pdf = await renderCertificatePdf({
    traderName,
    certId: deriveCertId(accountId),
    issuanceDate,
    accountSize,
  })
  if (!pdf) return []
  return [{ filename: certificateFilename(traderName), content: pdf }]
}

interface HeroProps {

  eyebrow?: string

  title: string

  subtitle?: string
}

const EMAIL_FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`

function emailShell(content: string, hero?: HeroProps, options?: { logoMode?: 'light' | 'dark'; logoText?: string }) {

  const logoMode = options?.logoMode ?? 'light'
  const logoBar = logoMode === 'dark'
    ? `
          <tr>
            <td style="background-color: #0e0e0e; padding: 20px 48px; text-align: center; border-bottom: 1px solid #1e1e1e;">
              <span style="color: #ffffff; font-size: 15px; font-weight: 800; letter-spacing: 0.22em; font-family: ${EMAIL_FONT};">PILOT</span>${options?.logoText ? `<span style="color: #777777; font-size: 15px; font-weight: 800; letter-spacing: 0.22em; font-family: ${EMAIL_FONT};"> · </span><span style="color: #DC143C; font-size: 15px; font-weight: 800; letter-spacing: 0.22em; font-family: ${EMAIL_FONT};">${escapeHtml(options.logoText.toUpperCase())}</span>` : ''}
            </td>
          </tr>`
    : `
          <tr>
            <td style="background-color: #0e0e0e; padding: 24px 48px; text-align: center; border-bottom: 1px solid #1e1e1e;">
              <img src="https://www.example.com/pilot-logo-white.png" alt="Pilot Firm" width="180" style="display: inline-block; max-width: 180px; height: auto; vertical-align: middle;" />
            </td>
          </tr>`

  const headBlock = hero
    ? `${logoBar}
          <tr>
            <td style="padding: 36px 48px 24px 48px; text-align: center; background-color: #161616;">
              ${hero.eyebrow ? `
              <div style="display: inline-block; background-color: rgba(220, 20, 60, 0.12); border: 1px solid rgba(220, 20, 60, 0.30); border-radius: 999px; padding: 5px 14px; margin-bottom: 18px;">
                <span style="color: #DC143C; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; font-family: ${EMAIL_FONT};">${hero.eyebrow}</span>
              </div>` : ''}
              <h1 style="margin: 0 0 12px 0; font-size: 38px; line-height: 1.12; letter-spacing: -0.6px; font-weight: 800; font-family: ${EMAIL_FONT}; color: #ffffff;">
                <span style="color: #DC143C;">${hero.title}</span>
              </h1>
              ${hero.subtitle ? `
              <p style="margin: 0; font-size: 16px; line-height: 1.6; font-family: ${EMAIL_FONT}; color: #b8b8b8;">
                ${hero.subtitle}
              </p>` : ''}
            </td>
          </tr>`
    : logoBar

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <style>
    /* This email is dark by design. Declaring the scheme stops mobile clients
       (Gmail app, iOS Mail) from force-inverting it into a broken half-light
       state - the mobile == desktop fix. */
    :root { color-scheme: dark; supported-color-schemes: dark; }
    body { background-color: #0a0a0a !important; }
  </style>
  <title>Pilot Firm</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0a0a0a; font-family: ${EMAIL_FONT};">
  <div style="display:none;max-height:0;overflow:hidden;color:transparent;">
    ${hero?.subtitle || 'Pilot Firm'}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #0a0a0a;">
    <tr>
      <td align="center" style="padding: 28px 12px;">
        <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="background-color: #161616; border: 1px solid #1e1e1e; border-radius: 16px; max-width: 640px; width: 100%; overflow: hidden;">
          ${headBlock}
          <tr>
            <td style="padding: ${hero ? '8px' : '40px'} 36px 36px 36px; color: #d0d0d0; font-family: ${EMAIL_FONT};">
              ${content}
            </td>
          </tr>
          <tr>
            <td style="padding: 24px 36px; background-color: #0e0e0e; border-top: 1px solid #1e1e1e; text-align: center; font-family: ${EMAIL_FONT};">
              <p style="margin: 0 0 8px 0; color: #b8b8b8; font-size: 13px; font-weight: 600;">
                Pilot Firm
              </p>
              <p style="margin: 0 0 12px 0; color: #777777; font-size: 12px; line-height: 1.6;">
                Simulated execution · Live payouts
              </p>
              <p style="margin: 0; color: #777777; font-size: 12px;">
                <a href="${APP_URL}/dashboard" style="color: #DC143C; text-decoration: none; margin: 0 8px;">Dashboard</a>
                <span style="color: #444;">·</span>
                <a href="${APP_URL}/rules" style="color: #DC143C; text-decoration: none; margin: 0 8px;">Rules</a>
                <span style="color: #444;">·</span>
                <a href="mailto:support@example.com" style="color: #DC143C; text-decoration: none; margin: 0 8px;">Support</a>
              </p>
              <p style="margin: 12px 0 0 0; color: #555555; font-size: 11px; line-height: 1.55;">
                © ${new Date().getFullYear()} Pilot Technologies, LLC. All rights reserved.
                <br />
                Pilot Firm is a trade name of Pilot Technologies, LLC.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`
}

function credentialsCard(opts: { items: Array<{ label: string; value: string; mono?: boolean }>; accent?: string }) {
  const accent = opts.accent || '#DC143C'
  const rows = opts.items.map((it, i) => `
    <p style="margin: ${i === 0 ? '0' : '14px'} 0 2px 0; font-size: 11px; font-weight: 700; letter-spacing: 0.10em; text-transform: uppercase; color: #8f8f8f; font-family: ${EMAIL_FONT};">${escapeHtml(it.label)}</p>
    <p style="margin: 0; font-size: 16px; font-weight: 700; color: #ffffff; ${it.mono ? `font-family: 'SF Mono', Monaco, Consolas, monospace;` : `font-family: ${EMAIL_FONT};`} word-break: break-all;">${escapeHtml(it.value)}</p>
  `).join('')
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius: 8px; overflow: hidden; border: 1px solid #1e1e1e; margin: 8px 0 20px 0;">
    <tr>
      <td bgcolor="${accent}" width="5" style="background-color: ${accent}; width: 5px; min-width: 5px; font-size: 0; line-height: 0;">&nbsp;</td>
      <td bgcolor="#0e0e0e" style="background-color: #0e0e0e; padding: 22px 24px; vertical-align: top;">
        <div style="display: inline-block; background-color: ${accent}; border-radius: 4px; padding: 4px 12px; margin-bottom: 18px;">
          <span style="color: #ffffff; font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; font-family: ${EMAIL_FONT};">Account credentials</span>
        </div>
        ${rows}
      </td>
    </tr>
  </table>`
}

function ctaButton(label: string, href: string, tone: 'primary' | 'secondary' = 'primary') {
  const bg = tone === 'primary' ? '#DC143C' : '#222222'
  const border = tone === 'primary' ? '#DC143C' : '#333333'
  return `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 16px auto;">
    <tr>
      <td bgcolor="${bg}" style="background-color: ${bg}; border-radius: 10px; border: 1px solid ${border};">
        <a href="${href}" style="display: inline-block; padding: 15px 36px; color: #ffffff; font-family: ${EMAIL_FONT}; font-size: 15px; font-weight: 700; text-decoration: none; letter-spacing: 0.02em;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`
}

function statTable(opts: { eyebrow?: string; rows: Array<{ label: string; value: string; valueColor?: string; valueMono?: boolean }> }) {
  const eyebrow = opts.eyebrow ? `
      <tr>
        <td colspan="2" style="padding: 0 0 10px 0; font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #8f8f8f; border-bottom: 1px solid #1e1e1e;">${escapeHtml(opts.eyebrow)}</td>
      </tr>` : ''
  const rows = opts.rows.map(r => `
      <tr>
        <td style="padding: 10px 0; color: #b8b8b8; font-size: 14px; border-bottom: 1px solid #1e1e1e;">${escapeHtml(r.label)}</td>
        <td style="padding: 10px 0; text-align: right; color: ${r.valueColor || '#ffffff'}; font-size: 14px; font-weight: 700; ${r.valueMono ? `font-family: 'SF Mono', Monaco, Consolas, monospace;` : ''} border-bottom: 1px solid #1e1e1e;">${r.value}</td>
      </tr>`).join('')
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 20px 0;">
    ${eyebrow}
    ${rows}
  </table>`
}

function bodyText(html: string, opts?: { color?: string; size?: number; align?: 'left' | 'center' }) {
  const color = opts?.color || '#d0d0d0'
  const size = opts?.size || 16
  const align = opts?.align || 'left'
  return `<p style="margin: 0 0 18px 0; font-size: ${size}px; line-height: 1.65; color: ${color}; text-align: ${align};">${html}</p>`
}

function noticeCard(opts: { title: string; body: string; accent?: string }) {
  const accent = opts.accent || '#f59e0b'
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius: 8px; overflow: hidden; border: 1px solid rgba(245,158,11,0.25); margin: 20px 0;">
    <tr>
      <td bgcolor="${accent}" width="5" style="background-color: ${accent}; width: 5px; min-width: 5px; font-size: 0; line-height: 0;">&nbsp;</td>
      <td bgcolor="#1a1610" style="background-color: #1a1610; padding: 18px 22px; vertical-align: top;">
        <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; color: ${accent}; letter-spacing: 0.04em; font-family: ${EMAIL_FONT};">${escapeHtml(opts.title)}</p>
        <p style="margin: 0; font-size: 14px; line-height: 1.65; color: #d0d0d0; font-family: ${EMAIL_FONT};">${opts.body}</p>
      </td>
    </tr>
  </table>`
}

function baseTemplate(content: string) {
  return emailShell(content)
}

export async function sendWelcomeEmail(to: string, name: string) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Welcome aboard. Three things stand between you and a funded account:`)}
    ${statTable({ rows: [
      { label: '1.  Pick a size', value: '$25K / $50K / $100K / $150K' },
      { label: '2.  Hit the profit target', value: '5.5% of account size' },
      { label: '3.  Stay above your drawdown line', value: 'Trailing on Gas, end-of-day on Electric' },
    ]})}
    ${ctaButton('Start an evaluation', `${APP_URL}/accounts`, 'primary')}
    ${process.env.WELCOME_TUTORIAL_URL ? ctaButton('Watch the tutorial', process.env.WELCOME_TUTORIAL_URL, 'secondary') : ''}
    ${bodyText(`No minimum trading days to pass the evaluation — pass in 1 day if you can. (A consistency rule applies on Electric/Diesel funded accounts.)`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Welcome to Pilot Firm',
    html: emailShell(content, {
      eyebrow: 'Welcome',
      title: 'Let’s get you funded.',
      subtitle: 'Pick a size, hit the target, get paid. No subscription on the funded account.',
    }),
  })
}

export function renderAccountClosedInactivityEmail(opts: {
  name: string
  accountLabel: string
  accountRef?: string
  windowDays: number
  isEval: boolean
}): string {
  const name = escapeHtml(opts.name || 'there')
  const acct = escapeHtml(opts.accountLabel)
  const ref = opts.accountRef ? ` (${escapeHtml(opts.accountRef)})` : ''
  const typeWord = opts.isEval ? 'evaluation' : 'funded'
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`Your <strong style="color:#fff;">${acct}</strong> account${ref} has been closed due to inactivity. No trade was placed within the required ${opts.windowDays}-day window for ${typeWord} accounts.`)}
    ${bodyText(`Activity means a placed trade — logging in or loading a chart does not count. This closure is final for this account.`, { color: '#8f8f8f', size: 13 })}
    ${ctaButton('Start a new account', `${APP_URL}/accounts`, 'primary')}
  `
  return emailShell(content, {
    eyebrow: 'Account closed',
    title: 'Closed for inactivity.',
    subtitle: `No trade was placed within your ${opts.windowDays}-day activity window.`,
  })
}

export async function sendAccountClosedInactivityEmail(to: string, opts: {
  name: string
  accountLabel: string
  accountRef?: string
  windowDays: number
  isEval: boolean
}) {
  return safeSendEmail({
    to,

    replyTo: 'support@example.com',
    subject: 'Your Pilot account has been closed',
    html: renderAccountClosedInactivityEmail(opts),
  })
}

export function renderGen2TransitionEmail(opts: { name: string }): string {
  const name = escapeHtml(opts.name || 'there')
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`You have one or more funded Gas accounts that are still on an earlier version of our account rules (our "Gen 2" ruleset). As part of our platform update alongside the WealthCharts launch, we are bringing every account onto the current generation of Gas account rules.`)}
    ${bodyText(`<strong style="color:#fff;">Nothing changes mid-cycle. Here is exactly what this means for you:</strong>`)}
    ${statTable({ rows: [
      { label: 'Pending payout requests', value: 'Honored and paid as normal' },
      { label: 'Your current payout cycle', value: 'Continues untouched - keep going' },
      { label: 'When the update happens', value: 'Only after your current cycle completes' },
      { label: 'Your account, size, and balance', value: 'Stay exactly the same' },
    ]})}
    ${bodyText(`Once your current payout cycle completes (a requested payout or account closure, whichever comes first), your account is automatically updated to the current Gas ruleset. It is the same account - only the rule system it is evaluated under updates.`)}
    ${bodyText(`If you have not yet accepted our updated Terms of Service, you will be prompted on your dashboard - that acceptance is required before the update applies to your account.`)}
    ${bodyText(`If you are unaware of the current generation of Gas account rules, please use the link below to reference our updated rules page - everything is clearly labeled.`)}
    ${ctaButton('See the current Gas rules', `${APP_URL}/rules`, 'primary')}
    ${bodyText(`Questions or concerns about your specific account or cycle? Email us at <a href="mailto:support@example.com" style="color:#DC143C; text-decoration:none;">support@example.com</a> or simply reply to this email - our team will take a look.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return emailShell(content, {
    eyebrow: 'Account update',
    title: 'Your Gas account is moving to our current rules.',
    subtitle: 'Pending payouts are honored. Your current cycle finishes untouched. The update applies at your next cycle.',
  })
}

export async function sendGen2TransitionEmail(to: string, opts: { name: string }) {
  return safeSendEmail({
    to,

    from: 'Pilot Support <support@example.com>',
    replyTo: 'support@example.com',
    subject: 'Account update: your Gas account is moving to our current rules',
    html: renderGen2TransitionEmail(opts),
  })
}

export async function sendWcRestoreApologyEmail(to: string, opts: {
  name: string
  trustpilotUrl: string
}) {
  const name = escapeHtml(opts.name || 'there')
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`We owe you a quick explanation and an apology. Your funded/evaluation account showed as <strong style="color:#fff;">active</strong> on your Pilot dashboard, but on WealthCharts it had been <strong style="color:#fff;">liquidated</strong> — and you were right to flag it.`)}
    ${bodyText(`Here's what happened: your account was liquidated by a very narrow margin against its trailing drawdown floor, but our dashboard was displaying an out-of-date version of that floor, so on our side it still looked healthy. That mismatch was our fault, not yours.`)}
    ${bodyText(`We've done two things: <strong style="color:#fff;">(1)</strong> restored your account as a one-time goodwill reset so you can pick up right where you left off, and <strong style="color:#fff;">(2)</strong> fixed the dashboard so it now shows your true, live drawdown floor going forward. Please give it a few minutes to sync, then log back in.`)}
    ${ctaButton('Open your dashboard', `${APP_URL}/dashboard`, 'primary')}
    ${bodyText(`If anything still looks off, just reply to this email — it goes straight to our support team.`)}
    ${bodyText(`And if we made this right for you, a quick review means a lot and helps other traders find us:`, { color: '#c9c9c9', size: 14 })}
    ${ctaButton('Leave us a review on Trustpilot', opts.trustpilotUrl, 'secondary')}
    ${bodyText(`Thanks for your patience — and for trading with Pilot.`, { color: '#8f8f8f', size: 13 })}
  `
  return safeSendEmail({
    to,
    from: 'Pilot Support <support@example.com>',
    replyTo: 'support@example.com',
    subject: 'We’ve restored your account — our apologies',
    html: emailShell(content, {
      eyebrow: 'Account restored',
      title: 'We fixed it — your account is back.',
      subtitle: 'A drawdown-floor display issue on our end. Sorry for the scare.',
    }),
  })
}

export async function sendWcTrailingRestoreEmail(
  to: string,
  opts: {
    name: string
    payoutId: string
    accountLabel: string
    creditedUsd: number
    restoredBalanceUsd: number
    pendingPayoutUsd: number
  },
) {
  const name = escapeHtml((opts.name || '').split(' ')[0] || 'there')
  const acct = escapeHtml(opts.accountLabel)
  const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`Your <strong style="color:#fff;">${acct}</strong> account was marked failed — and it should not have been. You did not break a rule. This was our bug, and we want to be straight with you about exactly what happened.`)}
    ${bodyText(`When you submitted your payout request, our system removes the profit from the trading account. On your account type the drawdown floor trails your account's high-water mark, and that high-water lives on the platform side — our reset did not move it down with the balance. So your balance was lowered while your floor stayed where it was, which put the account below its own drawdown line before you ever placed a trade. The platform then closed it automatically.`)}
    ${bodyText(`We have reversed it. Your balance has been credited back in full and the account is live again:`)}
    ${statTable({ eyebrow: 'What we did', rows: [
      { label: 'Credited back', value: usd(opts.creditedUsd), valueColor: '#10b981', valueMono: true },
      { label: 'Account balance now', value: usd(opts.restoredBalanceUsd), valueMono: true },
      { label: 'Account status', value: 'Active — back to trading', valueColor: '#10b981' },
      { label: 'Your payout request', value: `${usd(opts.pendingPayoutUsd)} — still processing`, valueColor: '#10b981' },
    ]})}
    ${bodyText(`Your drawdown room is exactly what it was before the payout request, and any trades that were force-closed during this cost you nothing — they were closed at the same price they opened.`)}
    ${bodyText(`We have also fixed the underlying cause so this cannot happen to your account type again.`)}
    ${ctaButton('Open your dashboard', `${APP_URL}/dashboard`, 'primary')}
    ${bodyText(`If anything still looks wrong when you log in, reply to this email — it goes straight to a human on our team, and we will walk through your account line by line.`)}
    ${bodyText(`Sorry for the scare, and thanks for your patience.`, { color: '#8f8f8f', size: 13 })}
  `
  return safeSendEmail({
    to,
    from: 'Pilot Support <support@example.com>',
    replyTo: 'support@example.com',
    subject: 'Your account is back — that liquidation was our mistake',
    html: emailShell(content, {
      eyebrow: 'Account restored',
      title: 'You didn’t break a rule.',
      subtitle: 'We liquidated your account by mistake. It’s fixed, and your balance is back.',
    }),
    tags: [{ name: 'category', value: 'wc_trailing_restore' }],
    idempotencyKey: `wc-trailing-restore-2026-08-01-${opts.payoutId}`,
  })
}

export async function sendChargebackFreezeEmail(to: string, opts: {
  name: string
  accountLabel: string
  accountRef?: string
  disputeAmountUsd: number
  disputeDate: string
}) {
  const name = escapeHtml(opts.name || 'there')
  const acct = escapeHtml(opts.accountLabel)
  const ref = opts.accountRef ? ` (${escapeHtml(opts.accountRef)})` : ''
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`A payment dispute (chargeback) of <strong style="color:#fff;">$${opts.disputeAmountUsd.toFixed(2)}</strong> was filed on ${escapeHtml(opts.disputeDate)} against a payment associated with your Pilot account.`)}
    ${bodyText(`Under our Terms of Service (Section 4.2) and your account agreement, while a chargeback or payment dispute is open: your <strong style="color:#fff;">${acct}</strong> account${ref} is frozen, and any pending or approved payout is held and will not be processed.`)}
    ${bodyText(`To resolve this, withdraw the dispute with your bank or card issuer, or reply to this email (support@example.com) with any documentation you believe is relevant. Once the dispute is resolved, we will review the account and any held payout.`)}
    ${ctaButton('Contact support', 'mailto:support@example.com', 'primary')}
    ${bodyText(`Filing a chargeback on a delivered purchase is a material breach of our Terms and may result in termination of accounts and forfeiture of pending payouts.`, { color: '#8f8f8f', size: 13 })}
  `
  return safeSendEmail({
    to,
    replyTo: 'support@example.com',
    subject: 'Your Pilot account has been frozen - payment dispute',
    html: emailShell(content, {
      eyebrow: 'Account frozen',
      title: 'Payment dispute on file.',
      subtitle: 'Your account and pending payouts are on hold while the dispute is open.',
    }),
  })
}

export async function sendChargebackFreezeNoticeEmail(opts: { to: string; name?: string | null }) {
  const name = escapeHtml((opts.name || '').split(' ')[0] || 'there')
  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`A payment dispute (chargeback) was filed against a payment associated with your Pilot account. Your account is now <strong style="color:#fff;">under investigation for a chargeback / fraud dispute.</strong>`)}
    ${noticeCard({
      title: 'While the dispute is open',
      accent: '#DC143C',
      body: `Under our Terms of Service (Section 4.2) and your account agreement, your account is <strong style="color:#fff;">frozen</strong>, and any pending or approved payout is <strong style="color:#fff;">held and will not be processed</strong>.<br><br>While frozen you cannot purchase, add, reset, or activate accounts, complete verification, or request payouts.`,
    })}
    ${bodyText(`To resolve this, <strong style="color:#fff;">withdraw the dispute</strong> with your bank or card issuer, or reply to this email (support@example.com) with any documentation you believe is relevant. Once the dispute is resolved, we will review your account and any held payout.`)}
    ${ctaButton('Contact support', 'mailto:support@example.com', 'primary')}
    ${bodyText(`Filing a chargeback on a delivered purchase is a material breach of our Terms and may result in termination of accounts and forfeiture of pending payouts.`, { color: '#8f8f8f', size: 13 })}
  `
  return safeSendEmail({
    to: opts.to,
    replyTo: 'support@example.com',
    subject: 'Your Pilot account has been frozen - payment dispute',
    html: emailShell(content, {
      eyebrow: 'Account frozen',
      title: 'Account frozen.',
      subtitle: 'A payment dispute is open on your account.',
    }),
  })
}

export async function sendAccountUnderReviewEmail(
  { to, name }: { to: string; name?: string | null },
): Promise<{ success: boolean; error?: string }> {
  const escapedName = escapeHtml(name || 'there')
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`As part of a routine compliance review, we've identified some discrepancies on your account, so we've temporarily restricted it while our team takes a closer look.`)}
    ${bodyText(`While the review is underway, you won't be able to trade, purchase new accounts, or request payouts. Your account and any progress remain safe — this is a temporary hold, not a closure.`)}
    ${bodyText(`If you believe this is a mistake, just reply to this email or reach us at <a href="mailto:support@example.com" style="color:#DC143C; text-decoration:none;">support@example.com</a> and our team will help get it resolved.`)}
    ${ctaButton('Contact support', 'mailto:support@example.com', 'primary')}
    ${bodyText(`Thanks for your patience while we complete the review.`, { color: '#8f8f8f', size: 13 })}
  `
  return safeSendEmail({
    to,
    replyTo: 'support@example.com',
    subject: 'Your Pilot account is under review',
    html: emailShell(content, {
      eyebrow: 'Account under review',
      title: 'Your account is under review.',
      subtitle: 'A temporary hold while our compliance team takes a closer look.',
    }),
  })
}

export async function sendPasswordResetEmail(to: string, name: string, resetToken: string) {
  const escapedName = escapeHtml(name)
  const resetUrl = `${APP_URL}/reset-password?token=${resetToken}`

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We got a password reset request for your Pilot account. Click below to choose a new one.`)}
    ${ctaButton('Reset password', resetUrl, 'primary')}
    ${bodyText(`Link expires in 1 hour. If you didn't ask for this, ignore this email — your password stays the same.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    ${bodyText(`Or copy this link: <span style="color:#777; font-family:'SF Mono',Monaco,Consolas,monospace; font-size:11px; word-break:break-all;">${resetUrl}</span>`, { color: '#666', size: 12, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Reset your Pilot password',
    html: emailShell(content, {
      eyebrow: 'Password reset',
      title: 'Pick a new password.',
      subtitle: 'Click the link below — expires in 1 hour.',
    }),
  })
}

export async function sendGuestCheckoutWelcomeEmail(input: {
  to: string
  name: string
  setPasswordToken: string
  productName: string
  amountUsd: number
  orderId: string
}) {
  const name = escapeHtml(input.name)
  const productName = escapeHtml(input.productName)
  const setPasswordUrl = `${APP_URL}/set-password?token=${input.setPasswordToken}`
  const loginUrl = `${APP_URL}/login`
  const amountFormatted = `$${input.amountUsd.toFixed(2)}`

  const content = `
    ${bodyText(`Hey ${escapeHtml(name)},`)}
    ${bodyText(`Payment went through. Here's your receipt:`)}
    ${statTable({ eyebrow: 'Order summary', rows: [
      { label: 'Product', value: productName },
      { label: 'Amount', value: amountFormatted, valueMono: true },
      { label: 'Order ID', value: escapeHtml(input.orderId), valueMono: true },
    ]})}
    ${bodyText(`We created an account for you using <strong style="color:#fff;">${escapeHtml(input.to)}</strong>. Set a password to finish up — KYC and trading-platform login need your full profile.`)}
    ${ctaButton('Set your password', setPasswordUrl, 'primary')}
    ${ctaButton('Or get a magic login link', loginUrl, 'secondary')}
    ${bodyText(`Set-password link expires in 7 days. Or paste this URL: <span style="color:#777;font-family:'SF Mono',Monaco,Consolas,monospace;font-size:11px;word-break:break-all;">${setPasswordUrl}</span>`, { color: '#666', size: 12, align: 'center' })}
  `
  return safeSendEmail({
    to: input.to,
    subject: `Welcome — your Pilot account is ready, ${input.name}`,
    html: emailShell(content, {
      eyebrow: 'Account created',
      title: 'You’re in.',
      subtitle: 'Receipt + next steps below.',
    }),
  })
}

export async function sendGrantedAccountWelcomeEmail(input: {
  to: string
  name: string
  setPasswordToken: string
  accountType: 'evaluation' | 'funded'
  accountSize: number

  accountStyle?: 'track' | 'street'

  billingStyle?: 'standard' | 'activation' | 'instant'
}) {
  const name = escapeHtml(input.name || 'there')
  const setPasswordUrl = `${APP_URL}/set-password?token=${input.setPasswordToken}`
  const loginUrl = `${APP_URL}/login`
  const sizeFormatted = `$${input.accountSize.toLocaleString()}`

  const brand = input.accountStyle === 'street'
    ? (input.billingStyle === 'instant' ? 'Diesel' : 'Electric')
    : 'Gas'
  const baseType = input.accountType === 'funded' ? 'Funded' : 'Evaluation'
  const typeLabel = `${brand} ${baseType}`

  const content = `
    ${bodyText(`Hey ${escapeHtml(name)},`)}
    ${bodyText(`A Pilot admin granted you a <strong style="color:#fff;">${sizeFormatted} ${typeLabel}</strong> account. Set a password to activate it — we'll provision the trading account as soon as you submit.`)}
    ${statTable({ eyebrow: 'Account details', rows: [
      { label: 'Account size', value: sizeFormatted, valueMono: true },
      { label: 'Account type', value: typeLabel },
      { label: 'Email', value: escapeHtml(input.to), valueMono: true },
    ]})}
    ${ctaButton('Set your password', setPasswordUrl, 'primary')}
    ${ctaButton('Or get a magic login link', loginUrl, 'secondary')}
    ${bodyText(`Set-password link expires in 7 days. Or paste this URL: <span style="color:#777;font-family:'SF Mono',Monaco,Consolas,monospace;font-size:11px;word-break:break-all;">${setPasswordUrl}</span>`, { color: '#666', size: 12, align: 'center' })}
  `
  return safeSendEmail({
    to: input.to,
    subject: `Your Pilot ${typeLabel} account is ready — set your password`,
    html: emailShell(content, {
      eyebrow: 'Account granted',
      title: `Your ${typeLabel.toLowerCase()} account is waiting.`,
      subtitle: `An admin set you up with a ${sizeFormatted} ${typeLabel.toLowerCase()} account. One more step to log in.`,
    }),
  })
}

export async function sendEarlySubmitCompEmail(input: {
  to: string
  name: string

  setPasswordToken: string | null
}) {
  const name = escapeHtml(input.name || 'there')
  const setPasswordUrl = input.setPasswordToken
    ? `${APP_URL}/set-password?token=${input.setPasswordToken}`
    : null
  const dashboardUrl = `${APP_URL}/dashboard`
  const loginUrl = `${APP_URL}/login`

  const content = `
    ${bodyText(`Hey ${escapeHtml(name)},`)}
    ${bodyText(`We noticed your recent payout request came in just under our day-count threshold. We've since tightened the submission flow so it's harder to run into the same friction going forward.`)}
    ${bodyText(`To get you back trading: we've set you up with a <strong style="color:#fff;">free $50,000 evaluation account</strong> — no charge, on us. Your existing account is unaffected; this is in addition.`)}
    ${statTable({ eyebrow: 'Your free account', rows: [
      { label: 'Account size', value: '$50,000', valueMono: true },
      { label: 'Account type', value: 'Evaluation' },
      { label: 'Cost to you', value: '$0', valueMono: true },
    ]})}
    ${setPasswordUrl
      ? ctaButton('Set your password to claim', setPasswordUrl, 'primary')
      : ctaButton('Open your dashboard', dashboardUrl, 'primary')}
    ${setPasswordUrl
      ? ctaButton('Or get a magic login link', loginUrl, 'secondary')
      : ''}
    ${bodyText(`Same rules apply: 5.5% profit target, trailing drawdown is the only loss-limit rule, no overnight or weekend holds (flat by session close). 8 trading days / 6 winning days minimum before you can request a payout.`, { color: '#8f8f8f', size: 12, align: 'center' })}
    ${setPasswordUrl
      ? bodyText(`Set-password link expires in 7 days. Or paste this URL: <span style="color:#777;font-family:'SF Mono',Monaco,Consolas,monospace;font-size:11px;word-break:break-all;">${setPasswordUrl}</span>`, { color: '#666', size: 12, align: 'center' })
      : ''}
  `
  return safeSendEmail({
    to: input.to,
    subject: 'A free $50K evaluation, on us',
    html: emailShell(content, {
      eyebrow: 'Goodwill comp',
      title: `Here's a free $50K eval.`,
      subtitle: `A small gesture for the friction on your last payout request.`,
    }),
  })
}

export async function sendMagicLinkLoginEmail(input: {
  to: string
  name: string
  token: string
  source: 'magic_link' | 'ai_pipeline'
}) {
  const name = escapeHtml(input.name)
  const loginUrl = `${APP_URL}/api/auth/magic-link/consume?token=${input.token}`
  const sourceLine = input.source === 'ai_pipeline'
    ? 'A support request mentioned you couldn\'t log in. Use this one-time link to sign in:'
    : 'You requested a sign-in link. Click below to log in:'

  const content = `
    ${bodyText(`Hey ${escapeHtml(name)},`)}
    ${bodyText(sourceLine)}
    ${ctaButton('Sign in to Pilot', loginUrl, 'primary')}
    ${bodyText(`Expires in 15 minutes. Single-use. If you didn't request this, ignore the email.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    ${bodyText(`Or paste this URL: <span style="color:#777;font-family:'SF Mono',Monaco,Consolas,monospace;font-size:11px;word-break:break-all;">${loginUrl}</span>`, { color: '#666', size: 12, align: 'center' })}
  `
  return safeSendEmail({
    to: input.to,
    subject: 'Your Pilot sign-in link',
    html: emailShell(content, {
      eyebrow: 'Sign in',
      title: 'One-tap login.',
      subtitle: 'Use the link below — expires in 15 minutes, single use.',
    }),
  })
}

function getAccountConfig(accountSize: number) {
  const r = ACCOUNT_RULES[accountSize as keyof typeof ACCOUNT_RULES] || ACCOUNT_RULES[50000]
  return { profitTarget: r.profitTarget, maxDrawdown: r.maxDrawdown }
}

export async function sendAccountCreatedEmail(
  to: string,
  name: string,
  accountId: string,
  tradingEmail?: string,
  tradingPassword?: string,
  accountSize: number = 50000,
  accountStyle?: 'track' | 'street'
) {
  const escapedName = escapeHtml(name)
  const config = getAccountConfig(accountSize)
  const sizeLabel = accountSize % 1000 === 0 ? `$${Math.round(accountSize / 1000)}K` : `$${accountSize.toLocaleString()}`

  const isElectric = accountStyle === 'street'
  const styleWord = isElectric ? ' Electric' : ''

  const credItems: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'Account ID', value: accountId, mono: true },
    { label: 'Login email', value: tradingEmail || to, mono: true },
  ]
  if (tradingPassword) {
    credItems.push({ label: 'Password', value: tradingPassword, mono: true })
  }

  const content = `
    <p style="margin: 0 0 22px 0; font-size: 16px; line-height: 1.65; color: #d0d0d0;">
      ${escapedName ? `Hey ${escapedName},` : 'Hey,'}
    </p>
    <p style="margin: 0 0 18px 0; font-size: 16px; line-height: 1.65; color: #d0d0d0;">
      Your <strong style="color: #ffffff;">${sizeLabel}${styleWord}</strong> evaluation is live. Below are the credentials you'll need to log in.
    </p>

    ${credentialsCard({ items: credItems })}

    ${!tradingPassword ? `
    <p style="margin: 0 0 18px 0; padding: 12px 14px; border-radius: 6px; background-color: rgba(239,68,68,0.08); border: 1px solid rgba(239,68,68,0.25); color: #f87171; font-size: 13px;">
      Password not on file — check your original welcome email or hit Support.
    </p>` : ''}

    ${noticeCard({
      title: 'STEP 0 — Sign the dxFeed market-data agreement',
      body: `Before charts and order entry show real prices, open <strong style="color:#fbbf24;">DeepCharts</strong>, log in with the credentials above, and sign the dxFeed market-data agreement when prompted. Without it, every platform (DeepCharts, Deepdom, Quantower, ATAS) shows frozen data. <strong style="color:#fbbf24;">One-time step.</strong>`,
    })}

    <p style="margin: 26px 0 4px 0; font-size: 14px; color: #b8b8b8; line-height: 1.65;">
      Once you're agreement-signed, open the platform:
    </p>
    ${ctaButton('Open DeepCharts', process.env.DEEPCHARTS_LOGIN_URL || APP_URL, 'primary')}
    ${ctaButton('Go to Dashboard', `${APP_URL}/dashboard/accounts`, 'secondary')}

    <p style="margin: 22px 0 0 0; font-size: 13px; line-height: 1.7; color: #8f8f8f; text-align: center;">
      Prefer Quantower, ATAS, or another platform? Same dxFeed credentials work — connect via Volumetrica.
      Want L2 depth? Add <a href="${APP_URL}/dashboard/upgrades" style="color: #DC143C; text-decoration: none;">Deepdom</a> from Upgrades.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 28px 0 0 0; border-top: 1px solid #1e1e1e; padding-top: 22px;">
      <tr>
        <td style="padding: 0 0 10px 0; font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #8f8f8f;">
          Your evaluation rules
        </td>
      </tr>
      <tr>
        <td>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="padding: 10px 0; color: #b8b8b8; font-size: 14px;">Profit target</td>
              <td style="padding: 10px 0; text-align: right; color: #ffffff; font-size: 14px; font-weight: 700; font-family: 'SF Mono', Monaco, Consolas, monospace;">$${config.profitTarget.toLocaleString()}</td>
            </tr>
            <tr>
              <td style="padding: 10px 0; color: #b8b8b8; font-size: 14px;">${isElectric ? 'End-of-day drawdown' : 'Trailing drawdown'}</td>
              <td style="padding: 10px 0; text-align: right; color: #ffffff; font-size: 14px; font-weight: 700; font-family: 'SF Mono', Monaco, Consolas, monospace;">$${config.maxDrawdown.toLocaleString()}</td>
            </tr>
            <tr>
              <td style="padding: 10px 0; color: #b8b8b8; font-size: 14px;">Min trading days</td>
              <td style="padding: 10px 0; text-align: right; color: #ffffff; font-size: 14px; font-weight: 700;">None</td>
            </tr>
            <tr>
              <td style="padding: 10px 0; color: #b8b8b8; font-size: 14px;">Overnight + weekend holds</td>
              <td style="padding: 10px 0; text-align: right; color: #ffffff; font-size: 14px; font-weight: 700;">Not allowed — flat by session close</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${isElectric ? noticeCard({
      title: 'Electric — what changes once you’re funded',
      body: `The evaluation above already runs on <strong style="color:#fff;">end-of-day trailing drawdown</strong> — the floor trails your highest end-of-session balance, moving up only at session close, never intraday (falling below it at any time fails the account). Once you pass and get funded, this <strong style="color:#fbbf24;">Electric</strong> account keeps end-of-day trailing drawdown and adds a <strong style="color:#fff;">30% single-winning-day consistency</strong> rule on payouts. Full Electric rules are on your <a href="${APP_URL}/rules" style="color:#fbbf24; text-decoration:none;">rules page</a>.`,
    }) : ''}

    <p style="margin: 28px 0 0 0; font-size: 14px; line-height: 1.7; color: #b8b8b8;">
      Good luck.<br>
      <span style="color: #777777; font-size: 13px;">— The Pilot team</span>
    </p>
  `

  return safeSendEmail({
    to,
    subject: `Your ${sizeLabel}${styleWord} evaluation is live`,
    html: emailShell(content, {
      eyebrow: isElectric ? 'Electric · Account ready' : 'Account ready',
      title: 'You’re in.',
      subtitle: `Your ${sizeLabel}${styleWord} evaluation account is provisioned and waiting for you.`,
    }),
  })
}

export async function sendAccountResetEmail(opts: {
  to: string
  name: string
  accountId: string
  accountSize: number
  amountUsd: number
  refId: string

  provider?: EmailProvider | string | null
}) {
  const platform = platformContext(opts.provider)
  const escapedName = escapeHtml(opts.name)
  const sizeLabel = opts.accountSize % 1000 === 0
    ? `$${Math.round(opts.accountSize / 1000)}K`
    : `$${opts.accountSize.toLocaleString()}`
  const amountFormatted = `$${opts.amountUsd.toFixed(2)}`

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your <strong style="color:#fff;">${sizeLabel}</strong> evaluation is reset. Balance, drawdown, and trading days are back to day one — keep your existing login.`)}
    ${statTable({ eyebrow: 'Reset receipt', rows: [
      { label: 'Account', value: escapeHtml(opts.accountId), valueMono: true },
      { label: 'Amount', value: amountFormatted, valueMono: true },
      { label: 'Reference', value: escapeHtml(opts.refId), valueMono: true },
    ]})}
    ${ctaButton(platform.ctaLabel, platform.ctaUrl, 'primary')}
    ${ctaButton('Go to Dashboard', `${APP_URL}/dashboard/accounts`, 'secondary')}
    ${bodyText(`Same rules, same target. You've got this.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `

  return safeSendEmail({
    to: opts.to,
    subject: `Your ${sizeLabel} evaluation is reset`,
    html: emailShell(content, {
      eyebrow: 'Reset complete',
      title: 'Back to day one.',
      subtitle: `Your ${sizeLabel} evaluation is ready to trade again.`,
    }),
  })
}

export async function sendEvaluationPassedEmail(
  to: string,
  name: string,
  accountId: string,
  provider?: EmailProvider | string | null,

  accountCreatedAt?: string | null,

  accountSize?: number | null,

  generation?: Generation,

  accountStyle?: 'track' | 'street' | null,
) {
  const rawName = name
  name = escapeHtml(name)
  const certImageUrl = `${APP_URL}/cert-template.jpg`
  const certUrl = `${APP_URL}/certificate?id=${encodeURIComponent(accountId)}`
  const platform = platformContext(provider)
  const splitLabel = profitSplitLabel(accountCreatedAt)

  const payoutRangeLabel = `$500–$${accountMaxPayoutGross(accountSize, accountCreatedAt, generation).toLocaleString()}`

  const isStreet = (accountStyle || '').toLowerCase() === 'street'
  const passedRules = getAccountRules(accountSize ?? 50000, isStreet ? 'street' : 'track')
  const fundedContracts = passedRules.fundedContracts
  const consistencyPct = isStreet ? passedRules.fundedConsistencyPct : null

  const content = `
    ${bodyText(`${name}, you just earned this:`)}
    <div style="margin: 8px 0 24px 0; text-align: center;">
      <img src="${certImageUrl}" alt="Funded Trader Certificate — ${name}" style="width: 100%; max-width: 540px; border-radius: 10px; border: 1px solid #1e1e1e; display: inline-block;" />
      <p style="margin: 14px 0 0 0; color: #777777; font-size: 13px; font-family: ${EMAIL_FONT};">PDF attached. Share-link below.</p>
    </div>
    ${ctaButton('View & share your certificate', certUrl, 'primary')}
    ${bodyText(`Your funded account is being provisioned. We'll email you the moment it's live (usually within minutes). ${platform.loginHint}`, { color: '#b8b8b8', size: 15 })}
    ${statTable({ eyebrow: 'Funded account rules', rows: [
      { label: 'Trading days', value: '8 min per cycle' },
      { label: 'Winning days', value: '6 @ $130+ profit' },
      { label: isStreet ? 'End-of-day drawdown' : 'Trailing drawdown', value: 'Scales by size' },
      { label: 'Contract limit', value: `${fundedContracts} mini / ${fundedContracts * 10} micro`, valueMono: true },
      ...(isStreet && typeof consistencyPct === 'number'
        ? [{ label: 'Payout consistency', value: `${consistencyPct}% (auto-deny)`, valueColor: '#ef4444' }]
        : []),
      { label: 'Overnight + weekend holds', value: 'Not allowed', valueColor: '#ef4444' },
      { label: 'Payout per cycle', value: payoutRangeLabel, valueMono: true },
      { label: 'Profit split', value: splitLabel },
    ]})}
    ${ctaButton('Go to dashboard', `${APP_URL}/dashboard`, 'secondary')}
  `

  const attachments = await tryAttachCertificate(rawName, accountId)

  return safeSendEmail({
    to,
    subject: `You passed. ${name}, the funded floor is yours.`,
    html: emailShell(content, {
      eyebrow: 'Evaluation passed',
      title: 'You crushed it.',
      subtitle: `Account ${accountId} cleared. Funded provisioning starts now.`,
    }),
    attachments,
  })
}

export interface FailedEvalResetOffer {
  accountLocalId: string
  accountSize: number
  billingStyle: string

  resetEligibleUntil: string | null

  accountStyle?: 'track' | 'street' | string | null

  accountType?: 'evaluation' | 'funded' | string | null

  splitBasisAt?: string | null
  createdAt?: string | null
}

export async function sendEvaluationFailedEmail(
  to: string,
  name: string,
  accountId: string,
  reason: string,
  offer?: FailedEvalResetOffer,
  provider?: EmailProvider | string | null,
) {
  name = escapeHtml(name)
  reason = escapeHtml(reason)

  void platformContext(provider)

  const isFunded = (offer?.accountType || '').toLowerCase() === 'funded'
  const { getResetPriceUsd, RESET_DISCOUNT_RATE } = await import('./stripe')
  const resetPctOff = Math.round(RESET_DISCOUNT_RATE * 100)

  const legacyBlocked = offer
    ? isLegacyAccount(offer.splitBasisAt ?? offer.createdAt)
    : false

  const resetPrice = offer
    ? getResetPriceUsd(offer.accountSize, offer.billingStyle, offer.accountType, offer.accountStyle)
    : null
  let resetBlock = ''
  if (offer?.resetEligibleUntil && !legacyBlocked && resetPrice != null) {
    const deadline = new Date(offer.resetEligibleUntil).toLocaleString('en-US', {
      month: 'long', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit',
      timeZoneName: 'short',
    })
    const resetUrl = `${APP_URL}/dashboard/accounts/${encodeURIComponent(offer.accountLocalId)}/reset`
    const cardTitle = isFunded
      ? `$${resetPrice.toFixed(0)} FUNDED RESET - EXPIRES ` + deadline.toUpperCase()
      : `${resetPctOff}% OFF RESET - EXPIRES ` + deadline.toUpperCase()
    const cardBody = isFunded
      ? `Reactivate this funded account back to its starting balance and rules. Same account, no new setup, a <strong style="color:#fff;">$${resetPrice.toFixed(2)}</strong> funded reset. After the deadline, this offer expires.`
      : `Reset this evaluation back to its starting balance and rules. Same account, no new setup, <strong style="color:#fff;">$${resetPrice.toFixed(2)}</strong> (${resetPctOff}% off original). After the deadline, you'd need to buy a fresh eval at full price.`
    const ctaLabel = isFunded
      ? `Reactivate for $${resetPrice.toFixed(2)} →`
      : `Reset for $${resetPrice.toFixed(2)} →`
    resetBlock = `
      ${noticeCard({
        title: cardTitle,
        accent: '#DC143C',
        body: cardBody,
      })}
      ${ctaButton(ctaLabel, resetUrl, 'primary')}
    `
  }

  const fallbackCta = isFunded
    ? ctaButton('Go to your dashboard', `${APP_URL}/dashboard`, 'primary')
    : ctaButton('Start a new evaluation', `${APP_URL}/accounts`, 'primary')
  const secondaryCta = isFunded
    ? ctaButton('Go to your dashboard', `${APP_URL}/dashboard`, 'secondary')
    : ctaButton('Or start a fresh evaluation', `${APP_URL}/accounts`, 'secondary')

  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`Your ${isFunded ? 'funded account' : 'evaluation'} closed due to a rule breach. Specifically:`)}
    ${noticeCard({
      title: 'Closure reason',
      accent: '#ef4444',
      body: `<strong style="color:#fff;">${reason}</strong><br><span style="color:#777; font-family:'SF Mono',Monaco,Consolas,monospace; font-size:12px;">${accountId}</span>`,
    })}
    ${resetBlock}
    ${bodyText(`Plenty of profitable traders don't pass on their first run. Review the trades, tighten the plan, come back stronger.`, { color: '#b8b8b8' })}
    ${!resetBlock ? fallbackCta : secondaryCta}
  `

  return safeSendEmail({
    to,
    subject: resetBlock
      ? (isFunded ? `Funded account ended - $${(resetPrice ?? 0).toFixed(0)} reset (72h)` : `Eval ended - ${resetPctOff}% off reset (72h)`)
      : `${isFunded ? 'Funded account' : 'Eval'} ended - try again`,
    html: emailShell(content, {
      eyebrow: isFunded ? 'Funded account ended' : 'Evaluation ended',
      title: 'Not this time.',
      subtitle: resetBlock
        ? (isFunded
          ? `You have 72 hours to reactivate via the $${(resetPrice ?? 0).toFixed(0)} funded reset - see below.`
          : `You have 72 hours to reset at ${resetPctOff}% off - see below.`)
        : 'You can start fresh whenever you’re ready.',
    }),
  })
}

export async function sendEvaluationExpiredEmail(
  to: string,
  name: string,
  accountId: string,
  opts: {
    accountSize?: number | null

    accountStyle?: string | null

    billingStyle?: string | null

    lifespanDays?: number
    provider?: EmailProvider | string | null
  } = {},
) {
  const escapedName = escapeHtml(name || 'there')
  const days = opts.lifespanDays ?? 25
  const sizeLabel = opts.accountSize && opts.accountSize % 1000 === 0
    ? `$${Math.round(opts.accountSize / 1000)}K`
    : opts.accountSize
      ? `$${Number(opts.accountSize).toLocaleString()}`
      : ''

  const brand = opts.accountStyle === 'street'
    ? ((opts.billingStyle || '').toLowerCase() === 'instant' ? 'Diesel' : 'Electric')
    : 'Gas'
  const accountLabel = [sizeLabel, brand, 'Evaluation'].filter(Boolean).join(' ')

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your <strong style="color:#fff;">${accountLabel}</strong> reached the end of its ${days}-day evaluation window without hitting the profit target, so the account has been deactivated.`)}
    ${noticeCard({
      title: 'What this means',
      accent: '#f59e0b',
      body: `This is the standard ${days}-day evaluation lifespan — <strong style="color:#fff;">not a rule breach</strong>. Nothing on your record; the account simply timed out.<br><span style="color:#777; font-family:'SF Mono',Monaco,Consolas,monospace; font-size:12px;">${escapeHtml(accountId)}</span>`,
    })}
    ${bodyText(`Ready for another run? A fresh evaluation starts a brand-new ${days}-day clock with a clean balance and drawdown.`, { color: '#b8b8b8' })}
    ${ctaButton('Start a new evaluation', `${APP_URL}/accounts`, 'primary')}
    ${ctaButton('Go to your dashboard', `${APP_URL}/dashboard`, 'secondary')}
  `

  return safeSendEmail({
    to,
    subject: `Eval expired — the ${days}-day window closed`,
    html: emailShell(content, {
      eyebrow: 'Evaluation expired',
      title: 'Time ran out.',
      subtitle: `Your ${days}-day evaluation window closed. Start fresh whenever you’re ready.`,
    }),
  })
}

export async function sendPayoutRequestedEmail(
  to: string,
  name: string,
  paymentTerms: PayoutPaymentAmounts,
  payoutId: string,
) {
  const escapedName = escapeHtml(name)
  const {
    grossAmount,
    sharePctLabel,
    grossLabel,
    netLabel,
  } = payoutEmailAmounts(paymentTerms)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We've got your payout request. Once approved, payouts process in up to 14 business days (typically much faster).`)}
    ${statTable({ eyebrow: 'Request details', rows: [
      { label: 'Gross requested', value: `$${grossLabel}`, valueMono: true },
      { label: `Your take (${sharePctLabel}%)`, value: `$${netLabel}`, valueColor: '#10b981', valueMono: true },
      { label: 'Reference', value: payoutId, valueMono: true },
    ]})}
    ${noticeCard({
      title: 'Account reset',
      accent: '#3b82f6',
      body: `Your trading days and winning days have been cleared so you can start a fresh cycle immediately. Keep trading.`,
    })}
    ${ctaButton('View payout status', `${APP_URL}/dashboard/payouts`, 'primary')}
    ${bodyText(`We'll email you when the automated checks reach a conclusive decision.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `Payout request received — $${grossLabel}`,
    html: emailShell(content, {
      eyebrow: 'Payout requested',
      title: 'We’ve got your request.',
      subtitle: `$${grossAmount.toLocaleString()} submitted for automated checks.`,
    }),
  })
}

export async function sendPayoutUnderReviewEmail(
  to: string,
  name: string,
  amount: number,
  payoutId: string,
) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Quick update: your <strong style="color:#fff;">$${amount.toLocaleString()}</strong> payout is completing automated evidence and identity checks.`)}
    ${statTable({ eyebrow: 'Automated checks', rows: [
      { label: 'Gross requested', value: `$${amount.toLocaleString()}`, valueMono: true },
      { label: 'Reference', value: payoutId, valueMono: true },
    ]})}
    ${noticeCard({
      title: 'What happens next',
      accent: '#3b82f6',
      body: `The evaluator retries incomplete provider evidence automatically. If identity verification is required, your dashboard will show the exact action. You can follow progress on the payout tracker anytime.`,
    })}
    ${ctaButton('View payout status', `${APP_URL}/dashboard?tab=payouts`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Payout automated checks — $${amount.toLocaleString()}`,
    html: emailShell(content, {
      eyebrow: 'Automated checks',
      title: 'Your payout checks are processing.',
      subtitle: `$${amount.toLocaleString()} remains pending while evidence completes.`,
    }),
  })
}

export async function sendPayoutProcessingEmail(
  to: string,
  name: string,
  paymentTerms: PayoutPaymentAmounts,
  payoutId: string,
) {
  const escapedName = escapeHtml(name)
  const { sharePctLabel, grossLabel, netLabel } =
    payoutEmailAmounts(paymentTerms)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your payout is now processing — the transfer is on its way to your bank. Funds typically land quickly and always within our stated window.`)}
    ${statTable({ eyebrow: 'Processing', rows: [
      { label: 'Gross approved', value: `$${grossLabel}`, valueMono: true },
      { label: `Your take (${sharePctLabel}%)`, value: `$${netLabel}`, valueColor: '#10b981', valueMono: true },
      { label: 'Reference', value: payoutId, valueMono: true },
    ]})}
    ${ctaButton('Track your payout', `${APP_URL}/dashboard?tab=payouts`, 'primary')}
    ${bodyText(`We'll email you the moment it's sent.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `Payout processing — $${netLabel} on the way`,
    html: emailShell(content, {
      eyebrow: 'Processing',
      title: 'On its way.',
      subtitle: `$${netLabel} is being sent to your bank.`,
    }),
  })
}

export async function sendPayoutApprovedEmail(
  to: string,
  name: string,
  paymentTerms: PayoutPaymentAmounts,

  customMessage?: string | null,

  cert?: {
    verificationToken: string
    payoutDisplayId: string
    local?: { amount: number; currency: string } | null
  } | null,

  idempotencyKey?: string,

  approvalMode: 'automatic_release' | 'external_manual' = 'automatic_release',
) {
  const escapedName = escapeHtml(name)
  const isExternalManual = approvalMode === 'external_manual'
  const {
    grossAmount,
    sharePctLabel,
    grossLabel,
    netLabel,
  } = payoutEmailAmounts(paymentTerms)
  const messageBlock = customMessage
    ? noticeCard({
        title: isExternalManual ? 'Administrator approval note' : 'Automated evaluation note',
        accent: '#10b981',
        body: escapeHtml(customMessage),
      })
    : ''

  let attachments: EmailAttachment[] = []
  let certBlock = ''
  if (cert) {
    const verifyUrl = `${APP_URL}/verify/cert/${encodeURIComponent(cert.verificationToken)}`
    const pdf = await renderPayoutAchievementPdf({
      traderName: name,
      amount: grossAmount,
      payoutId: cert.payoutDisplayId,
      verifyUrl,
      localAmount: cert.local && cert.local.currency.toUpperCase() !== 'USD'
        ? { amount: cert.local.amount, currency: cert.local.currency }
        : undefined,
    })
    if (pdf) {
      attachments = [{ filename: payoutAchievementFilename(name, cert.payoutDisplayId), content: pdf }]
      certBlock = `
        ${bodyText(`Your payout certificate is attached. Every cert carries a unique QR code that links to a public verification page on ${APP_URL.replace(/^https?:\/\//, '')}.`)}
        ${noticeCard({
          title: 'Verification link',
          accent: '#DC143C',
          body: `<a href="${verifyUrl}" style="color:#DC143C; text-decoration:none; font-family:'SF Mono', Monaco, Consolas, monospace; font-size:13px; word-break:break-all;">${verifyUrl}</a>`,
        })}
      `
    }
  }

  const stayingEligibleBlock = noticeCard({
    title: 'Payment details',
    accent: '#DC143C',
    body: `${isExternalManual
      ? 'A Pilot administrator approved this payout for external payment handling. Approval does not mean a bank transfer has been sent.'
      : 'Your automated payout-compliance decision is complete; it is not waiting for a manual sign-off.'} Transfer processing can still pause if identity verification or the selected payment details cannot be validated:<br><br>`
      + `• <strong style="color:#fff;">Domestic (ACH):</strong> incorrect bank or account details, or info that doesn't match your KYC.<br>`
      + `• <strong style="color:#fff;">International (Wise):</strong> the Wise account we send to must be under the same email as the Pilot account the payout was requested from.<br><br>`
      + `If your payment or identity details need attention, email <a href="mailto:support@example.com" style="color:#DC143C;">support@example.com</a>. Full processing terms are in our <a href="${APP_URL}/terms" style="color:#DC143C; text-decoration:underline;">Terms of Service</a>.`,
  })
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(isExternalManual
      ? `Your payout was approved by a Pilot administrator for external payment processing. Please allow up to 14 business days for processing and sending.`
      : `Your payout has cleared the automated compliance evaluation. Please allow up to 14 business days for payment-rail processing and sending.`)}
    ${bodyText(`Most transfers complete before that outside window. ${isExternalManual
      ? 'This manual approval records the payout decision; it does not mean the bank transfer has already been sent.'
      : 'Approval confirms the payout verdict; it does not mean the bank transfer has already been sent.'}`, { color: '#8f8f8f', size: 13 })}
    ${messageBlock}
    ${stayingEligibleBlock}
    ${statTable({ eyebrow: 'Approved payout', rows: [
      { label: 'Gross approved', value: `$${grossLabel}`, valueMono: true },
      { label: `Your take (${sharePctLabel}%)`, value: `$${netLabel}`, valueColor: '#10b981', valueMono: true },
    ]})}
    ${certBlock}
    ${ctaButton('View payout status', `${APP_URL}/dashboard/payouts`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Payout approved — $${netLabel}`,
    html: emailShell(content, {
      eyebrow: 'Payout approved',
      title: 'Approved.',
      subtitle: isExternalManual
        ? 'Manually approved — allow up to 14 business days to be processed and sent.'
        : 'Approved and cleared — allow up to 14 business days to be processed and sent.',
    }),
    attachments,
    idempotencyKey,
  })
}

export async function sendPayoutPaidEmail(
  to: string,
  name: string,
  paymentTerms: PayoutPaymentAmounts,
) {
  const escapedName = escapeHtml(name)
  const { sharePctLabel, grossLabel, netLabel } =
    payoutEmailAmounts(paymentTerms)

  const trustpilotBlock = `
    ${noticeCard({
      title: '⭐ Leave us a review',
      accent: '#00b67a',
      body: `If Pilot's worked out for you, a quick Trustpilot review goes a long way for other traders weighing the firm. Even one sentence helps. <a href="https://example.com/social" style="color:#00b67a; text-decoration:underline;">Leave a review</a>.`,
    })}
    ${ctaButton('Review on Trustpilot', `https://example.com/social`, 'secondary')}
  `
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your payout is on its way. Should land within 1–3 business days depending on the payment method.`)}
    <div style="margin: 20px 0; text-align: center; padding: 28px 24px; background-color: #0e0e0e; border: 1px solid #10b981; border-radius: 12px;">
      <p style="margin: 0 0 4px 0; color: #10b981; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; font-family: ${EMAIL_FONT};">Paid</p>
      <p style="margin: 0; color: #ffffff; font-size: 42px; font-weight: 800; font-family: ${EMAIL_FONT}; line-height: 1;">$${netLabel}</p>
      <p style="margin: 8px 0 0 0; color: #777; font-size: 12px;">Trader take · ${sharePctLabel}% of $${grossLabel} gross</p>
    </div>
    ${ctaButton('Back to dashboard', `${APP_URL}/dashboard`, 'primary')}
    ${trustpilotBlock}
    ${bodyText(`Keep going.`, { color: '#8f8f8f', size: 14, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `Payout sent — $${netLabel} on its way`,
    html: emailShell(content, {
      eyebrow: 'Payout sent',
      title: 'Money’s on the way.',
      subtitle: `$${netLabel} sent. Expect it within 1–3 business days.`,
    }),
  })
}

export async function sendPayoutReopenedEmail(to: string, name: string, amount: number) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Good news — your <strong style="color:#fff;">$${amount.toLocaleString()}</strong> payout request is back in <strong style="color:#fff;">pending</strong> review.`)}
    ${noticeCard({
      title: 'What changed',
      accent: '#22c55e',
      body: 'A team member is taking a closer look at your payout. The prior decision has been set aside while we review your trades again.',
    })}
    ${bodyText(`No action needed from you — we'll email you again as soon as we have an updated decision. If you have context you'd like us to consider, reply to this email.`, { color: '#b8b8b8' })}
    ${ctaButton('Open dashboard', `${APP_URL}/dashboard/payouts`, 'primary')}
    ${ctaButton('Contact support', `mailto:support@example.com`, 'secondary')}
  `
  return safeSendEmail({
    to,
    subject: `Payout under review — $${amount.toLocaleString()}`,
    html: emailShell(content, {
      eyebrow: 'Payout reopened',
      title: 'Taking a closer look.',
      subtitle: 'Your payout is back in the review queue.',
    }),
  })
}

export async function sendPayoutRejectedEmail(
  to: string,
  name: string,
  amount: number,
  reason?: string,
  idempotencyKey?: string,
) {
  const escapedName = escapeHtml(name)
  const safeReason = reason ? escapeHtml(reason) : ''
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your <strong style="color:#fff;">$${amount.toLocaleString()}</strong> payout request was denied. Here's why:`)}
    ${safeReason ? noticeCard({
      title: 'Reason',
      accent: '#ef4444',
      body: safeReason,
    }) : noticeCard({
      title: 'Reason',
      accent: '#ef4444',
      body: 'Eligibility criteria not met. Check the payout rules on your dashboard.',
    })}
    ${bodyText(`You can request again next cycle once you've cleared the rule. If you think this is wrong, hit Support.`, { color: '#b8b8b8' })}
    ${ctaButton('Review payout rules', `${APP_URL}/dashboard/payouts`, 'primary')}
    ${ctaButton('Contact support', `mailto:support@example.com`, 'secondary')}
  `
  return safeSendEmail({
    to,
    subject: `Payout request denied — $${amount.toLocaleString()}`,
    html: emailShell(content, {
      eyebrow: 'Payout denied',
      title: 'Payout denied.',
      subtitle: 'Reason inside. You can request again next cycle.',
    }),
    idempotencyKey,
  })
}

export async function sendPayoutSystemCorrectionEmail(
  to: string,
  name: string,
  amount: number,
  idempotencyKey?: string,
) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We found a legacy Pilot data-record problem on your <strong style="color:#fff;">$${amount.toLocaleString()}</strong> payout request.`)}
    ${noticeCard({
      title: 'What this means',
      accent: '#3b82f6',
      body: 'The original request-time evidence cannot be reconstructed from the account after its payout-cycle reset. This is a Pilot-owned data issue. It is not a trading-rule violation, it is not a payout denial, and no manual compliance sign-off is waiting.',
    })}
    ${bodyText('Your original payout request remains preserved while corrective resolution is processed. We will not represent unavailable evidence as either a pass or a violation.', { color: '#b8b8b8' })}
    ${ctaButton('View payout status', `${APP_URL}/dashboard/payouts`, 'primary')}
    ${ctaButton('Contact support', 'mailto:support@example.com', 'secondary')}
  `
  return safeSendEmail({
    to,
    subject: `Payout record correction — request preserved`,
    html: emailShell(content, {
      eyebrow: 'Payout record correction',
      title: 'Your request is preserved.',
      subtitle: 'A legacy Pilot data issue—not a rule violation or denial.',
    }),
    idempotencyKey,
  })
}

export async function sendPayoutFraudDeniedEmail(input: {
  to: string
  name: string
  amount: number
  provider: EmailProvider | string
  accountReference: string
  payoutId: string

  generation: number
  customerMessage: string
}) {
  if (!Number.isSafeInteger(input.generation) || input.generation < 1) {
    return { success: false, error: 'Confirmed-fraud denial email requires a positive decision generation' }
  }
  const platform = platformContext(input.provider)
  const escapedName = escapeHtml(input.name)
  const accountReference = escapeHtml(input.accountReference || '(unavailable)')
  const customerMessage = escapeHtml(input.customerMessage)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your <strong style="color:#fff;">$${input.amount.toLocaleString()}</strong> payout request for your ${escapeHtml(platform.name)} account was denied after compliance review.`)}
    ${noticeCard({
      title: 'Compliance decision',
      accent: '#ef4444',
      body: customerMessage,
    })}
    <div style="margin: 18px 0; padding: 14px 16px; background:#0e0e0e; border:1px solid #262626; border-radius:10px; color:#9ca3af; font-size:12px; line-height:1.6;">
      Platform: <strong style="color:#e5e7eb;">${escapeHtml(platform.name)}</strong><br>
      Account: <strong style="color:#e5e7eb;">${accountReference}</strong><br>
      Payout reference: <strong style="color:#e5e7eb;">${escapeHtml(input.payoutId)}</strong>
    </div>
    ${bodyText('This request will not be processed. If you believe the decision was made in error, contact Support and include the payout reference above.', { color: '#b8b8b8' })}
    ${ctaButton('Contact support', 'mailto:support@example.com', 'primary')}
    ${ctaButton('Open dashboard', `${APP_URL}/dashboard/payouts`, 'secondary')}
  `

  const idempotencyKey = input.generation === 1
    ? `payout-fraud-denied/${input.payoutId}`
    : `payout-fraud-denied/${input.payoutId}/generation-${input.generation}`
  const message = {
    to: input.to,
    subject: `Payout denied — ${platform.name} account ${input.accountReference}`,
    idempotencyKey,
    html: emailShell(content, {
      eyebrow: 'Payout denied',
      title: 'Payout denied.',
      subtitle: 'Compliance review is complete. This request will not be processed.',
    }),
  }
  const first = await safeSendEmail(message)
  if (first.success) return first

  console.warn("[email] confirmed-fraud denial first attempt failed; retrying once [lib/email.ts:1668]")
  return safeSendEmail(message)
}

export async function sendAdminAffiliatePayoutNotification(
  affiliateName: string,
  affiliateEmail: string,
  amountUsd: number,
  payoutMethod: string,
  payoutEmail: string,
  payoutId: string,
) {
  affiliateName = escapeHtml(affiliateName)
  affiliateEmail = escapeHtml(affiliateEmail)
  payoutMethod = escapeHtml(payoutMethod)
  payoutEmail = escapeHtml(payoutEmail)

  const adminEmail = process.env.AFFILIATE_PAYOUT_ADMIN_EMAIL || 'support@example.com'

  const content = `
    <h2 style="margin: 0 0 20px; color: white; font-size: 24px;">New Affiliate Payout Request</h2>
    <p style="margin: 0 0 20px; line-height: 1.6;">
      An affiliate has submitted a new commission payout request.
    </p>
    <div style="background-color: #1a1a24; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; color: #e5e5e5;">
        <tr><td style="padding: 8px 0; color: #999;">Affiliate:</td><td style="padding: 8px 0; text-align: right;">${affiliateName}</td></tr>
        <tr><td style="padding: 8px 0; color: #999;">Account email:</td><td style="padding: 8px 0; text-align: right;">${affiliateEmail}</td></tr>
        <tr><td style="padding: 8px 0; color: #999;">Amount:</td><td style="padding: 8px 0; text-align: right; color: #22c55e; font-weight: bold;">$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
        <tr><td style="padding: 8px 0; color: #999;">Method:</td><td style="padding: 8px 0; text-align: right;">${payoutMethod}</td></tr>
        <tr><td style="padding: 8px 0; color: #999;">Payout email:</td><td style="padding: 8px 0; text-align: right;">${payoutEmail}</td></tr>
        <tr><td style="padding: 8px 0; color: #999;">Reference:</td><td style="padding: 8px 0; text-align: right; font-family: monospace;">${payoutId}</td></tr>
      </table>
    </div>
    <a href="${APP_URL}/admin" style="display: inline-block; background: linear-gradient(135deg, #dc2626, #991b1b); color: white; padding: 14px 30px; border-radius: 8px; text-decoration: none; font-weight: 600;">
      Review in Admin Panel
    </a>
  `

  return safeSendEmail({
    to: adminEmail,
    subject: `🤝 New Affiliate Payout Request: $${amountUsd.toFixed(2)} from ${affiliateName}`,
    html: baseTemplate(content),
  })
}

export async function sendAffiliatePayoutApprovedEmail(
  to: string,
  name: string,
  amountUsd: number,
  method: string,
) {
  const escapedName = escapeHtml(name)
  const methodLabel = escapeHtml(method.toUpperCase())
  const amountFmt = `$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your affiliate payout was approved. Funds will be sent via ${methodLabel} — you'll get a second email when the transfer goes out.`)}
    ${statTable({ eyebrow: 'Approved commission payout', rows: [
      { label: 'Amount', value: amountFmt, valueColor: '#10b981', valueMono: true },
      { label: 'Method', value: methodLabel },
      { label: 'Status', value: 'Awaiting distribution', valueColor: '#22d3ee' },
    ]})}
    ${ctaButton('View affiliate dashboard', `${APP_URL}/dashboard/affiliate`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Affiliate payout approved — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Affiliate payout approved',
      title: 'Cleared.',
      subtitle: `${amountFmt} approved · ${methodLabel} destination.`,
    }),
  })
}

export async function sendAffiliatePayoutPaidEmail(
  to: string,
  name: string,
  amountUsd: number,
  method: string,
  txnReference?: string,
) {
  const escapedName = escapeHtml(name)
  const methodLabel = escapeHtml(method.toUpperCase())
  const amountFmt = `$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const rows: Array<{ label: string; value: string; valueMono?: boolean; valueColor?: string }> = [
    { label: 'Amount', value: amountFmt, valueColor: '#10b981', valueMono: true },
    { label: 'Method', value: methodLabel },
  ]
  if (txnReference) rows.push({ label: 'Reference', value: escapeHtml(txnReference), valueMono: true })
  rows.push({ label: 'Status', value: 'Paid', valueColor: '#10b981' })

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your affiliate payout is on its way via ${methodLabel}. Funds land in 1–3 business days.`)}
    ${statTable({ eyebrow: 'Payout sent', rows })}
    ${ctaButton('View affiliate dashboard', `${APP_URL}/dashboard/affiliate`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Affiliate payout sent — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Affiliate payout sent',
      title: 'Money’s on the way.',
      subtitle: `${amountFmt} via ${methodLabel}. Keep referring.`,
    }),
  })
}

const AFFILIATE_SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'support@example.invalid'

export async function sendAffiliateBankingEnrollmentEmail(
  to: string,
  name: string,
  owedUsd: number,
  hasBankInfo: boolean,
): Promise<{ success: boolean; error?: string }> {
  const escapedName = escapeHtml(name)
  const owedFmt = `$${owedUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const paymentInfoUrl = `${APP_URL}/dashboard/payment-info`

  if (!hasBankInfo) {
    const content = `
      ${bodyText(`Hey ${escapedName},`)}
      ${bodyText(`We've switched affiliate payouts to <strong style="color:#fff;">automatic</strong> — paid on the <strong style="color:#fff;">1st of every month</strong> via bank transfer (ACH, wire, or Wise). The old payout-request portal is gone; there's nothing to submit anymore.`)}
      ${bodyText(`You're currently owed <strong style="color:#fff;">${owedFmt}</strong> in affiliate commissions. To get paid, we need your banking details on file.`)}
      ${noticeCard({ title: 'Action needed', accent: '#f59e0b', body: `Add your payout banking info before the next 1st-of-month run or your payout will be held until we have it.` })}
      ${ctaButton('Add payout banking info', paymentInfoUrl, 'primary')}
      ${bodyText(`Questions? Reply here or email <a href="mailto:${AFFILIATE_SUPPORT_EMAIL}" style="color:#DC143C; text-decoration:none;">${AFFILIATE_SUPPORT_EMAIL}</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    `
    return safeSendEmail({
      to,
      subject: 'Action needed: add your payout banking info',
      html: emailShell(content, {
        eyebrow: 'Affiliate payouts',
        title: 'Add your banking info.',
        subtitle: `${owedFmt} owed · payouts are now automatic on the 1st.`,
      }),
    })
  }

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Affiliate payouts are now <strong style="color:#fff;">automatic</strong> — paid on the <strong style="color:#fff;">1st of every month</strong> via bank transfer (ACH, wire, or Wise). The old payout-request portal is gone; there's nothing to submit anymore.`)}
    ${bodyText(`Good news: your banking details are already on file, so you're all set. Your current balance of <strong style="color:#fff;">${owedFmt}</strong> goes out on the next 1st.`)}
    ${ctaButton('Review payout info', paymentInfoUrl, 'secondary')}
    ${bodyText(`Questions? Reply here or email <a href="mailto:${AFFILIATE_SUPPORT_EMAIL}" style="color:#DC143C; text-decoration:none;">${AFFILIATE_SUPPORT_EMAIL}</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: "You're set — affiliate payouts are now automatic",
    html: emailShell(content, {
      eyebrow: 'Affiliate payouts',
      title: "You're all set.",
      subtitle: `${owedFmt} lands on the 1st · banking info on file.`,
    }),
  })
}

export async function sendAffiliateTaxFormRequestEmail(
  to: string,
  name: string,
  owedUsd: number,
): Promise<{ success: boolean; error?: string }> {
  const escapedName = escapeHtml(name)
  const owedFmt = `$${owedUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const taxFormUrl = `${APP_URL}/dashboard/tax-form`
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`You're owed <strong style="color:#fff;">${owedFmt}</strong> in affiliate commissions — you've crossed the <strong style="color:#fff;">$2,000</strong> lifetime mark, and before we can release this (and future) payouts the IRS requires a tax form on file.`)}
    ${bodyText(`If you're a <strong style="color:#fff;">US person</strong>, complete and sign a <strong style="color:#fff;">Form W-9</strong>. If you're <strong style="color:#fff;">outside the US</strong>, complete and sign a <strong style="color:#fff;">Form W-8BEN</strong>. Then upload the signed file on your secure page — it takes a minute.`)}
    ${noticeCard({ title: 'Action needed', accent: '#f59e0b', body: `Your ${owedFmt} payout is held until we have your signed tax form. It releases automatically once you upload it.` })}
    ${ctaButton('Upload your tax form', taxFormUrl, 'primary')}
    ${bodyText(`Need the blank forms? <a href="https://www.irs.gov/pub/irs-pdf/fw9.pdf" style="color:#DC143C; text-decoration:none;">Download W-9 (US)</a> &nbsp;·&nbsp; <a href="https://www.irs.gov/pub/irs-pdf/fw8ben.pdf" style="color:#DC143C; text-decoration:none;">Download W-8BEN (non-US)</a>`, { color: '#8f8f8f', size: 13, align: 'center' })}
    ${bodyText(`Questions? Reply here or email <a href="mailto:${AFFILIATE_SUPPORT_EMAIL}" style="color:#DC143C; text-decoration:none;">${AFFILIATE_SUPPORT_EMAIL}</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Action needed: tax form required before your affiliate payout',
    html: emailShell(content, {
      eyebrow: 'Affiliate payouts',
      title: 'We need your tax form.',
      subtitle: `${owedFmt} held · upload a signed W-9 or W-8BEN to release it.`,
    }),
  })
}

export async function sendAffiliateTaxFormReceivedEmail(
  to: string,
  name: string,
  owedUsd: number,
): Promise<{ success: boolean; error?: string }> {
  const escapedName = escapeHtml(name)
  const owedFmt = `$${owedUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Got it — your tax form is on file. Your held balance of <strong style="color:#fff;">${owedFmt}</strong> is released and will be paid on the <strong style="color:#fff;">next 1st-of-month run</strong> (or sooner if we process it manually).`)}
    ${ctaButton('View affiliate dashboard', `${APP_URL}/dashboard/affiliate`, 'secondary')}
    ${bodyText(`Questions? Reply here or email <a href="mailto:${AFFILIATE_SUPPORT_EMAIL}" style="color:#DC143C; text-decoration:none;">${AFFILIATE_SUPPORT_EMAIL}</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Tax form received — your affiliate payout is cleared',
    html: emailShell(content, {
      eyebrow: 'Affiliate payouts',
      title: 'Tax form received.',
      subtitle: `${owedFmt} cleared · pays on the next run.`,
    }),
  })
}

export async function sendAffiliateAutoPayoutSentEmail(
  to: string,
  name: string,
  amountUsd: number,
  method: string,
  last4?: string | null,
): Promise<{ success: boolean; error?: string }> {
  const escapedName = escapeHtml(name)
  const methodLabel = escapeHtml(method.toUpperCase())
  const amountFmt = `$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const destination = last4
    ? `your bank on file (ending ••${escapeHtml(String(last4))})`
    : 'your bank on file'

  const rows: Array<{ label: string; value: string; valueMono?: boolean; valueColor?: string }> = [
    { label: 'Amount', value: amountFmt, valueColor: '#10b981', valueMono: true },
    { label: 'Method', value: methodLabel },
  ]
  if (last4) rows.push({ label: 'Destination', value: `••${escapeHtml(String(last4))}`, valueMono: true })
  rows.push({ label: 'Status', value: 'Sent', valueColor: '#10b981' })

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your automatic affiliate payout of <strong style="color:#fff;">${amountFmt}</strong> was just sent to ${destination} via ${methodLabel}. Funds typically land in 1–3 business days.`)}
    ${statTable({ eyebrow: 'Payout sent', rows })}
    ${ctaButton('View affiliate dashboard', `${APP_URL}/dashboard/affiliate`, 'primary')}
    ${bodyText(`Questions? Reply here or email <a href="mailto:${AFFILIATE_SUPPORT_EMAIL}" style="color:#DC143C; text-decoration:none;">${AFFILIATE_SUPPORT_EMAIL}</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `Affiliate payout sent — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Payout sent',
      title: "Money's on the way.",
      subtitle: `${amountFmt} via ${methodLabel}. Lands in 1–3 business days.`,
    }),
  })
}

export async function sendAffiliateAutoPayoutAdminSummaryEmail(input: {
  runMonth: string
  totalPaidUsd: number
  paid: Array<{ email: string; amountUsd: number; method: string }>
  held: Array<{ email: string; amountUsd: number; reason: string }>
  missingBankInfo: Array<{ email: string; owedUsd: number }>
  taxGated: Array<{ email: string; owedUsd: number }>
}): Promise<{ success: boolean; error?: string }> {
  const recipients = [
    process.env.PAYOUT_AUTO_ACTION_PRIMARY_EMAIL || process.env.ADMIN_EMAIL || 'admin@example.invalid',
    AFFILIATE_SUPPORT_EMAIL,
  ]

  const usd = (n: number) =>
    `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const totalPaidFmt = usd(input.totalPaidUsd)
  const runMonth = escapeHtml(input.runMonth)

  const section = (title: string, accent: string, body: string) => `
    <h3 style="margin: 22px 0 8px; color: white; font-size: 15px; border-left: 3px solid ${accent}; padding-left: 10px;">${escapeHtml(title)}</h3>
    ${body}
  `
  const emptyNote = `<p style="margin: 0 0 14px; color: #64748b; font-size: 13px;">none</p>`

  const paidBody = input.paid.length
    ? statTable({
        rows: input.paid.map(p => ({
          label: `${escapeHtml(p.email)} · ${escapeHtml(p.method.toUpperCase())}`,
          value: usd(p.amountUsd),
          valueColor: '#10b981',
          valueMono: true,
        })),
      })
    : emptyNote

  const heldBody = input.held.length
    ? statTable({
        rows: input.held.map(h => ({
          label: `${escapeHtml(h.email)} — ${escapeHtml(h.reason)}`,
          value: usd(h.amountUsd),
          valueColor: '#f59e0b',
          valueMono: true,
        })),
      })
    : emptyNote

  const missingBody = input.missingBankInfo.length
    ? statTable({
        rows: input.missingBankInfo.map(m => ({
          label: escapeHtml(m.email),
          value: usd(m.owedUsd),
          valueColor: '#ef4444',
          valueMono: true,
        })),
      })
    : emptyNote

  const taxGatedBody = input.taxGated.length
    ? statTable({
        rows: input.taxGated.map(t => ({
          label: escapeHtml(t.email),
          value: usd(t.owedUsd),
          valueColor: '#22d3ee',
          valueMono: true,
        })),
      })
    : emptyNote

  const content = `
    <h2 style="margin: 0 0 8px; color: white; font-size: 22px;">Affiliate auto-payout run — ${runMonth}</h2>
    <p style="margin: 0 0 18px; color: #94a3b8; font-size: 13px; line-height: 1.6;">
      Monthly automatic affiliate-payout summary. <strong style="color:#10b981;">${totalPaidFmt}</strong> paid across <strong>${input.paid.length}</strong> affiliate(s). <strong>${input.held.length}</strong> held for review, <strong>${input.missingBankInfo.length}</strong> missing bank info, <strong>${input.taxGated.length}</strong> tax-gated.
    </p>
    ${section(`Paid (${input.paid.length})`, '#10b981', paidBody)}
    ${section(`Held for review (${input.held.length})`, '#f59e0b', heldBody)}
    ${section(`Missing bank info (${input.missingBankInfo.length})`, '#ef4444', missingBody)}
    ${section(`Tax-gated (${input.taxGated.length})`, '#22d3ee', taxGatedBody)}
    <div style="margin-top: 22px;">
      <a href="${APP_URL}/admin/payouts" style="display: inline-block; background: linear-gradient(135deg, #dc2626, #991b1b); color: white; padding: 12px 26px; border-radius: 6px; text-decoration: none; font-weight: 600;">Open admin payouts →</a>
    </div>
  `

  const delivery = alertDeliveryOpts({
    entityId: `affiliate-auto-payout-${input.runMonth}`,
    tags: [
      { name: 'category', value: 'affiliate_auto_payout_summary' },
      { name: 'run_month', value: input.runMonth },
    ],
  })
  return safeSendEmail({
    to: recipients.join(', '),
    subject: `Affiliate auto-payouts — ${input.runMonth}: ${totalPaidFmt} paid, ${input.held.length} held`,
    ...delivery,
    html: baseTemplate(content),
  })
}

export async function sendAffiliatePayoutRejectedEmail(
  to: string,
  name: string,
  amountUsd: number,
  reason: string,
) {
  const escapedName = escapeHtml(name)
  const reasonEsc = escapeHtml(reason)
  const amountFmt = `$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We couldn't process your ${amountFmt} affiliate payout request. Reason from the team:`)}
    ${noticeCard({ title: 'Reason', accent: '#ef4444', body: reasonEsc })}
    ${bodyText(`Once you've sorted the issue you can submit a new request from your dashboard. If you think this is wrong, reply to this email and we'll take another look.`, { color: '#b8b8b8' })}
    ${ctaButton('Open affiliate dashboard', `${APP_URL}/dashboard/affiliate`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Affiliate payout request denied — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Affiliate payout denied',
      title: 'Held for review.',
      subtitle: 'Reason inside. Resubmit when resolved.',
    }),
  })
}

const PROFESSIONAL_REVIEW_INBOX =
  process.env.PROFESSIONAL_REVIEW_INBOX || 'support@example.com'

export async function sendProfessionalResetToNonProfessionalEmail(input: {
  email: string
  name?: string | null
}): Promise<{ success: boolean }> {
  const firstName = escapeHtml((input.name || '').trim().split(/\s+/)[0] || 'there')
  const content = `
    ${bodyText(`Hi ${firstName},`)}
    ${bodyText(`When you signed the market-data (dxFeed) agreement you selected <strong style="color:#fff;">Professional</strong>. Pilot accounts are <strong style="color:#fff;">non-professional only</strong>, so we have reset that selection for you — there is nothing you need to prove and nothing to pay.`)}
    ${noticeCard({
      title: 'One thing to do',
      accent: '#DC143C',
      body: 'Log back into the trading platform. You will be prompted to sign the standard market-data agreement as Non-Professional, and your data feed activates as soon as you do. Until then your charts will stay blank.',
    })}
    ${noticeCard({
      title: 'Why this happened',
      accent: '#22c55e',
      body: "Almost everyone who selects Professional does so by mistake. If you trade your own money and are not licensed or employed in the industry, Non-Professional is correct for you — and it is the cheaper market-data tier.",
    })}
    ${bodyText(`If you genuinely are a licensed or industry-employed professional trader, reply to this email before you re-sign and we will look at it with you.`, { color: '#b8b8b8' })}
  `
  return safeSendEmail({
    to: input.email,
    subject: 'Log back in to re-activate your market data',
    html: emailShell(content, {
      eyebrow: 'Market data',
      title: 'We reset you to Non-Professional',
      subtitle: 'Log into the platform to re-sign — your feed turns back on right after.',
    }),
    replyTo: PROFESSIONAL_REVIEW_INBOX,
  })
}

export async function sendProfessionalDeclarationEmails(input: {
  userId: string
  email: string
  name?: string | null
  volumetricaUserId?: string | null
}): Promise<{ userEmail: { success: boolean }; supportEmail: { success: boolean } }> {
  const firstName = escapeHtml((input.name || '').trim().split(/\s+/)[0] || 'there')
  const safeEmail = escapeHtml(input.email)
  const safeVolId = escapeHtml(input.volumetricaUserId || '(none)')

  const traderContent = `
    ${bodyText(`Hi ${escapeHtml(firstName)},`)}
    ${bodyText(`You selected <strong style="color:#fff;">Professional</strong> when you signed the market-data (dxFeed) agreement. Before we can activate a professional data subscription, we have to verify your status — so your market-data feed is <strong style="color:#fff;">on hold</strong> for now.`)}
    ${noticeCard({
      title: 'What we need from you',
      accent: '#DC143C',
      body: 'Reply to this email with proof of professional trader status — for example a securities license (Series 3, 7, 57, 63, etc.) or documentation showing you are employed at a registered trading firm, prop desk, fund, brokerage, or other financial institution.',
    })}
    ${noticeCard({
      title: "Not a professional? You're probably not.",
      accent: '#22c55e',
      body: "If you trade your own money and aren't licensed or employed in the industry, you are a NON-professional. Just reply \"not professional\" and we'll switch you back so you can re-sign the standard agreement and start trading right away — usually at a lower market-data cost.",
    })}
    ${bodyText(`Until we hear back and verify, your data subscription stays on hold. Questions? Just reply here.`, { color: '#b8b8b8' })}
  `
  const userEmail = await safeSendEmail({
    to: input.email,
    subject: 'Action needed: verify your professional trader status',
    html: emailShell(traderContent, {
      eyebrow: 'Market data',
      title: 'Verify your professional status',
      subtitle: "You're on hold until we confirm — reply with proof, or tell us you're not professional.",
    }),
    replyTo: PROFESSIONAL_REVIEW_INBOX,
  })

  const supportContent = `
    ${bodyText(`A user declared <strong style="color:#fff;">professional</strong> on the Volumetrica dxFeed agreement (subscription is on PropfirmOnHold). They've been emailed to request proof. The professional flag is NOT set — it stays pending until an admin confirms.`)}
    ${noticeCard({
      title: 'User',
      accent: '#DC143C',
      body: `${escapeHtml((input.name || '').trim() || '(no name)')}<br>${safeEmail}<br><span style="color:#8f8f8f;">Volumetrica user id: ${safeVolId}</span><br><span style="color:#8f8f8f;">Internal id: ${escapeHtml(input.userId)}</span>`,
    })}
    ${noticeCard({
      title: 'How to resolve',
      accent: '#f59e0b',
      body: 'When proof arrives and checks out → Admin → Subscriptions → <strong>confirm</strong> (activates the professional subscription, sets the professional flag). If they are NOT professional (or never respond) → set them <strong>non-professional</strong>, which deactivates the subscription so they re-sign the standard agreement. Either action clears this pending review.',
    })}
    ${ctaButton('Open admin panel', `${APP_URL}/admin`, 'primary')}
  `
  const supportEmail = await safeSendEmail({
    to: PROFESSIONAL_REVIEW_INBOX,
    subject: `[Professional review] ${(input.name || input.email)} declared professional — confirm or reset`,
    html: emailShell(supportContent, {
      eyebrow: 'Professional review',
      title: 'Confirm or reset',
      subtitle: 'A user declared professional — verify proof, then approve or reset to non-professional.',
    }),
    replyTo: input.email,
  })

  return { userEmail, supportEmail }
}

export async function sendAdminPayoutNotification(userName: string, userEmail: string, amount: number, payoutId: string) {
  userName = escapeHtml(userName)
  userEmail = escapeHtml(userEmail)
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com'

  const content = `
    <h2 style="margin: 0 0 20px; color: white; font-size: 24px;">New Payout Request</h2>
    <p style="margin: 0 0 20px; line-height: 1.6;">
      A trader has submitted a new payout request.
    </p>
    <div style="background-color: #1a1a24; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; color: #e5e5e5;">
        <tr>
          <td style="padding: 8px 0; color: #999;">Trader:</td>
          <td style="padding: 8px 0; text-align: right;">${escapeHtml(userName)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #999;">Email:</td>
          <td style="padding: 8px 0; text-align: right;">${userEmail}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #999;">Amount:</td>
          <td style="padding: 8px 0; text-align: right; color: #22c55e; font-weight: bold;">$${amount.toLocaleString()}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #999;">Reference:</td>
          <td style="padding: 8px 0; text-align: right; font-family: monospace;">${payoutId}</td>
        </tr>
      </table>
    </div>
    <a href="${APP_URL}/admin" style="display: inline-block; background: linear-gradient(135deg, #dc2626, #991b1b); color: white; padding: 14px 30px; border-radius: 8px; text-decoration: none; font-weight: 600;">
      Review in Admin Panel
    </a>
  `

  return safeSendEmail({
    to: adminEmail,
    subject: `💰 New Payout Request: $${amount} from ${userName}`,
    html: baseTemplate(content),
  })
}

export type PayoutAutoActionOutcome =
  | 'approved'
  | 'approved_with_warning'
  | 'denied'
  | 'review'

export async function sendAdminPayoutAutoActionEmail(input: {
  outcome: PayoutAutoActionOutcome
  payoutId: string
  amount: number
  traderName: string | null
  traderEmail: string | null
  accountId: string
  provider?: EmailProvider | string | null

  recommendedMessageToTrader: string | null

  violationsSummary: string | null

  conductRationale: string[] | null

  recipients?: string[]

  idempotencyKey?: string
}) {

  const SUPPORT_INBOX = process.env.SUPPORT_EMAIL || 'support@example.invalid'
  const baseRecipients = input.recipients ?? [
    process.env.PAYOUT_AUTO_ACTION_PRIMARY_EMAIL || process.env.ADMIN_EMAIL || 'admin@example.invalid',
    process.env.PAYOUT_AUTO_ACTION_SUPPORT_EMAIL || SUPPORT_INBOX,
  ]
  const recipients = baseRecipients.includes(SUPPORT_INBOX)
    ? baseRecipients
    : [...baseRecipients, SUPPORT_INBOX]

  const verdict = (() => {
    switch (input.outcome) {
      case 'approved':                       return { label: 'APPROVED',                 color: '#22c55e' }
      case 'approved_with_warning':          return { label: 'APPROVED · WARNING',       color: '#84cc16' }
      case 'denied':                         return { label: 'DENIED',                   color: '#ef4444' }
      case 'review':                         return { label: 'ACTION REQUIRED',          color: '#f59e0b' }
    }
  })()

  const traderName = escapeHtml(input.traderName ?? '(unknown)')
  const traderEmail = escapeHtml(input.traderEmail ?? '(unknown)')
  const accountId = escapeHtml(input.accountId)
  const platform = platformContext(input.provider)
  const recommendedMsg = input.recommendedMessageToTrader
    ? escapeHtml(input.recommendedMessageToTrader)
    : '(none — auto-action did not include a message-to-trader)'
  const violationsSummary = input.violationsSummary
    ? escapeHtml(input.violationsSummary)
    : '(none)'
  const rationaleItems = (input.conductRationale ?? [])
    .filter(Boolean)
    .map(r => `<li style="margin: 4px 0; color: #cbd5e1;">${escapeHtml(r)}</li>`)
    .join('')

  const subject = `[Payout ${verdict.label}] $${input.amount.toLocaleString()} — ${input.traderName ?? input.accountId}`

  const content = `
    <h2 style="margin: 0 0 8px; color: white; font-size: 22px;">Payout auto-action: ${verdict.label}</h2>
    <p style="margin: 0 0 18px; color: #94a3b8; font-size: 13px; line-height: 1.6;">
      The AI compliance evaluator auto-processed this payout. The configured review team can audit this decision.
    </p>

    <div style="background-color: #1a1a24; border: 1px solid ${verdict.color}33; border-radius: 8px; padding: 18px; margin: 0 0 18px;">
      <table style="width: 100%; color: #e5e5e5; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #94a3b8;">Verdict:</td>      <td style="padding: 6px 0; text-align: right; color: ${verdict.color}; font-weight: 700;">${verdict.label}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Trader:</td>       <td style="padding: 6px 0; text-align: right;">${traderName}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Email:</td>        <td style="padding: 6px 0; text-align: right;">${traderEmail}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Platform:</td>     <td style="padding: 6px 0; text-align: right;">${escapeHtml(platform.name)}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Account:</td>      <td style="padding: 6px 0; text-align: right; font-family: monospace;">${accountId}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Amount (gross):</td><td style="padding: 6px 0; text-align: right; color: #22c55e; font-weight: 700;">$${input.amount.toLocaleString()}</td></tr>
        <tr><td style="padding: 6px 0; color: #94a3b8;">Payout ID:</td>    <td style="padding: 6px 0; text-align: right; font-family: monospace; font-size: 12px;">${escapeHtml(input.payoutId)}</td></tr>
      </table>
    </div>

    <h3 style="margin: 18px 0 8px; color: white; font-size: 15px;">Message the trader will see</h3>
    <div style="background: #0f172a; border: 1px solid #1e293b; border-radius: 8px; padding: 14px; margin: 0 0 18px; color: #e5e5e5; font-size: 14px; line-height: 1.6; white-space: pre-wrap;">${recommendedMsg}</div>

    <h3 style="margin: 18px 0 8px; color: white; font-size: 15px;">Evaluator violations summary</h3>
    <div style="background: #0f172a; border: 1px solid #1e293b; border-radius: 8px; padding: 14px; margin: 0 0 18px; color: #cbd5e1; font-size: 13px; line-height: 1.6;">${violationsSummary}</div>

    ${rationaleItems ? `
    <h3 style="margin: 18px 0 8px; color: white; font-size: 15px;">Conduct rationale (deterministic)</h3>
    <ul style="margin: 0 0 18px; padding-left: 18px; font-size: 13px; line-height: 1.6;">${rationaleItems}</ul>
    ` : ''}

    <div style="margin-top: 22px;">
      <a href="${APP_URL}/admin/payouts" style="display: inline-block; background: linear-gradient(135deg, #dc2626, #991b1b); color: white; padding: 12px 26px; border-radius: 6px; text-decoration: none; font-weight: 600;">Open admin payouts →</a>
    </div>
  `

  const delivery = alertDeliveryOpts({
    entityId: input.payoutId,
    tags: [
      { name: 'category', value: 'payout_auto_action' },
      { name: 'outcome', value: input.outcome },
    ],
  })
  return safeSendEmail({
    to: recipients.join(', '),
    subject,
    ...delivery,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    html: baseTemplate(content),
  })
}

function payoutDigestMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function payoutDigestStamp(iso: string | null | undefined): string {
  if (!iso) return 'unknown'
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return 'unknown'
  return `${new Intl.DateTimeFormat('en-US', {
    timeZone: PAYOUT_PAYMENT_DIGEST_TIME_ZONE,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at)} PT`
}

function payoutDigestAge(entry: PayoutPaymentDigestEntry): string {
  if (entry.ageBusinessDays == null) return 'unknown — no approval stamp'
  return `${entry.ageBusinessDays} business day${entry.ageBusinessDays === 1 ? '' : 's'}`
}

function payoutDigestDestination(entry: PayoutPaymentDigestEntry): string {
  const destination = entry.destination
  if (destination.type === 'wise') {
    return `
      <tr><td style="padding:5px 8px;color:#94a3b8;">Wise account name</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(destination.accountHolderName)}</td></tr>
      <tr><td style="padding:5px 8px;color:#94a3b8;">Wise login email</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(destination.email)}</td></tr>
      <tr><td style="padding:5px 8px;color:#94a3b8;">Country / currency</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(destination.country)} / ${escapeHtml(destination.currency)}</td></tr>
      ${destination.reference ? `<tr><td style="padding:5px 8px;color:#94a3b8;">Reference</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(destination.reference)}</td></tr>` : ''}
    `
  }
  const address = [
    destination.address.address1,
    destination.address.address2,
    `${destination.address.city}, ${destination.address.state} ${destination.address.postalCode}`,
    destination.address.country,
  ].filter((value): value is string => Boolean(value)).map(escapeHtml).join('<br>')
  return `
    <tr><td style="padding:5px 8px;color:#94a3b8;">Account holder</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(destination.accountHolderName)}</td></tr>
    <tr><td style="padding:5px 8px;color:#94a3b8;">Routing number</td><td style="padding:5px 8px;font-family:monospace;letter-spacing:.06em;">${escapeHtml(destination.routingNumber)}</td></tr>
    <tr><td style="padding:5px 8px;color:#94a3b8;">Account number</td><td style="padding:5px 8px;font-family:monospace;letter-spacing:.06em;">${escapeHtml(destination.accountNumber)}</td></tr>
    ${destination.accountType ? `<tr><td style="padding:5px 8px;color:#94a3b8;">Account type</td><td style="padding:5px 8px;">${escapeHtml(destination.accountType)}</td></tr>` : ''}
    <tr><td style="padding:5px 8px;color:#94a3b8;vertical-align:top;">Address</td><td style="padding:5px 8px;font-family:monospace;">${address}</td></tr>
  `
}

export async function sendPayoutPaymentDigestEmail(input: {
  to: string[]
  pacificDate: string
  previousDayRevenue: {
    pacificDate: string
    amountCents: number
    charges: number
    buyers: number
  }
  entries: PayoutPaymentDigestEntry[]
  blocked: PayoutPaymentDigestBlockedEntry[]
  idempotencyKey: string
}) {
  const grossCents = input.entries.reduce((sum, entry) => sum + entry.grossAmountCents, 0)
  const netCents = input.entries.reduce((sum, entry) => sum + entry.netAmountCents, 0)

  const renderedAt = new Date()
  const overdueCount = input.entries.filter(
    entry => isPayoutPaymentDigestEntryOverdue(entry, renderedAt),
  ).length
  const paymentCards = input.entries.map((entry, index) => {
    const overdue = isPayoutPaymentDigestEntryOverdue(entry, renderedAt)
    const dueText = entry.slaDueAt
      ? `${overdue ? 'was due' : 'pay by'} ${payoutDigestStamp(entry.slaDueAt)}`
      : 'no approval stamp — window unknown'
    return `
    <div style="background:${overdue ? '#1b0f10' : '#0f172a'};border:1px solid ${overdue ? '#7f1d1d' : '#243044'};border-radius:10px;padding:16px;margin:0 0 16px;">
      <div style="font-size:17px;font-weight:700;color:#fff;margin-bottom:10px;">${index + 1}. ${escapeHtml(entry.traderName)} — pay ${payoutDigestMoney(entry.netAmountCents)}${overdue ? ' <span style="display:inline-block;background:#7f1d1d;color:#fecaca;font-size:11px;font-weight:700;letter-spacing:.08em;padding:3px 8px;border-radius:999px;vertical-align:middle;">PAST DUE</span>' : ''}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#e5e7eb;">
        <tr><td style="padding:5px 8px;color:#94a3b8;">Pilot email</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(entry.traderEmail)}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Payout ID</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(entry.payoutId)}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Account / provider</td><td style="padding:5px 8px;font-family:monospace;">${escapeHtml(entry.accountId)} / ${escapeHtml(entry.provider)}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Requested</td><td style="padding:5px 8px;">${escapeHtml(payoutDigestStamp(entry.requestedAt))}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Approved</td><td style="padding:5px 8px;">${escapeHtml(payoutDigestStamp(entry.approvedAt))}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Waiting since approval</td><td style="padding:5px 8px;color:${overdue ? '#fca5a5' : '#e5e7eb'};font-weight:${overdue ? '700' : '400'};">${escapeHtml(payoutDigestAge(entry))} · ${escapeHtml(dueText)}</td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Gross / trader share / NET TO PAY</td><td style="padding:5px 8px;"><span style="color:#cbd5e1;">${payoutDigestMoney(entry.grossAmountCents)} / ${(entry.traderShareBps / 100).toFixed(2)}% / </span><strong style="color:#22c55e;">${payoutDigestMoney(entry.netAmountCents)}</strong></td></tr>
        <tr><td style="padding:5px 8px;color:#94a3b8;">Method</td><td style="padding:5px 8px;font-weight:700;text-transform:uppercase;">${escapeHtml(entry.destination.type)}</td></tr>
        ${payoutDigestDestination(entry)}
      </table>
    </div>
  `
  }).join('')
  const blockedRows = input.blocked.map(entry => `
    <tr>
      <td style="padding:7px;border-bottom:1px solid #3f2b18;font-family:monospace;">${escapeHtml(entry.payoutId)}</td>
      <td style="padding:7px;border-bottom:1px solid #3f2b18;">${escapeHtml(entry.traderName)}<br><span style="color:#94a3b8;">${escapeHtml(entry.traderEmail)}</span></td>
      <td style="padding:7px;border-bottom:1px solid #3f2b18;color:#fbbf24;">${escapeHtml(entry.reason)}</td>
    </tr>
  `).join('')

  const content = `
    <div style="background:#291717;border:1px solid #7f1d1d;border-radius:8px;padding:13px;margin:0 0 18px;color:#fecaca;font-weight:700;text-align:center;">
      NO AUTOMATIC PAYMENT WAS SENT. This is the manual payment sheet only.
    </div>
    <p style="margin:0 0 18px;line-height:1.6;color:#d1d5db;">
      ${input.entries.length
        ? `Pay the <strong>NET TO PAY</strong> amount for the ${input.entries.length} validated payout${input.entries.length === 1 ? '' : 's'} below. Mark each payout paid in admin after the external payment is completed.`
        : 'There are no validated approved payouts awaiting manual payment.'}
    </p>
    <div style="background:#171717;border:1px solid #2b2b2b;border-radius:8px;padding:14px;margin:0 0 18px;color:#e5e7eb;">
      <strong>${input.entries.length}</strong> to pay &nbsp;·&nbsp; gross ${payoutDigestMoney(grossCents)} &nbsp;·&nbsp; <strong style="color:#22c55e;">net ${payoutDigestMoney(netCents)}</strong>${overdueCount ? ` &nbsp;·&nbsp; <strong style="color:#f87171;">${overdueCount} past the ${PAYOUT_PAYMENT_DIGEST_SLA_BUSINESS_DAYS}-business-day window</strong>` : ''}
    </div>
    <div style="background:#102419;border:1px solid #1f5133;border-radius:8px;padding:14px;margin:0 0 18px;color:#d1fae5;">
      <div style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#86efac;margin-bottom:5px;">Previous Pacific day · ${escapeHtml(input.previousDayRevenue.pacificDate)}</div>
      <strong style="font-size:20px;color:#22c55e;">${payoutDigestMoney(input.previousDayRevenue.amountCents)}</strong> collected card revenue
      <div style="font-size:12px;color:#a7f3d0;margin-top:4px;">${input.previousDayRevenue.charges} successful charge${input.previousDayRevenue.charges === 1 ? '' : 's'} · ${input.previousDayRevenue.buyers} buyer${input.previousDayRevenue.buyers === 1 ? '' : 's'}</div>
    </div>
    ${paymentCards}
    ${input.blocked.length ? `
      <h3 style="margin:24px 0 8px;color:#fbbf24;font-size:16px;">DO NOT PAY — ${input.blocked.length} blocked approved row${input.blocked.length === 1 ? '' : 's'}</h3>
      <p style="margin:0 0 10px;color:#d1d5db;font-size:13px;">These rows did not match the current immutable approval/payment contract and are excluded from the payable total.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;color:#e5e7eb;background:#21180f;border:1px solid #3f2b18;border-radius:8px;">
        ${blockedRows}
      </table>
    ` : ''}
    <div style="margin-top:22px;">${ctaButton('Open admin payouts', `${APP_URL}/admin/payouts`, 'primary')}</div>
  `

  const delivery = alertDeliveryOpts({
    entityId: `payout-payment-digest-${input.pacificDate}`,
    tags: [{ name: 'category', value: 'payout_payment_digest' }],
  })
  return safeSendEmail({
    to: input.to,
    subject: `Manual payout sheet — ${input.pacificDate} — ${input.entries.length} to pay (${payoutDigestMoney(netCents)} net)`,
    html: emailShell(content, {
      eyebrow: 'Payout operations · 5 PM Pacific',
      title: 'Today’s manual payment sheet.',
      subtitle: 'Validated approvals and exact frozen payment instructions.',
    }),
    ...delivery,
    idempotencyKey: input.idempotencyKey,
  })
}

export async function sendKycApprovedEmail(
  to: string,
  name: string,
  idempotencyKey?: string,
  options: { payoutsUnlocked?: boolean } = {},
) {
  const escapedName = escapeHtml(name)
  const payoutsUnlocked = options.payoutsUnlocked !== false
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(payoutsUnlocked
      ? `Identity verified. Payouts are unlocked — request one whenever you've cleared the trading requirements (8 trading days, 6 winning).`
      : `Your manual identity review was approved. Before a payout can be released, complete the fresh iDenfy verification from your KYC page.`)}
    ${ctaButton(payoutsUnlocked ? 'Go to payouts' : 'Complete iDenfy verification', payoutsUnlocked ? `${APP_URL}/dashboard/payouts` : `${APP_URL}/dashboard/kyc`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: payoutsUnlocked
      ? 'Identity verified — payouts unlocked'
      : 'Manual identity review approved — iDenfy still required',
    ...(idempotencyKey ? { idempotencyKey } : {}),
    html: emailShell(content, {
      eyebrow: 'KYC approved',
      title: payoutsUnlocked ? 'You’re cleared.' : 'Manual review approved.',
      subtitle: payoutsUnlocked
        ? 'Identity verified. You can request payouts now.'
        : 'Manual review complete. iDenfy is still required for payouts.',
    }),
  })
}

type KycRejectionEmailGuidance = {
  reason: string
  nextStep: string
  action: 'retry' | 'support'
}

function getKycRejectionEmailGuidance(reason: string): KycRejectionEmailGuidance {
  const raw = String(reason || '').trim()
  const upper = raw.toUpperCase()
  const normalized = upper.replace(/[\s-]+/g, '_')
  const contains = (code: string) =>
    new RegExp(`(?:^|[^A-Z0-9_])${code}(?:$|[^A-Z0-9_])`).test(upper)

  if (contains('DUPLICATE_PERSONAL_DATA')) {
    return {
      reason: 'A previous verification appears to match the same identity details.',
      nextStep: 'Please do not submit another verification right now. Contact support so we can review the existing checks and resolve the duplicate flag.',
      action: 'support',
    }
  }

  if (/(?:FORG|TAMPER|FRAUD|SUSPIC|BLACKLIST)/.test(normalized)) {
    return {
      reason: 'This verification needs a manual identity review.',
      nextStep: 'Please do not start another verification. Contact support and our team will review the existing check with the verification provider.',
      action: 'support',
    }
  }

  if (/(?:DOC|DOCUMENT|ID)_(?:EXPIRED|EXPIRY_DATE_INVALID)/.test(normalized)) {
    return {
      reason: 'The identity document appears to be expired.',
      nextStep: 'Use a current, unexpired government-issued photo ID and submit the verification again.',
      action: 'retry',
    }
  }

  if (/(?:DOC|DOCUMENT|ID)_(?:NOT_SUPPORTED|UNSUPPORTED)/.test(normalized)
      || /UNSUPPORTED_(?:DOC|DOCUMENT|ID)/.test(normalized)) {
    return {
      reason: 'That type of identity document is not supported for this verification.',
      nextStep: 'Try again with a supported, government-issued passport, driver license, or national identity card.',
      action: 'retry',
    }
  }

  if (/(?:NAME|SURNAME|DOB|DATE_OF_BIRTH|PERSONAL_DATA)_MISMATCH/.test(normalized)) {
    return {
      reason: 'Some of the submitted identity details did not match.',
      nextStep: 'Check that your legal name, date of birth, and other profile details match your identity document exactly, then submit again.',
      action: 'retry',
    }
  }

  if (/MISMATCH/.test(normalized)) {
    return {
      reason: 'The verification results did not match closely enough for an automatic decision.',
      nextStep: 'Contact support before trying again. Our team will review the existing verification and tell you the correct next step.',
      action: 'support',
    }
  }

  if (
    /(?:DOC|DOCUMENT|ID|FACE|SELFIE)_(?:NOT_FOUND|NOT_VISIBLE|BLURRY|BLURRED|CROPPED|GLARE|REFLECTION|LOW_QUALITY|BAD_QUALITY|POOR_QUALITY)/.test(normalized)
    || /(?:IMAGE|PHOTO)_(?:LOW_QUALITY|BAD_QUALITY|POOR_QUALITY|BLURRY|BLURRED|CROPPED|GLARE|REFLECTION)/.test(normalized)
  ) {
    return {
      reason: 'The document or face image could not be read clearly.',
      nextStep: 'Try again with sharp, well-lit photos. Keep the full document and all four corners visible, and avoid glare or reflections.',
      action: 'retry',
    }
  }

  const vendorEnumLike = raw.length > 0
    && raw.split(/[\s,;|/+]+/).filter(Boolean).every(token => /^[A-Z][A-Z0-9_]*$/.test(token))
  if (!raw || vendorEnumLike) {
    return {
      reason: 'The verification provider could not complete this identity check.',
      nextStep: 'Contact support before trying again. We will review the existing verification and tell you the correct next step.',
      action: 'support',
    }
  }

  return {
    reason: raw,
    nextStep: 'If you are unsure how to resolve this, contact support before starting another verification.',
    action: 'support',
  }
}

export async function sendKycRejectedEmail(
  to: string,
  name: string,
  reason: string,
  idempotencyKey?: string,
) {
  const escapedName = escapeHtml(name)
  const guidance = getKycRejectionEmailGuidance(reason)
  const safeReason = escapeHtml(guidance.reason)
  const safeNextStep = escapeHtml(guidance.nextStep)
  const needsSupport = guidance.action === 'support'
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(needsSupport
      ? `Your identity verification needs a support review before anything else is submitted.`
      : `Your identity verification didn't go through this round. Here's what needs attention:`)}
    ${noticeCard({ title: 'What happened', accent: '#ef4444', body: safeReason })}
    ${bodyText(safeNextStep, { color: '#b8b8b8' })}
    ${ctaButton(needsSupport ? 'Contact support' : 'Resubmit verification', needsSupport ? 'mailto:support@example.com' : `${APP_URL}/dashboard/kyc`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: needsSupport
      ? 'Identity verification requires support review'
      : 'Identity verification needs another look',
    replyTo: 'support@example.com',
    ...(idempotencyKey ? { idempotencyKey } : {}),
    html: emailShell(content, {
      eyebrow: 'KYC issue',
      title: needsSupport ? 'Support review needed.' : 'Needs another look.',
      subtitle: needsSupport
        ? 'Please contact us before trying again.'
        : 'Follow the guidance inside, then resubmit.',
    }),
  })
}

export async function sendKycReverificationEmail(
  to: string,
  name: string,
  traderNote?: string | null,
  options: { verdictPreservedUntilInitiation?: boolean } = {},
) {
  const escapedName = escapeHtml(name)
  const safeNote = traderNote ? escapeHtml(traderNote) : ''
  const preserved = options.verdictPreservedUntilInitiation === true
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(preserved
      ? `Support has invited you to complete a fresh identity verification. Your existing manual review stays in place until you begin the new check.`
      : `We've reset your identity verification — you'll need to run through it once more before your next payout can be released.`)}
    ${safeNote ? noticeCard({ title: 'Why', accent: '#f59e0b', body: safeNote }) : ''}
    ${bodyText(`It takes a couple of minutes. Have your photo ID handy, make sure all four corners are visible, and check that the details match your Pilot profile exactly.`, { color: '#b8b8b8' })}
    ${ctaButton('Verify my identity', `${APP_URL}/dashboard/kyc`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: 'Action needed — re-verify your identity',
    html: emailShell(content, {
      eyebrow: preserved ? 'KYC invitation' : 'KYC reset',
      title: 'One more verification.',
      subtitle: preserved
        ? 'Start the fresh check from your dashboard.'
        : 'Re-verify to keep payouts moving.',
    }),
  })
}

export async function sendPaymentFailedEmail(to: string, name: string) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your card didn't go through — your account is now past due. Update the payment method to avoid the eval being disabled.`)}
    ${noticeCard({
      title: 'Common causes',
      body: `Insufficient funds · Expired card · Bank decline (try calling them and asking to whitelist us) · Wrong CVV or ZIP`,
    })}
    ${ctaButton('Update payment method', `${APP_URL}/dashboard/billing`, 'primary')}
    ${ctaButton('Try a different card', `${APP_URL}/dashboard/checkout`, 'secondary')}
  `
  return safeSendEmail({
    to,
    subject: 'Payment failed — action required',
    html: emailShell(content, {
      eyebrow: 'Payment issue',
      title: 'Card didn’t go through.',
      subtitle: 'Update your payment method to keep the account active.',
    }),
  })
}

export async function sendRefundNotificationEmail(to: string, name: string, amount: number, reason?: string) {
  const escapedName = escapeHtml(name)
  const safeReason = reason ? escapeHtml(reason) : ''
  const amountFmt = `$${(amount / 100).toFixed(2)}`
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We've processed a refund of <strong style="color:#fff;">${amountFmt}</strong>. It'll land back on the original payment method within 5–10 business days.`)}
    ${safeReason ? statTable({ rows: [{ label: 'Reason', value: safeReason }] }) : ''}
    ${bodyText(`Any trading accounts tied to this payment have been deactivated.`, { color: '#b8b8b8' })}
    ${ctaButton('View billing history', `${APP_URL}/dashboard/billing`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Refund processed — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Refund processed',
      title: 'You’re refunded.',
      subtitle: `${amountFmt} back to your original payment method.`,
    }),
  })
}

export async function sendSubscriptionCancelledEmail(to: string, name: string) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your subscription is cancelled — no further charges. Your evaluation account has been disabled.`)}
    ${noticeCard({
      title: 'About your funded accounts',
      body: `Any funded accounts you've earned stay active as long as you follow the trading rules. Cancellation only affects the evaluation subscription.`,
    })}
    ${bodyText(`If this was a mistake or you want to come back, you can grab a new eval anytime.`, { color: '#b8b8b8' })}
    ${ctaButton('Start a new evaluation', `${APP_URL}/accounts`, 'primary')}
    ${bodyText(`Mind sharing why you cancelled? Reply to this email — we read every one.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Subscription cancelled',
    html: emailShell(content, {
      eyebrow: 'Cancelled',
      title: 'You’re out, no further charges.',
      subtitle: 'Funded accounts stay active. Come back anytime.',
    }),
  })
}

export async function sendCancellationScheduledEmail(to: string, name: string, endDate: string) {
  const escapedName = escapeHtml(name)
  const safeDate = escapeHtml(endDate)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your subscription is scheduled to cancel. You'll keep access through the end of the current billing period.`)}
    <div style="margin: 20px 0; text-align: center; padding: 28px 24px; background-color: #0e0e0e; border: 1px solid #1e1e1e; border-radius: 12px;">
      <p style="margin: 0 0 4px 0; color: #8f8f8f; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; font-family: ${EMAIL_FONT};">Access until</p>
      <p style="margin: 0; color: #ffffff; font-size: 32px; font-weight: 800; font-family: ${EMAIL_FONT}; line-height: 1.1;">${safeDate}</p>
    </div>
    ${bodyText(`Changed your mind? Reactivate anytime before then and nothing changes.`, { color: '#b8b8b8' })}
    ${ctaButton('Reactivate subscription', `${APP_URL}/dashboard/billing`, 'primary')}
  `
  return safeSendEmail({
    to,
    subject: `Cancellation scheduled — access ends ${endDate}`,
    html: emailShell(content, {
      eyebrow: 'Cancellation scheduled',
      title: `Ends ${safeDate}.`,
      subtitle: 'You keep access until then. Reactivate anytime before.',
    }),
  })
}

function normalizeDisplayName(name: string): string {
  const n = (name || '').trim()
  if (!n) return n
  const hasLower = /[a-zà-ÿ]/.test(n)
  const hasUpper = /[A-ZÀ-Þ]/.test(n)
  if (hasLower && hasUpper) return n
  return n.replace(/[A-Za-zÀ-ÿ]+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
}

export async function sendFundedAccountActivatedEmail(
  to: string,
  name: string,
  accountId: string,
  accountSize: number,
  maxDrawdown: number,
  opts: {
    tradingEmail?: string
    tradingPassword?: string
    provider?: EmailProvider | string | null

    accountCreatedAt?: string | null

    fundedCreatedAt?: string | null

    accountStyle?: string | null

    billingStyle?: string | null

    generation?: Generation

    idempotencyKey?: string
  } = {},
) {
  const { tradingEmail, tradingPassword, provider, accountCreatedAt, fundedCreatedAt, accountStyle, billingStyle, generation, idempotencyKey } = opts
  const displayName = normalizeDisplayName(name)
  const rawName = displayName
  name = escapeHtml(displayName)
  const certImageUrl = `${APP_URL}/cert-template.jpg`
  const certUrl = `${APP_URL}/certificate?id=${encodeURIComponent(accountId)}`
  const isInstantFunded = !!tradingPassword
  const platform = platformContext(provider)
  const splitLabel = profitSplitLabel(accountCreatedAt)

  const splitShort = `${Math.round(accountTraderSharePct(accountCreatedAt ?? new Date().toISOString()) * 100)}/${100 - Math.round(accountTraderSharePct(accountCreatedAt ?? new Date().toISOString()) * 100)}`

  const sizeLabel = accountSize % 1000 === 0 ? `$${Math.round(accountSize / 1000)}K` : `$${accountSize.toLocaleString()}`

  const isStreet = (accountStyle || '').toLowerCase() === 'street'
  const isDieselAccount = isStreet && (billingStyle || '').toLowerCase() === 'instant'
  const isEodDrawdown = isStreet && !isDieselAccount
  const fundedRules = getAccountRules(accountSize, isStreet ? 'street' : 'track')
  const consistencyPct = fundedRules.fundedConsistencyPct
  const fundedContracts = fundedRules.fundedContracts
  const drawdownLabel = isEodDrawdown ? 'End-of-day drawdown' : 'Trailing drawdown'

  const grossCapLabel = `$${accountMaxPayoutGross(accountSize, accountCreatedAt, generation).toLocaleString()}`

  const drawdownSentence = isEodDrawdown
    ? `End-of-day trailing drawdown of <strong style="color:#fff;">$${maxDrawdown.toLocaleString()}</strong> — the floor trails your highest end-of-session balance, moving up only at session close, never intraday. No overnight or weekend holds — flat by session close.`
    : `Trailing drawdown of <strong style="color:#fff;">$${maxDrawdown.toLocaleString()}</strong> tracks your live account equity — open positions move it too — the entire time a position is open. No overnight or weekend holds — flat by session close.`

  const maePct = maeDenyPct(isStreet ? 'street' : 'track', generation, fundedCreatedAt)
  const maeSentence = ` No single trade may give back more than <strong style="color:#fff;">${maePct}%</strong> of your drawdown (MAE).`

  const streetPayoutSentence = (isStreet && typeof consistencyPct === 'number')
    ? ` A <strong style="color:#fff;">${consistencyPct}% consistency rule</strong> applies to payout requests (one day over ${consistencyPct}% of the cycle's profit auto-denies).`
    : ''

  const credBlock = tradingPassword ? credentialsCard({
    items: [
      { label: 'Login email', value: tradingEmail || to, mono: true },
      { label: 'Password', value: tradingPassword, mono: true },
    ],
  }) : ''

  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(isInstantFunded
      ? `Your <strong style="color:#fff;">Instant Funded ${sizeLabel}</strong> account is live. Credentials below — save them, you'll need them every time you log in.`
      : `You passed. Your <strong style="color:#fff;">${sizeLabel} funded account</strong> is now active. Same login as your evaluation.`)}

    ${credBlock}

    <div style="margin: 8px 0 24px 0; text-align: center;">
      <img src="${certImageUrl}" alt="Funded Trader Certificate — ${name}" style="width: 100%; max-width: 540px; border-radius: 10px; border: 1px solid #1e1e1e; display: inline-block;" />
      <p style="margin: 14px 0 0 0; color: #777777; font-size: 13px; font-family: ${EMAIL_FONT};">PDF attached. Public share-link below.</p>
    </div>
    ${ctaButton('View & share your certificate', certUrl, 'primary')}

    ${statTable({ eyebrow: 'Your funded account', rows: [
      { label: 'Account ID', value: accountId, valueMono: true },
      { label: 'Account size', value: sizeLabel, valueMono: true },
      { label: drawdownLabel, value: `$${maxDrawdown.toLocaleString()}`, valueColor: '#ef4444', valueMono: true },
      { label: 'Contract limit', value: `${fundedContracts} mini / ${fundedContracts * 10} micro`, valueMono: true },
      ...(isStreet && typeof consistencyPct === 'number'
        ? [{ label: 'Payout consistency', value: `${consistencyPct}% (auto-deny)`, valueColor: '#ef4444' }]
        : []),
      { label: 'Profit split', value: splitLabel, valueColor: '#10b981' },
    ]})}

    ${noticeCard({
      title: 'Payout requirements',
      body: `<strong style="color:#fff;">8 trading days</strong> + <strong style="color:#fff;">6 winning days</strong> ($130+ each). Max <strong style="color:#fff;">${grossCapLabel}</strong> per cycle. ${drawdownSentence}${maeSentence}${streetPayoutSentence}`,
    })}

    ${bodyText(platform.loginHint, { color: '#8f8f8f', size: 13, align: 'center' })}
    ${ctaButton('Go to dashboard', `${APP_URL}/dashboard`, 'secondary')}
  `

  const attachments = await tryAttachCertificate(rawName, accountId)

  return safeSendEmail({
    to,
    subject: `Your ${sizeLabel} funded account is live`,
    html: emailShell(content, {
      eyebrow: 'Funded account live',
      title: 'Welcome to the funded floor.',
      subtitle: `${sizeLabel} is yours. ${splitShort} split, ${grossCapLabel} max per cycle, no recurring fees.`,
    }),
    attachments,
    idempotencyKey,
  })
}

export async function sendActivationFeeEmail(
  to: string,
  name: string,
  evalAccountId: string,
  accountSize: number,
  maxDrawdown: number,
  activationFee: number = 129,
  provider?: EmailProvider | string | null,

  generation?: Generation,

  splitBasisAt?: string | null,

  accountStyle?: string | null,
) {
  const rawName = name
  name = escapeHtml(name)
  const certImageUrl = `${APP_URL}/cert-template.jpg`
  const certUrl = `${APP_URL}/certificate?id=${encodeURIComponent(evalAccountId)}`
  const feeDisplay = `$${activationFee}`
  const platform = platformContext(provider)
  void platform

  const splitLabel = profitSplitLabel(splitBasisAt)

  const activationUrl = `${APP_URL}/dashboard`

  const sizeLabel = accountSize % 1000 === 0 ? `$${Math.round(accountSize / 1000)}K` : `$${accountSize.toLocaleString()}`

  const isStreet = (accountStyle || '').toLowerCase() === 'street'

  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`You passed. One small step before the ${sizeLabel} funded account is yours:`)}

    <div style="margin: 20px 0; text-align: center; padding: 28px 24px; background-color: #0e0e0e; border: 1px solid #DC143C; border-radius: 12px;">
      <p style="margin: 0 0 4px 0; color: #DC143C; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; font-family: ${EMAIL_FONT};">Activation fee</p>
      <p style="margin: 0 0 14px 0; color: #ffffff; font-size: 42px; font-weight: 800; font-family: ${EMAIL_FONT}; line-height: 1;">${feeDisplay}</p>
      <p style="margin: 0; color: #b8b8b8; font-size: 13px; font-family: ${EMAIL_FONT};">One-time payment · Instant activation</p>
    </div>
    ${ctaButton(`Pay ${feeDisplay} and get funded`, activationUrl, 'primary')}

    <div style="margin: 24px 0; text-align: center;">
      <img src="${certImageUrl}" alt="Funded Trader Certificate — ${name}" style="width: 100%; max-width: 540px; border-radius: 10px; border: 1px solid #1e1e1e; display: inline-block;" />
      <p style="margin: 14px 0 0 0; color: #777777; font-size: 13px; font-family: ${EMAIL_FONT};">Preview of your funded-trader certificate · PDF attached</p>
    </div>
    ${ctaButton('View & share certificate', certUrl, 'secondary')}

    ${statTable({ eyebrow: 'Your funded account (after activation)', rows: [
      { label: 'Account size', value: sizeLabel, valueMono: true },
      { label: isStreet ? 'End-of-day drawdown' : 'Trailing drawdown', value: `$${maxDrawdown.toLocaleString()}`, valueColor: '#ef4444', valueMono: true },
      { label: 'Profit split', value: splitLabel, valueColor: '#10b981' },

      { label: 'Max payout per cycle', value: `$${accountMaxPayoutGross(accountSize, splitBasisAt, generation).toLocaleString()}`, valueMono: true },
    ]})}

    ${noticeCard({
      title: 'Why an activation fee?',
      accent: '#3b82f6',
      body: `You picked the <strong style="color:#fff;">activation billing style</strong> - a lower one-time upfront price ($47-$137) in exchange for this one-time ${feeDisplay} now that you passed. Both charges are one-time. There is no subscription and nothing renews - you will not be billed again.`,
    })}

    ${noticeCard({
      title: 'Funded account rules',
      body: `<strong style="color:#fff;">8 trading days</strong> + <strong style="color:#fff;">6 winning days</strong> ($130+ each). No gambling, no hedging across accounts. No overnight or weekend holds (flat by session close)${isStreet ? ', subject to the end-of-day trailing drawdown — the floor moves up only at session close, never intraday. A 30% payout-consistency rule applies (one day over 30% of a cycle’s profit auto-denies that cycle).' : ' but trailing drawdown applies 24/7.'}`,
    })}
  `

  const attachments = await tryAttachCertificate(rawName, evalAccountId)

  return safeSendEmail({
    to,
    subject: `You passed — pay ${feeDisplay} to activate your ${sizeLabel} funded account`,
    html: emailShell(content, {
      eyebrow: 'Action required',
      title: 'Activate your funded account.',
      subtitle: `One ${feeDisplay} payment unlocks your ${sizeLabel} funded.`,
    }),
    attachments,
  })
}

export async function sendCredentialsEmail(
  to: string,
  name: string,
  tradingEmail: string,
  tradingPassword: string
) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Here are your trading platform login credentials. Save them somewhere safe — you'll need them every time you log in.`)}
    ${credentialsCard({ items: [
      { label: 'Login email', value: tradingEmail, mono: true },
      { label: 'Password', value: tradingPassword, mono: true },
    ]})}
    ${ctaButton('Open DeepCharts', process.env.DEEPCHARTS_LOGIN_URL || APP_URL, 'primary')}
    ${ctaButton('Go to dashboard', `${APP_URL}/dashboard`, 'secondary')}
    ${bodyText(`Prefer Quantower, ATAS, or another platform? Same credentials work — connect via Volumetrica.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: 'Your Pilot trading credentials',
    html: emailShell(content, {
      eyebrow: 'Credentials',
      title: 'Here’s your access.',
      subtitle: 'Use these to log into the trading platform.',
    }),
  })
}

export async function sendTradeseaCredentialsEmail(
  to: string,
  name: string,
  rithmicUserId: string,
  rithmicPassword: string,
) {
  const escapedName = escapeHtml(name)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Here are your <strong style="color:#fff;">Tradesea (Rithmic)</strong> trading credentials. Save them somewhere safe — you'll need them every time you log in.`)}
    ${credentialsCard({ items: [
      { label: 'User ID', value: rithmicUserId, mono: true },
      { label: 'Password', value: rithmicPassword, mono: true },
    ]})}
    ${noticeCard({
      title: 'Where to trade',
      body: `Tradesea accounts run on the <strong style="color:#fbbf24;">Rithmic</strong> network — they do NOT work in DeepCharts. Trade on <strong style="color:#fbbf24;">tradesea.ai</strong> or in <strong style="color:#fbbf24;">R|Trader Pro</strong> (<a href="https://downloads.rithmic.com/rtraderpro.msi" style="color:#fbbf24;text-decoration:none;">download</a>). Same credentials work everywhere.`,
    })}
    ${ctaButton('Go to tradesea.ai', 'https://tradesea.ai', 'primary')}
    ${ctaButton('Go to dashboard', `${APP_URL}/dashboard`, 'secondary')}
  `
  return safeSendEmail({
    to,
    subject: 'Your Tradesea (Rithmic) trading credentials',
    html: emailShell(content, {
      eyebrow: 'Tradesea · Credentials',
      title: 'Here’s your access.',
      subtitle: 'Use these to log into R|Trader Pro or tradesea.ai.',
    }, { logoMode: 'dark', logoText: 'Tradesea' }),
  })
}

export async function sendVerificationCodeEmail(to: string, name: string, code: string) {
  const escapedName = escapeHtml(name)
  const escapedCode = escapeHtml(code)
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Use this code to verify your email:`)}
    <div style="margin: 20px 0; text-align: center; padding: 26px 24px; background-color: #0e0e0e; border: 1px solid #1e1e1e; border-radius: 12px;">
      <p style="margin: 0; color: #ffffff; font-size: 38px; font-weight: 800; letter-spacing: 12px; font-family: 'SF Mono', Monaco, Consolas, monospace; line-height: 1;">${escapedCode}</p>
    </div>
    ${bodyText(`Expires in 15 minutes. If you didn't request this, ignore the email.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `${code} — your Pilot verification code`,
    html: emailShell(content, {
      eyebrow: 'Email verification',
      title: 'Confirm it’s you.',
      subtitle: 'Type the code below into the form — expires in 15 min.',
    }),
  })
}

export async function sendUnverifiedAccountWarningEmail(
  to: string,
  name: string,
  daysUntilDeletion: number,
) {
  const escapedName = escapeHtml(name || '').trim()
  const safeDays = Math.max(1, Math.floor(daysUntilDeletion))
  const content = `
    ${bodyText(escapedName ? `Hey ${escapedName},` : 'Hey,')}
    ${bodyText(`You registered for a Pilot Firm account but never confirmed your email. Accounts that stay unverified eventually get cleaned up so the database isn't full of inactive registrations.`)}
    ${noticeCard({
      title: `Your account will be deleted in ${safeDays} day${safeDays === 1 ? '' : 's'}.`,
      accent: '#f59e0b',
      body: `Verify your email below to keep the account. If you don't want it, no action needed — it'll be removed automatically.`,
    })}
    ${ctaButton('Verify my email', `${APP_URL}/verify-email`, 'primary')}
    ${bodyText(`If the button doesn't open, log in at ${APP_URL}/login and we'll send a fresh verification code.`, { color: '#b8b8b8', size: 13 })}
    ${bodyText(`Wrong email? You can ignore this — your account will be removed on its own.`, { color: '#8f8f8f', size: 12, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `Verify your Pilot email — account deleted in ${safeDays} day${safeDays === 1 ? '' : 's'}`,
    html: emailShell(content, {
      eyebrow: 'Action required',
      title: 'Confirm your email or lose the account.',
      subtitle: `You have ${safeDays} day${safeDays === 1 ? '' : 's'} to verify — otherwise the account auto-deletes.`,
    }),
  })
}

const BROADCAST_BATCH_SIZE = 100
const BROADCAST_BATCH_DELAY_MS = Number(process.env.BROADCAST_BATCH_DELAY_MS || 600)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function sendBroadcastEmail(
  recipients: string | Array<{ email: string; name?: string }>,
  subject: string,
  htmlContent: string
) {
  const toList = typeof recipients === 'string'
    ? [{ email: recipients }]
    : recipients

  let sent = 0
  let failed = 0
  const errors: string[] = []

  if (!resend) {
    console.warn('[Email] Broadcast skipped - RESEND_API_KEY not configured')
    return { sent: 0, failed: toList.length, total: toList.length, errors: ['Email service not configured'] }
  }

  const isRateLimited = (err: any) => {
    const status = err?.statusCode ?? err?.status ?? err?.error?.statusCode
    const name = err?.name || err?.error?.name || ''
    return status === 429 || name === 'rate_limit_exceeded'
  }

  for (let i = 0; i < toList.length; i += BROADCAST_BATCH_SIZE) {
    const chunk = toList.slice(i, i + BROADCAST_BATCH_SIZE)
    const payload = chunk.map((r) => ({
      from: FROM_EMAIL,
      to: r.email,
      subject,
      html: htmlContent,
    }))

    let attempt = 0

    while (attempt < 2) {
      try {
        const { data, error } = await resend.batch.send(payload)
        if (error) {

          if (isRateLimited(error) && attempt === 0) {
            attempt++
            await sleep(BROADCAST_BATCH_DELAY_MS * 4)
            continue
          }
          failed += chunk.length
          errors.push(`batch ${i / BROADCAST_BATCH_SIZE}: ${error.message || 'batch send failed'}`)
        } else {

          const accepted = Array.isArray(data?.data) ? data.data.length : chunk.length
          sent += accepted
          if (accepted < chunk.length) {
            failed += chunk.length - accepted
            errors.push(`batch ${i / BROADCAST_BATCH_SIZE}: ${chunk.length - accepted} not accepted`)
          }
        }
        break
      } catch (err: any) {
        if (isRateLimited(err) && attempt === 0) {
          attempt++
          await sleep(BROADCAST_BATCH_DELAY_MS * 4)
          continue
        }
        console.error("[Email] Broadcast batch [lib/email.ts:3111]")
        failed += chunk.length
        errors.push(`batch ${i / BROADCAST_BATCH_SIZE}: ${err?.message || 'Unknown error'}`)
        break
      }
    }

    if (i + BROADCAST_BATCH_SIZE < toList.length) {
      await sleep(BROADCAST_BATCH_DELAY_MS)
    }
  }

  return { sent, failed, total: toList.length, errors }
}

export const sendCryptoPurchaseInitiatedEmail = sendInstasettlePurchaseInitiatedEmail
export async function sendInstasettlePurchaseInitiatedEmail(
  to: string,
  name: string,
  productName: string,
  amountUsd: number,
  orderId: string
) {
  name = escapeHtml(name)

  return safeSendEmail({
    to,
    subject: `Order Received - ${escapeHtml(productName)}`,
    html: baseTemplate(`
      <h2 style="margin: 0 0 20px; color: white; font-size: 24px;">Order Received!</h2>
      <p style="margin: 0 0 20px; line-height: 1.6;">
        Hi ${name},
      </p>
      <p style="margin: 0 0 20px; line-height: 1.6;">
        We've received your order for <strong style="color: white;">${escapeHtml(productName)}</strong>.
        Once your payment of <strong style="color: #22c55e;">$${amountUsd.toFixed(2)}</strong> is confirmed, your account will be provisioned automatically.
      </p>

      <div style="background-color: #1a1a24; border-radius: 12px; padding: 20px; margin: 20px 0;">
        <table style="width: 100%; color: #e5e5e5;">
          <tr>
            <td style="padding: 8px 0; color: #999;">Order ID:</td>
            <td style="padding: 8px 0; font-family: monospace; color: white;">${escapeHtml(orderId)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #999;">Product:</td>
            <td style="padding: 8px 0; color: white;">${escapeHtml(productName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #999;">Amount:</td>
            <td style="padding: 8px 0; color: #22c55e; font-weight: bold;">$${amountUsd.toFixed(2)}</td>
          </tr>
        </table>
      </div>

      <p style="margin: 20px 0; line-height: 1.6; color: #999; font-size: 14px;">
        Payment verification typically takes a few minutes. You'll receive another email once your account is ready.
        If you have any questions, contact support@example.com
      </p>

      <a href="${APP_URL}/dashboard" style="display: inline-block; background: linear-gradient(135deg, #dc2626, #991b1b); color: white; padding: 14px 30px; border-radius: 8px; text-decoration: none; font-weight: 600;">
        Go to Dashboard
      </a>
    `),
  })
}

export async function sendAdminProvisioningFailureAlert(taskId: string, accountId: string, taskType: string, lastError: string) {
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com'

  return safeSendEmail({
    to: adminEmail,
    subject: `[CRITICAL] Provisioning Failed — Account ${accountId}`,
    html: baseTemplate(`
      <h2 style="margin: 0 0 20px; color: #ef4444; font-size: 24px;">Provisioning Failure</h2>
      <p style="margin: 0 0 20px; line-height: 1.6;">
        A provisioning task has exhausted all retry attempts and requires manual intervention.
      </p>
      <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 8px; padding: 16px; margin: 0 0 20px;">
        <p style="margin: 0 0 8px;"><strong>Task ID:</strong> ${escapeHtml(taskId)}</p>
        <p style="margin: 0 0 8px;"><strong>Account ID:</strong> ${escapeHtml(accountId)}</p>
        <p style="margin: 0 0 8px;"><strong>Task Type:</strong> ${escapeHtml(taskType)}</p>
        <p style="margin: 0;"><strong>Last Error:</strong> ${escapeHtml(lastError)}</p>
      </div>
      <p style="margin: 0; line-height: 1.6;">
        Check the admin dashboard or Vercel logs for more details.
      </p>
    `),
  })
}

const SUPPORT_EMAIL_ADDRESS = process.env.SUPPORT_EMAIL || 'support@example.com'

export async function sendErrorAlertEmail(input: {
  errorClass: string | null
  message: string
  filePath: string | null
  line: number | null
  count: number
  stack: string | null
  classifierReason: string
  errorReportId?: number | null
}) {
  const subject = `[Pilot Alert] ${input.errorClass ?? 'Error'} in ${input.filePath ?? 'unknown'}${input.line ? ':' + input.line : ''} (×${input.count})`
  const stackTrimmed = (input.stack ?? '').slice(0, 1500)
  const delivery = alertDeliveryOpts({
    entityId: input.errorReportId,
    tags: [
      { name: 'category', value: 'bug_drain' },
      { name: 'kind', value: 'error_alert' },
      ...(input.errorClass ? [{ name: 'error_class', value: input.errorClass.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50) }] : []),
    ],
  })
  return safeSendEmail({
    to: SUPPORT_EMAIL_ADDRESS,
    subject,
    ...delivery,
    html: baseTemplate(`
      <h2 style="margin: 0 0 12px; color: #ef4444; font-size: 22px;">⚠️ Error worth looking at</h2>
      <p style="margin: 0 0 18px; color: #999; font-size: 14px; line-height: 1.6;">
        The AI pipeline flagged this error from the Vercel log drain as worth a human look.
      </p>

      <div style="background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 8px; padding: 16px; margin: 0 0 18px;">
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>Error:</strong> ${escapeHtml(input.errorClass ?? '(unknown class)')}</p>
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>File:</strong> <code style="color: #fcd34d;">${escapeHtml(input.filePath ?? '(unknown)')}${input.line ? ':' + input.line : ''}</code></p>
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>Occurrences:</strong> ${input.count}</p>
        <p style="margin: 0; color: #e5e5e5;"><strong>Message:</strong> ${escapeHtml(input.message.slice(0, 500))}</p>
      </div>

      <div style="background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 8px; padding: 12px; margin: 0 0 18px;">
        <p style="margin: 0; color: #93c5fd; font-size: 13px;"><strong>Why this fired:</strong> ${escapeHtml(input.classifierReason)}</p>
      </div>

      ${stackTrimmed ? `
      <h3 style="margin: 18px 0 8px; color: white; font-size: 14px;">Stack (first 1500 chars)</h3>
      <pre style="background: #0a0a0f; border: 1px solid #1f1f2e; border-radius: 6px; padding: 12px; color: #d4d4d8; font-size: 11px; line-height: 1.4; overflow-x: auto; white-space: pre-wrap; word-break: break-word;">${escapeHtml(stackTrimmed)}</pre>
      ` : ''}

      <div style="margin-top: 24px;">
        <a href="${APP_URL}/admin/ai" style="display: inline-block; background: #ef4444; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: 600;">Open admin AI panel →</a>
      </div>

      <p style="margin-top: 24px; color: #666; font-size: 12px; line-height: 1.5;">
        ${input.errorReportId ? `Error report ID: ${input.errorReportId}. ` : ''}
        You won't get another email about this signature for 24h.
        Toggle via <code>email_error_alerts_enabled</code> in <code>config/bot/bot-policy.yaml</code>.
      </p>
    `),
  })
}

export async function sendFixDeployedEmail(input: {
  proposalId: number
  prNumber: number | null
  prUrl: string | null
  errorClass: string | null
  filePath: string | null
  riskLevel: string
  vercelDeploymentUrl: string | null
  iteration: number
}) {
  const subject = `[Pilot AI] Fix deployed for ${input.errorClass ?? 'error'} in ${input.filePath ?? 'unknown'}`
  const delivery = alertDeliveryOpts({
    entityId: `proposal_${input.proposalId}`,
    tags: [
      { name: 'category', value: 'bug_drain' },
      { name: 'kind', value: 'fix_deployed' },
      { name: 'risk_level', value: input.riskLevel.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30) },
    ],
  })
  return safeSendEmail({
    to: SUPPORT_EMAIL_ADDRESS,
    subject,
    ...delivery,
    html: baseTemplate(`
      <h2 style="margin: 0 0 12px; color: #10b981; font-size: 22px;">🤖 AI Pipeline shipped a fix</h2>
      <p style="margin: 0 0 18px; color: #999; font-size: 14px; line-height: 1.6;">
        The AI fix-agent's PR was approved by admins, CI passed, GitHub merged it, and Vercel just deployed.
      </p>

      <div style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 8px; padding: 16px; margin: 0 0 18px;">
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>Error:</strong> ${escapeHtml(input.errorClass ?? '(unknown)')}</p>
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>File:</strong> <code style="color: #fcd34d;">${escapeHtml(input.filePath ?? '(unknown)')}</code></p>
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>Risk tier:</strong> ${escapeHtml(input.riskLevel)}</p>
        <p style="margin: 0 0 8px; color: #e5e5e5;"><strong>Iteration:</strong> ${input.iteration}</p>
        ${input.prNumber ? `<p style="margin: 0; color: #e5e5e5;"><strong>PR:</strong> ${input.prUrl ? `<a style="color: #93c5fd;" href="${escapeHtml(input.prUrl)}">#${input.prNumber}</a>` : '#' + input.prNumber}</p>` : ''}
      </div>

      ${input.vercelDeploymentUrl ? `
      <div style="margin-bottom: 18px;">
        <a href="${escapeHtml(input.vercelDeploymentUrl)}" style="display: inline-block; background: #18181b; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 14px;">View deployment</a>
      </div>
      ` : ''}

      <div style="margin-top: 24px;">
        <a href="${APP_URL}/admin/ai" style="display: inline-block; background: #10b981; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: 600;">Open admin AI panel →</a>
      </div>

      <p style="margin-top: 24px; color: #666; font-size: 12px; line-height: 1.5;">
        Proposal #${input.proposalId}. Reporters (Discord/Gmail/dashboard) are being pinged separately via the verify-loop.
        Toggle via <code>email_fix_deployed_enabled</code> in <code>config/bot/bot-policy.yaml</code>.
      </p>
    `),
  })
}

export async function sendPayoutCertificateEmail(opts: {
  to: string
  name: string
  lifetimeAmount: number
  verificationToken: string
  isTest?: boolean
}) {
  const amountFormatted = `$${Math.round(opts.lifetimeAmount).toLocaleString('en-US')}`
  const verifyUrl = `${APP_URL}/verify/cert/${encodeURIComponent(opts.verificationToken)}`

  const certId = `RFL-${(opts.verificationToken || '').slice(-8).toUpperCase() || 'LIFETIME'}`
  const pdf = await renderLifetimeAchievementPdf({
    traderName: opts.name,
    lifetimeAmount: opts.lifetimeAmount,
    certId,
    verifyUrl,
    isTest: opts.isTest,
  })
  const attachments: EmailAttachment[] = pdf
    ? [{ filename: lifetimeAchievementFilename(opts.name), content: pdf }]
    : []

  const subject = `Your Pilot Lifetime Payouts Certificate — ${amountFormatted}`

  const content = `
    ${bodyText(`Hey ${escapeHtml(opts.name)},`)}
    ${bodyText(`You've officially crossed <strong style="color:#fff;">${amountFormatted}</strong> in lifetime payouts on Pilot Firm. That's real money, real results.`)}
    ${bodyText(`Your printable certificate is attached. Every cert carries a unique QR code that links back to ${APP_URL.replace(/^https?:\/\//, '')} so anyone can scan it and verify it's real.`)}
    ${noticeCard({
      title: 'Verification link',
      accent: '#DC143C',
      body: `<a href="${verifyUrl}" style="color:#DC143C; text-decoration:none; font-family:'SF Mono', Monaco, Consolas, monospace; font-size:13px; word-break:break-all;">${verifyUrl}</a>`,
    })}
    ${ctaButton('Open dashboard', `${APP_URL}/dashboard`, 'primary')}
    ${bodyText(`Keep trading, keep scaling.`, { color: '#8f8f8f', size: 14, align: 'center' })}
  `

  return safeSendEmail({
    to: opts.to,
    subject,
    html: emailShell(content, {
      eyebrow: 'Lifetime milestone',
      title: 'Certified.',
      subtitle: `${amountFormatted} in lifetime payouts. PDF attached.`,
    }),
    attachments,
  })
}

export async function sendPayoutAchievementEmail(opts: {
  to: string
  name: string
  amount: number
  payoutId: string
  verificationToken: string
  local?: { amount: number; currency: string } | null
  isTest?: boolean

  isBackfill?: boolean
}) {
  const amountFormatted = `$${Math.round(opts.amount).toLocaleString('en-US')}`
  const verifyUrl = `${APP_URL}/verify/cert/${encodeURIComponent(opts.verificationToken)}`

  const pdf = await renderPayoutAchievementPdf({
    traderName: opts.name,
    amount: opts.amount,
    payoutId: opts.payoutId,
    verifyUrl,
    isTest: opts.isTest,
    localAmount: opts.local && opts.local.currency.toUpperCase() !== 'USD'
      ? { amount: opts.local.amount, currency: opts.local.currency }
      : undefined,
  })
  const attachments: EmailAttachment[] = pdf
    ? [{ filename: payoutAchievementFilename(opts.name, opts.payoutId), content: pdf }]
    : []

  const subject = `Your Pilot Payout Certificate — ${amountFormatted}`

  const localLine = opts.local && opts.local.currency.toUpperCase() !== 'USD'
    ? `<span style="color:#b8b8b8;"> — approximately ${opts.local.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${opts.local.currency.toUpperCase()} at today's rate</span>`
    : ''

  const greetingLine = opts.isBackfill
    ? `We're catching up on something we owed you — every Pilot payout now gets a verifiable certificate, and we backfilled yours.`
    : `Your payout is on its way and your certificate is ready.`

  const content = `
    ${bodyText(`Hey ${escapeHtml(opts.name)},`)}
    ${bodyText(greetingLine)}
    <div style="margin: 20px 0; text-align: center; padding: 28px 24px; background-color: #0e0e0e; border: 1px solid #DC143C; border-radius: 12px;">
      <p style="margin: 0 0 4px 0; color: #DC143C; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; font-family: ${EMAIL_FONT};">Payout certificate</p>
      <p style="margin: 0; color: #ffffff; font-size: 42px; font-weight: 800; font-family: ${EMAIL_FONT}; line-height: 1;">${amountFormatted}</p>
      <p style="margin: 8px 0 0 0; color: #777; font-size: 12px;">Payout ID · ${escapeHtml(opts.payoutId)}${localLine}</p>
    </div>
    ${bodyText(`Your printable certificate is attached as a PDF. Every cert carries a unique QR code that links to a public verification page on ${APP_URL.replace(/^https?:\/\//, '')} — anyone who scans or visits the link can confirm the payout is real.`)}
    ${noticeCard({
      title: 'Verification link',
      accent: '#DC143C',
      body: `<a href="${verifyUrl}" style="color:#DC143C; text-decoration:none; font-family:'SF Mono', Monaco, Consolas, monospace; font-size:13px; word-break:break-all;">${verifyUrl}</a>`,
    })}
    ${ctaButton('Open dashboard', `${APP_URL}/dashboard/payouts`, 'primary')}
    ${bodyText(`Post it, frame it, share it. Real traders. Real results.`, { color: '#8f8f8f', size: 14, align: 'center' })}
  `

  return safeSendEmail({
    to: opts.to,
    subject,
    html: emailShell(content, {
      eyebrow: opts.isBackfill ? 'Backfilled' : 'Payout certified',
      title: 'Certified.',
      subtitle: `${amountFormatted} payout. PDF attached, QR-verifiable.`,
    }),
    attachments,
  })
}

interface SecurityAuditEmailOpts {
  to: string
  report: {
    generatedAt: string
    rangeStart: string
    rangeEnd: string
    summary: { info: number; warn: number; critical: number; total: number }
    findings: Array<{
      category: 'customer' | 'api' | 'data_integrity' | 'ai_pipeline' | 'leaks'
      severity: 'info' | 'warn' | 'critical'
      id: string
      title: string
      detail: string
      count?: number
      samples?: Array<Record<string, unknown>>
    }>
    meta: { failed_checks: Array<{ check: string; error: string }> }
  }
}

export async function sendSecurityAuditEmail(opts: SecurityAuditEmailOpts) {
  const { report } = opts
  const date = new Date(report.generatedAt).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  })
  const worst = report.summary.critical > 0 ? 'CRITICAL'
    : report.summary.warn > 0 ? 'WARN'
      : 'CLEAN'
  const subject = `[${worst}] Daily Security Audit — ${date} (${report.summary.total} finding${report.summary.total === 1 ? '' : 's'})`

  const severityBadge = (s: 'info' | 'warn' | 'critical') => {
    if (s === 'critical') return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:#7f1d1d;color:#fecaca;font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;">Critical</span>`
    if (s === 'warn') return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:#78350f;color:#fed7aa;font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;">Warn</span>`
    return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:#1e293b;color:#cbd5e1;font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;">Info</span>`
  }

  const categoryLabel = (c: string) => ({
    customer: 'Customer security',
    api: 'API security',
    data_integrity: 'Data integrity',
    ai_pipeline: 'AI pipeline',
    leaks: 'Data leaks',
  } as Record<string, string>)[c] ?? c

  const findingsHtml = report.findings.length === 0
    ? `<div style="padding:24px;text-align:center;color:#94a3b8;background:#0f172a;border:1px solid #1e293b;border-radius:8px;">
         No findings in the last 24h. All clear.
       </div>`
    : report.findings.map(f => `
        <div style="margin-bottom:16px;padding:16px;background:#0f172a;border:1px solid ${f.severity === 'critical' ? '#7f1d1d' : f.severity === 'warn' ? '#78350f' : '#1e293b'};border-radius:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <div>
              ${severityBadge(f.severity)}
              <span style="color:#94a3b8;font-size:11px;margin-left:8px;text-transform:uppercase;letter-spacing:0.05em;">${escapeHtml(categoryLabel(f.category))}</span>
            </div>
            ${typeof f.count === 'number' ? `<span style="color:#cbd5e1;font-size:11px;font-family:monospace;">×${f.count}</span>` : ''}
          </div>
          <div style="font-size:14px;font-weight:600;color:#f1f5f9;margin-bottom:4px;">${escapeHtml(f.title)}</div>
          <div style="font-size:12px;color:#94a3b8;margin-bottom:${f.samples?.length ? '12px' : '0'};">${escapeHtml(f.detail)}</div>
          ${f.samples && f.samples.length > 0 ? `
            <details style="margin-top:8px;">
              <summary style="cursor:pointer;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;">Samples (${f.samples.length})</summary>
              <pre style="margin-top:8px;padding:8px;background:#020617;color:#cbd5e1;border-radius:4px;font-size:11px;overflow-x:auto;font-family:'Courier New',monospace;line-height:1.5;">${escapeHtml(JSON.stringify(f.samples, null, 2))}</pre>
            </details>
          ` : ''}
        </div>
      `).join('\n')

  const failedChecksHtml = report.meta.failed_checks.length > 0
    ? `<div style="margin-top:24px;padding:12px;background:#1f1b16;border:1px solid #78350f;border-radius:6px;">
         <div style="font-size:12px;font-weight:600;color:#fed7aa;margin-bottom:6px;">⚠ ${report.meta.failed_checks.length} check(s) failed to run</div>
         <ul style="margin:0;padding-left:20px;font-size:11px;color:#cbd5e1;">
           ${report.meta.failed_checks.map(f => `<li><code>${escapeHtml(f.check)}</code> — ${escapeHtml(f.error)}</li>`).join('')}
         </ul>
       </div>`
    : ''

  const content = `
    <h2 style="margin:0 0 8px;color:#f1f5f9;font-size:24px;">Daily Security Audit</h2>
    <p style="margin:0 0 4px;color:#94a3b8;font-size:13px;">
      Generated ${escapeHtml(new Date(report.generatedAt).toLocaleString('en-US', { timeZone: 'America/Chicago', timeStyle: 'short', dateStyle: 'medium' }))} CT.
    </p>
    <p style="margin:0 0 24px;color:#64748b;font-size:11px;">
      24h window: ${escapeHtml(new Date(report.rangeStart).toISOString())} → ${escapeHtml(new Date(report.rangeEnd).toISOString())}
    </p>

    <div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;">
      <div style="flex:1;min-width:80px;padding:12px;background:${report.summary.critical > 0 ? '#7f1d1d' : '#1e293b'};border-radius:6px;text-align:center;">
        <div style="font-size:24px;font-weight:700;color:${report.summary.critical > 0 ? '#fecaca' : '#cbd5e1'};">${report.summary.critical}</div>
        <div style="font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-top:2px;">Critical</div>
      </div>
      <div style="flex:1;min-width:80px;padding:12px;background:${report.summary.warn > 0 ? '#78350f' : '#1e293b'};border-radius:6px;text-align:center;">
        <div style="font-size:24px;font-weight:700;color:${report.summary.warn > 0 ? '#fed7aa' : '#cbd5e1'};">${report.summary.warn}</div>
        <div style="font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-top:2px;">Warn</div>
      </div>
      <div style="flex:1;min-width:80px;padding:12px;background:#1e293b;border-radius:6px;text-align:center;">
        <div style="font-size:24px;font-weight:700;color:#cbd5e1;">${report.summary.info}</div>
        <div style="font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-top:2px;">Info</div>
      </div>
    </div>

    ${findingsHtml}
    ${failedChecksHtml}

    <p style="margin:32px 0 0;color:#64748b;font-size:11px;line-height:1.6;">
      This is the single end-of-market-close audit digest. Severe findings that need immediate action are escalated via the existing bug-drain spot alerts — they don't wait for this email.
    </p>
  `

  const delivery = alertDeliveryOpts({
    entityId: `security_audit_${new Date(report.generatedAt).toISOString().split('T')[0]}`,
    tags: [
      { name: 'category', value: 'bug_drain' },
      { name: 'kind', value: 'security_audit' },
      { name: 'worst_severity', value: worst.toLowerCase() },
    ],
  })
  return safeSendEmail({
    to: opts.to,
    subject,
    ...delivery,
    html: baseTemplate(content),
  })
}

export interface DailyWireCardInput {

  kind: 'evaluation' | 'funded'

  accountNumber: string

  sizeLabel: string

  balance: number

  startingBalance: number

  profitTargetDollars: number

  profitTargetBalance: number

  todayPnl: number

  peakBalance: number

  trailingFloor: number

  accountStyle?: 'track' | 'street' | string | null

  billingStyle?: string | null

  daysTraded: number

  winningDays?: number

  minTradingDays?: number

  minWinningDays?: number

  payoutEligible?: number

  payoutMax?: number
}

export interface DailyWireEmailInput {
  to: string
  name: string

  dateLabel: string
  cards: DailyWireCardInput[]

  unsubscribeUrl: string
}

function fmtUsd(n: number, opts?: { signed?: boolean }): string {
  const rounded = Math.round(n)
  const abs = Math.abs(rounded).toLocaleString('en-US')
  if (opts?.signed && rounded > 0) return `+$${abs}`
  if (rounded < 0) return `-$${abs}`
  return `$${abs}`
}

function dailyWireStatCard(opts: {
  label: string
  value: string

  tone?: 'pos' | 'neg'
}): string {
  const color = opts.tone === 'pos' ? '#2ee6a6' : opts.tone === 'neg' ? '#ff5d5d' : '#ffffff'
  return `
    <td valign="top" width="33.33%" style="padding: 6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1a1a1a;border:1px solid #262626;border-radius:10px;">
        <tr><td style="padding:14px 12px;text-align:center;font-family:${EMAIL_FONT};">
          <div style="color:#8f8f8f;font-size:10px;font-weight:700;letter-spacing:0.10em;text-transform:uppercase;margin-bottom:6px;">${escapeHtml(opts.label)}</div>
          <div style="color:${color};font-size:18px;font-weight:700;font-family:'SF Mono',Monaco,Consolas,monospace;">${opts.value}</div>
        </td></tr>
      </table>
    </td>`
}

function dailyWireAccountBlock(card: DailyWireCardInput): string {
  const netProfit = card.balance - card.startingBalance
  const bufferToFloor = card.balance - card.trailingFloor
  const isFunded = card.kind === 'funded'
  const kindLabel = isFunded ? 'Funded' : 'Evaluation'

  const styleStr = (card.accountStyle || '').toLowerCase()
  const isDieselCard = styleStr === 'street' && (card.billingStyle || '').toLowerCase() === 'instant'
  const floorLabel = styleStr === 'street' && !isDieselCard ? 'End-of-day Floor'
    : styleStr === 'street' || styleStr === 'track' ? 'Trailing Floor'
    : 'Drawdown Floor'

  let middleRow: string
  if (isFunded) {
    const minT = card.minTradingDays ?? 8
    const minW = card.minWinningDays ?? 6
    const winning = card.winningDays ?? 0
    const eligible = card.payoutEligible ?? Math.max(0, netProfit)
    const cap = card.payoutMax ?? PAYOUT_RULES.MAX_PAYOUT
    const capped = Math.min(eligible, cap)
    const tDone = card.daysTraded >= minT
    const wDone = winning >= minW
    middleRow = `
        <tr>
          ${dailyWireStatCard({ label: 'Trading Days', value: `${card.daysTraded} / ${minT}`, tone: tDone ? 'pos' : undefined })}
          ${dailyWireStatCard({ label: 'Winning Days', value: `${winning} / ${minW}`, tone: wDone ? 'pos' : undefined })}
          ${dailyWireStatCard({ label: 'Payout Eligible', value: capped > 0 ? `${fmtUsd(capped)} / ${fmtUsd(cap)}` : '$0', tone: capped >= cap ? 'pos' : undefined })}
        </tr>`
  } else {
    const distanceToTarget = card.profitTargetBalance - card.balance
    middleRow = `
        <tr>
          ${dailyWireStatCard({ label: 'Profit Target', value: fmtUsd(card.profitTargetBalance) })}
          ${dailyWireStatCard({ label: 'To Target', value: distanceToTarget > 0 ? fmtUsd(distanceToTarget) : 'Hit ✓', tone: distanceToTarget > 0 ? undefined : 'pos' })}
          ${dailyWireStatCard({ label: 'Days Traded', value: String(card.daysTraded) })}
        </tr>`
  }

  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0e0e0e;border:1px solid #1e1e1e;border-radius:14px;margin:0 0 22px 0;">
    <tr><td style="padding:18px 14px 6px 14px;text-align:center;">
      <div style="color:#8f8f8f;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;font-family:${EMAIL_FONT};">${escapeHtml(card.sizeLabel)} ${kindLabel}</div>
      <div style="color:#ffffff;font-size:14px;font-weight:600;margin-top:6px;font-family:'SF Mono',Monaco,Consolas,monospace;word-break:break-all;">${escapeHtml(card.accountNumber)}</div>
    </td></tr>
    <tr><td style="padding:0 8px 14px 8px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          ${dailyWireStatCard({ label: 'Balance', value: fmtUsd(card.balance) })}
          ${dailyWireStatCard({ label: 'Net Profit', value: fmtUsd(netProfit, { signed: true }), tone: netProfit > 0 ? 'pos' : netProfit < 0 ? 'neg' : undefined })}
          ${dailyWireStatCard({ label: 'Today P&L', value: fmtUsd(card.todayPnl, { signed: true }), tone: card.todayPnl > 0 ? 'pos' : card.todayPnl < 0 ? 'neg' : undefined })}
        </tr>
        ${middleRow}
        <tr>
          ${dailyWireStatCard({ label: 'Peak Balance', value: fmtUsd(card.peakBalance) })}
          ${dailyWireStatCard({ label: floorLabel, value: fmtUsd(card.trailingFloor) })}
          ${dailyWireStatCard({ label: 'Buffer to Floor', value: fmtUsd(bufferToFloor, { signed: true }), tone: bufferToFloor > 0 ? 'pos' : 'neg' })}
        </tr>
      </table>
    </td></tr>
  </table>`
}

export async function sendDailyWireEmail(input: DailyWireEmailInput) {
  if (!input.cards.length) return
  const name = escapeHtml(input.name || 'there')
  const dashboardUrl = `${APP_URL}/dashboard`
  const accountBlocks = input.cards.map(dailyWireAccountBlock).join('')
  const multi = input.cards.length > 1
  const evalCount = input.cards.filter(c => c.kind === 'evaluation').length
  const fundedCount = input.cards.length - evalCount
  const onlyFunded = fundedCount > 0 && evalCount === 0
  const onlyEval = evalCount > 0 && fundedCount === 0
  const snapshotNoun = onlyFunded
    ? (multi ? `your ${input.cards.length} active funded accounts` : `your active funded account`)
    : onlyEval
      ? (multi ? `your ${input.cards.length} active evaluations` : `your active evaluation`)
      : `your ${input.cards.length} active accounts`
  const closingLine = onlyFunded
    ? `Stay disciplined. Every day above the floor protects the payout cycle.`
    : `Stay disciplined. Every day above the floor is a day closer to funded.`
  const footerNoun = onlyFunded
    ? 'funded account'
    : onlyEval
      ? 'evaluation account'
      : 'Pilot account'
  const eyebrow = `Daily Wire · ${escapeHtml(input.dateLabel)}`

  const content = `
    ${bodyText(`Hey ${name},`)}
    ${bodyText(`Here's your end-of-session snapshot for ${snapshotNoun}. Simulated execution — your trade log is on the dashboard.`)}
    ${accountBlocks}
    ${ctaButton('Open dashboard', dashboardUrl, 'primary')}
    ${bodyText(closingLine, { color: '#8f8f8f', size: 13, align: 'center' })}
    <p style="margin: 22px 0 0 0; font-size: 11px; line-height: 1.6; color: #555555; text-align: center; font-family: ${EMAIL_FONT};">
      You're receiving this because you have an active Pilot ${footerNoun}.
      <a href="${input.unsubscribeUrl}" style="color: #777777; text-decoration: underline;">Unsubscribe from Daily Wire</a>.
    </p>
  `

  return safeSendEmail({
    to: input.to,
    subject: `Pilot Daily Wire — ${input.dateLabel}`,
    html: emailShell(content, {
      eyebrow,
      title: 'Your daily snapshot.',
      subtitle: 'Closed P&L, your drawdown floor, and your distance to the profit target.',
    }),
  })
}

export async function sendResetLaunchAnnouncementEmail(input: {
  to: string
  name: string
  eligibleAccounts: Array<{
    accountSize: number
    accountType: 'evaluation' | 'funded' | string
    volHeader?: string | null
    priceUsd: number
    resetEligibleUntil: string
  }>
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const dashboardUrl = `${APP_URL}/dashboard/resets`

  const sorted = [...input.eligibleAccounts].sort((a, b) => {
    if (a.accountType !== b.accountType) return a.accountType === 'funded' ? -1 : 1
    return new Date(a.resetEligibleUntil).getTime() - new Date(b.resetEligibleUntil).getTime()
  })
  const accountRows = sorted.map(a => {
    const sizeLabel = `$${Math.round(a.accountSize / 1000)}K`
    const kindLabel = a.accountType === 'funded' ? 'Funded' : 'Evaluation'
    const headerStr = a.volHeader ? ` — ${escapeHtml(a.volHeader)}` : ''
    const expires = new Date(a.resetEligibleUntil)
    const hoursLeft = Math.max(0, Math.round((expires.getTime() - Date.now()) / 3600_000))
    return {
      label: `${sizeLabel} ${kindLabel}${headerStr}`,
      value: `$${a.priceUsd.toFixed(2)} · ${hoursLeft}h left`,
      valueMono: true,
    }
  })

  const fundedCount = input.eligibleAccounts.filter(a => a.accountType === 'funded').length
  const evalCount = input.eligibleAccounts.length - fundedCount

  const leadFunded = fundedCount > 0
  const eyebrow = 'Account resets — now better'
  const title = leadFunded ? 'Funded resets are live.' : 'Eval resets just got cheaper.'
  const subtitle = leadFunded
    ? 'Failed a funded account? Reset it for a flat $399 within 72 hours of the breach.'
    : 'Eval resets are now 40% off the original price — up from 35%.'

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Two updates to the reset offer worth your attention:`)}
    ${statTable({ eyebrow: 'What changed', rows: [
      { label: 'Funded resets', value: '$399 flat · 72h', valueColor: '#DC143C' },
      { label: 'Eval resets', value: '40% off · 72h', valueColor: '#10b981' },
    ]})}
    ${bodyText(`<strong style="color:#fff;">Funded resets</strong> are brand new — if you breached your drawdown line on a funded account, you can now flip it back to active for a flat <strong style="color:#fff;">$399</strong> without losing your Vol credentials, history, or progress towards the next cycle.`)}
    ${bodyText(`<strong style="color:#fff;">Eval resets</strong> moved from 35% off to <strong style="color:#fff;">40% off</strong> the original purchase price. Same 72-hour window from breach.`)}
    ${accountRows.length > 0 ? statTable({
      eyebrow: `Your eligible accounts (${input.eligibleAccounts.length})`,
      rows: accountRows,
    }) : ''}
    ${ctaButton('See my reset offers', dashboardUrl, 'primary')}
    ${noticeCard({
      title: 'How it works',
      body: 'Click through to the resets tab, pay with card (Authorize.net) — your account flips back to active in under a minute. Trading days, winning days, balance, and drawdown floor all reset. Same login, same Vol header, same trading rules.',
      accent: '#DC143C',
    })}
    ${bodyText(`Questions? Reply to this email or hit <a href="mailto:support@example.com" style="color:#DC143C;text-decoration:none;">support@example.com</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    <p style="margin: 22px 0 0 0; font-size: 11px; line-height: 1.6; color: #555555; text-align: center; font-family: ${EMAIL_FONT};">
      You're receiving this because you have ${fundedCount > 0 && evalCount > 0 ? 'eligible funded and eval accounts' : leadFunded ? 'one or more eligible funded accounts' : 'one or more eligible evaluation accounts'} inside the 72-hour reset window.
    </p>
  `

  return safeSendEmail({
    to: input.to,
    subject: leadFunded
      ? `Funded resets are live — your accounts are eligible`
      : `Your eval reset just got cheaper (40% off)`,
    html: emailShell(content, { eyebrow, title, subtitle }),
    headers: {
      'List-Unsubscribe': `<mailto:unsubscribe@example.com>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    tags: [{ name: 'category', value: 'reset_launch_announcement' }],
  })
}

export async function sendTrustpilotReviewRequestEmail(input: {
  to: string
  name: string
  totalAmountUsd: number
  payoutCount: number
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const reviewUrl = `https://example.com/social`

  const traderTakeMin = Math.round(input.totalAmountUsd * 0.8)
  const payoutLabel = input.payoutCount === 1 ? 'payout' : 'payouts'

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`You've been through our payout flow already — that puts you in a small group of traders who actually know what it's like getting paid by us. We're asking a quick favor.`)}
    ${statTable({ eyebrow: 'Your track record at Pilot', rows: [
      { label: input.payoutCount === 1 ? 'Approved payout' : 'Approved payouts', value: String(input.payoutCount), valueMono: true },
      { label: 'Approved (gross)', value: `$${input.totalAmountUsd.toLocaleString()}`, valueMono: true },
      { label: 'In your pocket (after split)', value: `at least $${traderTakeMin.toLocaleString()}`, valueColor: '#10b981', valueMono: true },
    ]})}
    ${bodyText(`Your split is 80% on legacy accounts and 90% on accounts purchased after our June 7 upgrade, so your actual take may be higher than shown.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    ${noticeCard({
      title: '⭐ Drop us a Trustpilot review',
      accent: '#00b67a',
      body: `Honest reviews from real funded traders are the single biggest thing that helps the next trader pick Pilot over a sketchier firm. Even one sentence helps.`,
    })}
    ${ctaButton('Review on Trustpilot', reviewUrl, 'primary')}
    ${bodyText(`Thanks — seriously. Reviews from people who've actually been paid are worth a lot more than anything we could say about ourselves.`, { color: '#b8b8b8' })}
    ${bodyText(`— The Pilot team`, { color: '#8f8f8f', size: 13, align: 'center' })}
    <p style="margin: 22px 0 0 0; font-size: 11px; line-height: 1.6; color: #555555; text-align: center; font-family: ${EMAIL_FONT};">
      You're receiving this because at least one of your ${payoutLabel} has been approved or paid. One-time ask — not a recurring list.
    </p>
  `

  return safeSendEmail({
    to: input.to,
    subject: `A quick favor — Trustpilot review for Pilot`,
    html: emailShell(content, {
      eyebrow: 'Trustpilot · review request',
      title: 'Quick favor.',
      subtitle: `One honest sentence from a paid trader goes further than anything we could say.`,
    }),
    headers: {
      'List-Unsubscribe': `<mailto:unsubscribe@example.com>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    tags: [{ name: 'category', value: 'trustpilot_review_blast' }],
  })
}

export function renderPayoutsInstantLaunchEmail(input: {
  name: string
}): { subject: string; html: string } {
  const escapedName = escapeHtml(input.name || 'there')
  const payoutsUrl = `${APP_URL}/dashboard/payouts`
  const rulesUrl = `${APP_URL}/rules`

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Two things worth your minute:`)}
    ${statTable({ eyebrow: 'Time to your bank (once approved)', rows: [
      { label: 'ACH / domestic wire', value: '5 min – 24h', valueMono: true },
      { label: 'International (Wise)', value: '1–3 business days', valueMono: true },
    ]})}
    ${bodyText(`<strong style="color:#fff;">Instant payouts are live.</strong> Clean payouts now clear in under an hour and dispatch immediately on your selected rail (ACH, domestic wire, or Wise) — no waiting on a manual queue.`)}
    ${noticeCard({
      title: '⚠️ Before you request a payout — a reminder of the rules',
      accent: '#DC143C',
      body: `Nothing below is new — these are the rules that have always been in place. The evaluator is fast but zero-leniency. Most denials come from the same handful of mistakes — none of them are worth the rejection.`,
    })}
    ${statTable({ eyebrow: 'The rules that get payouts denied', rows: [
      { label: '1. Minimum days', value: '8 trading · 6 winning' },
      { label: '2. Min profit / winning day', value: '$130+', valueMono: true },
      { label: '3. Payout cycle range', value: '$500 – $2,500 (by account size)', valueMono: true },
      { label: '4. Open positions at submit', value: 'Close them first' },
      { label: '5. Profit concentration', value: 'Spread wins across trades' },
    ]})}
    ${bodyText(`On profit concentration: if one trade carries 75%+ of your gross cycle winnings (or your top two combined carry 90%+), the payout is denied on its own - no other flag required. Keep wins spread across multiple sessions.`)}
    ${bodyText(`The evaluator also flags <strong style="color:#fff;">gambling-style trading</strong> — doubling down after losses, all-in single trades, or back-to-back oversized positions. Severe flags are an auto-deny with no human override. If your trading has been clean and consistent, this won't touch you.`)}
    ${bodyText(`Profit split depends on your account tier (keyed on when your evaluation was purchased): purchases on or after June 7, 2026 at 6:00 PM Pacific keep <strong style="color:#fff;">90%</strong> of the requested amount (Pilot retains 10%); accounts funded before that time keep <strong style="color:#fff;">80%</strong> (Pilot retains 20%). Account resets to base stats after each request — fresh drawdown, fresh day counters, same login.`)}
    ${ctaButton('Request a payout', payoutsUrl, 'primary')}
    ${bodyText(`Full rules: <a href="${rulesUrl}" style="color:#DC143C;text-decoration:none;">${rulesUrl.replace(/^https?:\/\//, '')}</a>`, { color: '#b8b8b8', size: 13, align: 'center' })}
    ${bodyText(`Questions? Reply to this email or hit <a href="mailto:support@example.com" style="color:#DC143C;text-decoration:none;">support@example.com</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    <p style="margin: 22px 0 0 0; font-size: 11px; line-height: 1.6; color: #555555; text-align: center; font-family: ${EMAIL_FONT};">
      You're receiving this because you have an active Pilot trading account. One-time announcement — not a recurring list.
    </p>
  `

  return {
    subject: 'Instant payouts are live — and the rules that get them denied',
    html: emailShell(content, {
      eyebrow: 'Payouts · sub-1-hour clearance',
      title: 'Instant payouts are live.',
      subtitle: 'Read the rules before you submit. They drive 90% of denials.',
    }),
  }
}

export async function sendPayoutsInstantLaunchEmail(input: {
  to: string
  name: string
}) {
  const rendered = renderPayoutsInstantLaunchEmail({ name: input.name })
  return safeSendEmail({
    to: input.to,
    subject: rendered.subject,
    html: rendered.html,
    headers: {
      'List-Unsubscribe': `<mailto:unsubscribe@example.com>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    tags: [{ name: 'category', value: 'payouts_instant_launch_blast' }],
  })
}

export async function sendTradeseaOrderReceivedEmail(input: {
  to: string
  name: string
  accountSize: number
  amountUsd: number
  orderId: string
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const sizeLabel = input.accountSize % 1000 === 0
    ? `$${Math.round(input.accountSize / 1000)}K`
    : `$${input.accountSize.toLocaleString()}`
  const amountFmt = `$${input.amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Your payment went through — your <strong style="color:#fff;">${sizeLabel} Tradesea</strong> account is being provisioned on the Rithmic network now.`)}
    ${statTable({ eyebrow: 'Order received', rows: [
      { label: 'Plan', value: `${sizeLabel} Tradesea` },
      { label: 'Amount', value: amountFmt, valueMono: true },
      { label: 'Order ID', value: escapeHtml(input.orderId), valueMono: true },
    ]})}
    ${noticeCard({
      title: 'When do I get my login?',
      body: `Rithmic creates accounts through their <strong style="color:#fbbf24;">batch file pipeline</strong>, not instantly. Your credentials arrive in a <strong style="color:#fff;">separate email</strong> — typically within a few hours on market days. Rithmic does NOT process files on Saturdays, so weekend purchases activate <strong style="color:#fff;">Sunday afternoon or Monday</strong>.`,
    })}
    ${bodyText(`No action needed from you — we'll email your credentials the moment Rithmic confirms the account.`, { color: '#8f8f8f', size: 13 })}
    ${ctaButton('Go to Dashboard', `${APP_URL}/dashboard`, 'secondary')}
  `

  return safeSendEmail({
    to: input.to,
    subject: `Order received — your ${sizeLabel} Tradesea account is being provisioned`,
    html: emailShell(content, {
      eyebrow: 'Tradesea · Order received',
      title: 'Payment confirmed.',
      subtitle: `Your ${sizeLabel} Tradesea account is on its way — credentials come in a separate email.`,
    }, { logoMode: 'dark', logoText: 'Tradesea' }),
  })
}

export async function sendTradeseaAccountCreatedEmail(input: {
  to: string
  name: string
  externalUserId: string
  externalAccountId: string
  password: string
  accountSize: number
  accountType: 'evaluation' | 'funded'

  accountStyle?: 'track' | 'street' | string | null

  billingStyle?: string | null

  generation?: Generation

  splitBasisAt?: string | null

  fundedCreatedAt?: string | null

  drawdownMode?: 'trailing' | 'eod'
}) {
  const escapedName = escapeHtml(input.name)
  const sizeLabel = input.accountSize % 1000 === 0
    ? `$${Math.round(input.accountSize / 1000)}K`
    : `$${input.accountSize.toLocaleString()}`
  const typeLabel = input.accountType === 'funded' ? 'funded' : 'evaluation'
  const isFunded = input.accountType === 'funded'

  const credItems: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'Account ID',  value: input.externalAccountId, mono: true },
    { label: 'User ID',     value: input.externalUserId,    mono: true },
    { label: 'Password',    value: input.password,          mono: true },
  ]

  const isStreet = (input.accountStyle || '').toLowerCase() === 'street'
  const styleTyped: 'track' | 'street' = isStreet ? 'street' : 'track'
  const rules = getAccountRules(input.accountSize, styleTyped)
  const usesEod = input.drawdownMode
    ? input.drawdownMode === 'eod'
    : streetAccountUsesEodDrawdown(styleTyped, {
        billingStyle: input.billingStyle,
        createdAt: input.fundedCreatedAt,
      })
  const splitLabel = profitSplitLabel(input.splitBasisAt)
  const maxGross = accountMaxPayoutGross(input.accountSize, input.splitBasisAt, input.generation)
  const maePct = maeDenyPct(styleTyped, input.generation, input.fundedCreatedAt)
  const consistencyPct = isStreet ? rules.fundedConsistencyPct : null

  const fundedRulesTable = isFunded ? statTable({
    eyebrow: 'Your funded account rules',
    rows: [
      { label: 'Profit split', value: splitLabel },
      { label: 'Payout per cycle', value: `$500–$${maxGross.toLocaleString()}`, valueMono: true },
      { label: usesEod ? 'End-of-day drawdown' : 'Trailing drawdown (intraday)',
        value: usesEod ? 'Floor moves up at session close only' : 'Floor trails your peak in real time' },
      ...(isStreet && typeof consistencyPct === 'number'
        ? [{ label: 'Payout consistency', value: `${consistencyPct}% best day (auto-deny)`, valueColor: '#ef4444' }]
        : []),
      { label: 'Single-trade MAE limit', value: `${maePct}% of drawdown`, valueColor: '#ef4444' },
      { label: 'Contract limit', value: formatContractLimit(rules.fundedContracts), valueMono: true },
    ],
  }) : ''

  const agreementLabel = isFunded ? 'Funded Account Agreement' : 'account agreement'

  const content = `
    ${bodyText(escapedName ? `Hey ${escapedName},` : 'Hey,')}
    ${bodyText(`Your <strong style="color:#fff;">${sizeLabel} Tradesea ${typeLabel}</strong> account is live on Rithmic. Credentials below — save them somewhere safe.`)}

    ${credentialsCard({ items: credItems })}

    ${noticeCard({
      title: `STEP 0 — Sign your ${agreementLabel}`,
      body: `Before you can trade, open your <a href="${APP_URL}/dashboard" style="color:#fbbf24;text-decoration:none;">Pilot dashboard</a> and sign the per-account ${agreementLabel} for this account. The account stays gated until it's signed. <strong style="color:#fbbf24;">One-time step.</strong>`,
    })}

    ${noticeCard({
      title: 'Where to trade',
      body: `Tradesea accounts run on the <strong style="color:#fbbf24;">Rithmic</strong> network — they do NOT work in DeepCharts. Trade on <strong style="color:#fbbf24;">tradesea.ai</strong> or any Rithmic-compatible platform (R|Trader Pro, Quantower, etc.). Same credentials work everywhere.`,
    })}

    ${ctaButton('Go to tradesea.ai', 'https://tradesea.ai', 'primary')}
    ${ctaButton('Go to Dashboard', `${APP_URL}/dashboard`, 'secondary')}

    ${fundedRulesTable}

    ${bodyText(`You can track this account — balance, drawdown, and status — on your <a href="${APP_URL}/dashboard" style="color:#DC143C;text-decoration:none;">Pilot dashboard</a>. Live order entry and fills happen on the Rithmic side.`, { color: '#8f8f8f', size: 13 })}
  `

  return safeSendEmail({
    to: input.to,
    subject: `Your ${sizeLabel} Tradesea account is live`,
    html: emailShell(
      content,
      {
        eyebrow: 'Tradesea',
        title: 'You’re in.',
        subtitle: `${sizeLabel} ${typeLabel} on Rithmic, ready to trade.`,
      },
      { logoMode: 'dark', logoText: 'Tradesea' },
    ),
  })
}

export async function sendWealthchartsAccountCreatedEmail(input: {
  to: string
  name: string
  accountId: string
  password?: string
  accountSize: number
  accountType: 'evaluation' | 'funded'

  accountStyle?: string

  billingStyle?: string
  platformUrl?: string
}) {
  const escapedName = escapeHtml(input.name)
  const sizeLabel = input.accountSize % 1000 === 0
    ? `$${Math.round(input.accountSize / 1000)}K`
    : `$${input.accountSize.toLocaleString()}`
  const typeLabel = input.accountType === 'funded' ? 'Funded' : 'Evaluation'

  const brand = input.accountStyle === 'street'
    ? (input.billingStyle === 'instant' ? 'Diesel' : 'Electric')
    : 'Gas'
  const accountLabel = `${sizeLabel} ${brand} ${typeLabel}`
  const platformUrl = input.platformUrl || 'https://app.wealthcharts.com/login'

  const credItems: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'Account',     value: accountLabel },
    { label: 'Login email', value: input.to,         mono: true },
    { label: 'Account ID',  value: input.accountId,  mono: true },
  ]

  const content = `
    ${bodyText(escapedName ? `Hey ${escapedName},` : 'Hey,')}
    ${bodyText(`Your <strong style="color:#fff;">${accountLabel}</strong> account on WealthCharts has been granted. Your account details are below.`)}

    ${noticeCard({
      title: 'Your password comes from WealthCharts — not from us',
      body: `WealthCharts creates your login and emails your password directly, so it is not in this email. <strong style="color:#fff;">Look for a separate email whose sender is WealthCharts</strong> — not Pilot, so it will not land in this thread (check spam/promotions too). Your login email is <strong style="color:#fff;">${input.to}</strong>. <strong style="color:#fff;">If nothing arrives within 15 minutes, reply to this email</strong> and we'll chase it with WealthCharts — we cannot set or reset that password ourselves.`,
    })}

    ${credentialsCard({ items: credItems })}

    ${bodyText(`<strong style="color:#fff;">One WealthCharts login covers every Pilot account you own.</strong> They all sit under the same WealthCharts user, so the account selector on the order ticket is what decides which account a trade lands on — check it before you send an order. A fill on an account you weren't watching is almost always that selector (or your own copier mirroring onto a sibling account), not a platform error.`)}
    ${bodyText(`WealthCharts accounts run on the <strong style="color:#fbbf24;">WealthCharts</strong> platform — they do NOT work in DeepCharts.`, { color: '#8f8f8f', size: 13 })}

    ${ctaButton('Open WealthCharts', platformUrl, 'primary')}
  `

  return safeSendEmail({
    to: input.to,
    subject: `Your ${accountLabel} account on WealthCharts is live`,
    html: emailShell(
      content,
      {
        eyebrow: 'WealthCharts',
        title: 'You’re in.',
        subtitle: `${accountLabel} on WealthCharts, ready to trade.`,
      },
      { logoMode: 'dark', logoText: 'WealthCharts' },
    ),
  })
}

export async function sendTradeseaGrantFailureRefundEmail(input: {
  to: string
  name: string
  accountSize: number
  amountUsd: number

  refundTransId?: string
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const sizeLabel = input.accountSize % 1000 === 0
    ? `$${Math.round(input.accountSize / 1000)}K`
    : `$${input.accountSize.toLocaleString()}`
  const amountFmt = `$${input.amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  const rows: Array<{ label: string; value: string; valueMono?: boolean; valueColor?: string }> = [
    { label: 'Refunded', value: amountFmt, valueColor: '#10b981', valueMono: true },
    { label: 'Plan',     value: `${sizeLabel} Tradesea` },
  ]
  if (input.refundTransId) {
    rows.push({ label: 'Reference', value: input.refundTransId, valueMono: true })
  }

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`We hit a problem creating your <strong style="color:#fff;">${sizeLabel} Tradesea</strong> account just now — your card has been refunded in full. Nothing else needed from you.`)}
    ${statTable({ eyebrow: 'Refund issued', rows })}
    ${bodyText(`Card refunds typically post back to your account within 3–5 business days, depending on your bank.`, { color: '#8f8f8f', size: 13 })}
    ${bodyText(`If you'd like to try again or need help, reply to this email or hit support on Discord.`, { color: '#8f8f8f', size: 13 })}
  `

  return safeSendEmail({
    to: input.to,
    subject: `Tradesea purchase refunded — ${amountFmt}`,
    html: emailShell(content, {
      eyebrow: 'Tradesea',
      title: 'Refund on the way.',
      subtitle: `${amountFmt} reversed — your card will see the credit in a few business days.`,
    }, { logoMode: 'dark', logoText: 'Tradesea' }),
  })
}

export async function sendTradeseaLaunchAnnouncementEmail(to: string, name?: string) {
  const escapedName = escapeHtml(name || 'there')
  const accountsUrl = `${APP_URL}/accounts`

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`<strong style="color:#fff;">Tradesea is live.</strong> Our third platform is now purchasable — evals running on the <strong style="color:#fff;">Rithmic</strong> network, tradeable on tradesea.ai or in R|Trader Pro.`)}
    ${statTable({ eyebrow: 'Tradesea eval pricing — one-time', rows: TRADESEA_STANDARD_EVAL_PRICING.map(t => ({
      label: `$${t.sizeKey.replace('k', 'K')} eval`,
      value: `$${t.priceUsd}`,
      valueMono: true,
    })) })}
    ${bodyText(`${tradeseaPremiumNote()}.`, { color: '#8f8f8f', size: 13 })}
    ${bodyText(`Same payout pipeline as every Pilot account — same eligibility floors, same evaluator, same payout rails. Pass the eval, get funded, get paid.`)}
    ${noticeCard({
      title: 'Where you trade',
      body: `Tradesea accounts run on the <strong style="color:#fbbf24;">Rithmic</strong> network. Trade on <strong style="color:#fbbf24;">tradesea.ai</strong> or in <strong style="color:#fbbf24;">R|Trader Pro</strong> (<a href="https://downloads.rithmic.com/rtraderpro.msi" style="color:#fbbf24;text-decoration:none;">download</a>) — your credentials arrive by email after purchase.`,
    })}
    ${ctaButton('Get a Tradesea eval', accountsUrl, 'primary')}
    ${bodyText(`Questions? Reply to this email or hit <a href="mailto:support@example.com" style="color:#DC143C;text-decoration:none;">support@example.com</a>.`, { color: '#8f8f8f', size: 13, align: 'center' })}
    <p style="margin: 22px 0 0 0; font-size: 11px; line-height: 1.6; color: #555555; text-align: center; font-family: ${EMAIL_FONT};">
      You're receiving this because you joined the Tradesea waitlist. One-time announcement — not a recurring list.
    </p>
  `

  return safeSendEmail({
    to,
    subject: 'Tradesea is live — evals from $70',
    html: emailShell(content, {
      eyebrow: 'Tradesea · Now live',
      title: 'Tradesea is live.',
      subtitle: 'Rithmic-backed evals from $70 — same payout pipeline, new platform.',
    }, { logoMode: 'dark', logoText: 'Tradesea' }),
    headers: {
      'List-Unsubscribe': `<mailto:unsubscribe@example.com>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    tags: [{ name: 'category', value: 'tradesea_launch_blast' }],
  })
}

export async function sendAutoLiquidateAlertEmail(input: {
  to: string
  name: string
  accountLabel: string
  accountType: string
  accountSize: number
  detectedAtIso: string
  externalAccountId?: string | null

  splitBasisAt?: string | null
  createdAt?: string | null
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const escapedLabel = escapeHtml(input.accountLabel)
  const isFunded = input.accountType === 'funded'

  const isLegacy = isLegacyAccount(input.splitBasisAt ?? input.createdAt ?? null)
  const { getResetPriceUsd } = await import('./stripe')

  const fundedResetUsd = getResetPriceUsd(input.accountSize, 'instant', 'funded') ?? 0
  const detectedAt = new Date(input.detectedAtIso).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZoneName: 'short',
  })

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Rithmic just flipped your <strong style="color:#fff;">${escapedLabel}</strong> account to <strong style="color:#fff;">Done For Day</strong> at ${escapeHtml(detectedAt)}. This is the auto-liquidate trigger — your drawdown line was breached.`)}
    ${noticeCard({
      title: 'What this means',
      accent: '#ef4444',
      body: isFunded
        ? (isLegacy
            ? `Your funded account is locked for the rest of today's session. Resets aren't available for accounts created before the 2026-06-07 update — to keep trading you'll need to purchase a new evaluation from your dashboard.`
            : `Your funded account is locked for the rest of today's session. You can reactivate it via the <strong style="color:#fff;">$${fundedResetUsd.toFixed(2)} funded reset</strong> — pay it on your dashboard to restore your starting balance and keep your existing funded account.`)
        : (isLegacy
            ? `Your evaluation is locked. Resets aren't available for accounts created before the 2026-06-07 update — to keep trading you'll need to purchase a new evaluation from your dashboard.`
            : `Your evaluation is locked. You have a 72-hour reset offer on your dashboard — pay the reset fee to wipe the slate, restore your starting balance, and keep your existing eval.`),
    })}
    ${ctaButton(isLegacy ? 'Purchase a new evaluation' : (isFunded ? 'Reactivate via funded reset' : 'Reset this evaluation'), `${APP_URL}/dashboard`, 'primary')}
    ${bodyText(`Detailed P&L + the next-step email arrive within the next sync window. ${platformContext('tradesea').loginHint}`, { color: '#8f8f8f', size: 13 })}
  `

  return safeSendEmail({
    to: input.to,
    subject: `Auto-liquidate triggered — ${escapedLabel}`,
    html: emailShell(content, {
      eyebrow: 'Auto-liquidate alert',
      title: 'Account locked.',
      subtitle: `Rithmic flipped ${escapedLabel} to Done For Day.`,
    }),
    tags: [{ name: 'category', value: 'auto_liquidate_alert' }],
  })
}

export async function sendCustomAdminEmail(input: {
  to: string
  name: string
  subject: string
  message: string

  idempotencyKey?: string
}) {
  const escapedName = escapeHtml(input.name || 'there')
  const paragraphs = input.message
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => bodyText(escapeHtml(p).replace(/\n/g, '<br/>')))
    .join('\n')

  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${paragraphs}
    ${bodyText(`If you have questions, reply to this email or contact support@example.com.`, { color: '#8f8f8f', size: 13 })}
  `

  return safeSendEmail({
    to: input.to,
    subject: input.subject,
    html: emailShell(content, {
      eyebrow: 'Pilot Firm',
      title: 'A message from our team.',
    }),
    replyTo: 'support@example.com',
    ...(input.idempotencyKey
      ? { idempotencyKey: input.idempotencyKey }
      : {}),
  })
}

export async function sendAffiliateDailyReportEmail(to: string, opts: {
  name: string

  dateLabel: string
  saleCount: number
  totalCents: number
  lines: Array<{ amountCents: number; label: string }>
}) {
  const fmtUsd = (cents: number) =>
    `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const escapedName = escapeHtml(opts.name || 'there')
  const plural = opts.saleCount === 1 ? 'commission' : 'commissions'

  const lineRows = opts.lines.map(l => `
      <tr>
        <td style="padding: 9px 0; text-align: left; color: #ffffff; font-size: 14px; font-weight: 700; font-family: 'SF Mono', Monaco, Consolas, monospace; border-bottom: 1px solid #1e1e1e; white-space: nowrap;">${fmtUsd(l.amountCents)}</td>
        <td style="padding: 9px 0 9px 16px; text-align: left; color: #b8b8b8; font-size: 14px; border-bottom: 1px solid #1e1e1e;">${escapeHtml(l.label)}</td>
      </tr>`).join('')

  const content = `
    ${bodyText(`Hi ${escapedName},`)}
    ${bodyText(`You have <strong style="color: #ffffff;">${opts.saleCount}</strong> new referral ${plural}.`)}
    ${bodyText(`You earned <strong style="color: #22c55e;">${fmtUsd(opts.totalCents)}</strong> in commissions on ${escapeHtml(opts.dateLabel)}.`)}
    ${bodyText(`These commissions have been credited to your affiliate balance — the breakdown is below:`, { color: '#8f8f8f', size: 14 })}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 4px 0 20px 0;">
      <tr>
        <td colspan="2" style="padding: 0 0 10px 0; font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #8f8f8f; border-bottom: 1px solid #1e1e1e;">Commission &nbsp;·&nbsp; Product</td>
      </tr>
      ${lineRows}
      <tr>
        <td style="padding: 12px 0 0 0; text-align: left; color: #22c55e; font-size: 15px; font-weight: 800; font-family: 'SF Mono', Monaco, Consolas, monospace; white-space: nowrap;">${fmtUsd(opts.totalCents)}</td>
        <td style="padding: 12px 0 0 16px; text-align: left; color: #ffffff; font-size: 14px; font-weight: 700;">Total — ${opts.saleCount} ${plural}</td>
      </tr>
    </table>
    ${ctaButton('View affiliate dashboard', `${APP_URL}/dashboard/affiliate`)}
    ${bodyText(`This is an automated daily report — it only arrives on days you have sales. Each report covers the 24 hours ending 5:00 PM PT on the report date; clawbacks and refunds are reconciled on your dashboard.`, { color: '#8f8f8f', size: 13 })}
    ${bodyText(`Please do not reply to this email. For questions contact <a href="mailto:support@example.com" style="color: #DC143C; text-decoration: none;">support@example.com</a>.`, { color: '#8f8f8f', size: 13 })}
  `

  return safeSendEmail({
    to,
    subject: `Affiliate Daily Report — ${opts.dateLabel}`,
    html: emailShell(content, {
      eyebrow: 'Affiliate Program',
      title: 'Daily sales report.',
      subtitle: `${opts.saleCount} ${plural} · ${fmtUsd(opts.totalCents)} earned on ${opts.dateLabel}`,
    }),
    tags: [{ name: 'category', value: 'affiliate_daily_report' }],
  })
}

export async function sendWcBalanceResetNoticeEmail(
  to: string,
  name: string,
  opts: {
    userId: string
    accountsUpdated: number
    payoutsPendingUsd: number
    grantedFreeAccount: boolean
  },
) {
  const escapedName = escapeHtml(name)
  const plural = opts.accountsUpdated === 1 ? 'account' : 'accounts'
  const content = `
    ${bodyText(`Hey ${escapedName},`)}
    ${bodyText(`Earlier today the balance on ${opts.accountsUpdated === 1 ? 'one of your funded accounts' : `${opts.accountsUpdated} of your funded accounts`} changed, and we want to explain exactly what happened — because the mix-up was on our side, and you deserve a straight answer.`)}
    ${bodyText(`Per the Pilot rulebook, the moment you submit a payout request your account resets to base stats — the balance returns to its starting size and a fresh cycle begins. That has always been the rule, and you can read it on our <a href="${APP_URL}/rules" style="color: #DC143C; text-decoration: none;">rules page</a>. Our WealthCharts integration failed to apply that reset when you submitted your recent payout request, so your ${plural} kept displaying profit that had already gone into payout processing. That was our mistake, and we're sorry for the confusion it caused.`)}
    ${bodyText(`This morning we applied the reset exactly as it should have happened at your request: only the profit your account held at the moment you submitted was cleared. Anything you've earned since your request is untouched and still in your account, and your drawdown was re-anchored to the fresh cycle at the same time.`)}
    ${statTable({ eyebrow: 'Where you stand', rows: [
      { label: 'Accounts updated', value: String(opts.accountsUpdated), valueMono: true },
      { label: 'Pending payout(s)', value: `$${opts.payoutsPendingUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`, valueColor: '#10b981', valueMono: true },
      { label: 'Payout status', value: 'Unaffected — still processing', valueColor: '#10b981' },
    ]})}
    ${opts.grantedFreeAccount ? noticeCard({
      title: 'A free $25K Electric — on us',
      accent: '#22c55e',
      body: `We know a surprise balance change is unsettling, even when the numbers are right. As a thank-you for your patience we've added a <strong>free $25,000 Electric evaluation</strong> (WealthCharts) to your dashboard. It's live now — no strings attached.`,
    }) : ''}
    ${ctaButton('View your accounts', `${APP_URL}/dashboard`, 'primary')}
    ${bodyText(`If anything about your numbers looks off, just reply to this email — a human reads every one, and we'll happily walk through your accounts line by line.`, { color: '#8f8f8f', size: 13, align: 'center' })}
  `
  return safeSendEmail({
    to,
    subject: `About today's balance change on your funded ${plural} — and a thank-you`,
    from: 'Pilot Support <support@example.com>',
    replyTo: 'support@example.com',
    html: emailShell(content, {
      eyebrow: 'Account update',
      title: 'What changed, and why.',
      subtitle: opts.grantedFreeAccount
        ? `Your payout is unaffected — and there's a free $25K inside.`
        : `Your payout is unaffected. Here's the full story.`,
    }),
    tags: [{ name: 'category', value: 'wc_balance_reset_notice' }],
    idempotencyKey: `wc-balance-reset-notice-2026-07-30-${opts.userId}`,
  })
}
