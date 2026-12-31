import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { listUnreadSupport, sendThreadReply, markHandled } from '@/lib/gmail'
import { classifyMessage, safetyFilterReply } from '@/lib/claude-safety'
import { classifyBugReply } from '@/lib/bug-reply-classifier'
import { handleVerifyOutcome } from '@/lib/verify-outcome'
import { issuePasswordResetForContact } from '@/lib/password-reset-from-pipeline'
import { fetchGmailVisionImages } from '@/lib/vision'
import { loadBotConfig, cannedReplyFor } from '@/lib/claude-config'
import { logClaudeEvent, countRecentEvents } from '@/lib/claude-events'
import { postEscalationAlert } from '@/lib/discord-bot-client'
import { detectErrorComplaint } from '@/lib/error-keyword-check'
import { generateFaqReply } from '@/lib/faq-replier'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {

  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const cfg = loadBotConfig()
  if (!cfg.botPolicy.auto_fix_enabled) {
    return NextResponse.json({ ok: true, skipped: 'auto_fix_enabled = false' })
  }

  let messages
  try {
    messages = await listUnreadSupport(20, {
      domains: cfg.botPolicy.ignored_sender_domains,
      addresses: cfg.botPolicy.ignored_sender_addresses,
    })
  } catch (err: any) {
    console.error('[gmail-poll] listUnreadSupport failed:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message })
  }

  if (messages.length === 0) {
    return NextResponse.json({ ok: true, processed: 0 })
  }

  const globalSent = await countRecentEvents('email_autoreply_sent', 24)
  const globalCannedSent = await countRecentEvents('canned_reply_sent', 24, { surface: 'email' })
  if (globalSent + globalCannedSent >= cfg.costLimits.email_global_24h) {
    await logClaudeEvent({
      type: 'cap_blocked',
      surface: 'email',
      data: { reason: 'global_24h_email_cap', limit: cfg.costLimits.email_global_24h },
    })
    return NextResponse.json({ ok: true, skipped: 'global_email_cap' })
  }

  let handled = 0
  let escalated = 0
  let blocked = 0

  for (const msg of messages) {
    try {

      const senderEmail = extractEmail(msg.from)
      const senderDomain = senderEmail.split('@')[1] ?? null
      const senderCount = await countRecentEventsForSender(senderEmail, 24)
      if (senderCount >= cfg.costLimits.email_per_sender_24h) {
        await markHandled(msg.id, ['claude-rate-limited'])
        blocked++
        continue
      }
      if (senderDomain) {
        const domainCount = await countRecentEventsForDomain(senderDomain, 24)
        if (domainCount >= cfg.costLimits.email_per_domain_24h) {
          await markHandled(msg.id, ['claude-rate-limited'])
          blocked++
          continue
        }
      }

      const pendingBug = await findPendingVerifyByThread(msg.threadId)
      if (pendingBug) {
        const reply = await classifyBugReply(msg.body || msg.subject, {
          surface: 'email',
          bugReportId: pendingBug.id,
        })
        const result = await handleVerifyOutcome({
          bugReportId: pendingBug.id,
          outcome: reply.outcome,
          rawReply: msg.body || msg.subject,
          extraDetails: reply.extraDetails,
          surface: 'email',
        })

        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: result.replyText,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await markHandled(msg.id, ['claude-handled', 'verify-loop-reply'])
        handled++
        continue
      }

      const errCheck = detectErrorComplaint(msg.body || msg.subject || '')
      if (errCheck.hit) {
        await markHandled(msg.id, ['needs-human', 'technical-error'])

        const recentEscalations = await countRecentEscalationsForSender(senderEmail, 24)
        if (recentEscalations < MAX_ESCALATIONS_PER_EMAIL_SENDER_24H) {
          const threadUrl = msg.threadId
            ? `https://mail.google.com/mail/u/0/#inbox/${msg.threadId}`
            : null
          await postEscalationAlert({
            category: 'technical_error',
            surface: 'email',
            summary: `${errCheck.pattern}: "${errCheck.match}" — ${msg.subject || '(no subject)'}`,
            sender: senderEmail || msg.from,
            threadUrl,
            confidence: 1,
          }).catch(err => console.error('[gmail-poll] technical_error alert failed:', err?.message))
          await logClaudeEvent({
            type: 'escalation_alert_dispatched',
            surface: 'email',
            data: {
              category: 'technical_error',
              preClassifier: true,
              pattern: errCheck.pattern,
              match: errCheck.match,
              threadId: msg.threadId,
              senderEmail,
            },
          })
        } else {
          console.log("[gmail-poll] escalation suppressed for [gmail-poll/route.ts:137]")
        }
        escalated++
        continue
      }

      const visionImages = msg.imageRefs.length > 0
        ? await fetchGmailVisionImages(msg.id, msg.imageRefs).catch(err => {
            console.warn('[gmail-poll] vision fetch failed:', err?.message)
            return []
          })
        : []

      const classification = await classifyMessage(
        msg.body || msg.subject,
        { surface: 'email' },
        { images: visionImages },
      )

      if (classification.action === 'hard_block') {
        const reply = cannedReplyFor(classification.category, cfg)
        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: reply,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await logClaudeEvent({
          type: 'canned_reply_sent',
          surface: 'email',
          data: { category: classification.category, threadId: msg.threadId, senderEmail, senderDomain },
        })
        await markHandled(msg.id, ['claude-handled'])
        handled++
        continue
      }

      if (classification.action === 'route_to_fix_loop' && classification.isBug) {

        const recentBugCount = await countRecentBugReportsForEmail(senderEmail, 24)
        if (recentBugCount >= MAX_BUG_REPORTS_PER_EMAIL_SENDER_24H) {
          await markHandled(msg.id, ['needs-human', 'bug-rate-limited'])
          await logClaudeEvent({
            type: 'cap_blocked',
            surface: 'email',
            data: { reason: 'bug_report_per_sender_24h', senderEmail, senderDomain, recentBugCount, threadId: msg.threadId },
          })
          escalated++
          continue
        }

        const ack = cannedReplyFor('bug_acknowledgment', cfg)
        await insertBugReport({
          surface: 'email',
          senderEmail,
          emailThreadId: msg.threadId,
          symptomDescription: msg.body.slice(0, 4000),
        })
        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: ack,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await logClaudeEvent({
          type: 'canned_reply_sent',
          surface: 'email',
          data: { category: classification.category, slot: 'bug_acknowledgment', threadId: msg.threadId, senderEmail, senderDomain },
        })
        await markHandled(msg.id, ['claude-handled', 'bug-tracked'])
        handled++
        continue
      }

      if (classification.action === 'escalate_human') {
        await markHandled(msg.id, ['needs-human'])

        if (
          cfg.botPolicy.legal_escalation_alerts_enabled &&
          (classification.category === 'legal_question' || classification.category === 'complaint')
        ) {
          const threadUrl = msg.threadId
            ? `https://mail.google.com/mail/u/0/#inbox/${msg.threadId}`
            : null
          const alertResult = await postEscalationAlert({
            category: classification.category,
            surface: 'email',
            summary: classification.summary || msg.subject || '(no summary)',
            sender: senderEmail || msg.from,
            threadUrl,
            confidence: classification.confidence,
          })
          await logClaudeEvent({
            type: 'escalation_alert_dispatched',
            surface: 'email',
            data: {
              category: classification.category,
              threadId: msg.threadId,
              senderEmail,
              ok: alertResult.ok,
              error: alertResult.error,
            },
          })
        }
        escalated++
        continue
      }

      if (classification.action === 'password_reset') {

        const result = await issuePasswordResetForContact({
          surface: 'email',
          email: senderEmail,
        })
        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: result.reply,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await markHandled(msg.id, result.issued ? ['claude-handled', 'password-reset-sent'] : ['claude-handled', 'needs-human'])
        handled++
        continue
      }

      if (classification.action === 'resend_credentials') {

        const { resendCredentialsForContact } = await import('@/lib/resend-credentials-from-pipeline')
        const result = await resendCredentialsForContact({
          surface: 'email',
          email: senderEmail,
        })
        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: result.reply,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await markHandled(msg.id, result.issued ? ['claude-handled', 'credentials-resent'] : ['claude-handled', 'needs-human'])
        handled++
        continue
      }

      if (classification.action === 'faq_reply') {

        const faq = await generateFaqReply(
          msg.body || msg.subject,
          { surface: 'email', category: classification.category },
          { allowClarification: false },
        )

        if (!faq.matched) {

          const reason = 'reasonIfUnmatched' in faq ? faq.reasonIfUnmatched : 'needed clarification (email path)'
          const blocked = 'blocked' in faq ? faq.blocked : undefined
          await markHandled(msg.id, ['needs-human', 'faq-unmatched'])
          const threadUrl = msg.threadId
            ? `https://mail.google.com/mail/u/0/#inbox/${msg.threadId}`
            : null
          await postEscalationAlert({
            category: classification.category || 'faq_unmatched',
            surface: 'email',
            summary: `FAQ couldn't answer: ${reason || 'no confident match'} — ${classification.summary || msg.subject || '(no summary)'}`,
            sender: senderEmail || msg.from,
            threadUrl,
            confidence: classification.confidence,
          }).catch(err => console.error('[gmail-poll] faq_unmatched alert failed:', err?.message))
          await logClaudeEvent({
            type: 'escalation_alert_dispatched',
            surface: 'email',
            data: {
              category: classification.category,
              reason: 'faq_unmatched',
              blocked,
              threadId: msg.threadId,
              senderEmail,
            },
          })
          escalated++
          continue
        }

        const safety = await safetyFilterReply(faq.answer, { surface: 'email' })
        if (!safety.safe) {
          await markHandled(msg.id, ['needs-human', 'safety-blocked'])
          await postEscalationAlert({
            category: classification.category,
            surface: 'email',
            summary: `Safety filter blocked an FAQ reply: ${safety.reason} — ${classification.summary || msg.subject || ''}`,
            sender: senderEmail || msg.from,
            threadUrl: msg.threadId ? `https://mail.google.com/mail/u/0/#inbox/${msg.threadId}` : null,
            confidence: faq.confidence,
          }).catch(() => {})
          escalated++
          continue
        }

        await sendThreadReply({
          threadId: msg.threadId,
          to: msg.from,
          subject: msg.subject,
          body: faq.answer,
          inReplyTo: msg.messageIdHeader,
          references: msg.references,
        })
        await logClaudeEvent({
          type: 'email_autoreply_sent',
          surface: 'email',
          data: {
            category: classification.category,
            confidence: faq.confidence,
            citation: faq.citation,
            threadId: msg.threadId,
            senderEmail,
            senderDomain,
          },
        })
        await markHandled(msg.id, ['claude-handled', 'faq-reply'])
        handled++
        continue
      }

      await markHandled(msg.id, ['needs-human'])
      escalated++
    } catch (err: any) {
      console.error('[gmail-poll] failed on message', msg.id, err?.message)
    }
  }

  return NextResponse.json({ ok: true, totalChecked: messages.length, handled, escalated, blocked })
}

const MAX_BUG_REPORTS_PER_EMAIL_SENDER_24H = 3

const MAX_ESCALATIONS_PER_EMAIL_SENDER_24H = 3

async function countRecentBugReportsForEmail(senderEmail: string, hours: number): Promise<number> {
  if (!senderEmail) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM bug_reports
         WHERE sender_email = $1
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [senderEmail, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

async function countRecentEscalationsForSender(senderEmail: string, hours: number): Promise<number> {
  if (!senderEmail) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events
         WHERE event_type = 'escalation_alert_dispatched'
           AND surface = 'email'
           AND data->>'senderEmail' = $1
           AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [senderEmail, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

function extractEmail(from: string): string {
  const m = from.match(/<([^>]+)>/)
  return (m ? m[1] : from).toLowerCase().trim()
}

async function countRecentEventsForSender(senderEmail: string, hours: number): Promise<number> {
  if (!senderEmail) return 0

  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events
       WHERE event_type IN ('canned_reply_sent', 'email_autoreply_sent')
         AND surface = 'email'
         AND data->>'senderEmail' = $1
         AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [senderEmail, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

async function countRecentEventsForDomain(domain: string, hours: number): Promise<number> {
  if (!domain) return 0
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS n FROM claude_events
       WHERE event_type IN ('canned_reply_sent', 'email_autoreply_sent')
         AND surface = 'email'
         AND data->>'senderDomain' = $1
         AND created_at > NOW() - ($2::int || ' hours')::interval`,
      [domain, hours],
    )
    return Number(rows[0]?.n) || 0
  } catch {
    return 0
  }
}

async function findPendingVerifyByThread(threadId: string): Promise<{ id: number } | null> {
  if (!threadId) return null
  try {
    const { rows } = await sql.query(
      `SELECT id
         FROM bug_reports
        WHERE email_thread_id = $1
          AND pending_verify_at IS NOT NULL
          AND status IN ('open', 'open_iterating')
        ORDER BY pending_verify_at DESC
        LIMIT 1`,
      [threadId],
    )
    if (rows.length === 0) return null
    return { id: Number(rows[0].id) }
  } catch (err: any) {
    console.error('[gmail-poll] findPendingVerifyByThread failed:', err?.message)
    return null
  }
}

async function insertBugReport(input: {
  surface: string
  senderEmail?: string
  emailThreadId?: string
  symptomDescription: string
  discordChannelId?: string
  discordUserId?: string
  userId?: string
}): Promise<number | null> {
  try {
    const { rows } = await sql.query(
      `INSERT INTO bug_reports
         (surface, discord_channel_id, discord_user_id, user_id,
          sender_email, email_thread_id, symptom_description)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        input.surface,
        input.discordChannelId ?? null,
        input.discordUserId ?? null,
        input.userId ?? null,
        input.senderEmail ?? null,
        input.emailThreadId ?? null,
        input.symptomDescription,
      ],
    )
    return rows[0]?.id ?? null
  } catch (err: any) {
    console.error('[gmail-poll] insertBugReport failed:', err?.message)
    return null
  }
}
