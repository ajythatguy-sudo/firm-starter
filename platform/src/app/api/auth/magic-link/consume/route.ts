import { NextRequest, NextResponse } from 'next/server'
import { consumeAuthToken, createAuthToken, getUserById } from '@/lib/db'
import { createToken } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://example.com'

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token') ?? ''
  if (!token) {
    return NextResponse.redirect(new URL('/login?error=invalid_link', APP_URL))
  }

  const consumed = await consumeAuthToken(token)
  if (!consumed) {
    return NextResponse.redirect(new URL('/login?error=expired_link', APP_URL))
  }

  const user = await getUserById(consumed.userId)
  if (!user) {
    return NextResponse.redirect(new URL('/login?error=user_missing', APP_URL))
  }

  const jwt = createToken({
    userId: user.id,
    email: user.email,
    isAdmin: user.isAdmin,
    emailVerified: user.emailVerified || false,
  })

  let redirectTo = '/dashboard'
  if (consumed.source === 'welcome_email') {
    try {
      const setPwdToken = await createAuthToken({
        userId: user.id,
        source: 'welcome_email',
        expiresInSeconds: 60 * 60,
        requestedBy: 'magic_link_consume',
      })
      redirectTo = `/set-password?token=${encodeURIComponent(setPwdToken)}`
    } catch (err: any) {
      console.error('[magic-link/consume] set-password token mint failed:', err?.message || err)
      return NextResponse.redirect(new URL('/login?error=link_issue', APP_URL))
    }
  }

  const response = NextResponse.redirect(new URL(redirectTo, APP_URL))
  response.cookies.set('token', jwt, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  })
  return response
}
