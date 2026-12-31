import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema, getAccountById, setWealthchartsAccountStatusExact, deactivateWealthchartsSeatIfIdle, reactivateWealthchartsSeatIfActive, refreshUserBillingState, clearWealthchartsBlowupLatch, markWealthchartsEnableReconciled, markWealthchartsAccountVendorDisabledLocally, logWebhook, setAccountCycleStartedAt } from '@/lib/db'
import * as wc from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { wealthchartsProviderAccountStatusForLocalWinner } from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response
  const admin = gate.user

  try {
    await ensureSchema()
    const body = await request.json().catch(() => ({}))
    const { accountId, op } = body || {}
    if (!accountId || !op) {
      return NextResponse.json({ error: 'Missing accountId or op' }, { status: 400 })
    }

    const account = await getAccountById(accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    if ((account.provider || 'volumetrica') !== 'wealthcharts' || !account.externalAccountId) {
      return NextResponse.json({ error: 'Not a WealthCharts account' }, { status: 400 })
    }
    const vendorAccountId = account.externalAccountId

    let res: wc.WcResult
    let seatAlignment: 'active' | 'idle' | null = null
    let evalClockRestarted = false
    switch (op) {
      case 'status': {
        const accountStatus = body.accountStatus
        const valid = ['enabled', 'disabled', 'admin only', 'done for the day']
        if (!valid.includes(accountStatus)) {
          return NextResponse.json({ error: `accountStatus must be one of ${valid.join(', ')}` }, { status: 400 })
        }
        res = await withWealthchartsAccountMutationLease(
          vendorAccountId,
          async () => {
            const current = await getAccountById(account.id)
            if (
              !current
              || current.provider !== 'wealthcharts'
              || current.externalAccountId !== vendorAccountId
              || current.userId !== account.userId
              || !current.externalUserId
            ) {
              return {
                success: false,
                status: 409,
                message: 'Local WealthCharts identity changed before status write',
              }
            }
            const result = await wc.modifyWcAccountWithLeaseHeld(
              vendorAccountId,
              { accountStatus },
            )

        if (result.success) {

          let localCommitted = true
          if (accountStatus === 'disabled') {
            localCommitted = await setWealthchartsAccountStatusExact({
              accountId: current.id,
              userId: current.userId,
              externalAccountId: vendorAccountId,
              externalUserId: current.externalUserId,
              expectedStatus: current.status,
              nextStatus: 'disabled',
            })
            if (localCommitted) seatAlignment = 'idle'
          } else if (accountStatus === 'enabled') {
            localCommitted = await setWealthchartsAccountStatusExact({
              accountId: current.id,
              userId: current.userId,
              externalAccountId: vendorAccountId,
              externalUserId: current.externalUserId,
              expectedStatus: current.status,
              nextStatus: 'active',
            })

            if (localCommitted) {
              await clearWealthchartsBlowupLatch(vendorAccountId).catch(() => {})
              seatAlignment = 'active'

              if (current.accountType === 'evaluation') {
                await setAccountCycleStartedAt(current.id)
                evalClockRestarted = true
              }
            }
          }
          if (!localCommitted) {
            const after = await getAccountById(current.id)
            const exactAfter = after
              && after.userId === current.userId
              && after.provider === 'wealthcharts'
              && after.externalAccountId === vendorAccountId
              && after.externalUserId === current.externalUserId
            if (!exactAfter) {
              return {
                success: false,
                status: 409,
                message: 'Local identity changed after vendor status write; manual reconciliation required',
              }
            }
            const requiredStatus = wealthchartsProviderAccountStatusForLocalWinner(
              after.status,
            )
            if (!requiredStatus) {
              return {
                success: false,
                status: 409,
                message: `Local status ${after.status} has no safe vendor compensation mapping; manual reconciliation required`,
              }
            }

            const compensated = await wc.applyWcAccountChangesWithLeaseHeld(
              vendorAccountId,
              { accountStatus: requiredStatus },
              'admin-account-op-compensate',
            ).catch(() => null)
            if (compensated?.ok !== true) {
              return {
                success: false,
                status: 503,
                message: `Local status conflict and vendor compensation was not accepted`
                  + `${compensated ? ` (${compensated.error})` : ''}; manual reconciliation required`,
              }
            }
            return {
              success: false,
              status: 409,
              message: 'Local status changed concurrently; vendor was realigned to the exact local winner',
            }
          }
          await markWealthchartsEnableReconciled(vendorAccountId).catch(() => {})
          if (accountStatus === 'disabled') {

            await markWealthchartsAccountVendorDisabledLocally(vendorAccountId).catch(() => {})
          }
        }
            return result
          },
        )
        break
      }
      case 'liquidate':
        res = await wc.liquidateWcAccount(vendorAccountId)
        break
      case 'liquidate-only':
        res = await wc.setWcLiquidateOnly(vendorAccountId, body.enabled === true)
        break
      case 'equity': {
        const command = body.command
        const value = Number(body.value)
        if (!['set', 'credit', 'debit'].includes(command) || !Number.isFinite(value)) {
          return NextResponse.json({ error: 'equity op needs command (set|credit|debit) + numeric value' }, { status: 400 })
        }
        res = await wc.wcEquityRun(vendorAccountId, command, value)
        break
      }
      default:
        return NextResponse.json({ error: `Unknown op: ${op}` }, { status: 400 })
    }

    const auditPayload = {
      op,
      vendorAccountId,
      actorUserId: admin.id,
      actorEmail: admin.email,
      body,
      vendorStatus: res.status,
      vendorMessage: res.message,
    }

    if (!res.success) {
      await logWebhook({
        source: 'admin_wc_account_op',
        entityType: 'account',
        entityId: account.id,
        processed: false,
        errorMessage: `${res.status}: ${res.message}`,
        payload: auditPayload,
      })
      return NextResponse.json({ error: `WealthCharts ${op} failed (${res.status}): ${res.message}` }, { status: 502 })
    }
    await logWebhook({
      source: 'admin_wc_account_op',
      entityType: 'account',
      entityId: account.id,
      processed: true,
      payload: auditPayload,
    })

    if (seatAlignment === 'idle') {
      await deactivateWealthchartsSeatIfIdle(account.userId).catch(() => {})
    } else if (seatAlignment === 'active') {
      await reactivateWealthchartsSeatIfActive(account.userId).catch(() => {})
    }
    if (seatAlignment) await refreshUserBillingState(account.userId).catch(() => {})
    return NextResponse.json({ ok: true, op, vendorAccountId, message: res.message, evalClockRestarted })
  } catch (err: any) {
    console.error('[api/admin/wealthcharts/account-op] FAILED', err)
    return NextResponse.json({ error: err?.message || 'unknown' }, { status: 500 })
  }
}
