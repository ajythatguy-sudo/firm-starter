import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  _context: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response
  return NextResponse.json({
    error:
      'Direct TradeSea liquidate-only mutation is retired. Use the user case-freeze workflow; the signed case-control ledger is the sole owner of this FCM control.',
    code: 'tradesea_case_control_required',
  }, { status: 409 })
}
