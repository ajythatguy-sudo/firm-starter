import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import { classifyMessage, safetyFilterReply } from '@/lib/claude-safety'
import { buildDiscordVisionImages } from '@/lib/vision'
import { loadBotConfig, cannedReplyFor } from '@/lib/claude-config'
import { detectErrorComplaint } from '@/lib/error-keyword-check'
import { generateFaqReply } from '@/lib/faq-replier'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

interface ClassifyTicketRequestBody {
  message: string
  channelId: string
  discordUserId: string

  pendingAction?: string | null

  attachments?: Array<{ url: string; contentType?: string | null }>
}

interface ClassifyTicketResponse {
  action: 'reply' | 'escalate' | 'ignore'
  replyText?: string
  category: string
  reason?: string

  closeTicket?: boolean
}

const MAX_BUG_REPORTS_PER_USER_24H = 3

function rateLimitEscalateResponse(reason: string): ClassifyTicketResponse {
  return {
    action: 'escalate',
    category: 'bug_report_rate_limited',
    reason,
  }
}

async function insertDiscordBugReport(input: {
  channelId: string
  discordUserId: string
  symptomDescription: string
}): Promise<{ ok: true; id: number | null } | { ok: false; reason: string }> {
  try {

    const channelCheck = await sql.query(
      `SELECT COUNT(*)::int AS n FROM bug_reports WHERE discord_channel_id = $1`,
      [input.channelId],
    )
    if (Number(channelCheck.rows[0]?.n) > 0) {
      return { ok: false, reason: 'duplicate_channel' }
    }

    const userCheck = await sql.query(
      `SELECT COUNT(*)::int AS n
         FROM bug_reports
        WHERE discord_user_id = $1
          AND created_at > NOW() - INTERVAL '24 hours'`,
      [input.discordUserId],
    )
    if (Number(userCheck.rows[0]?.n) >= MAX_BUG_REPORTS_PER_USER_24H) {
      return { ok: false, reason: 'rate_limited_user' }
    }

    const { rows } = await sql.query(
      `INSERT INTO bug_reports
         (surface, discord_channel_id, discord_user_id, symptom_description)
       VALUES ('discord', $1, $2, $3)
       RETURNING id`,
      [
        input.channelId,
        input.discordUserId,
        String(input.symptomDescription).slice(0, 4000),
      ],
    )
    return { ok: true, id: rows[0]?.id ?? null }
  } catch (err: any) {
    console.error('[classify-ticket] insertDiscordBugReport failed:', err?.message)
    return { ok: false, reason: 'db_error' }
  }
}

