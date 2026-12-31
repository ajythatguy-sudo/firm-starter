import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { setRmsAccount, type SetRmsAccountInput } from '@/lib/rithmic/composer'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NUMERIC_FIELDS = [
  'buyLimit', 'sellLimit', 'lossLimit', 'maxOrderQuantity',
  'minAccountBalance', 'autoLiquidateThreshold',
  'autoLiquidateMaxMinAccountBalance', 'totalExposure',
] as const

const ENUM_FIELDS: Record<string, readonly string[]> = {
  useAccountLossLimit: ['Enabled', 'Disabled'],
  useMinAccountBalance: ['Enabled', 'Disabled'],
  useProductLossLimit: ['Enabled', 'Disabled'],
  autoLiquidate: ['Enabled', 'Disabled'],
  ignoreOpenPnLWhenTrailing: ['Enabled', 'Disabled'],
  liquidateOnlyOnAutoLiquidate: ['Enabled', 'Disabled'],
  fcmAutoLiquidateFlagLock: ['Enabled', 'Disabled'],
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response
  const resolved = await resolveTradeseaAccount(params.id)
  if (!resolved.ok) return resolved.response
  const { account, ibId } = resolved.data

  const body = (await request.json().catch(() => ({}))) as Partial<SetRmsAccountInput>

  for (const key of NUMERIC_FIELDS) {
    const v = (body as any)[key]
    if (v == null) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return badRequest(`${key} must be a finite non-negative number; got ${JSON.stringify(v)}`)
    }
    if (v > 100_000_000) {
      return badRequest(`${key} must be ≤ 100,000,000; got ${v}`)
    }
  }
  for (const [key, allowed] of Object.entries(ENUM_FIELDS)) {
    const v = (body as any)[key]
    if (v == null) continue
    if (!allowed.includes(v)) {
      return badRequest(`${key} must be one of ${allowed.join(' | ')}; got ${JSON.stringify(v)}`)
    }
  }

  const op = setRmsAccount({
    ...body,
    ibId,
    accountId: account.externalAccountId!,
  } as SetRmsAccountInput)
  const result = await shipAdminOp({
    releaseCapability: 'admin_expansive_write',
    account,
    opType: 'set_rms_account',
    ops: [op],
    payload: { ...body, requestedBy: gate.user.email },
  })
  return NextResponse.json(result)
}
