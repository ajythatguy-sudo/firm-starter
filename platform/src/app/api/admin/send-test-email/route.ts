import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, createPayoutCertificate } from '@/lib/db'
import * as email from '@/lib/email'
import {
  accountTraderSharePct,
  type Generation,
} from '@/lib/accountRules'

export const dynamic = 'force-dynamic'

type TemplateKey =
  | 'welcome'
  | 'password_reset'
  | 'account_created'
  | 'evaluation_passed'
  | 'evaluation_failed'
  | 'evaluation_expired'
  | 'funded_activated'
  | 'activation_fee'
  | 'credentials'
  | 'payout_requested'
  | 'payout_approved'
  | 'payout_paid'
  | 'payout_rejected'
  | 'kyc_approved'
  | 'kyc_rejected'
  | 'payment_failed'
  | 'refund'
  | 'subscription_cancelled'
  | 'cancellation_scheduled'
  | 'verification_code'
  | 'payout_certificate'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json()
    const template = body.template as TemplateKey
    const to = typeof body.to === 'string' ? body.to.trim() : ''
    const p = body.params || {}

    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return NextResponse.json({ error: 'Valid recipient email required' }, { status: 400 })
    }
    if (!template) {
      return NextResponse.json({ error: 'Template key required' }, { status: 400 })
    }

    const name = String(p.name || 'Test User')
    const accountId = String(p.accountId || 'EVAL-TEST-12345')
    const accountSize = Number(p.accountSize || 50000)
    const amount = Number(p.amount || 1000)
    const reason = String(p.reason || 'Test reason')
    const testPayoutPaymentTerms = (
      splitBasisAt = String(p.accountCreatedAt || new Date().toISOString()),
    ) => {
      const grossAmountCents = Math.round(amount * 100)
      const traderShareBps = Math.round(
        accountTraderSharePct(splitBasisAt) * 10_000,
      )
      return {
        grossAmountCents,
        traderShareBps,
        netAmountCents:
          (grossAmountCents * traderShareBps) / 10_000,
      }
    }

    const testGeneration: Generation | undefined =
      p.generation === 1 || p.generation === 2 || p.generation === 3 ? (p.generation as Generation) : undefined

    switch (template) {
      case 'welcome':
        await email.sendWelcomeEmail(to, name)
        break

      case 'password_reset':
        await email.sendPasswordResetEmail(to, name, String(p.resetToken || 'test-reset-token-abc123'))
        break

      case 'account_created':

        await email.sendAccountCreatedEmail(
          to, name, accountId,
          p.tradingEmail || undefined,
          p.tradingPassword || undefined,
          accountSize,
          p.accountStyle === 'street' ? 'street' : p.accountStyle === 'track' ? 'track' : undefined,
        )
        break

      case 'evaluation_passed':

        await email.sendEvaluationPassedEmail(
          to, name, accountId, undefined, undefined, accountSize, testGeneration,
          p.accountStyle === 'street' ? 'street' : p.accountStyle === 'track' ? 'track' : undefined,
        )
        break

      case 'evaluation_failed':
        await email.sendEvaluationFailedEmail(to, name, accountId, reason)
        break

      case 'evaluation_expired':

        await email.sendEvaluationExpiredEmail(to, name, accountId, {
          accountSize,
          accountStyle: p.accountStyle === 'street' ? 'street' : p.accountStyle === 'track' ? 'track' : undefined,
          billingStyle: p.billingStyle || undefined,
          lifespanDays: Number(p.lifespanDays || 25),
          provider: p.provider || undefined,
        })
        break

      case 'funded_activated':
        await email.sendFundedAccountActivatedEmail(
          to, name, accountId, accountSize,
          Number(p.maxDrawdown || accountSize * 0.02),
          {
            tradingEmail: p.tradingEmail || undefined,
            tradingPassword: p.tradingPassword || undefined,
            accountStyle: p.accountStyle,
            generation: testGeneration,
          },
        )
        break

      case 'activation_fee':
        await email.sendActivationFeeEmail(
          to, name, accountId, accountSize,
          Number(p.maxDrawdown || accountSize * 0.02),
          Number(p.activationFee || 129),
          undefined,
          testGeneration,
        )
        break

      case 'credentials':
        await email.sendCredentialsEmail(
          to, name,
          String(p.tradingEmail || to),
          String(p.tradingPassword || 'TestPassword!234'),
        )
        break

      case 'payout_requested':
        await email.sendPayoutRequestedEmail(
          to,
          name,
          testPayoutPaymentTerms(),
          String(p.payoutId || 'payout_test_12345'),
        )
        break

      case 'payout_approved': {

        const approveCert = await createPayoutCertificate({
          userId: currentUser.id,
          traderName: name,
          lifetimeAmount: amount,
          isTest: true,
          issuedBy: currentUser.id,
        })
        await email.sendPayoutApprovedEmail(
          to,
          name,
          testPayoutPaymentTerms(),
          null,
          approveCert
            ? {
                verificationToken: approveCert.verificationToken,
                payoutDisplayId: `RFP-${(approveCert.verificationToken || '').slice(-8).toUpperCase() || 'TEST'}`,
              }
            : null,
        )
        break
      }
      case 'payout_paid':
        await email.sendPayoutPaidEmail(
          to,
          name,
          testPayoutPaymentTerms(),
        )
        break

      case 'payout_rejected':
        await email.sendPayoutRejectedEmail(to, name, amount, reason)
        break

      case 'kyc_approved':
        await email.sendKycApprovedEmail(to, name)
        break

      case 'kyc_rejected':
        await email.sendKycRejectedEmail(to, name, reason)
        break

      case 'payment_failed':
        await email.sendPaymentFailedEmail(to, name)
        break

      case 'refund':
        await email.sendRefundNotificationEmail(to, name, amount, reason)
        break

      case 'subscription_cancelled':
        await email.sendSubscriptionCancelledEmail(to, name)
        break

      case 'cancellation_scheduled':
        await email.sendCancellationScheduledEmail(to, name, String(p.endDate || '2026-05-21'))
        break

      case 'verification_code':
        await email.sendVerificationCodeEmail(to, name, String(p.code || '123456'))
        break

      case 'payout_certificate': {

        const lifetimeAmount = Number(p.lifetimeAmount || p.amount || 10000)
        const cert = await createPayoutCertificate({
          userId: currentUser.id,
          traderName: name,
          lifetimeAmount,
          isTest: true,
          issuedBy: currentUser.id,
        })
        if (!cert) {
          return NextResponse.json({ error: 'Failed to create test certificate row' }, { status: 500 })
        }
        await email.sendPayoutCertificateEmail({
          to,
          name,
          lifetimeAmount,
          verificationToken: cert.verificationToken,
          isTest: true,
        })
        break
      }

      default:
        return NextResponse.json({ error: `Unknown template: ${template}` }, { status: 400 })
    }

    try {
      const { logWebhook } = await import('@/lib/db')
      await logWebhook({
        source: 'admin-test-email',
        entityId: currentUser.id,
        entityType: 'admin_action',
        statusAfter: template,
        payload: { adminId: currentUser.id, adminEmail: currentUser.email, template, to, params: p },
        processed: true,
      }).catch(() => {})
    } catch {   }
    console.log("[TestEmail] Admin [send-test-email/route.ts:267]")

    return NextResponse.json({
      success: true,
      template,
      to,
      message: `Test email '${template}' sent to ${to}`,
    })
  } catch (error: any) {
    console.error("[TestEmail] Error [send-test-email/route.ts:276]")
    return NextResponse.json({ error: error?.message || 'Failed to send test email' }, { status: 500 })
  }
}
