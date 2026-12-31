import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByEmail,
  getAccountById,
  getAccountsByUserId,
  updateAccount,
  logWebhook,
} from '@/lib/db'
import {
  sendAccountCreatedEmail,
  sendFundedAccountActivatedEmail,
  sendTradeseaAccountCreatedEmail,
  sendWealthchartsAccountCreatedEmail,
} from '@/lib/email'
import { classifyAccountGeneration } from '@/lib/accountRules'
import { getAccountConfig, numericToSizeKey } from '@/lib/volumetrica'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

interface ResendResult {
  accountId: string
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

    let ids: string[] = []
    let lookupContext = ''

    if (typeof body.userEmail === 'string' && body.userEmail.trim().length > 0) {
      const email = body.userEmail.trim().toLowerCase()
      lookupContext = `userEmail=${email}`
      const user = await getUserByEmail(email)
      if (!user) {
        return NextResponse.json({ error: `No user found with email ${email}` }, { status: 404 })
      }
      const accounts = await getAccountsByUserId(user.id)
      ids = accounts.map(a => a.id)
      if (ids.length === 0) {
        return NextResponse.json({ error: `${email} has no accounts.`, userId: user.id }, { status: 404 })
      }
    } else if (Array.isArray(body.accountIds)) {
      ids = body.accountIds.filter((s: any) => typeof s === 'string' && s.length > 0)
      lookupContext = `accountIds[${ids.length}]`
    } else if (typeof body.accountId === 'string' && body.accountId.length > 0) {
      ids = [body.accountId]
      lookupContext = `accountId=${body.accountId}`
    }

    if (ids.length === 0) {
      return NextResponse.json({ error: 'accountIds, accountId, or userEmail required' }, { status: 400 })
    }
    if (ids.length > 50) {
      return NextResponse.json({ error: 'Max 50 ids per call' }, { status: 400 })
    }
    console.log("[AdminResendWelcome] [resend-welcome-email/route.ts:71]")

    const results: ResendResult[] = []

    for (const accountId of ids) {
      try {
        const account = await getAccountById(accountId)
        if (!account) {
          results.push({ accountId, ok: false, message: 'Account not found' })
          continue
        }
        if (account.volumetricaAccountId === 'pending' || account.provisioningStatus !== 'completed') {
          results.push({
            accountId,
            ok: false,
            message: `Not yet provisioned (vol=${account.volumetricaAccountId}, prov=${account.provisioningStatus}). Use retry-provisioning instead.`,
          })
          continue
        }

        const owner = await getUserById(account.userId)
        if (!owner?.email) {
          results.push({ accountId, ok: false, message: 'Account owner not found or missing email' })
          continue
        }

        const providerResolution = resolveStoredAccountProvider(account)
        if (providerResolution.kind === 'invalid') {
          results.push({
            accountId,
            ok: false,
            message: `Invalid account provider attribution (${providerResolution.reason}); no email sent.`,
          })
          continue
        }
        const provider = providerResolution.provider

        if (
          provider === 'wealthcharts'
          && account.wcHandoffNoticeState === 'pending'
        ) {
          results.push({
            accountId,
            ok: false,
            message: 'This WealthCharts activation notice is pending in its exact handoff outbox. Let the WealthCharts lifecycle retry it; no email was sent.',
          })
          continue
        }
        const config = getAccountConfig(numericToSizeKey(account.accountSize))
        const isFunded = account.accountType === 'funded'

        let emailResult: { success: boolean; error?: string } | undefined
        if (provider === 'tradesea') {
          if (!owner.rithmicUserId || !owner.rithmicPassword) {
            results.push({ accountId, ok: false, message: 'No stored Rithmic credentials on the user — use the Tradesea tools to re-provision/rotate first.' })
            continue
          }
          emailResult = await sendTradeseaAccountCreatedEmail({
            to: owner.email,
            name: owner.name || 'Trader',
            externalUserId: owner.rithmicUserId,
            externalAccountId: account.externalAccountId || account.volumetricaAccountId.replace(/^tradesea:/, ''),
            password: owner.rithmicPassword,
            accountSize: account.accountSize,
            accountType: isFunded ? 'funded' : 'evaluation',
            accountStyle: account.accountStyle,
            billingStyle: account.billingStyle,
            generation: classifyAccountGeneration(account),
            splitBasisAt: account.splitBasisAt ?? account.createdAt,
            fundedCreatedAt: account.createdAt,
          })
        } else if (provider === 'wealthcharts') {

          emailResult = await sendWealthchartsAccountCreatedEmail({
            to: owner.email,
            name: owner.name || 'Trader',
            accountId: account.externalAccountId || account.volumetricaAccountId,
            accountSize: account.accountSize,
            accountType: isFunded ? 'funded' : 'evaluation',
            accountStyle: account.accountStyle,
            billingStyle: account.billingStyle,
          })
        } else {
          emailResult = isFunded
            ? await sendFundedAccountActivatedEmail(
                owner.email, owner.name || 'Trader', account.id,
                config.size, config.maxDrawdown,
                {
                  tradingEmail: owner.email,
                  tradingPassword: owner.volumetricaPassword || undefined,
                  accountCreatedAt: account.splitBasisAt ?? account.createdAt,
                  fundedCreatedAt: account.createdAt,
                  accountStyle: account.accountStyle,
                  billingStyle: account.billingStyle,
                  generation: classifyAccountGeneration(account),
                },
              )
            : await sendAccountCreatedEmail(
                owner.email, owner.name || 'Trader',
                account.volumetricaAccountId,
                owner.email,
                owner.volumetricaPassword || undefined,
                config.size,
                account.accountStyle as 'track' | 'street' | undefined,
              )
        }

        if (!emailResult?.success) {
          results.push({ accountId, ok: false, message: `Email send failed: ${emailResult?.error || 'unknown'}` })
          continue
        }

        await updateAccount(account.id, { welcomeEmailSentAt: new Date().toISOString() } as any)

        await logWebhook({
          source: 'admin-resend-welcome',
          entityId: account.id,
          entityType: 'account',
          statusBefore: account.status,
          statusAfter: account.status,
          payload: {
            admin: admin.email,
            ownerEmail: owner.email,
            accountType: account.accountType,
            isFunded,
          },
          processed: true,
        }).catch(() => {})

        console.log("[AdminResendWelcome] [resend-welcome-email/route.ts:200]")
        results.push({ accountId: account.id, ok: true, message: `Email sent to ${owner.email}` })
      } catch (perIdErr: any) {
        console.error(`[AdminResendWelcome] Failed for ${accountId}:`, perIdErr?.message)
        results.push({ accountId, ok: false, message: perIdErr?.message || 'Unknown error' })
      }
    }

    const sent = results.filter(r => r.ok).length
    return NextResponse.json({ success: true, sent, total: results.length, results })
  } catch (error: any) {
    console.error('[AdminResendWelcome][FAIL]', { code: error?.code, message: error?.message, stack: error?.stack })
    return NextResponse.json({ error: error?.message || 'Failed to resend welcome email' }, { status: 500 })
  }
}
