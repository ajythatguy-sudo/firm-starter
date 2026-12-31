import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { loadBotConfig } from '@/lib/claude-config'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendThreadReply } from '@/lib/gmail'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

let _ensured = false
async function ensureCanaryAlertColumn(): Promise<void> {
  if (_ensured) return
  await sql.query(`ALTER TABLE bot_canary ADD COLUMN IF NOT EXISTS last_alert_at TIMESTAMPTZ`)
  _ensured = true
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const cfg = loadBotConfig()
  const alertAfter = cfg.botPolicy.canary_alert_after_minutes

  await ensureCanaryAlertColumn()

  const { rows } = await sql.query(
    `SELECT last_ping_at, discord_ok, db_ok, consecutive_failures, last_alert_at
       FROM bot_canary WHERE id = 1`,
  )
  if (rows.length === 0) {
    return NextResponse.json({ ok: true, neverPinged: true })
  }
  const r = rows[0]
  const lastPing = new Date(r.last_ping_at)
  const ageMinutes = (Date.now() - lastPing.getTime()) / 60_000

  if (ageMinutes < alertAfter && r.discord_ok && r.db_ok) {

    if (r.last_alert_at) {
      await sql.query(`UPDATE bot_canary SET last_alert_at = NULL WHERE id = 1`)
    }
    return NextResponse.json({ ok: true, healthy: true, ageMinutes: Math.round(ageMinutes) })
  }

  const alertedRecently = r.last_alert_at && (Date.now() - new Date(r.last_alert_at).getTime()) < alertAfter * 60_000
  if (alertedRecently) {
    return NextResponse.json({ ok: true, alreadyAlerted: true, ageMinutes: Math.round(ageMinutes) })
  }

  let emailSent = false
  try {
    const supportAddress = process.env.GMAIL_SUPPORT_ADDRESS
    if (supportAddress) {
      const subject = `🚨 Discord bot looks dead — last canary ${Math.round(ageMinutes)} min ago`
      const body = [
        `The Discord bot has not pinged the main app in ${Math.round(ageMinutes)} minutes.`,
        '',
        `  • Last ping: ${lastPing.toISOString()}`,
        `  • Discord client: ${r.discord_ok ? 'OK' : 'FAILED'}`,
        `  • DB connection: ${r.db_ok ? 'OK' : 'FAILED'}`,
        `  • Consecutive failures: ${r.consecutive_failures}`,
        '',
        'Check Fly.io: `flyctl status -a pilot-bot`',
        'Check logs: `flyctl logs -a pilot-bot`',
        '',
        'Approve/Reject buttons in #claude-proposals are NOT functional while the bot is down.',
        'Auto-fix admin DMs are also not flowing — the AI Center can be used to manually trigger fixes.',
      ].join('\n')
      const result = await sendThreadReply({
        threadId: '',
        to: supportAddress,
        subject,
        body,
        inReplyTo: null,
        references: null,
      }).catch(() => null)
      emailSent = !!result
    }
  } catch (err: any) {
    console.error("[bot-liveness-check] email send failed [bot-liveness-check/route.ts:82]")
  }

  await sql.query(
    `UPDATE bot_canary SET last_alert_at = NOW() WHERE id = 1`,
  )

  await logClaudeEvent({
    type: 'bot_canary',
    data: {
      stage: 'alert_fired',
      ageMinutes: Math.round(ageMinutes),
      discordOk: r.discord_ok,
      dbOk: r.db_ok,
      emailSent,
    },
  })

  return NextResponse.json({
    ok: true,
    alerted: true,
    ageMinutes: Math.round(ageMinutes),
    emailSent,
  })
}
