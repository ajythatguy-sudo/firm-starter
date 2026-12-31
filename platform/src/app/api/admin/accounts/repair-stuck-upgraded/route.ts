import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByEmail,
  getAccountsByUserId,
  updateAccount,
  getActivationInvoiceByEvalAccount,
  createActivationInvoice,
  logWebhook,
} from '@/lib/db'
import { generateActivationToken } from '@/lib/activation'
import { sendActivationFeeEmail } from '@/lib/email'
import { getAccountConfig, numericToSizeKey } from '@/lib/volumetrica'
import { ACTIVATION_FEE } from '@/lib/whop'
import { isActivationBilling, classifyAccountGeneration } from '@/lib/accountRules'

export const dynamic = 'force-dynamic'

interface RepairResult {
  accountId: string
  volHeader: string | null
  ok: boolean
  message: string
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const userEmail: string | undefined =
      typeof body.userEmail === 'string' && body.userEmail.trim().length > 0
        ? body.userEmail.trim().toLowerCase()
        : undefined
    const force: boolean = body.force === true

    if (!userEmail) {
      return NextResponse.json({ error: 'userEmail required' }, { status: 400 })
    }

    const user = await getUserByEmail(userEmail)
    if (!user) {
      return NextResponse.json({ error: `No user with email ${userEmail}` }, { status: 404 })
    }

    const accounts = await getAccountsByUserId(user.id)
    const fundedByEvalId = new Map<string, string>()
    for (const a of accounts) {
      if (a.accountType === 'funded' && a.fundedEvalAccountId) {
        fundedByEvalId.set(a.fundedEvalAccountId, a.id)
      }
    }

    const candidates = accounts.filter(a =>
      a.accountType === 'evaluation'

      && (a.provider || 'volumetrica') !== 'wealthcharts'
      && isActivationBilling(a.billingStyle)
      && a.status === 'upgraded',
    )

    if (candidates.length === 0) {
      return NextResponse.json({
        error: `${userEmail} has no stuck-upgraded activation evals.`,
        userId: user.id,
        diagnostic: {
          totalEvals: accounts.filter(a => a.accountType === 'evaluation').length,
          activationEvals: accounts
            .filter(a => a.accountType === 'evaluation' && isActivationBilling(a.billingStyle))
            .map(a => ({ id: a.id, volHeader: a.volHeader, status: a.status, billingStyle: a.billingStyle })),
        },
      }, { status: 404 })
    }

    const results: RepairResult[] = []

    for (const account of candidates) {
      try {
        const matchingFundedId = fundedByEvalId.get(account.id)
        let cancelledFundedId: string | null = null
        if (matchingFundedId) {
          const funded = accounts.find(a => a.id === matchingFundedId)
          const volId = funded?.volumetricaAccountId
          const isGhost = !funded
            || !volId
            || volId === 'pending'
            || volId.startsWith('pending_')
            || funded.provisioningStatus !== 'completed'
            || !!funded.provisioningError
            || funded.status !== 'active'

          if (!isGhost && !force) {
            results.push({
              accountId: account.id,
              volHeader: account.volHeader || null,
              ok: false,
              message: `Funded counterpart looks healthy (id=${matchingFundedId.slice(0, 14)}…, vol=${(volId || '').slice(0, 8)}…, status=${funded?.status}). Pass force:true to override.`,
            })
            continue
          }

          if (funded) {
            await updateAccount(funded.id, {
              status: 'cancelled',
              provisioningError: `Cancelled by admin-repair-stuck-upgraded ${new Date().toISOString()}: eval ${account.id} reverted to awaiting_activation`,
            }).catch(() => {})
            cancelledFundedId = funded.id
          }
        }

        let invoice = await getActivationInvoiceByEvalAccount(account.id)
        if (!invoice) {
          const newToken = generateActivationToken(account.id, user.id)
          invoice = await createActivationInvoice({
            userId: user.id,
            evalAccountId: account.id,
            token: newToken,
            amount: ACTIVATION_FEE,
          })
          if (!invoice) {
            results.push({
              accountId: account.id,
              volHeader: account.volHeader || null,
              ok: false,
              message: 'Failed to lazy-create activation invoice',
            })
            continue
          }
        }
        if (invoice.status === 'paid') {
          results.push({
            accountId: account.id,
            volHeader: account.volHeader || null,
            ok: false,
            message: 'Activation invoice already paid — should not be in upgraded with no funded',
          })
          continue
        }

        await updateAccount(account.id, { status: 'awaiting_activation' })

        const sizeKey = numericToSizeKey(account.accountSize)
        const config = getAccountConfig(sizeKey)
        await sendActivationFeeEmail(
          user.email,
          user.name || 'Trader',
          account.id,
          config.size,
          config.maxDrawdown,
          undefined,
          undefined,
          classifyAccountGeneration(account),
          account.splitBasisAt ?? account.createdAt,
          account.accountStyle,
        )

        await logWebhook({
          source: 'admin-repair-stuck-upgraded',
          entityId: account.id,
          entityType: 'account',
          statusBefore: 'upgraded',
          statusAfter: 'awaiting_activation',
          payload: {
            admin: admin.email,
            ownerEmail: user.email,
            volHeader: account.volHeader,
            invoiceId: invoice.id,
            amountCents: invoice.amount,
            forced: force,
            cancelledFundedId,
          },
          processed: true,
        }).catch(() => {})

        console.log("[AdminRepairStuckUpgraded] [repair-stuck-upgraded/route.ts:183]"
        )

        const ghostNote = cancelledFundedId
          ? ` Cancelled ghost funded ${cancelledFundedId.slice(0, 14)}….`
          : ''
        results.push({
          accountId: account.id,
          volHeader: account.volHeader || null,
          ok: true,
          message: `Reverted to awaiting_activation, fresh activation email sent to ${user.email}.${ghostNote}`,
        })
      } catch (perIdErr: any) {
        console.error(`[AdminRepairStuckUpgraded] Failed for ${account.id}:`, perIdErr?.message)
        results.push({
          accountId: account.id,
          volHeader: account.volHeader || null,
          ok: false,
          message: perIdErr?.message || 'Unknown error',
        })
      }
    }

    const repaired = results.filter(r => r.ok).length
    return NextResponse.json({
      success: true,
      repaired,
      total: results.length,
      results,
    })
  } catch (error: any) {
    console.error('[AdminRepairStuckUpgraded][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Repair failed' }, { status: 500 })
  }
}
