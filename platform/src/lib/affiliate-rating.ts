import Anthropic from '@anthropic-ai/sdk'
import { loadBotConfig } from './claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { redactPii } from './pii-redactor'
import { logClaudeEvent } from './claude-events'

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null

const SUPPORT_EMAIL_ADDRESS = process.env.SUPPORT_EMAIL || 'support@example.com'
const ESTIMATE_CENTS = 15

const SYSTEM_PROMPT = `You're triaging an affiliate application that came in via the Pilot Discord ticket.
The applicant answered 4 questions in free-form text:
  1. X / Twitter link (or "none")
  2. Instagram link (or "none")
  3. YouTube link (or "none")
  4. Community details (Discord/Telegram/etc + size)

Extract what they said and rate them. Be skeptical — most affiliate
applicants have tiny audiences, and we don't want to dilute commission
budget on dead links. Score generously when there's clear social proof
(real engagement, not vanity metrics).

STRICT JSON OUTPUT — no prose, no markdown fence:
{
  "score": <integer 0-100>,
  "tier": "high" | "medium" | "low" | "skip",
  "audience_summary": "<one sentence>",
  "platforms": {
    "x":         { "url": "<url or null>", "size_estimate": "<followers as you read it, or null>" },
    "instagram": { "url": "<url or null>", "size_estimate": "<...>" },
    "youtube":   { "url": "<url or null>", "size_estimate": "<...>" },
    "community": { "platform": "<platform name or null>", "size_estimate": "<member count, or null>" }
  },
  "strengths": ["<bullet>", ...],
  "concerns":  ["<bullet>", ...],
  "recommended_next_step": "<one of: 'invite to program', 'invite with probation', 'request more info', 'pass'>",
  "rationale": "<2-3 sentences>"
}

Rough scoring guide (use judgment, not strict thresholds):
- 80-100 = obvious yes (10K+ engaged followers anywhere, or large active community)
- 60-79  = probably yes (clear niche audience even if smaller numbers)
- 40-59  = maybe — request more info or invite with probation
- 20-39  = thin — likely pass
- 0-19   = no real audience / spammy / only "growing on TikTok"
- "skip" = applicant didn't actually answer, just asked another question`

export interface AffiliateRating {
  score: number
  tier: 'high' | 'medium' | 'low' | 'skip'
  audienceSummary: string
  platforms: Record<string, any>
  strengths: string[]
  concerns: string[]
  recommendedNextStep: string
  rationale: string
  rawAnswers: string
  costCents: number
}

export async function rateAffiliateApplicant(input: {
  rawAnswers: string
  discordUserId: string
}): Promise<AffiliateRating> {
  if (!anthropic) {
    throw new Error('ANTHROPIC_API_KEY not configured')
  }

  const cfg = loadBotConfig()

  const model = cfg.costLimits.models.faq_replier
  if (!model) throw new Error('No faq_replier model configured')

  const reservation = await reserveBudget(ESTIMATE_CENTS)
  if (!reservation) throw new Error('Daily Anthropic spend cap reached')

  const redactedAnswers = redactPii(input.rawAnswers).slice(0, 3000)

  let resp
  try {
    resp = await anthropic.messages.create({
      model,
      max_tokens: 1500,
      system: SYSTEM_PROMPT,
      messages: [
        { role: 'user', content: `Applicant answers:\n\n${redactedAnswers}` },
      ],
    })
  } catch (err) {
    await releaseBudget(reservation.id).catch(() => {})
    throw err
  }

  const actualCents = centsForUsage(model, resp.usage.input_tokens, resp.usage.output_tokens)
  await commitSpend(reservation.id, actualCents).catch(() => {})

  const block = resp.content.find(c => c.type === 'text') as Anthropic.TextBlock | undefined
  const raw = (block?.text ?? '').replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim()

  let parsed: any
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`Sonnet returned non-JSON: ${raw.slice(0, 200)}`)
  }

  await logClaudeEvent({
    type: 'classifier_run',
    surface: 'affiliate_rating',
    discordUserId: input.discordUserId,
    model,
    costCents: actualCents,
    data: {
      tier: parsed?.tier,
      score: parsed?.score,
      recommendedNextStep: parsed?.recommended_next_step,
    },
  }).catch(() => {})

  return {
    score: Number(parsed.score) || 0,
    tier: (['high', 'medium', 'low', 'skip'].includes(parsed.tier) ? parsed.tier : 'low') as any,
    audienceSummary: String(parsed.audience_summary || ''),
    platforms: parsed.platforms || {},
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
    concerns: Array.isArray(parsed.concerns) ? parsed.concerns : [],
    recommendedNextStep: String(parsed.recommended_next_step || 'request more info'),
    rationale: String(parsed.rationale || ''),
    rawAnswers: input.rawAnswers,
    costCents: actualCents,
  }
}

import { Resend } from 'resend'

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null
const FROM_EMAIL = process.env.FROM_EMAIL || process.env.EMAIL_FROM || 'Pilot Firm <noreply@example.com>'
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://example.com'

function escapeHtml(str: string): string {
  return str.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] || c))
}

