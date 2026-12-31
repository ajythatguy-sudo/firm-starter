import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'

export const dynamic = 'force-dynamic'

function sanitize(str: string | undefined, maxLength = 200): string {
  if (!str) return ''
  return str.trim().slice(0, maxLength)
}

function isValidDate(dateStr: string): boolean {
  const regex = /^\d{4}-\d{2}-\d{2}$/
  if (!regex.test(dateStr)) return false
  const date = new Date(dateStr)
  return !isNaN(date.getTime())
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const sanitizedReason = user.kycRejectedReason
      ? String(user.kycRejectedReason)
          .replace(/sumsub_?code:\s*[A-Z_0-9]+/gi, '')
          .replace(/\bcode:\s*[A-Z_0-9]+/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim()
      : user.kycRejectedReason

    return NextResponse.json({
      kycStatus: user.kycStatus || 'none',

      kycProvider: user.kycProvider || null,
      idenfyVerified: user.kycStatus === 'approved' && user.kycProvider === 'idenfy',
      kycSubmittedAt: user.kycSubmittedAt,
      kycApprovedAt: user.kycApprovedAt,
      kycRejectedReason: sanitizedReason,

      profileComplete: !!(user.name && user.surname && user.phone && user.country && user.address && user.dateOfBirth),
    })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to get KYC status' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.kycStatus === 'approved') {
      return NextResponse.json(
        { error: 'Your identity is already verified.' },
        { status: 409 },
      )
    }

    if (String(user.kycProvider ?? '').toLowerCase() === 'idenfy') {
      return NextResponse.json(
        {
          error: 'Start a fresh verification from the KYC page. Contact support first if the current attempt is stuck.',
          gate: 'idenfy_generation_required',
        },
        { status: 409 },
      )
    }

    const body = await request.json()

    const address = sanitize(body.address, 500)
    const city = sanitize(body.city, 100)
    const state = sanitize(body.state, 100)
    const postalCode = sanitize(body.postalCode, 20)
    const country = sanitize(body.country, 100)
    const dateOfBirth = sanitize(body.dateOfBirth, 10)
    const phone = sanitize(body.phone, 30)
    const documentType = sanitize(body.documentType, 50)

    const documentUrl = ''
    const selfieUrl = ''

    if (!address || !city || !country || !dateOfBirth || !phone) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    if (!isValidDate(dateOfBirth)) {
      return NextResponse.json({ error: 'Invalid date format' }, { status: 400 })
    }

    const dob = new Date(dateOfBirth)
    const today = new Date()
    let age = today.getFullYear() - dob.getFullYear()
    const monthDiff = today.getMonth() - dob.getMonth()
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
      age--
    }

    if (age < 18) {
      return NextResponse.json({ error: 'You must be at least 18 years old' }, { status: 400 })
    }

    if (age > 120) {
      return NextResponse.json({ error: 'Invalid date of birth' }, { status: 400 })
    }

    await updateUser(user.id, {
      address,
      city,
      state,
      postalCode,
      country,
      dateOfBirth,
      phone,
      kycStatus: 'pending',
      kycSubmittedAt: new Date().toISOString(),
      kycDocumentType: documentType || undefined,
      kycDocumentUrl: documentUrl || undefined,
      kycSelfieUrl: selfieUrl || undefined,
    })

    return NextResponse.json({
      success: true,
      message: 'KYC submitted successfully. We will review your information within 24-48 hours.',
      kycStatus: 'pending'
    })
  } catch (error: any) {
    console.error('KYC submission error:', error)
    return NextResponse.json({ error: 'Failed to submit KYC' }, { status: 500 })
  }
}
