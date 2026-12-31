import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { requireAdmin } from '@/lib/require-admin'
import { loadBotConfig, renderTemplate } from '@/lib/claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const INVESTIGATOR_ESTIMATE_CENTS = 30

let _client: Anthropic | null = null
function client(): Anthropic {
  if (_client) return _client
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set')
  _client = new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  return _client
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    if (!ANTHROPIC_API_KEY) {
      return NextResponse.json({ error: 'AI evaluator not configured' }, { status: 503 })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || !body.query || !body.dossier) {
      return NextResponse.json({ error: 'Body must include {query, dossier}' }, { status: 400 })
    }

    const cfg = loadBotConfig()
    const reservation = await reserveBudget(INVESTIGATOR_ESTIMATE_CENTS)
    if (!reservation) {
      return NextResponse.json({ error: 'Daily AI budget cap reached' }, { status: 429 })
    }

    const dossier = { ...(body.dossier as any) }
    if (Array.isArray(dossier.orders) && dossier.orders.length > 30) {
      dossier.orders = dossier.orders.slice(0, 30)
      dossier._orders_truncated = true
    }
    const dossierJson = JSON.stringify(dossier, null, 2).slice(0, 60_000)

    const systemPrompt = renderTemplate(cfg.prompts.investigator, {
      query: String(body.query).slice(0, 200),
      dossier_json: dossierJson,
    })

    let llmResponse: Anthropic.Messages.Message
    try {
      llmResponse = await client().messages.create({
        model: cfg.costLimits.models.investigator,
        max_tokens: 1200,
        system: systemPrompt,
        messages: [{ role: 'user', content: 'Output the JSON verdict now.' }],
      })
      const actualCents = centsForUsage(
        cfg.costLimits.models.investigator,
        llmResponse.usage.input_tokens,
        llmResponse.usage.output_tokens,
      )
      await commitSpend(reservation.id, actualCents).catch(() => {})
    } catch (err: any) {
      await releaseBudget(reservation.id).catch(() => {})
      console.error('[admin/investigate/ai-summary] Anthropic call failed:', err?.message)
      return NextResponse.json({ error: 'AI evaluator call failed' }, { status: 502 })
    }

    const textBlock = llmResponse.content.find((c: any) => c.type === 'text')
    const raw = textBlock && 'text' in textBlock ? textBlock.text : ''
    let parsed: any = null
    try {
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()
      const match = cleaned.match(/\{[\s\S]*\}/)
      parsed = match ? JSON.parse(match[0]) : null
    } catch (e: any) {
      console.error('[admin/investigate/ai-summary] JSON parse failed:', e?.message, 'raw:', raw.slice(0, 500))
    }

    await logClaudeEvent({
      type: 'admin_action_proposed',
      surface: 'admin',
      data: {
        stage: 'investigator_verdict',
        query: String(body.query).slice(0, 200),
        verdict: parsed?.verdict || 'parse_failed',
        confidence: parsed?.confidence ?? null,
        model: cfg.costLimits.models.investigator,
      },
    }).catch(() => {})

    if (!parsed) {
      return NextResponse.json({
        error: 'AI returned unparseable output',
        raw: raw.slice(0, 1000),
      }, { status: 502 })
    }

    return NextResponse.json({
      verdict: parsed.verdict || 'inconclusive',
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : null,
      headline: typeof parsed.headline === 'string' ? parsed.headline : '',
      keyFindings: Array.isArray(parsed.key_findings) ? parsed.key_findings : [],
      recommendedActions: Array.isArray(parsed.recommended_actions) ? parsed.recommended_actions : [],
      dataGaps: Array.isArray(parsed.data_gaps) ? parsed.data_gaps : [],
      model: cfg.costLimits.models.investigator,
    })
  } catch (error: any) {
    console.error('[admin/investigate/ai-summary] error:', error)
    return NextResponse.json({ error: error?.message || 'Internal error' }, { status: 500 })
  }
}
