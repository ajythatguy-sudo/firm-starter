import { NextRequest, NextResponse } from 'next/server'
import { jwtVerify } from 'jose'
import { classifyApiRoute, getClientIdentifier, checkEdgeRateLimit } from '@/lib/rate-limit-edge'
import {
  isSalesRequestBlocked,
  SALES_DISABLED_CODE,
  SALES_DISABLED_MESSAGE,
} from '@/lib/sales-shutdown'

const protectedRoutes = ['/dashboard', '/admin', '/v3', '/support', '/tradesea']

const adminRoutes = ['/admin', '/tradesea']

const authRoutes = ['/login', '/register']

interface TokenPayload {
  userId: string
  email: string
  isAdmin?: boolean
}

async function verifyTokenEdge(token: string): Promise<TokenPayload | null> {
  try {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      console.error('[Middleware] JWT_SECRET is missing or too short')
      return null
    }
    const secret = new TextEncoder().encode(process.env.JWT_SECRET)

    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] })
    return payload as unknown as TokenPayload
  } catch {
    return null
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (isSalesRequestBlocked(pathname, request.method)) {
    return NextResponse.json(
      { error: SALES_DISABLED_MESSAGE, code: SALES_DISABLED_CODE },
      {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      },
    )
  }

  if (pathname.startsWith('/api')) {
    const tier = classifyApiRoute(pathname)
    if (!tier) return NextResponse.next()

    const identifier = getClientIdentifier(request)
    const result = await checkEdgeRateLimit(tier, identifier)
    if (!result.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please slow down.', retryAfter: result.retryAfter },
        {
          status: 429,
          headers: {
            'Retry-After': String(result.retryAfter),
            'X-RateLimit-Limit': String(result.limit),
            'X-RateLimit-Remaining': String(result.remaining),
          },
        },
      )
    }
    return NextResponse.next()
  }

  const token = request.cookies.get('token')?.value

  const isProtectedRoute = protectedRoutes.some(route => pathname.startsWith(route))
  const isAdminRoute = adminRoutes.some(route => pathname.startsWith(route))
  const isAuthRoute = authRoutes.some(route => pathname === route)

  const tokenPayload = token ? await verifyTokenEdge(token) : null
  const isValidToken = !!tokenPayload

  if (isProtectedRoute && !tokenPayload) {

    const loginUrl = new URL('/login', request.url)
    const safePath = pathname.startsWith('/') && !pathname.startsWith('//') && !pathname.includes('://')
      ? pathname
      : '/dashboard'
    loginUrl.searchParams.set('redirect', safePath)

    const response = NextResponse.redirect(loginUrl)
    if (token && !tokenPayload) {
      response.cookies.delete('token')
    }
    return response
  }

  if (isAdminRoute && tokenPayload && !tokenPayload.isAdmin) {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  if (isAuthRoute && isValidToken) {

    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  const response = NextResponse.next()

  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')

  let visitorId = request.cookies.get('pf_vid')?.value
  if (!visitorId || !/^[A-Za-z0-9_-]{8,64}$/.test(visitorId)) {
    visitorId = 'v_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 14)
    response.cookies.set('pf_vid', visitorId, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
    })
  }

  const cspDirectives = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.authorize.net https://jstest.authorize.net https://api.mentom.com https://*.mentom.com https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://api.anthropic.com",
    "frame-src 'self' https://accept.authorize.net https://js.authorize.net https://jstest.authorize.net https://*.mentom.com https://ivs.idenfy.com https://*.idenfy.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "report-uri /api/csp-report",
  ].join('; ')
  response.headers.set('Content-Security-Policy-Report-Only', cspDirectives)

  const origin = request.nextUrl.origin
  const searchParams = request.nextUrl.searchParams
  const trackBody: Record<string, string> = { path: pathname }

  const utmSource = searchParams.get('utm_source')
  const utmMedium = searchParams.get('utm_medium')
  const utmCampaign = searchParams.get('utm_campaign')
  const utmContent = searchParams.get('utm_content')
  const utmTerm = searchParams.get('utm_term')

  const refParam = searchParams.get('ref')
  if (utmSource) trackBody.utm_source = utmSource
  if (utmMedium) trackBody.utm_medium = utmMedium
  if (utmCampaign) trackBody.utm_campaign = utmCampaign
  else if (refParam && /^[A-Za-z0-9_]{3,20}$/.test(refParam)) {
    trackBody.utm_campaign = refParam.toUpperCase()
    if (!utmSource) trackBody.utm_source = 'affiliate'
  }
  if (utmContent) trackBody.utm_content = utmContent
  if (utmTerm) trackBody.utm_term = utmTerm

  const referrer = request.headers.get('referer')
  if (referrer) trackBody.referrer = referrer
  trackBody.session_id = visitorId

  const ua = request.headers.get('user-agent') || ''
  const isBot = ua === '' ||
    /bot|crawl|spider|slurp|bing|google|baidu|yandex|duckduck|sogou|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot|facebookexternalhit|curl|wget|python-requests|python-httpx|go-http|scrapy|headless|phantom|scan/i.test(ua)
  if (!isBot) {
    fetch(`${origin}/api/track-visit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trackBody),
    }).catch(() => {})
  }

  return response
}

export const config = {
  matcher: [

    '/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)',
  ],
}
