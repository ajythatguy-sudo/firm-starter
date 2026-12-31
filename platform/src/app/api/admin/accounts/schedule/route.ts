import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { changeAccountSchedule } from '@/lib/volumetrica'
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

    const { accountId, startDate, endDate } = await request.json()

    if (!accountId) {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
    }

    if (!startDate && !endDate) {
      return NextResponse.json({ error: 'At least one of startDate or endDate is required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: accountId },
      operation: 'Admin account schedule change',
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

    const result = await changeAccountSchedule(
      admission.vendorAccountId!,
      startDate,
      endDate,
    )

    if (!result.success) {
      return NextResponse.json({ error: 'Schedule change failed: ' + (result.message || 'Unknown error') }, { status: 500 })
    }

    return NextResponse.json({ success: true, message: 'Account schedule updated' })
  } catch (error: any) {
    console.error('[Admin Schedule] Error:', error)
    return NextResponse.json({ error: 'Schedule change failed: ' + error.message }, { status: 500 })
  }
}
