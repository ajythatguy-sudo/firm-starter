import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getOverviewStats,
  getVisitStats,
  getExpenseReport,
  getRollingKpis30d,
} from '@/lib/db'
import { getStripeRevenue } from '@/lib/stripe'
import { getWhopRevenue } from '@/lib/whop'
import { loadBotConfig } from '@/lib/claude-config'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from '@/lib/cost-tracker'
import { redactPiiDeep } from '@/lib/pii-redactor'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null

const FORECAST_RATE_LIMIT = {
  maxRequests: 5,
  windowMs: 5 * 60 * 1000,
  message: 'Too many forecast runs. Try again in a few minutes.',
}

const FORECAST_ESTIMATE_CENTS = 200

export async function POST(request: NextRequest) {
  try {
    if (!anthropic) {
      return NextResponse.json({ error: 'ANTHROPIC_API_KEY not configured' }, { status: 500 })
    }

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const adminUser = await getUserById(payload.userId)
    if (!adminUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const limited = await rateLimit(request, FORECAST_RATE_LIMIT, adminUser.id)
    if (limited) return limited

    const [overview, visits, stripeRevenue, whopRevenue, expenseReport, rolling30d] = await Promise.all([
      getOverviewStats(),
      getVisitStats(),
      getStripeRevenue(),
      getWhopRevenue(),
      getExpenseReport().catch(() => null),
      getRollingKpis30d().catch(() => null),
    ])

    const totalRevenueUsd =
      stripeRevenue.total / 100 +
      whopRevenue.total / 100 +
      (overview.orders.totalRevenueUsd || 0)

    const affiliateCommissionsTotalUsd = Math.round((overview.affiliates.totalCommissions / 100) * 100) / 100
    const affiliateCommissionsPendingUsd = Math.round((overview.affiliates.pendingCommissions / 100) * 100) / 100
    const affiliateCommissionsPaidUsd = Math.round((overview.affiliates.paidCommissions / 100) * 100) / 100

    const evalsPassedOrFunded = overview.accounts.passed + overview.accounts.funded
    const evalsResolvedAll = evalsPassedOrFunded + overview.accounts.failed
    const passRateCorrectedPct = evalsResolvedAll > 0
      ? Math.round((evalsPassedOrFunded / evalsResolvedAll) * 10000) / 100
      : 0

    const kpis = redactPiiDeep({
      generatedAt: new Date().toISOString(),
      users: overview.users,
      accounts: {
        ...overview.accounts,

        passRatePctLegacy: overview.accounts.passRate,
        passRatePctCorrected: passRateCorrectedPct,

        notionalFundingAllocatedUsd: overview.accounts.totalFundingUsd,
        notionalFundingNote: 'NOT cash. Sum of funded.account_size — i.e. allocated buying power. Excluded from any cash-position calculation.',
      },
      orders: overview.orders,
      payouts: overview.payouts,
      affiliates: {
        totalAffiliates: overview.affiliates.total,

        totalCommissionsUsd: affiliateCommissionsTotalUsd,
        pendingCommissionsUsd: affiliateCommissionsPendingUsd,
        paidCommissionsUsd: affiliateCommissionsPaidUsd,
      },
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

      rolling30d: rolling30d ?? null,

      realProfit: expenseReport
        ? {
            costPerUserUsd: expenseReport.costPerUserUsd,
            currentCycle: expenseReport.currentCycle,
            lifetime: expenseReport.lifetime,
            cyclesAvailable: expenseReport.cycles?.length || 0,
            firstUserAt: expenseReport.lifetime?.firstUserAt,

            cashOnHandUsd: (expenseReport as any).cashOnHandUsd ?? null,
            affiliatesOwedUsd: ((expenseReport as any).affiliatesOwedCents ?? null) != null
              ? Math.round(((expenseReport as any).affiliatesOwedCents / 100) * 100) / 100
              : null,
          }
        : null,
    })

    const cfg = loadBotConfig()
    const model = cfg.costLimits.models.growth_forecaster

    const SYSTEM_PROMPT = `You are a financial-modeling analyst forecasting growth AND auditing cash position for Pilot Firm, a US-based prop-firm trading platform.

CRITICAL UNIT CONVENTIONS — read carefully before reasoning about numbers:
- ALL monetary values in the snapshot are in USD DOLLARS. Keys ending in "Usd" or "UsdPerMonth" or "UsdPerDay" are dollars. There are NO cents-encoded fields in this payload (they're all converted server-side before you receive them).
- Counts are raw integers.
- Percentages are pre-multiplied (e.g. checkoutRate = 12.5 means 12.5%).
- \`accounts.notionalFundingAllocatedUsd\` is NOT cash. It's the sum of buying-power allocated to funded traders. The notional field explicitly carries a "notionalFundingNote" warning you to exclude it from cash-position math.

PASS-RATE NUANCE:
- \`accounts.passRatePctLegacy\` counts \`status='passed'\` only — that's a transient state most evals leave for \`funded\`, so legacy will read absurdly low (e.g. 3% when 230 funded traders exist). IGNORE this field.
- \`accounts.passRatePctCorrected\` = (passed + funded) / (passed + funded + failed). USE THIS as the eval-to-funded conversion rate.
- \`rolling30d.passRatePct\` = rolling-30d window using accounts.status flips in that window. USE THIS for current-trajectory pass rate.

The business sells one-time evaluation accounts (Gas / Electric / Diesel styles; Standard / Activation / Instant Funded billing, $79–$527). Funded traders earn payouts capped PER ACCOUNT SIZE — $1,000 (25K) / $1,500 (50K) / $2,000 (100K) / $2,500 (150K) per cycle. The firm retains 10% of approved payouts on the new 90/10 split (legacy accounts on the old 80/20 retain 20%); after the legacy migration nearly all accounts are 90/10, so use 10% as the going-forward retention proxy (Real Profit math).

You will receive a JSON snapshot of current KPIs (users, accounts, revenue breakdown, traffic, current-cycle real-profit, rolling-30d run-rates, cash on hand). Produce TWO outputs:

1. **Growth projections** at 3, 6, 12 months for:
   • revenue
   • total user count
   • funded-trader count
   • real profit

2. **Cash position audit** — "given last 30 days of run-rates, here's where the money goes and what should be in the bank."
   Components to break down:
   - Inflows: rolling30d.revenueUsd (dollars/30d).
   - Outflows (in priority order): Volumetrica vol cost (use realProfit.currentCycle.projectedCost as monthly proxy, or realProfit.currentCycle.volBillAmountUsd if owner has entered an invoice fact-check), payouts paid (rolling30d.payoutsPaidUsdLast30d), ad spend (realProfit.currentCycle.adSpend), other Mercury debits (realProfit.currentCycle.otherOut).
   - Firm-retained income: ~10% × payoutsPaidUsdLast30d (bookkeeping income; new 90/10 split — legacy 80/20 accounts retain 20% until the migration completes).
   - Net 30d delta: inflows − outflows + firm-retained.
   - Open liabilities: payouts.pending count × $2,500 cap upper bound (the largest per-size cycle cap, 150K), affiliates.pendingCommissionsUsd. These are obligations not yet paid out.
   - Expected end-of-30d cash position: realProfit.cashOnHandUsd + net30dDelta − openLiabilities.
   - Flag if expected position is < 0 or < $5,000 (working-capital floor).

Constraints:
- Anchor projections on the rolling30d numbers, NOT lifetime. Lifetime is only useful for shape/seasonality.
- If firstUserAt implies the business is <90 days old, label projections "early-stage / high variance" in assumptions.
- Report ranges (low / base / high) for projections. Base = your single best guess.
- Be brief in prose — the consumer is a busy operator.
- If a payload field looks anomalous (e.g. a count or rate that's inconsistent with adjacent fields), call it out as a data-quality flag in top_risks rather than silently down-weighting it.

Return ONLY valid JSON (no prose, no markdown fence) matching this exact shape:
{
  "horizons": {
    "3_months":  { "revenueUsd": {"low": number, "base": number, "high": number}, "totalUsers": {"low": number, "base": number, "high": number}, "fundedTraders": {"low": number, "base": number, "high": number}, "realProfitUsd": {"low": number, "base": number, "high": number} },
    "6_months":  { "revenueUsd": {"low": number, "base": number, "high": number}, "totalUsers": {"low": number, "base": number, "high": number}, "fundedTraders": {"low": number, "base": number, "high": number}, "realProfitUsd": {"low": number, "base": number, "high": number} },
    "12_months": { "revenueUsd": {"low": number, "base": number, "high": number}, "totalUsers": {"low": number, "base": number, "high": number}, "fundedTraders": {"low": number, "base": number, "high": number}, "realProfitUsd": {"low": number, "base": number, "high": number} }
  },
  "monthly_run_rate": { "newUsersPerMonth": number, "revenueUsdPerMonth": number, "fundedTradersAddedPerMonth": number },
  "cash_position": {
    "inflows30dUsd":              number,
    "outflows30dUsd": {
      "volumetricaUsd":           number,
      "payoutsUsd":               number,
      "adSpendUsd":               number,
      "otherUsd":                 number,
      "totalUsd":                 number
    },
    "firmRetainedFromPayoutsUsd": number,
    "net30dDeltaUsd":             number,
    "openLiabilitiesUsd": {
      "pendingPayoutsUpperBoundUsd": number,
      "affiliatesOwedUsd":           number,
      "totalUsd":                    number
    },
    "currentCashOnHandUsd":         number,
    "expectedEndOf30dCashUsd":      number,
    "workingCapitalHealth":         "healthy" | "tight" | "negative",
    "narrative": string
  },
  "key_assumptions": [string],
  "top_growth_drivers": [string],
  "top_risks": [string],
  "data_quality_flags": [string],
  "confidence": "low" | "medium" | "high",
  "summary": string
}`

    const reservation = await reserveBudget(FORECAST_ESTIMATE_CENTS)
    if (!reservation) {
      return NextResponse.json(
        { error: 'Daily AI spend cap reached. Try again after UTC reset.' },
        { status: 503 },
      )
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
            content: `Current KPI snapshot:\n\n${JSON.stringify(kpis, null, 2)}`,
          },
        ],
      })
      const actualCents = centsForUsage(model, llmResponse.usage.input_tokens, llmResponse.usage.output_tokens)
      await commitSpend(reservation.id, actualCents).catch(() => {})
    } catch (anthropicErr) {
      await releaseBudget(reservation.id).catch(() => {})
      throw anthropicErr
    }

    const textBlock = llmResponse.content.find((c: any) => c.type === 'text')
    const llmText = textBlock && 'text' in textBlock ? textBlock.text : ''
    const cleaned = llmText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim()

    let forecast: any = null
    try {
      forecast = JSON.parse(cleaned)
    } catch (parseErr) {
      console.error('[ForecastGrowth] JSON parse failed:', parseErr, 'raw:', llmText.slice(0, 500))
      return NextResponse.json(
        { error: 'Forecast model returned unparseable output. Try again.' },
        { status: 502 },
      )
    }

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      model,
      kpiSnapshot: kpis,
      forecast,
      tokens: {
        input: llmResponse.usage.input_tokens,
        output: llmResponse.usage.output_tokens,
      },
    })
  } catch (err: any) {
    console.error('[ForecastGrowth] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Failed to generate forecast' },
      { status: 500 },
    )
  }
}