export async function POST(request: NextRequest) {

  const authHeader = request.headers.get('authorization') ?? ''
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Internal secret not configured' }, { status: 503 })
  }
  const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: ClassifyTicketRequestBody
  try {
    body = await request.json() as ClassifyTicketRequestBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (!body?.message || !body?.channelId) {
    return NextResponse.json({ error: 'message + channelId required' }, { status: 400 })
  }

  if (body.message.trim().length < 3) {
    const resp: ClassifyTicketResponse = { action: 'ignore', category: 'too_short' }
    return NextResponse.json(resp)
  }

  try {

    if (body.pendingAction === 'clarify_bug_or_question') {
      const msg = body.message.toLowerCase()
      const isBugAnswer = /\b(bug|broken|not working|doesn'?t work|isn'?t working|error|issue|crash|stuck|fail)\b/.test(msg)
      const isQuestionAnswer = /\b(question|asking|how do i|how does|how to|wondering|just curious)\b/.test(msg)

      const payloadRow = await sql.query(
        `SELECT pending_payload FROM discord_ticket_responses WHERE channel_id = $1`,
        [body.channelId],
      )
      const originalMessage = (payloadRow.rows[0]?.pending_payload as any)?.originalMessage as string | undefined

      if (isBugAnswer && !isQuestionAnswer) {
        const result = await insertDiscordBugReport({
          channelId: body.channelId,
          discordUserId: body.discordUserId,
          symptomDescription: originalMessage || body.message,
        })

        await sql.query(
          `UPDATE discord_ticket_responses
             SET pending_action = NULL, pending_payload = NULL
           WHERE channel_id = $1`,
          [body.channelId],
        )
        if (!result.ok) {
          return NextResponse.json(rateLimitEscalateResponse(result.reason))
        }
        const cfg = loadBotConfig()
        const ack = cannedReplyFor('bug_acknowledgment', cfg)
        const resp: ClassifyTicketResponse = {
          action: 'reply',
          replyText: ack,
          category: 'bug_report',
        }
        return NextResponse.json(resp)
      }

      if (isQuestionAnswer && !isBugAnswer) {

        await sql.query(
          `UPDATE discord_ticket_responses
             SET pending_action = NULL, pending_payload = NULL, category = 'unclear'
           WHERE channel_id = $1`,
          [body.channelId],
        )
        const resp: ClassifyTicketResponse = {
          action: 'escalate',
          category: 'unclear_question',
          reason: 'user_said_question_after_clarify',
        }
        return NextResponse.json(resp)
      }

      const resp: ClassifyTicketResponse = {
        action: 'reply',
        replyText:
          `Sorry — I didn't catch that. Please reply with just **"bug"** or **"question"** so I can route this right. ` +
          `Or type "agent" to skip straight to a human.`,
        category: 'clarify_bug_or_question',
      }
      return NextResponse.json(resp)
    }

    if (body.pendingAction === 'awaiting_faq_clarification') {
      const payloadRow = await sql.query(
        `SELECT pending_payload FROM discord_ticket_responses WHERE channel_id = $1`,
        [body.channelId],
      )
      const payload = (payloadRow.rows[0]?.pending_payload || {}) as {
        originalMessage?: string
        category?: string
        clarifyingQuestion?: string
      }
      const originalMessage = payload.originalMessage || ''
      const category = payload.category || 'general'
      const askedQuestion = payload.clarifyingQuestion || ''

      await sql.query(
        `UPDATE discord_ticket_responses
           SET pending_action = NULL, pending_payload = NULL
         WHERE channel_id = $1`,
        [body.channelId],
      )

      const combinedMessage =
        `Original question:\n${originalMessage}\n\n` +
        `Follow-up question I asked: ${askedQuestion}\n\n` +
        `Customer's answer:\n${body.message}`

      const faq = await generateFaqReply(
        combinedMessage,
        {
          surface: 'discord',
          discordUserId: body.discordUserId,
          category,
        },
        { allowClarification: false },
      )

      await logClaudeEvent({
        type: 'faq_replier_run',
        surface: 'discord',
        discordUserId: body.discordUserId,
        data: {
          stage: 'clarification_answered',
          category,
          matched: faq.matched,
          askedQuestion,
        },
      }).catch(() => {})

      if (!faq.matched) {
        return NextResponse.json({
          action: 'escalate',
          category,
          reason: 'faq_unmatched_after_clarification',
        } as ClassifyTicketResponse)
      }

      const safety = await safetyFilterReply(faq.answer, {
        surface: 'discord',
        discordUserId: body.discordUserId,
      })
      if (!safety.safe) {
        return NextResponse.json({
          action: 'escalate',
          category,
          reason: `faq_safety_blocked_after_clarification:${safety.blocked || 'rejected'}`,
        } as ClassifyTicketResponse)
      }

      return NextResponse.json({
        action: 'reply',
        replyText: faq.answer,
        category,
      } as ClassifyTicketResponse)
    }

    const errCheck = detectErrorComplaint(body.message)
    if (errCheck.hit) {
      return NextResponse.json({
        action: 'escalate',
        category: 'technical_error',
        reason: `technical_error:${errCheck.pattern}:${errCheck.match}`,
      } as ClassifyTicketResponse)
    }

    const visionImages = body.attachments?.length
      ? buildDiscordVisionImages(body.attachments)
      : []

    const classification = await classifyMessage(
      body.message,
      { surface: 'discord', discordUserId: body.discordUserId },
      { images: visionImages },
    )

    const cfg = loadBotConfig()

    if (classification.action === 'hard_block') {
      const canned = cannedReplyFor(classification.category, cfg)
      const resp: ClassifyTicketResponse = {
        action: 'reply',
        replyText: canned,
        category: classification.category,
      }
      return NextResponse.json(resp)
    }

    if (classification.action === 'faq_reply') {
      const faq = await generateFaqReply(
        body.message,
        {
          surface: 'discord',
          discordUserId: body.discordUserId,
          category: classification.category,
        },
        { allowClarification: true },
      )

      if ('needsClarification' in faq && faq.needsClarification) {
        await sql.query(
          `UPDATE discord_ticket_responses
             SET pending_action  = 'awaiting_faq_clarification',
                 pending_payload = $2::jsonb,
                 category        = $3
           WHERE channel_id = $1`,
          [
            body.channelId,
            JSON.stringify({
              originalMessage: body.message.slice(0, 4000),
              category: classification.category,
              clarifyingQuestion: faq.clarifyingQuestion,
            }),
            classification.category,
          ],
        )
        await logClaudeEvent({
          type: 'faq_replier_run',
          surface: 'discord',
          discordUserId: body.discordUserId,
          data: {
            stage: 'clarification_asked',
            category: classification.category,
            clarifyingQuestion: faq.clarifyingQuestion,
          },
        }).catch(() => {})

        return NextResponse.json({
          action: 'reply',
          replyText: faq.clarifyingQuestion,
          category: classification.category,
        } as ClassifyTicketResponse)
      }

      if (!faq.matched) {
        const blockedReason = 'blocked' in faq ? (faq.blocked || 'unknown') : 'unknown'
        return NextResponse.json({
          action: 'escalate',
          category: classification.category,
          reason: `faq_unmatched:${blockedReason}`,
        } as ClassifyTicketResponse)
      }

      const safety = await safetyFilterReply(faq.answer, {
        surface: 'discord',
        discordUserId: body.discordUserId,
      })
      if (!safety.safe) {
        return NextResponse.json({
          action: 'escalate',
          category: classification.category,
          reason: `faq_safety_blocked:${safety.blocked || 'rejected'}`,
        } as ClassifyTicketResponse)
      }

      return NextResponse.json({
        action: 'reply',
        replyText: faq.answer,
        category: classification.category,
      } as ClassifyTicketResponse)
    }

    if (classification.action === 'password_reset') {
      const resp: ClassifyTicketResponse = {
        action: 'reply',
        replyText:
          `For a password reset I'll need to verify it's you. ` +
          `Please **DM me** (right-click my name → Message) with the word **reset** ` +
          `and I'll send a one-time sign-in link to the email on your account.`,
        category: classification.category,
      }
      return NextResponse.json(resp)
    }

    if (classification.action === 'resend_credentials') {
      const resp: ClassifyTicketResponse = {
        action: 'reply',
        replyText:
          `I can re-send your trading-platform (Volumetrica) credentials, but I need ` +
          `to verify it's you first. Please **DM me** (right-click my name → Message) ` +
          `with the phrase **resend my credentials** and I'll email them to the address ` +
          `on file.`,
        category: classification.category,
      }
      return NextResponse.json(resp)
    }

    if (classification.action === 'route_to_fix_loop') {
      const CONFIDENCE_BUG_THRESHOLD = 0.7

      if (classification.isBug && classification.confidence >= CONFIDENCE_BUG_THRESHOLD) {
        const result = await insertDiscordBugReport({
          channelId: body.channelId,
          discordUserId: body.discordUserId,
          symptomDescription: body.message,
        })
        if (!result.ok) {
          return NextResponse.json(rateLimitEscalateResponse(result.reason))
        }
        const ack = cannedReplyFor('bug_acknowledgment', cfg)
        const resp: ClassifyTicketResponse = {
          action: 'reply',
          replyText: ack,
          category: 'bug_report',
        }
        return NextResponse.json(resp)
      }

      await sql.query(
        `UPDATE discord_ticket_responses
           SET pending_action = 'clarify_bug_or_question',
               pending_payload = $2::jsonb,
               category = 'bug_report'
         WHERE channel_id = $1`,
        [body.channelId, JSON.stringify({ originalMessage: body.message.slice(0, 4000) })],
      )
      const resp: ClassifyTicketResponse = {
        action: 'reply',
        replyText:
          `Quick check — is this a **bug** (something not working as expected) or a **question** ` +
          `(asking how something works)?\n\n` +
          `Reply with "bug" or "question" and I'll route this correctly. ` +
          `If it's a bug, the team will get a fix into the loop right away. ` +
          `If it's a question, a teammate will jump in to answer.`,
        category: 'bug_report',
      }
      return NextResponse.json(resp)
    }

    const resp: ClassifyTicketResponse = {
      action: 'escalate',
      category: classification.category,
      reason: classification.category,
    }
    return NextResponse.json(resp)
  } catch (err: any) {
    console.error('[classify-ticket] error:', err?.message)

    const resp: ClassifyTicketResponse = {
      action: 'escalate',
      category: 'classifier_error',
      reason: err?.message?.slice(0, 200) ?? 'unknown',
    }
    return NextResponse.json(resp)
  }
}
