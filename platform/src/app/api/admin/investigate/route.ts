import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/require-admin'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

interface UserRow {
  id: string
  email: string
  name: string | null
  surname: string | null
  phone: string | null
  country: string | null
  discord_id: string | null
  affiliate_code: string | null
  referred_by: string | null
  trader_agreement_ip_address: string | null
  created_at: string
  kyc_status: string | null
}

interface AccountRow {
  id: string
  user_id: string
  volumetrica_account_id: string | null
  account_type: string
  account_size: number
  status: string
  billing_style: string | null
  account_style: string | null

  split_basis_at: string | null
  created_at: string

  legacy_migration_bonus: boolean | null
}

interface OrderRow {
  id: string
  user_id: string
  email: string | null
  amount_usd: number
  product_id: string | null
  payment_method: string | null
  authnet_trans_id: string | null
  account_size: number | null
  billing_style: string | null
  status: string
  created_at: string
}

interface PayoutRow {
  id: string
  user_id: string
  account_id: string
  amount: number
  status: string
  payment_method: string | null
  payment_details: any
  ai_eval_decision: string | null
  ai_eval_flags: any
  ai_eval_reasoning: string | null
  trading_days: number | null
  winning_days: number | null
  created_at: string
}

interface RecipientRow {
  user_id: string
  payment_method: string
  routing_number: string | null
  account_number_last4: string | null
  mercury_recipient_id: string | null
  created_at: string
}

function isUuidLike(s: string) {
  return /^[a-z0-9_-]{8,64}$/i.test(s)
}

