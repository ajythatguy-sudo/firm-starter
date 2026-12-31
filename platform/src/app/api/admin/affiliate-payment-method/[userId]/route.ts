import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, getAffiliatePaymentMethod } from '@/lib/db'
import { decryptAffiliateField } from '@/lib/affiliate-payment-crypto'
import { logSupportAudit } from '@/lib/support-audit'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) {
  const { userId } = await context.params

  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

  await ensureSchema()
  const admin = await getUserById(payload.userId)

  if (!admin?.isAdmin) {

    await logSupportAudit({
      actorUserId: payload.userId,
      actorEmail: payload.email ?? null,
      actorRole: null,
      action: 'admin.affiliate_bank_reveal',
      targetUserId: userId,
      result: 'denied',
      detail: 'non-admin attempted to reveal affiliate bank details',
    })
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }

  const target = await getUserById(userId)
  const pm = await getAffiliatePaymentMethod(userId)

  if (!pm) {
    await logSupportAudit({
      actorUserId: admin.id,
      actorEmail: admin.email,
      actorRole: 'admin',
      action: 'admin.affiliate_bank_reveal',
      targetUserId: userId,
      result: 'success',
      detail: `no payout method on file for ${target?.email ?? userId}`,
    })
    return NextResponse.json(
      { error: 'This affiliate has not saved any payout details yet.', hasDetails: false },
      { status: 404 },
    )
  }

  const accountNumber = decryptAffiliateField(pm.accountNumberEnc)
  const iban = decryptAffiliateField(pm.ibanEnc)

  await logSupportAudit({
    actorUserId: admin.id,
    actorEmail: admin.email,
    actorRole: 'admin',
    action: 'admin.affiliate_bank_reveal',
    targetUserId: userId,
    result: 'success',
    detail: `revealed ${pm.method ?? 'unknown'} payout details for ${target?.email ?? userId}`,
  })

  return NextResponse.json({
    hasDetails: true,
    affiliate: {
      email: target?.email ?? null,
      name: [target?.name, (target as any)?.surname].filter(Boolean).join(' ') || null,
      affiliateCode: (target as any)?.affiliateCode ?? null,
    },
    method: pm.method,
    accountHolderName: pm.accountHolderName,
    bankName: pm.bankName,
    routingNumber: pm.routingNumber,
    accountNumber,
    accountType: pm.accountType,
    swiftBic: pm.swiftBic,
    iban,
    bankCountry: pm.bankCountry,
    wiseEmail: pm.wiseEmail,
    wiseCurrency: pm.wiseCurrency,
    wiseCountry: pm.wiseCountry,
    address: {
      line1: pm.addressLine1,
      line2: pm.addressLine2,
      city: pm.city,
      state: pm.state,
      postalCode: pm.postalCode,
      country: pm.country,
    },
    updatedAt: pm.updatedAt,
  })
}
