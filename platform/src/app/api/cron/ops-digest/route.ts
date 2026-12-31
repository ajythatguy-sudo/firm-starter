import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, getOpsDigestStats, getStalePayoutRequests } from '@/lib/db'
import { postToProposals } from '@/lib/discord-bot-client'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()
    const [stats, stale] = await Promise.all([
      getOpsDigestStats(),
      getStalePayoutRequests(24),
    ])

    const num = (n: number) => (n < 0 ? 'n/a' : n.toLocaleString())

    const stuckLines = stale.slice(0, 5).map(
      p => `• \`${p.id.slice(0, 8)}\` $${p.amount.toLocaleString()} — ${p.status}, ${Math.round(p.hoursOpen)}h open`,
    )
    const stuckValue = stale.length === 0
      ? '✅ none stuck > 24h'
      : `${stuckLines.join('\n')}${stale.length > 5 ? `\n…and ${stale.length - 5} more` : ''}`

    const embed = {
      title: '📊 Pilot ops digest',
      description: 'Last 24 hours across support, payouts, KYC and signups.',
      color: stale.length > 0 ? 0xf59e0b : 0x10b981,
      fields: [
        {
          name: '🎫 Support tickets',
          value: `${num(stats.tickets.last24h)} new · ${num(stats.tickets.escalated24h)} escalated`,
          inline: true,
        },
        {
          name: '💸 Payouts',
          value: `${num(stats.payouts.pending)} pending · ${num(stats.payouts.approved)} approved · ${num(stats.payouts.paid24h)} paid (24h)`,
          inline: true,
        },
        {
          name: '🪪 KYC',
          value: `${num(stats.kyc.pending)} pending`,
          inline: true,
        },
        {
          name: '🧑‍💻 New signups (24h)',
          value: num(stats.signups.last24h),
          inline: true,
        },
        {
          name: `⏳ Stuck payouts (> 24h) — ${stale.length}`,
          value: stuckValue.slice(0, 1024),
          inline: false,
        },
      ],
      footer: { text: 'Pilot ops · auto-posted daily' },
      timestamp: new Date().toISOString(),
    }

    const posted = await postToProposals({ embed })
    if (!posted.ok) {
      console.error('[ops-digest] post to #claude-proposals failed:', posted.error)
    }
    return NextResponse.json({ ok: true, posted: posted.ok, postError: posted.error ?? null, stuckCount: stale.length })
  } catch (err: any) {

    console.error('[ops-digest] failed:', err?.message)
    return NextResponse.json({ ok: false, error: err?.message ?? 'unknown' })
  }
}
