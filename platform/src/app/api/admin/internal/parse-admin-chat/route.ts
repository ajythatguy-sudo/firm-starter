import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import Anthropic from '@anthropic-ai/sdk'
import { loadBotConfig } from '@/lib/claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import { logClaudeEvent } from '@/lib/claude-events'
import { redactPii, redactPiiDeep } from '@/lib/pii-redactor'
import {
  findUsersBySearch,
  getUserById,
  getAccountById,
  getAccountsByUserId,
  getPayoutRequestById,
  getPayoutRequestsByUserId,
  getUsers,
  getOverviewStats,
  getOpsDigestStats,
} from '@/lib/db'
import { sql } from '@vercel/postgres'
import { getSiteInfo, type SiteInfoTopic } from '@/lib/admin-chat-site-knowledge'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null

const ADMIN_CHAT_ESTIMATE_CENTS = 250

const MAX_ITERATIONS = 8

function verifyBearer(authHeader: string): boolean {
  if (!DISCORD_BOT_INTERNAL_SECRET) return false
  const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
  const a = Buffer.from(authHeader)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

const ADMIN_CHAT_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
const ADMIN_CHAT_RATE_LIMIT_MAX = 30
const adminChatRateBuckets = new Map<string, number[]>()
async function checkAdminChatRateLimit(discordUserId: string): Promise<boolean> {
  const now = Date.now()
  const cutoff = now - ADMIN_CHAT_RATE_LIMIT_WINDOW_MS
  const bucket = (adminChatRateBuckets.get(discordUserId) ?? []).filter(t => t > cutoff)
  if (bucket.length >= ADMIN_CHAT_RATE_LIMIT_MAX) {
    adminChatRateBuckets.set(discordUserId, bucket)
    return false
  }
  bucket.push(now)
  adminChatRateBuckets.set(discordUserId, bucket)

  if (adminChatRateBuckets.size > 1000) {
    for (const k of Array.from(adminChatRateBuckets.keys())) {
      const v = adminChatRateBuckets.get(k) ?? []
      if (v.filter(t => t > cutoff).length === 0) adminChatRateBuckets.delete(k)
    }
  }
  return true
}

const READ_TOOL_NAMES = new Set([
  'lookup_user',
  'lookup_account_by_vol_id',
  'get_user_summary',
  'get_account_summary',
  'get_payout_summary',
  'list_pending_payouts',
  'list_kyc_pending',
  'list_stuck_initialized_accounts',
  'get_business_overview',
  'get_ops_stats',
  'get_site_info',
])

const ACTION_TOOL_NAMES = new Set([
  'reset_trading_days',
  'reset_onboarding_agreement',
  'set_professional_status',
])

const TOOLS: Anthropic.Tool[] = [

  {
    name: 'lookup_user',
    description: 'Fuzzy search users by email, name, Discord ID, or user_id. Returns up to 10 matches with their accounts. Use this FIRST whenever the admin mentions a person.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search string.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'lookup_account_by_vol_id',
    description: 'Find an account by its Volumetrica account UUID (e.g. 00000000-0000-4000-8000-000000000000). Returns the owner email + account record. Support tickets often quote the Vol UUID rather than our internal acc_ id, so use this when the admin pastes a UUID.',
    input_schema: {
      type: 'object',
      properties: {
        vol_account_id: { type: 'string', description: 'The Volumetrica account UUID (8-4-4-4-12 hex format).' },
      },
      required: ['vol_account_id'],
    },
  },
  {
    name: 'get_user_summary',
    description: 'Full record for one user: profile, KYC status, every account they own, every payout they have submitted. Use when you already have a user_id and need the whole picture.',
    input_schema: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: 'The user_… id.' },
      },
      required: ['user_id'],
    },
  },
  {
    name: 'get_account_summary',
    description: 'Detail for one account: type, size, status, Vol id, billing style, override flags.',
    input_schema: {
      type: 'object',
      properties: {
        account_id: { type: 'string', description: 'The acc_… id.' },
      },
      required: ['account_id'],
    },
  },
  {
    name: 'get_payout_summary',
    description: 'Detail for one payout request: amount, status, AI eval verdict + reasoning + day counts, payment-rail lifecycle (Mercury / Wise).',
    input_schema: {
      type: 'object',
      properties: {
        payout_id: { type: 'string', description: 'The payout_… id.' },
      },
      required: ['payout_id'],
    },
  },
  {
    name: 'list_pending_payouts',
    description: 'List payouts currently in the admin queue (status pending / pending_review / awaiting_kyc). Returns key fields and AI eval state per row.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Max rows. Default 20.' },
      },
    },
  },
  {
    name: 'list_kyc_pending',
    description: 'List traders currently in KYC review (status pending or in_review).',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Max rows. Default 20.' },
      },
    },
  },
  {
    name: 'list_stuck_initialized_accounts',
    description: 'List funded accounts stuck at status=`initialized` for >30 min — these are accounts where the eval→funded auto-activate flow completed locally but the Volumetrica enableAccount() call never landed, so the trader sees "Initialized" in DeepCharts and cannot trade. Returns vol_header, vol_uuid, owner email, billing_style, age. Use when the admin asks "is anyone else stuck on initialized", "are there other similar cases", or "find all the upgrade-failed accounts".',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_business_overview',
    description: 'Current-cycle revenue + money-out breakdown + real profit + active user count + lifetime totals. The same numbers the admin Overview dashboard shows.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_ops_stats',
    description: 'Last-24h support/ops snapshot: support tickets opened + escalated, payouts pending/approved/paid/stuck (>24h), KYC pending, new signups. Use this for "how are we doing", "how many tickets", "how many escalations", "any stuck payouts", "how many signups today" style questions. Counts are over a rolling 24h window unless the field says otherwise (pending/approved/KYC are current totals).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_site_info',
    description: 'Fetch the canonical, trader-facing content for FAQs, trading rules, plan terms, allowed/disallowed behaviors, and country eligibility — the same content shown on /rules and /allowed-countries. Use this whenever the admin asks about what traders can/cannot do, what the official answer is to a common question, plan pricing, payout rules, reset terms, contract limits, drawdown, hedging policy, L2 details, blocked countries, etc. Always quote verbatim from the returned text rather than paraphrasing — the goal is the admin gets the same answer a trader would see on the public site.',
    input_schema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: ['faq', 'rules', 'countries', 'all'],
          description: '`faq` = public FAQ list. `rules` = trading rules, plan pricing, payout terms, reset terms, allowed/prohibited behaviors. `countries` = allowed/blocked country policy. `all` = everything (use sparingly — long). Default: all.',
        },
      },
    },
  },

  {
    name: 'reset_trading_days',
    description: 'PROPOSE clearing tradingDaysOverride + winningDaysOverride on an account. Does NOT execute; the bot posts a confirm embed in #claude-proposals.',
    input_schema: {
      type: 'object',
      properties: {
        account_id: { type: 'string', description: 'The acc_… id of the account.' },
        reason: { type: 'string', description: 'Short justification, ≤200 chars.' },
      },
      required: ['account_id', 'reason'],
    },
  },
  {
    name: 'reset_onboarding_agreement',
    description: 'PROPOSE clearing the trader-agreement-accepted flag on a user. Does NOT execute; the bot posts a confirm embed.',
    input_schema: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: 'The user_… id of the user.' },
        reason: { type: 'string', description: 'Short justification, ≤200 chars.' },
      },
      required: ['user_id', 'reason'],
    },
  },
  {
    name: 'set_professional_status',
    description: 'PROPOSE toggling is_professional on a user. Does NOT execute; the bot posts a confirm embed.',
    input_schema: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: 'The user_… id of the user.' },
        is_professional: { type: 'boolean', description: 'Target value.' },
        reason: { type: 'string', description: 'Short justification, ≤200 chars.' },
      },
      required: ['user_id', 'is_professional', 'reason'],
    },
  },
  {
    name: 'clarify',
    description: 'Ask the admin a single follow-up question. Use only when intent is genuinely ambiguous after you have already tried the relevant read tools.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question to send to the admin.' },
      },
      required: ['question'],
    },
  },
]

