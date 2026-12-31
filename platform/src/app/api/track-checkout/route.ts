import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, recordCheckoutVisit } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ ok: true })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ ok: true })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ ok: true })

    const body = await request.json().catch(() => ({}))
    const accountSize = typeof body.accountSize === 'string' ? body.accountSize.slice(0, 20) : null
    const billingStyle = typeof body.billingStyle === 'string' ? body.billingStyle.slice(0, 20) : null
    const paymentMethod = typeof body.paymentMethod === 'string' ? body.paymentMethod.slice(0, 20) : null

    const fullName = [user.name, user.surname].filter(Boolean).join(' ').trim() || user.name || null

    await recordCheckoutVisit({
      userId: user.id,
      email: user.email,
      name: fullName,
      accountSize,
      billingStyle,
      paymentMethod,
    })

    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ ok: true })
  }
}
