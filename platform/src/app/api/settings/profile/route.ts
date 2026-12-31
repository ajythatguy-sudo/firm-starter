import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { updateUser } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function PUT(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const body = await request.json()
    const { name, surname, phone, country, address, city, state, postalCode } = body

    if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0 || name.length > 100)) {
      return NextResponse.json({ error: 'Name must be a non-empty string up to 100 characters' }, { status: 400 })
    }
    if (surname !== undefined && (typeof surname !== 'string' || surname.trim().length === 0 || surname.length > 100)) {
      return NextResponse.json({ error: 'Surname must be a non-empty string up to 100 characters' }, { status: 400 })
    }
    if (phone !== undefined && phone !== null && (typeof phone !== 'string' || phone.length > 30)) {
      return NextResponse.json({ error: 'Phone must be a string up to 30 characters' }, { status: 400 })
    }
    if (country !== undefined && country !== null && (typeof country !== 'string' || country.length > 60)) {
      return NextResponse.json({ error: 'Country must be a string up to 60 characters' }, { status: 400 })
    }

    if (address !== undefined && address !== null && (typeof address !== 'string' || address.length > 250)) {
      return NextResponse.json({ error: 'Address must be a string up to 250 characters' }, { status: 400 })
    }
    if (city !== undefined && city !== null && (typeof city !== 'string' || city.length > 100)) {
      return NextResponse.json({ error: 'City must be a string up to 100 characters' }, { status: 400 })
    }
    if (state !== undefined && state !== null && (typeof state !== 'string' || state.length > 100)) {
      return NextResponse.json({ error: 'State / region must be a string up to 100 characters' }, { status: 400 })
    }
    if (postalCode !== undefined && postalCode !== null && (typeof postalCode !== 'string' || postalCode.length > 20)) {
      return NextResponse.json({ error: 'Postal code must be a string up to 20 characters' }, { status: 400 })
    }

    const user = await updateUser(payload.userId, {
      name: name?.trim(),
      surname: surname?.trim(),
      phone: phone?.trim() ?? phone,
      country: country?.trim() ?? country,
      address: address?.trim() ?? address,
      city: city?.trim() ?? city,
      state: state?.trim() ?? state,
      postalCode: postalCode?.trim() ?? postalCode,
    })
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    return NextResponse.json({ success: true })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to update profile' }, { status: 500 })
  }
}
