import Anthropic from '@anthropic-ai/sdk'
import { loadBotConfig, renderTemplate } from './claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { redactPii } from './pii-redactor'
import { logClaudeEvent } from './claude-events'

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null

const ESTIMATE_CENTS = 45

export interface StaffRatingDimension {
  name: string
  grade: string
  note: string
}

export interface StaffRating {
  overallGrade: string
  score: number
  dataSufficiency: 'high' | 'medium' | 'low'
  summary: string
  dimensions: StaffRatingDimension[]
  examples: string[]
  concerns: string[]
  rationale: string
  costCents: number
  messagesAnalyzed: number
}

export async function rateStaffPerformance(input: {

  staffLabel: string

  jobQuery: string

  transcript: string

  messagesAnalyzed: number

  metrics?: string | null
  discordUserId?: string | null
}): Promise<StaffRating> {
  if (!anthropic) throw new Error('ANTHROPIC_API_KEY not configured')

  const cfg = loadBotConfig()
  const model = cfg.costLimits.models.staff_rater
  if (!model) throw new Error('No staff_rater model configured')

  const system = renderTemplate(cfg.prompts['staff-performance'], {
    staffLabel: input.staffLabel,
    jobQuery: input.jobQuery || 'support',
  })

  const reservation = await reserveBudget(ESTIMATE_CENTS)
  if (!reservation) throw new Error('Daily Anthropic spend cap reached')

  const redactedTranscript = redactPii(input.transcript || '').slice(0, 24000)

  const metricsBlock = input.metrics ? redactPii(input.metrics).slice(0, 2000) : ''

  let resp
  try {
    resp = await anthropic.messages.create({
      model,
      max_tokens: 1600,
      system,
      messages: [
        {
          role: 'user',
          content:
            `Staff member: ${input.staffLabel}\n` +
            `Messages analyzed: ${input.messagesAnalyzed}\n\n` +
            (metricsBlock ? `${metricsBlock}\n\n` : '') +
            `Transcript (their messages only, PII-redacted):\n\n` +
            (redactedTranscript || '(no messages found for this person in recent ticket history)'),
        },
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
    throw new Error(`staff_rater returned non-JSON: ${raw.slice(0, 200)}`)
  }

  await logClaudeEvent({
    type: 'classifier_run',
    surface: 'staff_rating',
    discordUserId: input.discordUserId ?? undefined,
    model,
    costCents: actualCents,
    data: {
      overallGrade: parsed?.overall_grade,
      score: parsed?.score,
      dataSufficiency: parsed?.data_sufficiency,
      jobQuery: input.jobQuery,
      messagesAnalyzed: input.messagesAnalyzed,
    },
  }).catch(() => {})

  return {
    overallGrade: String(parsed.overall_grade || 'n/a'),
    score: Number(parsed.score) || 0,
    dataSufficiency: (['high', 'medium', 'low'].includes(parsed.data_sufficiency) ? parsed.data_sufficiency : 'low') as StaffRating['dataSufficiency'],
    summary: String(parsed.summary || ''),
    dimensions: Array.isArray(parsed.dimensions)
      ? parsed.dimensions.map((d: any) => ({ name: String(d?.name || ''), grade: String(d?.grade || 'n/a'), note: String(d?.note || '') }))
      : [],
    examples: Array.isArray(parsed.examples) ? parsed.examples.map((x: any) => String(x)) : [],
    concerns: Array.isArray(parsed.concerns) ? parsed.concerns.map((x: any) => String(x)) : [],
    rationale: String(parsed.rationale || ''),
    costCents: actualCents,
    messagesAnalyzed: input.messagesAnalyzed,
  }
}
