import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAccountById,
  getLatestAccountAgreement,
  insertAccountAgreement,
  activateAccountFromAgreement,
} from '@/lib/db'
import {
  buildAgreementRules,
  renderAgreementText,
  signatureMatchesHolder,
  AGREEMENT_VERSION,
} from '@/lib/accountAgreement'
import { cache } from '@/lib/cache'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

const TRADESEA_AGREEMENT_DISABLED = Object.freeze({
  error: 'TradeSea account agreements are unavailable while the integration is in internal testing.',
  code: 'tradesea_customer_self_service_disabled',
})

export async function POST(
  request: NextRequest,
  { params }: { params: { accountId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const account = await getAccountById(params.accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (account.userId !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[accept-agreement] invalid provider attribution account=${account.id} reason=${providerResolution.reason}`,
      )
      return NextResponse.json({
        error: 'Account provider attribution is invalid. Please contact support.',
        code: 'account_provider_attribution_invalid',
      }, { status: 409 })
    }
    const accountProvider = providerResolution.provider

    if (accountProvider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('customer_self_service_write')
      if (!decision.allowed) {
        console.log(`[accept-agreement] TradeSea write blocked account=${account.id} reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_AGREEMENT_DISABLED, { status: 503 })
      }
    }

    const holderName = [user.name, user.surname].filter(Boolean).join(' ').trim()

    if (account.status !== 'awaiting_agreement') {
      const existing = await getLatestAccountAgreement(account.id)
      if (existing) {
        return NextResponse.json({
          ok: true,
          alreadySigned: true,
          status: account.status,
          agreement: {
            id: existing.id,
            version: existing.agreementVersion,
            acceptedAt: existing.acceptedAt,
            sha256: existing.agreementSha256,
          },
        })
      }
      return NextResponse.json(
        { error: `Account is not awaiting an agreement (status: ${account.status}).` },
        { status: 409 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const signatureName = String(body?.signatureName ?? '').trim()
    if (!signatureName) {
      return NextResponse.json({ error: 'Signature is required.' }, { status: 400 })
    }
    if (body?.agree !== true) {
      return NextResponse.json({ error: 'You must agree to the terms.' }, { status: 400 })
    }

    const matched = signatureMatchesHolder(signatureName, holderName)
    if (!matched) {
      return NextResponse.json(
        { error: `Signature must match the account holder name on file (${holderName}).` },
        { status: 422 },
      )
    }

    const rules = buildAgreementRules({
      volumetricaAccountId: account.volumetricaAccountId,
      accountType: account.accountType,
      accountSize: account.accountSize,
      createdAt: account.createdAt,
      splitBasisAt: account.splitBasisAt,
      provider: accountProvider,

      accountStyle: account.accountStyle,
      billingStyle: account.billingStyle,

      orderNumber: body?.orderNumber ?? account.stripePaymentId ?? null,
    })
    const acceptedAtISO = new Date().toISOString()
    const agreementText = renderAgreementText(rules, acceptedAtISO)
    const agreementSha256 = crypto.createHash('sha256').update(agreementText, 'utf8').digest('hex')

    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      null
    const userAgent = request.headers.get('user-agent')?.slice(0, 500) || null

    const pdfUrl = `/api/accounts/${encodeURIComponent(params.accountId)}/agreement/pdf`

    const saved = await insertAccountAgreement({
      accountId: account.id,
      userId: user.id,
      orderNumber: rules.orderNumber,
      accountSize: rules.accountSize,
      accountType: account.accountType,
      provider: rules.provider,
      agreementVersion: AGREEMENT_VERSION,
      agreementText,
      agreementSha256,
      rulesJson: rules,
      signatureName,
      signatureMatchedHolder: matched,
      accountHolderName: holderName,
      ipAddress: ip,
      userAgent,
      pdfUrl,
    })

    const activated = await activateAccountFromAgreement(account.id)

    cache.invalidate(`vol_account:${account.volumetricaAccountId}`)

    return NextResponse.json({
      ok: true,
      status: activated?.status ?? 'active',
      agreement: {
        id: saved.id,
        version: saved.agreementVersion,
        acceptedAt: saved.acceptedAt,
        sha256: saved.agreementSha256,
      },
    })
  } catch (error: any) {
    console.error('[accept-agreement] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to record agreement.' }, { status: 500 })
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { accountId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const account = await getAccountById(params.accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    if (account.userId !== user.id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[accept-agreement GET] invalid provider attribution account=${account.id} reason=${providerResolution.reason}`,
      )
      return NextResponse.json({
        error: 'Account provider attribution is invalid. Please contact support.',
        code: 'account_provider_attribution_invalid',
      }, { status: 409 })
    }

    if (providerResolution.provider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('customer_vendor_read')
      if (!decision.allowed) {
        console.log(`[accept-agreement GET] TradeSea read blocked account=${account.id} reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json({
          error: 'TradeSea account agreements are unavailable while the integration is in internal testing.',
          code: 'tradesea_customer_vendor_read_disabled',
        }, { status: 503 })
      }
    }

    const existing = await getLatestAccountAgreement(account.id)
    if (!existing) return NextResponse.json({ signed: false })

    return NextResponse.json({
      signed: true,
      agreement: {
        id: existing.id,
        version: existing.agreementVersion,
        acceptedAt: existing.acceptedAt,
        sha256: existing.agreementSha256,
        signatureName: existing.signatureName,
        accountHolderName: existing.accountHolderName,
        agreementText: existing.agreementText,
        rules: existing.rulesJson,

        pdfUrl: existing.pdfUrl || `/api/accounts/${encodeURIComponent(params.accountId)}/agreement/pdf`,
      },
    })
  } catch (error: any) {
    console.error('[accept-agreement GET] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to load agreement.' }, { status: 500 })
  }
}
