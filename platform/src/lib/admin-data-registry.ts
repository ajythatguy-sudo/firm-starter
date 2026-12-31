import { NextRequest } from 'next/server'
import { sql } from '@vercel/postgres'
import {
  getUsers,
  getAccountsPaginated,
  getAllCryptoOrders,
  getPayoutRequestsWithUsers,
  getCommissionsWithPaymentDetails,
  getAllReferredPayments,
  getAffiliateAnalytics,
  getCheckoutFunnel,
  getExpenseReport,
  getInstasettleRevenue,
  getRevenueTotals,
} from '@/lib/db'
import { getStripeRevenue } from '@/lib/stripe'
import { getWhopRevenue } from '@/lib/whop'

const USER_REDACT_FIELDS = [
  'passwordHash', 'password_hash',
  'volumetricaPassword', 'volumetrica_password',
  'l2AuthnetCustomerProfileId', 'l2AuthnetPaymentProfileId',
  'l2_authnet_customer_profile_id', 'l2_authnet_payment_profile_id',
]
function redactUser<T extends Record<string, any>>(u: T): Omit<T, typeof USER_REDACT_FIELDS[number]> {
  const out: any = {}
  for (const k of Object.keys(u)) {
    if (USER_REDACT_FIELDS.includes(k)) continue
    out[k] = u[k]
  }
  return out
}

export interface SlugParam {
  name: string
  description: string
  default?: string | number
  required?: boolean
}

export interface SlugDef {
  description: string
  params?: SlugParam[]
  handler: (request: NextRequest) => Promise<unknown>
}

