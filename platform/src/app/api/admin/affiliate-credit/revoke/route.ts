import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getAffiliatePayoutById,
  getAccountById,
  updateAccount,
  logWebhook,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await assertPayoutMoneyAuthoritySchemaReady()

    const body = await request.json().catch(() => ({}))
    const payoutId: string | undefined = typeof body.payoutId === 'string' ? body.payoutId.trim() : undefined
    const reason: string = typeof body.reason === 'string' && body.reason.trim().length > 0
      ? body.reason.trim()
      : 'Affiliate credit revoked by admin'
    const force: boolean = body.force === true

    if (!payoutId) {
      return NextResponse.json({ error: 'payoutId required' }, { status: 400 })
    }

    const payout = await getAffiliatePayoutById(payoutId)
    if (!payout) {
      return NextResponse.json({ error: `Affiliate payout ${payoutId} not found` }, { status: 404 })
    }
    if (payout.payoutKind !== 'commission_credit') {
      return NextResponse.json(
        { error: `Payout ${payoutId} is not a commission-credit row (kind=${payout.payoutKind || 'cash'}). This route only revokes credit grants.` },
        { status: 400 },
      )
    }
    if (!payout.grantedAccountId) {
      return NextResponse.json(
        { error: `Credit row ${payoutId} has no granted account to revoke (grant never completed).` },
        { status: 409 },
      )
    }

    const account = await getAccountById(payout.grantedAccountId)
    if (!account) {
      return NextResponse.json({ error: `Granted account ${payout.grantedAccountId} not found` }, { status: 404 })
    }
    if (account.status === 'cancelled') {
      return NextResponse.json({
        success: true,
        already: true,
        accountId: account.id,
        message: `Account ${account.id} was already cancelled`,
      })
    }

    const now = new Date().toISOString()
    const auditNote = `Revoked via affiliate-credit-revoke ${now} (admin=${admin.email}): ${reason}`

    let volDisableAttempted = false
    let volDisableSuccess: boolean | undefined
    let volDisableMessage: string | undefined
    if (account.volumetricaAccountId && !account.volumetricaAccountId.startsWith('pending')) {
      volDisableAttempted = true
      try {
        const volResult = await volumetrica.disableAccount(
          account.volumetricaAccountId,
          'Affiliate credit revoked',
        )
        volDisableSuccess = !!volResult.success
        volDisableMessage = volResult.message
      } catch (volErr: any) {
        volDisableSuccess = false
        volDisableMessage = volErr?.message || 'Vol disable threw'
      }
      if (!volDisableSuccess && !force) {
        return NextResponse.json({
          error: `Vol-side disable failed: ${volDisableMessage || 'unknown error'}. Retry, OR pass force:true to revoke locally anyway (account will remain tradeable in Vol until you disable it manually).`,
          volDisableAttempted: true,
          volDisableMessage,
          requiresForce: true,
        }, { status: 502 })
      }
    }

    const updated = await updateAccount(account.id, {
      status: 'cancelled',
      provisioningError: auditNote,
    })
    if (!updated) {
      return NextResponse.json({ error: 'Revoke failed (updateAccount returned null)' }, { status: 500 })
    }

    await logWebhook({
      source: 'admin-affiliate-credit-revoke',
      entityId: account.id,
      entityType: 'account',
      statusBefore: account.status,
      statusAfter: 'cancelled',
      payload: {
        admin: admin.email,
        reason,
        forced: force,
        payoutId,
        affiliateUserId: payout.affiliateUserId,
        amountCents: payout.amount,
        accountType: account.accountType,
        accountSize: account.accountSize,
        billingStyle: account.billingStyle,
        volumetricaAccountId: account.volumetricaAccountId,
        volDisableAttempted,
        volDisableSuccess,
        volDisableMessage,
      },
      processed: true,
    }).catch(() => {})

    console.log("[AdminAffiliateCreditRevoke] [revoke/route.ts:131]"
    )

    return NextResponse.json({
      success: true,
      payoutId,
      accountId: account.id,
      account: updated,
      vol: {
        attempted: volDisableAttempted,
        success: volDisableSuccess ?? null,
        message: volDisableMessage ?? null,
      },
    })
  } catch (error: any) {

    console.error('[AdminAffiliateCreditRevoke][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Revoke failed — support has been notified.' }, { status: 500 })
  }
}
