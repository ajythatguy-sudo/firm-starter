import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function POST(_request: NextRequest) {
  return NextResponse.json(
    {
      error: 'Affiliate payouts are now automatic on the 1st of each month. Save your banking details under Payment Info to get paid. Questions: support@example.com',
      automatic: true,
    },
    { status: 410 },
  )
}
