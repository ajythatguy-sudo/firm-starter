import Anthropic from '@anthropic-ai/sdk'
import { loadBotConfig, renderTemplate } from './claude-config'
import { redactPii } from './pii-redactor'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { logClaudeEvent } from './claude-events'

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (_client) return _client
  if (!ANTHROPIC_API_KEY) throw new Error('[bug-reply-classifier] ANTHROPIC_API_KEY is not set')
  _client = new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  return _client
}

const ESTIMATE_CENTS = 3

export type BugReplyOutcome = 'fixed' | 'still_broken' | 'unclear'

export interface BugReplyResult {
  outcome: BugReplyOutcome
  confidence: number
  extraDetails: string
  ran: boolean
  blocked?: 'cap' | 'api_error' | 'no_api_key'
}

export interface BugReplyContext {
  surface: 'chat' | 'discord' | 'email'
  bugReportId: number
  userId?: string | null
  discordUserId?: string | null
}

export async function classifyBugReply(
  userReply: string,
  ctx: BugReplyContext,
): Promise<BugReplyResult> {
  if (!ANTHROPIC_API_KEY) {
    return { outcome: 'unclear', confidence: 0, extraDetails: '', ran: false, blocked: 'no_api_key' }
  }
  const cfg = loadBotConfig()
  const reservation = await reserveBudget(ESTIMATE_CENTS)
  if (!reservation) {
    await logClaudeEvent({
      type: 'cap_blocked',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      bugReportId: ctx.bugReportId,
      data: { stage: 'bug_reply_interpreter' },
    })
    return { outcome: 'unclear', confidence: 0, extraDetails: '', ran: false, blocked: 'cap' }
  }

  const redacted = redactPii(userReply.slice(0, 2000))
  const systemPrompt = renderTemplate(cfg.prompts['bug-reply-interpreter'], {
    user_reply: redacted,
  })

  try {
    const result = await client().messages.create({
      model: cfg.costLimits.models.bug_reply_interpreter,
      max_tokens: 256,
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Output ONLY the JSON object.' }],
    })
    const cents = centsForUsage(
      cfg.costLimits.models.bug_reply_interpreter,
      result.usage.input_tokens,
      result.usage.output_tokens,
    )
    await commitSpend(reservation.id, cents)

    const text = extractText(result)
    const parsed = parseOutcomeJson(text)

    await logClaudeEvent({
      type: 'verify_loop_replied',
      surface: ctx.surface,
      userId: ctx.userId,
      discordUserId: ctx.discordUserId,
      bugReportId: ctx.bugReportId,
      model: cfg.costLimits.models.bug_reply_interpreter,
      costCents: cents,
      data: { outcome: parsed.outcome, confidence: parsed.confidence },
    })

    return {
      outcome: parsed.outcome,
      confidence: parsed.confidence,
      extraDetails: parsed.extraDetails,
      ran: true,
    }
  } catch (err: any) {
    await releaseBudget(reservation.id)
    console.error('[bug-reply-classifier] failed:', err?.message)
    return { outcome: 'unclear', confidence: 0, extraDetails: '', ran: false, blocked: 'api_error' }
  }
}

function extractText(msg: Anthropic.Message): string {
  return msg.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map(b => b.text)
    .join('')
}

function parseOutcomeJson(text: string): { outcome: BugReplyOutcome; confidence: number; extraDetails: string } {

  const cleaned = text.replace(/```json\s*|\s*```/g, '').trim()
  const match = cleaned.match(/\{[\s\S]*\}/)
  if (!match) return { outcome: 'unclear', confidence: 0, extraDetails: '' }
  try {
    const obj = JSON.parse(match[0])
    const outcome: BugReplyOutcome =
      obj.outcome === 'fixed' || obj.outcome === 'still_broken' ? obj.outcome : 'unclear'
    const confidence = typeof obj.confidence === 'number'
      ? Math.max(0, Math.min(1, obj.confidence))
      : 0
    const extraDetails = typeof obj.extra_details === 'string' ? obj.extra_details.slice(0, 1000) : ''
    return { outcome, confidence, extraDetails }
  } catch {
    return { outcome: 'unclear', confidence: 0, extraDetails: '' }
  }
}
