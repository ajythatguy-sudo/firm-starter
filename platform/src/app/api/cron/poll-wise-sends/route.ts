import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { assertPayoutMoneyAuthoritySchemaReady, getAffiliateWisePayoutsToPoll } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await assertPayoutMoneyAuthoritySchemaReady()

  const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
  const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
  if (!botUrl || !botSecret) {
    return NextResponse.json({ ok: true, skipped: 'bot not configured' })
  }

  let traderChecked = 0
  let traderTerminal = 0
  let traderErrors = 0
  let traderErr: string | undefined
  try {
    const botResp = await fetch(`${botUrl}/poll-wise`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${botSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ limit: 25 }),
      signal: AbortSignal.timeout(45_000),
    })
    if (botResp.ok) {
      const data = (await botResp.json().catch(() => ({}))) as {
        checked?: number
        terminal?: number
        errors?: string[]
      }
      traderChecked = data.checked ?? 0
      traderTerminal = data.terminal ?? 0
      traderErrors = data.errors?.length ?? 0
    } else {
      const text = await botResp.text().catch(() => '')
      traderErr = `bot returned ${botResp.status}: ${text.slice(0, 200)}`
    }
  } catch (err: any) {
    console.error('[cron/poll-wise-sends] trader bot unreachable:', err?.message)
    traderErr = `bot unreachable: ${err?.message ?? 'unknown'}`
  }

  let affiliateChecked = 0
  let affiliateTerminal = 0
  let affiliateErrors = 0
  try {
    const affRows = await getAffiliateWisePayoutsToPoll(25)
    if (affRows.length > 0) {
      const items = affRows.map(r => ({
        affiliatePayoutId: r.affiliatePayoutId,
        wiseTransferId: r.wiseTransferId,
      }))
      const affResp = await fetch(`${botUrl}/poll-affiliate-wise`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${botSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal: AbortSignal.timeout(45_000),
      })
      if (affResp.ok) {
        const affData = (await affResp.json().catch(() => ({}))) as {
          checked?: number
          terminal?: number
          errors?: string[]
        }
        affiliateChecked = affData.checked ?? 0
        affiliateTerminal = affData.terminal ?? 0
        affiliateErrors = affData.errors?.length ?? 0
      } else {
        console.error('[cron/poll-wise-sends] affiliate poll bot returned', affResp.status)
        affiliateErrors = items.length
      }
    }
  } catch (err: any) {
    console.error('[cron/poll-wise-sends] affiliate poll section failed:', err?.message)
  }

  return NextResponse.json({
    ok: true,
    checked: traderChecked,
    terminal: traderTerminal,
    errors: traderErrors,
    ...(traderErr ? { error: traderErr } : {}),
    affiliateChecked,
    affiliateTerminal,
    affiliateErrors,
  })
}
