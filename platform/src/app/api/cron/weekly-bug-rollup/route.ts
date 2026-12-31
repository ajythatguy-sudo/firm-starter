import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, getWeeklyBugRollup } from '@/lib/db'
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
    const r = await getWeeklyBugRollup()
    const num = (n: number) => (n < 0 ? 'n/a' : n.toLocaleString())

    const net = (r.closedLast7d >= 0 && r.newLast7d >= 0) ? r.closedLast7d - r.newLast7d : 0
    const keepingUp = net >= 0 && (r.oldestOpenDays === null || r.oldestOpenDays < 14)

    const embed = {
      title: '🐛 Weekly bug throughput',
      description: 'Bug reports over the last 7 days — is the fix-agent keeping up?',
      color: keepingUp ? 0x10b981 : 0xf59e0b,
      fields: [
        { name: '🆕 New (7d)', value: num(r.newLast7d), inline: true },
        { name: '✅ Closed (7d)', value: num(r.closedLast7d), inline: true },
        { name: '📂 Open now', value: num(r.openNow), inline: true },
        { name: '🔁 Avg iterations to close', value: r.avgIterationsClosed < 0 ? 'n/a' : String(r.avgIterationsClosed), inline: true },
        { name: '⏳ Oldest open', value: r.oldestOpenDays === null ? 'none open' : `${r.oldestOpenDays}d`, inline: true },
        { name: '📈 Net (closed − new)', value: `${net >= 0 ? '+' : ''}${net}`, inline: true },
      ],
      footer: { text: 'Pilot ops · auto-posted weekly' },
      timestamp: new Date().toISOString(),
    }

    const posted = await postToProposals({ embed })
    if (!posted.ok) console.error('[weekly-bug-rollup] post failed:', posted.error)
    return NextResponse.json({ ok: true, posted: posted.ok, postError: posted.error ?? null })
  } catch (err: any) {
    console.error('[weekly-bug-rollup] failed:', err?.message)
    return NextResponse.json({ ok: false, error: err?.message ?? 'unknown' })
  }
}
