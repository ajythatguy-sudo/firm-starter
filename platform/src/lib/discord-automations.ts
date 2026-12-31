import { sql } from '@vercel/postgres'
import { PRODUCTS } from './stripe'
import { ACTIVE_PROMO, activePromoAppliesTo } from './promo'
import { logClaudeEvent } from './claude-events'

export interface AutomationRowForDispatch {
  id: number | string
  name: string
  message_type: string
  channel_id: string | number
  body: string | null
  params: unknown
  interval_minutes: number
}

export interface DispatchResult {
  ok: boolean

  status?: number

  error?: string
}

export async function dispatchAutomation(
  row: AutomationRowForDispatch,
): Promise<DispatchResult> {
  const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
  const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
  if (!botUrl || !botSecret) {
    const error = 'DISCORD_BOT_INTERNAL_URL/SECRET not configured on Vercel'
    await persistError(row.id, error)
    return { ok: false, error }
  }

  let payload: { content?: string; embed?: any; allowedMentions?: any }
  try {
    payload = await buildAutomationPayload(row)
  } catch (err: any) {
    const error = `payload build failed: ${err?.message ?? 'unknown'}`
    await persistError(row.id, error)
    return { ok: false, error }
  }

  let resp: Response
  try {
    resp = await fetch(`${botUrl}/post-message`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${botSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channelId: String(row.channel_id), ...payload }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (err: any) {
    const error = `bot unreachable: ${err?.message ?? 'unknown'}`
    await persistError(row.id, error)
    return { ok: false, error }
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    const error = `bot returned ${resp.status}: ${text.slice(0, 200) || '(no body)'}`
    await persistError(row.id, error)
    return { ok: false, status: resp.status, error }
  }

  await sql.query(
    `UPDATE discord_automations
        SET last_posted_at = NOW(),
            last_error     = NULL
      WHERE id = $1`,
    [row.id],
  )
  await logClaudeEvent({
    type: 'admin_dm_posted',
    surface: 'discord_automation',
    data: {
      automationId: row.id,
      name: row.name,
      messageType: row.message_type,
      channelId: row.channel_id,
    },
  }).catch(() => {})

  return { ok: true, status: resp.status }
}

async function persistError(id: number | string, error: string): Promise<void> {
  await sql.query(
    `UPDATE discord_automations SET last_error = $2 WHERE id = $1`,
    [id, error.slice(0, 500)],
  ).catch(() => {})
}

export async function repinDailyNextDueAt(id: number | string): Promise<void> {
  await sql.query(
    `UPDATE discord_automations
        SET next_due_at = CASE
              WHEN (((NOW() AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles'))::date + daily_local_time)
                    AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles')) > NOW()
              THEN ((NOW() AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles'))::date + daily_local_time)
                    AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles')
              ELSE (((NOW() AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles'))::date + 1) + daily_local_time)
                    AT TIME ZONE COALESCE(daily_local_tz,'America/Los_Angeles')
            END,
            updated_at = NOW()
      WHERE id = $1 AND daily_local_time IS NOT NULL`,
    [id],
  ).catch((err: any) => console.error('[discord-automations] daily re-pin failed for', id, err?.message))
}

export async function repinWeeklyNextDueAt(id: number | string): Promise<void> {
  try {
    const { rows } = await sql.query(
      `SELECT weekly_dow, daily_local_time, daily_local_tz FROM discord_automations WHERE id = $1`,
      [id],
    )
    if (!rows.length) return
    const r = rows[0]
    if (r.weekly_dow === null || r.weekly_dow === undefined || !r.daily_local_time) return
    const tz = r.daily_local_tz || 'America/Los_Angeles'
    const [h, m] = String(r.daily_local_time).split(':').map(Number)
    const next = nextWeeklyLocalInstant(Number(r.weekly_dow), h, m, tz)
    await sql.query(
      `UPDATE discord_automations SET next_due_at = $2, updated_at = NOW() WHERE id = $1`,
      [id, next.toISOString()],
    )
  } catch (err: any) {
    console.error('[discord-automations] weekly re-pin failed for', id, err?.message)
  }
}

export async function repinSchedule(id: number | string): Promise<void> {
  const { rows } = await sql.query(
    `SELECT weekly_dow, daily_local_time FROM discord_automations WHERE id = $1`, [id],
  ).catch(() => ({ rows: [] as any[] }))
  if (!rows.length) return
  if (rows[0].weekly_dow !== null && rows[0].weekly_dow !== undefined) await repinWeeklyNextDueAt(id)
  else if (rows[0].daily_local_time) await repinDailyNextDueAt(id)
}

export const DEFAULT_PROMO_INTRO =
  "🔥 **Pilot Firm — today's pricing & deals are live**\n" +
  'Get funded your way — **Standard** (pass the eval, then auto-funded), ' +
  '**Activation** (pay the activation fee ONLY after you pass), or ' +
  '**Instant Funded** (skip the eval, funded today). Live pricing + current ' +
  'promo below.\n\n' +
  '👉 https://www.example.com/#pricing'

const SCHEDULE_TZS: Array<{ label: string; tz: string }> = [
  { label: 'PT', tz: 'America/Los_Angeles' },
  { label: 'ET', tz: 'America/New_York' },
  { label: 'London', tz: 'Europe/London' },
  { label: 'Tokyo', tz: 'Asia/Tokyo' },
]
const TRADING_SESSIONS: Array<{ emoji: string; label: string; pt: string }> = [
  { emoji: '🔔', label: 'Sunday Futures Open', pt: '14:50' },
  { emoji: '🌏', label: 'Asia Session', pt: '16:50' },
  { emoji: '🇬🇧', label: 'London Session', pt: '23:50' },
]

function tzOffsetMin(d: Date, tz: string): number {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' })
    .formatToParts(d).find(p => p.type === 'timeZoneName')
  const m = part && /GMT([+-]?\d+)(?::(\d+))?/.exec(part.value)
  if (!m) return 0
  const h = Number(m[1]); const mm = Number(m[2] || 0)
  return h * 60 + (h < 0 ? -mm : mm)
}

function zonedInstant(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const base = Date.UTC(y, mo - 1, d, h, mi)
  let ts = base - tzOffsetMin(new Date(base), tz) * 60000
  ts = base - tzOffsetMin(new Date(ts), tz) * 60000
  return new Date(ts)
}
function localYmd(now: Date, tz: string): { y: number; mo: number; d: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const g = (t: string) => Number(p.find(x => x.type === t)!.value)
  return { y: g('year'), mo: g('month'), d: g('day') }
}

export function nextWeeklyLocalInstant(dow: number, h: number, m: number, tz: string, now = new Date()): Date {
  const { y, mo, d } = localYmd(now, tz)
  const todayDow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay()
  const add = (dow - todayDow + 7) % 7
  let cand = zonedInstant(y, mo, d + add, h, m, tz)
  if (cand <= now) cand = zonedInstant(y, mo, d + add + 7, h, m, tz)
  return cand
}

function zoneLine(ptStr: string): string {
  const [h, m] = ptStr.split(':').map(Number)
  const { y, mo, d } = localYmd(new Date(), 'America/Los_Angeles')
  const inst = zonedInstant(y, mo, d, h, m, 'America/Los_Angeles')
  const ymd = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(inst)
  const hm = (tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(inst)
  const ptDate = ymd('America/Los_Angeles')
  return SCHEDULE_TZS.map(z => {
    const mark = ymd(z.tz) > ptDate ? ' *(+1d)*' : (ymd(z.tz) < ptDate ? ' *(-1d)*' : '')
    return `**${z.label}** ${hm(z.tz)}${mark}`
  }).join('  •  ')
}

export const DEFAULT_SCHEDULE_INTRO =
  "🗓️ **This Week's Live Trading Schedule**\n" +
  'Key session times below across four time zones — they auto-adjust for daylight saving, so they stay accurate year-round.'

function buildTradingScheduleEmbed(): any {
  return {
    title: '🗓️ Weekly Trading Schedule',
    description: 'Session times across **PT · ET · London · Tokyo**.',
    color: 0x2563eb,
    fields: TRADING_SESSIONS.map(s => ({ name: `${s.emoji} ${s.label}`, value: zoneLine(s.pt), inline: false })),
    footer: { text: 'Times auto-adjust for daylight saving • (+1d) = next calendar day' },
    timestamp: new Date().toISOString(),
  }
}

export async function buildAutomationPayload(
  a: AutomationRowForDispatch,
): Promise<{ content?: string; embed?: any; allowedMentions?: any }> {
  if (a.message_type === 'static_text') {
    return { content: String(a.body || '') }
  }
  if (a.message_type === 'deal_card') {
    return { embed: await buildDealEmbed() }
  }
  if (a.message_type === 'promo_announcement') {

    const intro = (a.body && String(a.body).trim()) ? String(a.body).trim() : DEFAULT_PROMO_INTRO
    return {
      content: `@everyone\n\n${intro}`,
      embed: await buildDealEmbed(),
      allowedMentions: { parse: ['everyone'] },
    }
  }
  if (a.message_type === 'trading_schedule') {
    const intro = (a.body && String(a.body).trim()) ? String(a.body).trim() : DEFAULT_SCHEDULE_INTRO
    return {
      content: `@everyone\n\n${intro}`,
      embed: buildTradingScheduleEmbed(),
      allowedMentions: { parse: ['everyone'] },
    }
  }
  throw new Error(`Unknown message_type: ${a.message_type}`)
}

async function buildDealEmbed(): Promise<any> {

  const bannerPromo = {
    live: ACTIVE_PROMO.live,
    code: ACTIVE_PROMO.code,
    rate: ACTIVE_PROMO.rate,
    label: ACTIVE_PROMO.label,
    endsAt: ACTIVE_PROMO.endsAt,
  }
  const endsAtMs = Date.parse(bannerPromo.endsAt)
  const promoLive = bannerPromo.live && (
    !bannerPromo.endsAt || (Number.isFinite(endsAtMs) && Date.now() < endsAtMs)
  )
  const discountRate = promoLive ? bannerPromo.rate : 0

  const fmtUsd = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, '')}`
  const apply = (cents: number) => Math.round(cents * (1 - discountRate))

  const tiers = [
    { label: '$50K', s: PRODUCTS.STANDARD_50K, a: PRODUCTS.ACTIVATION_50K, i: PRODUCTS.INSTANT_FUNDED_50K },
    { label: '$100K', s: PRODUCTS.STANDARD_100K, a: PRODUCTS.ACTIVATION_100K, i: PRODUCTS.INSTANT_FUNDED_100K },
    { label: '$150K', s: PRODUCTS.STANDARD_150K, a: PRODUCTS.ACTIVATION_150K, i: PRODUCTS.INSTANT_FUNDED_150K },
  ]

  const headline = promoLive
    ? `🔥 ${Math.round(discountRate * 100)}% OFF with code \`${bannerPromo.code}\``
    : `📊 Today's pricing`

  const fields = tiers.map(t => {
    const standardPromo = promoLive && activePromoAppliesTo({
      accountStyle: t.s.style,
      billingStyle: t.s.billingStyle,
    })
    const activationPromo = promoLive && activePromoAppliesTo({
      accountStyle: t.a.style,
      billingStyle: t.a.billingStyle,
    })
    const instantPromo = promoLive && activePromoAppliesTo({
      accountStyle: t.i.style,
      billingStyle: t.i.billingStyle,
    })
    const standardLine = standardPromo
      ? `**Standard:** ~~${fmtUsd(t.s.priceMonthly)}~~ → **${fmtUsd(apply(t.s.priceMonthly))}** one-time — auto-funded after passing`
      : `**Standard:** ${fmtUsd(t.s.priceMonthly)} one-time — auto-funded after passing`
    const activationLine = activationPromo
      ? `**Activation:** ~~${fmtUsd(t.a.priceMonthly)}~~ → **${fmtUsd(apply(t.a.priceMonthly))}** one-time + ${fmtUsd(t.a.activationFee)} activation fee (paid ONLY after you pass)`
      : `**Activation:** ${fmtUsd(t.a.priceMonthly)} one-time + ${fmtUsd(t.a.activationFee)} activation fee (paid ONLY after you pass)`
    const instantLine = instantPromo
      ? `**Instant Funded:** ~~${fmtUsd(t.i.priceMonthly)}~~ → **${fmtUsd(apply(t.i.priceMonthly))}** one-time — funded today, skip evaluation`
      : `**Instant Funded:** ${fmtUsd(t.i.priceMonthly)} one-time — funded today, skip evaluation`
    return { name: t.label, value: `${standardLine}\n${activationLine}\n${instantLine}`, inline: false }
  })

  return {
    title: headline,
    description: promoLive ? bannerPromo.label : 'Same prices, no promo active right now — full list below.',
    color: promoLive ? 0xdc143c : 0x18181b,
    fields,
    url: 'https://www.example.com/#pricing',
    footer: { text: promoLive ? `Apply ${bannerPromo.code} at checkout • Limited time` : 'example.com/#pricing' },
    timestamp: new Date().toISOString(),
  }
}
