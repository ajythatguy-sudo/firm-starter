import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAffiliateAutoPayoutRoster,
  getLatestAffiliatePayoutRun,
} from '@/lib/db'
import { flagAffiliateSelfDealing } from '@/lib/affiliate-fraud'
import { maskTail4 } from '@/lib/affiliate-payment-crypto'
import { AFFILIATE_PAYOUT_CAP_USD } from '@/lib/affiliate-payout-dispatch'
import { AFFILIATE_MIN_PAYOUT_CENTS, AFFILIATE_TAX_FORM_THRESHOLD_CENTS } from '@/lib/affiliate-auto-payout-core'
import { loadBotConfig } from '@/lib/claude-config'

export const dynamic = 'force-dynamic'

type Disposition =
  | 'nothing_owed'
  | 'missing_bank'
  | 'self_deal_hold'
  | 'tax_gated'
  | 'over_cap'
  | 'in_flight'
  | 'held'
  | 'under_min'
  | 'will_pay'

function dispositionMeta(d: Disposition): { reason: string | null; payable: boolean } {
  switch (d) {
    case 'will_pay':
      return { reason: null, payable: true }
    case 'under_min':
      return {
        reason: `Below the $${AFFILIATE_MIN_PAYOUT_CENTS / 100} minimum — accruing until it reaches $${AFFILIATE_MIN_PAYOUT_CENTS / 100}.`,
        payable: false,
      }
    case 'nothing_owed':
      return { reason: 'Nothing owed right now.', payable: false }
    case 'missing_bank':
      return { reason: 'No banking info on file — affiliate must enroll first.', payable: false }
    case 'self_deal_hold':
      return { reason: 'Flagged by the self-deal screen — review manually.', payable: false }
    case 'tax_gated':
      return { reason: 'W-9/W-8BEN required before paying (lifetime would exceed $2,000).', payable: false }
    case 'over_cap':
      return { reason: `Owed exceeds the $${AFFILIATE_PAYOUT_CAP_USD} cap — pay manually.`, payable: false }
    case 'in_flight':
      return {
        reason: 'Already sending — completes automatically once a second approver confirms it in the Mercury app (2FA).',
        payable: false,
      }
    case 'held':
      return { reason: 'A held payout is parked for manual review (self-deal / tax form / over cap).', payable: false }
  }
}

function nextAutoRun(): { nextRunIso: string; nextRunLabel: string } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  })
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date()).map(p => [p.type, p.value]),
  ) as Record<string, string>
  let year = Number(parts.year)
  let month = Number(parts.month)
  const day = Number(parts.day)
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0

  const past = day > 1 || (day === 1 && hour >= 15)
  if (past) {
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  const monthName = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  })
  const nextRunLabel = `${monthName} 1, ${year} · 3:00 PM PT`

  const nextRunIso = `${year}-${String(month).padStart(2, '0')}-01T22:00:00.000Z`
  return { nextRunIso, nextRunLabel }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await ensureSchema()

    const roster = await getAffiliateAutoPayoutRoster()

    const affiliates = await Promise.all(
      roster.map(async r => {
        const lifetimePaidAndPending = r.lifetimePaidCents + r.inflightCents

        const sendingCents = Math.max(0, r.inflightCents - r.heldCents)
        let disposition: Disposition
        if (r.inflightCents > 0) {

          disposition = sendingCents > 0 ? 'in_flight' : 'held'
        } else if (r.owedCents <= 0) {
          disposition = 'nothing_owed'
        } else if (!r.hasBankInfo) {
          disposition = 'missing_bank'
        } else {

          const fraud = await flagAffiliateSelfDealing(r.affiliateUserId)
          if (fraud.flagged) {
            disposition = 'self_deal_hold'
          } else if (!r.taxFormOnFile && lifetimePaidAndPending + r.owedCents >= AFFILIATE_TAX_FORM_THRESHOLD_CENTS) {
            disposition = 'tax_gated'
          } else if (r.owedCents / 100 > AFFILIATE_PAYOUT_CAP_USD) {
            disposition = 'over_cap'
          } else if (r.owedCents < AFFILIATE_MIN_PAYOUT_CENTS) {
            disposition = 'under_min'
          } else {
            disposition = 'will_pay'
          }
        }
        const meta = dispositionMeta(disposition)

        const maskedAccount =
          r.method === 'international_wire' ? maskTail4(r.ibanEnc) : maskTail4(r.accountNumberEnc)

        return {
          affiliateUserId: r.affiliateUserId,
          name: r.name,
          surname: r.surname,
          email: r.email,
          affiliateCode: r.affiliateCode,
          hasBankInfo: r.hasBankInfo,
          method: r.method,
          bankName: r.bankName,
          bankCountry: r.bankCountry,
          accountType: r.accountType,
          maskedAccount,
          bankUpdatedAt: r.bankUpdatedAt,
          taxFormOnFile: r.taxFormOnFile,
          taxFormType: r.taxFormType,
          hasTaxFormFile: r.hasTaxFormFile,
          earnedCents: r.earnedCents,
          inflightCents: r.inflightCents,
          sendingCents,
          heldCents: r.heldCents,
          owedCents: r.owedCents,
          lifetimePaidCents: r.lifetimePaidCents,
          paidCount: r.paidCount,
          lastPaidAt: r.lastPaidAt,
          heldCount: r.heldCount,
          lastHeldReason: r.lastHeldReason,
          disposition,
          blockReason: meta.reason,
          payable: meta.payable,
        }
      }),
    )

    const totals = {
      affiliates: affiliates.length,
      withBankInfo: affiliates.filter(a => a.hasBankInfo).length,
      totalOwedCents: affiliates.reduce((s, a) => s + a.owedCents, 0),
      totalNextRunCents: affiliates.filter(a => a.disposition === 'will_pay').reduce((s, a) => s + a.owedCents, 0),
      nextRunCount: affiliates.filter(a => a.disposition === 'will_pay').length,
      totalLifetimePaidCents: affiliates.reduce((s, a) => s + a.lifetimePaidCents, 0),
      totalSendingCents: affiliates.reduce((s, a) => s + a.sendingCents, 0),
      totalHeldCents: affiliates.reduce((s, a) => s + a.heldCents, 0),
    }

    let mercurySendEnabled = false
    try {
      const cfg = loadBotConfig()
      mercurySendEnabled = cfg.botPolicy?.mercury_send_enabled === true
    } catch {
      mercurySendEnabled = false
    }

    const lastRun = await getLatestAffiliatePayoutRun()
    const schedule = { label: '1st of every month · 3:00 PM PT', ...nextAutoRun() }
    const caps = {
      perAffiliateUsd: AFFILIATE_PAYOUT_CAP_USD,
      minUsd: AFFILIATE_MIN_PAYOUT_CENTS / 100,
      taxThresholdUsd: AFFILIATE_TAX_FORM_THRESHOLD_CENTS / 100,
    }

    return NextResponse.json({ affiliates, totals, schedule, lastRun, mercurySendEnabled, caps })
  } catch (error: any) {
    console.error('[AffAutoPayoutAdmin][GET FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to load affiliate auto-payout roster' }, { status: 500 })
  }
}
