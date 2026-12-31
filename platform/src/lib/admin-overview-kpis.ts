import { sql } from '@vercel/postgres'
import { PROFIT_REQUEST_RULE } from '@/lib/accountRules'
import { ADMIN_CARD_CHARGE_SQL, ADMIN_PAYMENT_PT_DAY_SQL } from '@/lib/admin-card-ledger'
import {
  IGNORED_AFFILIATE_CODES,
  ignoredAffiliateCodesSqlFilter,
  ignoredPayoutUserSqlFilter,
} from '@/lib/payout-filters'
import { getSubscriptionList } from '@/lib/volumetrica'

export const OVERVIEW_VENDOR_RATES = {
  deepchartsPerUserUsd: 30,
  wealthchartsPerUserUsd: 27,
  tradeseaPerUserUsd: 35,
  tradeseaPerAccountUsd: 10,
} as const

export interface AdminOverviewKpis {
  generatedAt: string
  activeCustomers: {
    unique: number
    memberships: number
    deepcharts: number
    deepchartsSource: 'vendor_live' | 'local_lifecycle'
    wealthcharts: number
    tradesea: number
    tradeseaAccounts: number
  }
  platformRunRate: {
    billableVendorUserIds: number | null
    deepchartsUserIds: number | null
    wealthchartsUserIds: number
    tradeseaUserIds: number
    tradeseaAccounts: number
    totalUsd: number | null
    deepchartsUsd: number | null
    wealthchartsUsd: number
    tradeseaUsd: number
    deepchartsSource: 'vendor_live' | 'unavailable'
    deepchartsVerifiedAt: string | null
    deepchartsWithoutStrictActiveAccount: number
    deepchartsLocallyMarkedDeactivated: number
    deepchartsStrictLocalButVendorInactive: number
    wealthchartsUpgradeOnlyUserIds: number
    tradeseaHistoricalUserIds: number
    needsReconciliation: boolean
    rates: typeof OVERVIEW_VENDOR_RATES
  }
  cardSales: {
    mtdGrossUsd: number
    mtdCharges: number
    mtdBuyers: number
    mtdAverageChargeUsd: number
    lifetimeGrossUsd: number
    lifetimeCharges: number
  }
  customers: {
    paying: number
  }
  traderPayouts: {
    pendingCount: number
    pendingGrossUsd: number
    pendingCashUsd: number
    paidCount: number
    paidGrossUsd: number
    paidCashUsd: number
    paidMtdCashUsd: number
    uniqueRecipients: number
    paidWithTerminalRailStatusCount: number
  }
  affiliates: {
    enrolled: number
    owedAffiliateCount: number
    liabilityCents: number
    retiredOwedCount: number
    retiredLiabilityCents: number
    inFlightCents: number
    availableToQueueCents: number
    settledCommissionCents: number
    commissionCreditSpentCents: number
    cashAttributedSettledCents: number
    cashPaidCents: number
    cashPaidCount: number
    cashPaidMtdCents: number
    cashPaidMtdCount: number
    trackedCashPaidCents: number
    trackedCashSettledCents: number
    untrackedCashPaidCents: number
    untrackedCashPaidCount: number
    missingReferenceCount: number
    ledgerDeltaCents: number
    needsReconciliation: boolean
  }
  accounts: {
    activeFundedAccounts: number
    activeFundedTraders: number
    activeFundingUsd: number
    terminalPassed: number
    terminalFailed: number
    passRatePct: number
  }
}

function n(value: unknown): number {
  return Number(value) || 0
}

interface DeepchartsVendorActive {
  userIds: string[]
  verifiedAt: string | null
  source: 'vendor_live' | 'unavailable'
}

