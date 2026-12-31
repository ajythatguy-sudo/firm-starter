import Anthropic from '@anthropic-ai/sdk'
import {
  loadBotConfig, renderTemplate, type ClassifierCategories,
} from './claude-config'
import { redactPii } from './pii-redactor'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { logClaudeEvent } from './claude-events'
import type { VisionImage } from './vision'

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (_client) return _client
  if (!ANTHROPIC_API_KEY) {
    throw new Error('[claude-safety] ANTHROPIC_API_KEY is not set')
  }
  _client = new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  return _client
}

const CLASSIFIER_ESTIMATE_CENTS = 5
const SAFETY_FILTER_ESTIMATE_CENTS = 3

export type ClassifierAction = 'hard_block' | 'faq_reply' | 'route_to_fix_loop' | 'escalate_human' | 'password_reset' | 'resend_credentials'

export interface ClassifierResult {
  category: string
  action: ClassifierAction
  confidence: number
  isBug: boolean
  summary: string

  ran: boolean

  blocked?: 'cap' | 'api_error' | 'no_api_key'
}

export interface ClassifierContext {
  surface: 'discord' | 'chat' | 'email'

  userId?: string | null

  discordUserId?: string | null
}

export async function classifyMessage(
  message: string,
  ctx: ClassifierContext,
  opts?: { images?: VisionImage[] },
): Promise<ClassifierResult> {
  if (!ANTHROPIC_API_KEY) {
    return fallback('no_api_key', ctx)
  }
  const cfg = loadBotConfig()
  const cats = cfg.classifierCategories
  const reservation = await reserveBudget(CLASSIFIER_ESTIMATE_CENTS)
  if (!reservation) {
    await logClaudeEvent({ type: 'cap_blocked', surface: ctx.surface, userId: ctx.userId, discordUserId: ctx.discordUserId, data: { stage: 'classifier' } })
    return fallback('cap', ctx)
  }

  const redacted = redactPii(message)
  const systemPrompt = renderTemplate(cfg.prompts.classifier, {
    categories_block: prettyCategoriesBlock(cats),
  })
  const images = opts?.images ?? []

  const userContent: string | Anthropic.ContentBlockParam[] = images.length === 0
    ? redacted
    : [
        { type: 'text', text: redacted },
        ...images,
      ]

  try {
    const result = await client().messages.create({
      model: cfg.costLimits.models.classifier,
      max_tokens: 256,
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    })
    const cents = centsForUsage(
      cfg.costLimits.models.classifier,
      result.usage.input_tokens,
      result.usage.output_tokens,
    )
    await commitSpend(reservation.id, cents)

    const text = extractText(result)
    const json = parseClassifierJson(text)
    const cat = cats.categories.find(c => c.name === json.category)
    const action = (cat?.action ?? 'escalate_human') as ClassifierAction

    await logClaudeEvent({
      type: 'classifier_run',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      model: cfg.costLimits.models.classifier,
      costCents: cents,
      data: {
        category: json.category,
        confidence: json.confidence,
        action,
        imageCount: images.length,
      },
    })

    return {
      category: json.category,
      action,
      confidence: json.confidence,
      isBug: json.is_bug,
      summary: json.summary,
      ran: true,
    }
  } catch (err: any) {
    await releaseBudget(reservation.id)
    console.error('[claude-safety] classifier failed:', err?.message)
    return fallback('api_error', ctx)
  }
}

export interface SafetyFilterResult {
  safe: boolean
  reason: string
  ran: boolean
  blocked?: 'cap' | 'api_error' | 'no_api_key'
}

export async function safetyFilterReply(draftReply: string, ctx: ClassifierContext): Promise<SafetyFilterResult> {
  if (!ANTHROPIC_API_KEY) {
    return { safe: false, reason: 'safety filter unavailable (no api key)', ran: false, blocked: 'no_api_key' }
  }
  const cfg = loadBotConfig()
  const reservation = await reserveBudget(SAFETY_FILTER_ESTIMATE_CENTS)
  if (!reservation) {
    await logClaudeEvent({ type: 'cap_blocked', surface: ctx.surface, userId: ctx.userId, discordUserId: ctx.discordUserId, data: { stage: 'safety_filter' } })
    return { safe: false, reason: 'cost cap reached', ran: false, blocked: 'cap' }
  }

  const systemPrompt = renderTemplate(cfg.prompts['safety-filter'], {
    draft_reply: draftReply,
  })

  try {
    const result = await client().messages.create({
      model: cfg.costLimits.models.safety_filter,
      max_tokens: 128,
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Decide.' }],
    })
    const cents = centsForUsage(
      cfg.costLimits.models.safety_filter,
      result.usage.input_tokens,
      result.usage.output_tokens,
    )
    await commitSpend(reservation.id, cents)

    const text = extractText(result)
    const parsed = parseSafetyJson(text)

    await logClaudeEvent({
      type: 'safety_filter_run',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      model: cfg.costLimits.models.safety_filter,
      costCents: cents,
      data: { safe: parsed.safe, reason: parsed.reason || '' },
    })

    return { safe: parsed.safe, reason: parsed.reason || '', ran: true }
  } catch (err: any) {
    await releaseBudget(reservation.id)
    console.error('[claude-safety] safety filter failed:', err?.message)
    return { safe: false, reason: 'safety filter API error', ran: false, blocked: 'api_error' }
  }
}

function fallback(reason: 'cap' | 'api_error' | 'no_api_key', _ctx: ClassifierContext): ClassifierResult {
  return {
    category: 'unknown',
    action: 'escalate_human',
    confidence: 0,
    isBug: false,
    summary: '',
    ran: false,
    blocked: reason,
  }
}

function prettyCategoriesBlock(cats: ClassifierCategories): string {
  return cats.categories
    .map(c => `- **${c.name}** (action: ${c.action}): ${c.description.replace(/\n\s+/g, ' ').trim()}`)
    .join('\n')
}

function extractText(result: any): string {
  const block = result.content?.find?.((b: any) => b.type === 'text')
  return block?.text ?? ''
}

const CLASSIFIER_DEFAULT = { category: 'unknown', confidence: 0, is_bug: false, summary: '' }

function parseClassifierJson(text: string): { category: string; confidence: number; is_bug: boolean; summary: string } {
  try {
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return CLASSIFIER_DEFAULT
    const obj = JSON.parse(m[0])
    return {
      category: typeof obj.category === 'string' ? obj.category : 'unknown',
      confidence: typeof obj.confidence === 'number' ? obj.confidence : 0,
      is_bug: !!obj.is_bug,
      summary: typeof obj.summary === 'string' ? obj.summary : '',
    }
  } catch {
    return CLASSIFIER_DEFAULT
  }
}

function parseSafetyJson(text: string): { safe: boolean; reason: string } {
  try {
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return { safe: false, reason: 'no JSON in safety filter response' }
    const obj = JSON.parse(m[0])
    return {
      safe: !!obj.safe,
      reason: typeof obj.reason === 'string' ? obj.reason : '',
    }
  } catch {
    return { safe: false, reason: 'unparseable safety filter response' }
  }
}
