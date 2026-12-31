import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/require-admin'
import { getActiveWarningsByUser, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { userId: string } },
) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response

  await ensureSchema()

  const typeParam = request.nextUrl.searchParams.get('type')
  const warnings = await getActiveWarningsByUser({
    userId: params.userId,
    warningType: typeParam as any,
  })

  return NextResponse.json({ warnings })
}
