import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { resetTradingAccount } from '@/lib/volumetrica'
import { setPayoutVolResetFired, beginPayoutVolResetAttempt, commitPayoutVolResetFired, getPayoutVolResetState, quarantineApplied, claimPayoutForVolReset, setAccountCycleStartedAt } from '@/lib/db'
import { RESET_QUARANTINE_VERSION } from '@/lib/reset-cutover'
import { loadBotConfig } from '@/lib/claude-config'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const RETRY_WINDOW_DAYS = 30

const ALERT_AFTER_HOURS = 6

const DISCORD_BOT_INTERNAL_URL = process.env.DISCORD_BOT_INTERNAL_URL || ''
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let autoResetAllowed = false
  let gateReason = ''
  try {
    autoResetAllowed = (loadBotConfig().botPolicy as any).auto_vol_reset_enabled === true
    if (!autoResetAllowed) gateReason = 'auto_vol_reset_enabled is false (cutover release 1)'
  } catch {
    gateReason = 'bot policy unreadable — failing closed'
  }
  if (autoResetAllowed) {
    const applied = await quarantineApplied(RESET_QUARANTINE_VERSION)
    if (applied !== true) {
      autoResetAllowed = false
      gateReason = applied === null
        ? 'cannot verify the legacy quarantine ran — failing closed'
        : `legacy quarantine ${RESET_QUARANTINE_VERSION} has NOT run`
    }
  }
  if (!autoResetAllowed) {
    console.warn(`[Retry-Reset] automatic Reset is GATED OFF: ${gateReason}`)
  }

  try {

    const { rows: candidates } = await sql.query(
      `SELECT
        pr.id          AS payout_id,
        pr.account_id  AS account_id,
        pr.status      AS status,
        pr.created_at  AS created_at,
        pr.amount      AS amount,
        EXTRACT(EPOCH FROM (NOW() - pr.created_at)) / 3600 AS hours_open,
        pr.user_id     AS user_id,
        pr.vol_reset_attempt_at  AS vol_reset_attempt_at,
        pr.vol_reset_state       AS vol_reset_state,
        a.volumetrica_account_id AS volumetrica_account_id
      FROM payout_requests pr
      JOIN accounts a ON a.id = pr.account_id
      WHERE pr.vol_reset_fired IS DISTINCT FROM true

        AND pr.vol_reset_at IS NULL
        AND (pr.vol_reset_state IS NULL OR pr.vol_reset_state <> 'verified')
        AND (pr.vol_reset_locked_at IS NULL OR pr.vol_reset_locked_at < NOW() - INTERVAL '10 minutes')
        AND pr.created_at > NOW() - ($1 || ' days')::interval
        AND a.volumetrica_account_id IS NOT NULL
        AND a.volumetrica_account_id <> 'pending'

        AND LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'
        AND a.external_account_id IS NULL
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'
      ORDER BY pr.created_at ASC
      LIMIT 100`,
      [String(RETRY_WINDOW_DAYS)],
    )

    if (candidates.length === 0) {
      return NextResponse.json({ ok: true, retried: 0, succeeded: 0, failed: 0, skipped_locked: 0, alerted: 0 })
    }

    const aged = candidates.filter(r => Number(r.hours_open) >= ALERT_AFTER_HOURS)

    let succeeded = 0
    let failed = 0
    let skippedLocked = 0
    const results: Array<{ payoutId: string; volAccountId: string; ok: boolean; message?: string }> = []

    const confirmedThisTick = new Set<string>()

    const manualOnly = (r: any): string | null => {
      if (r.vol_reset_state === 'legacy_attempt_unknown') return 'pre-cutover row: Reset status UNKNOWN'
      if (r.vol_reset_attempt_at != null) return 'a Reset was ATTEMPTED and never confirmed'
      return null
    }
    const manualRows: Array<{ payoutId: string; volAccountId: string; reason: string }> = []

    for (const row of candidates) {
      const manualReason = autoResetAllowed
        ? manualOnly(row)
        : (gateReason || 'automatic Reset is gated off')
      if (manualReason) {
        manualRows.push({
          payoutId: row.payout_id, volAccountId: row.volumetrica_account_id, reason: manualReason,
        })
        results.push({
          payoutId: row.payout_id, volAccountId: row.volumetrica_account_id,
          ok: false, message: `MANUAL RECONCILIATION — DO NOT RESET: ${manualReason}`,
        })
        console.error(`[Retry-Reset] ⚠️ payout=${row.payout_id} MANUAL ONLY — ${manualReason}`)
        continue
      }
      const payoutId: string = row.payout_id
      const accountId: string = row.account_id
      const volAccountId: string = row.volumetrica_account_id

      const requestCreatedAt: string | undefined = row.created_at instanceof Date
        ? row.created_at.toISOString()
        : (typeof row.created_at === 'string' ? row.created_at : undefined)

      const claimed = await claimPayoutForVolReset(payoutId)
      if (!claimed) {
        skippedLocked++
        console.log(`[Retry-Reset] · payout=${payoutId} already claimed or confirmed — skipping`)
        continue
      }

      try {

        const priorReset = await getPayoutVolResetState(payoutId)
        if (priorReset === null) {
          failed++
          results.push({ payoutId, volAccountId, ok: false, message: 'reset state unreadable — refusing to act' })
          console.error(`[Retry-Reset] ✗ payout=${payoutId} durable reset state unreadable — refusing`)
          continue
        }
        if (priorReset.confirmed) {
          succeeded++
          confirmedThisTick.add(payoutId)
          results.push({ payoutId, volAccountId, ok: true, message: `already reset (${priorReset.state ?? 'evidence present'})` })
          continue
        }
        if (priorReset.attempted) {
          failed++
          results.push({ payoutId, volAccountId, ok: false,
            message: 'Reset previously ATTEMPTED without confirmation — DO NOT RESET, reconcile first' })
          console.error(`[Retry-Reset] ⚠️ payout=${payoutId} prior attempt unconfirmed — refusing`)
          continue
        }

        const claim = await beginPayoutVolResetAttempt(payoutId)
        if (claim !== 'claimed') {
          failed++
          results.push({ payoutId, volAccountId, ok: false, message: `reset attempt not claimed (${claim})` })
          console.error(`[Retry-Reset] ✗ payout=${payoutId} could not claim the attempt (${claim}) — refusing`)
          continue
        }
        const result = await resetTradingAccount(volAccountId)
        if (result.success) {

          const committed = await commitPayoutVolResetFired(payoutId, { status: 'verified' })
          if (!committed) {
            failed++
            results.push({ payoutId, volAccountId, ok: false,
              message: 'RESET APPLIED but the durable write FAILED — manual reconciliation required' })
            console.error(`[Retry-Reset] ⚠️ payout=${payoutId} RESET APPLIED but durable write FAILED`)
            continue
          }

          await setAccountCycleStartedAt(accountId, requestCreatedAt).catch(err => {
            console.error(`[Retry-Reset] failed to set cycle anchor for account ${accountId}:`, err?.message)
          })
          succeeded++
          confirmedThisTick.add(payoutId)
          results.push({ payoutId, volAccountId, ok: true })
          console.log(`[Retry-Reset] ✓ payout=${payoutId} acc=${volAccountId} reset confirmed`)
        } else {

          failed++
          results.push({ payoutId, volAccountId, ok: false, message: result.message })
          console.log(`[Retry-Reset] ✗ payout=${payoutId} acc=${volAccountId} non-success: ${result.message}`)
        }
      } catch (err: any) {
        failed++
        results.push({ payoutId, volAccountId, ok: false, message: err?.message || 'exception' })
        console.error(`[Retry-Reset] ✗ payout=${payoutId} acc=${volAccountId} threw:`, err?.message)
      }
    }

    const stillUnconfirmed = aged.filter(r => !confirmedThisTick.has(r.payout_id))
    let alerted = 0
    if (stillUnconfirmed.length > 0) {
      if (DISCORD_BOT_INTERNAL_URL && DISCORD_BOT_INTERNAL_SECRET) {
        const summary = stillUnconfirmed.slice(0, 10).map(r =>
          `• payout ${r.payout_id} (user ${r.user_id}) — vol_acct ${r.volumetrica_account_id}, $${r.amount}, ${Math.round(Number(r.hours_open) * 10) / 10}h unconfirmed`,
        ).join('\n')
        const body = {
          title: `Vol reset unconfirmed > ${ALERT_AFTER_HOURS}h (${stillUnconfirmed.length})`,
          message:
            `The following payout-triggered Volumetrica resets have NOT confirmed (vol_reset_fired still false). ` +
            `The dashboard already shows the cycle reset, so each funded trader may still be holding their full ` +
            `pre-payout balance with no buffer.\n\n` +
            `⚠️ DO NOT RESET — reconcile vendor evidence first. A Reset returns the account ` +
            `to its starting balance, so if the original Reset actually landed and merely ` +
            `failed to record, a second one destroys everything the trader has earned since. ` +
            `Check the account's balance and Volumetrica history BEFORE acting.\n\n${summary}` +
            (stillUnconfirmed.length > 10 ? `\n…and ${stillUnconfirmed.length - 10} more.` : ''),
          severity: 'critical',
        }
        try {

          const resp = await fetch(`${DISCORD_BOT_INTERNAL_URL.replace(/\/$/, '')}/escalation-alert`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
            },
            body: JSON.stringify({
              category: 'ops_alert',
              surface: 'cron/retry-vol-resets',
              summary: `${body.title}\n\n${body.message}`.slice(0, 1000),
            }),
          })
          if (!resp.ok) {
            console.error(`[Retry-Reset] alert dispatch rejected: HTTP ${resp.status}`)
          } else {
            alerted = stillUnconfirmed.length
          }
        } catch (err: any) {
          console.error('[Retry-Reset] alert dispatch failed:', err?.message)
        }
      } else {
        console.warn(`[Retry-Reset] ${stillUnconfirmed.length} resets unconfirmed > ${ALERT_AFTER_HOURS}h but no DISCORD_BOT_INTERNAL_URL — logging only`)
        for (const r of stillUnconfirmed) {
          console.warn(`  • payout=${r.payout_id} user=${r.user_id} vol=${r.volumetrica_account_id} $${r.amount} ${Number(r.hours_open).toFixed(1)}h`)
        }
      }
    }

    return NextResponse.json({
      ok: true,
      retried: candidates.length,
      succeeded,
      failed,
      skipped_locked: skippedLocked,
      alerted,
      results,
    })
  } catch (error: any) {

    console.error('[Retry-Reset] sweep error:', error?.message)
    return NextResponse.json({ ok: false, error: error?.message || 'sweep failed' })
  }
}
