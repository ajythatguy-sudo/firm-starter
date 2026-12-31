import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { resolveTradeseaAccount, badRequest } from '@/lib/admin-tradesea'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import { resetPassword } from '@/lib/rithmic/composer'
import { newPassword } from '@/lib/rithmic/grant'
import { encryptRithmicPasswordRequired } from '@/lib/rithmic-password-crypto'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  const resolved = await resolveTradeseaAccount(params.id)
  if (!resolved.ok) return resolved.response
  const { account, ibId } = resolved.data

  if (!account.externalUserId) {
    return badRequest('Account has no externalUserId; password reset not applicable.')
  }

  const body = await request.json().catch(() => ({}))
  let pw = (body?.password || '').trim()
  if (!pw) pw = newPassword(12)
  if (pw.length < 6 || pw.length > 64) {
    return badRequest('Password must be 6-64 chars')
  }
  if (!/^[A-Za-z0-9!#$%&*+\-.:=?@^_~]+$/.test(pw)) {
    return badRequest('Password contains unsupported characters')
  }
  let encryptedPassword: string
  try {
    encryptedPassword = encryptRithmicPasswordRequired(pw)
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Credential encryption is unavailable' },
      { status: 503 },
    )
  }

  const op = resetPassword({ ibId, userId: account.externalUserId, password: pw })
  const result = await shipAdminOp({
    releaseCapability: 'admin_expansive_write',
    account,
    opType: 'reset_password',
    ops: [op],
    payload: {
      requestedBy: gate.user.email,
      encryptedPassword,
      credentialUserId: account.userId,
    },
  })

  return NextResponse.json({
    ...result,
    credentialStatus: result.ok ? 'pending_vendor_ack' : result.outcome,
  })
}