interface ToolResult {
  ok: boolean
  data?: any
  error?: string
}

async function executeReadTool(name: string, input: any): Promise<ToolResult> {
  try {
    switch (name) {
      case 'lookup_user': {
        const q = String(input?.query ?? '').trim()
        if (q.length < 2) return { ok: false, error: 'query too short' }
        const matches = await findUsersBySearch(q, 10)
        const enriched = await Promise.all(matches.map(async (u: any) => {
          const accounts = await getAccountsByUserId(u.id).catch(() => [])
          return {
            id: u.id, email: u.email, name: u.name, surname: u.surname,
            isAdmin: u.isAdmin, kycStatus: u.kycStatus,
            accounts: accounts.map(a => ({
              id: a.id, accountType: a.accountType, accountSize: a.accountSize,
              status: a.status, volHeader: a.volHeader ?? null,
              tradingDaysOverride: a.tradingDaysOverride ?? null,
              winningDaysOverride: a.winningDaysOverride ?? null,
            })),
          }
        }))
        return { ok: true, data: { matches: enriched, count: enriched.length } }
      }
      case 'lookup_account_by_vol_id': {
        const volId = String(input?.vol_account_id ?? '').trim()
        if (!volId) return { ok: false, error: 'vol_account_id required' }
        const { rows } = await sql.query(
          `SELECT a.id              AS account_id,
                  a.user_id         AS user_id,
                  a.account_type    AS account_type,
                  a.account_size    AS account_size,
                  a.status          AS status,
                  a.vol_header      AS vol_header,
                  a.volumetrica_account_id AS volumetrica_account_id,
                  a.trading_days_override  AS trading_days_override,
                  a.winning_days_override  AS winning_days_override,
                  a.created_at      AS account_created_at,
                  u.email           AS user_email,
                  u.name            AS user_name,
                  u.surname         AS user_surname,
                  u.kyc_status      AS user_kyc_status
             FROM accounts a
             JOIN users u ON u.id = a.user_id
            WHERE a.volumetrica_account_id = $1
            LIMIT 1`,
          [volId],
        )
        if (rows.length === 0) return { ok: false, error: `no account with vol_account_id=${volId}` }
        return { ok: true, data: rows[0] }
      }
      case 'get_user_summary': {
        const user = await getUserById(String(input?.user_id ?? ''))
        if (!user) return { ok: false, error: 'user not found' }
        const [accounts, payouts] = await Promise.all([
          getAccountsByUserId(user.id).catch(() => []),
          getPayoutRequestsByUserId(user.id).catch(() => []),
        ])
        return {
          ok: true,
          data: {
            id: user.id, email: user.email, name: user.name, surname: user.surname,
            isAdmin: user.isAdmin, isProfessional: user.isProfessional,
            kycStatus: user.kycStatus, kycSubmittedAt: user.kycSubmittedAt,
            traderAgreementAccepted: user.traderAgreementAccepted,
            createdAt: user.createdAt,
            accounts: accounts.map(a => ({
              id: a.id, accountType: a.accountType, accountSize: a.accountSize,
              status: a.status, volHeader: a.volHeader ?? null,
              tradingDaysOverride: a.tradingDaysOverride ?? null,
              winningDaysOverride: a.winningDaysOverride ?? null,
              createdAt: a.createdAt,
            })),
            payouts: payouts.slice(0, 20).map(p => ({
              id: p.id, amount: p.amount, status: p.status,
              paymentMethod: p.paymentMethod,
              tradingDays: p.tradingDays, winningDays: p.winningDays,
              aiEvalStatus: (p as any).aiEvalStatus ?? null,
              aiEvalDecision: (p as any).aiEvalDecision ?? null,
              createdAt: p.createdAt,
            })),
          },
        }
      }
      case 'get_account_summary': {
        const account = await getAccountById(String(input?.account_id ?? ''))
        if (!account) return { ok: false, error: 'account not found' }
        return {
          ok: true,
          data: {
            id: account.id, userId: account.userId,
            accountType: account.accountType, accountSize: account.accountSize,
            status: account.status, volHeader: account.volHeader ?? null,
            volumetricaAccountId: account.volumetricaAccountId ?? null,
            billingStyle: (account as any).billingStyle ?? null,
            tradingDaysOverride: account.tradingDaysOverride ?? null,
            winningDaysOverride: account.winningDaysOverride ?? null,
            createdAt: account.createdAt,
          },
        }
      }
      case 'get_payout_summary': {
        const p = await getPayoutRequestById(String(input?.payout_id ?? ''))
        if (!p) return { ok: false, error: 'payout not found' }
        return {
          ok: true,
          data: {
            id: p.id, userId: p.userId, accountId: p.accountId,
            amount: p.amount, status: p.status,
            paymentMethod: p.paymentMethod,
            tradingDays: p.tradingDays, winningDays: p.winningDays,
            aiEvalStatus: (p as any).aiEvalStatus ?? null,
            aiEvalDecision: (p as any).aiEvalDecision ?? null,
            aiEvalMessage: (p as any).aiEvalMessage ?? null,
            aiEvalReasoning: (p as any).aiEvalReasoning ?? null,
            mercurySendStatus: (p as any).mercurySendStatus ?? null,
            mercurySendFailureReason: (p as any).mercurySendFailureReason ?? null,
            wiseSendStatus: (p as any).wiseSendStatus ?? null,
            wiseSendFailureReason: (p as any).wiseSendFailureReason ?? null,
            createdAt: p.createdAt,
          },
        }
      }
      case 'list_pending_payouts': {
        const limit = Math.max(1, Math.min(50, Number(input?.limit) || 20))
        const { rows } = await sql.query(
          `SELECT pr.id, pr.user_id, pr.account_id, pr.amount, pr.status,
                  pr.payment_method, pr.trading_days, pr.winning_days,
                  pr.ai_eval_status, pr.ai_eval_decision,
                  LEFT(COALESCE(pr.ai_eval_message, ''), 240) AS ai_eval_message_short,
                  pr.created_at, u.email AS user_email, u.name AS user_name
             FROM payout_requests pr
             LEFT JOIN users u ON u.id = pr.user_id
            WHERE pr.status IN ('pending', 'pending_review', 'awaiting_kyc')
            ORDER BY pr.created_at DESC
            LIMIT $1`,
          [limit],
        )
        return { ok: true, data: { count: rows.length, payouts: rows } }
      }
      case 'list_kyc_pending': {
        const limit = Math.max(1, Math.min(50, Number(input?.limit) || 20))
        const users = await getUsers()
        const queue = users
          .filter(u => u.kycStatus === 'pending' || u.kycStatus === 'in_review')
          .slice(0, limit)
          .map(u => ({
            id: u.id, email: u.email, name: u.name, surname: u.surname,
            kycStatus: u.kycStatus, kycSubmittedAt: u.kycSubmittedAt,
            kycProvider: (u as any).kycProvider ?? null,
            country: u.country ?? null,
          }))
        return { ok: true, data: { count: queue.length, users: queue } }
      }
      case 'list_stuck_initialized_accounts': {

        const { rows } = await sql.query(`
          SELECT a.id                          AS account_id,
                 a.vol_header                  AS vol_header,
                 a.volumetrica_account_id      AS vol_uuid,
                 a.account_size                AS account_size,
                 a.billing_style               AS billing_style,
                 a.funded_eval_account_id      AS linked_eval_id,
                 a.created_at                  AS created_at,
                 ROUND(EXTRACT(EPOCH FROM (NOW() - a.created_at)) / 60)::int AS minutes_since_created,
                 u.email                       AS user_email,
                 u.name                        AS user_name,
                 u.surname                     AS user_surname
            FROM accounts a
            LEFT JOIN users u ON u.id = a.user_id
           WHERE a.account_type      = 'funded'
             AND a.status            = 'initialized'
             AND a.billing_style     IN ('standard', 'instant')
             AND a.funded_eval_account_id IS NOT NULL
             AND a.created_at        < NOW() - INTERVAL '30 minutes'
             AND a.created_at        > NOW() - INTERVAL '7 days'
             AND EXISTS (
               SELECT 1 FROM accounts e
                WHERE e.id     = a.funded_eval_account_id
                  AND e.status = 'upgraded'
             )
           ORDER BY a.created_at ASC
           LIMIT 50
        `)
        return { ok: true, data: { count: rows.length, stuck: rows } }
      }
      case 'get_business_overview': {
        const overview = await getOverviewStats()
        return { ok: true, data: overview }
      }
      case 'get_ops_stats': {
        const stats = await getOpsDigestStats()
        return { ok: true, data: stats }
      }
      case 'get_site_info': {
        const raw = String(input?.topic ?? 'all').toLowerCase()
        const topic: SiteInfoTopic =
          raw === 'faq' || raw === 'rules' || raw === 'countries' ? raw : 'all'
        return { ok: true, data: { topic, content: getSiteInfo(topic) } }
      }
      default:
        return { ok: false, error: `unknown read tool: ${name}` }
    }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'tool execution failed' }
  }
}