function normalizePhone(p: string | null | undefined): string | null {
  if (!p) return null
  const digits = String(p).replace(/\D/g, '')
  return digits.length >= 7 ? digits : null
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    const q = (request.nextUrl.searchParams.get('q') || '').trim()
    if (!q || q.length < 2) {
      return NextResponse.json({ error: 'Search term required (min 2 chars)' }, { status: 400 })
    }

    const qDigits = q.replace(/\D/g, '')
    const phoneCondition = qDigits.length >= 7 ? `OR REGEXP_REPLACE(phone, '\\D', '', 'g') = $2` : ''
    const seedRows = await sql.query(
      `SELECT id, email, name, surname, phone, country, discord_id,
              affiliate_code, referred_by, trader_agreement_ip_address,
              created_at, kyc_status
         FROM users
        WHERE email ILIKE $1
           OR discord_id = $3
           OR id = $3
           OR LOWER(name) LIKE LOWER($4)
           OR LOWER(surname) LIKE LOWER($4)
           OR UPPER(affiliate_code) = UPPER($3)
           ${phoneCondition}
        ORDER BY created_at DESC
        LIMIT 50`,
      qDigits.length >= 7 ? [`%${q}%`, qDigits, q, `%${q}%`] : [`%${q}%`, '', q, `%${q}%`],
    )
    const seedUsers = seedRows.rows as UserRow[]

    if (seedUsers.length === 0) {
      return NextResponse.json({
        query: q,
        matchCount: 0,
        message: 'No users matched. Try an email, Discord ID, phone (digits only), or user ID.',
      })
    }

    const seedIds = seedUsers.map(u => u.id)
    const phoneKeys = new Set<string>()
    const ipKeys    = new Set<string>()
    const discordIds = new Set<string>()
    const affiliateCodes = new Set<string>()
    for (const u of seedUsers) {
      const p = normalizePhone(u.phone); if (p) phoneKeys.add(p)
      if (u.trader_agreement_ip_address) ipKeys.add(u.trader_agreement_ip_address)
      if (u.discord_id) discordIds.add(u.discord_id)
      if (u.affiliate_code) affiliateCodes.add(u.affiliate_code)
    }

    const wiseEmails = new Set<string>()
    const bankKeys = new Set<string>()
    const seedPayouts = (await sql.query(
      `SELECT id, user_id, account_id, amount, status, payment_method,
              payment_details, ai_eval_decision, ai_eval_flags, ai_eval_reasoning,
              trading_days, winning_days, created_at
         FROM payout_requests
        WHERE user_id = ANY($1::text[])
        ORDER BY created_at DESC`,
      [seedIds],
    )).rows as PayoutRow[]
    for (const p of seedPayouts) {
      const det = p.payment_details || {}
      if (typeof det.email === 'string' && det.email.trim()) {
        wiseEmails.add(det.email.trim().toLowerCase())
      }
    }
    const seedRecipients = (await sql.query(
      `SELECT user_id, payment_method, routing_number, account_number_last4,
              mercury_recipient_id, created_at
         FROM payout_recipients
        WHERE user_id = ANY($1::text[])`,
      [seedIds],
    )).rows as RecipientRow[]
    for (const r of seedRecipients) {
      if (r.routing_number && r.account_number_last4) {
        bankKeys.add(`${r.payment_method}|${r.routing_number}|${r.account_number_last4}`)
      }
    }

    const linkedUsersRes = await sql.query(
      `WITH base AS (
         SELECT id, email, name, surname, phone, country, discord_id,
                affiliate_code, referred_by, trader_agreement_ip_address,
                created_at, kyc_status
           FROM users
       ),
       phone_match AS (
         SELECT id, 'phone' AS reason FROM base
          WHERE REGEXP_REPLACE(COALESCE(phone,''), '\\D', '', 'g') = ANY($1::text[])
            AND COALESCE(phone,'') <> ''
       ),
       ip_match AS (
         SELECT id, 'register_ip' AS reason FROM base
          WHERE trader_agreement_ip_address = ANY($2::text[])
            AND trader_agreement_ip_address IS NOT NULL
       ),
       discord_match AS (
         SELECT id, 'discord_id' AS reason FROM base
          WHERE discord_id = ANY($3::text[]) AND discord_id IS NOT NULL
       ),
       aff_match AS (
         SELECT id, 'affiliate_code' AS reason FROM base
          WHERE UPPER(affiliate_code) = ANY(SELECT UPPER(x) FROM UNNEST($4::text[]) AS x)
            AND affiliate_code IS NOT NULL
       ),
       wise_match AS (
         SELECT pr.user_id AS id, 'wise_email' AS reason
           FROM payout_requests pr
          WHERE pr.payment_method = 'wise'
            AND LOWER(pr.payment_details->>'email') = ANY($5::text[])
       ),
       bank_match AS (
         SELECT pr2.user_id AS id, 'bank_routing' AS reason
           FROM payout_recipients pr2
          WHERE (pr2.payment_method || '|' || COALESCE(pr2.routing_number,'') || '|' || COALESCE(pr2.account_number_last4,'')) = ANY($6::text[])
       ),
       all_matches AS (
         SELECT * FROM phone_match
         UNION ALL SELECT * FROM ip_match
         UNION ALL SELECT * FROM discord_match
         UNION ALL SELECT * FROM aff_match
         UNION ALL SELECT * FROM wise_match
         UNION ALL SELECT * FROM bank_match
       )
       SELECT b.id, b.email, b.name, b.surname, b.phone, b.country, b.discord_id,
              b.affiliate_code, b.referred_by, b.trader_agreement_ip_address,
              b.created_at, b.kyc_status,
              ARRAY_AGG(DISTINCT m.reason) AS link_reasons
         FROM base b
         JOIN all_matches m ON m.id = b.id
        GROUP BY b.id, b.email, b.name, b.surname, b.phone, b.country, b.discord_id,
                 b.affiliate_code, b.referred_by, b.trader_agreement_ip_address,
                 b.created_at, b.kyc_status
        ORDER BY b.created_at DESC`,
      [
        Array.from(phoneKeys),
        Array.from(ipKeys),
        Array.from(discordIds),
        Array.from(affiliateCodes),
        Array.from(wiseEmails),
        Array.from(bankKeys),
      ],
    )

    type LinkedUser = UserRow & { link_reasons: string[] }
    const linkedUsers: LinkedUser[] = linkedUsersRes.rows.map((r: any) => ({
      ...(r as UserRow),
      link_reasons: r.link_reasons ?? [],
    }))

    const everyoneById = new Map<string, LinkedUser>()
    for (const u of seedUsers) {
      everyoneById.set(u.id, { ...u, link_reasons: ['seed'] })
    }
    for (const u of linkedUsers) {
      if (everyoneById.has(u.id)) {

        const existing = everyoneById.get(u.id)!
        const merged = Array.from(new Set([...(existing.link_reasons || []), ...(u.link_reasons || [])]))
        everyoneById.set(u.id, { ...existing, link_reasons: merged })
      } else {
        everyoneById.set(u.id, u)
      }
    }
    const everyone = Array.from(everyoneById.values())
    const everyoneIds = everyone.map(u => u.id)

    const [accountsRes, ordersRes, payoutsRes, recipientsRes] = await Promise.all([
      sql.query(
        `SELECT id, user_id, volumetrica_account_id, account_type, account_size,
                status, billing_style, account_style, split_basis_at, created_at,
                (powerups -> 'profit_bonus' ->> 'orderRef' = 'legacy-migration-bonus') AS legacy_migration_bonus
           FROM accounts
          WHERE user_id = ANY($1::text[])
          ORDER BY created_at DESC`,
        [everyoneIds],
      ),
      sql.query(
        `SELECT id, user_id, email, amount_usd, product_id, payment_method,
                authnet_trans_id, account_size, billing_style, status, created_at
           FROM instasettle_orders
          WHERE user_id = ANY($1::text[])
          ORDER BY created_at DESC
          LIMIT 500`,
        [everyoneIds],
      ),
      sql.query(
        `SELECT id, user_id, account_id, amount, status, payment_method,
                payment_details, ai_eval_decision, ai_eval_flags, ai_eval_reasoning,
                trading_days, winning_days, created_at
           FROM payout_requests
          WHERE user_id = ANY($1::text[])
          ORDER BY created_at DESC
          LIMIT 200`,
        [everyoneIds],
      ),
      sql.query(
        `SELECT user_id, payment_method, routing_number, account_number_last4,
                mercury_recipient_id, created_at
           FROM payout_recipients
          WHERE user_id = ANY($1::text[])
          ORDER BY created_at DESC`,
        [everyoneIds],
      ),
    ])

    const accounts = accountsRes.rows as AccountRow[]
    const orders   = ordersRes.rows   as OrderRow[]
    const payouts  = payoutsRes.rows  as PayoutRow[]
    const recipients = recipientsRes.rows as RecipientRow[]

    const wiseEmailClusters = new Map<string, string[]>()
    const bankClusters      = new Map<string, string[]>()
    const phoneClusters     = new Map<string, string[]>()
    const ipClusters        = new Map<string, string[]>()
    const discordClusters   = new Map<string, string[]>()

    for (const u of everyone) {
      const p = normalizePhone(u.phone); if (p) {
        const arr = phoneClusters.get(p) || []; arr.push(u.id); phoneClusters.set(p, arr)
      }
      if (u.trader_agreement_ip_address) {
        const arr = ipClusters.get(u.trader_agreement_ip_address) || []; arr.push(u.id)
        ipClusters.set(u.trader_agreement_ip_address, arr)
      }
      if (u.discord_id) {
        const arr = discordClusters.get(u.discord_id) || []; arr.push(u.id)
        discordClusters.set(u.discord_id, arr)
      }
    }
    for (const p of payouts) {
      const det = p.payment_details || {}
      const emailKey = typeof det.email === 'string' ? det.email.trim().toLowerCase() : null
      if (emailKey) {
        const arr = wiseEmailClusters.get(emailKey) || []
        if (!arr.includes(p.user_id)) arr.push(p.user_id)
        wiseEmailClusters.set(emailKey, arr)
      }
    }
    for (const r of recipients) {
      if (r.routing_number && r.account_number_last4) {
        const k = `${r.payment_method}|${r.routing_number}|${r.account_number_last4}`
        const arr = bankClusters.get(k) || []
        if (!arr.includes(r.user_id)) arr.push(r.user_id)
        bankClusters.set(k, arr)
      }
    }
    const clusterFilter = (m: Map<string, string[]>) =>
      Array.from(m.entries()).filter(([, ids]) => ids.length > 1)
        .map(([key, ids]) => ({ key, userIds: ids }))

    const gamblingFlags: Array<{
      userId: string
      payoutId: string
      severity: string
      type: string
      detail: string
      createdAt: string
    }> = []
    for (const p of payouts) {
      const flags = Array.isArray(p.ai_eval_flags) ? p.ai_eval_flags : []
      for (const f of flags) {
        if (f && typeof f === 'object') {
          gamblingFlags.push({
            userId: p.user_id,
            payoutId: p.id,
            severity: String(f.severity || 'unknown'),
            type: String(f.type || ''),
            detail: String(f.detail || ''),
            createdAt: p.created_at,
          })
        }
      }
    }

    const summary = {
      seedUserCount: seedUsers.length,
      linkedUserCount: everyone.length,
      accountCount: accounts.length,
      orderCount: orders.length,
      payoutCount: payouts.length,
      severeGamblingFlagCount: gamblingFlags.filter(f => f.severity === 'severe').length,
      moderateGamblingFlagCount: gamblingFlags.filter(f => f.severity === 'moderate').length,
      totalOrderValueUsd: orders.reduce((a, o) => a + (Number(o.amount_usd) || 0), 0),
      totalPayoutRequestedUsd: payouts.reduce((a, p) => a + (Number(p.amount) || 0), 0),
      totalPayoutPaidUsd: payouts.filter(p => p.status === 'paid').reduce((a, p) => a + (Number(p.amount) || 0), 0),
    }

    return NextResponse.json({
      query: q,
      asOf: new Date().toISOString(),
      summary,
      users: everyone,
      accounts,
      orders,
      payouts,
      recipients,
      clusters: {
        phone:      clusterFilter(phoneClusters),
        registerIp: clusterFilter(ipClusters),
        discordId:  clusterFilter(discordClusters),
        wiseEmail:  clusterFilter(wiseEmailClusters),
        bank:       clusterFilter(bankClusters),
      },
      gamblingFlags,
      capabilities: {
        loginIpTracking: false,
        deviceFingerprintTracking: false,

      },
    })
  } catch (error: any) {
    console.error('[admin/investigate] error:', error)
    return NextResponse.json({ error: error?.message || 'Investigation failed' }, { status: 500 })
  }
}
