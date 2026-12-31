import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  listAccountsByProvider,
  getLatestWealthchartsSnapshot,
  getUserById,
  clearWealthchartsBlowupLatch,
  wealthchartsBlowupLatched,
} from '@/lib/db'
import * as wc from '@/lib/wealthcharts'
import { sendWcRestoreApologyEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const LIVE_STATUSES = new Set(['active', 'initialized', 'funded', 'passed', 'awaiting_agreement'])
const DEFAULT_TRUSTPILOT = 'https://example.com/social'

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const trustpilotUrl = request.nextUrl.searchParams.get('trustpilot') || DEFAULT_TRUSTPILOT
  await ensureSchema()

  const accounts = (await listAccountsByProvider('wealthcharts')).filter(
    (a) =>
      a.accountStyle === 'street' &&
      LIVE_STATUSES.has(a.status || '') &&
      !!a.externalAccountId,
  )

  const restored: Array<Record<string, unknown>> = []
  const skippedDiesel: Array<Record<string, unknown>> = []
  const affectedUsers = new Map<string, { email: string; name: string }>()

  for (const a of accounts) {
    const ext = a.externalAccountId!
    const size = Number(a.accountSize) || 0
    const snap = await getLatestWealthchartsSnapshot(ext).catch(() => null)
    const bal = snap?.balance
    const thr = snap?.liquidationThreshold

    const breached = typeof bal === 'number' && typeof thr === 'number' && thr > 0 && bal <= thr
    if (!breached) continue

    const latched = await wealthchartsBlowupLatched(ext).catch(() => false)
    if (!latched) continue

    const useEod = wc.wcAccountUsesEodDrawdown('street', {
      billingStyle: a.billingStyle,
      createdAt: a.createdAt,
    })
    const base = {
      id: a.id, wcId: ext, size, status: a.status, type: a.accountType,
      billingStyle: a.billingStyle ?? null, balance: bal, wcFloor: thr,
      under: Number((Number(bal) - Number(thr)).toFixed(2)),
    }

    if (!useEod) {
      skippedDiesel.push({ ...base, reason: 'diesel-trailing: needs manual peak reset' })
      continue
    }

    const entry: Record<string, unknown> = { ...base }
    try {
      if (size <= 0) throw new Error(`bad accountSize ${a.accountSize}`)
      const risk = wc.wcAccountRiskFields(
        size,
        'street',
        a.accountType === 'funded' ? 'funded' : 'evaluation',
        { billingStyle: a.billingStyle, createdAt: a.createdAt },
      )
      entry.resetFloorTo = risk.endOfDayTrailingValue
      if (!dry) {
        const mod = await wc.modifyWcAccount(ext, risk)
        entry.restore = mod.success ? 'ok' : `FAIL ${mod.status}: ${mod.message ?? ''}`
        if (mod.success) {
          await clearWealthchartsBlowupLatch(ext).catch(() => {})
          entry.latchCleared = true
        }
      } else {
        entry.restore = 'dry'
      }

      if ((dry || entry.restore === 'ok') && a.userId && !affectedUsers.has(a.userId)) {
        const u = await getUserById(a.userId).catch(() => null)
        if (u?.email) affectedUsers.set(a.userId, { email: u.email, name: u.name || 'there' })
      }
    } catch (err: any) {
      entry.error = err?.message ?? String(err)
    }
    restored.push(entry)
  }

  let emailed = 0
  const emailResults: Array<Record<string, unknown>> = []
  for (const [userId, u] of Array.from(affectedUsers.entries())) {
    if (dry) {
      emailResults.push({ userId, email: u.email, sent: 'dry' })
      continue
    }
    try {
      await sendWcRestoreApologyEmail(u.email, { name: u.name, trustpilotUrl })
      emailed++
      emailResults.push({ userId, email: u.email, sent: 'ok' })
    } catch (e: any) {
      emailResults.push({ userId, email: u.email, sent: `FAIL ${e?.message ?? e}` })
    }
  }

  const failed = restored.filter((r) => r.error || String(r.restore ?? '').startsWith('FAIL'))
  return NextResponse.json({
    dry,
    trustpilotUrl,
    breachedEodCount: restored.length,
    restoredOkCount: dry ? 0 : restored.filter((r) => r.restore === 'ok').length,
    skippedDieselCount: skippedDiesel.length,
    failedCount: failed.length,
    usersEmailed: dry ? affectedUsers.size : emailed,
    restored,
    skippedDiesel,
    emailResults,
  })
}