export async function sendAffiliateRatingEmail(input: AffiliateRating & {
  discordUserId: string
  channelId: string
}): Promise<void> {
  if (!resend) {
    console.warn('[affiliate-rating] RESEND_API_KEY not set — skipping email')
    return
  }

  const tierColor: Record<string, string> = {
    high: '#10b981',
    medium: '#fbbf24',
    low: '#ef4444',
    skip: '#71717a',
  }
  const color = tierColor[input.tier] ?? '#71717a'

  const platformRow = (label: string, p: any) => p?.url || p?.platform
    ? `<tr>
         <td style="padding:8px 0;color:#999;width:120px;">${escapeHtml(label)}</td>
         <td style="padding:8px 0;color:#e5e5e5;">
           ${p.url ? `<a href="${escapeHtml(p.url)}" style="color:#93c5fd;">${escapeHtml(p.url)}</a>` : escapeHtml(p.platform || '')}
           ${p.size_estimate ? ` <span style="color:#999;">— ${escapeHtml(String(p.size_estimate))}</span>` : ''}
         </td>
       </tr>`
    : ''

  const html = `
    <h2 style="margin:0 0 12px;color:white;font-size:22px;">🎯 New affiliate applicant — ${input.tier.toUpperCase()} tier (${input.score}/100)</h2>
    <p style="margin:0 0 18px;color:#999;font-size:14px;line-height:1.6;">
      AI-rated affiliate applicant from Discord ticket. Channel: <code>${escapeHtml(input.channelId)}</code> • Discord user: <code>${escapeHtml(input.discordUserId)}</code>
    </p>

    <div style="background:rgba(${input.tier === 'high' ? '16,185,129' : input.tier === 'medium' ? '251,191,36' : '239,68,68'},0.08);border:1px solid ${color}55;border-radius:8px;padding:16px;margin:0 0 18px;">
      <p style="margin:0 0 8px;color:#e5e5e5;"><strong>Tier:</strong> <span style="color:${color};font-weight:bold;">${escapeHtml(input.tier.toUpperCase())}</span> (${input.score}/100)</p>
      <p style="margin:0 0 8px;color:#e5e5e5;"><strong>Recommended next step:</strong> ${escapeHtml(input.recommendedNextStep)}</p>
      <p style="margin:0;color:#e5e5e5;"><strong>Audience:</strong> ${escapeHtml(input.audienceSummary)}</p>
    </div>

    <h3 style="margin:18px 0 8px;color:white;font-size:14px;">Platforms</h3>
    <table style="width:100%;font-size:13px;">
      ${platformRow('X / Twitter', input.platforms?.x)}
      ${platformRow('Instagram',   input.platforms?.instagram)}
      ${platformRow('YouTube',     input.platforms?.youtube)}
      ${platformRow('Community',   input.platforms?.community)}
    </table>

    ${input.strengths.length ? `
    <h3 style="margin:18px 0 6px;color:#10b981;font-size:13px;">Strengths</h3>
    <ul style="margin:0;padding-left:20px;color:#e5e5e5;font-size:13px;line-height:1.6;">
      ${input.strengths.map(s => `<li>${escapeHtml(s)}</li>`).join('')}
    </ul>` : ''}

    ${input.concerns.length ? `
    <h3 style="margin:18px 0 6px;color:#ef4444;font-size:13px;">Concerns</h3>
    <ul style="margin:0;padding-left:20px;color:#e5e5e5;font-size:13px;line-height:1.6;">
      ${input.concerns.map(c => `<li>${escapeHtml(c)}</li>`).join('')}
    </ul>` : ''}

    <h3 style="margin:18px 0 6px;color:white;font-size:13px;">Rationale</h3>
    <p style="margin:0 0 18px;color:#e5e5e5;font-size:13px;line-height:1.6;">${escapeHtml(input.rationale)}</p>

    <h3 style="margin:18px 0 6px;color:white;font-size:13px;">Raw answers</h3>
    <pre style="background:#0a0a0f;border:1px solid #1f1f2e;border-radius:6px;padding:12px;color:#d4d4d8;font-size:12px;line-height:1.4;white-space:pre-wrap;word-break:break-word;">${escapeHtml(input.rawAnswers.slice(0, 1500))}</pre>

    <div style="margin-top:24px;">
      <a href="${APP_URL}/admin/affiliates" style="display:inline-block;background:${color};color:white;padding:10px 22px;border-radius:6px;text-decoration:none;font-weight:600;">Review affiliates →</a>
    </div>

    <p style="margin-top:24px;color:#666;font-size:12px;line-height:1.5;">
      Cost: $${(input.costCents / 100).toFixed(3)}. Toggle via <code>email_error_alerts_enabled</code> in <code>config/bot/bot-policy.yaml</code> (shared with other admin alerts).
    </p>
  `

  try {
    await resend.emails.send({
      from: FROM_EMAIL,
      to: SUPPORT_EMAIL_ADDRESS,
      subject: `[Affiliate ${input.tier.toUpperCase()}] ${input.score}/100 — ${input.audienceSummary.slice(0, 60)}`,
      html: `<!DOCTYPE html><html><body style="background:#0a0a0f;padding:30px;font-family:system-ui;">
        <div style="max-width:640px;margin:0 auto;background:#12121a;border-radius:12px;padding:30px;color:#e5e5e5;">
          ${html}
        </div></body></html>`,
    })
  } catch (err: any) {
    console.error("[affiliate-rating] email send failed [lib/affiliate-rating.ts:232]")
  }
}
