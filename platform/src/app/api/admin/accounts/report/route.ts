import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getAccountReport, getAccountDailySnapshots } from '@/lib/volumetrica'
import {
  ADMIN_ACCOUNT_IDENTITY_CHANGED,
  admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { accountId, startDt, endDt } = await request.json()

    if (!accountId) {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: accountId },
      operation: 'Admin Volumetrica account report',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }

    if (!await revalidateExactAdminAccountStrict(admission.identity)) {
      return NextResponse.json(
        ADMIN_ACCOUNT_IDENTITY_CHANGED,
        { status: 409 },
      )
    }

    const start = startDt || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()

    const [reportResult, snapshotsResult] = await Promise.all([
      getAccountReport(admission.vendorAccountId!, start, endDt),
      getAccountDailySnapshots(admission.vendorAccountId!, start),
    ])

    return NextResponse.json({
      success: true,
      report: reportResult.success ? reportResult.data : null,
      dailySnapshots: snapshotsResult.success ? snapshotsResult.data : null,
      errors: {
        report: reportResult.success ? null : reportResult.message,
        dailySnapshots: snapshotsResult.success ? null : snapshotsResult.message,
      },
    })
  } catch (error: any) {
    console.error('[Admin Report] Error:', error)
    return NextResponse.json({ error: 'Report failed: ' + error.message }, { status: 500 })
  }
}