async function getDeepchartsVendorActive(): Promise<DeepchartsVendorActive> {
  try {
    const response: any = await getSubscriptionList({
      subscriptionStatus: 1,
      platform: 0,
      skip: 0,
      take: 5000,

      retries: 0,
    })
    if (!response?.success) throw new Error(response?.message || 'DeepCharts subscription read failed')

    const payload = response.data
    const rows: any[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : []
    const expected = Number(payload?.recordsFiltered ?? payload?.recordsTotal ?? rows.length)
    if (!Number.isFinite(expected) || expected > rows.length) {
      throw new Error(`DeepCharts subscription list was truncated (${rows.length}/${expected || 'unknown'})`)
    }

    const userIds = Array.from(new Set(rows
      .filter(row => Number(row?.status) === 1 && Number(row?.platform) === 0)
      .map(row => String(row?.userId || '').trim())
      .filter(Boolean)))
    return { userIds, verifiedAt: new Date().toISOString(), source: 'vendor_live' }
  } catch (error: any) {
    console.error('[Admin Overview KPIs] DeepCharts live subscription read failed:', error?.message)
    return { userIds: [], verifiedAt: null, source: 'unavailable' }
  }
}

export async function getAdminOverviewKpis(): Promise<AdminOverviewKpis> {
  const ignoredCodes = IGNORED_AFFILIATE_CODES
    .map(code => `'${code.toUpperCase().replace(/'/g, "''")}'`)
    .join(', ')

  const [activeRes, billableRes, cardRes, customerRes, payoutRes, affiliateRes, accountRes, deepchartsVendor] = await Promise.all([
    sql.query(`
      WITH live_accounts AS (
        SELECT
          a.id,
          a.user_id,
          COALESCE(a.provider, 'volumetrica') AS provider
        FROM accounts a
        JOIN users u ON u.id = a.user_id
        WHERE a.status = 'active'
          AND COALESCE(a.provisioning_status, 'completed') = 'completed'
          AND COALESCE(u.is_admin, false) = false
          AND (
            (COALESCE(a.provider, 'volumetrica') = 'volumetrica' AND u.volumetrica_deactivated_at IS NULL)
            OR (COALESCE(a.provider, 'volumetrica') = 'wealthcharts' AND u.wc_seat_disabled_at IS NULL)
            OR COALESCE(a.provider, 'volumetrica') = 'tradesea'
          )
          AND (
            (
              COALESCE(a.provider, 'volumetrica') = 'volumetrica'
              AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
              AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%'
              AND BTRIM(COALESCE(u.volumetrica_user_id, '')) <> ''
              AND LOWER(u.volumetrica_user_id) NOT LIKE 'pending%'
            )
            OR (
              COALESCE(a.provider, 'volumetrica') <> 'volumetrica'
              AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
              AND LOWER(a.external_account_id) NOT LIKE 'pending%'
              AND BTRIM(COALESCE(a.external_user_id, '')) <> ''
              AND LOWER(a.external_user_id) NOT LIKE 'pending%'
            )
          )
          ${ignoredPayoutUserSqlFilter().replace('user_id NOT IN', 'u.id NOT IN')}
      )
      SELECT
        COUNT(DISTINCT user_id)::int AS unique_users,
        COUNT(DISTINCT (user_id, provider))::int AS memberships,
        COUNT(DISTINCT user_id) FILTER (WHERE provider = 'volumetrica')::int AS deepcharts,
        COUNT(DISTINCT user_id) FILTER (WHERE provider = 'wealthcharts')::int AS wealthcharts,
        COUNT(DISTINCT user_id) FILTER (WHERE provider = 'tradesea')::int AS tradesea,
        COUNT(*) FILTER (WHERE provider = 'tradesea')::int AS tradesea_accounts
      FROM live_accounts
    `),

    sql.query(`
      WITH wealthcharts_live_accounts AS (
        SELECT
          a.user_id,
          BTRIM(a.external_user_id) AS vendor_user_id,
          a.status
        FROM accounts a
        JOIN users u ON u.id = a.user_id
        WHERE a.provider = 'wealthcharts'
          AND BTRIM(COALESCE(a.external_user_id, '')) <> ''
          AND LOWER(a.external_user_id) NOT LIKE 'pending%'
          AND a.status NOT IN ('disabled', 'failed', 'breached')
          AND u.wc_seat_disabled_at IS NULL
      ), wealthcharts_billable AS (
        SELECT DISTINCT
          user_id,
          vendor_user_id
        FROM wealthcharts_live_accounts
      ), wealthcharts_upgrade_only AS (
        SELECT vendor_user_id
        FROM wealthcharts_live_accounts
        GROUP BY vendor_user_id
        HAVING BOOL_AND(status = 'upgraded')
      ), tradesea_billable AS (
        SELECT DISTINCT
          a.user_id,
          BTRIM(a.external_user_id) AS vendor_user_id,
          a.id AS account_id,
          BTRIM(COALESCE(u.rithmic_user_id, '')) AS canonical_user_id
        FROM accounts a
        JOIN users u ON u.id = a.user_id
        WHERE a.provider = 'tradesea'
          AND a.status IN ('active', 'passed', 'awaiting_activation')
          AND COALESCE(a.provisioning_status, 'completed') = 'completed'
          AND BTRIM(COALESCE(a.external_user_id, '')) <> ''
          AND LOWER(a.external_user_id) NOT LIKE 'pending%'
          AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
          AND LOWER(a.external_account_id) NOT LIKE 'pending%'
      )
      SELECT
        (SELECT COUNT(DISTINCT vendor_user_id) FROM wealthcharts_billable)::int AS wealthcharts_user_ids,
        (SELECT COUNT(*) FROM wealthcharts_upgrade_only)::int AS wealthcharts_upgrade_only_user_ids,
        (SELECT COUNT(DISTINCT vendor_user_id) FROM tradesea_billable)::int AS tradesea_user_ids,
        (SELECT COUNT(DISTINCT account_id) FROM tradesea_billable)::int AS tradesea_accounts,
        (SELECT COUNT(DISTINCT vendor_user_id)
           FROM tradesea_billable
          WHERE vendor_user_id IS DISTINCT FROM canonical_user_id)::int AS tradesea_historical_user_ids
    `),
    sql.query(`
      WITH card_charges AS (
        SELECT
          p.amount,
          p.user_id,
          ${ADMIN_PAYMENT_PT_DAY_SQL} AS pt_day
        FROM payments p
        WHERE ${ADMIN_CARD_CHARGE_SQL}
      ), bounds AS (
        SELECT date_trunc('month', NOW() AT TIME ZONE 'America/Los_Angeles')::date AS month_start
      )
      SELECT
        COALESCE(SUM(c.amount) FILTER (WHERE c.pt_day >= b.month_start), 0)::bigint AS mtd_cents,
        COUNT(*) FILTER (WHERE c.pt_day >= b.month_start)::int AS mtd_charges,
        COUNT(DISTINCT c.user_id) FILTER (WHERE c.pt_day >= b.month_start)::int AS mtd_buyers,
        COALESCE(AVG(c.amount) FILTER (WHERE c.pt_day >= b.month_start), 0)::float AS mtd_average_cents,
        COALESCE(SUM(c.amount), 0)::bigint AS lifetime_cents,
        COUNT(*)::int AS lifetime_charges
      FROM bounds b
      LEFT JOIN card_charges c ON TRUE
      GROUP BY b.month_start
    `),
    sql.query(`
      WITH paying AS (
        SELECT p.user_id
          FROM payments p
         WHERE p.status = 'succeeded' AND p.amount > 0
        UNION
        SELECT o.user_id
          FROM instasettle_orders o
         WHERE COALESCE(o.status, '') NOT IN ('refunded', 'chargeback', 'failed', 'cancelled')
           AND (o.authnet_trans_id IS NOT NULL OR o.status = 'completed')
      )
      SELECT COUNT(DISTINCT paying.user_id)::int AS paying
        FROM paying
        JOIN users u ON u.id = paying.user_id
       WHERE COALESCE(u.is_admin, false) = false
         ${ignoredPayoutUserSqlFilter().replace('user_id NOT IN', 'paying.user_id NOT IN')}
    `),
    sql.query(`
      SELECT
        COUNT(*) FILTER (
          WHERE pr.status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
        )::int AS pending_count,
        COALESCE(SUM(pr.amount) FILTER (
          WHERE pr.status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
        ), 0)::float AS pending_gross,
        COALESCE(SUM(pr.amount * CASE
          WHEN COALESCE(a.split_basis_at, a.created_at) >= '${PROFIT_REQUEST_RULE.ACTIVATION_ISO}' THEN 0.9 ELSE 0.8 END
        ) FILTER (
          WHERE pr.status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
        ), 0)::float AS pending_cash,
        COUNT(*) FILTER (WHERE pr.status = 'paid')::int AS paid_count,
        COALESCE(SUM(pr.amount) FILTER (WHERE pr.status = 'paid'), 0)::float AS paid_gross,
        COALESCE(SUM(pr.amount * CASE
          WHEN COALESCE(a.split_basis_at, a.created_at) >= '${PROFIT_REQUEST_RULE.ACTIVATION_ISO}' THEN 0.9 ELSE 0.8 END
        ) FILTER (WHERE pr.status = 'paid'), 0)::float AS paid_cash,
        COALESCE(SUM(pr.amount * CASE
          WHEN COALESCE(a.split_basis_at, a.created_at) >= '${PROFIT_REQUEST_RULE.ACTIVATION_ISO}' THEN 0.9 ELSE 0.8 END
        ) FILTER (
          WHERE pr.status = 'paid'
            AND (pr.paid_at AT TIME ZONE 'America/Los_Angeles')::date >=
                date_trunc('month', NOW() AT TIME ZONE 'America/Los_Angeles')::date
        ), 0)::float AS paid_mtd_cash,
        COUNT(DISTINCT pr.user_id) FILTER (WHERE pr.status = 'paid')::int AS unique_recipients,
        COUNT(*) FILTER (
          WHERE pr.status = 'paid'
            AND (
              pr.mercury_send_status = 'approved'
              OR pr.wise_send_status = 'outgoing_payment_sent'
              OR pr.mercury_transaction_id IS NOT NULL
            )
        )::int AS paid_with_terminal_rail_status
      FROM payout_requests pr
      LEFT JOIN accounts a ON a.id = pr.account_id
      WHERE 1=1
        ${ignoredPayoutUserSqlFilter().replace('user_id NOT IN', 'pr.user_id NOT IN')}
    `),
    sql.query(`
      WITH commission_rollup AS (
        SELECT
          COUNT(DISTINCT c.affiliate_user_id) FILTER (WHERE c.status IN ('pending', 'approved'))::int AS owed_affiliates,
          COALESCE(SUM(c.amount) FILTER (WHERE c.status IN ('pending', 'approved')), 0)::bigint AS liability_cents,
          COUNT(DISTINCT c.affiliate_user_id) FILTER (
            WHERE c.status IN ('pending', 'approved')
              AND COALESCE(u.is_affiliate, false) = false
          )::int AS retired_owed_count,
          COALESCE(SUM(c.amount) FILTER (
            WHERE c.status IN ('pending', 'approved')
              AND COALESCE(u.is_affiliate, false) = false
          ), 0)::bigint AS retired_liability_cents,
          COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'paid'), 0)::bigint AS settled_cents
        FROM commissions c
        LEFT JOIN users u ON u.id = c.affiliate_user_id
        WHERE 1=1
          ${ignoredAffiliateCodesSqlFilter()}
      ), payout_rollup AS (
        SELECT
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status IN ('pending', 'approved', 'processing')
          ), 0)::bigint AS in_flight_cents,
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status = 'paid' AND COALESCE(ap.payout_kind, 'cash') = 'cash'
          ), 0)::bigint AS cash_paid_cents,
          COUNT(*) FILTER (
            WHERE ap.status = 'paid' AND COALESCE(ap.payout_kind, 'cash') = 'cash'
          )::int AS cash_paid_count,
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND (((COALESCE(ap.processed_at, ap.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'America/Los_Angeles')::date >=
                   date_trunc('month', NOW() AT TIME ZONE 'America/Los_Angeles')::date)
          ), 0)::bigint AS cash_paid_mtd_cents,
          COUNT(*) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND (((COALESCE(ap.processed_at, ap.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'America/Los_Angeles')::date >=
                   date_trunc('month', NOW() AT TIME ZONE 'America/Los_Angeles')::date)
          )::int AS cash_paid_mtd_count,
          COUNT(*) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND (ap.txn_reference IS NULL OR BTRIM(ap.txn_reference) = '')
          )::int AS missing_reference_count,
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'commission_credit'
          ), 0)::bigint AS commission_credit_spent_cents,
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND ap.commissions_settled_cents IS NOT NULL
          ), 0)::bigint AS tracked_cash_paid_cents,
          COALESCE(SUM(ap.commissions_settled_cents) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND ap.commissions_settled_cents IS NOT NULL
          ), 0)::bigint AS tracked_cash_settled_cents,
          COALESCE(SUM(ap.amount) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND ap.commissions_settled_cents IS NULL
          ), 0)::bigint AS untracked_cash_paid_cents,
          COUNT(*) FILTER (
            WHERE ap.status = 'paid'
              AND COALESCE(ap.payout_kind, 'cash') = 'cash'
              AND ap.commissions_settled_cents IS NULL
          )::int AS untracked_cash_paid_count
        FROM affiliate_payouts ap
        LEFT JOIN users u ON u.id = ap.affiliate_user_id
        WHERE UPPER(COALESCE(u.affiliate_code, '')) NOT IN (${ignoredCodes})
      ), earned_by_affiliate AS (
        SELECT c.affiliate_user_id,
               COALESCE(SUM(c.amount), 0)::bigint AS earned_cents
          FROM commissions c
          LEFT JOIN users u ON u.id = c.affiliate_user_id
         WHERE c.status IN ('pending', 'approved')
           ${ignoredAffiliateCodesSqlFilter()}
         GROUP BY c.affiliate_user_id
      ), inflight_by_affiliate AS (
        SELECT ap.affiliate_user_id,
               COALESCE(SUM(ap.amount), 0)::bigint AS inflight_cents
          FROM affiliate_payouts ap
          LEFT JOIN users u ON u.id = ap.affiliate_user_id
         WHERE ap.status IN ('pending', 'approved', 'processing')
           AND UPPER(COALESCE(u.affiliate_code, '')) NOT IN (${ignoredCodes})
         GROUP BY ap.affiliate_user_id
      ), available_rollup AS (
        SELECT COALESCE(SUM(GREATEST(0, e.earned_cents - COALESCE(i.inflight_cents, 0))), 0)::bigint AS available_cents
          FROM earned_by_affiliate e
          LEFT JOIN inflight_by_affiliate i ON i.affiliate_user_id = e.affiliate_user_id
      ), enrolled AS (
        SELECT COUNT(*)::int AS n
          FROM users u
         WHERE COALESCE(u.is_affiliate, false) = true
           AND UPPER(COALESCE(u.affiliate_code, '')) NOT IN (${ignoredCodes})
      )
      SELECT commission_rollup.*, payout_rollup.*,
             available_rollup.available_cents, enrolled.n AS enrolled
        FROM commission_rollup, payout_rollup, available_rollup, enrolled
    `),
    sql.query(`
      SELECT
        COUNT(*) FILTER (
          WHERE a.account_type = 'funded' AND a.status = 'active'
            AND COALESCE(a.provisioning_status, 'completed') = 'completed'
            AND (
              (COALESCE(a.provider, 'volumetrica') = 'volumetrica'
                AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
                AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%')
              OR
              (COALESCE(a.provider, 'volumetrica') <> 'volumetrica'
                AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
                AND LOWER(a.external_account_id) NOT LIKE 'pending%')
            )
        )::int AS active_funded_accounts,
        COUNT(DISTINCT a.user_id) FILTER (
          WHERE a.account_type = 'funded' AND a.status = 'active'
            AND COALESCE(a.provisioning_status, 'completed') = 'completed'
            AND (
              (COALESCE(a.provider, 'volumetrica') = 'volumetrica'
                AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
                AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%')
              OR
              (COALESCE(a.provider, 'volumetrica') <> 'volumetrica'
                AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
                AND LOWER(a.external_account_id) NOT LIKE 'pending%')
            )
        )::int AS active_funded_traders,
        COALESCE(SUM(a.account_size) FILTER (
          WHERE a.account_type = 'funded' AND a.status = 'active'
            AND COALESCE(a.provisioning_status, 'completed') = 'completed'
            AND (
              (COALESCE(a.provider, 'volumetrica') = 'volumetrica'
                AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
                AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%')
              OR
              (COALESCE(a.provider, 'volumetrica') <> 'volumetrica'
                AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
                AND LOWER(a.external_account_id) NOT LIKE 'pending%')
            )
        ), 0)::bigint AS active_funding,
        COUNT(*) FILTER (
          WHERE a.account_type = 'evaluation'
            AND a.status IN ('passed', 'upgraded', 'awaiting_activation', 'pending_activation')
        )::int AS terminal_passed,
        COUNT(*) FILTER (
          WHERE a.account_type = 'evaluation' AND a.status = 'failed'
        )::int AS terminal_failed
      FROM accounts a
      JOIN users u ON u.id = a.user_id
      WHERE COALESCE(u.is_admin, false) = false
        ${ignoredPayoutUserSqlFilter().replace('user_id NOT IN', 'a.user_id NOT IN')}
    `),
    getDeepchartsVendorActive(),
  ])

  const deepchartsReconciliationRes = deepchartsVendor.userIds.length > 0
    ? await sql.query(`
        SELECT
          COUNT(DISTINCT u.volumetrica_user_id) FILTER (
            WHERE u.volumetrica_deactivated_at IS NOT NULL
          )::int AS locally_marked_deactivated,
          COUNT(DISTINCT u.volumetrica_user_id) FILTER (
            WHERE NOT EXISTS (
              SELECT 1
              FROM accounts a
              WHERE a.user_id = u.id
                AND COALESCE(a.provider, 'volumetrica') = 'volumetrica'
                AND a.status = 'active'
                AND COALESCE(a.provisioning_status, 'completed') = 'completed'
                AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
                AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%'
            )
          )::int AS without_strict_active_account,
          (
            SELECT COUNT(DISTINCT lu.volumetrica_user_id)::int
            FROM users lu
            JOIN accounts la ON la.user_id = lu.id
            WHERE COALESCE(la.provider, 'volumetrica') = 'volumetrica'
              AND la.status = 'active'
              AND COALESCE(la.provisioning_status, 'completed') = 'completed'
              AND BTRIM(COALESCE(la.volumetrica_account_id, '')) <> ''
              AND LOWER(la.volumetrica_account_id) NOT LIKE 'pending%'
              AND BTRIM(COALESCE(lu.volumetrica_user_id, '')) <> ''
              AND NOT (lu.volumetrica_user_id = ANY($1::text[]))
          ) AS strict_local_but_vendor_inactive
        FROM users u
        WHERE u.volumetrica_user_id = ANY($1::text[])
      `, [deepchartsVendor.userIds])
    : { rows: [{}] }

  const verifiedActiveRes = deepchartsVendor.source === 'vendor_live'
    ? await sql.query(`
        WITH live_accounts AS (
          SELECT
            a.id,
            a.user_id,
            COALESCE(a.provider, 'volumetrica') AS provider
          FROM accounts a
          JOIN users u ON u.id = a.user_id
          WHERE a.status = 'active'
            AND COALESCE(a.provisioning_status, 'completed') = 'completed'
            AND COALESCE(u.is_admin, false) = false
            AND (
              (
                COALESCE(a.provider, 'volumetrica') = 'volumetrica'
                AND BTRIM(COALESCE(a.volumetrica_account_id, '')) <> ''
                AND LOWER(a.volumetrica_account_id) NOT LIKE 'pending%'
                AND BTRIM(COALESCE(u.volumetrica_user_id, '')) <> ''
                AND u.volumetrica_user_id = ANY($1::text[])
              )
              OR (
                COALESCE(a.provider, 'volumetrica') = 'wealthcharts'
                AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
                AND LOWER(a.external_account_id) NOT LIKE 'pending%'
                AND BTRIM(COALESCE(a.external_user_id, '')) <> ''
                AND LOWER(a.external_user_id) NOT LIKE 'pending%'
                AND u.wc_seat_disabled_at IS NULL
              )
              OR (
                COALESCE(a.provider, 'volumetrica') = 'tradesea'
                AND BTRIM(COALESCE(a.external_account_id, '')) <> ''
                AND LOWER(a.external_account_id) NOT LIKE 'pending%'
                AND BTRIM(COALESCE(a.external_user_id, '')) <> ''
                AND LOWER(a.external_user_id) NOT LIKE 'pending%'
              )
            )
            ${ignoredPayoutUserSqlFilter().replace('user_id NOT IN', 'u.id NOT IN')}
        )
        SELECT
          COUNT(DISTINCT user_id)::int AS unique_users,
          COUNT(DISTINCT (user_id, provider))::int AS memberships,
          COUNT(DISTINCT user_id) FILTER (WHERE provider = 'volumetrica')::int AS deepcharts,
          COUNT(DISTINCT user_id) FILTER (WHERE provider = 'wealthcharts')::int AS wealthcharts,
          COUNT(DISTINCT user_id) FILTER (WHERE provider = 'tradesea')::int AS tradesea,
          COUNT(*) FILTER (WHERE provider = 'tradesea')::int AS tradesea_accounts
        FROM live_accounts
      `, [deepchartsVendor.userIds])
    : activeRes

  const active = verifiedActiveRes.rows[0] || {}
  const billable = billableRes.rows[0] || {}
  const deepchartsReconciliation = deepchartsReconciliationRes.rows[0] || {}
  const cards = cardRes.rows[0] || {}
  const customers = customerRes.rows[0] || {}
  const payouts = payoutRes.rows[0] || {}
  const affiliates = affiliateRes.rows[0] || {}
  const accounts = accountRes.rows[0] || {}

  const deepcharts = n(active.deepcharts)
  const wealthcharts = n(active.wealthcharts)
  const tradesea = n(active.tradesea)
  const activeTradeseaAccounts = n(active.tradesea_accounts)
  const deepchartsUserIds = deepchartsVendor.source === 'vendor_live'
    ? deepchartsVendor.userIds.length
    : null
  const wealthchartsUserIds = n(billable.wealthcharts_user_ids)
  const tradeseaUserIds = n(billable.tradesea_user_ids)
  const billableTradeseaAccounts = n(billable.tradesea_accounts)
  const billableVendorUserIds = deepchartsUserIds === null
    ? null
    : deepchartsUserIds + wealthchartsUserIds + tradeseaUserIds
  const deepchartsUsd = deepchartsUserIds === null
    ? null
    : deepchartsUserIds * OVERVIEW_VENDOR_RATES.deepchartsPerUserUsd
  const wealthchartsUsd = wealthchartsUserIds * OVERVIEW_VENDOR_RATES.wealthchartsPerUserUsd
  const tradeseaUsd =
    tradeseaUserIds * OVERVIEW_VENDOR_RATES.tradeseaPerUserUsd
    + billableTradeseaAccounts * OVERVIEW_VENDOR_RATES.tradeseaPerAccountUsd

  const liabilityCents = n(affiliates.liability_cents)
  const inFlightCents = n(affiliates.in_flight_cents)
  const settledCommissionCents = n(affiliates.settled_cents)
  const commissionCreditSpentCents = n(affiliates.commission_credit_spent_cents)
  const cashAttributedSettledCents = Math.max(0, settledCommissionCents - commissionCreditSpentCents)
  const cashPaidCents = n(affiliates.cash_paid_cents)
  const ledgerDeltaCents = cashPaidCents - cashAttributedSettledCents
  const missingReferenceCount = n(affiliates.missing_reference_count)
  const trackedCashPaidCents = n(affiliates.tracked_cash_paid_cents)
  const trackedCashSettledCents = n(affiliates.tracked_cash_settled_cents)
  const untrackedCashPaidCount = n(affiliates.untracked_cash_paid_count)
  const terminalPassed = n(accounts.terminal_passed)
  const terminalFailed = n(accounts.terminal_failed)

  return {
    generatedAt: new Date().toISOString(),
    activeCustomers: {
      unique: n(active.unique_users),
      memberships: n(active.memberships),
      deepcharts,
      deepchartsSource: deepchartsVendor.source === 'vendor_live' ? 'vendor_live' : 'local_lifecycle',
      wealthcharts,
      tradesea,
      tradeseaAccounts: activeTradeseaAccounts,
    },
    platformRunRate: {
      billableVendorUserIds,
      deepchartsUserIds,
      wealthchartsUserIds,
      tradeseaUserIds,
      tradeseaAccounts: billableTradeseaAccounts,
      totalUsd: deepchartsUsd === null ? null : deepchartsUsd + wealthchartsUsd + tradeseaUsd,
      deepchartsUsd,
      wealthchartsUsd,
      tradeseaUsd,
      deepchartsSource: deepchartsVendor.source,
      deepchartsVerifiedAt: deepchartsVendor.verifiedAt,
      deepchartsWithoutStrictActiveAccount: n(deepchartsReconciliation.without_strict_active_account),
      deepchartsLocallyMarkedDeactivated: n(deepchartsReconciliation.locally_marked_deactivated),
      deepchartsStrictLocalButVendorInactive: n(deepchartsReconciliation.strict_local_but_vendor_inactive),
      wealthchartsUpgradeOnlyUserIds: n(billable.wealthcharts_upgrade_only_user_ids),
      tradeseaHistoricalUserIds: n(billable.tradesea_historical_user_ids),
      needsReconciliation:
        deepchartsVendor.source !== 'vendor_live'
        || n(deepchartsReconciliation.without_strict_active_account) > 0
        || n(deepchartsReconciliation.locally_marked_deactivated) > 0
        || n(deepchartsReconciliation.strict_local_but_vendor_inactive) > 0
        || n(billable.wealthcharts_upgrade_only_user_ids) > 0
        || n(billable.tradesea_historical_user_ids) > 0,
      rates: OVERVIEW_VENDOR_RATES,
    },
    cardSales: {
      mtdGrossUsd: n(cards.mtd_cents) / 100,
      mtdCharges: n(cards.mtd_charges),
      mtdBuyers: n(cards.mtd_buyers),
      mtdAverageChargeUsd: n(cards.mtd_average_cents) / 100,
      lifetimeGrossUsd: n(cards.lifetime_cents) / 100,
      lifetimeCharges: n(cards.lifetime_charges),
    },
    customers: { paying: n(customers.paying) },
    traderPayouts: {
      pendingCount: n(payouts.pending_count),
      pendingGrossUsd: n(payouts.pending_gross),
      pendingCashUsd: n(payouts.pending_cash),
      paidCount: n(payouts.paid_count),
      paidGrossUsd: n(payouts.paid_gross),
      paidCashUsd: n(payouts.paid_cash),
      paidMtdCashUsd: n(payouts.paid_mtd_cash),
      uniqueRecipients: n(payouts.unique_recipients),
      paidWithTerminalRailStatusCount: n(payouts.paid_with_terminal_rail_status),
    },
    affiliates: {
      enrolled: n(affiliates.enrolled),
      owedAffiliateCount: n(affiliates.owed_affiliates),
      liabilityCents,
      retiredOwedCount: n(affiliates.retired_owed_count),
      retiredLiabilityCents: n(affiliates.retired_liability_cents),
      inFlightCents,
      availableToQueueCents: n(affiliates.available_cents),
      settledCommissionCents,
      commissionCreditSpentCents,
      cashAttributedSettledCents,
      cashPaidCents,
      cashPaidCount: n(affiliates.cash_paid_count),
      cashPaidMtdCents: n(affiliates.cash_paid_mtd_cents),
      cashPaidMtdCount: n(affiliates.cash_paid_mtd_count),
      trackedCashPaidCents,
      trackedCashSettledCents,
      untrackedCashPaidCents: n(affiliates.untracked_cash_paid_cents),
      untrackedCashPaidCount,
      missingReferenceCount,
      ledgerDeltaCents,
      needsReconciliation:
        ledgerDeltaCents !== 0
        || trackedCashPaidCents !== trackedCashSettledCents
        || untrackedCashPaidCount > 0
        || missingReferenceCount > 0,
    },
    accounts: {
      activeFundedAccounts: n(accounts.active_funded_accounts),
      activeFundedTraders: n(accounts.active_funded_traders),
      activeFundingUsd: n(accounts.active_funding),
      terminalPassed,
      terminalFailed,
      passRatePct: terminalPassed + terminalFailed > 0
        ? Math.round((terminalPassed / (terminalPassed + terminalFailed)) * 10_000) / 100
        : 0,
    },
  }
}
