import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, listAdminAuditEvents, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/audit-log] non-admin attempted: [audit-log/route.ts:19]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const limitParam = searchParams.get('limit')
    const limit = Math.min(Math.max(parseInt(limitParam || '100', 10) || 100, 1), 500)
    const since = searchParams.get('since') || undefined
    const sourceParam = searchParams.get('source')
    const source: 'rithmic_batch' | 'webhook' | undefined =
      sourceParam === 'rithmic_batch' || sourceParam === 'webhook' ? sourceParam : undefined

    const events = await listAdminAuditEvents({ limit, since, source })
    console.log("[api/admin/audit-log] [audit-log/route.ts:32]")
    return NextResponse.json({ success: true, events })
  } catch (err: any) {
    console.error('[api/admin/audit-log] FATAL:', err?.stack || err)
    return NextResponse.json({ error: 'Failed to list audit events: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
