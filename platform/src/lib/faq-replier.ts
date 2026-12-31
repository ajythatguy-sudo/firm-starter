import Anthropic from '@anthropic-ai/sdk'
import { loadBotConfig, renderTemplate } from './claude-config'
import { redactPii } from './pii-redactor'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { logClaudeEvent } from './claude-events'
import { RULES_FAQ } from '@/app/rules/faqs'
import { ACCOUNT_RULES, PAYOUT_RULES } from './accountRules'
import { getSiteInfo } from './admin-chat-site-knowledge'

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

const FAQ_REPLIER_ESTIMATE_CENTS = 12

const MIN_CONFIDENCE_TO_SEND = 0.7

let _client: Anthropic | null = null
function client(): Anthropic {
  if (_client) return _client
  if (!ANTHROPIC_API_KEY) {
    throw new Error('[faq-replier] ANTHROPIC_API_KEY is not set')
  }
  _client = new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  return _client
}

export interface FaqReplierContext {
  surface: 'discord' | 'chat' | 'email'
  userId?: string | null
  discordUserId?: string | null

  category: string
}

export interface FaqReplierMatched {
  matched: true
  confidence: number
  answer: string
  citation: string

  ran: true
}

export interface FaqReplierUnmatched {
  matched: false
  confidence: number
  reasonIfUnmatched: string

  ran: boolean
  blocked?: 'cap' | 'api_error' | 'no_api_key' | 'low_confidence' | 'model_unmatched'
}

export interface FaqReplierNeedsClarification {
  matched: false
  needsClarification: true
  clarifyingQuestion: string
  confidence: number

  ran: true
}

export type FaqReplierResult =
  | FaqReplierMatched
  | FaqReplierUnmatched
  | FaqReplierNeedsClarification

export interface GenerateFaqReplyOpts {

  allowClarification?: boolean
}

export async function generateFaqReply(
  userMessage: string,
  ctx: FaqReplierContext,
  opts: GenerateFaqReplyOpts = {},
): Promise<FaqReplierResult> {
  const allowClarification = opts.allowClarification !== false
  if (!ANTHROPIC_API_KEY) {
    return { matched: false, confidence: 0, reasonIfUnmatched: 'no API key', ran: false, blocked: 'no_api_key' }
  }

  const cfg = loadBotConfig()
  const reservation = await reserveBudget(FAQ_REPLIER_ESTIMATE_CENTS)
  if (!reservation) {
    await logClaudeEvent({
      type: 'cap_blocked',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      data: { stage: 'faq_replier' },
    })
    return { matched: false, confidence: 0, reasonIfUnmatched: 'cost cap reached', ran: false, blocked: 'cap' }
  }

  const redacted = redactPii(userMessage)
  const systemPrompt = renderTemplate(cfg.prompts['faq-replier'], {
    category: ctx.category,
    user_message: redacted,
    faq_block: buildFaqBlock(),
    rules_summary: buildRulesSummary(),
  })

  try {
    const result = await client().messages.create({
      model: cfg.costLimits.models.faq_replier,
      max_tokens: 512,
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Answer if possible. JSON only.' }],
    })
    const cents = centsForUsage(
      cfg.costLimits.models.faq_replier,
      result.usage.input_tokens,
      result.usage.output_tokens,
    )
    await commitSpend(reservation.id, cents)

    const text = extractText(result)
    const parsed = parseFaqJson(text)

    await logClaudeEvent({
      type: 'faq_replier_run',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      model: cfg.costLimits.models.faq_replier,
      costCents: cents,
      data: {
        category: ctx.category,
        matched: parsed.matched,
        confidence: parsed.confidence,
        citation: parsed.citation,
        reasonIfUnmatched: parsed.reasonIfUnmatched,
        needsClarification: parsed.needsClarification,
        clarifyingQuestion: parsed.clarifyingQuestion,
        allowedClarification: allowClarification,
      },
    })

    if (
      allowClarification &&
      parsed.needsClarification &&
      parsed.clarifyingQuestion.trim().length > 0 &&
      !parsed.matched
    ) {
      return {
        matched: false,
        needsClarification: true,
        clarifyingQuestion: parsed.clarifyingQuestion.trim(),
        confidence: parsed.confidence,
        ran: true,
      }
    }

    if (!parsed.matched) {
      return {
        matched: false,
        confidence: parsed.confidence,
        reasonIfUnmatched: parsed.reasonIfUnmatched || 'model returned matched=false',
        ran: true,
        blocked: 'model_unmatched',
      }
    }

    if (parsed.confidence < MIN_CONFIDENCE_TO_SEND) {
      return {
        matched: false,
        confidence: parsed.confidence,
        reasonIfUnmatched: `confidence ${parsed.confidence.toFixed(2)} below threshold ${MIN_CONFIDENCE_TO_SEND}`,
        ran: true,
        blocked: 'low_confidence',
      }
    }

    if (!parsed.answer.trim()) {
      return {
        matched: false,
        confidence: parsed.confidence,
        reasonIfUnmatched: 'model returned empty answer',
        ran: true,
        blocked: 'model_unmatched',
      }
    }

    return {
      matched: true,
      confidence: parsed.confidence,
      answer: parsed.answer.trim(),
      citation: parsed.citation,
      ran: true,
    }
  } catch (err: any) {
    await releaseBudget(reservation.id)
    console.error('[faq-replier] generation failed:', err?.message)
    return { matched: false, confidence: 0, reasonIfUnmatched: 'API error', ran: false, blocked: 'api_error' }
  }
}

