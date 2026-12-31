import Anthropic from '@anthropic-ai/sdk'
import { sql } from '@vercel/postgres'
import { loadBotConfig } from './claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { redactPii } from './pii-redactor'
import { logClaudeEvent, countRecentEvents } from './claude-events'
import { sendErrorAlertEmail, sendFixDeployedEmail } from './email'

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null

const MAX_EMAILS_PER_HOUR = 10
const PER_SIGNATURE_COOLDOWN_HOURS = 24
const HAIKU_ESTIMATE_CENTS = 3

const CLASSIFIER_SYSTEM = `You're triaging Vercel error-log entries from a Next.js production app
(Pilot Firm — a prop-firm platform). Decide if the support team
should get an email about this error right now.

EMAIL if the error looks like:
- a money-flow regression (anything in src/app/api/payouts, /api/webhooks,
  /api/checkout, /api/activate, payouts, mercury, authnet, instasettle)
- a payment/KYC/authentication failure
- a NEW kind of TypeError / ReferenceError / SQL error in a load-bearing path
- something that would break user-visible flows (signup, login, dashboard,
  trading platform link)
- a security signal (rate-limit overflow, repeated auth failures, prompt
  injection attempt visible in the body)

SKIP if the error is:
- third-party API timeouts (Vol, Mercury, Authnet) that the code already
  retries / 200s on
- expected validation errors (Zod parse failures from user input)
- noisy dependency warnings (deprecation notices, peer dep warnings)
- transient DNS / DB connection flaps that auto-recover
- already documented in known-fixes.yaml

STRICT JSON OUTPUT (no prose, no markdown fence):
{ "shouldEmail": true | false, "reason": "<one short sentence>" }`

interface ClassifierResult {
  shouldEmail: boolean
  reason: string
}

async function classifyWithHaiku(input: {
  errorClass: string | null
  message: string
  filePath: string | null
  line: number | null
  count: number
}): Promise<ClassifierResult | null> {
  if (!anthropic) return null

  const cfg = loadBotConfig()
  const model = cfg.costLimits.models.error_alert_classifier
  if (!model) return null

  const reservation = await reserveBudget(HAIKU_ESTIMATE_CENTS)
  if (!reservation) {
    console.warn('[error-alert] daily cap reached — skipping classifier')
    return null
  }

  const payload = {
    errorClass: input.errorClass,
    message: redactPii(input.message).slice(0, 1500),
    filePath: input.filePath,
    line: input.line,
    count: input.count,
  }

  try {
    const resp = await anthropic.messages.create({
      model,
      max_tokens: 200,
      system: CLASSIFIER_SYSTEM,
      messages: [
        { role: 'user', content: JSON.stringify(payload, null, 2) },
      ],
    })
    const actualCents = centsForUsage(model, resp.usage.input_tokens, resp.usage.output_tokens)
    await commitSpend(reservation.id, actualCents).catch(() => {})

    const block = resp.content.find(c => c.type === 'text') as Anthropic.TextBlock | undefined
    const text = (block?.text ?? '').replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim()
    const parsed = JSON.parse(text) as ClassifierResult
    return {
      shouldEmail: Boolean(parsed.shouldEmail),
      reason: String(parsed.reason || '').slice(0, 300),
    }
  } catch (err: any) {
    await releaseBudget(reservation.id).catch(() => {})
    console.error('[error-alert] classifier failed:', err?.message)
    return null
  }
}

async function isUnderHourlyCap(): Promise<boolean> {
  try {
    const n = await countRecentEvents('admin_email_sent', 1)
    return n < MAX_EMAILS_PER_HOUR
  } catch {
    return true
  }
}

export async function maybeEmailAboutError(input: {
  errorReportId: number | null
  signature: string
  errorClass: string | null
  message: string
  filePath: string | null
  line: number | null
  stack: string | null
  count: number
  firstSeen: boolean
}): Promise<void> {
  try {
    const cfg = loadBotConfig()
    if (!cfg.botPolicy.email_error_alerts_enabled) return

    if (!input.firstSeen) return

    if (!await isUnderHourlyCap()) {
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'error_alert',
        data: { reason: 'hourly_email_cap_reached', signature: input.signature.slice(0, 12) },
      }).catch(() => {})
      return
    }

    if (input.errorReportId) {
      const { rows } = await sql.query(
        `SELECT last_emailed_at FROM error_reports WHERE id = $1`,
        [input.errorReportId],
      )
      const last = rows[0]?.last_emailed_at as Date | string | null
      if (last) {
        const lastMs = typeof last === 'string' ? Date.parse(last) : last.getTime()
        if (Date.now() - lastMs < PER_SIGNATURE_COOLDOWN_HOURS * 3600_000) return
      }
    }

    const verdict = await classifyWithHaiku({
      errorClass: input.errorClass,
      message: input.message,
      filePath: input.filePath,
      line: input.line,
      count: input.count,
    })
    if (!verdict || !verdict.shouldEmail) {
      await logClaudeEvent({
        type: 'classifier_run',
        surface: 'error_alert',
        data: {
          signature: input.signature.slice(0, 12),
          shouldEmail: verdict?.shouldEmail ?? null,
          reason: verdict?.reason ?? 'classifier unavailable',
        },
      }).catch(() => {})
      return
    }

    await sendErrorAlertEmail({
      errorClass: input.errorClass,
      message: input.message,
      filePath: input.filePath,
      line: input.line,
      count: input.count,
      stack: input.stack,
      classifierReason: verdict.reason,
      errorReportId: input.errorReportId,
    })
    if (input.errorReportId) {
      await sql.query(
        `UPDATE error_reports SET last_emailed_at = NOW() WHERE id = $1`,
        [input.errorReportId],
      )
    }
    await logClaudeEvent({
      type: 'admin_email_sent',
      surface: 'error_alert',
      errorReportId: input.errorReportId ?? null,
      data: {
        signature: input.signature.slice(0, 12),
        reason: verdict.reason,
        errorClass: input.errorClass,
        filePath: input.filePath,
      },
    }).catch(() => {})
  } catch (err: any) {
    console.error("[error-alert] maybeEmailAboutError failed [lib/error-alert.ts:195]")
  }
}

export async function maybeEmailFixDeployed(input: {
  proposalId: number
  prNumber: number | null
  prUrl: string | null
  errorClass: string | null
  filePath: string | null
  riskLevel: string
  vercelDeploymentUrl: string | null
  iteration: number
}): Promise<void> {
  try {
    const cfg = loadBotConfig()
    if (!cfg.botPolicy.email_fix_deployed_enabled) return

    if (!await isUnderHourlyCap()) {
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'fix_deployed_email',
        data: { reason: 'hourly_email_cap_reached', proposalId: input.proposalId },
      }).catch(() => {})
      return
    }

    const { rows } = await sql.query(
      `SELECT deployed_emailed_at FROM error_fix_proposals WHERE id = $1`,
      [input.proposalId],
    )
    if (rows[0]?.deployed_emailed_at) return

    await sendFixDeployedEmail(input)
    await sql.query(
      `UPDATE error_fix_proposals SET deployed_emailed_at = NOW() WHERE id = $1`,
      [input.proposalId],
    )
    await logClaudeEvent({
      type: 'admin_email_sent',
      surface: 'fix_deployed_email',
      proposalId: input.proposalId,
      data: {
        prNumber: input.prNumber,
        riskLevel: input.riskLevel,
        filePath: input.filePath,
      },
    }).catch(() => {})
  } catch (err: any) {
    console.error("[error-alert] maybeEmailFixDeployed failed [lib/error-alert.ts:244]")
  }
}
