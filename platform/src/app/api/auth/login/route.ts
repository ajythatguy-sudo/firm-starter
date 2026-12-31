import { NextRequest, NextResponse } from 'next/server'
import { loginUser } from '@/lib/auth'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { isCountryCodeAllowed } from '@/lib/countries'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {

    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_LOGIN)
    if (rateLimitResult) return rateLimitResult

    const ipCountryHeader = request.headers.get('x-vercel-ip-country')
      || request.headers.get('cf-ipcountry')
      || ''
    if (ipCountryHeader && !isCountryCodeAllowed(ipCountryHeader)) {
      console.warn(`[Login] blocked by IP geo: ip_country=${ipCountryHeader}`)
      return NextResponse.json(
        { error: 'Sorry, access from your region is restricted.' },
        { status: 403 },
      )
    }

    const body = await request.json()
    const email = body.email?.trim()?.toLowerCase()?.slice(0, 200)
    const password = body.password

    if (!email || !password) {
      return NextResponse.json({ error: 'Email and password required' }, { status: 400 })
    }

    try {
      const { user, token } = await loginUser(email, password)

      const landing = user.isAdmin === true
        ? '/admin'
        : user.staffRole === 'support'
          ? '/support'
          : '/dashboard'

      const response = NextResponse.json({
        success: true,
        landing,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          isAdmin: user.isAdmin,
          staffRole: user.staffRole ?? null,
        },
      })

      response.cookies.set('token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 7,
        path: '/',
      })

      return response
    } catch (error: any) {

      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
    }
  } catch (error: any) {
    return NextResponse.json({ error: 'Login failed' }, { status: 401 })
  }
}
