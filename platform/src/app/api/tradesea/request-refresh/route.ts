import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getAccountsByUserId, getUserById } from '@/lib/db'
import {
  withSftpSession, requestReport, isRithmicConfigured, SFTP_FOLDERS,
} from '@/lib/rithmic/sftp'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { findCustomerAccessibleTradeseaAccount } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const MIN_INTERVAL_MS = 30_000
const lastRefreshByUser = new Map<string, number>()

const CUSTOMER_VENDOR_READ_DISABLED = Object.freeze({
  error: 'TradeSea account refresh is unavailable while the integration is in internal testing.',
  code: 'tradesea_customer_vendor_read_disabled',
})

export async function POST(request: NextRequest) {
  const t0 = Date.now()
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const accounts = await getAccountsByUserId(user.id)
    const tradeseaAccount = findCustomerAccessibleTradeseaAccount(accounts)
    if (!tradeseaAccount) {
      return NextResponse.json({ error: 'Tradesea account not found' }, { status: 404 })
    }

    const decision = getTradeseaReleaseDecision('customer_vendor_read')
    if (!decision.allowed) {
      console.log(`[api/tradesea/request-refresh] blocked user=${user.id} account=${tradeseaAccount.id} reason=${decision.reason} ceiling=${decision.ceiling}`)
      return NextResponse.json(CUSTOMER_VENDOR_READ_DISABLED, { status: 503 })
    }

    await ensureSchema()

    const last = lastRefreshByUser.get(user.id) || 0
    const ageMs = Date.now() - last
    if (ageMs < MIN_INTERVAL_MS) {
      const retryAfterMs = MIN_INTERVAL_MS - ageMs
      return NextResponse.json(
        { error: `Wait ${Math.ceil(retryAfterMs / 1000)}s before requesting another refresh.`, retryAfterMs },
        { status: 429 },
      )
    }

    if (!isRithmicConfigured()) {
      return NextResponse.json({ error: 'Rithmic SFTP not configured' }, { status: 503 })
    }

    const tag = user.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 20) || 'anon'
    const markerName = `marker.${Date.now()}.user-${tag}.txt`

    const dropped: string[] = []
    await withSftpSession('customer_vendor_read', async (client) => {
      const a = await requestReport(
        client,
        SFTP_FOLDERS.REPORT_ACCOUNTS,
        'customer_vendor_read',
        markerName,
      )
      dropped.push(a.markerPath)
      const r = await requestReport(
        client,
        SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK,
        'customer_vendor_read',
        markerName,
      )
      dropped.push(r.markerPath)
    })

    lastRefreshByUser.set(user.id, Date.now())

    console.log(`[api/tradesea/request-refresh] OK user=${user.id} dropped=${dropped.length} totalMs=${Date.now() - t0}`)

    return NextResponse.json({
      success: true,
      message: 'Refresh requested. Rithmic typically responds in 1-5 minutes.',
      markersDropped: dropped,
      nextAllowedAt: new Date(Date.now() + MIN_INTERVAL_MS).toISOString(),
    })
  } catch (err: any) {
    console.error(`[api/tradesea/request-refresh] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json({ error: 'Refresh failed: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
