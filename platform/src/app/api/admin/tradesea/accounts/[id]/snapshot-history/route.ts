import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAccountById,
  getAccountByExternalAccountId,
  getTradeseaSnapshotHistory,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/snapshot-history] non-admin attempted: [snapshot-history/route.ts:25]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const id = params.id
    if (!id) {
      return NextResponse.json({ error: 'Missing account id' }, { status: 400 })
    }

    const account =
      (await getAccountById(id)) ?? (await getAccountByExternalAccountId(id))
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }
    if (account.provider !== 'tradesea' || !account.externalAccountId) {
      return NextResponse.json({
        error: 'Snapshot history is only available for Tradesea-provider accounts',
        hint: 'For Volumetrica accounts, use /api/accounts/snapshot (Vol DailySnapshots API).',
      }, { status: 400 })
    }

    const sinceUtc = request.nextUrl.searchParams.get('sinceUtc') || (() => {

      return new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
    })()

    const snapshots = await getTradeseaSnapshotHistory(account.externalAccountId, sinceUtc)
    console.log("[api/admin/tradesea/snapshot-history] [snapshot-history/route.ts:52]")

    return NextResponse.json({
      success: true,
      account: {
        id: account.id,
        userId: account.userId,
        externalAccountId: account.externalAccountId,
        accountType: account.accountType,
        accountSize: account.accountSize,
        status: account.status,
        provider: account.provider,
        createdAt: account.createdAt,
      },
      sinceUtc,
      snapshots,
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/snapshot-history] FATAL:', err?.stack || err)
    return NextResponse.json({
      error: 'Failed to load snapshot history: ' + (err?.message || 'unknown'),
    }, { status: 500 })
  }
}
