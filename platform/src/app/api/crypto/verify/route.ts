import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function POST() {
  return NextResponse.json(
    { error: 'Crypto payments are no longer supported. Please pay with card.' },
    { status: 410 },
  )
}