function buildFaqBlock(): string {
  return RULES_FAQ.map((item, i) => `${i + 1}. **${item.q}**\n   ${item.a}`).join('\n\n')
}

function buildRulesSummary(): string {

  const sizes = Object.entries(ACCOUNT_RULES).map(([size, r]) => {
    const k = (Number(size) / 1000).toFixed(0) + 'K'
    return `- $${k}: profit target $${r.profitTarget}, max drawdown $${r.maxDrawdown} (trailing intraday on Gas and Diesel — measured against live account equity, open positions included, on both DeepCharts and WealthCharts; end-of-day on Electric — eval and funded), ` +
      `min winning-day P&L $${r.minWinningDayPnl}, ${r.evalContracts} mini (or ${r.evalContracts * 10} micro) contracts per side`
  }).join('\n')

  const canonicalNumbers = [
    '**Authoritative numbers (canonical — quote these exactly, never round or guess)**',
    '',
    '_Payout rules_',
    `- Min payout: $${PAYOUT_RULES.MIN_PAYOUT}`,
    '- Max payout per cycle (gross, by account size): $1,000 (25K) / $1,500 (50K) / $2,000 (100K) / $2,500 (150K) — net after your profit split',
    `- Min trading days: ${PAYOUT_RULES.MIN_TRADING_DAYS}`,
    `- Min winning days: ${PAYOUT_RULES.MIN_WINNING_DAYS}`,
    `- Min winning-day P&L: $${PAYOUT_RULES.MIN_WINNING_DAY_PNL}`,
    '- Profit split: 90% trader / 10% firm, applied to the requested amount',
    '- Request limit: up to 50% of accumulated profit per cycle (every account)',
    '',
    '_Account sizes_',
    sizes,
  ].join('\n')

  return [
    canonicalNumbers,
    getSiteInfo('rules'),
    getSiteInfo('countries'),
  ].join('\n\n---\n\n')
}

function extractText(result: any): string {
  const block = result.content?.find?.((b: any) => b.type === 'text')
  return block?.text ?? ''
}

interface ParsedFaq {
  matched: boolean
  confidence: number
  answer: string
  citation: string
  reasonIfUnmatched: string
  needsClarification: boolean
  clarifyingQuestion: string
}

const FAQ_DEFAULT: ParsedFaq = {
  matched: false,
  confidence: 0,
  answer: '',
  citation: '',
  reasonIfUnmatched: 'unparseable JSON',
  needsClarification: false,
  clarifyingQuestion: '',
}

function parseFaqJson(text: string): ParsedFaq {
  try {
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return FAQ_DEFAULT
    const obj = JSON.parse(m[0])
    return {
      matched: !!obj.matched,
      confidence: typeof obj.confidence === 'number' ? obj.confidence : 0,
      answer: typeof obj.answer === 'string' ? obj.answer : '',
      citation: typeof obj.citation === 'string' ? obj.citation : '',
      reasonIfUnmatched: typeof obj.reason_if_unmatched === 'string' ? obj.reason_if_unmatched : '',
      needsClarification: !!obj.needs_clarification,
      clarifyingQuestion: typeof obj.clarifying_question === 'string' ? obj.clarifying_question : '',
    }
  } catch {
    return FAQ_DEFAULT
  }
}