function intParam(request: NextRequest, name: string, fallback: number, min = 1, max = 10_000): number {
  const v = request.nextUrl.searchParams.get(name)
  if (!v) return fallback
  const n = parseInt(v, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export const REGISTRY: Record<string, SlugDef> = {
  summary: {
    description: 'Top-line dashboard: total users, paid customers, active accounts, current-cycle revenue/cost, payout queue.',
    handler: async () => {
      const [userCountRes, paidUserCountRes, accountCountsRes, payoutCountsRes, affCountRes] = await Promise.all([
        sql.query<any>(`SELECT COUNT(*)::int AS cnt FROM users`),
        sql.query<any>(`SELECT COUNT(DISTINCT user_id)::int AS cnt FROM payments WHERE status = 'succeeded'`),
        sql.query<any>(`SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE account_type = 'eval')::int AS eval_count,
          COUNT(*) FILTER (WHERE account_type = 'funded')::int AS funded_count,
          COUNT(*) FILTER (WHERE status NOT IN ('failed','breached','disabled','cancelled'))::int AS active_count
          FROM accounts`),
        sql.query<any>(`SELECT
          COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
          COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
          COUNT(*) FILTER (WHERE status = 'paid')::int AS paid,
          COUNT(*) FILTER (WHERE status = 'denied')::int AS denied
          FROM payout_requests`),
        sql.query<any>(`SELECT COUNT(*)::int AS cnt FROM users WHERE is_affiliate = TRUE`),
      ])
      const expenses = await getExpenseReport()
      return {
        users: {
          total: Number(userCountRes.rows[0]?.cnt) || 0,
          paidCustomers: Number(paidUserCountRes.rows[0]?.cnt) || 0,
        },
        accounts: {
          total: Number(accountCountsRes.rows[0]?.total) || 0,
          eval: Number(accountCountsRes.rows[0]?.eval_count) || 0,
          funded: Number(accountCountsRes.rows[0]?.funded_count) || 0,
          active: Number(accountCountsRes.rows[0]?.active_count) || 0,
        },
        payouts: {
          pending: Number(payoutCountsRes.rows[0]?.pending) || 0,
          approved: Number(payoutCountsRes.rows[0]?.approved) || 0,
          paid: Number(payoutCountsRes.rows[0]?.paid) || 0,
          denied: Number(payoutCountsRes.rows[0]?.denied) || 0,
        },
        affiliates: { total: Number(affCountRes.rows[0]?.cnt) || 0 },
        currentCycle: expenses.currentCycle,
        lifetime: expenses.lifetime,
      }
    },
  },

  users: {
    description: 'Every user row, with sensitive fields (password hashes, Vol passwords, Authnet profile IDs) scrubbed.',
    handler: async () => {
      const users = await getUsers()
      return { count: users.length, users: users.map(redactUser) }
    },
  },

  accounts: {
    description: 'Trading accounts (eval + funded). Paginated via ?page=N&limit=M (max 1000).',
    params: [
      { name: 'page', description: '1-indexed page', default: 1 },
      { name: 'limit', description: 'Rows per page (max 1000)', default: 500 },
    ],
    handler: async (request) => {
      const page = intParam(request, 'page', 1, 1, 10_000)
      const limit = intParam(request, 'limit', 500, 1, 1000)
      return getAccountsPaginated({ page, limit })
    },
  },

  orders: {
    description: 'Instasettle / Authnet orders. Optional ?status=completed|pending|... filter.',
    params: [
      { name: 'status', description: 'Filter by status (optional)' },
    ],
    handler: async (request) => {
      const status = request.nextUrl.searchParams.get('status') || undefined
      const orders = await getAllCryptoOrders(status || undefined)
      return { count: orders.length, orders }
    },
  },

  payouts: {
    description: 'Trader payout requests joined with user email/name, including AI eval results.',
    handler: async () => {
      const payouts = await getPayoutRequestsWithUsers()
      return { count: payouts.length, payouts }
    },
  },

  commissions: {
    description: 'Affiliate commission rows with affiliate + referred user metadata + linked payment details.',
    handler: async () => {
      const commissions = await getCommissionsWithPaymentDetails()
      return { count: commissions.length, commissions }
    },
  },

  payments: {
    description: 'Every payment from a referred user (joined with referredBy code).',
    handler: async () => {
      const payments = await getAllReferredPayments()
      return { count: payments.length, payments }
    },
  },

  'affiliate-analytics': {
    description: 'Full per-affiliate analytics: click windows (24h/7d/30d/90d/all), 90-day daily time series, funnel CVRs, EPC/RPC, refund rate.',
    handler: async () => getAffiliateAnalytics(),
  },

  'checkout-funnel': {
    description: 'Session-level event funnel through the checkout page (page_loaded → size_selected → payment_method_selected → promo_applied → card_form_focused → card_submitted → card_succeeded), with drop-off at each step, plus cryptoCompleted + cardFailed totals.',
    params: [
      { name: 'days', description: 'Window length in days', default: 30 },
    ],
    handler: async (request) => {
      const days = intParam(request, 'days', 30, 1, 365)
      return getCheckoutFunnel(days)
    },
  },

  expenses: {
    description: 'Per-billing-cycle Volumetrica + payouts + ad-spend + Mercury-other report (the admin Insights cost view).',
    handler: async () => getExpenseReport(),
  },

  'revenue-reconciliation': {
    description: 'Diagnostic: shows EVERY revenue source side by side so you can see where the overview cards disagree. Includes Stripe API total, Whop API total, instasettle authnet/crypto split, getRevenueTotals MTD/30d/90d/allTime, current-cycle revenue (from getExpenseReport), and the raw payments table total. Cents-only fields are explicit (`_cents` suffix).',
    handler: async () => {
      const safe = async <T>(label: string, p: Promise<T>): Promise<T | { error: string }> => {
        try { return await p } catch (e: any) { return { error: `${label}: ${e?.message || String(e)}` } as any }
      }
      const paymentsQuery = sql.query<any>(
        `SELECT
          COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_count,
          COALESCE(SUM(amount) FILTER (WHERE status = 'succeeded'), 0)::bigint AS succeeded_cents,
          COUNT(*) FILTER (WHERE status = 'refunded')::int AS refunded_count,
          COALESCE(SUM(amount) FILTER (WHERE status = 'refunded'), 0)::bigint AS refunded_cents,
          COUNT(*)::int AS total_rows
         FROM payments`,
      )
      const [stripe, whop, instasettle, revenueTotals, expense, paymentsResult] = await Promise.all([
        safe('stripe', getStripeRevenue()),
        safe('whop', getWhopRevenue()),
        safe('instasettle', getInstasettleRevenue()),
        safe('revenueTotals', getRevenueTotals()),
        safe('expenseReport', getExpenseReport()),
        safe('paymentsTable', paymentsQuery),
      ])
      const pmt = (paymentsResult as any)?.rows?.[0] || {}
      const cycle = (expense as any)?.currentCycle
      const lifetime = (expense as any)?.lifetime
      return {
        notes: [
          'Two distinct lifetime totals exist on the admin overview. They MUST reconcile but currently use different SQL sources.',
          'legacyTotalRevenueCard = stripeApi.total + whopApi.total + instasettleDb.cryptoTotal + instasettleDb.authnetTotal (all in CENTS).',
          'chartsAllTime / cycleRevenue = instasettleDb ONLY (no Stripe, no Whop).',
          'paymentsTable.succeeded is the unified payment ledger — every Stripe + Authnet + crypto + Whop sale lands here. If it disagrees with the legacy card total, one of the per-source queries is undercount/overcount.',
          'Stripe getStripeRevenue iterates balanceTransactions{type:charge} and sums net (after Stripe fees + refund offsets). Counts only type=charge — may miss invoice payments / non-card payments.',
        ],
        legacyTotalRevenueCard_cents: ((stripe as any).total || 0) + ((whop as any).total || 0) + ((instasettle as any).cryptoTotal || 0) + ((instasettle as any).authnetTotal || 0),
        legacyTotalRevenueCard_count: ((stripe as any).count || 0) + ((whop as any).count || 0) + ((instasettle as any).cryptoCount || 0) + ((instasettle as any).authnetCount || 0),
        stripeApi: stripe,
        whopApi: whop,
        instasettleDb: instasettle,
        revenueTotalsAggregator_dollars: revenueTotals,
        currentCycle: cycle ? {
          start: cycle.start, end: cycle.end,
          daysElapsed: cycle.daysElapsed, daysInCycle: cycle.daysInCycle,
          revenue_dollars: cycle.revenue,
        } : null,
        lifetimeInstasettleFromExpenses: lifetime ? {
          totalRevenue_dollars: lifetime.totalRevenue,
        } : null,
        paymentsTable: {
          succeededCount: Number(pmt.succeeded_count) || 0,
          succeededCents: Number(pmt.succeeded_cents) || 0,
          refundedCount: Number(pmt.refunded_count) || 0,
          refundedCents: Number(pmt.refunded_cents) || 0,
          totalRows: Number(pmt.total_rows) || 0,
        },
      }
    },
  },

  'ai-events': {
    description: 'Recent claude_events audit log entries (Anthropic / classifier / fix-agent activity). ?limit=N (max 5000, default 500), ?eventType=filter.',
    params: [
      { name: 'limit', description: 'Row limit (max 5000)', default: 500 },
      { name: 'eventType', description: 'Filter by event_type (optional)' },
    ],
    handler: async (request) => {
      const limit = intParam(request, 'limit', 500, 1, 5000)
      const eventType = request.nextUrl.searchParams.get('eventType') || undefined
      const params: any[] = []
      let where = ''
      if (eventType) {
        where = `WHERE event_type = $1`
        params.push(eventType)
      }
      params.push(limit)
      const res = await sql.query<any>(
        `SELECT id, event_type, surface, user_id, discord_user_id,
                bug_report_id, error_report_id, proposal_id, data, created_at
         FROM claude_events
         ${where}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
        params,
      )
      return { count: res.rows.length, events: res.rows }
    },
  },
}

export function listCatalog(): Array<{ slug: string; description: string; params?: SlugParam[] }> {
  return Object.entries(REGISTRY).map(([slug, def]) => ({
    slug,
    description: def.description,
    ...(def.params ? { params: def.params } : {}),
  }))
}
