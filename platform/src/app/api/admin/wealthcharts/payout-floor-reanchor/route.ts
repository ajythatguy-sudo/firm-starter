import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, logWebhook } from '@/lib/db'
import {
  modifyWcAccount,
  getWcAccount,
  wcAccountUsesEodDrawdown,
} from '@/lib/wealthcharts'
import { wcPaidRiskResetChanges } from '@/lib/wealthcharts-payout-risk-reset'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const STAMP = 'payout floor re-anchor 2026-08-07 (floor write never applied at vendor)'

type Entry = Record<string, unknown>

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyAccount = request.nextUrl.searchParams.get('account')

  await ensureSchema()

  const { rows } = await sql.query<{
    account_id: string
    external_account_id: string
    account_size: string
    account_style: string | null
    billing_style: string | null
    created_at: string
    email: string
    balance: string | null
    threshold: string | null
    threshold_at: string | null
    last_reset_at: string | null
    max_balance_since_reset: string | null
  }>(
    `SELECT a.id                AS account_id,
            a.external_account_id,
            a.account_size,
            a.account_style,
            a.billing_style,
            a.created_at,
            u.email,
            bal.balance,
            th.threshold,
            th.observed_at      AS threshold_at,
            rst.last_reset_at,
            post.max_balance_since_reset
       FROM accounts a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN LATERAL (
            SELECT s.balance
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.balance IS NOT NULL
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) bal ON TRUE
       LEFT JOIN LATERAL (
            SELECT (s.raw_payload->'prop'->>'daily_calculated_threshold')::numeric AS threshold,
                   s.observed_at
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.raw_payload->'prop'->>'daily_calculated_threshold' IS NOT NULL
               AND (s.raw_payload->'prop'->>'daily_calculated_threshold') ~ '^-?[0-9]+([.][0-9]+)?$'
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) th ON TRUE
       LEFT JOIN LATERAL (
            SELECT MAX(pr.wc_equity_reset_at) AS last_reset_at
              FROM payout_requests pr
             WHERE pr.account_id = a.id
               AND pr.wc_equity_reset_status = 'submitted'
               AND COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
       ) rst ON TRUE
       LEFT JOIN LATERAL (
            SELECT MAX(s.balance) AS max_balance_since_reset
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.balance IS NOT NULL
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
               AND rst.last_reset_at IS NOT NULL
               AND s.observed_at >= rst.last_reset_at
       ) post ON TRUE
      WHERE LOWER(COALESCE(a.provider,'')) = 'wealthcharts'
        AND a.account_type = 'funded'
        AND a.status = 'active'
        AND a.external_account_id IS NOT NULL
        AND ($1::text IS NULL OR a.id = $1)
        AND EXISTS (
              SELECT 1 FROM payout_requests pr
               WHERE pr.account_id = a.id
                 AND pr.wc_equity_reset_status = 'submitted'
                 AND COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
            )
        AND NOT EXISTS (
              SELECT 1 FROM payout_requests v2
               WHERE v2.account_id = a.id
                 AND v2.wc_risk_reset_contract_version = 2
            )
      ORDER BY u.email`,
    [onlyAccount],
  )

  const repaired: Entry[] = []
  const skipped: Entry[] = []
  const failed: Entry[] = []

  for (const r of rows) {
    const size = Number(r.account_size)
    const balance = r.balance != null ? Number(r.balance) : null
    const vendorFloor = r.threshold != null ? Number(r.threshold) : null
    const base: Entry = {
      accountId: r.account_id,
      email: r.email,
      externalAccountId: r.external_account_id,
      accountSize: size,
      balance,
      vendorFloor,
      vendorFloorAt: r.threshold_at,
    }

    if (balance == null || vendorFloor == null) {
      skipped.push({ ...base, reason: 'no balance and/or no vendor threshold on file' })
      continue
    }

    if (!Number.isFinite(size) || !Number.isFinite(balance) || !Number.isFinite(vendorFloor)) {
      skipped.push({ ...base, reason: 'non-finite size/balance/threshold — refusing to judge', needsHumanReview: true })
      continue
    }

    if (vendorFloor < balance) {
      skipped.push({ ...base, reason: 'healthy: floor below balance', buffer: +(balance - vendorFloor).toFixed(2) })
      continue
    }

    if (Math.abs(balance - size) > 0.005) {
      skipped.push({
        ...base,
        reason: 'balance is not at account size — trader has traded since the reset, floor may be legitimately theirs. REVIEW BY HAND, not auto-repaired.',
        needsHumanReview: true,
        shortfall: +(size - balance).toFixed(2),
      })
      continue
    }

    const lastResetAt = r.last_reset_at ? Date.parse(r.last_reset_at) : NaN
    if (!Number.isFinite(lastResetAt)) {
      skipped.push({ ...base, reason: 'no usable wc_equity_reset_at on any submitted reset — cannot bound "since the reset". REVIEW BY HAND.', needsHumanReview: true })
      continue
    }
    const maxSinceReset = r.max_balance_since_reset != null ? Number(r.max_balance_since_reset) : null
    if (maxSinceReset == null) {

      skipped.push({ ...base, reason: 'no real vendor frame since the last reset — cannot corroborate the at-size balance. REVIEW BY HAND.', needsHumanReview: true, lastResetAt: r.last_reset_at })
      continue
    }
    if (maxSinceReset > size + 0.01) {
      skipped.push({
        ...base,
        reason: 'a vendor frame since the last reset shows balance above account size — the floor may be a legitimate post-reset re-ratchet. REVIEW BY HAND, not auto-repaired.',
        needsHumanReview: true,
        maxBalanceSinceReset: maxSinceReset,
        lastResetAt: r.last_reset_at,
      })
      continue
    }

    const style = r.account_style === 'street' ? 'street' : 'track'
    const useEod = wcAccountUsesEodDrawdown(style, {
      billingStyle: r.billing_style,
      createdAt: r.created_at,
    })
    if (!useEod) {

      skipped.push({ ...base, reason: 'trailing drawdown: needs a manual peak reset at the vendor, not a config push' })
      continue
    }

    let changes: ReturnType<typeof wcPaidRiskResetChanges>
    let intendedFloor: number | null = null
    try {
      changes = wcPaidRiskResetChanges(
        {
          accountSize: size,
          accountStyle: r.account_style,
          billingStyle: r.billing_style,
          createdAt: r.created_at,
        },
        balance,
      )
      intendedFloor = typeof changes.endOfDayTrailingValue === 'number'
        ? changes.endOfDayTrailingValue
        : null
    } catch (e: any) {
      failed.push({ ...base, reason: `risk-set computation failed: ${e?.message ?? 'unknown'}` })
      continue
    }

    if (intendedFloor == null) {
      skipped.push({ ...base, reason: 'canonical risk set carries no endOfDayTrailingValue' })
      continue
    }

    if (intendedFloor >= vendorFloor) {
      skipped.push({ ...base, intendedFloor, reason: 'computed floor is not below the vendor floor — refusing to raise it' })
      continue
    }
    if (intendedFloor >= balance) {
      skipped.push({ ...base, intendedFloor, reason: 'computed floor is still at/above balance — would not clear the breach' })
      continue
    }

    const entry: Entry = { ...base, intendedFloor, wouldLowerFloorBy: +(vendorFloor - intendedFloor).toFixed(2) }

    if (!commit) {
      entry.action = 'dry'
      repaired.push(entry)
      continue
    }

    try {

      const live = await getWcAccount(r.external_account_id)
      if (!live.success) {
        failed.push({ ...entry, action: 'pre-push-read-failed', status: live.status })
        continue
      }
      const liveRaw = live.data?.current_balance
      const liveBalance = liveRaw == null ? NaN : Number(liveRaw)
      if (!Number.isFinite(liveBalance) || Math.abs(liveBalance - size) > 0.005) {
        skipped.push({
          ...entry,
          reason: 'vendor live balance is not at account size — stored frames are stale. REVIEW BY HAND, not auto-repaired.',
          needsHumanReview: true,
          vendorLiveBalance: Number.isFinite(liveBalance) ? liveBalance : null,
          vendorLiveStatus: live.data?.status ?? null,
        })
        continue
      }

      const mod = await modifyWcAccount(r.external_account_id, changes)
      if (!mod.success) {
        failed.push({ ...entry, action: 'vendor-write-failed', status: mod.status, message: mod.message ?? null })
        continue
      }
      entry.action = 'pushed'

      const after = await getWcAccount(r.external_account_id)
      entry.vendorReadBack = after.success
        ? { status: after.data?.status ?? null, currentBalance: after.data?.current_balance ?? null }
        : `read-back failed ${after.status}`
      repaired.push(entry)
    } catch (e: any) {
      failed.push({ ...entry, action: 'threw', reason: e?.message ?? 'unknown' })
    }
  }

  const summary = {
    ok: true,
    mode: commit ? 'commit' : 'dry_run',
    stamp: STAMP,
    scanned: rows.length,
    repairedCount: repaired.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    repaired,
    skipped,
    failed,
    note: 'Moves no money. Risk configuration only. The vendor threshold refreshes on WC\'s next threshold-bearing frame — re-run in dry mode to confirm the floor actually moved.',
  }

  await logWebhook({
    source: 'wc-payout-floor-reanchor',
    entityType: 'account',
    payload: summary,
    processed: failed.length === 0,
    errorMessage: failed.length ? `${failed.length} account(s) failed` : undefined,
  }).catch(() => {})
  return NextResponse.json(summary)
}
