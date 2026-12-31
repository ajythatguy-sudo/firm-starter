import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountById, setAccountCapExempt, logWebhook } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const accountId: string | undefined =
      typeof body.accountId === 'string' ? body.accountId.trim() : undefined
    if (!accountId) {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }
    if (typeof body.exempt !== 'boolean') {
      return NextResponse.json({ error: 'exempt (boolean) required' }, { status: 400 })
    }
    const exempt: boolean = body.exempt
    const reason: string =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : '(no reason supplied)'

    const account = await getAccountById(accountId)
    if (!account) {
      return NextResponse.json({ error: `Account ${accountId} not found` }, { status: 404 })
    }
    if (account.accountType !== 'funded') {
      return NextResponse.json({
        error: 'Cap exemption only applies to funded accounts (the payout cap is funded-only).',
      }, { status: 400 })
    }
    if ((account.capExempt ?? false) === exempt) {
      return NextResponse.json({
        success: true,
        already: true,
        account,
        message: `Account ${accountId} cap_exempt was already ${exempt}`,
      })
    }

    const updated = await setAccountCapExempt(accountId, exempt)
    if (!updated) {
      return NextResponse.json({ error: 'Update failed (setAccountCapExempt returned null)' }, { status: 500 })
    }

    await logWebhook({
      source: 'admin-cap-exempt',
      entityId: accountId,
      entityType: 'account',
      statusBefore: String(account.capExempt ?? false),
      statusAfter: String(exempt),
      payload: {
        admin: admin.email,
        exempt,
        reason,
        accountType: account.accountType,
        accountSize: account.accountSize,
        userId: account.userId,
        volumetricaAccountId: account.volumetricaAccountId,
      },
      processed: true,
    }).catch(() => {})

    console.log("Application diagnostic [cap-exempt/route.ts:74]"
    )

    return NextResponse.json({ success: true, account: updated })
  } catch (error: any) {
    console.error('[AdminCapExempt][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Cap-exempt toggle failed' }, { status: 500 })
  }
}
