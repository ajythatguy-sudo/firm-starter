import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, getAccountsByUserId } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { classifyMessage } from '@/lib/claude-safety'
import { classifyBugReply } from '@/lib/bug-reply-classifier'
import { handleVerifyOutcome } from '@/lib/verify-outcome'
import { issuePasswordResetForContact } from '@/lib/password-reset-from-pipeline'
import { detectErrorComplaint } from '@/lib/error-keyword-check'
import { postEscalationAlert } from '@/lib/discord-bot-client'
import { loadBotConfig } from '@/lib/claude-config'
import { logClaudeEvent } from '@/lib/claude-events'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import { redactPii, redactPiiDeep } from '@/lib/pii-redactor'
import { getSiteInfo } from '@/lib/admin-chat-site-knowledge'
import Anthropic from '@anthropic-ai/sdk'

const CHAT_ESTIMATE_CENTS = 20

const PASSWORD_RESET_PATTERNS = [
  /\bforgot.*(my\s+)?password\b/i,
  /\breset.*(my\s+)?password\b/i,
  /\b(can'?t|cannot|unable to)\s+log\s*in\b/i,
  /\b(can'?t|cannot|won'?t)\s+sign\s*in\b/i,
  /\bmagic\s*link\b/i,
  /\bsign-?in\s+link\b/i,
  /\blogin\s+link\b/i,
  /\bnever\s+got\s+(the\s+)?welcome\s+email\b/i,
  /\bdidn'?t\s+get\s+(the\s+)?welcome\s+email\b/i,
  /\blost\s+(access|my\s+account)\b/i,
]
function looksLikePasswordReset(message: string): boolean {
  return PASSWORD_RESET_PATTERNS.some(re => re.test(message))
}

export const dynamic = 'force-dynamic'

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

const anthropic = ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  : null

const SYSTEM_PROMPT = `You are the AI support assistant for Pilot Firm, a proprietary futures trading evaluation and funding platform. You help logged-in traders.

## How to help
- Read the trader's question carefully and reason through the Platform Knowledge below before you answer. That knowledge is the same content shown on the public site (/rules, FAQ, eligibility) — treat it as your source of truth.
- The knowledge base is broad, so most questions about trading rules, payouts, pricing, the account lifecycle, KYC, platforms, resets, and country eligibility CAN be answered from it. Work through it and answer directly and confidently.
- Be friendly, professional, and concise. Use bullet points for lists, and highlight important rules or warnings.
- Personalize using the trader's account context when it's relevant.

## When to point them to a human (this is the LAST resort, not the reflex)
Don't reflexively tell people to "contact support." Only do it for:
- Legal threats, chargebacks, refund disputes, or regulator mentions → let them know the team will follow up (Discord: ${process.env.DISCORD_INVITE_URL || 'contact support'}).
- A technical error / 500 / page crash / trading-platform outage → the team is best for that (Discord).
- Something specific to THEIR account's live state that isn't in the context you were given.
- A fact that genuinely isn't in the Platform Knowledge below — and never invent a number, rule, dollar amount, or date.

## Affiliate / partnership / collab questions
These are handled over email, NOT by support chat and NOT by a human handoff here. Tell them to email support@example.com with their name, socials, and community size, and the team will follow up. Don't offer to connect them with a teammate for this.

## Platform Knowledge (canonical — identical to the public site)

${getSiteInfo('all')}

### Support + contact
- Trading platform: Volumetrica Trading powered by dxFeed (CME Group Level 1); charts via DeepCharts (web, free with every account).
- Discord support: ${process.env.DISCORD_INVITE_URL || 'contact support'}
- KYC: manual review by the Pilot team (required before payouts).
- Affiliate / partnership inquiries: support@example.com

## User Context
You will receive the current trader's account context (status, KYC, accounts). Use it to personalize your answers and refer to their current state when a question is account-specific.

## Response style
- Concise and clear. Supportive and encouraging to traders.
- Never make up information or promise anything outside the Platform Knowledge above.`

export async function POST(request: NextRequest) {
  try {

    const rateLimitResult = await rateLimit(request, {
      maxRequests: 20,
      windowMs: 60 * 1000,
      message: 'Too many messages. Please slow down.',
    })
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const userTurnLimit = await rateLimit(
      request,
      { maxRequests: 60, windowMs: 60 * 60 * 1000, message: 'You have reached the chat limit for now. Please try again later.' },
      user.id,
    )
    if (userTurnLimit) return userTurnLimit

    const accounts = await getAccountsByUserId(user.id)

    const body = await request.json()
    const userMessage = body.message?.trim()
    const conversationHistory = body.history || []
    const conversationId: string | null =
      typeof body.conversationId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.conversationId)
        ? body.conversationId
        : null

    if (!userMessage) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    }

    if (userMessage.length > 2000) {
      return NextResponse.json({ error: 'Message too long. Please keep messages under 2000 characters.' }, { status: 400 })
    }

    try {
      await ensureSchema()
      const pending = await findPendingVerifyBug(user.id, conversationId)
      if (pending) {
        const reply = await classifyBugReply(userMessage, {
          surface: 'chat',
          bugReportId: pending.id,
          userId: user.id,
        })
        const result = await handleVerifyOutcome({
          bugReportId: pending.id,
          outcome: reply.outcome,
          rawReply: userMessage,
          extraDetails: reply.extraDetails,
          surface: 'chat',
        })
        return jsonAsSseStream(result.replyText)
      }
    } catch (err: any) {
      console.error('[Chat] verify-loop fast path failed:', err?.message)

    }

    if (looksLikePasswordReset(userMessage)) {
      try {
        const result = await issuePasswordResetForContact({
          surface: 'chat',
          userId: user.id,
          email: user.email,
        })
        return jsonAsSseStream(result.reply)
      } catch (err: any) {
        console.error('[Chat] password-reset fast path failed:', err?.message)

      }
    }

    const errCheck = detectErrorComplaint(userMessage)
    if (errCheck.hit) {
      await postEscalationAlert({
        category: 'technical_error',
        surface: 'chat',
        summary: `[deterministic ${errCheck.pattern}] ${redactPii(userMessage).slice(0, 280)}`,
        sender: user.email || user.id,
        threadUrl: null,
        confidence: 1,
      }).catch(err => console.error('[Chat] technical-error alert failed:', err?.message))
      await logClaudeEvent({
        type: 'escalation_alert_dispatched',
        surface: 'chat',
        userId: user.id,
        data: { category: 'technical_error', pattern: errCheck.pattern, conversationId },
      }).catch(() => {})
      return jsonAsSseStream(
        `Thanks for flagging that — it looks like a technical/platform error, so I've alerted the team ` +
        `directly instead of guessing at it. Someone will look into it. For the fastest response you can ` +
        `also reach us on Discord: ${process.env.DISCORD_INVITE_URL || 'contact support'}`,
      )
    }

    const safeUserMessage = redactPii(userMessage)
    const userContext = `
Current User Context:
- User ID: ${user.id}
- Subscription Status: ${user.subscriptionStatus || 'none'}
- KYC Status: ${user.kycStatus || 'not submitted'}
- Number of Accounts: ${accounts.length}
- Account Details: ${accounts.map(a =>
  `${a.accountType} ${a.accountSize >= 150000 ? '$150K' : a.accountSize >= 100000 ? '$100K' : a.accountSize >= 50000 ? '$50K' : '$25K'} (Status: ${a.status})`
).join(', ') || 'No accounts yet'}

User's Question: ${safeUserMessage}
`

    const cappedHistory = conversationHistory.slice(-10)
    const messages: Anthropic.MessageParam[] = [

      ...cappedHistory.map((msg: any) => ({
        role: msg.role as 'user' | 'assistant',
        content: typeof msg.content === 'string'
          ? redactPii(msg.content.slice(0, 4000))
          : redactPiiDeep(msg.content),
      })),

      {
        role: 'user',
        content: userContext,
      },
    ]

    if (!anthropic) {
      console.error('[Chat] ANTHROPIC_API_KEY is not configured')
      return NextResponse.json({ error: 'AI support is temporarily unavailable' }, { status: 503 })
    }

    void (async () => {
      try {
        const classification = await classifyMessage(userMessage, {
          surface: 'chat',
          userId: user.id,
        })
        if (classification.ran && classification.isBug) {
          await sql.query(
            `INSERT INTO bug_reports (surface, user_id, chat_conversation_id, symptom_description)
             VALUES ('chat', $1, $2, $3)`,
            [user.id, conversationId, userMessage.slice(0, 4000)],
          )
        }

        if (
          classification.ran &&
          (classification.category === 'legal_question' || classification.category === 'complaint')
        ) {
          const cfg = loadBotConfig()
          if (cfg.botPolicy.legal_escalation_alerts_enabled) {
            const alertResult = await postEscalationAlert({
              category: classification.category,
              surface: 'chat',
              summary: classification.summary || userMessage.slice(0, 280),
              sender: user.email || user.id,
              threadUrl: null,
              confidence: classification.confidence,
            })
            await logClaudeEvent({
              type: 'escalation_alert_dispatched',
              surface: 'chat',
              userId: user.id,
              data: {
                category: classification.category,
                conversationId,
                ok: alertResult.ok,
                error: alertResult.error,
              },
            })
          }
        }
      } catch (e: any) {
        console.error('[Chat] background classify failed:', e?.message)
      }
    })()

    const reservation = await reserveBudget(CHAT_ESTIMATE_CENTS)
    if (!reservation) {

      return NextResponse.json(
        { error: 'AI support is at capacity right now. Please try again shortly or reach us on Discord.' },
        { status: 503 },
      )
    }

    const chatModel = loadBotConfig().costLimits.models.site_chat

    const stream = await anthropic.messages.stream({
      model: chatModel,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages,
    })

    const encoder = new TextEncoder()
    const readableStream = new ReadableStream({
      async start(controller) {
        let settled = false
        try {
          for await (const chunk of stream) {
            if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
              const text = chunk.delta.text
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`))
            }
          }

          try {
            const finalMessage = await stream.finalMessage()
            const cents = centsForUsage(
              chatModel,
              finalMessage.usage.input_tokens,
              finalMessage.usage.output_tokens,
            )
            await commitSpend(reservation.id, cents)
            settled = true
          } catch (commitErr) {
            console.error('[Chat] budget commit failed:', commitErr)
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        } catch (error) {
          console.error('Stream error:', error)
          controller.error(error)
        } finally {

          if (!settled) {
            await releaseBudget(reservation.id).catch(() => {})
          }
        }
      },
    })

    return new Response(readableStream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    })

  } catch (error: any) {
    console.error('Chat API error:', error)
    return NextResponse.json({
      error: error.message || 'Failed to process chat request'
    }, { status: 500 })
  }
}

async function findPendingVerifyBug(
  userId: string,
  conversationId: string | null,
): Promise<{ id: number; lastDeploymentUrl: string | null } | null> {
  const { rows } = await sql.query(
    `SELECT id, last_deployment_url
       FROM bug_reports
      WHERE pending_verify_at IS NOT NULL
        AND status IN ('open', 'open_iterating')
        AND surface IN ('chat', 'chat_widget')
        AND ($1::text IS NULL OR chat_conversation_id = $1 OR user_id = $2)
        AND ($1::text IS NOT NULL OR user_id = $2)
      ORDER BY
        CASE WHEN chat_conversation_id = $1 THEN 0 ELSE 1 END,
        pending_verify_at DESC
      LIMIT 1`,
    [conversationId, userId],
  )
  if (rows.length === 0) return null
  return { id: Number(rows[0].id), lastDeploymentUrl: rows[0].last_deployment_url ?? null }
}

function jsonAsSseStream(text: string): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}
