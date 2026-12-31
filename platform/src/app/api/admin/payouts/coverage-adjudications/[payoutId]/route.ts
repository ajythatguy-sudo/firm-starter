import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getPayoutRequestById,
  listPayoutCoverageAdjudications,
  getAcceptedPayoutCoverageAdjudications,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

const COVERAGE_SIGNOFF_RETIRED_AT = '2026-08-01'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  }
  const payload = verifyToken(token)
  if (!payload) {
    return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  }
  const user = await getUserById(payload.userId)
  if (!user || !user.isAdmin) {
    return { error: NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 }) }
  }
  return { user }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    const payout = await getPayoutRequestById(params.payoutId)
    if (!payout) {
      return NextResponse.json({ error: 'Payout request not found' }, { status: 404 })
    }

    const [trail, active] = await Promise.all([
      listPayoutCoverageAdjudications(params.payoutId),
      getAcceptedPayoutCoverageAdjudications(params.payoutId),
    ])
    return NextResponse.json({
      payoutId: params.payoutId,
      auditOnly: true,
      retiredAt: COVERAGE_SIGNOFF_RETIRED_AT,
      capabilities: {
        canWrite: false,
        affectsEvaluatorVerdict: false,
      },
      historicalAccepted: active,

      active,
      trail,
      adjudicableTokens: { exact: [], prefixes: [] },
    })
  } catch (error: any) {
    console.error('[CoverageAdjudications] GET failed:', error?.message)
    return NextResponse.json({ error: 'Failed to load adjudications' }, { status: 500 })
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    return NextResponse.json({
      error: 'coverage_signoffs_retired',
      message: 'Coverage sign-offs are retired. Missing provider evidence is resolved automatically by the payout evidence lifecycle and cannot be overridden by an operator.',
      payoutId: params.payoutId,
      auditOnly: true,
      retiredAt: COVERAGE_SIGNOFF_RETIRED_AT,
      affectsEvaluatorVerdict: false,
    }, { status: 410 })
  } catch (error: any) {
    console.error('[CoverageAdjudications] POST failed:', error?.message)
    return NextResponse.json({ error: 'Failed to process retired coverage sign-off endpoint' }, { status: 500 })
  }
}