interface ParseRequestBody {
  message: string
  discordUserId: string
}

export async function POST(request: NextRequest) {
  if (!DISCORD_BOT_INTERNAL_SECRET) {
    return NextResponse.json({ kind: 'error', message: 'Internal secret not configured' }, { status: 503 })
  }
  if (!verifyBearer(request.headers.get('authorization') ?? '')) {
    return NextResponse.json({ kind: 'error', message: 'Unauthorized' }, { status: 401 })
  }
  if (!anthropic) {
    return NextResponse.json({ kind: 'error', message: 'ANTHROPIC_API_KEY not configured' }, { status: 503 })
  }

  let body: ParseRequestBody
  try { body = await request.json() } catch {
    return NextResponse.json({ kind: 'error', message: 'Invalid JSON' }, { status: 400 })
  }
  if (!body.message || !body.discordUserId) {
    return NextResponse.json({ kind: 'error', message: 'message and discordUserId required' }, { status: 400 })
  }

  const rateLimitOk = await checkAdminChatRateLimit(body.discordUserId)
  if (!rateLimitOk) {
    return NextResponse.json({
      kind: 'error',
      message: 'Rate limit: 30 admin-chat calls / 5 min per user. Try again shortly.',
    }, { status: 429 })
  }

  const cfg = loadBotConfig()
  const model = cfg.costLimits.models.admin_chat
  const systemPrompt = cfg.prompts['admin-chat']
  if (!systemPrompt) {
    return NextResponse.json({ kind: 'error', message: 'admin-chat prompt missing from config/bot/prompts' }, { status: 500 })
  }

  const reservation = await reserveBudget(ADMIN_CHAT_ESTIMATE_CENTS)
  if (!reservation) {
    return NextResponse.json({ kind: 'error', message: 'Daily AI spend cap reached.' }, { status: 503 })
  }

  const redactedMessage = redactPii(body.message)
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: `Admin message: ${redactedMessage}` },
  ]

  let totalCents = 0
  const toolTrace: Array<{ name: string; input: any; ok: boolean }> = []

  try {
    for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
      const stream = anthropic.messages.stream({
        model,

        max_tokens: 24_000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'high' },
        system: systemPrompt,
        tools: TOOLS,
        tool_choice: { type: 'auto' },
        messages,
      } as any)
      const resp = await stream.finalMessage()
      totalCents += centsForUsage(model, resp.usage.input_tokens, resp.usage.output_tokens)

      const toolUseBlocks = resp.content.filter((b: any) => b.type === 'tool_use') as
        Array<{ type: 'tool_use'; id: string; name: string; input: any }>
      const textBlock = resp.content.find((b: any) => b.type === 'text') as
        { type: 'text'; text: string } | undefined

      if (toolUseBlocks.length === 0) {
        await commitSpend(reservation.id, totalCents).catch(() => {})
        const text = textBlock?.text?.trim() || 'I have no answer for that.'
        await logClaudeEvent({
          type: 'admin_chat_parsed',
          surface: 'discord',
          discordUserId: body.discordUserId,
          model,
          costCents: totalCents,
          data: {
            result: 'answer',
            iterations: iter + 1,
            tools: toolTrace,
            answerSnippet: text.slice(0, 500),
          },
        })
        return NextResponse.json({ kind: 'answer', text })
      }

      const actionBlock = toolUseBlocks.find(b => ACTION_TOOL_NAMES.has(b.name))
      const clarifyBlock = toolUseBlocks.find(b => b.name === 'clarify')

      if (actionBlock) {
        await commitSpend(reservation.id, totalCents).catch(() => {})
        await logClaudeEvent({
          type: 'admin_chat_parsed',
          surface: 'discord',
          discordUserId: body.discordUserId,
          model,
          costCents: totalCents,
          data: {
            result: 'action_proposal',
            iterations: iter + 1,
            tools: toolTrace,
            actionTool: actionBlock.name,
            actionInput: actionBlock.input,
          },
        })
        return NextResponse.json({
          kind: 'tool_call',
          tool: actionBlock.name,
          input: actionBlock.input,
        })
      }

      if (clarifyBlock) {
        await commitSpend(reservation.id, totalCents).catch(() => {})
        await logClaudeEvent({
          type: 'admin_chat_parsed',
          surface: 'discord',
          discordUserId: body.discordUserId,
          model,
          costCents: totalCents,
          data: {
            result: 'clarify',
            iterations: iter + 1,
            tools: toolTrace,
            question: String(clarifyBlock.input?.question ?? '').slice(0, 500),
          },
        })
        return NextResponse.json({
          kind: 'clarify',
          question: String(clarifyBlock.input?.question || 'Could you clarify?').slice(0, 1500),
        })
      }

      messages.push({ role: 'assistant', content: resp.content as any })
      const toolResults: any[] = []
      for (const tu of toolUseBlocks) {
        if (!READ_TOOL_NAMES.has(tu.name)) {
          toolResults.push({
            type: 'tool_result',
            tool_use_id: tu.id,
            content: JSON.stringify({ ok: false, error: `unsupported tool: ${tu.name}` }),
            is_error: true,
          })
          toolTrace.push({ name: tu.name, input: tu.input, ok: false })
          continue
        }
        const result = await executeReadTool(tu.name, tu.input)
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,

          content: JSON.stringify(redactPiiDeep(result)),
          is_error: !result.ok,
        })
        toolTrace.push({ name: tu.name, input: tu.input, ok: result.ok })
      }
      messages.push({ role: 'user', content: toolResults })
    }

    await commitSpend(reservation.id, totalCents).catch(() => {})
    await logClaudeEvent({
      type: 'admin_chat_parsed',
      surface: 'discord',
      discordUserId: body.discordUserId,
      model,
      costCents: totalCents,
      data: {
        result: 'iteration_cap',
        iterations: MAX_ITERATIONS,
        tools: toolTrace,
      },
    })
    return NextResponse.json({
      kind: 'error',
      message: `Agent loop reached ${MAX_ITERATIONS} iterations without a terminal response.`,
    })
  } catch (err: any) {
    await releaseBudget(reservation.id).catch(() => {})
    console.error('[admin/internal/parse-admin-chat]', err)
    return NextResponse.json({ kind: 'error', message: err?.message || 'unknown' }, { status: 500 })
  }
}
