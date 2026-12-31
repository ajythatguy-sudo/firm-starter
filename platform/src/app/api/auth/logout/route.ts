import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

function clearTokenCookie(response: NextResponse) {
  response.cookies.set('token', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    path: '/',
  })
  return response
}

export async function GET(request: NextRequest) {
  return clearTokenCookie(NextResponse.redirect(new URL('/login', request.url)))
}

export async function POST() {
  return clearTokenCookie(NextResponse.json({ success: true }))
}
