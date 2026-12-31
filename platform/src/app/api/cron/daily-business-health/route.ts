import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import Anthropic from '@anthropic-ai/sdk'
import {
  ensureSchema,
  getOverviewStats,
  getVisitStats,
  getExpenseReport,
  saveBusinessHealthReport,
  getCheckoutFunnel,
} from '@/lib/db'
import { getStripeRevenue } from '@/lib/stripe'
import { getWhopRevenue } from '@/lib/whop'
import { loadBotConfig } from '@/lib/claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import { redactPiiDeep } from '@/lib/pii-redactor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null

const HEALTH_ESTIMATE_CENTS = 150

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  if (!anthropic) {
    console.warn('[daily-business-health] ANTHROPIC_API_KEY not configured; skipping')
    return NextResponse.json({ ok: true, skipped: 'no_api_key' })
  }

  try {
    const [overview, visits, stripeRevenue, whopRevenue, expenseReport, funnel] = await Promise.all([
      getOverviewStats(),
      getVisitStats(),
      getStripeRevenue(),
      getWhopRevenue(),
      getExpenseReport().catch(() => null),
      getCheckoutFunnel(30).catch(() => null),
    ])

    const totalRevenueUsd =
      stripeRevenue.total / 100 +
      whopRevenue.total / 100 +
      (overview.orders.totalRevenueUsd || 0)

    const kpis = redactPiiDeep({
      generatedAt: new Date().toISOString(),
      users: overview.users,
      accounts: overview.accounts,
      orders: overview.orders,
      payouts: overview.payouts,
      affiliates: overview.affiliates,
      revenue: {
        totalUsd: Math.round(totalRevenueUsd * 100) / 100,
        breakdown: {
          stripeUsd: stripeRevenue.total / 100,
          whopUsd: whopRevenue.total / 100,
          cardUsd: overview.orders.cardRevenueUsd || 0,
          cryptoUsd: overview.orders.cryptoRevenueUsd || 0,
        },
      },
      traffic: {
        visitsTotal: visits.total,
        visitsThisMonth: visits.thisMonth,
        visitsThisWeek: visits.thisWeek,
        visitsToday: visits.today,
        checkoutTotal: visits.checkoutTotal,
        checkoutThisMonth: visits.checkoutThisMonth,
        checkoutRate:
          visits.total > 0
            ? Math.round((visits.checkoutTotal / visits.total) * 10000) / 100
            : 0,
      },
      checkoutFunnel: funnel,
      realProfit: expenseReport
        ? {
            costPerUserUsd: expenseReport.costPerUserUsd,
            currentCycle: expenseReport.currentCycle,
            lifetime: expenseReport.lifetime,
            cyclesAvailable: expenseReport.cycles?.length || 0,
          }
        : null,
    })

    const cfg = loadBotConfig()
    const model = cfg.costLimits.models.business_health

    const SYSTEM_PROMPT = `You are the in-house analyst for Pilot Firm, a prop-firm trading platform. Once a day you read the KPI snapshot below and produce a candid business-health briefing for the operator.

CRITICAL UNIT CONVENTIONS — read carefully before reasoning about numbers:
- ALL monetary values in the snapshot are in USD DOLLARS (not cents). E.g. revenue.totalUsd = 4200 means $4,200.00, NOT $420,000 and NOT $42.
- Counts (users, accounts, sessions, sales) are integers, treat as raw counts.
- Percentages are pre-multiplied (e.g. checkoutRate = 12.5 means 12.5%, not 1250%).
- If a number looks impossibly large (revenue > $1M for an early-stage prop firm, or a single payout > $2,000), flag it as "data quality" rather than acting on it.

You will receive:
- users, accounts, orders, payouts, affiliates aggregates
- revenue breakdown by source (Stripe, Whop, card, crypto) — ALL in USD dollars
- traffic + checkout-page visit counts + checkout funnel drop-off (page_loaded → size_selected → payment_method_selected → promo_applied → card_form_focused → card_submitted → card_succeeded)
- real-profit cycle data in USD dollars (revenue minus Volumetrica vendor cost, payouts, ads, other; plus the firm-retained share of payouts — 10% on the new 90/10 split, 20% on legacy 80/20; use 10% as the going-forward retention proxy)

Write for a busy founder. Be direct. Don't pad. Don't repeat the input numbers in prose — only cite a metric when you're using it to make a point.

Return ONLY valid JSON (no prose, no markdown fence) matching this exact shape:
{
  "headline": string,
  "overall_grade": "A" | "B" | "C" | "D" | "F",
  "health_areas": [
    { "area": "revenue" | "growth" | "funnel" | "unit_economics" | "affiliates" | "operations", "status": "strong" | "okay" | "weak" | "critical", "comment": string }
  ],
  "funnel_observations": {
    "biggest_drop_step": string,
    "biggest_drop_pct": number,
    "comment": string
  },
  "what_is_working": [string],
  "what_is_bleeding": [string],
  "this_week_actions": [string],
  "watch_list": [string],
  "kpi_movers": [
    { "metric": string, "direction": "up" | "down" | "flat", "comment": string }
  ]
}`

    const reservation = await reserveBudget(HEALTH_ESTIMATE_CENTS)
    if (!reservation) {
      console.warn('[daily-business-health] daily Anthropic cap reached; skipping today')
      return NextResponse.json({ ok: true, skipped: 'cost_cap' })
    }

    let llmResponse: Anthropic.Messages.Message
    try {
      llmResponse = await anthropic.messages.create({
        model,
        max_tokens: 4000,
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: `Today's KPI snapshot:\n\n${JSON.stringify(kpis, null, 2)}`,
          },
        ],
      })
      const actualCents = centsForUsage(model, llmResponse.usage.input_tokens, llmResponse.usage.output_tokens)
      await commitSpend(reservation.id, actualCents).catch(() => {})

      const textBlock = llmResponse.content.find((c: any) => c.type === 'text')
      const llmText = textBlock && 'text' in textBlock ? textBlock.text : ''
      const cleaned = llmText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim()

      let insights: any
      try {
        insights = JSON.parse(cleaned)
      } catch {
        insights = { error: 'unparseable', raw: llmText.slice(0, 1000) }
      }

      const id = await saveBusinessHealthReport({
        model,
        kpiSnapshot: kpis,
        insights,
        tokensIn: llmResponse.usage.input_tokens,
        tokensOut: llmResponse.usage.output_tokens,
        costCents: actualCents,
      })

      return NextResponse.json({
        ok: true,
        reportId: id,
        model,
        tokens: {
          input: llmResponse.usage.input_tokens,
          output: llmResponse.usage.output_tokens,
        },
        costCents: actualCents,
      })
    } catch (anthropicErr: any) {
      await releaseBudget(reservation.id).catch(() => {})
      console.error('[daily-business-health] Anthropic call failed:', anthropicErr?.message)
      return NextResponse.json({ ok: true, error: anthropicErr?.message || 'anthropic_failed' })
    }
  } catch (err: any) {
    console.error('[daily-business-health] outer failure:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message || 'unknown' })
  }
}
