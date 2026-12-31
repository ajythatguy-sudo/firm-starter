import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAccountsByUserId,
  insertAccountAgreement,
  ensureSchema,
} from '@/lib/db'
import {
  AGREEMENT_VERSION,
  agreementNeedsResign,
  buildAgreementRules,
  renderAgreementText,
  signatureMatchesHolder,
} from '@/lib/accountAgreement'
import { rateLimit } from '@/lib/rate-limit'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

const LIVE_STATUSES = ['active']

function needsAck(user: any, hasActive: boolean): boolean {
  if (!hasActive) return false

  return agreementNeedsResign(user.agreementAckVersion ?? null, user.agreementAckAt ?? null)
}

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  await ensureSchema()
  const user = await getUserById(payload.userId)
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  const accounts = await getAccountsByUserId(user.id)
  const active = accounts.filter((a: any) => LIVE_STATUSES.includes(a.status))
  const need = needsAck(user, active.length > 0)

  let agreementText: string | null = null
  if (need && active[0]) {
    const a = active[0]
    const rules = buildAgreementRules({
      volumetricaAccountId: a.volumetricaAccountId,
      accountType: a.accountType,
      accountSize: a.accountSize,
      createdAt: a.createdAt,
      splitBasisAt: a.splitBasisAt,
      provider: a.provider,
      accountStyle: a.accountStyle,
      billingStyle: a.billingStyle,
      orderNumber: a.stripePaymentId ?? null,
    })
    agreementText = renderAgreementText(rules, new Date().toISOString())
  }

  return NextResponse.json({
    needsAck: need,
    currentVersion: AGREEMENT_VERSION,
    ackedVersion: user.agreementAckVersion ?? null,
    holderName: `${user.name || ''} ${user.surname || ''}`.trim(),
    activeAccounts: active.length,
    agreementText,
  })
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

  const rl = await rateLimit(request, { maxRequests: 10, windowMs: 60_000 }, payload.userId)
  if (rl) return rl

  await ensureSchema()
  const user = await getUserById(payload.userId)
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  const holderName = `${user.name || ''} ${user.surname || ''}`.trim()
  const body = await request.json().catch(() => ({}))
  const signatureName = String(body?.signatureName ?? '').trim()
  if (!signatureName) return NextResponse.json({ error: 'Signature is required.' }, { status: 400 })
  if (body?.agree !== true) return NextResponse.json({ error: 'You must accept the updated Terms.' }, { status: 400 })
  if (!signatureMatchesHolder(signatureName, holderName)) {
    return NextResponse.json({ error: `Signature must match your name on file (${holderName}).` }, { status: 422 })
  }

  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') || null
  const userAgent = request.headers.get('user-agent')?.slice(0, 500) || null
  const acceptedAtISO = new Date().toISOString()

  const accounts = await getAccountsByUserId(user.id)
  const active = accounts.filter((a: any) => LIVE_STATUSES.includes(a.status))
  let recorded = 0
  for (const a of active) {
    try {
      const rules = buildAgreementRules({
        volumetricaAccountId: a.volumetricaAccountId,
        accountType: a.accountType,
        accountSize: a.accountSize,
        createdAt: a.createdAt,
        splitBasisAt: a.splitBasisAt,
        provider: a.provider,
        accountStyle: a.accountStyle,
        billingStyle: a.billingStyle,
        orderNumber: a.stripePaymentId ?? null,
      })
      const agreementText = renderAgreementText(rules, acceptedAtISO)
      const agreementSha256 = crypto.createHash('sha256').update(agreementText, 'utf8').digest('hex')
      await insertAccountAgreement({
        accountId: a.id,
        userId: user.id,
        orderNumber: rules.orderNumber,
        accountSize: rules.accountSize,
        accountType: a.accountType,
        provider: rules.provider,
        agreementVersion: AGREEMENT_VERSION,
        agreementText,
        agreementSha256,
        rulesJson: rules,
        signatureName,
        signatureMatchedHolder: true,
        accountHolderName: holderName,
        ipAddress: ip,
        userAgent,
        pdfUrl: `/api/accounts/${encodeURIComponent(a.id)}/agreement/pdf`,
      })
      recorded++
    } catch (err: any) {
      console.error('[AgreementAck] per-account record failed', a.id, err?.message)
    }
  }

  await sql.query(
    `UPDATE users SET agreement_ack_version = $1, agreement_ack_at = NOW() WHERE id = $2`,
    [AGREEMENT_VERSION, user.id],
  )

  console.log(`[AgreementAck] user=${user.id} accepted v${AGREEMENT_VERSION} across ${recorded}/${active.length} active accounts`)
  return NextResponse.json({ success: true, version: AGREEMENT_VERSION, accountsRecorded: recorded })
}
