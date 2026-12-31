import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  listCoverageExceptions,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

const COVERAGE_EXCEPTION_RETIRED_AT = '2026-08-01'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return { error: NextResponse.json({ error: 'Admin only' }, { status: 403 }) }
  return { admin }
}

export async function GET(request: NextRequest, { params }: { params: { payoutId: string } }) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return auth.error
  return NextResponse.json({
    payoutId: params.payoutId,
    auditOnly: true,
    retiredAt: COVERAGE_EXCEPTION_RETIRED_AT,
    capabilities: {
      canWrite: false,
      affectsEvaluatorVerdict: false,
    },
    exceptions: await listCoverageExceptions(params.payoutId),
  })
}

export async function POST(request: NextRequest, { params }: { params: { payoutId: string } }) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return auth.error
  return NextResponse.json({
    error: 'coverage_exception_rail_retired',
    message: 'Coverage exceptions are retired. Missing provider evidence is resolved automatically by the payout evidence lifecycle and cannot be overridden by operators.',
    payoutId: params.payoutId,
    auditOnly: true,
    retiredAt: COVERAGE_EXCEPTION_RETIRED_AT,
    affectsEvaluatorVerdict: false,
  }, { status: 410 })
}
