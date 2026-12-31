import { NextRequest, NextResponse } from 'next/server'
import { registerUser, createToken } from '@/lib/auth'
import { getUserByAffiliateCode, updateUser, generateAffiliateCode, isPromoCodeTaken, createEmailVerificationCode } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { waitUntil } from '@vercel/functions'
import { createAffiliatePromoCode } from '@/lib/whop'
import { sendVerificationCodeEmail } from '@/lib/email'

import { SIGNUP_DEFAULT_COMMISSION_RATE } from '@/lib/accountRules'

export const dynamic = 'force-dynamic'

const TRADER_AGREEMENT_VERSION = '1.4'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function getClientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for')
  const realIp = request.headers.get('x-real-ip')
  return forwarded?.split(',')[0] || realIp || 'unknown'
}

function sanitize(str: string | undefined): string {
  if (!str) return ''
  return str.trim().slice(0, 200)
}

export async function POST(request: NextRequest) {

  const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
  if (rateLimitResult) return rateLimitResult

  try {
    const body = await request.json()

    const email = sanitize(body.email)?.toLowerCase()
    const password = body.password
    const name = sanitize(body.name)
    const surname = sanitize(body.surname)
    const phone = sanitize(body.phone)
    const country = sanitize(body.country)

    const address = sanitize(body.address)
    const city = sanitize(body.city)
    const state = sanitize(body.state)
    const postalCode = sanitize(body.postalCode)
    const referralCode = sanitize(body.referralCode)?.toUpperCase()
    const wantAffiliate = body.wantAffiliate === true
    const affiliateCodeInput = sanitize(body.affiliateCode)?.toUpperCase()
    const traderAgreementAccepted = body.traderAgreementAccepted === true
    const utmSource = sanitize(body.utmSource) || null
    const utmMedium = sanitize(body.utmMedium) || null
    const utmCampaign = sanitize(body.utmCampaign) || null
    const utmContent = sanitize(body.utmContent) || null
    const utmTerm = sanitize(body.utmTerm) || null

    if (!email || !password || !name || !surname) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }
    if (!phone || !country) {
      return NextResponse.json({ error: 'Phone and country are required' }, { status: 400 })
    }
    if (!address || !city || !postalCode) {
      return NextResponse.json({ error: 'Street address, city, and postal code are required' }, { status: 400 })
    }

    const { isCountryAllowed, isCountryCodeAllowed } = await import('@/lib/countries')
    const declaredCountryOk = isCountryAllowed(country) || isCountryCodeAllowed(country)
    if (!declaredCountryOk) {
      return NextResponse.json(
        { error: 'Sorry, we are unable to onboard traders from your country at this time.' },
        { status: 403 },
      )
    }
    const ipCountryHeader = request.headers.get('x-vercel-ip-country')
      || request.headers.get('cf-ipcountry')
      || ''
    if (ipCountryHeader && !isCountryCodeAllowed(ipCountryHeader)) {
      console.warn("[Register] blocked by IP geo: [register/route.ts:79]")
      return NextResponse.json(
        { error: 'Sorry, we are unable to onboard traders from your region at this time.' },
        { status: 403 },
      )
    }

    const countryUpper = country.toUpperCase().trim()
    const requiresState = countryUpper === 'US' || countryUpper === 'USA' || countryUpper === 'CA' || countryUpper === 'CANADA'
    if (requiresState && !state) {
      return NextResponse.json({ error: 'State / province is required for US and Canadian addresses' }, { status: 400 })
    }

    if (!traderAgreementAccepted) {
      return NextResponse.json({
        error: 'You must accept the Trader Agreement to create an account'
      }, { status: 400 })
    }

    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 })
    }

    const RESERVED_PILOT_LOCAL_PARTS = new Set([
      'admin', 'support', 'noreply', 'no-reply', 'sales',
      'billing', 'security', 'legal', 'abuse', 'info',
      'help', 'contact', 'press', 'careers', 'jobs',
      'operations', 'team', 'hello',
    ])
    const [localPart, domainPart] = email.split('@')
    if (
      domainPart === 'example.com'
      && RESERVED_PILOT_LOCAL_PARTS.has((localPart || '').toLowerCase())
    ) {
      return NextResponse.json({
        error: 'That email is reserved. Please use a personal email address to register.',
      }, { status: 400 })
    }

    if (password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }

    if (password.length > 128) {
      return NextResponse.json({ error: 'Password too long' }, { status: 400 })
    }

    if (name.length < 1 || surname.length < 1) {
      return NextResponse.json({ error: 'Name and surname are required' }, { status: 400 })
    }

    let referredBy: string | undefined
    if (referralCode) {
      const affiliate = await getUserByAffiliateCode(referralCode)
      if (affiliate && affiliate.email.toLowerCase() !== email) {

        referredBy = affiliate.affiliateCode ?? referralCode
      }

    }

    let affiliateCode: string | undefined
    if (wantAffiliate) {
      if (affiliateCodeInput) {

        const codeRegex = /^[A-Z0-9_]{3,20}$/
        if (!codeRegex.test(affiliateCodeInput)) {
          return NextResponse.json({
            error: 'Invalid affiliate code format. Use 3-20 characters (letters, numbers, underscores only)'
          }, { status: 400 })
        }

        const existing = await isPromoCodeTaken(affiliateCodeInput)
        if (existing.taken) {
          const msg = existing.as === 'coupon'
            ? 'This code is already used as a sitewide coupon. Please choose another.'
            : 'This affiliate code is already taken. Please choose another.'
          return NextResponse.json({ error: msg }, { status: 400 })
        }

        affiliateCode = affiliateCodeInput
      } else {

        affiliateCode = generateAffiliateCode(name)
      }
    }

    const ipAddress = getClientIp(request)
    const acceptedAt = new Date().toISOString()

    const user = await registerUser({
      email,
      password,
      name,
      surname,
      phone,
      country,
      address,
      city,
      state: state || undefined,
      postalCode,
      traderAgreementAccepted: true,
      traderAgreementAcceptedAt: acceptedAt,
      traderAgreementIpAddress: ipAddress,
      traderAgreementVersion: TRADER_AGREEMENT_VERSION,
    })

    const userUpdates: Record<string, any> = {}
    if (referredBy) userUpdates.referredBy = referredBy
    if (utmSource) {
      userUpdates.utmSource = utmSource
      userUpdates.utmMedium = utmMedium
      userUpdates.utmCampaign = utmCampaign
      userUpdates.utmContent = utmContent
      userUpdates.utmTerm = utmTerm
    }
    if (Object.keys(userUpdates).length > 0) {
      await updateUser(user.id, userUpdates)
    }

    if (wantAffiliate && affiliateCode) {
      try {
        await updateUser(user.id, {
          isAffiliate: true,
          affiliateCode,
          affiliateCommissionRate: SIGNUP_DEFAULT_COMMISSION_RATE,
          affiliateStatus: 'active',
        })

        try {
          const promoCreated = await createAffiliatePromoCode(affiliateCode)
          console.log(`[Register] Whop promo code for ${affiliateCode}: ${promoCreated ? 'created' : 'failed'}`)
        } catch (promoErr) {
          console.error(`[Register] Failed to create Whop promo code for ${affiliateCode}:`, promoErr)
        }
      } catch (err: any) {
        if (err?.message === 'Affiliate code already taken') {
          return NextResponse.json({ error: 'This affiliate code is already taken. Please choose another.' }, { status: 400 })
        }
        console.error('[Register] Failed to set affiliate code:', err)

      }
    }

    waitUntil(
      createEmailVerificationCode(user.email).then(code => {
        return sendVerificationCodeEmail(user.email, user.name, code)
      }).catch(err => {
        console.error("[Register] Failed to send verification email [register/route.ts:227]")
      })
    )

    const token = createToken({
      userId: user.id,
      email: user.email,
      isAdmin: user.isAdmin,
    })

    const response = NextResponse.json({
      success: true,
      user: { id: user.id, email: user.email, name: user.name },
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
    console.error('[Register] Registration error:', error?.message || error, error?.stack)
    let message = 'Registration failed'
    if (error.message === 'Email already registered' || error?.code === '23505') {
      message = 'Email already registered'
    }
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
